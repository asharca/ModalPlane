import type { AdapterContext, Deployment, Json, ModelAdapter } from "@modalplane/core/types";
import { toFile } from "openai";
import WebSocket from "ws";
import { ProviderError } from "./errors.ts";
import {
  createOpenAIClient,
  mapProviderFailure,
  providerFetch,
  readBoundedBytes,
  readBoundedJson,
  readStreamToBuffer,
  resolveProviderCredential,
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
const MAX_COSYVOICE_PCM_BYTES = 80 * 1024 * 1024;
const COSYVOICE_MAX_SEGMENT_UNITS = 70;
const COSYVOICE_MAX_SEGMENT_CHARS = 200;

const CJK_SENTENCE_END_CHARS = new Set(["。", "！", "？", "…"]);
const ASCII_SENTENCE_END_CHARS = new Set([".", "!", "?"]);
const CJK_CLAUSE_SEP_CHARS = new Set(["；", "：", "，", "、"]);
const ASCII_CLAUSE_SEP_CHARS = new Set([";", ":", ","]);
const CLOSING_WRAPPER_CHARS = new Set([
  "”",
  "’",
  '"',
  "'",
  "」",
  "』",
  "）",
  ")",
  "】",
  "]",
  "》",
  "〉",
]);
const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const SPOKEN_CONTENT_RE = /[\p{L}\p{N}]/u;
const SPOKEN_SYMBOL_RE = /^[%‰$€£¥℃℉&+#@+=]$/;
const PUNCT_OR_SYMBOL_RE = /^[\p{P}\p{S}]$/u;
const ATOMIC_TOKEN_RE =
  /<\|[^|\r\n]{1,32}\|>|\[[^[\]\r\n]{1,32}\]|\([^()\r\n]{1,32}\)|[0-9]+(?:[.,][0-9]+)*|[A-Za-z]+(?:['-][A-Za-z]+)*/g;

function cosyvoiceCharWeight(ch: string): number {
  if (/^\s$/.test(ch)) return 0.1;
  if (/^[0-9０-９]$/.test(ch)) return 1.2;
  if (/^[A-Za-z]$/.test(ch)) return 0.35;
  if (SPOKEN_SYMBOL_RE.test(ch)) return 1.0;
  if (PUNCT_OR_SYMBOL_RE.test(ch)) return 0.25;
  return 1.0;
}

function measureCosyvoiceSegment(text: string): { units: number; chars: number } {
  let units = 0;
  let chars = 0;
  for (const ch of text) {
    units += cosyvoiceCharWeight(ch);
    chars += 1;
  }
  return { units, chars };
}

function fitsCosyvoiceBudget(text: string, maxUnits: number, maxChars: number): boolean {
  const { units, chars } = measureCosyvoiceSegment(text);
  return units <= maxUnits && chars <= maxChars;
}

function hasSpokenContent(text: string): boolean {
  return SPOKEN_CONTENT_RE.test(text);
}

function isAsciiDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= "0" && ch <= "9";
}

function isBoundaryFollowChar(ch: string | undefined): boolean {
  return ch === undefined || /\s/.test(ch) || CJK_CHAR_RE.test(ch);
}

function isProtectedAsciiClauseSep(chars: readonly string[], index: number): boolean {
  const ch = chars[index];
  const prev = chars[index - 1];
  const next = chars[index + 1];
  if (ch === "," && isAsciiDigit(prev) && isAsciiDigit(next)) return true;
  if (ch === ":" && ((isAsciiDigit(prev) && isAsciiDigit(next)) || next === "/")) return true;
  return false;
}

function consumeHorizontalSpaces(chars: readonly string[], start: number): number {
  let i = start;
  while (i < chars.length && (chars[i] === " " || chars[i] === "\t")) i += 1;
  return i;
}

function consumeClosingWrappers(chars: readonly string[], start: number): number {
  let i = start;
  while (i < chars.length && CLOSING_WRAPPER_CHARS.has(chars[i])) i += 1;
  return i;
}

function splitBySentenceEnd(piece: string): string[] {
  const chars = Array.from(piece);
  const parts: string[] = [];
  let start = 0;
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i];
    const isCjkEnd = CJK_SENTENCE_END_CHARS.has(ch);
    const isAsciiEnd = ASCII_SENTENCE_END_CHARS.has(ch);
    if (!isCjkEnd && !isAsciiEnd) {
      i += 1;
      continue;
    }

    let hasCjkEnd = isCjkEnd;
    let j = i + 1;
    while (j < chars.length) {
      const next = chars[j];
      if (CJK_SENTENCE_END_CHARS.has(next)) {
        hasCjkEnd = true;
        j += 1;
      } else if (ASCII_SENTENCE_END_CHARS.has(next)) {
        j += 1;
      } else {
        break;
      }
    }

    j = consumeClosingWrappers(chars, j);
    if (hasCjkEnd || isBoundaryFollowChar(chars[j])) {
      const end = consumeHorizontalSpaces(chars, j);
      parts.push(chars.slice(start, end).join(""));
      start = end;
      i = end;
    } else {
      i = j;
    }
  }

  if (start < chars.length) parts.push(chars.slice(start).join(""));
  return parts;
}

function splitByClause(piece: string): string[] {
  const chars = Array.from(piece);
  const parts: string[] = [];
  let start = 0;
  let i = 0;

  const clauseSepLen = (idx: number): number => {
    if (idx >= chars.length) return 0;
    const ch = chars[idx];
    if (ch === "—" && chars[idx + 1] === "—") return 2;
    if (CJK_CLAUSE_SEP_CHARS.has(ch)) return 1;
    if (ASCII_CLAUSE_SEP_CHARS.has(ch) && !isProtectedAsciiClauseSep(chars, idx)) return 1;
    return 0;
  };

  while (i < chars.length) {
    const len = clauseSepLen(i);
    if (len === 0) {
      i += 1;
      continue;
    }
    let j = i + len;
    while (j < chars.length) {
      const nextLen = clauseSepLen(j);
      if (nextLen === 0) break;
      j += nextLen;
    }
    j = consumeClosingWrappers(chars, j);
    const end = consumeHorizontalSpaces(chars, j);
    parts.push(chars.slice(start, end).join(""));
    start = end;
    i = end;
  }

  if (start < chars.length) parts.push(chars.slice(start).join(""));
  return parts;
}

function splitByWhitespace(piece: string): string[] {
  const chars = Array.from(piece);
  const parts: string[] = [];
  let start = 0;
  let i = 0;

  // Preserve any leading horizontal spaces with the first word rather than emitting a blank slice.
  i = consumeHorizontalSpaces(chars, i);
  while (i < chars.length) {
    if (chars[i] !== " " && chars[i] !== "\t") {
      i += 1;
      continue;
    }
    const end = consumeHorizontalSpaces(chars, i);
    parts.push(chars.slice(start, end).join(""));
    start = end;
    i = end;
  }

  if (start < chars.length) parts.push(chars.slice(start).join(""));
  return parts;
}

function tokenizeAtomicUnits(piece: string): string[] {
  const tokens: string[] = [];
  ATOMIC_TOKEN_RE.lastIndex = 0;
  let lastIndex = 0;
  for (const match of piece.matchAll(ATOMIC_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      for (const ch of piece.slice(lastIndex, idx)) tokens.push(ch);
    }
    tokens.push(match[0]);
    lastIndex = idx + match[0].length;
  }
  if (lastIndex < piece.length) {
    for (const ch of piece.slice(lastIndex)) tokens.push(ch);
  }
  return tokens;
}

function hardSplitCodepoints(piece: string, maxUnits: number, maxChars: number): string[] {
  const parts: string[] = [];
  let current = "";
  let currentUnits = 0;
  let currentChars = 0;

  for (const ch of piece) {
    const w = cosyvoiceCharWeight(ch);
    if (current && (currentUnits + w > maxUnits || currentChars + 1 > maxChars)) {
      parts.push(current);
      current = ch;
      currentUnits = w;
      currentChars = 1;
    } else {
      current += ch;
      currentUnits += w;
      currentChars += 1;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function hardSplitByBudget(piece: string, maxUnits: number, maxChars: number): string[] {
  const tokens = tokenizeAtomicUnits(piece);
  const parts: string[] = [];
  let current = "";

  for (const token of tokens) {
    const candidate = current + token;
    if (fitsCosyvoiceBudget(candidate, maxUnits, maxChars)) {
      current = candidate;
      continue;
    }
    if (current) {
      parts.push(current);
      current = "";
    }
    if (fitsCosyvoiceBudget(token, maxUnits, maxChars)) {
      current = token;
    } else {
      const subParts = hardSplitCodepoints(token, maxUnits, maxChars);
      parts.push(...subParts.slice(0, -1));
      current = subParts[subParts.length - 1] ?? "";
    }
  }
  if (current) parts.push(current);
  return parts;
}

const SPLIT_TIERS = [splitBySentenceEnd, splitByClause, splitByWhitespace] as const;

function splitPieceByTiers(
  piece: string,
  maxUnits: number,
  maxChars: number,
  tierIndex = 0,
): string[] {
  if (fitsCosyvoiceBudget(piece, maxUnits, maxChars)) return [piece];
  for (let t = tierIndex; t < SPLIT_TIERS.length; t += 1) {
    const parts = SPLIT_TIERS[t](piece);
    if (parts.length > 1) {
      return parts.flatMap((part) => splitPieceByTiers(part, maxUnits, maxChars, t + 1));
    }
  }
  return hardSplitByBudget(piece, maxUnits, maxChars);
}

/**
 * Splits long TTS text into speech-duration-budgeted segments while keeping sentences, clauses,
 * numbers, versions, domains, and CosyVoice tags intact whenever possible.
 */
export function splitCosyvoiceText(
  text: string,
  options?: { maxUnits?: number; maxChars?: number },
): string[] {
  const maxUnits = options?.maxUnits ?? COSYVOICE_MAX_SEGMENT_UNITS;
  const maxChars = options?.maxChars ?? COSYVOICE_MAX_SEGMENT_CHARS;
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];
  if (fitsCosyvoiceBudget(normalized, maxUnits, maxChars)) return [normalized];

  const rawParagraphs = normalized
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const hasAnySpokenParagraph = rawParagraphs.some(hasSpokenContent);
  const paragraphs = hasAnySpokenParagraph ? rawParagraphs.filter(hasSpokenContent) : rawParagraphs;

  const flattened: Array<{ text: string; paragraphIndex: number }> = [];
  for (let pIdx = 0; pIdx < paragraphs.length; pIdx += 1) {
    const slices = splitPieceByTiers(paragraphs[pIdx], maxUnits, maxChars);
    for (const slice of slices) {
      if (hasSpokenContent(slice)) {
        flattened.push({ text: slice, paragraphIndex: pIdx });
      }
    }
  }

  const packed: string[] = [];
  let current = "";
  let currentParagraph = -1;
  for (const item of flattened) {
    if (!current) {
      current = item.text.trimStart();
      currentParagraph = item.paragraphIndex;
      continue;
    }
    const joiner = item.paragraphIndex === currentParagraph ? "" : "\n";
    const candidate = current + joiner + item.text;
    if (fitsCosyvoiceBudget(candidate.trim(), maxUnits, maxChars)) {
      current = candidate;
      currentParagraph = item.paragraphIndex;
    } else {
      packed.push(current.trim());
      current = item.text.trimStart();
      currentParagraph = item.paragraphIndex;
    }
  }
  if (current.trim()) packed.push(current.trim());

  return packed.length > 0 ? packed : [normalized];
}

export function buildWavHeader(pcmByteLength: number, sampleRate: number): Buffer {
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

/** Parses a standard mono 16-bit PCM RIFF/WAVE buffer into metadata and raw PCM payload. */
export function parseWavPcm(
  bytes: Buffer,
): { sampleRate: number; channels: number; bitDepth: number; pcm: Buffer } | null {
  if (
    bytes.byteLength < 44 ||
    bytes.toString("ascii", 0, 4) !== "RIFF" ||
    bytes.toString("ascii", 8, 12) !== "WAVE"
  ) {
    return null;
  }
  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitDepth = 0;
  let pcm: Buffer | null = null;

  while (offset + 8 <= bytes.byteLength) {
    const chunkId = bytes.toString("ascii", offset, offset + 4);
    const chunkSize = bytes.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(bytes.byteLength, dataStart + chunkSize);
    if (chunkId === "fmt " && chunkSize >= 16 && dataStart + 16 <= bytes.byteLength) {
      audioFormat = bytes.readUInt16LE(dataStart);
      channels = bytes.readUInt16LE(dataStart + 2);
      sampleRate = bytes.readUInt32LE(dataStart + 4);
      bitDepth = bytes.readUInt16LE(dataStart + 14);
    } else if (chunkId === "data") {
      pcm = bytes.subarray(dataStart, dataEnd);
      break;
    }
    offset = dataStart + chunkSize + (chunkSize % 2);
  }

  if (audioFormat !== 1 || channels !== 1 || bitDepth !== 16 || sampleRate < 8000 || !pcm) {
    return null;
  }
  const aligned = pcm.byteLength % 2 === 0 ? pcm : pcm.subarray(0, pcm.byteLength - 1);
  return { sampleRate, channels, bitDepth, pcm: aligned };
}

/** Converts an HTTP(S) base URL to WS(S) while preserving existing WS(S) URLs. */
export function toWebSocketUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.protocol === "http:") url.protocol = "ws:";
  else if (url.protocol === "https:") url.protocol = "wss:";
  else if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new ProviderError("INVALID_ADAPTER_INPUT");
  }
  return url.toString();
}

function inferAudioFormat(filename: string, mimeType: string): string {
  const lower = filename.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot >= 0) {
    const ext = lower.slice(dot + 1);
    if (["wav", "mp3", "pcm", "ogg", "flac", "m4a", "mp4", "webm"].includes(ext)) return ext;
  }
  if (mimeType.includes("wav")) return "wav";
  if (mimeType.includes("mpeg") || mimeType.includes("mp3")) return "mp3";
  if (mimeType.includes("ogg")) return "ogg";
  if (mimeType.includes("flac")) return "flac";
  if (mimeType.includes("mp4") || mimeType.includes("m4a")) return "mp4";
  if (mimeType.includes("webm")) return "webm";
  return "pcm";
}

