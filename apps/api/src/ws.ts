import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import {
  buildWavHeader,
  ProviderError,
  streamSpeechSynthesis,
  type TtsStreamExtras,
  toWebSocketUrl,
  transcribeAudioBuffer,
} from "@modalplane/adapters";
import { getDescriptor } from "@modalplane/adapters/descriptors";
import { DomainError } from "@modalplane/core";
import type { AdapterContext, Deployment, Json, UserRole } from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import { user } from "@modalplane/database/schema";
import { getDeployment } from "@modalplane/runtime/catalog";
import type { Environment } from "@modalplane/runtime/config";
import { loadUserEffectiveQuotas } from "@modalplane/runtime/quotas";
import { resolveDeploymentApiKey } from "@modalplane/runtime/secrets";
import type { LocalStorage } from "@modalplane/storage";
import { eq } from "drizzle-orm";
import WebSocket, { WebSocketServer } from "ws";
import { z } from "zod";
import type { Auth } from "./auth.ts";
import { verifyBearerApiKey } from "./service.ts";
import { resolveTtsStreamExtras, type StreamLimiter } from "./stream.ts";
import { loadLiveCatalog } from "./tasks.ts";

const HEARTBEAT_INTERVAL_MS = 25_000;
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_WS_PAYLOAD_BYTES = 1024 * 1024;
const MAX_UTTERANCE_BYTES = 10 * 1024 * 1024;
const TTS_FORCE_SPLIT_CHARS = 160;
const TTS_SENTENCE_END_RE = /([。！？…\n]+|[.!?]+(?=\s|$))/;

export type UpgradeCapableServer = {
  on(
    event: "upgrade",
    listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void,
  ): unknown;
  off?(
    event: "upgrade",
    listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void,
  ): unknown;
};

type WsDeps = {
  db: Database;
  env: Environment;
  auth: Auth;
  storage?: LocalStorage;
  catalog: Map<string, Deployment>;
  limiter: StreamLimiter;
};

type WsIdentity = {
  ownerId: string;
  ownerRole: UserRole;
  authType: "session" | "apiKey";
};

/** Computes normalized RMS energy [0, 1] for a signed 16-bit little-endian PCM buffer. */
export function computePcm16Rms(chunk: Buffer): number {
  const samples = Math.floor(chunk.byteLength / 2);
  if (samples <= 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples; i += 1) {
    const normalized = chunk.readInt16LE(i * 2) / 32_768;
    sumSq += normalized * normalized;
  }
  return Math.sqrt(sumSq / samples);
}

/** Extracts completed sentences from a streaming TTS buffer while leaving the partial tail buffered. */
export function drainTtsSentences(
  buffer: string,
  flushAll = false,
): { ready: string[]; rest: string } {
  const ready: string[] = [];
  let rest = buffer;

  while (rest.length > 0) {
    const match = TTS_SENTENCE_END_RE.exec(rest);
    if (match && match.index !== undefined) {
      const end = match.index + match[0].length;
      const chunk = rest.slice(0, end).trim();
      rest = rest.slice(end);
      if (chunk) ready.push(chunk);
      continue;
    }
    if (rest.length >= TTS_FORCE_SPLIT_CHARS) {
      const clauseMatch = /[，；：、,;:\s]/.exec(rest.slice(60));
      const cutAt = clauseMatch ? 60 + clauseMatch.index + 1 : TTS_FORCE_SPLIT_CHARS;
      const chunk = rest.slice(0, cutAt).trim();
      rest = rest.slice(cutAt);
      if (chunk) ready.push(chunk);
      continue;
    }
    break;
  }

  if (flushAll) {
    const tail = rest.trim();
    if (tail) ready.push(tail);
    rest = "";
  }
  return { ready, rest };
}

function headersFromIncoming(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(key, value);
    else if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    }
  }
  return headers;
}

function rejectUpgrade(socket: Duplex, status: number, code: string) {
  const text =
    status === 401
      ? "Unauthorized"
      : status === 403
        ? "Forbidden"
        : status === 429
          ? "Too Many Requests"
          : status === 404
            ? "Not Found"
            : "Bad Request";
  const body = JSON.stringify({ error: { code } });
  socket.write(
    `HTTP/1.1 ${status} ${text}\r\n` +
      "Content-Type: application/json\r\n" +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      "Connection: close\r\n\r\n" +
      body,
  );
  socket.destroy();
}

