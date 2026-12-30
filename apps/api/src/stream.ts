import {
  buildWavHeader,
  ProviderError,
  parseWavPcm,
  streamSpeechSynthesis,
  type TtsStreamExtras,
  toWebSocketUrl,
  transcribeAudioBuffer,
} from "@modalplane/adapters";
import { getDescriptor } from "@modalplane/adapters/descriptors";
import { assertOwnedReadyAsset, DomainError, validateFilename } from "@modalplane/core";
import type { AdapterContext, Deployment, Json } from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import { assets } from "@modalplane/database/schema";
import { getDeployment } from "@modalplane/runtime/catalog";
import type { Environment } from "@modalplane/runtime/config";
import { loadUserEffectiveQuotas } from "@modalplane/runtime/quotas";
import { resolveDeploymentApiKey } from "@modalplane/runtime/secrets";
import { detectMimeFromBuffer, type LocalStorage } from "@modalplane/storage";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import WebSocket from "ws";
import { z } from "zod";
import { loadLiveCatalog } from "./tasks.ts";

/** Tracks active streaming HTTP/WS sessions per user to enforce concurrency limits. */
export class StreamLimiter {
  private readonly counts = new Map<string, number>();
  readonly maxConcurrent: number;

  constructor(maxConcurrent: number) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
  }

  acquire(ownerId: string, maxConcurrent: number | null = this.maxConcurrent): () => void {
    const current = this.counts.get(ownerId) ?? 0;
    if (maxConcurrent !== null && current >= maxConcurrent) {
      throw new DomainError("ACTIVE_TASK_LIMIT", 429);
    }
    this.counts.set(ownerId, current + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (this.counts.get(ownerId) ?? 1) - 1;
      if (next <= 0) this.counts.delete(ownerId);
      else this.counts.set(ownerId, next);
    };
  }
}

const ttsStreamBodySchema = z.strictObject({
  deploymentId: z.string().min(1).max(80),
  text: z.string().min(1).max(32_000),
  parameters: z.record(z.string(), z.json()).default({}),
  format: z.enum(["sse", "binary"]).optional(),
  instruction: z.string().max(2000).optional(),
  promptText: z.string().max(2000).optional(),
  refText: z.string().max(2000).optional(),
  referenceAssetId: z.uuid().optional(),
});

export async function resolveTtsStreamExtras(
  db: Database,
  storage: LocalStorage | undefined,
  deployment: Deployment,
  ownerId: string,
  input: {
    instruction?: string;
    promptText?: string;
    refText?: string;
    referenceAssetId?: string;
  },
): Promise<TtsStreamExtras> {
  const extras: TtsStreamExtras = {};
  if (input.instruction?.trim()) extras.instruction = input.instruction.trim();
  if (input.promptText?.trim()) extras.promptText = input.promptText.trim();
  if (input.refText?.trim()) extras.refText = input.refText.trim();

  if (input.referenceAssetId) {
    if (!storage) throw new DomainError("INVALID_REQUEST", 400);
    const refSlot = deployment.inputs.find(
      (slot) => slot.type === "asset" && slot.name === "reference_audio",
    );
    if (refSlot?.type !== "asset") {
      throw new DomainError("INPUT_SLOT_UNKNOWN", 400);
    }
    const [asset] = await db
      .select()
      .from(assets)
      .where(and(eq(assets.id, input.referenceAssetId), eq(assets.ownerId, ownerId)));
    assertOwnedReadyAsset(asset, ownerId);
    if (!asset) throw new DomainError("ASSET_NOT_FOUND", 404);
    if (!asset.mimeType || !refSlot.mimeTypes.includes(asset.mimeType)) {
      throw new DomainError("FILE_TYPE_NOT_SUPPORTED", 400);
    }
    if (asset.byteSize > refSlot.maxBytes) {
      throw new DomainError("MODEL_FILE_LIMIT_EXCEEDED", 400);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of storage.read(asset.storageKey)) {
      total += chunk.byteLength;
      if (total > refSlot.maxBytes) throw new DomainError("MODEL_FILE_LIMIT_EXCEEDED", 400);
      chunks.push(Buffer.from(chunk));
    }
    extras.referenceAudio = {
      bytes: Buffer.concat(chunks),
      filename: asset.filename,
      mimeType: asset.mimeType,
    };
  }
  return extras;
}

