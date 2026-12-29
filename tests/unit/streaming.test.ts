import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { serve } from "@hono/node-server";
import { buildWavHeader } from "@modalplane/adapters";
import type { Deployment } from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import { buildCatalog } from "@modalplane/runtime/catalog";
import { envSchema } from "@modalplane/runtime/config";
import type { Boss } from "@modalplane/runtime/queue";
import type { LocalStorage } from "@modalplane/storage";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { createApp } from "../../apps/api/src/app.ts";
import type { Auth } from "../../apps/api/src/auth.ts";
import { StreamLimiter } from "../../apps/api/src/stream.ts";
import {
  attachWebSocketServer,
  computePcm16Rms,
  drainTtsSentences,
} from "../../apps/api/src/ws.ts";

function makeSinePcm(sampleRate: number, durationMs: number, amplitude = 0.4): Buffer {
  const samples = Math.floor((sampleRate * durationMs) / 1000);
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const val = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude;
    buf.writeInt16LE(Math.round(val * 32_767), i * 2);
  }
  return buf;
}

function makeSilencePcm(sampleRate: number, durationMs: number): Buffer {
  return Buffer.alloc(Math.floor((sampleRate * durationMs) / 1000) * 2);
}

function parseSse(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const block of raw.split("\n\n")) {
    const lines = block.split("\n");
    const evLine = lines.find((l) => l.startsWith("event: "));
    const dataLine = lines.find((l) => l.startsWith("data: "));
    if (evLine && dataLine) {
      events.push({
        event: evLine.slice(7).trim(),
        data: JSON.parse(dataLine.slice(6)) as Record<string, unknown>,
      });
    }
  }
  return events;
}

async function startMockHttp(
  handler: (req: IncomingMessage, body: Buffer, res: ServerResponse) => void,
) {
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => handler(req, Buffer.concat(chunks), res));
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const addr = srv.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind mock HTTP");
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
}