async function authenticateUpgradeRequest(
  req: IncomingMessage,
  { db, auth, env }: Pick<WsDeps, "db" | "auth" | "env">,
): Promise<WsIdentity> {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (
    url.searchParams.has("apiKey") ||
    url.searchParams.has("api_key") ||
    url.searchParams.has("token")
  ) {
    throw new DomainError("INVALID_REQUEST", 400);
  }

  const authHeader = req.headers.authorization;
  if (authHeader !== undefined) {
    const identity = await verifyBearerApiKey(auth, db, authHeader);
    return { ownerId: identity.ownerId, ownerRole: identity.ownerRole, authType: "apiKey" };
  }

  if (req.headers.origin !== env.WEB_ORIGIN) {
    throw new DomainError("INVALID_ORIGIN", 403);
  }
  const session = await auth.api.getSession({ headers: headersFromIncoming(req) });
  if (!session) throw new DomainError("UNAUTHENTICATED", 401);
  const [accountRow] = await db
    .select({ role: user.role })
    .from(user)
    .where(eq(user.id, session.user.id));
  if (!accountRow) throw new DomainError("UNAUTHENTICATED", 401);
  return {
    ownerId: session.user.id,
    ownerRole: accountRow.role === "admin" ? "admin" : "user",
    authType: "session",
  };
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(payload));
}

function sendBinary(ws: WebSocket, data: Uint8Array) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(data);
}

function errorCodeFrom(error: unknown): string {
  if (error instanceof DomainError || error instanceof ProviderError) return error.code;
  if (error instanceof z.ZodError || error instanceof SyntaxError) return "INVALID_REQUEST";
  return "EXECUTION_FAILED";
}

function makeWsContext(
  deployment: Deployment,
  env: Environment,
  signal: AbortSignal,
): AdapterContext {
  return {
    signal,
    progress: async () => undefined,
    emit: async () => {
      throw new DomainError("INVALID_ADAPTER_OUTPUT", 500);
    },
    resolveApiKey: () => resolveDeploymentApiKey(deployment, env.BETTER_AUTH_SECRET),
  };
}

const ttsStartSchema = z.strictObject({
  type: z.literal("start"),
  deploymentId: z.string().min(1).max(80),
  parameters: z.record(z.string(), z.json()).default({}),
  instruction: z.string().max(2000).optional(),
  promptText: z.string().max(2000).optional(),
  refText: z.string().max(2000).optional(),
  referenceAssetId: z.uuid().optional(),
});

const ttsClientMessageSchema = z.discriminatedUnion("type", [
  ttsStartSchema,
  z.strictObject({ type: z.literal("text"), text: z.string().max(32_000) }),
  z.strictObject({ type: z.literal("flush") }),
  z.strictObject({ type: z.literal("cancel") }),
  z.strictObject({ type: z.literal("end") }),
]);