function parseOptionalHotwords(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  return raw.trim();
}

async function transcribeViaFunAsrWs(
  deployment: Deployment,
  audio: { bytes: Buffer; filename: string; mimeType: string },
  parameters: Record<string, Json>,
  context: AdapterContext,
): Promise<string> {
  const { baseUrl, apiKey } = resolveProviderCredential(deployment, context);
  const wsUrl = toWebSocketUrl(baseUrl);
  const mode =
    parameters.mode === "online" || parameters.mode === "offline" || parameters.mode === "2pass"
      ? parameters.mode
      : "2pass";
  const itn = typeof parameters.itn === "boolean" ? parameters.itn : true;
  const hotwords = parseOptionalHotwords(parameters.hotwords);
  const wavFormat = inferAudioFormat(audio.filename, audio.mimeType);

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const offlineParts: string[] = [];
    const onlineParts: string[] = [];

    const ws = new WebSocket(wsUrl, {
      handshakeTimeout: 10_000,
      ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
    });

    const timeout = setTimeout(() => {
      finishError(new ProviderError("PROVIDER_EXECUTION_UNCERTAIN"));
    }, 120_000);

    const cleanup = () => {
      clearTimeout(timeout);
      context.signal.removeEventListener("abort", onAbort);
    };

    const finishSuccess = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        ws.close();
      } catch {
        /* Ignore close errors after completion. */
      }
      const text = (offlineParts.length ? offlineParts : onlineParts).join("").trim();
      resolve(text);
    };

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        ws.terminate();
      } catch {
        /* Ignore terminate errors. */
      }
      reject(err);
    };

    const onAbort = () => {
      finishError(new ProviderError("EXECUTION_ABORTED"));
    };

    if (context.signal.aborted) {
      onAbort();
      return;
    }
    context.signal.addEventListener("abort", onAbort, { once: true });

    ws.on("open", () => {
      try {
        const handshake: Record<string, unknown> = {
          mode,
          wav_name: audio.filename,
          wav_format: wavFormat,
          is_speaking: true,
          chunk_size: [5, 10, 5],
          audio_fs: 16_000,
          itn,
          ...(hotwords ? { hotwords } : {}),
        };
        ws.send(JSON.stringify(handshake));
        const chunkBytes = 32 * 1024;
        for (let offset = 0; offset < audio.bytes.byteLength; offset += chunkBytes) {
          ws.send(
            audio.bytes.subarray(offset, Math.min(offset + chunkBytes, audio.bytes.byteLength)),
          );
        }
        ws.send(JSON.stringify({ is_speaking: false }));
      } catch {
        finishError(new ProviderError("PROVIDER_EXECUTION_UNCERTAIN"));
      }
    });

    ws.on("message", (rawData) => {
      let msg: { text?: unknown; mode?: unknown; is_final?: unknown };
      try {
        msg = JSON.parse(rawData.toString()) as {
          text?: unknown;
          mode?: unknown;
          is_final?: unknown;
        };
      } catch {
        return;
      }
      if (typeof msg.text === "string" && msg.text) {
        if (msg.mode === "2pass-offline" || msg.mode === "offline") {
          offlineParts.push(msg.text);
        } else {
          onlineParts.push(msg.text);
        }
      }
      if (
        msg.is_final === true &&
        (msg.mode === "2pass-offline" || msg.mode === "offline" || mode === "online")
      ) {
        finishSuccess();
      }
    });

    ws.on("error", () => {
      finishError(new ProviderError("PROVIDER_EXECUTION_UNCERTAIN"));
    });

    ws.on("close", () => {
      if (!settled) finishSuccess();
    });
  });
}

