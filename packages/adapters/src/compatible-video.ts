import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Json, ModelAdapter } from "@modalplane/core/types";
import { z } from "zod";
import { callChatCompletions } from "./compatible-multimodal.ts";
import { ProviderError } from "./errors.ts";
import { providerFetch, readBoundedJson, readStreamToBuffer } from "./http.ts";

const MAX_VIDEO_INPUT_BYTES = 100 * 1024 * 1024;
const MAX_REF_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_POLL_ERRORS = 10;

function runTool(
  bin: string,
  args: string[],
  timeoutMs: number,
  signal: AbortSignal,
): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve({ stdout: Buffer.concat(chunks).toString("utf8") });
    };
    const onAbort = () => {
      child.kill("SIGKILL");
      finish(new ProviderError("EXECUTION_ABORTED"));
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new ProviderError("FFMPEG_FAILED"));
    }, timeoutMs);
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", () => finish(new ProviderError("FFMPEG_FAILED")));
    child.on("close", (code) => {
      if (code === 0) finish();
      else finish(new ProviderError("FFMPEG_FAILED"));
    });
  });
}

async function probeVideoDuration(inputPath: string, signal: AbortSignal): Promise<number> {
  const { stdout } = await runTool(
    "ffprobe",
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file,pipe",
      "-format_whitelist",
      "mov,matroska",
      "-show_entries",
      "format=duration:stream=codec_type",
      "-of",
      "json",
      inputPath,
    ],
    15_000,
    signal,
  );
  let parsed: { format?: { duration?: string }; streams?: { codec_type?: string }[] };
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new ProviderError("FFMPEG_FAILED");
  }
  const hasVideo = parsed.streams?.some((s) => s.codec_type === "video");
  const duration = Number(parsed.format?.duration);
  if (!hasVideo || !Number.isFinite(duration) || duration <= 0 || duration > 3600) {
    throw new ProviderError("FFMPEG_FAILED");
  }
  return duration;
}