function handleTtsWebSocket(ws: WebSocket, deps: WsDeps, ownerId: string, release: () => void) {
  let deployment: Deployment | null = null;
  let parameters: Record<string, Json> = {};
  let extras: TtsStreamExtras = {};
  let maxChars = 4000;
  let textBuffer = "";
  let generation = 0;
  let activeAbort: AbortController | null = null;
  let segmentCounter = 0;
  let totalBytes = 0;
  let queue: Promise<void> = Promise.resolve();
  let closing = false;
  let metaSentForGen = -1;

  const enqueueText = (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || !deployment) return;
    const dep = deployment;
    const myGen = generation;
    queue = queue.then(async () => {
      if (closing || myGen !== generation || ws.readyState !== WebSocket.OPEN) return;
      const controller = new AbortController();
      activeAbort = controller;
      const context = makeWsContext(dep, deps.env, controller.signal);
      try {
        for await (const event of streamSpeechSynthesis(
          dep,
          trimmed,
          parameters,
          context,
          extras,
        )) {
          if (
            myGen !== generation ||
            controller.signal.aborted ||
            ws.readyState !== WebSocket.OPEN
          ) {
            return;
          }
          if (event.type === "meta") {
            if (metaSentForGen !== myGen) {
              metaSentForGen = myGen;
              sendJson(ws, {
                type: "audio_meta",
                format: event.format,
                ...(event.sampleRate ? { sampleRate: event.sampleRate } : {}),
                ...(event.channels ? { channels: event.channels } : {}),
                ...(event.bitDepth ? { bitDepth: event.bitDepth } : {}),
              });
            }
          } else if (event.type === "segment_start") {
            sendJson(ws, {
              type: "segment_start",
              index: segmentCounter,
              ...(event.text ? { text: event.text } : {}),
            });
          } else if (event.type === "chunk") {
            totalBytes += event.data.byteLength;
            sendBinary(ws, event.data);
          } else if (event.type === "segment_end") {
            sendJson(ws, { type: "segment_end", index: segmentCounter });
            segmentCounter += 1;
          }
        }
      } catch (error) {
        if (!controller.signal.aborted && myGen === generation) {
          sendJson(ws, { type: "error", code: errorCodeFrom(error) });
        }
      } finally {
        if (activeAbort === controller) activeAbort = null;
      }
    });
  };

  const cleanup = () => {
    closing = true;
    generation += 1;
    activeAbort?.abort();
    activeAbort = null;
    textBuffer = "";
    release();
  };

  ws.on("close", cleanup);
  ws.on("error", cleanup);

  ws.on("message", async (raw, isBinary) => {
    if (isBinary) {
      sendJson(ws, { type: "error", code: "INVALID_REQUEST" });
      return;
    }
    let msg: z.infer<typeof ttsClientMessageSchema>;
    try {
      msg = ttsClientMessageSchema.parse(JSON.parse(raw.toString()));
    } catch (error) {
      sendJson(ws, { type: "error", code: errorCodeFrom(error) });
      return;
    }

    if (msg.type === "start") {
      if (deployment) {
        sendJson(ws, { type: "error", code: "INVALID_REQUEST" });
        return;
      }
      try {
        const live = await loadLiveCatalog(deps.db, deps.catalog);
        const found = getDeployment(live, msg.deploymentId);
        if (found.operation !== "audio.synthesize") {
          throw new DomainError("OPERATION_NOT_SUPPORTED", 400);
        }
        if (!found.streaming?.includes("ws")) {
          throw new DomainError("STREAMING_NOT_SUPPORTED", 400);
        }
        const textSlot = found.inputs.find((s) => s.type === "text" && s.name === "text");
        maxChars = textSlot?.type === "text" ? textSlot.maxChars : 4000;
        parameters = getDescriptor(found.adapter).parameters.parse(msg.parameters) as Record<
          string,
          Json
        >;
        extras = await resolveTtsStreamExtras(deps.db, deps.storage, found, ownerId, msg);
        deployment = found;
        sendJson(ws, { type: "ready", deploymentId: found.id });
      } catch (error) {
        sendJson(ws, { type: "error", code: errorCodeFrom(error) });
      }
      return;
    }

    if (!deployment) {
      sendJson(ws, { type: "error", code: "INVALID_REQUEST" });
      return;
    }

    if (msg.type === "text") {
      if (textBuffer.length + msg.text.length > maxChars * 4) {
        sendJson(ws, { type: "error", code: "TEXT_LIMIT_EXCEEDED" });
        return;
      }
      const drained = drainTtsSentences(textBuffer + msg.text, false);
      textBuffer = drained.rest;
      for (const sentence of drained.ready) enqueueText(sentence);
      return;
    }

    if (msg.type === "flush") {
      const drained = drainTtsSentences(textBuffer, true);
      textBuffer = "";
      for (const sentence of drained.ready) enqueueText(sentence);
      const myGen = generation;
      queue = queue.then(() => {
        if (!closing && myGen === generation) sendJson(ws, { type: "flushed" });
      });
      return;
    }

    if (msg.type === "cancel") {
      generation += 1;
      textBuffer = "";
      activeAbort?.abort();
      activeAbort = null;
      queue = Promise.resolve();
      sendJson(ws, { type: "canceled" });
      return;
    }

    if (msg.type === "end") {
      const drained = drainTtsSentences(textBuffer, true);
      textBuffer = "";
      for (const sentence of drained.ready) enqueueText(sentence);
      const myGen = generation;
      queue = queue.then(() => {
        if (!closing && myGen === generation) {
          sendJson(ws, { type: "done", totalBytes, totalSegments: segmentCounter });
          try {
            ws.close(1000, "done");
          } catch {
            /* Ignore close error. */
          }
        }
      });
    }
  });
}