/** Transcribes an in-memory audio buffer via the deployment's HTTP or FunASR WS protocol. */
export async function transcribeAudioBuffer(
  deployment: Deployment,
  audio: { bytes: Buffer; filename: string; mimeType: string },
  parameters: Record<string, Json>,
  context: AdapterContext,
): Promise<string> {
  if (deployment.adapter === "funasr.stream") {
    return transcribeViaFunAsrWs(deployment, audio, parameters, context);
  }
  if (deployment.adapter === "funasr.batch") {
    const form = new FormData();
    form.set(
      "file",
      new File([new Uint8Array(audio.bytes)], audio.filename, { type: audio.mimeType }),
    );
    const response = await providerFetch(deployment, context, "/transcribe", {
      method: "POST",
      body: form,
    });
    const textBytes = await readBoundedBytes(response, 1_000_000);
    return textBytes.toString("utf8").trim();
  }
  if (deployment.adapter === "openai-compatible.transcription") {
    const form = new FormData();
    form.set("model", deployment.model);
    form.set("response_format", "json");
    if (typeof parameters.language === "string") form.set("language", parameters.language);
    form.set(
      "file",
      new File([new Uint8Array(audio.bytes)], audio.filename, { type: audio.mimeType }),
    );
    const response = await providerFetch(deployment, context, "/audio/transcriptions", {
      method: "POST",
      body: form,
    });
    const raw = (await readBoundedJson(response, 1_000_000)) as { text?: unknown };
    if (typeof raw?.text !== "string" || raw.text.length > 1_000_000) {
      throw new ProviderError("INVALID_PROVIDER_OUTPUT");
    }
    return raw.text.trim();
  }
  throw new ProviderError("OPERATION_NOT_SUPPORTED");
}

