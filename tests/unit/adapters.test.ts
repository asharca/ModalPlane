import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAdapter, ProviderError, streamSpeechSynthesis } from "@modalplane/adapters";
import type { AdapterContext, AdapterOutput, Deployment } from "@modalplane/core/types";
import { encryptSecret, resolveDeploymentApiKey } from "@modalplane/runtime/secrets";
import { afterAll, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { splitCosyvoiceText } from "../../packages/adapters/src/compatible-audio.ts";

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

  describe("cosyvoice.preset long-text segmentation and PCM stitching", () => {
    it("keeps short text verbatim in a single segment", () => {
      expect(splitCosyvoiceText("  你好，欢迎使用 ModalPlane。  ")).toEqual([
        "你好，欢迎使用 ModalPlane。",
      ]);
      expect(splitCosyvoiceText("   \r\n  ")).toEqual([]);
    });

    it("splits long Chinese text on sentence boundaries, keeps quotes attached, and packs short sentences", () => {
      const s1 = "今天天气真好，我们去公园散步吧！";
      const s2 = "她说：“你好！”";
      const s3 = "阳光洒在树叶上，微风轻轻吹过湖面，大家的心情都变得非常愉快和放松。";
      const s4 = "到了下午，我们一起坐在长椅上聊天，还喝了热腾腾的茶水？";
      const s5 = "傍晚回到家后，大家都觉得这一天过得特别充实而有意义。";
      const input = `${s1}${s2}${s3}${s4}${s5}`;

      const segments = splitCosyvoiceText(input);
      expect(segments.length).toBeGreaterThan(1);
      expect(segments.join("")).toBe(input);
      expect(segments[0]).toContain("她说：“你好！”");
      for (const seg of segments) {
        expect(seg.length).toBeLessThanOrEqual(200);
        expect(seg.startsWith("”")).toBe(false);
      }
    });

    it("splits long single sentences on clause punctuation while preserving numbers and times", () => {
      const clauses = [
        "本次会议于 12:30 准时开始，请各位提前准备 1,000 份参考资料；",
        "第一阶段重点核对预算清单与交付节点：",
        "第二阶段讨论线上稳定性与监控告警、",
        "第三阶段确认下季度资源排期与风险预案，",
        "第四阶段汇总所有跨部门协作事项与负责人名单",
      ];
      const input = clauses.join("");

      const segments = splitCosyvoiceText(input);
      expect(segments.length).toBeGreaterThan(1);
      expect(segments.join("")).toBe(input);
      expect(segments.some((s) => s.includes("12:30"))).toBe(true);
      expect(segments.some((s) => s.includes("1,000"))).toBe(true);
    });

    it("does not split English decimals, versions, or domains and breaks long runs on words", () => {
      const prefix = "Version 0.2.0 at mp.example.com. Next sentence.";
      const longRun = Array.from({ length: 45 }, (_, i) => `word${i}`).join(" ");
      const input = `${prefix} ${longRun}`;

      const segments = splitCosyvoiceText(input);
      expect(segments.length).toBeGreaterThan(1);
      expect(segments[0].startsWith(prefix)).toBe(true);
      expect(segments.some((s) => s.includes("0.2.0"))).toBe(true);
      expect(segments.some((s) => s.includes("mp.example.com."))).toBe(true);
      expect(segments.join(" ").replace(/\s+/g, " ")).toBe(input);
    });

    it("hard-splits unpunctuated Chinese text within budget without breaking tags", () => {
      const head = "今天我们继续测试一段没有任何标点符号的超长中文播报内容";
      const mid = "[laughter]";
      const tail =
        "为了验证语音合成适配器在极端无标点场景下能够稳定按预算切分并保持标签完整".repeat(3);
      const input = `${head}${mid}${tail}`;

      const segments = splitCosyvoiceText(input);
      expect(segments.length).toBeGreaterThan(1);
      expect(segments.join("")).toBe(input);
      expect(segments.some((s) => s.includes("[laughter]"))).toBe(true);
      for (const seg of segments) {
        expect(seg.length).toBeLessThanOrEqual(200);
      }
    });

    it("drops punctuation-only paragraphs in multi-paragraph text and falls back when all punctuation", () => {
      const longA = "第一段内容需要足够长以确保触发分段处理逻辑，".repeat(3);
      const longB = "第二段内容同样需要足够长以验证分隔线会被安全跳过。".repeat(3);
      const segments = splitCosyvoiceText(`${longA}\n---\n${longB}`);
      expect(segments.length).toBeGreaterThan(1);
      expect(segments.every((s) => !s.includes("---"))).toBe(true);
      expect(splitCosyvoiceText("---\n……")).toEqual(["---\n……"]);
    });

    it("sends sequential requests, aligns odd PCM per segment, and stitches a single WAV", async () => {
      const received: Array<{ voiceId: string | null; text: string | null }> = [];
      const pcm1 = Buffer.alloc(17, 0x11); // odd byte length -> truncated to 16
      const pcm2 = Buffer.alloc(16, 0x22);
      const srv = await startMockServer((req, body, res) => {
        if (req.method === "POST" && req.url === "/inference_preset_stream") {
          const params = new URLSearchParams(body.toString("utf8"));
          received.push({ voiceId: params.get("voice_id"), text: params.get("tts_text") });
          res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "x-audio-sample-rate": "24000",
          });
          res.end(received.length === 1 ? pcm1 : pcm2);
          return;
        }
        res.writeHead(404);
        res.end();
      });
      cleanups.push(srv.close);

      const text =
        "这是第一段较长的中文播报内容，用于验证自动切句功能是否正常工作。这是第二段同样较长的中文播报内容，用来确保语音合成结果在拼接时保持采样率与帧对齐一致。";
      const expectedSegments = splitCosyvoiceText(text);
      expect(expectedSegments).toHaveLength(2);

      const h = makeHarness();
      const step = await getAdapter("cosyvoice.preset").start(
        makeDeployment("cosyvoice.preset", "audio.synthesize", srv.url),
        [{ slot: "text", type: "text", text }],
        { voice: "warm-companion" },
        h.context,
      );

      expect(step.state).toBe("completed");
      expect(received).toEqual(
        expectedSegments.map((seg) => ({ voiceId: "warm-companion", text: seg })),
      );
      const wav = h.emitted[0].bytes;
      expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE");
      expect(wav.readUInt32LE(24)).toBe(24000);
      expect(wav.readUInt32LE(40)).toBe(32);
      expect(wav.subarray(44, 60).equals(pcm1.subarray(0, 16))).toBe(true);
      expect(wav.subarray(60, 76).equals(pcm2)).toBe(true);
    });

    it("rejects sample rate mismatches across segments", async () => {
      let calls = 0;
      const srv = await startMockServer((req, _body, res) => {
        if (req.method === "POST" && req.url === "/inference_preset_stream") {
          calls += 1;
          res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "x-audio-sample-rate": calls === 1 ? "24000" : "16000",
          });
          res.end(Buffer.alloc(16, 0x33));
          return;
        }
        res.writeHead(404);
        res.end();
      });
      cleanups.push(srv.close);

      const text =
        "这是第一段较长的中文播报内容，用于验证自动切句功能是否正常工作。这是第二段同样较长的中文播报内容，用来确保语音合成结果在拼接时保持采样率与帧对齐一致。";
      const h = makeHarness();
      await expect(
        getAdapter("cosyvoice.preset").start(
          makeDeployment("cosyvoice.preset", "audio.synthesize", srv.url),
          [{ slot: "text", type: "text", text }],
          { voice: "warm-companion" },
          h.context,
        ),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ProviderError && error.code === "INVALID_PROVIDER_OUTPUT",
      );
      expect(h.emitted).toHaveLength(0);
    });

    it("stops before issuing subsequent segment requests when aborted", async () => {
      let calls = 0;
      const controller = new AbortController();
      const srv = await startMockServer((req, _body, res) => {
        if (req.method === "POST" && req.url === "/inference_preset_stream") {
          calls += 1;
          res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "x-audio-sample-rate": "24000",
          });
          res.end(Buffer.alloc(16, 0x44));
          controller.abort();
          return;
        }
        res.writeHead(404);
        res.end();
      });
      cleanups.push(srv.close);

      const text =
        "这是第一段较长的中文播报内容，用于验证自动切句功能是否正常工作。这是第二段同样较长的中文播报内容，用来确保语音合成结果在拼接时保持采样率与帧对齐一致。";
      const h = makeHarness();
      h.context.signal = controller.signal;
      await expect(
        getAdapter("cosyvoice.preset").start(
          makeDeployment("cosyvoice.preset", "audio.synthesize", srv.url),
          [{ slot: "text", type: "text", text }],
          { voice: "warm-companion" },
          h.context,
        ),
      ).rejects.toThrow();
      expect(calls).toBe(1);
    });
  });

  describe("anthropic and gemini native adapters", () => {
    it("runs anthropic.messages and anthropic.vision with x-api-key and thinking fallback", async () => {
      const captured: Array<{
        url: string | undefined;
        apiKey: string | string[] | undefined;
        version: string | string[] | undefined;
        body: Record<string, unknown>;
      }> = [];
      let callCount = 0;

      const srv = await startMockServer((req, body, res) => {
        callCount += 1;
        captured.push({
          url: req.url,
          apiKey: req.headers["x-api-key"],
          version: req.headers["anthropic-version"],
          body: JSON.parse(body.toString("utf8")) as Record<string, unknown>,
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        if (callCount === 1) {
          res.end(JSON.stringify({ content: [{ type: "text", text: "你好，Claude！" }] }));
        } else if (callCount === 2) {
          res.end(JSON.stringify({ content: [{ type: "thinking", thinking: "正在推理…" }] }));
        } else {
          res.end(JSON.stringify({ content: [{ type: "text", text: "这是一张1x1像素图。" }] }));
        }
      });
      cleanups.push(srv.close);

      const h1 = makeHarness();
      const s1 = await getAdapter("anthropic.messages").start(
        makeDeployment("anthropic.messages", "text.generate", `${srv.url}/v1`),
        [
          { slot: "text", type: "text", text: "你好" },
          { slot: "system", type: "text", text: "你是一个助手" },
        ],
        { maxTokens: 512, temperature: 0.4 },
        h1.context,
      );
      expect(s1).toEqual({ state: "completed", warnings: [] });
      expect(h1.emitted[0].bytes.toString("utf8")).toBe("你好，Claude！");
      expect(captured[0]).toMatchObject({
        url: "/v1/messages",
        apiKey: "mock-secret-key",
        version: "2023-06-01",
      });
      expect(captured[0].body.system).toBe("你是一个助手");

      const h2 = makeHarness();
      const s2 = await getAdapter("anthropic.messages").start(
        makeDeployment("anthropic.messages", "text.generate", `${srv.url}/v1`),
        [{ slot: "text", type: "text", text: "深度思考" }],
        { maxTokens: 128 },
        h2.context,
      );
      expect(s2.state).toBe("completed");
      if (s2.state === "completed") expect(s2.warnings[0]).toContain("推理思考过程");
      expect(h2.emitted[0].bytes.toString("utf8")).toBe("正在推理…");

      const h3 = makeHarness();
      const s3 = await getAdapter("anthropic.vision").start(
        makeDeployment("anthropic.vision", "image.describe", `${srv.url}/v1`),
        [
          {
            slot: "image",
            type: "asset",
            assetId: randomUUID(),
            filename: "dot.png",
            mimeType: "image/png",
            byteSize: TINY_PNG.byteLength,
            open: async function* () {
              yield TINY_PNG;
            },
          },
          { slot: "prompt", type: "text", text: "描述图片" },
        ],
        {},
        h3.context,
      );
      expect(s3.state).toBe("completed");
      const messages = captured[2].body.messages as Array<{ content: Array<{ type: string }> }>;
      expect(messages[0].content[0].type).toBe("image");
      expect(h3.emitted[0].bytes.toString("utf8")).toBe("这是一张1x1像素图。");
    });

    it("runs gemini generate/vision/audio/video/image-generate with x-goog-api-key", async () => {
      const captured: Array<{
        url: string | undefined;
        googKey: string | string[] | undefined;
        body: Record<string, unknown>;
      }> = [];
      let callCount = 0;

      const srv = await startMockServer((req, body, res) => {
        callCount += 1;
        captured.push({
          url: req.url,
          googKey: req.headers["x-goog-api-key"],
          body: JSON.parse(body.toString("utf8")) as Record<string, unknown>,
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        if (callCount === 1) {
          res.end(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: "Gemini 回复" }] } }],
            }),
          );
        } else if (callCount === 2) {
          res.end(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: "思考片段", thought: true }] } }],
            }),
          );
        } else if (callCount === 5) {
          res.end(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        inlineData: {
                          mimeType: "image/png",
                          data: TINY_PNG.toString("base64"),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
          );
        } else if (callCount === 6) {
          res.end(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        inline_data: {
                          mime_type: "image/png",
                          data: Buffer.from("not-an-image").toString("base64"),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
          );
        } else {
          res.end(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: `ok-${callCount}` }] } }],
            }),
          );
        }
      });
      cleanups.push(srv.close);

      const genDep: Deployment = {
        ...makeDeployment("gemini.generate", "text.generate", `${srv.url}/v1beta`),
        model: "models/gemini-2.5-pro",
      };
      const h1 = makeHarness();
      const s1 = await getAdapter("gemini.generate").start(
        genDep,
        [
          { slot: "text", type: "text", text: "你好" },
          { slot: "system", type: "text", text: "保持简洁" },
        ],
        { temperature: 0.3, maxTokens: 256 },
        h1.context,
      );
      expect(s1).toEqual({ state: "completed", warnings: [] });
      expect(captured[0].url).toBe("/v1beta/models/gemini-2.5-pro:generateContent");
      expect(captured[0].googKey).toBe("mock-secret-key");
      expect(h1.emitted[0].bytes.toString("utf8")).toBe("Gemini 回复");

      const h2 = makeHarness();
      const s2 = await getAdapter("gemini.generate").start(
        genDep,
        [{ slot: "text", type: "text", text: "思考" }],
        {},
        h2.context,
      );
      expect(s2.state).toBe("completed");
      if (s2.state === "completed") expect(s2.warnings[0]).toContain("推理思考过程");
      expect(h2.emitted[0].bytes.toString("utf8")).toBe("思考片段");

      const hAudio = makeHarness();
      await getAdapter("gemini.audio").start(
        makeDeployment("gemini.audio", "audio.describe", `${srv.url}/v1beta`),
        [
          {
            slot: "audio",
            type: "asset",
            assetId: randomUUID(),
            filename: "clip.wav",
            mimeType: "audio/x-wav",
            byteSize: TINY_WAV.byteLength,
            open: async function* () {
              yield TINY_WAV;
            },
          },
        ],
        {},
        hAudio.context,
      );
      const audioContents = captured[2].body.contents as Array<{
        parts: Array<{ inlineData?: { mimeType: string } }>;
      }>;
      expect(audioContents[0].parts[0].inlineData?.mimeType).toBe("audio/wav");

      const hVideo = makeHarness();
      await getAdapter("gemini.video").start(
        makeDeployment("gemini.video", "video.describe", `${srv.url}/v1beta`),
        [
          {
            slot: "video",
            type: "asset",
            assetId: randomUUID(),
            filename: "clip.mp4",
            mimeType: "video/mp4",
            byteSize: TINY_MP4.byteLength,
            open: async function* () {
              yield TINY_MP4;
            },
          },
        ],
        {},
        hVideo.context,
      );
      const videoContents = captured[3].body.contents as Array<{
        parts: Array<{ inlineData?: { mimeType: string } }>;
      }>;
      expect(videoContents[0].parts[0].inlineData?.mimeType).toBe("video/mp4");

      const hImg = makeHarness();
      const sImg = await getAdapter("gemini.image-generate").start(
        makeDeployment("gemini.image-generate", "image.generate", `${srv.url}/v1beta`),
        [{ slot: "prompt", type: "text", text: "画一只猫" }],
        { aspectRatio: "16:9" },
        hImg.context,
      );
      expect(sImg).toEqual({ state: "completed", warnings: [] });
      expect(hImg.emitted[0].output.mimeType).toBe("image/png");
      expect(hImg.emitted[0].bytes.equals(TINY_PNG)).toBe(true);

      const hBadImg = makeHarness();
      await expect(
        getAdapter("gemini.image-generate").start(
          makeDeployment("gemini.image-generate", "image.generate", `${srv.url}/v1beta`),
          [{ slot: "prompt", type: "text", text: "坏图" }],
          {},
          hBadImg.context,
        ),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ProviderError && error.code === "PROVIDER_DID_NOT_RETURN_IMAGE",
      );
    });
  });

  describe("streaming audio primitives and funasr.stream", () => {
    it("runs funasr.stream against a local mock FunASR 2pass WebSocket server", async () => {
      const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
      await new Promise<void>((resolve) => wss.once("listening", resolve));
      const addr = wss.address();
      if (!addr || typeof addr === "string") throw new Error("Failed to bind mock ws");
      cleanups.push(() => new Promise<void>((resolve) => wss.close(() => resolve())));

      let handshakeMode = "";
      let receivedAudioBytes = 0;
      wss.on("connection", (socket) => {
        socket.on("message", (data, isBinary) => {
          if (isBinary) {
            const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
            receivedAudioBytes += buf.byteLength;
            return;
          }
          const msg = JSON.parse(data.toString()) as { mode?: string; is_speaking?: boolean };
          if (msg.mode) handshakeMode = msg.mode;
          if (msg.is_speaking === false) {
            socket.send(JSON.stringify({ mode: "2pass-online", text: "你好", is_final: false }));
            socket.send(
              JSON.stringify({ mode: "2pass-offline", text: "你好，流式语音！", is_final: true }),
            );
          }
        });
      });

      const h = makeHarness();
      const step = await getAdapter("funasr.stream").start(
        makeDeployment("funasr.stream", "audio.transcribe", `ws://127.0.0.1:${addr.port}`),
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
        { mode: "2pass", itn: true },
        h.context,
      );
      expect(step.state).toBe("completed");
      expect(handshakeMode).toBe("2pass");
      expect(receivedAudioBytes).toBe(TINY_WAV.byteLength);
      expect(h.emitted[0].bytes.toString("utf8")).toBe("你好，流式语音！");
    });

    it("streams cosyvoice.preset PCM with odd-byte carry alignment and openai MP3 chunks", async () => {
      let ttsCalls = 0;
      const srv = await startMockServer((req, _body, res) => {
        if (req.url === "/inference_preset_stream") {
          ttsCalls += 1;
          res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "x-audio-sample-rate": "24000",
          });
          // Intentionally emit odd-sized chunks to test 16-bit carry alignment.
          res.write(Buffer.from([0x01, 0x02, 0x03]));
          setTimeout(() => {
            res.end(Buffer.from([0x04, 0x05, 0x06]));
          }, 5);
          return;
        }
        if (req.url === "/audio/speech") {
          res.writeHead(200, { "Content-Type": "audio/mpeg" });
          res.end(TINY_MP3);
          return;
        }
        res.writeHead(404);
        res.end();
      });
      cleanups.push(srv.close);

      const h = makeHarness();
      const longText =
        "这是第一段较长的中文播报内容，用于验证自动切句功能是否正常工作。这是第二段同样较长的中文播报内容，用来确保流式输出保持字节对齐一致。";
      const longTextTwoSegs = `${longText}这是第三段补充说明内容，确保超过单段语音单位预算并触发多段流式合成。`;
      const events: Array<{ type: string; byteLength?: number; format?: string }> = [];
      const pcmParts: Buffer[] = [];
      for await (const ev of streamSpeechSynthesis(
        makeDeployment("cosyvoice.preset", "audio.synthesize", srv.url),
        longTextTwoSegs,
        { voice: "warm-companion" },
        h.context,
      )) {
        if (ev.type === "meta") events.push({ type: ev.type, format: ev.format });
        else if (ev.type === "chunk") {
          expect(ev.data.byteLength % 2).toBe(0);
          pcmParts.push(ev.data);
          events.push({ type: ev.type, byteLength: ev.data.byteLength });
        } else {
          events.push({ type: ev.type });
        }
      }
      expect(ttsCalls).toBe(2);
      expect(events[0]).toEqual({ type: "meta", format: "pcm_s16le" });
      expect(Buffer.concat(pcmParts)).toEqual(Buffer.from([1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 6]));

      const mp3Chunks: Buffer[] = [];
      let mp3Meta = "";
      for await (const ev of streamSpeechSynthesis(
        makeDeployment("openai-compatible.speech", "audio.synthesize", srv.url),
        "hello",
        { voice: "alloy", speed: 1, format: "mp3" },
        h.context,
      )) {
        if (ev.type === "meta") mp3Meta = ev.format;
        if (ev.type === "chunk") mp3Chunks.push(ev.data);
      }
      expect(mp3Meta).toBe("mp3");
      expect(Buffer.concat(mp3Chunks).equals(TINY_MP3)).toBe(true);
    });
  });

  describe("cosyvoice.preset full-parameter modes and breeze.tts", () => {
    it("supports cosyvoice zero_shot, instruct, cross_lingual, customVoice, autoSegment=false, and warmup", async () => {
      const captured: Array<{ url: string; body: string }> = [];
      const srv = await startMockServer((req, body, res) => {
        captured.push({ url: req.url ?? "", body: body.toString("utf8") });
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "x-audio-sample-rate": "24000",
        });
        res.end(Buffer.alloc(16, 0x33));
      });
      cleanups.push(srv.close);

      const dep = makeDeployment("cosyvoice.preset", "audio.synthesize", srv.url);
      const refInput = {
        slot: "reference_audio",
        type: "asset" as const,
        assetId: randomUUID(),
        filename: "ref.wav",
        mimeType: "audio/wav",
        byteSize: TINY_WAV.byteLength,
        open: async function* () {
          yield TINY_WAV;
        },
      };

      const hPreset = makeHarness();
      const presetStep = await getAdapter("cosyvoice.preset").start(
        dep,
        [
          { slot: "text", type: "text", text: "你好。第二句也很短。" },
          { slot: "instruction", type: "text", text: "开心一点" },
        ],
        {
          mode: "preset",
          voice: "steady-narrator",
          customVoice: "my-custom-voice",
          autoSegment: false,
          warmup: true,
        },
        hPreset.context,
      );
      expect(presetStep.state).toBe("completed");
      if (presetStep.state === "completed") {
        expect(presetStep.warnings.length).toBeGreaterThan(0);
      }
      expect(captured[0].url).toBe("/inference_preset_stream");
      expect(captured[0].body).toContain("voice_id=my-custom-voice");
      expect(captured[0].body).toContain("warmup=true");

      const hZero = makeHarness();
      await getAdapter("cosyvoice.preset").start(
        dep,
        [
          { slot: "text", type: "text", text: "零样本克隆测试。" },
          { slot: "prompt_text", type: "text", text: "参考文本" },
          refInput,
        ],
        { mode: "zero_shot" },
        hZero.context,
      );
      expect(captured[1].url).toBe("/inference_zero_shot_stream");
      expect(captured[1].body).toContain("You are a helpful assistant.<|endofprompt|>参考文本");
      expect(captured[1].body).toContain('filename="ref.wav"');

      const hInstruct = makeHarness();
      await getAdapter("cosyvoice.preset").start(
        dep,
        [
          { slot: "text", type: "text", text: "好少咯。" },
          { slot: "instruction", type: "text", text: "请用广东话表达。" },
          refInput,
        ],
        { mode: "instruct" },
        hInstruct.context,
      );
      expect(captured[2].url).toBe("/inference_zero_shot_stream");
      expect(captured[2].body).toContain(
        "You are a helpful assistant. 请用广东话表达。<|endofprompt|>",
      );

      const hCross = makeHarness();
      await getAdapter("cosyvoice.preset").start(
        dep,
        [{ slot: "text", type: "text", text: "[breath]你好" }, refInput],
        { mode: "cross_lingual" },
        hCross.context,
      );
      expect(captured[3].url).toBe("/inference_zero_shot_stream");
      expect(captured[3].body).toContain("You are a helpful assistant.<|endofprompt|>");

      await expect(
        getAdapter("cosyvoice.preset").start(
          dep,
          [{ slot: "text", type: "text", text: "缺少参考音频" }],
          { mode: "zero_shot" },
          makeHarness().context,
        ),
      ).rejects.toMatchObject({ code: "INVALID_ADAPTER_INPUT" });
    });

    it("supports breeze.tts voice design, clone, direction, dual-CFG, event protection, and streaming", async () => {
      const capturedBodies: string[] = [];
      const srv = await startMockServer((req, body, res) => {
        if (req.url === "/v1/audio/speech") {
          capturedBodies.push(body.toString("utf8"));
          res.writeHead(200, {
            "Content-Type": "audio/pcm",
            "x-sample-rate": "24000",
          });
          res.write(Buffer.from([0x10, 0x20, 0x30]));
          setTimeout(() => res.end(Buffer.from([0x40, 0x50, 0x60])), 5);
          return;
        }
        res.writeHead(404);
        res.end();
      });
      cleanups.push(srv.close);

      const dep = makeDeployment("breeze.tts", "audio.synthesize", srv.url);
      const refInput = {
        slot: "reference_audio",
        type: "asset" as const,
        assetId: randomUUID(),
        filename: "ref.wav",
        mimeType: "audio/wav",
        byteSize: TINY_WAV.byteLength,
        open: async function* () {
          yield TINY_WAV;
        },
      };

      // Voice Design (instruction without ref audio; defaults cfg_scale to 4)
      const hDesign = makeHarness();
      const designStep = await getAdapter("breeze.tts").start(
        dep,
        [
          { slot: "text", type: "text", text: "[笑] 欢迎来到今晚的故事时间 (laugh)。" },
          { slot: "instruction", type: "text", text: "温柔自信的年轻女性。" },
        ],
        {
          seed: 7,
          maxNewTokens: 800,
          temperature: 0.85,
          topP: 0.92,
          topK: 40,
          doSample: true,
          repetitionPenalty: 1.15,
          speaker: "S1",
        },
        hDesign.context,
      );
      expect(designStep.state).toBe("completed");
      expect(capturedBodies[0]).toContain("cfg_scale");
      expect(capturedBodies[0]).toContain("\r\n\r\n4\r\n");
      expect(capturedBodies[0]).toContain("\r\n\r\n0.85\r\n");
      expect(capturedBodies[0]).toContain("\r\n\r\n40\r\n");
      expect(capturedBodies[0]).toContain("\r\n\r\nS1\r\n");
      const designWav = hDesign.emitted[0].bytes;
      expect(designWav.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(designWav.readUInt32LE(24)).toBe(24_000);
      expect(designWav.subarray(44)).toEqual(Buffer.from([0x10, 0x20, 0x30, 0x40, 0x50, 0x60]));

      // Plain clone clamps cfgScale != 1 to 1 with warning
      const hClone = makeHarness();
      const cloneStep = await getAdapter("breeze.tts").start(
        dep,
        [
          { slot: "text", type: "text", text: "克隆测试文本。" },
          { slot: "ref_text", type: "text", text: "参考文本" },
          refInput,
        ],
        { cfgScale: 4 },
        hClone.context,
      );
      expect(cloneStep.state).toBe("completed");
      if (cloneStep.state === "completed") expect(cloneStep.warnings.length).toBeGreaterThan(0);
      expect(capturedBodies[1]).toContain("\r\n\r\n1\r\n");

      // Voice Direction + Dual-CFG
      const hDual = makeHarness();
      await getAdapter("breeze.tts").start(
        dep,
        [
          { slot: "text", type: "text", text: "双分支引导测试。" },
          { slot: "instruction", type: "text", text: "低沉认真地说话。" },
          { slot: "ref_text", type: "text", text: "参考文本" },
          refInput,
        ],
        { guidanceScaleRef: 1.5, guidanceScaleIns: 2.5 },
        hDual.context,
      );
      expect(capturedBodies[2]).toContain("guidance_scale_ref");
      expect(capturedBodies[2]).toContain("1.5");
      expect(capturedBodies[2]).toContain("guidance_scale_ins");
      expect(capturedBodies[2]).toContain("2.5");

      // Validation errors: unpaired ref_audio / ref_text and invalid dual-CFG
      await expect(
        getAdapter("breeze.tts").start(
          dep,
          [{ slot: "text", type: "text", text: "test" }, refInput],
          {},
          makeHarness().context,
        ),
      ).rejects.toMatchObject({ code: "INVALID_ADAPTER_INPUT" });

      await expect(
        getAdapter("breeze.tts").start(
          dep,
          [
            { slot: "text", type: "text", text: "test" },
            { slot: "instruction", type: "text", text: "calm" },
          ],
          { guidanceScaleRef: 1.5, guidanceScaleIns: 2.0 },
          makeHarness().context,
        ),
      ).rejects.toMatchObject({ code: "INVALID_ADAPTER_INPUT" });

      // Vocal events like (clears throat) are kept intact across segmentation
      const parts = splitCosyvoiceText("(clears throat) Hello world! [笑] 这是一个测试。", {
        maxUnits: 45,
        maxChars: 120,
      });
      expect(parts.join(" ")).toContain("(clears throat)");
      expect(parts.join(" ")).toContain("[笑]");

      // Streaming breeze.tts preserves 16-bit alignment
      const pcmOut: Buffer[] = [];
      for await (const ev of streamSpeechSynthesis(
        dep,
        "你好世界",
        { cfgScale: 4, temperature: 0.9 },
        makeHarness().context,
        { instruction: "清晰温和" },
      )) {
        if (ev.type === "chunk") {
          expect(ev.data.byteLength % 2).toBe(0);
          pcmOut.push(ev.data);
        }
      }
      expect(Buffer.concat(pcmOut)).toEqual(Buffer.from([0x10, 0x20, 0x30, 0x40, 0x50, 0x60]));
    });
  });
});