export const videoFramesAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const videoInput = inputs.find((item) => item.slot === "video");
    if (videoInput?.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const promptInput = inputs.find((item) => item.slot === "prompt");
    if (promptInput && promptInput.type !== "text")
      throw new ProviderError("INVALID_ADAPTER_INPUT");

    const maxFrames = typeof parameters.maxFrames === "number" ? parameters.maxFrames : 8;
    const dir = await mkdtemp(join(tmpdir(), "modalplane-video-"));
    const inputPath = join(dir, "input.bin");
    try {
      await context.progress("extracting_frames");
      let total = 0;
      const maxAllowed = Math.min(videoInput.byteSize, MAX_VIDEO_INPUT_BYTES);
      const videoStream = videoInput.open();
      async function* boundedSource() {
        for await (const chunk of videoStream) {
          context.signal.throwIfAborted();
          total += chunk.byteLength;
          if (total > maxAllowed) throw new ProviderError("INVALID_ADAPTER_INPUT");
          yield chunk;
        }
      }
      await pipeline(Readable.from(boundedSource()), createWriteStream(inputPath, { mode: 0o600 }));
      const duration = await probeVideoDuration(inputPath, context.signal);
      const fps = maxFrames / Math.max(duration, 1);
      await runTool(
        "ffmpeg",
        [
          "-v",
          "error",
          "-nostdin",
          "-threads",
          "1",
          "-protocol_whitelist",
          "file,pipe",
          "-format_whitelist",
          "mov,matroska",
          "-i",
          inputPath,
          "-an",
          "-vf",
          `fps=${fps},scale=768:768:force_original_aspect_ratio=decrease`,
          "-frames:v",
          String(maxFrames),
          join(dir, "frame-%02d.jpg"),
        ],
        60_000,
        context.signal,
      );
      const frames = (await readdir(dir)).filter((name) => name.startsWith("frame-")).sort();
      if (!frames.length) throw new ProviderError("FFMPEG_FAILED");
      const content: unknown[] = [
        {
          type: "text",
          text: "以下图片是按时间顺序从视频中抽取的关键画面帧（不包含音轨）。请仅依据可见画面进行描述与分析，并明确说明这是基于抽样帧的理解。",
        },
        {
          type: "text",
          text: promptInput?.text.trim() || "请描述视频中的主要场景、动作变化与核心信息。",
        },
      ];
      for (const name of frames) {
        const frameBuf = await readFile(join(dir, name));
        content.push({
          type: "image_url",
          image_url: { url: `data:image/jpeg;base64,${frameBuf.toString("base64")}` },
        });
      }
      const extra: Record<string, unknown> = {};
      if (typeof parameters.maxTokens === "number") extra.max_tokens = parameters.maxTokens;
      const { text, warnings } = await callChatCompletions(
        deployment,
        context,
        [{ role: "user", content }],
        extra,
      );
      await context.emit({
        kind: "text",
        filename: "video-summary.md",
        mimeType: "text/markdown",
        body: new TextEncoder().encode(text),
      });
      return {
        state: "completed",
        warnings: ["当前按抽样画面帧理解视频，未分析音频轨。", ...warnings],
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
};

const videoCreateSchema = z.object({ id: z.string().min(1).max(256) });
const videoStatusSchema = z.object({
  status: z.enum(["queued", "in_progress", "completed", "failed", "expired", "cancelled"]),
  progress: z.number().min(0).max(100).optional(),
});
const videoHandleSchema = z.object({
  remoteId: z.string().min(1).max(256),
  pollErrors: z.number().int().min(0).default(0),
});

async function* verifiedVideoStream(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<{ mimeType: string; filename: string } | Uint8Array> {
  const reader = body.getReader();
  let finished = false;
  let header: Buffer | null = Buffer.alloc(0);
  try {
    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch {
        throw new ProviderError("PROVIDER_EXECUTION_UNCERTAIN");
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
      if (header.byteLength < 12) continue;
      const isMp4 = header.subarray(4, 8).toString("ascii") === "ftyp";
      const isWebm =
        header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3;
      if (!isMp4 && !isWebm) throw new ProviderError("PROVIDER_DID_NOT_RETURN_VIDEO");
      yield {
        mimeType: isMp4 ? "video/mp4" : "video/webm",
        filename: isMp4 ? "video.mp4" : "video.webm",
      };
      yield header;
      header = null;
    }
    if (header) throw new ProviderError("PROVIDER_DID_NOT_RETURN_VIDEO");
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export const videoGenerateAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const promptInput = inputs.find((item) => item.slot === "prompt");
    if (promptInput?.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const refInput = inputs.find((item) => item.slot === "reference");
    if (refInput && refInput.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");

    const form = new FormData();
    form.set("model", deployment.model);
    form.set("prompt", promptInput.text);
    form.set("seconds", String(parameters.seconds ?? "4"));
    form.set("size", String(parameters.size ?? "1280x720"));
    if (refInput) {
      const refBytes = await readStreamToBuffer(
        refInput.open(),
        Math.min(refInput.byteSize, MAX_REF_IMAGE_BYTES),
        context.signal,
      );
      form.set(
        "input_reference",
        new File([new Uint8Array(refBytes)], refInput.filename, { type: refInput.mimeType }),
      );
    }

    await context.progress("calling_model");
    const response = await providerFetch(deployment, context, "/videos", {
      method: "POST",
      body: form,
    });
    const parsed = videoCreateSchema.safeParse(await readBoundedJson(response, 1024 * 1024));
    if (!parsed.success) throw new ProviderError("INVALID_PROVIDER_OUTPUT");
    return {
      state: "waiting",
      handle: { remoteId: parsed.data.id, pollErrors: 0 } satisfies Json,
      pollAfterSeconds: 5,
    };
  },

  async resume(deployment, rawHandle, context) {
    const handle = videoHandleSchema.safeParse(rawHandle);
    if (!handle.success) throw new ProviderError("INVALID_ADAPTER_INPUT");
    const { remoteId, pollErrors } = handle.data;
    const path = `/videos/${encodeURIComponent(remoteId)}`;

    let statusRaw: unknown;
    try {
      const response = await providerFetch(deployment, context, path);
      statusRaw = await readBoundedJson(response, 1024 * 1024);
    } catch (error) {
      if (
        error instanceof ProviderError &&
        error.code === "PROVIDER_EXECUTION_UNCERTAIN" &&
        pollErrors + 1 < MAX_POLL_ERRORS
      ) {
        return {
          state: "waiting",
          handle: { remoteId, pollErrors: pollErrors + 1 },
          pollAfterSeconds: Math.min(30, 5 * (pollErrors + 2)),
        };
      }
      throw error;
    }

    const parsed = videoStatusSchema.safeParse(statusRaw);
    if (!parsed.success) throw new ProviderError("INVALID_PROVIDER_OUTPUT");
    const { status } = parsed.data;
    if (status === "failed" || status === "expired" || status === "cancelled") {
      throw new ProviderError("PROVIDER_TASK_FAILED");
    }
    if (status !== "completed") {
      await context.progress("waiting_remote");
      return {
        state: "waiting",
        handle: { remoteId, pollErrors: 0 },
        pollAfterSeconds: 5,
      };
    }

    await context.progress("downloading_result");
    const videoRes = await providerFetch(deployment, context, `${path}/content`, {}, 300_000);
    if (!videoRes.body) throw new ProviderError("EMPTY_PROVIDER_OUTPUT");

    const stream = verifiedVideoStream(videoRes.body);
    const first = await stream.next();
    if (first.done || !("mimeType" in first.value)) {
      throw new ProviderError("PROVIDER_DID_NOT_RETURN_VIDEO");
    }
    const meta = first.value;
    async function* chunks() {
      for await (const item of stream) {
        if (item instanceof Uint8Array) yield item;
      }
    }
    await context.emit({
      kind: "video",
      filename: meta.filename,
      mimeType: meta.mimeType,
      body: chunks(),
    });
    return { state: "completed", warnings: [] };
  },
};