export type TtsStreamExtras = {
  instruction?: string;
  promptText?: string;
  refText?: string;
  referenceAudio?: { bytes: Buffer; filename: string; mimeType: string };
};

export type TtsStreamEvent =
  | {
      type: "meta";
      format: "pcm_s16le" | "wav" | "mp3";
      sampleRate?: number;
      channels?: number;
      bitDepth?: number;
      totalSegments: number;
    }
  | { type: "segment_start"; index: number; total: number; text?: string }
  | { type: "chunk"; index: number; seq: number; data: Buffer }
  | { type: "segment_end"; index: number; total: number };

const TTS_SEGMENT_TIMEOUT_MS = 300_000;
const COSYVOICE_PROMPT_PREFIX = "You are a helpful assistant.<|endofprompt|>";

type CosyvoiceResolvedPlan = {
  mode: "preset" | "zero_shot" | "instruct" | "cross_lingual";
  voiceId: string;
  warmup: boolean;
  segments: string[];
  promptText: string;
  warnings: string[];
};

function resolveCosyvoicePlan(
  text: string,
  parameters: Record<string, Json>,
  extras?: TtsStreamExtras,
): CosyvoiceResolvedPlan {
  const autoSegment = parameters.autoSegment !== false;
  const maxUnits =
    typeof parameters.maxSegmentUnits === "number" && Number.isFinite(parameters.maxSegmentUnits)
      ? Math.max(20, Math.min(160, Math.round(parameters.maxSegmentUnits)))
      : COSYVOICE_MAX_SEGMENT_UNITS;
  const maxChars = Math.max(COSYVOICE_MAX_SEGMENT_CHARS, maxUnits * 3);
  const trimmed = text.trim();
  if (!trimmed) throw new ProviderError("INVALID_ADAPTER_INPUT");
  const segments = autoSegment ? splitCosyvoiceText(trimmed, { maxUnits, maxChars }) : [trimmed];
  if (!segments.length) throw new ProviderError("INVALID_ADAPTER_INPUT");

  const customVoice =
    typeof parameters.customVoice === "string" ? parameters.customVoice.trim() : "";
  const voiceId = customVoice || String(parameters.voice ?? "warm-companion");
  const warmup = parameters.warmup === true;
  const rawMode =
    parameters.mode === "preset" ||
    parameters.mode === "zero_shot" ||
    parameters.mode === "instruct" ||
    parameters.mode === "cross_lingual"
      ? parameters.mode
      : "auto";
  const hasRef = Boolean(extras?.referenceAudio);
  const promptTextRaw = extras?.promptText?.trim() ?? "";
  const instructionRaw = extras?.instruction?.trim() ?? "";
  const warnings: string[] = [];

  let mode: CosyvoiceResolvedPlan["mode"];
  if (rawMode === "auto") {
    if (!hasRef) {
      mode = "preset";
    } else if (instructionRaw) {
      mode = "instruct";
    } else if (promptTextRaw) {
      mode = "zero_shot";
    } else {
      mode = "cross_lingual";
    }
  } else {
    mode = rawMode;
  }

  if (mode === "preset") {
    if (instructionRaw && !hasRef) {
      warnings.push("CosyVoice 预置音色模式不接受风格指令；如需方言或情绪指令请同时上传参考音频。");
    }
    return { mode, voiceId, warmup, segments, promptText: "", warnings };
  }

  if (!hasRef) {
    throw new ProviderError("INVALID_ADAPTER_INPUT");
  }

  if (mode === "instruct") {
    if (!instructionRaw) throw new ProviderError("INVALID_ADAPTER_INPUT");
    const promptText = promptTextRaw.includes("<|endofprompt|>")
      ? promptTextRaw
      : `You are a helpful assistant. ${instructionRaw}<|endofprompt|>${promptTextRaw}`;
    return { mode, voiceId, warmup, segments, promptText, warnings };
  }

  if (mode === "cross_lingual") {
    const promptText = promptTextRaw.includes("<|endofprompt|>")
      ? promptTextRaw
      : COSYVOICE_PROMPT_PREFIX;
    return { mode, voiceId, warmup, segments, promptText, warnings };
  }

  if (!promptTextRaw) throw new ProviderError("INVALID_ADAPTER_INPUT");
  const promptText = promptTextRaw.includes("<|endofprompt|>")
    ? promptTextRaw
    : `${COSYVOICE_PROMPT_PREFIX}${promptTextRaw}`;
  return { mode, voiceId, warmup, segments, promptText, warnings };
}