function formatSseEvent(event: string, data: unknown): Uint8Array {
  return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function makeStreamContext(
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

function errorCodeFrom(error: unknown): string {
  if (error instanceof DomainError || error instanceof ProviderError) return error.code;
  return "EXECUTION_FAILED";
}

function prefersBinaryAudio(acceptHeader: string | undefined): boolean {
  if (!acceptHeader) return false;
  const lower = acceptHeader.toLowerCase();
  if (lower.includes("text/event-stream")) return false;
  return lower.includes("audio/") || lower.includes("application/octet-stream");
}

function createSseResponse(
  ownerRelease: () => void,
  abortController: AbortController,
  runner: (emit: (event: string, data: unknown) => void) => Promise<void>,
): Response {
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (event: string, data: unknown) => {
        if (closed || abortController.signal.aborted) return;
        try {
          controller.enqueue(formatSseEvent(event, data));
        } catch {
          closed = true;
          abortController.abort();
        }
      };

      void (async () => {
        try {
          await runner(emit);
        } catch (error) {
          if (!abortController.signal.aborted) {
            emit("error", { code: errorCodeFrom(error) });
          }
        } finally {
          ownerRelease();
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              /* Already closed or canceled. */
            }
          }
        }
      })();
    },
    cancel() {
      closed = true;
      abortController.abort();
      ownerRelease();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

async function streamFunAsrSse(
  deployment: Deployment,
  env: Environment,
  audio: { bytes: Buffer; filename: string; mimeType: string },
  parameters: Record<string, Json>,
  signal: AbortSignal,
  emit: (event: string, data: unknown) => void,
  startedAt: number,
): Promise<void> {
  const conn = deployment.connection;
  if (!conn) throw new ProviderError("PROVIDER_NOT_CONFIGURED");
  const apiKey = resolveDeploymentApiKey(deployment, env.BETTER_AUTH_SECRET);
  if (!apiKey && deployment.locality === "external") {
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
  const lower = audio.filename.toLowerCase();
  const wavFormat = lower.endsWith(".wav")
    ? "wav"
    : lower.endsWith(".mp3")
      ? "mp3"
      : lower.endsWith(".ogg")
        ? "ogg"
        : lower.endsWith(".flac")
          ? "flac"
          : lower.endsWith(".mp4") || lower.endsWith(".m4a")
            ? "mp4"
            : lower.endsWith(".webm")
              ? "webm"
              : "pcm";

  emit("meta", { mode: "native", format: wavFormat, deploymentId: deployment.id });

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let segmentIndex = 0;
    const offlineParts: string[] = [];
    const onlineParts: string[] = [];

    const ws = new WebSocket(wsUrl, {
      handshakeTimeout: 10_000,
      ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
    });

    const timeout = setTimeout(
      () => {
        fail(new ProviderError("PROVIDER_EXECUTION_UNCERTAIN"));
      },
      5 * 60 * 1000,
    );

    const cleanup = () => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
    };

    const done = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        ws.close();
      } catch {
        /* Ignore close errors. */
      }
      const text = (offlineParts.length ? offlineParts : onlineParts).join("").trim();
      emit("done", {
        text,
        totalSegments: Math.max(segmentIndex, offlineParts.length),
        durationMs: Date.now() - startedAt,
      });
      resolve();
    };

    const fail = (err: Error) => {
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

    const onAbort = () => fail(new ProviderError("EXECUTION_ABORTED"));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });

    ws.on("open", () => {
      try {
        ws.send(
          JSON.stringify({
            mode,
            wav_name: audio.filename,
            wav_format: wavFormat,
            is_speaking: true,
            chunk_size: [5, 10, 5],
            audio_fs: 16_000,
            itn,
            ...(hotwords ? { hotwords } : {}),
          }),
        );
        const chunkBytes = 32 * 1024;
        for (let offset = 0; offset < audio.bytes.byteLength; offset += chunkBytes) {
          ws.send(
            audio.bytes.subarray(offset, Math.min(offset + chunkBytes, audio.bytes.byteLength)),
          );
        }
        ws.send(JSON.stringify({ is_speaking: false }));
      } catch {
        fail(new ProviderError("PROVIDER_EXECUTION_UNCERTAIN"));
      }
    });

    ws.on("message", (raw) => {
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
          offlineParts.push(msg.text);
          emit("segment", {
            index: segmentIndex,
            final: true,
            text: msg.text,
          });
          segmentIndex += 1;
        } else {
          onlineParts.push(msg.text);
          emit("segment", {
            index: segmentIndex,
            final: false,
            text: msg.text,
          });
        }
      }
      if (
        msg.is_final === true &&
        (msg.mode === "2pass-offline" || msg.mode === "offline" || mode === "online")
      ) {
        done();
      }
    });

    ws.on("error", () => fail(new ProviderError("PROVIDER_EXECUTION_UNCERTAIN")));
    ws.on("close", () => {
      if (!settled) done();
    });
  });
}

