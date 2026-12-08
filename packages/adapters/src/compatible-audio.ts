import OpenAI, { toFile } from "openai";
import type { Deployment, ModelAdapter } from "@modalplane/core/types";
import { ProviderError } from "./errors.ts";

function createClient(deployment: Deployment) {
  if (!deployment.connection) throw new ProviderError("PROVIDER_NOT_CONFIGURED");
  const key = process.env[deployment.connection.apiKeyEnv];
  if (!key && deployment.locality === "external") throw new ProviderError("PROVIDER_CREDENTIAL_MISSING");
  return new OpenAI({
    baseURL: deployment.connection.baseUrl,
    apiKey: key || "local-no-key", maxRetries: 0, timeout: 10 * 60 * 1000,
    // Do not follow a redirect with service credentials.
    fetch: (url, init) => fetch(url, { ...init, redirect: "error" }),
  });
}
function providerFailure(error: unknown) {
  if (error instanceof ProviderError) return error;
  if (error instanceof OpenAI.APIError && error.status && error.status < 500) return new ProviderError("PROVIDER_REJECTED_REQUEST");
  // A timeout or broken response does not prove the remote service stopped. Never auto-resubmit paid work.
  return new ProviderError("PROVIDER_EXECUTION_UNCERTAIN");
}

export const transcriptionAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const input = inputs.find((item) => item.slot === "audio");
    if (!input || input.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const client = createClient(deployment);
    // The SDK multipart helper collects the stream into a File before sending; the original name
    // carries the extension because internal storage keys have none.
    const file = await toFile(input.open(), input.filename, { type: input.mimeType });
    await context.progress("calling_model");
    let text: unknown;
    try {
      const response = await client.audio.transcriptions.create({
        file, model: deployment.model, response_format: "json",
        ...(typeof parameters.language === "string" ? { language: parameters.language } : {}),
      }, { signal: context.signal });
      text = response.text;
    } catch (error) { throw providerFailure(error); }
    if (typeof text !== "string" || text.length > 1_000_000) throw new ProviderError("INVALID_PROVIDER_OUTPUT");
    await context.emit({ kind: "text", filename: "transcript.txt", mimeType: "text/plain", body: new TextEncoder().encode(text) });
    return { state: "completed", warnings: ["此适配器只保证纯文本转写，不声明字幕时间戳或说话人分离能力。"] };
  },
};

export const speechAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const input = inputs.find((item) => item.slot === "text");
    if (!input || input.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const client = createClient(deployment);
    await context.progress("calling_model");
    let body: ReadableStream<Uint8Array> | null;
    try {
      const response = await client.audio.speech.create({
        model: deployment.model, input: input.text, voice: String(parameters.voice ?? "alloy"),
        speed: Number(parameters.speed ?? 1), response_format: "wav",
      }, { signal: context.signal });
      body = response.body;
    } catch (error) { throw providerFailure(error); }
    if (!body) throw new ProviderError("EMPTY_PROVIDER_OUTPUT");
    await context.emit({ kind: "audio", filename: "speech.wav", mimeType: "audio/wav", body: verifiedWav(body) });
    return { state: "completed", warnings: [] };
  },
};

/** Passes provider audio through to storage, holding back only the 12 bytes needed to check the RIFF/WAVE header. */
async function* verifiedWav(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let finished = false;
  let header: Buffer | null = Buffer.alloc(0);
  try {
    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try { chunk = await reader.read(); } catch (error) { throw providerFailure(error); }
      if (chunk.done) { finished = true; break; }
      if (!header) { yield chunk.value; continue; }
      header = Buffer.concat([header, chunk.value]);
      if (header.byteLength < 12) continue;
      if (header.toString("ascii", 0, 4) !== "RIFF" || header.toString("ascii", 8, 12) !== "WAVE") throw new ProviderError("PROVIDER_DID_NOT_RETURN_WAV");
      yield header;
      header = null;
    }
    if (header) throw new ProviderError("PROVIDER_DID_NOT_RETURN_WAV");
  } finally {
    // Storage may stop reading early (size limit, cancellation); release the provider connection.
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