function buildCosyvoiceRequestInit(
  plan: CosyvoiceResolvedPlan,
  segment: string,
  referenceAudio?: TtsStreamExtras["referenceAudio"],
): { path: string; init: RequestInit } {
  if (plan.mode === "preset") {
    const params = new URLSearchParams({
      tts_text: segment,
      voice_id: plan.voiceId,
    });
    if (plan.warmup) params.set("warmup", "true");
    return {
      path: "/inference_preset_stream",
      init: {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: params.toString(),
      },
    };
  }
  if (!referenceAudio) throw new ProviderError("INVALID_ADAPTER_INPUT");
  const form = new FormData();
  form.set("tts_text", segment);
  form.set("prompt_text", plan.promptText);
  form.set(
    "prompt_wav",
    new File([new Uint8Array(referenceAudio.bytes)], referenceAudio.filename, {
      type: referenceAudio.mimeType,
    }),
  );
  return {
    path: "/inference_zero_shot_stream",
    init: { method: "POST", body: form },
  };
}

type BreezeResolvedPlan = {
  segments: string[];
  instruction: string;
  refText: string;
  cfgScale: number;
  guidanceScaleRef?: number;
  guidanceScaleIns?: number;
  seed: number;
  maxNewTokens: number;
  temperature: number;
  topP: number;
  topK: number;
  doSample: boolean;
  repetitionPenalty: number;
  speaker: string;
  warnings: string[];
};