const asrVadSchema = z.strictObject({
  silenceMs: z.number().int().min(200).max(5000).default(700),
  minSpeechMs: z.number().int().min(100).max(3000).default(300),
  maxSegmentMs: z.number().int().min(2000).max(30_000).default(15_000),
  energyThreshold: z.number().min(0.001).max(0.5).default(0.012),
});

const asrClientMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("start"),
    deploymentId: z.string().min(1).max(80),
    sampleRate: z.number().int().min(8000).max(48_000).default(16_000),
    channels: z.literal(1).default(1),
    encoding: z.literal("pcm_s16le").default("pcm_s16le"),
    parameters: z.record(z.string(), z.json()).default({}),
    vad: asrVadSchema.optional(),
    interimIntervalMs: z.number().int().min(0).max(10_000).default(1500),
  }),
  z.strictObject({ type: z.literal("commit") }),
  z.strictObject({ type: z.literal("end") }),
]);

function handleAsrWebSocket(ws: WebSocket, deps: WsDeps, release: () => void) {
  let deployment: Deployment | null = null;
  let parameters: Record<string, Json> = {};
  let sampleRate = 16_000;
  let vad = asrVadSchema.parse({});
  let interimIntervalMs = 1500;
  let closing = false;
  let upstreamWs: WebSocket | null = null;
  let nativeOfflineParts: string[] = [];
  let nativeOnlineParts: string[] = [];
  let nativeSegmentId = 0;

  // Server-side VAD state (used for funasr.batch & openai-compatible.transcription)
  let inSpeech = false;
  let speechBytes = 0;
  let silenceBytes = 0;
  let preRollChunks: Buffer[] = [];
  let preRollBytes = 0;
  let utteranceChunks: Buffer[] = [];
  let utteranceBytes = 0;
  let activeSegmentId = 0;
  const finalizedSegments = new Set<number>();
  const finalTexts: Array<{ segmentId: number; text: string }> = [];
  let lastInterimAt = 0;
  let interimInFlight = false;
  let finalizeQueue: Promise<void> = Promise.resolve();
  const activeAbort = new AbortController();

  const bytesPerMs = () => (sampleRate * 2) / 1000;
  const preRollLimitBytes = () => Math.floor(300 * bytesPerMs());

  const resetUtterance = () => {
    inSpeech = false;
    speechBytes = 0;
    silenceBytes = 0;
    utteranceChunks = [];
    utteranceBytes = 0;
  };

  const finalizeUtterance = (forceEmitEnd = false) => {
    if (utteranceBytes < 2) {
      resetUtterance();
      return;
    }
    const minBytes = Math.floor(vad.minSpeechMs * bytesPerMs());
    const pcmRaw = Buffer.concat(utteranceChunks);
    const pcm = pcmRaw.byteLength % 2 === 0 ? pcmRaw : pcmRaw.subarray(0, pcmRaw.byteLength - 1);
    const segId = activeSegmentId;
    activeSegmentId += 1;
    const wasSpeaking = inSpeech;
    resetUtterance();

    if (wasSpeaking || forceEmitEnd) {
      sendJson(ws, { type: "speech_end", segmentId: segId });
    }
    if (pcm.byteLength < minBytes && !forceEmitEnd) return;
    if (!deployment) return;
    const dep = deployment;
    finalizedSegments.add(segId);
    const durationMs = Math.round(pcm.byteLength / bytesPerMs());

    finalizeQueue = finalizeQueue.then(async () => {
      if (closing || ws.readyState !== WebSocket.OPEN) return;
      try {
        const wav = Buffer.concat([buildWavHeader(pcm.byteLength, sampleRate), pcm]);
        const text = await transcribeAudioBuffer(
          dep,
          { bytes: wav, filename: `seg-${segId}.wav`, mimeType: "audio/wav" },
          parameters,
          makeWsContext(dep, deps.env, activeAbort.signal),
        );
        if (closing || ws.readyState !== WebSocket.OPEN) return;
        finalTexts.push({ segmentId: segId, text });
        sendJson(ws, { type: "final", segmentId: segId, text, durationMs });
      } catch (error) {
        if (!activeAbort.signal.aborted && !closing) {
          sendJson(ws, { type: "error", code: errorCodeFrom(error) });
        }
      }
    });
  };

  const maybeRunInterim = () => {
    if (
      !deployment ||
      !inSpeech ||
      interimIntervalMs <= 0 ||
      interimInFlight ||
      Date.now() - lastInterimAt < interimIntervalMs ||
      utteranceBytes < Math.floor(vad.minSpeechMs * bytesPerMs())
    ) {
      return;
    }
    const dep = deployment;
    const segId = activeSegmentId;
    const pcmRaw = Buffer.concat(utteranceChunks);
    const pcm = pcmRaw.byteLength % 2 === 0 ? pcmRaw : pcmRaw.subarray(0, pcmRaw.byteLength - 1);
    interimInFlight = true;
    lastInterimAt = Date.now();
    void (async () => {
      try {
        const wav = Buffer.concat([buildWavHeader(pcm.byteLength, sampleRate), pcm]);
        const text = await transcribeAudioBuffer(
          dep,
          { bytes: wav, filename: `interim-${segId}.wav`, mimeType: "audio/wav" },
          parameters,
          makeWsContext(dep, deps.env, activeAbort.signal),
        );
        if (
          text &&
          !closing &&
          !finalizedSegments.has(segId) &&
          segId === activeSegmentId &&
          ws.readyState === WebSocket.OPEN
        ) {
          sendJson(ws, { type: "partial", segmentId: segId, text });
        }
      } catch {
        /* Interim failures are non-fatal; final utterance pass handles errors. */
      } finally {
        interimInFlight = false;
      }
    })();
  };

  const handleVadChunk = (chunk: Buffer) => {
    const aligned = chunk.byteLength % 2 === 0 ? chunk : chunk.subarray(0, chunk.byteLength - 1);
    if (aligned.byteLength < 2) return;
    const rms = computePcm16Rms(aligned);
    const voiced = rms >= vad.energyThreshold;

    if (!inSpeech) {
      preRollChunks.push(aligned);
      preRollBytes += aligned.byteLength;
      while (preRollBytes > preRollLimitBytes() && preRollChunks.length > 1) {
        const dropped = preRollChunks.shift();
        if (dropped) preRollBytes -= dropped.byteLength;
      }
      if (voiced) {
        inSpeech = true;
        speechBytes = aligned.byteLength;
        silenceBytes = 0;
        utteranceChunks = [...preRollChunks];
        utteranceBytes = preRollBytes;
        preRollChunks = [];
        preRollBytes = 0;
        lastInterimAt = Date.now();
        sendJson(ws, { type: "speech_start", segmentId: activeSegmentId });
      }
      return;
    }

    utteranceChunks.push(aligned);
    utteranceBytes += aligned.byteLength;
    if (voiced) {
      speechBytes += aligned.byteLength;
      silenceBytes = 0;
      maybeRunInterim();
    } else {
      silenceBytes += aligned.byteLength;
      const silenceLimit = Math.floor(vad.silenceMs * bytesPerMs());
      if (silenceBytes >= silenceLimit) {
        finalizeUtterance(false);
        return;
      }
    }

    const maxSegBytes = Math.min(MAX_UTTERANCE_BYTES, Math.floor(vad.maxSegmentMs * bytesPerMs()));
    if (utteranceBytes >= maxSegBytes && speechBytes > 0) {
      finalizeUtterance(true);
    }
  };

  const openNativeFunAsr = (dep: Deployment) => {
    const conn = dep.connection;
    if (!conn) throw new ProviderError("PROVIDER_NOT_CONFIGURED");
    const apiKey = resolveDeploymentApiKey(dep, deps.env.BETTER_AUTH_SECRET);
    if (!apiKey && dep.locality === "external") {
      throw new ProviderError("PROVIDER_CREDENTIAL_MISSING");
    }
    const wsUrl = toWebSocketUrl(conn.baseUrl);
    const mode =
      parameters.mode === "online" || parameters.mode === "offline" || parameters.mode === "2pass"
        ? parameters.mode
        : "2pass";
    const itn = typeof parameters.itn === "boolean" ? parameters.itn : true;
    const hotwords =
      typeof parameters.hotwords === "string" && parameters.hotwords.trim()
        ? parameters.hotwords.trim()
        : undefined;

    const up = new WebSocket(wsUrl, {
      handshakeTimeout: 10_000,
      ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
    });
    upstreamWs = up;
    nativeOfflineParts = [];
    nativeOnlineParts = [];
    nativeSegmentId = 0;

    up.on("open", () => {
      up.send(
        JSON.stringify({
          mode,
          wav_name: "stream.pcm",
          wav_format: "pcm",
          is_speaking: true,
          chunk_size: [5, 10, 5],
          audio_fs: sampleRate,
          itn,
          ...(hotwords ? { hotwords } : {}),
        }),
      );
      sendJson(ws, { type: "ready", mode: "native", sampleRate, deploymentId: dep.id });
    });

    up.on("message", (raw) => {
      let msg: { text?: unknown; mode?: unknown; is_final?: unknown };
      try {
        msg = JSON.parse(raw.toString()) as {
          text?: unknown;
          mode?: unknown;
          is_final?: unknown;
        };
      } catch {
        return;
      }
      if (typeof msg.text === "string" && msg.text) {
        if (msg.mode === "2pass-offline" || msg.mode === "offline") {
          nativeOfflineParts.push(msg.text);
          sendJson(ws, { type: "final", segmentId: nativeSegmentId, text: msg.text });
          nativeSegmentId += 1;
        } else {
          nativeOnlineParts.push(msg.text);
          sendJson(ws, { type: "partial", segmentId: nativeSegmentId, text: msg.text });
        }
      }
      if (
        msg.is_final === true &&
        (msg.mode === "2pass-offline" || msg.mode === "offline" || mode === "online")
      ) {
        const text = (nativeOfflineParts.length ? nativeOfflineParts : nativeOnlineParts)
          .join("")
          .trim();
        sendJson(ws, { type: "done", text, segments: nativeSegmentId });
        try {
          ws.close(1000, "done");
        } catch {
          /* Ignore close error. */
        }
      }
    });

    up.on("error", () => {
      if (!closing) sendJson(ws, { type: "error", code: "PROVIDER_EXECUTION_UNCERTAIN" });
    });

    up.on("close", () => {
      if (!closing && ws.readyState === WebSocket.OPEN) {
        const text = (nativeOfflineParts.length ? nativeOfflineParts : nativeOnlineParts)
          .join("")
          .trim();
        sendJson(ws, { type: "done", text, segments: nativeSegmentId });
        try {
          ws.close(1000, "done");
        } catch {
          /* Ignore close error. */
        }
      }
    });
  };

  const cleanup = () => {
    closing = true;
    activeAbort.abort();
    if (upstreamWs) {
      try {
        upstreamWs.terminate();
      } catch {
        /* Ignore terminate error. */
      }
      upstreamWs = null;
    }
    resetUtterance();
    release();
  };

  ws.on("close", cleanup);
  ws.on("error", cleanup);

  ws.on("message", async (raw, isBinary) => {
    if (isBinary) {
      if (!deployment) {
        sendJson(ws, { type: "error", code: "INVALID_REQUEST" });
        return;
      }
      const chunk = Buffer.isBuffer(raw)
        ? raw
        : Array.isArray(raw)
          ? Buffer.concat(raw)
          : Buffer.from(raw);
      if (deployment.adapter === "funasr.stream") {
        if (upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(chunk);
        }
      } else {
        handleVadChunk(chunk);
      }
      return;
    }

    let msg: z.infer<typeof asrClientMessageSchema>;
    try {
      msg = asrClientMessageSchema.parse(JSON.parse(raw.toString()));
    } catch (error) {
      sendJson(ws, { type: "error", code: errorCodeFrom(error) });
      return;
    }

    if (msg.type === "start") {
      if (deployment) {
        sendJson(ws, { type: "error", code: "INVALID_REQUEST" });
        return;
      }
      try {
        const live = await loadLiveCatalog(deps.db, deps.catalog);
        const found = getDeployment(live, msg.deploymentId);
        if (found.operation !== "audio.transcribe") {
          throw new DomainError("OPERATION_NOT_SUPPORTED", 400);
        }
        if (!found.streaming?.includes("ws")) {
          throw new DomainError("STREAMING_NOT_SUPPORTED", 400);
        }
        sampleRate = msg.sampleRate;
        if (msg.vad) vad = msg.vad;
        interimIntervalMs = msg.interimIntervalMs;
        parameters = getDescriptor(found.adapter).parameters.parse(msg.parameters) as Record<
          string,
          Json
        >;
        deployment = found;
        if (found.adapter === "funasr.stream") {
          openNativeFunAsr(found);
        } else {
          sendJson(ws, { type: "ready", mode: "vad", sampleRate, deploymentId: found.id });
        }
      } catch (error) {
        sendJson(ws, { type: "error", code: errorCodeFrom(error) });
      }
      return;
    }

    if (!deployment) {
      sendJson(ws, { type: "error", code: "INVALID_REQUEST" });
      return;
    }

    if (msg.type === "commit") {
      if (deployment.adapter === "funasr.stream") {
        if (upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(JSON.stringify({ is_speaking: false }));
        }
      } else {
        finalizeUtterance(true);
      }
      return;
    }

    if (msg.type === "end") {
      if (deployment.adapter === "funasr.stream") {
        if (upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(JSON.stringify({ is_speaking: false }));
        } else {
          sendJson(ws, { type: "done", text: "", segments: 0 });
          ws.close(1000, "done");
        }
      } else {
        finalizeUtterance(true);
        await finalizeQueue;
        if (!closing && ws.readyState === WebSocket.OPEN) {
          const fullText = finalTexts
            .sort((a, b) => a.segmentId - b.segmentId)
            .map((item) => item.text)
            .join("");
          sendJson(ws, { type: "done", text: fullText, segments: finalTexts.length });
          try {
            ws.close(1000, "done");
          } catch {
            /* Ignore close error. */
          }
        }
      }
    }
  });
}