describe("SSE and WebSocket streaming endpoints", () => {
  let apiUrl = "";
  let wsBase = "";
  const cleanups: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    let asrCalls = 0;
    const mockHttp = await startMockHttp((req, body, res) => {
      if (req.method === "POST" && req.url === "/inference_preset_stream") {
        const params = new URLSearchParams(body.toString("utf8"));
        const text = params.get("tts_text") ?? "";
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "x-audio-sample-rate": "24000",
        });
        const pcm = makeSinePcm(24_000, Math.min(200, Math.max(40, text.length * 10)));
        res.write(pcm.subarray(0, 641)); // odd split
        setTimeout(() => res.end(pcm.subarray(641)), 5);
        return;
      }
      if (req.method === "POST" && req.url === "/v1/audio/speech") {
        const raw = body.toString("utf8");
        res.writeHead(200, {
          "Content-Type": "audio/pcm",
          "x-sample-rate": "24000",
        });
        const pcm = makeSinePcm(24_000, raw.includes("instruction") ? 120 : 80);
        res.write(pcm.subarray(0, 321)); // odd split
        setTimeout(() => res.end(pcm.subarray(321)), 5);
        return;
      }
      if (req.method === "POST" && req.url === "/transcribe") {
        asrCalls += 1;
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(`分段转写${asrCalls}`);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    cleanups.push(mockHttp.close);

    const mockFunAsrWs = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => mockFunAsrWs.once("listening", resolve));
    const wsAddr = mockFunAsrWs.address();
    if (!wsAddr || typeof wsAddr === "string") throw new Error("Failed to bind mock WS");
    cleanups.push(() => new Promise<void>((resolve) => mockFunAsrWs.close(() => resolve())));
    mockFunAsrWs.on("connection", (socket) => {
      let seenBinary = false;
      socket.on("message", (data, isBinary) => {
        if (isBinary) {
          if (!seenBinary) {
            seenBinary = true;
            socket.send(JSON.stringify({ mode: "2pass-online", text: "正在", is_final: false }));
          }
          return;
        }
        const msg = JSON.parse(data.toString()) as { is_speaking?: boolean };
        if (msg.is_speaking === false) {
          socket.send(
            JSON.stringify({ mode: "2pass-offline", text: "正在测试原生流式。", is_final: true }),
          );
        }
      });
    });

    process.env.MOCK_LOCAL_KEY = "unused-local";
    const catalog: Map<string, Deployment> = buildCatalog(
      [
        {
          id: "tts-cosy",
          name: "CosyVoice TTS",
          adapter: "cosyvoice.preset",
          model: "cosyvoice",
          revision: "1",
          locality: "local",
          enabled: true,
          baseUrl: mockHttp.url,
          apiKeyEnv: "MOCK_LOCAL_KEY",
        },
        {
          id: "tts-breeze",
          name: "Breeze TTS 2",
          adapter: "breeze.tts",
          model: "Breeze-TTS-2",
          revision: "2.0",
          locality: "local",
          enabled: true,
          baseUrl: mockHttp.url,
          apiKeyEnv: "MOCK_LOCAL_KEY",
        },
        {
          id: "asr-http",
          name: "FunASR HTTP",
          adapter: "funasr.batch",
          model: "funasr",
          revision: "1",
          locality: "local",
          enabled: true,
          baseUrl: mockHttp.url,
          apiKeyEnv: "MOCK_LOCAL_KEY",
        },
        {
          id: "asr-ws",
          name: "FunASR Native WS",
          adapter: "funasr.stream",
          model: "funasr-2pass",
          revision: "1",
          locality: "local",
          enabled: true,
          baseUrl: `ws://127.0.0.1:${wsAddr.port}`,
          apiKeyEnv: "MOCK_LOCAL_KEY",
        },
      ],
      false,
    );

    const env = envSchema.parse({
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "3001",
      WEB_ORIGIN: "http://127.0.0.1:5173",
      BETTER_AUTH_URL: "http://127.0.0.1:5173",
      BETTER_AUTH_SECRET: "unit-test-secret-key-at-least-32-chars-long",
      DATABASE_URL: "postgresql://user:pass@127.0.0.1:5432/test",
      MAX_ACTIVE_TASKS_PER_USER: "4",
    });

    const mockDb = {
      select: () => ({
        from: () => {
          const rows: unknown[] = [];
          const query = Promise.resolve(rows) as Promise<unknown[]> & {
            where: () => Promise<Array<{ id: string; role: string }>>;
          };
          query.where = async () => [{ id: "user-1", role: "user" }];
          return query;
        },
      }),
    } as unknown as Database;

    const mockAuth = {
      handler: async () => new Response("ok"),
      api: {
        verifyApiKey: async ({ body }: { body: { key: string } }) =>
          body.key === "mp_valid_test_key"
            ? { valid: true, key: { id: "k1", referenceId: "user-1" } }
            : { valid: false, error: { code: "INVALID" } },
        getSession: async () => null,
      },
    } as unknown as Auth;

    const limiter = new StreamLimiter(4);
    const app = createApp({
      db: mockDb,
      auth: mockAuth,
      env,
      storage: {} as LocalStorage,
      catalog,
      boss: {} as Boss,
      limiter,
    });

    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind test API server");
    const wsHandle = attachWebSocketServer(server, {
      db: mockDb,
      env,
      auth: mockAuth,
      catalog,
      limiter,
    });
    apiUrl = `http://127.0.0.1:${addr.port}`;
    wsBase = `ws://127.0.0.1:${addr.port}`;

    cleanups.push(async () => {
      await wsHandle.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
  });

  afterAll(async () => {
    for (const close of cleanups.reverse()) await close();
  });

  it("helpers compute RMS energy and split streaming TTS sentences", () => {
    expect(computePcm16Rms(makeSilencePcm(16_000, 100))).toBe(0);
    expect(computePcm16Rms(makeSinePcm(16_000, 100, 0.5))).toBeGreaterThan(0.3);
    expect(drainTtsSentences("你好，世界！下一句还没", false)).toEqual({
      ready: ["你好，世界！"],
      rest: "下一句还没",
    });
    expect(drainTtsSentences("最后一段", true)).toEqual({
      ready: ["最后一段"],
      rest: "",
    });
  });

  it("streams breeze.tts over SSE and WebSocket with instruction and parameters", async () => {
    const sseRes = await fetch(`${apiUrl}/api/v1/stream/tts`, {
      method: "POST",
      headers: {
        Authorization: "Bearer mp_valid_test_key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        deploymentId: "tts-breeze",
        text: "[笑] 你好，这是 Breeze 流式测试。",
        instruction: "温柔清晰的年轻女声。",
        parameters: { cfgScale: 4, temperature: 0.85, seed: 123 },
      }),
    });
    expect(sseRes.status).toBe(200);
    const events = parseSse(await sseRes.text());
    expect(events[0].event).toBe("meta");
    expect(events[0].data.format).toBe("pcm_s16le");
    expect(events.some((e) => e.event === "audio")).toBe(true);
    expect(events.at(-1)?.event).toBe("done");

    const wsResult = await new Promise<{ gotMeta: boolean; bytes: number; gotDone: boolean }>(
      (resolve, reject) => {
        const ws = new WebSocket(`${wsBase}/api/v1/ws/tts`, {
          headers: { Authorization: "Bearer mp_valid_test_key" },
        });
        let gotMeta = false;
        let bytes = 0;
        let gotDone = false;
        ws.on("open", () => {
          ws.send(
            JSON.stringify({
              type: "start",
              deploymentId: "tts-breeze",
              instruction: "温暖自然。",
              parameters: { cfgScale: 4, topP: 0.95 },
            }),
          );
        });
        ws.on("message", (data, isBinary) => {
          if (isBinary) {
            const buf = data as Buffer;
            expect(buf.byteLength % 2).toBe(0);
            bytes += buf.byteLength;
            return;
          }
          const msg = JSON.parse(data.toString()) as { type: string };
          if (msg.type === "ready") {
            ws.send(JSON.stringify({ type: "text", text: "你好，Breeze WebSocket。" }));
            ws.send(JSON.stringify({ type: "end" }));
          } else if (msg.type === "audio_meta") {
            gotMeta = true;
          } else if (msg.type === "done") {
            gotDone = true;
            ws.close();
          } else if (msg.type === "error") {
            reject(new Error(data.toString()));
          }
        });
        ws.on("error", reject);
        ws.on("close", () => resolve({ gotMeta, bytes, gotDone }));
      },
    );
    expect(wsResult.gotMeta).toBe(true);
    expect(wsResult.bytes).toBeGreaterThan(0);
    expect(wsResult.gotDone).toBe(true);
  });

  it("streams TTS over SSE and raw binary PCM", async () => {
    const sseRes = await fetch(`${apiUrl}/api/v1/stream/tts`, {
      method: "POST",
      headers: {
        Authorization: "Bearer mp_valid_test_key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        deploymentId: "tts-cosy",
        text: "你好，欢迎使用流式语音合成。",
      }),
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    expect(sseRes.headers.get("x-accel-buffering")).toBe("no");
    const events = parseSse(await sseRes.text());
    expect(events[0].event).toBe("meta");
    expect(events[0].data.sampleRate).toBe(24_000);
    expect(events.some((e) => e.event === "audio")).toBe(true);
    expect(events[events.length - 1].event).toBe("done");

    const binRes = await fetch(`${apiUrl}/api/v1/stream/tts`, {
      method: "POST",
      headers: {
        Authorization: "Bearer mp_valid_test_key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        deploymentId: "tts-cosy",
        text: "你好。",
        format: "binary",
      }),
    });
    expect(binRes.status).toBe(200);
    expect(binRes.headers.get("content-type")).toBe("audio/pcm");
    expect(binRes.headers.get("x-audio-sample-rate")).toBe("24000");
    const bin = Buffer.from(await binRes.arrayBuffer());
    expect(bin.byteLength).toBeGreaterThan(0);
    expect(bin.byteLength % 2).toBe(0);
  });

  it("streams chunked WAV ASR over SSE", async () => {
    const pcm = makeSinePcm(16_000, 11_000); // 11s > 5s chunkSeconds -> 3 chunks
    const wav = Buffer.concat([buildWavHeader(pcm.byteLength, 16_000), pcm]);
    const form = new FormData();
    form.set("deploymentId", "asr-http");
    form.set("chunkSeconds", "5");
    form.set("file", new File([new Uint8Array(wav)], "long.wav", { type: "audio/wav" }));

    const res = await fetch(`${apiUrl}/api/v1/stream/asr`, {
      method: "POST",
      headers: { Authorization: "Bearer mp_valid_test_key" },
      body: form,
    });
    expect(res.status).toBe(200);
    const events = parseSse(await res.text());
    expect(events[0].event).toBe("meta");
    expect(events[0].data.mode).toBe("chunked_wav");
    expect(events[0].data.totalSegments).toBe(3);
    const segments = events.filter((e) => e.event === "segment");
    expect(segments).toHaveLength(3);
    expect(events[events.length - 1].event).toBe("done");
  });

  it("rejects unauthenticated WebSocket upgrades and supports bidirectional WS TTS", async () => {
    const unauthStatus = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`${wsBase}/api/v1/ws/tts`);
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("error", () => undefined);
    });
    expect(unauthStatus).toBe(403);

    const badBearerStatus = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`${wsBase}/api/v1/ws/tts`, {
        headers: { Authorization: "Bearer mp_bad" },
      });
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("error", () => undefined);
    });
    expect(badBearerStatus).toBe(401);

    const ws = new WebSocket(`${wsBase}/api/v1/ws/tts`, {
      headers: { Authorization: "Bearer mp_valid_test_key" },
    });
    const jsonMsgs: Array<Record<string, unknown>> = [];
    let binaryBytes = 0;

    await new Promise<void>((resolve, reject) => {
      ws.on("error", reject);
      ws.on("open", () => {
        ws.send(JSON.stringify({ type: "start", deploymentId: "tts-cosy" }));
      });
      ws.on("message", (data, isBinary) => {
        if (isBinary) {
          const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          expect(buf.byteLength % 2).toBe(0);
          binaryBytes += buf.byteLength;
          return;
        }
        const msg = JSON.parse(data.toString()) as Record<string, unknown>;
        jsonMsgs.push(msg);
        if (msg.type === "ready") {
          ws.send(JSON.stringify({ type: "text", text: "第一句。" }));
          ws.send(JSON.stringify({ type: "text", text: "第二句还没完" }));
          ws.send(JSON.stringify({ type: "flush" }));
        } else if (msg.type === "flushed") {
          ws.send(JSON.stringify({ type: "cancel" }));
        } else if (msg.type === "canceled") {
          ws.send(JSON.stringify({ type: "end" }));
        } else if (msg.type === "done") {
          resolve();
        }
      });
    });

    expect(binaryBytes).toBeGreaterThan(0);
    expect(jsonMsgs.some((m) => m.type === "audio_meta")).toBe(true);
    expect(jsonMsgs.some((m) => m.type === "flushed")).toBe(true);
    expect(jsonMsgs.some((m) => m.type === "canceled")).toBe(true);
    expect(jsonMsgs.some((m) => m.type === "done")).toBe(true);
    ws.close();
  });

  it("supports WS ASR in both server-side VAD mode and native funasr.stream mode", async () => {
    // 1) VAD mode against HTTP funasr.batch
    const vadWs = new WebSocket(`${wsBase}/api/v1/ws/asr`, {
      headers: { Authorization: "Bearer mp_valid_test_key" },
    });
    const vadMsgs: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve, reject) => {
      vadWs.on("error", reject);
      vadWs.on("open", () => {
        vadWs.send(
          JSON.stringify({
            type: "start",
            deploymentId: "asr-http",
            sampleRate: 16_000,
            interimIntervalMs: 0,
            vad: { silenceMs: 300, minSpeechMs: 200, maxSegmentMs: 5000, energyThreshold: 0.02 },
          }),
        );
      });
      vadWs.on("message", (data) => {
        const msg = JSON.parse(data.toString()) as Record<string, unknown>;
        vadMsgs.push(msg);
        if (msg.type === "ready") {
          vadWs.send(makeSinePcm(16_000, 500));
          vadWs.send(makeSilencePcm(16_000, 400));
          vadWs.send(JSON.stringify({ type: "end" }));
        } else if (msg.type === "done") {
          resolve();
        }
      });
    });
    expect(vadMsgs.some((m) => m.type === "ready" && m.mode === "vad")).toBe(true);
    expect(vadMsgs.some((m) => m.type === "speech_start")).toBe(true);
    expect(vadMsgs.some((m) => m.type === "speech_end")).toBe(true);
    expect(vadMsgs.some((m) => m.type === "final")).toBe(true);
    vadWs.close();

    // 2) Native funasr.stream WS bridge mode
    const nativeWs = new WebSocket(`${wsBase}/api/v1/ws/asr`, {
      headers: { Authorization: "Bearer mp_valid_test_key" },
    });
    const nativeMsgs: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve, reject) => {
      nativeWs.on("error", reject);
      nativeWs.on("open", () => {
        nativeWs.send(
          JSON.stringify({
            type: "start",
            deploymentId: "asr-ws",
            sampleRate: 16_000,
          }),
        );
      });
      nativeWs.on("message", (data) => {
        const msg = JSON.parse(data.toString()) as Record<string, unknown>;
        nativeMsgs.push(msg);
        if (msg.type === "ready") {
          nativeWs.send(makeSinePcm(16_000, 200));
          nativeWs.send(JSON.stringify({ type: "end" }));
        } else if (msg.type === "done") {
          resolve();
        }
      });
    });
    expect(nativeMsgs.some((m) => m.type === "ready" && m.mode === "native")).toBe(true);
    expect(nativeMsgs.some((m) => m.type === "partial" && m.text === "正在")).toBe(true);
    expect(nativeMsgs.some((m) => m.type === "final" && m.text === "正在测试原生流式。")).toBe(
      true,
    );
    nativeWs.close();
  });
});