function resolveBreezePlan(
  text: string,
  parameters: Record<string, Json>,
  extras?: TtsStreamExtras,
): BreezeResolvedPlan {
  const autoSegment = parameters.autoSegment !== false;
  const maxUnits =
    typeof parameters.maxSegmentUnits === "number" && Number.isFinite(parameters.maxSegmentUnits)
      ? Math.max(40, Math.min(400, Math.round(parameters.maxSegmentUnits)))
      : 160;
  const maxChars = Math.max(400, maxUnits * 3);
  const trimmed = text.trim();
  if (!trimmed) throw new ProviderError("INVALID_ADAPTER_INPUT");
  const segments = autoSegment ? splitCosyvoiceText(trimmed, { maxUnits, maxChars }) : [trimmed];
  if (!segments.length) throw new ProviderError("INVALID_ADAPTER_INPUT");

  const hasRef = Boolean(extras?.referenceAudio);
  const refText = (extras?.refText ?? extras?.promptText ?? "").trim();
  if (hasRef !== Boolean(refText)) {
    throw new ProviderError("INVALID_ADAPTER_INPUT");
  }

  const instruction = extras?.instruction?.trim() ?? "";
  const guidanceScaleRef =
    typeof parameters.guidanceScaleRef === "number" ? parameters.guidanceScaleRef : undefined;
  const guidanceScaleIns =
    typeof parameters.guidanceScaleIns === "number" ? parameters.guidanceScaleIns : undefined;
  if ((guidanceScaleRef !== undefined) !== (guidanceScaleIns !== undefined)) {
    throw new ProviderError("INVALID_ADAPTER_INPUT");
  }
  if (guidanceScaleRef !== undefined && (!hasRef || !instruction)) {
    throw new ProviderError("INVALID_ADAPTER_INPUT");
  }

  const warnings: string[] = [];
  const requestedCfg = typeof parameters.cfgScale === "number" ? parameters.cfgScale : undefined;
  let cfgScale: number;
  if (instruction) {
    cfgScale = requestedCfg ?? 4.0;
  } else {
    if (requestedCfg !== undefined && requestedCfg !== 1) {
      warnings.push("未提供音色设计或语气指令时，Breeze-TTS 2 自动将 cfgScale 调整为 1.0。");
    }
    cfgScale = 1.0;
  }

  return {
    segments,
    instruction,
    refText,
    cfgScale,
    guidanceScaleRef,
    guidanceScaleIns,
    seed: typeof parameters.seed === "number" ? Math.trunc(parameters.seed) : 42,
    maxNewTokens:
      typeof parameters.maxNewTokens === "number" ? Math.trunc(parameters.maxNewTokens) : 1500,
    temperature: typeof parameters.temperature === "number" ? parameters.temperature : 0.9,
    topP: typeof parameters.topP === "number" ? parameters.topP : 1,
    topK: typeof parameters.topK === "number" ? Math.trunc(parameters.topK) : 0,
    doSample: parameters.doSample !== false,
    repetitionPenalty:
      typeof parameters.repetitionPenalty === "number" ? parameters.repetitionPenalty : 1.1,
    speaker:
      typeof parameters.speaker === "string" && parameters.speaker.trim()
        ? parameters.speaker.trim()
        : "S0",
    warnings,
  };
}

function buildBreezeFormData(
  plan: BreezeResolvedPlan,
  segment: string,
  referenceAudio?: TtsStreamExtras["referenceAudio"],
): FormData {
  const form = new FormData();
  form.set("text", segment);
  form.set("cfg_scale", String(plan.cfgScale));
  form.set("seed", String(plan.seed));
  form.set("max_new_tokens", String(plan.maxNewTokens));
  form.set("temperature", String(plan.temperature));
  form.set("top_p", String(plan.topP));
  form.set("top_k", String(plan.topK));
  form.set("do_sample", plan.doSample ? "true" : "false");
  form.set("repetition_penalty", String(plan.repetitionPenalty));
  form.set("speaker", plan.speaker);
  if (plan.instruction) form.set("instruction", plan.instruction);
  if (plan.guidanceScaleRef !== undefined && plan.guidanceScaleIns !== undefined) {
    form.set("guidance_scale_ref", String(plan.guidanceScaleRef));
    form.set("guidance_scale_ins", String(plan.guidanceScaleIns));
  }
  if (referenceAudio) {
    form.set("ref_text", plan.refText);
    form.set(
      "ref_audio",
      new File([new Uint8Array(referenceAudio.bytes)], referenceAudio.filename, {
        type: referenceAudio.mimeType,
      }),
    );
  }
  return form;
}

async function* streamPcmSegments(
  segments: string[],
  context: AdapterContext,
  fetchSegment: (segment: string, index: number) => Promise<Response>,
  sampleRateHeaders: string[],
): AsyncGenerator<TtsStreamEvent> {
  let sampleRate: number | null = null;
  let totalPcmBytes = 0;
  let seq = 0;

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    context.signal.throwIfAborted();
    if (MAX_COSYVOICE_PCM_BYTES - totalPcmBytes < 2) {
      throw new ProviderError("PROVIDER_OUTPUT_TOO_LARGE");
    }

    const response = await fetchSegment(segment, index);
    let rawRateStr: string | null = null;
    for (const h of sampleRateHeaders) {
      const val = response.headers.get(h);
      if (val) {
        rawRateStr = val;
        break;
      }
    }
    const rawRate = Number(rawRateStr ?? "24000");
    const segmentRate =
      Number.isInteger(rawRate) && rawRate >= 8000 && rawRate <= 96000 ? rawRate : 24000;
    if (sampleRate === null) {
      sampleRate = segmentRate;
      yield {
        type: "meta",
        format: "pcm_s16le",
        sampleRate,
        channels: 1,
        bitDepth: 16,
        totalSegments: segments.length,
      };
    } else if (segmentRate !== sampleRate) {
      await response.body?.cancel().catch(() => {});
      throw new ProviderError("INVALID_PROVIDER_OUTPUT");
    }

    if (!response.body) throw new ProviderError("EMPTY_PROVIDER_OUTPUT");
    yield { type: "segment_start", index, total: segments.length, text: segment };

    const reader = response.body.getReader();
    let carry: Buffer | null = null;
    let segmentBytes = 0;
    let finished = false;
    try {
      while (true) {
        context.signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) {
          finished = true;
          break;
        }
        if (!value || value.byteLength === 0) continue;
        let buf = Buffer.from(value);
        if (carry) {
          buf = Buffer.concat([carry, buf]);
          carry = null;
        }
        if (buf.byteLength % 2 !== 0) {
          carry = Buffer.from([buf[buf.byteLength - 1]]);
          buf = buf.subarray(0, buf.byteLength - 1);
        }
        if (buf.byteLength === 0) continue;
        totalPcmBytes += buf.byteLength;
        if (totalPcmBytes > MAX_COSYVOICE_PCM_BYTES) {
          throw new ProviderError("PROVIDER_OUTPUT_TOO_LARGE");
        }
        segmentBytes += buf.byteLength;
        seq += 1;
        yield { type: "chunk", index, seq, data: buf };
      }
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      context.signal.throwIfAborted();
      throw new ProviderError("PROVIDER_EXECUTION_UNCERTAIN");
    } finally {
      if (!finished) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }

    if (segmentBytes < 2) throw new ProviderError("EMPTY_PROVIDER_OUTPUT");
    yield { type: "segment_end", index, total: segments.length };
  }
}