export function createStreamRoutes({
  db,
  env,
  storage,
  catalog,
  limiter,
}: {
  db: Database;
  env: Environment;
  storage?: LocalStorage;
  catalog: Map<string, Deployment>;
  limiter: StreamLimiter;
}) {
  const routes = new Hono<{
    Variables: {
      ownerId: string;
    };
  }>();

  routes.post("/tts", bodyLimit({ maxSize: 128 * 1024 }), async (c) => {
    const body = ttsStreamBodySchema.parse(await c.req.json());
    const live = await loadLiveCatalog(db, catalog);
    const deployment = getDeployment(live, body.deploymentId);
    if (deployment.operation !== "audio.synthesize") {
      throw new DomainError("OPERATION_NOT_SUPPORTED", 400);
    }
    if (!deployment.streaming?.includes("sse")) {
      throw new DomainError("STREAMING_NOT_SUPPORTED", 400);
    }
    const textSlot = deployment.inputs.find((s) => s.type === "text" && s.name === "text");
    if (textSlot?.type !== "text") {
      throw new DomainError("INPUT_SLOT_UNKNOWN", 400);
    }
    if (!body.text.trim() || body.text.length > textSlot.maxChars) {
      throw new DomainError("TEXT_LIMIT_EXCEEDED", 400);
    }
    const parameters = getDescriptor(deployment.adapter).parameters.parse(
      body.parameters,
    ) as Record<string, Json>;
    const extras = await resolveTtsStreamExtras(db, storage, deployment, c.get("ownerId"), body);

    const wantBinary =
      body.format === "binary" ||
      (body.format === undefined && prefersBinaryAudio(c.req.header("Accept")));

    const quotas = await loadUserEffectiveQuotas(db, env, c.get("ownerId"));
    const release = limiter.acquire(c.get("ownerId"), quotas.maxActiveTasks);
    const controller = new AbortController();
    const onDisconnect = () => controller.abort();
    c.req.raw.signal.addEventListener("abort", onDisconnect, { once: true });

    const cleanupSignal = () => {
      c.req.raw.signal.removeEventListener("abort", onDisconnect);
      release();
    };

    const startedAt = Date.now();
    const context = makeStreamContext(deployment, env, controller.signal);

    if (wantBinary) {
      const gen = streamSpeechSynthesis(deployment, body.text, parameters, context, extras);
      let firstMeta: Extract<
        Awaited<ReturnType<typeof gen.next>>["value"],
        { type: "meta" }
      > | null = null;
      try {
        const first = await gen.next();
        if (first.done || first.value.type !== "meta") {
          throw new ProviderError("EMPTY_PROVIDER_OUTPUT");
        }
        firstMeta = first.value;
      } catch (error) {
        cleanupSignal();
        if (error instanceof ProviderError) {
          throw new DomainError(error.code, 502);
        }
        throw error;
      }

      const headers: Record<string, string> = {
        "Content-Type":
          firstMeta.format === "pcm_s16le"
            ? "audio/pcm"
            : firstMeta.format === "mp3"
              ? "audio/mpeg"
              : "audio/wav",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
        "X-Audio-Format": firstMeta.format,
        "X-Audio-Total-Segments": String(firstMeta.totalSegments),
      };
      if (firstMeta.sampleRate) headers["X-Audio-Sample-Rate"] = String(firstMeta.sampleRate);
      if (firstMeta.channels) headers["X-Audio-Channels"] = String(firstMeta.channels);
      if (firstMeta.bitDepth) headers["X-Audio-Bit-Depth"] = String(firstMeta.bitDepth);

      const stream = new ReadableStream<Uint8Array>({
        start(streamController) {
          void (async () => {
            try {
              while (true) {
                const next = await gen.next();
                if (next.done) break;
                if (next.value.type === "chunk") {
                  streamController.enqueue(next.value.data);
                }
              }
              streamController.close();
            } catch (error) {
              streamController.error(error);
            } finally {
              cleanupSignal();
            }
          })();
        },
        cancel() {
          controller.abort();
          cleanupSignal();
        },
      });
      return new Response(stream, { status: 200, headers });
    }

    return createSseResponse(cleanupSignal, controller, async (emit) => {
      let totalBytes = 0;
      let totalSegments = 0;
      for await (const event of streamSpeechSynthesis(
        deployment,
        body.text,
        parameters,
        context,
        extras,
      )) {
        if (event.type === "meta") {
          totalSegments = event.totalSegments;
          emit("meta", {
            format: event.format,
            ...(event.sampleRate ? { sampleRate: event.sampleRate } : {}),
            ...(event.channels ? { channels: event.channels } : {}),
            ...(event.bitDepth ? { bitDepth: event.bitDepth } : {}),
            totalSegments: event.totalSegments,
          });
        } else if (event.type === "segment_start") {
          emit("segment", {
            phase: "start",
            index: event.index,
            total: event.total,
            ...(event.text ? { text: event.text } : {}),
          });
        } else if (event.type === "chunk") {
          totalBytes += event.data.byteLength;
          emit("audio", {
            index: event.index,
            seq: event.seq,
            encoding: "base64",
            data: event.data.toString("base64"),
            byteLength: event.data.byteLength,
          });
        } else if (event.type === "segment_end") {
          emit("segment", {
            phase: "end",
            index: event.index,
            total: event.total,
          });
        }
      }
      emit("done", {
        totalBytes,
        totalSegments,
        durationMs: Date.now() - startedAt,
      });
    });
  });

  routes.post("/asr", bodyLimit({ maxSize: 52 * 1024 * 1024 }), async (c) => {
    const formData = await c.req.formData();
    const rawFile = formData.get("file");
    const rawDeploymentId = formData.get("deploymentId");
    const rawParameters = formData.get("parameters");
    const rawChunkSeconds = formData.get("chunkSeconds");

    if (!(rawFile instanceof File) || typeof rawDeploymentId !== "string") {
      throw new DomainError("INVALID_REQUEST", 400);
    }
    const chunkSeconds =
      rawChunkSeconds !== null && String(rawChunkSeconds).trim() !== ""
        ? z.coerce.number().int().min(5).max(60).parse(rawChunkSeconds)
        : 20;

    let parsedParamsInput: Record<string, unknown> = {};
    if (typeof rawParameters === "string" && rawParameters.trim()) {
      parsedParamsInput = z.record(z.string(), z.json()).parse(JSON.parse(rawParameters));
    }

    const live = await loadLiveCatalog(db, catalog);
    const deployment = getDeployment(live, rawDeploymentId.trim());
    if (deployment.operation !== "audio.transcribe") {
      throw new DomainError("OPERATION_NOT_SUPPORTED", 400);
    }
    if (!deployment.streaming?.includes("sse")) {
      throw new DomainError("STREAMING_NOT_SUPPORTED", 400);
    }
    const audioSlot = deployment.inputs.find((s) => s.type === "asset" && s.name === "audio");
    if (audioSlot?.type !== "asset") {
      throw new DomainError("INPUT_SLOT_UNKNOWN", 400);
    }
    if (rawFile.size <= 0) throw new DomainError("EMPTY_UPLOAD", 400);
    if (rawFile.size > audioSlot.maxBytes) {
      throw new DomainError("MODEL_FILE_LIMIT_EXCEEDED", 400);
    }
    const filename = validateFilename(rawFile.name || "audio.wav");
    const bytes = Buffer.from(await rawFile.arrayBuffer());
    const detected = await detectMimeFromBuffer(bytes);
    const normalizedMime = detected === "audio/vnd.wave" ? "audio/wav" : detected;
    if (!normalizedMime || !audioSlot.mimeTypes.includes(normalizedMime)) {
      throw new DomainError("FILE_TYPE_NOT_SUPPORTED", 400);
    }
    const parameters = getDescriptor(deployment.adapter).parameters.parse(
      parsedParamsInput,
    ) as Record<string, Json>;

    const quotas = await loadUserEffectiveQuotas(db, env, c.get("ownerId"));
    const release = limiter.acquire(c.get("ownerId"), quotas.maxActiveTasks);
    const controller = new AbortController();
    const onDisconnect = () => controller.abort();
    c.req.raw.signal.addEventListener("abort", onDisconnect, { once: true });
    const cleanupSignal = () => {
      c.req.raw.signal.removeEventListener("abort", onDisconnect);
      release();
    };
    const startedAt = Date.now();
    const context = makeStreamContext(deployment, env, controller.signal);

    return createSseResponse(cleanupSignal, controller, async (emit) => {
      if (deployment.adapter === "funasr.stream") {
        await streamFunAsrSse(
          deployment,
          env,
          { bytes, filename, mimeType: normalizedMime },
          parameters,
          controller.signal,
          emit,
          startedAt,
        );
        return;
      }

      const wav = parseWavPcm(bytes);
      const bytesPerSecond = wav ? wav.sampleRate * 2 : 0;
      const chunkBytes = wav ? Math.floor(bytesPerSecond * chunkSeconds) : 0;

      if (wav && chunkBytes > 0 && wav.pcm.byteLength > chunkBytes) {
        const totalSegments = Math.ceil(wav.pcm.byteLength / chunkBytes);
        emit("meta", {
          mode: "chunked_wav",
          sampleRate: wav.sampleRate,
          chunkSeconds,
          totalSegments,
          deploymentId: deployment.id,
        });
        const collected: string[] = [];
        for (let index = 0; index < totalSegments; index += 1) {
          controller.signal.throwIfAborted();
          const start = index * chunkBytes;
          const end = Math.min(start + chunkBytes, wav.pcm.byteLength);
          const slice = wav.pcm.subarray(start, end);
          if (slice.byteLength < 2) continue;
          const segWav = Buffer.concat([buildWavHeader(slice.byteLength, wav.sampleRate), slice]);
          const text = await transcribeAudioBuffer(
            deployment,
            { bytes: segWav, filename: `chunk-${index}.wav`, mimeType: "audio/wav" },
            parameters,
            context,
          );
          if (text) collected.push(text);
          emit("segment", {
            index,
            total: totalSegments,
            final: true,
            text,
            startMs: Math.round((start / bytesPerSecond) * 1000),
            endMs: Math.round((end / bytesPerSecond) * 1000),
          });
        }
        emit("done", {
          text: collected.join(""),
          totalSegments,
          durationMs: Date.now() - startedAt,
        });
        return;
      }

      emit("meta", {
        mode: "single_pass",
        totalSegments: 1,
        deploymentId: deployment.id,
      });
      const text = await transcribeAudioBuffer(
        deployment,
        { bytes, filename, mimeType: normalizedMime },
        parameters,
        context,
      );
      emit("segment", {
        index: 0,
        total: 1,
        final: true,
        text,
        startMs: 0,
        ...(wav ? { endMs: Math.round((wav.pcm.byteLength / bytesPerSecond) * 1000) } : {}),
      });
      emit("done", {
        text,
        totalSegments: 1,
        durationMs: Date.now() - startedAt,
      });
    });
  });

  return routes;
}
