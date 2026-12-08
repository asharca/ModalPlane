import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAdapter } from "@modalplane/adapters";
import type { AdapterContext, AdapterOutput, Deployment } from "@modalplane/core/types";
import { encryptSecret, resolveDeploymentApiKey } from "@modalplane/runtime/secrets";
import { afterAll, describe, expect, it } from "vitest";

const MASTER_SECRET = "unit-test-master-secret-at-least-32-characters";

// Minimal valid 1x1 PNG bytes
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const TINY_WAV = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([36, 0, 0, 0]),
  Buffer.from("WAVEfmt "),
  Buffer.from(new Uint8Array(24)),
]);
const TINY_MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.from([3, 0, 0, 0, 0, 0, 0, 1, 2, 3])]);
const TINY_MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 20]),
  Buffer.from("ftypisom"),
  Buffer.from([0, 0, 2, 0]),
  Buffer.from("isomiso2"),
]);

async function startMockServer(
  handler: (req: IncomingMessage, body: Buffer, res: ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => handler(req, Buffer.concat(chunks), res));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind mock server");
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function makeHarness() {
  const emitted: Array<{ assetId: string; output: AdapterOutput; bytes: Buffer }> = [];
  const phases: string[] = [];
  const controller = new AbortController();
  const context: AdapterContext = {
    signal: controller.signal,
    progress: async (phase) => {
      phases.push(phase);
    },
    resolveApiKey: (deployment) => resolveDeploymentApiKey(deployment, MASTER_SECRET),
    emit: async (output) => {
      const assetId = randomUUID();
      const chunks: Buffer[] = [];
      if (output.body instanceof Uint8Array) {
        chunks.push(Buffer.from(output.body));
      } else {
        for await (const chunk of output.body) chunks.push(Buffer.from(chunk));
      }
      emitted.push({ assetId, output, bytes: Buffer.concat(chunks) });
      return { assetId };
    },
  };
  return { emitted, phases, context };
}

function makeDeployment(adapter: string, operation: string, baseUrl: string): Deployment {
  return {
    id: `test-${adapter}`,
    name: adapter,
    operation,
    model: "test-model",
    revision: "1",
    locality: "local",
    inputs: [],
    outputs: ["text", "document", "json", "image", "audio", "video"],
    supportsCancel: false,
    parameterSchema: {},
    adapter,
    replaySafe: false,
    connection: {
      kind: "db",
      baseUrl,
      connectionId: "mock-conn",
      encryptedApiKey: encryptSecret(MASTER_SECRET, "mock-secret-key", "mock-conn"),
    },
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => {
  await Promise.all(cleanups.map((fn) => fn()));
});

describe("multimodal adapters", () => {
  it("runs chat, vision, and audio-chat against OpenAI-compatible /chat/completions", async () => {
    const requests: Array<{ auth?: string; body: Record<string, unknown> }> = [];
    const srv = await startMockServer((req, body, res) => {
      requests.push({
        auth: req.headers.authorization,
        body: JSON.parse(body.toString("utf8")),
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "ok-answer" } }] }));
    });
    cleanups.push(srv.close);

    // 1) Chat
    const h1 = makeHarness();
    const step1 = await getAdapter("openai-compatible.chat").start(
      makeDeployment("openai-compatible.chat", "text.generate", `${srv.url}/v1`),
      [
        { slot: "system", type: "text", text: "be concise" },
        { slot: "text", type: "text", text: "hi" },
      ],
      { temperature: 0.2 },
      h1.context,
    );
    expect(step1.state).toBe("completed");
    expect(h1.emitted[0].bytes.toString("utf8")).toBe("ok-answer");
    expect(requests[0].auth).toBe("Bearer mock-secret-key");

    // 2) Vision
    const h2 = makeHarness();
    const step2 = await getAdapter("openai-compatible.vision").start(
      makeDeployment("openai-compatible.vision", "image.describe", `${srv.url}/v1`),
      [
        {
          slot: "image",
          type: "asset",
          assetId: randomUUID(),
          filename: "pic.png",
          mimeType: "image/png",
          byteSize: TINY_PNG.byteLength,
          open: async function* () {
            yield TINY_PNG;
          },
        },
        { slot: "prompt", type: "text", text: "what is this?" },
      ],
      { detail: "high" },
      h2.context,
    );
    expect(step2.state).toBe("completed");
    expect(JSON.stringify(requests[1].body)).toContain("data:image/png;base64,");

    // 3) Audio chat
    const h3 = makeHarness();
    const step3 = await getAdapter("openai-compatible.audio-chat").start(
      makeDeployment("openai-compatible.audio-chat", "audio.describe", `${srv.url}/v1`),
      [
        {
          slot: "audio",
          type: "asset",
          assetId: randomUUID(),
          filename: "clip.wav",
          mimeType: "audio/wav",
          byteSize: TINY_WAV.byteLength,
          open: async function* () {
            yield TINY_WAV;
          },
        },
      ],
      {},
      h3.context,
    );
    expect(step3.state).toBe("completed");
    expect(JSON.stringify(requests[2].body)).toContain("input_audio");
  });

  it("verifies WAV and MP3 headers in speech adapter", async () => {
    let mode: "wav" | "mp3" | "bad" = "wav";
    const srv = await startMockServer((_req, _body, res) => {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(
        mode === "wav" ? TINY_WAV : mode === "mp3" ? TINY_MP3 : Buffer.from("not-audio-payload"),
      );
    });
    cleanups.push(srv.close);

    const dep = makeDeployment("openai-compatible.speech", "audio.synthesize", `${srv.url}/v1`);
    const hWav = makeHarness();
    await getAdapter("openai-compatible.speech").start(
      dep,
      [{ slot: "text", type: "text", text: "hello" }],
      { voice: "alloy", speed: 1, format: "wav" },
      hWav.context,
    );
    expect(hWav.emitted[0].output.mimeType).toBe("audio/wav");

    mode = "mp3";
    const hMp3 = makeHarness();
    await getAdapter("openai-compatible.speech").start(
      dep,
      [{ slot: "text", type: "text", text: "hello" }],
      { voice: "alloy", speed: 1, format: "mp3" },
      hMp3.context,
    );
    expect(hMp3.emitted[0].output.mimeType).toBe("audio/mpeg");

    mode = "bad";
    const hBad = makeHarness();
    await expect(
      getAdapter("openai-compatible.speech").start(
        dep,
        [{ slot: "text", type: "text", text: "hello" }],
        { voice: "alloy", speed: 1, format: "mp3" },
        hBad.context,
      ),
    ).rejects.toMatchObject({ code: "PROVIDER_DID_NOT_RETURN_MP3" });
  });

  it("supports text-to-image and image-edit via image-generate adapter", async () => {
    const routes: string[] = [];
    const srv = await startMockServer((req, _body, res) => {
      routes.push(req.url ?? "");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ b64_json: TINY_PNG.toString("base64") }] }));
    });
    cleanups.push(srv.close);

    const dep = makeDeployment(
      "openai-compatible.image-generate",
      "image.generate",
      `${srv.url}/v1`,
    );
    const h1 = makeHarness();
    await getAdapter("openai-compatible.image-generate").start(
      dep,
      [{ slot: "prompt", type: "text", text: "a red square" }],
      { size: "1024x1024", count: 1, quality: "auto" },
      h1.context,
    );
    expect(routes[0]).toBe("/v1/images/generations");
    expect(h1.emitted[0].output.mimeType).toBe("image/png");

    const h2 = makeHarness();
    await getAdapter("openai-compatible.image-generate").start(
      dep,
      [
        { slot: "prompt", type: "text", text: "edit it" },
        {
          slot: "reference",
          type: "asset",
          assetId: randomUUID(),
          filename: "ref.png",
          mimeType: "image/png",
          byteSize: TINY_PNG.byteLength,
          open: async function* () {
            yield TINY_PNG;
          },
        },
      ],
      { size: "1024x1024", count: 1, quality: "auto" },
      h2.context,
    );
    expect(routes[1]).toBe("/v1/images/edits");
    expect(h2.emitted[0].output.mimeType).toBe("image/png");
  });

  it("polls async video-generate jobs with waiting/resume and tolerates transient 5xx", async () => {
    let pollStep = 0;
    const srv = await startMockServer((req, _body, res) => {
      if (req.method === "POST" && req.url === "/v1/videos") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "vid-123" }));
        return;
      }
      if (req.method === "GET" && req.url === "/v1/videos/vid-123") {
        pollStep += 1;
        if (pollStep === 1) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ status: "in_progress", progress: 40 }));
          return;
        }
        if (pollStep === 2) {
          res.writeHead(503);
          res.end("busy");
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "completed", progress: 100 }));
        return;
      }
      if (req.method === "GET" && req.url === "/v1/videos/vid-123/content") {
        res.writeHead(200, { "Content-Type": "video/mp4" });
        res.end(TINY_MP4);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    cleanups.push(srv.close);

    const adapter = getAdapter("openai-compatible.video-generate");
    const dep = makeDeployment(
      "openai-compatible.video-generate",
      "video.generate",
      `${srv.url}/v1`,
    );
    const h = makeHarness();

    const s1 = await adapter.start(
      dep,
      [{ slot: "prompt", type: "text", text: "ocean waves" }],
      { seconds: "4", size: "1280x720" },
      h.context,
    );
    expect(s1.state).toBe("waiting");
    if (s1.state !== "waiting") throw new Error("expected waiting");

    const s2 = await adapter.resume!(dep, s1.handle, h.context);
    expect(s2.state).toBe("waiting");
    if (s2.state !== "waiting") throw new Error("expected waiting");

    const s3 = await adapter.resume!(dep, s2.handle, h.context);
    expect(s3.state).toBe("waiting");
    if (s3.state !== "waiting") throw new Error("expected waiting");

    const s4 = await adapter.resume!(dep, s3.handle, h.context);
    expect(s4.state).toBe("completed");
    expect(h.emitted[0].output.mimeType).toBe("video/mp4");
    expect(h.emitted[0].bytes.equals(TINY_MP4)).toBe(true);
  });

  it("runs MinerU v2 start/resume, emits extracted images, and rewrites asset download URLs", async () => {
    let statusCalls = 0;
    let startFormBody = "";
    const srv = await startMockServer((req, body, res) => {
      if (req.method === "POST" && req.url === "/tasks") {
        startFormBody = body.toString("utf8");
        res.writeHead(202, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            task_id: "m-1",
            status_url: "/tasks/m-1/status",
            result_url: "/tasks/m-1/result",
          }),
        );
        return;
      }
      if (req.url === "/tasks/m-1/status") {
        statusCalls += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: statusCalls === 1 ? "processing" : "completed" }));
        return;
      }
      if (req.url === "/tasks/m-1/result") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            results: {
              "doc.pdf": {
                md_content: "# Title\n\n![fig](images/fig1.png)",
                content_list: JSON.stringify([{ type: "image", img_path: "images/fig1.png" }]),
                middle_json: JSON.stringify({ pdf_info: [{ page_size: [595, 842] }] }),
                images: {
                  "fig1.png": `data:image/png;base64,${TINY_PNG.toString("base64")}`,
                },
              },
            },
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    cleanups.push(srv.close);

    const adapter = getAdapter("mineru.v2");
    const dep = makeDeployment("mineru.v2", "document.parse", srv.url);
    const h = makeHarness();

    const s1 = await adapter.start(
      dep,
      [
        {
          slot: "document",
          type: "asset",
          assetId: randomUUID(),
          filename: "doc.pdf",
          mimeType: "application/pdf",
          byteSize: 16,
          open: async function* () {
            yield Buffer.from("%PDF-1.4\n%%EOF\n");
          },
        },
      ],
      {
        backend: "hybrid-engine",
        effort: "high",
        language: "ch",
        parseMethod: "auto",
        formulaEnable: true,
        tableEnable: true,
        imageAnalysis: true,
      },
      h.context,
    );
    expect(s1.state).toBe("waiting");
    expect(startFormBody).toContain('name="backend"\r\n\r\nhybrid-engine');
    expect(startFormBody).toContain('name="effort"\r\n\r\nhigh');
    if (s1.state !== "waiting") throw new Error("expected waiting");

    const s2 = await adapter.resume!(dep, s1.handle, h.context);
    expect(s2.state).toBe("waiting");
    if (s2.state !== "waiting") throw new Error("expected waiting");

    const s3 = await adapter.resume!(dep, s2.handle, h.context);
    expect(s3.state).toBe("completed");
    expect(h.emitted.map((e) => e.output.kind)).toEqual(["image", "document", "json"]);
    const imgAssetId = h.emitted[0].assetId;
    const mdText = h.emitted[1].bytes.toString("utf8");
    const jsonText = h.emitted[2].bytes.toString("utf8");
    expect(mdText).toContain(`/api/v1/assets/${imgAssetId}/download`);
    expect(jsonText).toContain(`/api/v1/assets/${imgAssetId}/download`);
  });

  it("extracts real video frames via ffmpeg and sends them to VLM", async () => {
    const dir = await mkdtemp(join(tmpdir(), "modalplane-vid-test-"));
    try {
      const mp4Path = join(dir, "tiny.mp4");
      const ff = spawnSync("ffmpeg", [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=blue:s=64x64:d=1",
        "-pix_fmt",
        "yuv420p",
        mp4Path,
      ]);
      if (ff.status !== 0) throw new Error("ffmpeg unavailable in test environment");
      const mp4Bytes = await readFile(mp4Path);

      let frameCount = 0;
      const srv = await startMockServer((_req, body, res) => {
        const parsed = JSON.parse(body.toString("utf8")) as {
          messages: Array<{ content: Array<{ type: string }> }>;
        };
        frameCount = parsed.messages[0].content.filter((c) => c.type === "image_url").length;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: "A blue frame." } }] }));
      });
      cleanups.push(srv.close);

      const h = makeHarness();
      const step = await getAdapter("openai-compatible.video-frames").start(
        makeDeployment("openai-compatible.video-frames", "video.describe", `${srv.url}/v1`),
        [
          {
            slot: "video",
            type: "asset",
            assetId: randomUUID(),
            filename: "tiny.mp4",
            mimeType: "video/mp4",
            byteSize: mp4Bytes.byteLength,
            open: async function* () {
              yield mp4Bytes;
            },
          },
        ],
        { maxFrames: 2 },
        h.context,
      );
      expect(step.state).toBe("completed");
      if (step.state === "completed") expect(step.warnings[0]).toContain("未分析音频轨");
      expect(frameCount).toBeGreaterThanOrEqual(1);
      expect(frameCount).toBeLessThanOrEqual(2);
      expect(h.emitted[0].bytes.toString("utf8")).toBe("A blue frame.");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("runs funasr.batch and cosyvoice.preset local audio adapters", async () => {
    const pcmPayload = Buffer.alloc(16, 0x22);
    let capturedForm = "";
    let capturedTtsBody = "";
    const srv = await startMockServer((req, body, res) => {
      if (req.method === "POST" && req.url === "/transcribe") {
        capturedForm = body.toString("utf8");
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("这是本地 FunASR 测试转写结果。\n");
        return;
      }
      if (req.method === "POST" && req.url === "/inference_preset_stream") {
        capturedTtsBody = body.toString("utf8");
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "x-audio-sample-rate": "24000",
        });
        res.end(pcmPayload);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    cleanups.push(srv.close);

    const hAsr = makeHarness();
    const asrStep = await getAdapter("funasr.batch").start(
      makeDeployment("funasr.batch", "audio.transcribe", srv.url),
      [
        {
          slot: "audio",
          type: "asset",
          assetId: randomUUID(),
          filename: "sample.wav",
          mimeType: "audio/wav",
          byteSize: TINY_WAV.byteLength,
          open: async function* () {
            yield TINY_WAV;
          },
        },
      ],
      {},
      hAsr.context,
    );
    expect(asrStep.state).toBe("completed");
    expect(capturedForm).toContain('filename="sample.wav"');
    expect(hAsr.emitted[0].bytes.toString("utf8")).toBe("这是本地 FunASR 测试转写结果。");

    const hTts = makeHarness();
    const ttsStep = await getAdapter("cosyvoice.preset").start(
      makeDeployment("cosyvoice.preset", "audio.synthesize", srv.url),
      [{ slot: "text", type: "text", text: "你好，世界" }],
      { voice: "warm-companion" },
      hTts.context,
    );
    expect(ttsStep.state).toBe("completed");
    expect(capturedTtsBody).toContain("voice_id=warm-companion");
    const wav = hTts.emitted[0].bytes;
    expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE");
    expect(wav.readUInt32LE(24)).toBe(24000);
    expect(wav.readUInt32LE(40)).toBe(pcmPayload.byteLength);
    expect(wav.subarray(44).equals(pcmPayload)).toBe(true);
  });

  it("falls back to reasoning with warning when reasoning model truncates before content", async () => {
    const srv = await startMockServer((_req, _body, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: null, reasoning: "Thinking step 1..." } }],
        }),
      );
    });
    cleanups.push(srv.close);

    const h = makeHarness();
    const step = await getAdapter("openai-compatible.chat").start(
      makeDeployment("openai-compatible.chat", "text.generate", `${srv.url}/v1`),
      [{ slot: "text", type: "text", text: "hello" }],
      { maxTokens: 16 },
      h.context,
    );
    expect(step.state).toBe("completed");
    if (step.state === "completed") {
      expect(step.warnings[0]).toContain("推理思考过程");
    }
    expect(h.emitted[0].bytes.toString("utf8")).toBe("Thinking step 1...");
  });
});