/** Streams synthesized audio chunks from cosyvoice.preset, breeze.tts, or openai-compatible.speech. */
export async function* streamSpeechSynthesis(
  deployment: Deployment,
  text: string,
  parameters: Record<string, Json>,
  context: AdapterContext,
  extras?: TtsStreamExtras,
): AsyncGenerator<TtsStreamEvent> {
  if (deployment.adapter === "cosyvoice.preset") {
    const plan = resolveCosyvoicePlan(text, parameters, extras);
    yield* streamPcmSegments(
      plan.segments,
      context,
      (segment) => {
        const req = buildCosyvoiceRequestInit(plan, segment, extras?.referenceAudio);
        return providerFetch(deployment, context, req.path, req.init, TTS_SEGMENT_TIMEOUT_MS);
      },
      ["x-audio-sample-rate", "x-sample-rate"],
    );
    return;
  }

  if (deployment.adapter === "breeze.tts") {
    const plan = resolveBreezePlan(text, parameters, extras);
    yield* streamPcmSegments(
      plan.segments,
      context,
      (segment) =>
        providerFetch(
          deployment,
          context,
          "/v1/audio/speech",
          {
            method: "POST",
            body: buildBreezeFormData(plan, segment, extras?.referenceAudio),
          },
          TTS_SEGMENT_TIMEOUT_MS,
        ),
      ["x-sample-rate", "x-audio-sample-rate"],
    );
    return;
  }

  if (deployment.adapter === "openai-compatible.speech") {
    const format: "wav" | "mp3" = parameters.format === "mp3" ? "mp3" : "wav";
    const response = await providerFetch(deployment, context, "/audio/speech", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: deployment.model,
        input: text,
        voice: String(parameters.voice ?? "alloy"),
        speed: Number(parameters.speed ?? 1),
        response_format: format,
      }),
    });
    if (!response.body) throw new ProviderError("EMPTY_PROVIDER_OUTPUT");

    const reader = response.body.getReader();
    const minBytes = format === "wav" ? 12 : 3;
    const errCode =
      format === "wav" ? "PROVIDER_DID_NOT_RETURN_WAV" : "PROVIDER_DID_NOT_RETURN_MP3";
    let header: Buffer | null = Buffer.alloc(0);
    let seq = 0;
    let totalBytes = 0;
    let finished = false;
    try {
      while (true) {
        context.signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) {
          finished = true;
          break;
        }
        if (!value || value.byteLength === 0) continue;
        if (header) {
          header = Buffer.concat([header, Buffer.from(value)]);
          if (header.byteLength < minBytes) continue;
          if (!matchesAudioHeader(header, format)) throw new ProviderError(errCode);
          yield { type: "meta", format, totalSegments: 1 };
          yield { type: "segment_start", index: 0, total: 1 };
          totalBytes += header.byteLength;
          seq += 1;
          yield { type: "chunk", index: 0, seq, data: header };
          header = null;
          continue;
        }
        const chunk = Buffer.from(value);
        totalBytes += chunk.byteLength;
        if (totalBytes > MAX_COSYVOICE_PCM_BYTES) {
          throw new ProviderError("PROVIDER_OUTPUT_TOO_LARGE");
        }
        seq += 1;
        yield { type: "chunk", index: 0, seq, data: chunk };
      }
      if (header) throw new ProviderError(errCode);
      yield { type: "segment_end", index: 0, total: 1 };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      context.signal.throwIfAborted();
      throw new ProviderError("PROVIDER_EXECUTION_UNCERTAIN");
    } finally {
      if (!finished) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    return;
  }

  throw new ProviderError("OPERATION_NOT_SUPPORTED");
}

