import { createReadStream } from "node:fs";
import OpenAI, { toFile } from "openai";
import type { ModelAdapter } from "@modalplane/core/types";
export class ProviderError extends Error {
  code: string;
  constructor(code: string) { super(code); this.name = "ProviderError"; this.code = code; }
}
export const compatibleAudioAdapter: ModelAdapter = {
  async execute(deployment, inputs, parameters, context) {
    if (!deployment.connection) throw new ProviderError("PROVIDER_NOT_CONFIGURED");
    const key = process.env[deployment.connection.apiKeyEnv];
    if (!key && deployment.locality === "external") throw new ProviderError("PROVIDER_CREDENTIAL_MISSING");
    const client = new OpenAI({
      baseURL: deployment.connection.baseUrl,
      apiKey: key || "local-no-key", maxRetries: 0, timeout: 10 * 60 * 1000,
      // Do not follow a redirect with service credentials.
      fetch: (url, init) => fetch(url, { ...init, redirect: "error" }),
    });
    await context.progress("calling_model");
    try {
      const input = inputs[0];
      if (deployment.adapter === "compatible.asr") {
        if (!input || input.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");
        // SDK multipart helper supplies the original name; internal object keys have no extension.
        const file = await toFile(createReadStream(input.path), input.filename, { type: input.mimeType });
        const response = await client.audio.transcriptions.create({
          file, model: deployment.model, response_format: "json",
          ...(typeof parameters.language === "string" ? { language: parameters.language } : {}),
        }, { signal: context.signal });
        if (typeof response.text !== "string" || response.text.length > 1_000_000) throw new ProviderError("INVALID_PROVIDER_OUTPUT");
        return { outputs: [{ kind: "text", filename: "transcript.txt", mimeType: "text/plain", bytes: new TextEncoder().encode(response.text) }], warnings: ["此适配器只保证纯文本转写，不声明字幕时间戳或说话人分离能力。"] };
      }
      if (!input || input.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");
      const response = await client.audio.speech.create({
        model: deployment.model, input: input.text, voice: String(parameters.voice ?? "alloy"),
        speed: Number(parameters.speed ?? 1), response_format: "wav",
      }, { signal: context.signal });
      if (!response.body) throw new ProviderError("EMPTY_PROVIDER_OUTPUT");
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = []; let size = 0;
      try {
        while (true) {
          const chunk = await reader.read(); if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > 50 * 1024 ** 2) { await reader.cancel(); throw new ProviderError("PROVIDER_OUTPUT_TOO_LARGE"); }
          chunks.push(chunk.value);
        }
      } finally { reader.releaseLock(); }
      const bytes = Buffer.concat(chunks);
      if (bytes.length < 12 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") throw new ProviderError("PROVIDER_DID_NOT_RETURN_WAV");
      return { outputs: [{ kind: "audio", filename: "speech.wav", mimeType: "audio/wav", bytes }], warnings: [] };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (error instanceof OpenAI.APIError && error.status && error.status < 500) throw new ProviderError("PROVIDER_REJECTED_REQUEST");
      // A timeout does not prove the remote service stopped. Never auto-resubmit paid work.
      throw new ProviderError("PROVIDER_EXECUTION_UNCERTAIN");
    }
  },
};
