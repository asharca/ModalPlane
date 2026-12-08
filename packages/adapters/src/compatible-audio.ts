import type { ModelAdapter } from "@modalplane/core/types";
import { toFile } from "openai";
import { ProviderError } from "./errors.ts";
import {
  createOpenAIClient,
  mapProviderFailure,
  providerFetch,
  readBoundedBytes,
  readStreamToBuffer,
} from "./http.ts";

export const transcriptionAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const input = inputs.find((item) => item.slot === "audio");
    if (input?.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const promptInput = inputs.find((item) => item.slot === "prompt");
    if (promptInput && promptInput.type !== "text")
      throw new ProviderError("INVALID_ADAPTER_INPUT");
    const client = createOpenAIClient(deployment, context);
    // The SDK multipart helper collects the stream into a File before sending; the original name
    // carries the extension because internal storage keys have none.
    const file = await toFile(input.open(), input.filename, { type: input.mimeType });
    await context.progress("calling_model");
    let text: unknown;
    try {
      const response = await client.audio.transcriptions.create(
        {
          file,
          model: deployment.model,
          response_format: "json",
          ...(typeof parameters.language === "string" ? { language: parameters.language } : {}),
          ...(promptInput ? { prompt: promptInput.text } : {}),
        },
        { signal: context.signal },
      );
      text = response.text;
    } catch (error) {
      throw mapProviderFailure(error);
    }
    if (typeof text !== "string" || text.length > 1_000_000)
      throw new ProviderError("INVALID_PROVIDER_OUTPUT");
    await context.emit({
      kind: "text",
      filename: "transcript.txt",
      mimeType: "text/plain",
      body: new TextEncoder().encode(text),
    });
    return {
      state: "completed",
      warnings: ["此适配器只保证纯文本转写，不声明字幕时间戳或说话人分离能力。"],
    };
  },
};

export const speechAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const input = inputs.find((item) => item.slot === "text");
    if (input?.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const format = parameters.format === "mp3" ? "mp3" : "wav";
    const client = createOpenAIClient(deployment, context);
    await context.progress("calling_model");
    let body: ReadableStream<Uint8Array> | null;
    try {
      const response = await client.audio.speech.create(
        {
          model: deployment.model,
          input: input.text,
          voice: String(parameters.voice ?? "alloy"),
          speed: Number(parameters.speed ?? 1),
          response_format: format,
        },
        { signal: context.signal },
      );
      body = response.body;
    } catch (error) {
      throw mapProviderFailure(error);
    }
    if (!body) throw new ProviderError("EMPTY_PROVIDER_OUTPUT");
    await context.emit({
      kind: "audio",
      filename: format === "mp3" ? "speech.mp3" : "speech.wav",
      mimeType: format === "mp3" ? "audio/mpeg" : "audio/wav",
      body: verifiedAudio(body, format),
    });
    return { state: "completed", warnings: [] };
  },
};

function matchesAudioHeader(header: Buffer, format: "wav" | "mp3"): boolean {
  if (format === "wav") {
    return (
      header.byteLength >= 12 &&
      header.toString("ascii", 0, 4) === "RIFF" &&
      header.toString("ascii", 8, 12) === "WAVE"
    );
  }
  if (header.byteLength < 3) return false;
  if (header.toString("ascii", 0, 3) === "ID3") return true;
  return header[0] === 0xff && (header[1] & 0xe0) === 0xe0;
}

/** Passes provider audio through to storage, holding back only the leading header bytes to verify format. */
async function* verifiedAudio(
  body: ReadableStream<Uint8Array>,
  format: "wav" | "mp3",
): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  const minBytes = format === "wav" ? 12 : 3;
  const errCode = format === "wav" ? "PROVIDER_DID_NOT_RETURN_WAV" : "PROVIDER_DID_NOT_RETURN_MP3";
  let finished = false;
  let header: Buffer | null = Buffer.alloc(0);
  try {
    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        throw mapProviderFailure(error);
      }
      if (chunk.done) {
        finished = true;
        break;
      }
      if (!header) {
        yield chunk.value;
        continue;
      }
      header = Buffer.concat([header, chunk.value]);
      if (header.byteLength < minBytes) continue;
      if (!matchesAudioHeader(header, format)) throw new ProviderError(errCode);
      yield header;
      header = null;
    }
    if (header) throw new ProviderError(errCode);
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

const MAX_FUNASR_AUDIO_BYTES = 50 * 1024 * 1024;
const MAX_COSYVOICE_PCM_BYTES = 50 * 1024 * 1024;

function buildWavHeader(pcmByteLength: number, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, 4, "ascii");
  header.writeUInt32LE(36 + pcmByteLength, 4);
  header.write("WAVE", 8, 4, "ascii");
  header.write("fmt ", 12, 4, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, 4, "ascii");
  header.writeUInt32LE(pcmByteLength, 40);
  return header;
}

export const funasrBatchAdapter: ModelAdapter = {
  async start(deployment, inputs, _parameters, context) {
    const input = inputs.find((item) => item.slot === "audio");
    if (input?.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");

    const bytes = await readStreamToBuffer(
      input.open(),
      Math.min(input.byteSize, MAX_FUNASR_AUDIO_BYTES),
      context.signal,
    );
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], input.filename, { type: input.mimeType }));

    await context.progress("calling_model");
    const response = await providerFetch(deployment, context, "/transcribe", {
      method: "POST",
      body: form,
    });
    const textBytes = await readBoundedBytes(response, 1_000_000);
    const text = textBytes.toString("utf8").trim();
    if (!text) throw new ProviderError("EMPTY_PROVIDER_OUTPUT");

    await context.emit({
      kind: "text",
      filename: "transcript.txt",
      mimeType: "text/plain",
      body: new TextEncoder().encode(text),
    });
    return {
      state: "completed",
      warnings: ["此适配器只保证纯文本转写，不声明字幕时间戳或说话人分离能力。"],
    };
  },
};

export const cosyvoicePresetAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const input = inputs.find((item) => item.slot === "text");
    if (input?.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");

    await context.progress("calling_model");
    const response = await providerFetch(deployment, context, "/inference_preset_stream", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        tts_text: input.text,
        voice_id: String(parameters.voice ?? "warm-companion"),
      }).toString(),
    });

    const rawRate = Number(response.headers.get("x-audio-sample-rate") ?? "24000");
    const sampleRate =
      Number.isInteger(rawRate) && rawRate >= 8000 && rawRate <= 96000 ? rawRate : 24000;

    let pcm = await readBoundedBytes(response, MAX_COSYVOICE_PCM_BYTES);
    if (pcm.byteLength < 2) throw new ProviderError("EMPTY_PROVIDER_OUTPUT");
    if (pcm.byteLength % 2 !== 0) pcm = pcm.subarray(0, pcm.byteLength - 1);

    const wav = Buffer.concat([buildWavHeader(pcm.byteLength, sampleRate), pcm]);
    await context.emit({
      kind: "audio",
      filename: "speech.wav",
      mimeType: "audio/wav",
      body: wav,
    });
    return { state: "completed", warnings: [] };
  },
};