export const funasrStreamAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const input = inputs.find((item) => item.slot === "audio");
    if (input?.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");

    const bytes = await readStreamToBuffer(
      input.open(),
      Math.min(input.byteSize, MAX_FUNASR_AUDIO_BYTES),
      context.signal,
    );
    await context.progress("calling_model");
    const text = await transcribeViaFunAsrWs(
      deployment,
      { bytes, filename: input.filename, mimeType: input.mimeType },
      parameters,
      context,
    );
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

async function readTtsExtrasFromInputs(
  inputs: Parameters<ModelAdapter["start"]>[1],
  signal: AbortSignal,
  maxRefBytes: number,
): Promise<{ text: string; extras: TtsStreamExtras }> {
  const textInput = inputs.find((item) => item.slot === "text");
  if (textInput?.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");
  const instructionInput = inputs.find((item) => item.slot === "instruction");
  const promptTextInput = inputs.find((item) => item.slot === "prompt_text");
  const refTextInput = inputs.find((item) => item.slot === "ref_text");
  const refAudioInput = inputs.find((item) => item.slot === "reference_audio");

  const extras: TtsStreamExtras = {};
  if (instructionInput) {
    if (instructionInput.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");
    extras.instruction = instructionInput.text;
  }
  if (promptTextInput) {
    if (promptTextInput.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");
    extras.promptText = promptTextInput.text;
  }
  if (refTextInput) {
    if (refTextInput.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");
    extras.refText = refTextInput.text;
  }
  if (refAudioInput) {
    if (refAudioInput.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const bytes = await readStreamToBuffer(
      refAudioInput.open(),
      Math.min(refAudioInput.byteSize, maxRefBytes),
      signal,
    );
    extras.referenceAudio = {
      bytes,
      filename: refAudioInput.filename,
      mimeType: refAudioInput.mimeType,
    };
  }
  return { text: textInput.text, extras };
}

async function emitPcmWavFromSegments(
  segments: string[],
  context: AdapterContext,
  fetchSegment: (segment: string) => Promise<Response>,
  sampleRateHeaders: string[],
): Promise<void> {
  let sampleRate: number | null = null;
  const pcmSegments: Buffer[] = [];
  let totalPcmBytes = 0;

  for (const segment of segments) {
    context.signal.throwIfAborted();
    const remainingBytes = MAX_COSYVOICE_PCM_BYTES - totalPcmBytes;
    if (remainingBytes < 2) throw new ProviderError("PROVIDER_OUTPUT_TOO_LARGE");

    const response = await fetchSegment(segment);
    let rawRateStr: string | null = null;
    for (const h of sampleRateHeaders) {
      const val = response.headers.get(h);
      if (val) {
        rawRateStr = val;
        break;
      }
    }
    const rawRate = Number(rawRateStr ?? "24000");
    const segmentRate =
      Number.isInteger(rawRate) && rawRate >= 8000 && rawRate <= 96000 ? rawRate : 24000;
    if (sampleRate === null) {
      sampleRate = segmentRate;
    } else if (segmentRate !== sampleRate) {
      await response.body?.cancel().catch(() => {});
      throw new ProviderError("INVALID_PROVIDER_OUTPUT");
    }

    let pcm = await readBoundedBytes(response, remainingBytes);
    if (pcm.byteLength < 2) throw new ProviderError("EMPTY_PROVIDER_OUTPUT");
    // Align each segment to 16-bit samples so an odd-byte chunk cannot shift later audio.
    if (pcm.byteLength % 2 !== 0) pcm = pcm.subarray(0, pcm.byteLength - 1);

    pcmSegments.push(pcm);
    totalPcmBytes += pcm.byteLength;
  }

  if (sampleRate === null || totalPcmBytes < 2) {
    throw new ProviderError("EMPTY_PROVIDER_OUTPUT");
  }

  const header = buildWavHeader(totalPcmBytes, sampleRate);
  async function* wavStream(): AsyncGenerator<Uint8Array> {
    yield header;
    for (const chunk of pcmSegments) yield chunk;
  }

  await context.emit({
    kind: "audio",
    filename: "speech.wav",
    mimeType: "audio/wav",
    body: wavStream(),
  });
}

export const cosyvoicePresetAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const { text, extras } = await readTtsExtrasFromInputs(
      inputs,
      context.signal,
      20 * 1024 * 1024,
    );
    const plan = resolveCosyvoicePlan(text, parameters, extras);

    await context.progress("calling_model");
    await emitPcmWavFromSegments(
      plan.segments,
      context,
      (segment) => {
        const req = buildCosyvoiceRequestInit(plan, segment, extras.referenceAudio);
        return providerFetch(deployment, context, req.path, req.init, TTS_SEGMENT_TIMEOUT_MS);
      },
      ["x-audio-sample-rate", "x-sample-rate"],
    );
    return { state: "completed", warnings: plan.warnings };
  },
};

export const breezeTtsAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const { text, extras } = await readTtsExtrasFromInputs(
      inputs,
      context.signal,
      25 * 1024 * 1024,
    );
    const plan = resolveBreezePlan(text, parameters, extras);

    await context.progress("calling_model");
    await emitPcmWavFromSegments(
      plan.segments,
      context,
      (segment) =>
        providerFetch(
          deployment,
          context,
          "/v1/audio/speech",
          {
            method: "POST",
            body: buildBreezeFormData(plan, segment, extras.referenceAudio),
          },
          TTS_SEGMENT_TIMEOUT_MS,
        ),
      ["x-sample-rate", "x-audio-sample-rate"],
    );
    return { state: "completed", warnings: plan.warnings };
  },
};