/** Attaches authenticated WebSocket streaming routes (`/api/v1/ws/tts`, `/api/v1/ws/asr`). */
export function attachWebSocketServer(
  server: UpgradeCapableServer,
  deps: WsDeps,
): { close: () => Promise<void> } {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    if (pathname !== "/api/v1/ws/tts" && pathname !== "/api/v1/ws/asr") {
      rejectUpgrade(socket, 404, "NOT_FOUND");
      return;
    }

    void (async () => {
      let identity: WsIdentity;
      let release: () => void;
      try {
        identity = await authenticateUpgradeRequest(req, deps);
        const quotas = await loadUserEffectiveQuotas(deps.db, deps.env, identity.ownerId);
        release = deps.limiter.acquire(identity.ownerId, quotas.maxActiveTasks);
      } catch (error) {
        const status = error instanceof DomainError ? error.status : 401;
        const code = error instanceof DomainError ? error.code : "UNAUTHENTICATED";
        rejectUpgrade(socket, status, code);
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        let alive = true;
        let lastActivity = Date.now();
        ws.on("pong", () => {
          alive = true;
          lastActivity = Date.now();
        });
        ws.on("message", () => {
          lastActivity = Date.now();
        });
        const heartbeat = setInterval(() => {
          if (!alive || Date.now() - lastActivity > IDLE_TIMEOUT_MS) {
            ws.terminate();
            return;
          }
          alive = false;
          try {
            ws.ping();
          } catch {
            ws.terminate();
          }
        }, HEARTBEAT_INTERVAL_MS);
        heartbeat.unref?.();
        ws.on("close", () => clearInterval(heartbeat));

        if (pathname === "/api/v1/ws/tts") {
          handleTtsWebSocket(ws, deps, identity.ownerId, release);
        } else {
          handleAsrWebSocket(ws, deps, release);
        }
      });
    })();
  };

  server.on("upgrade", onUpgrade);

  return {
    async close() {
      server.off?.("upgrade", onUpgrade);
      for (const client of wss.clients) {
        try {
          client.close(1001, "server_shutdown");
        } catch {
          client.terminate();
        }
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}
