import { getDescriptor } from "@modalplane/adapters/descriptors";
import { createTaskSchema, createUploadSchema } from "@modalplane/core";
import type { Deployment } from "@modalplane/core/types";
import {
  buildCatalog,
  buildDbCatalog,
  mergeCatalogs,
  publicDeployment,
  validateConnectionUrl,
} from "@modalplane/runtime/catalog";
import { readEnvironment } from "@modalplane/runtime/config";
import { decryptSecret, encryptSecret } from "@modalplane/runtime/secrets";
import { parseByteRange } from "@modalplane/storage";
import { describe, expect, it } from "vitest";

const valid = {
  operation: "system.echo",
  deploymentId: "demo-echo",
  inputs: [{ slot: "text", type: "text", text: "hello" }],
};

describe("public request boundary", () => {
  it("accepts the shared protocol", () =>
    expect(createTaskSchema.parse(valid).parameters).toEqual({}));
  it("requires a named slot on every input", () =>
    expect(() =>
      createTaskSchema.parse({ ...valid, inputs: [{ type: "text", text: "hello" }] }),
    ).toThrow());
  it("rejects malformed slot names", () =>
    expect(() =>
      createTaskSchema.parse({
        ...valid,
        inputs: [{ slot: "../audio", type: "text", text: "hello" }],
      }),
    ).toThrow());
  it("accepts ordered inputs for several slots", () => {
    const inputs = [
      { slot: "image", type: "asset", assetId: "6d4a3f0e-2c1b-4f6a-9b8e-1a2b3c4d5e6f" },
      { slot: "prompt", type: "text", text: "describe" },
    ];
    expect(createTaskSchema.parse({ ...valid, inputs }).inputs.map((input) => input.slot)).toEqual([
      "image",
      "prompt",
    ]);
  });
  it("accepts up to 32k chars on text input", () => {
    expect(
      createTaskSchema.parse({
        ...valid,
        inputs: [{ slot: "text", type: "text", text: "a".repeat(32_000) }],
      }),
    ).toBeTruthy();
  });
  it("rejects endpoint overrides", () =>
    expect(() => createTaskSchema.parse({ ...valid, baseUrl: "http://evil.test" })).toThrow());
  it("rejects forged owner IDs", () =>
    expect(() => createTaskSchema.parse({ ...valid, ownerId: "another-user" })).toThrow());
  it("rejects file paths instead of asset IDs", () =>
    expect(() =>
      createTaskSchema.parse({
        ...valid,
        inputs: [{ slot: "audio", type: "asset", path: "/etc/passwd" }],
      }),
    ).toThrow());
  it("rejects undotted operations", () =>
    expect(() => createTaskSchema.parse({ ...valid, operation: "echo" })).toThrow());
  it("rejects negative upload sizes", () =>
    expect(() => createUploadSchema.parse({ filename: "x", byteSize: -1 })).toThrow());
});

describe("single sign-on configuration", () => {
  const base = {
    WEB_ORIGIN: "https://mp.example.test",
    BETTER_AUTH_URL: "https://mp.example.test",
    BETTER_AUTH_SECRET: "x".repeat(40),
    DATABASE_URL: "postgresql://db/modalplane",
    NODE_ENV: "production",
  };
  const oidc = {
    OIDC_ISSUER: "https://sso.example.test/realms/main",
    OIDC_CLIENT_ID: "modalplane",
    OIDC_CLIENT_SECRET: "secret",
  };
  it("stays disabled without OIDC settings, including empty values from Compose", () =>
    expect(
      readEnvironment({ ...base, OIDC_ISSUER: "", OIDC_CLIENT_ID: "", OIDC_CLIENT_SECRET: "" })
        .OIDC_ISSUER,
    ).toBeUndefined());
  it("accepts a complete HTTPS configuration", () =>
    expect(readEnvironment({ ...base, ...oidc }).OIDC_CLIENT_ID).toBe("modalplane"));
  it("rejects a partial configuration instead of silently disabling SSO", () =>
    expect(() =>
      readEnvironment({ ...base, OIDC_ISSUER: oidc.OIDC_ISSUER, OIDC_CLIENT_ID: "modalplane" }),
    ).toThrow(/together/));
  it("requires an HTTPS issuer in production", () =>
    expect(() =>
      readEnvironment({ ...base, ...oidc, OIDC_ISSUER: "http://sso.example.test/realms/main" }),
    ).toThrow(/HTTPS/));
  it("enables SSO sign-up by default while allowing explicit opt-out", () => {
    expect(readEnvironment({ ...base, ...oidc }).OIDC_ALLOW_SIGN_UP).toBe(true);
    expect(readEnvironment({ ...base, ...oidc, OIDC_ALLOW_SIGN_UP: "" }).OIDC_ALLOW_SIGN_UP).toBe(
      true,
    );
    expect(
      readEnvironment({ ...base, ...oidc, OIDC_ALLOW_SIGN_UP: "false" }).OIDC_ALLOW_SIGN_UP,
    ).toBe(false);
  });
});

describe("adapter descriptors", () => {
  it("does not accept provider-specific injection parameters", () =>
    expect(() =>
      getDescriptor("openai-compatible.transcription").parameters.parse({
        baseUrl: "http://evil.test",
      }),
    ).toThrow());
  it("rejects unbounded speech speed", () =>
    expect(() =>
      getDescriptor("openai-compatible.speech").parameters.parse({ speed: 99 }),
    ).toThrow());
  it("bounds the echo delay", () =>
    expect(() => getDescriptor("demo.echo").parameters.parse({ delayMs: 60_000 })).toThrow());
  it("fills parameter defaults for speech", () =>
    expect(getDescriptor("openai-compatible.speech").parameters.parse({})).toEqual({
      voice: "alloy",
      speed: 1,
      format: "wav",
    }));
  it("registers all unified multimodal descriptors", () => {
    const expected: Array<[string, string]> = [
      ["demo.echo", "system.echo"],
      ["openai-compatible.chat", "text.generate"],
      ["openai-compatible.vision", "image.describe"],
      ["openai-compatible.transcription", "audio.transcribe"],
      ["openai-compatible.audio-chat", "audio.describe"],
      ["openai-compatible.speech", "audio.synthesize"],
      ["openai-compatible.image-generate", "image.generate"],
      ["openai-compatible.video-frames", "video.describe"],
      ["openai-compatible.video-generate", "video.generate"],
      ["mineru.v2", "document.parse"],
      ["funasr.batch", "audio.transcribe"],
      ["funasr.stream", "audio.transcribe"],
      ["cosyvoice.preset", "audio.synthesize"],
      ["breeze.tts", "audio.synthesize"],
      ["anthropic.messages", "text.generate"],
      ["anthropic.vision", "image.describe"],
      ["gemini.generate", "text.generate"],
      ["gemini.vision", "image.describe"],
      ["gemini.audio", "audio.describe"],
      ["gemini.video", "video.describe"],
      ["gemini.image-generate", "image.generate"],
    ];
    for (const [id, op] of expected) {
      expect(getDescriptor(id).operation).toBe(op);
    }
  });
  it("fills defaults and validates anthropic.messages and gemini.image-generate parameters", () => {
    expect(getDescriptor("anthropic.messages").parameters.parse({})).toEqual({
      temperature: 0.7,
      maxTokens: 4096,
    });
    expect(() =>
      getDescriptor("anthropic.messages").parameters.parse({ temperature: 1.5 }),
    ).toThrow();
    expect(getDescriptor("gemini.image-generate").parameters.parse({})).toEqual({
      aspectRatio: "1:1",
    });
    expect(() =>
      getDescriptor("gemini.image-generate").parameters.parse({ aspectRatio: "2:1" }),
    ).toThrow();
    expect(getDescriptor("cosyvoice.preset").parameters.parse({})).toEqual({
      mode: "auto",
      voice: "warm-companion",
      autoSegment: true,
      maxSegmentUnits: 70,
      warmup: false,
    });
    expect(() =>
      getDescriptor("cosyvoice.preset").parameters.parse({ maxSegmentUnits: 10 }),
    ).toThrow();
    expect(getDescriptor("breeze.tts").parameters.parse({})).toEqual({
      seed: 42,
      maxNewTokens: 1500,
      temperature: 0.9,
      topP: 1,
      topK: 0,
      doSample: true,
      repetitionPenalty: 1.1,
      speaker: "S0",
      autoSegment: true,
      maxSegmentUnits: 160,
    });
    expect(() => getDescriptor("breeze.tts").parameters.parse({ cfgScale: 0 })).toThrow();
    expect(() => getDescriptor("breeze.tts").parameters.parse({ topK: 500 })).toThrow();
  });
  it("rejects unknown adapters", () => expect(() => getDescriptor("unknown.adapter")).toThrow());
});

describe("capability catalog", () => {
  const asr = {
    id: "asr",
    name: "ASR",
    adapter: "openai-compatible.transcription",
    model: "whisper",
    revision: "1",
    locality: "local",
    enabled: true,
    baseUrl: "http://127.0.0.1:8000/v1",
    apiKeyEnv: "PRIVATE_SERVICE_KEY",
  };
  const tts = { ...asr, id: "tts", adapter: "openai-compatible.speech" };
  const audioSlot = (entry: Map<string, Deployment>) =>
    entry.get("asr")!.inputs.find((slot) => slot.name === "audio");

  it("does not publish demo models unless explicitly enabled", () =>
    expect(buildCatalog([], false).size).toBe(0));
  it("demo is visibly non-AI", () =>
    expect(buildCatalog([], true).get("demo-echo")?.locality).toBe("demo"));
  it("does not let the file configure the demo adapter", () =>
    expect(() =>
      buildCatalog(
        [{ ...asr, adapter: "demo.echo", baseUrl: undefined, apiKeyEnv: undefined }],
        false,
      ),
    ).toThrow());
  it("reserves the demo deployment id", () =>
    expect(() => buildCatalog([{ ...asr, id: "demo-echo" }], true)).toThrow());
  it("derives operation, slots and outputs from the descriptor", () => {
    const entry = buildCatalog([asr], false).get("asr")!;
    expect(entry.operation).toBe("audio.transcribe");
    expect(entry.outputs).toEqual(["text"]);
    expect(audioSlot(buildCatalog([asr], false))).toMatchObject({
      type: "asset",
      required: true,
      maxItems: 1,
      maxBytes: 25 * 1024 ** 2,
    });
  });
  it("applies narrowed limits", () => {
    const narrowed = buildCatalog(
      [{ ...asr, inputs: { audio: { maxBytes: 1024, mimeTypes: ["audio/wav"] } } }],
      false,
    );
    expect(audioSlot(narrowed)).toMatchObject({ maxBytes: 1024, mimeTypes: ["audio/wav"] });
    const text = buildCatalog([{ ...tts, inputs: { text: { maxChars: 100 } } }], false).get("tts")!
      .inputs[0];
    expect(text).toMatchObject({ type: "text", maxChars: 100 });
  });
  it("rejects an unknown slot", () =>
    expect(() => buildCatalog([{ ...asr, inputs: { video: { maxBytes: 1 } } }], false)).toThrow());
  it("rejects a limit above the adapter's", () =>
    expect(() =>
      buildCatalog([{ ...asr, inputs: { audio: { maxBytes: 26 * 1024 ** 2 } } }], false),
    ).toThrow());
  it("rejects more items than the adapter accepts", () =>
    expect(() => buildCatalog([{ ...asr, inputs: { audio: { maxItems: 2 } } }], false)).toThrow());
  it("rejects a MIME type the adapter does not accept", () =>
    expect(() =>
      buildCatalog([{ ...asr, inputs: { audio: { mimeTypes: ["video/mp4"] } } }], false),
    ).toThrow());
  it("rejects limits of the other slot type", () => {
    expect(() => buildCatalog([{ ...asr, inputs: { audio: { maxChars: 10 } } }], false)).toThrow();
    expect(() => buildCatalog([{ ...tts, inputs: { text: { maxBytes: 10 } } }], false)).toThrow();
  });
  it("requires a connection for remote adapters", () =>
    expect(() => buildCatalog([{ ...asr, baseUrl: undefined }], false)).toThrow());
  it("strips adapter, replay policy, endpoint and key environment variable from public output", () => {
    const serialized = JSON.stringify(publicDeployment(buildCatalog([asr], false).get("asr")!));
    for (const secret of [
      "8000",
      "PRIVATE_SERVICE_KEY",
      "connection",
      "openai-compatible",
      "replaySafe",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });
  it("publishes the parameter schema as JSON Schema", () =>
    expect(publicDeployment(buildCatalog([tts], false).get("tts")!).parameterSchema).toMatchObject({
      type: "object",
      properties: { speed: { maximum: 4 } },
    }));
  it("does not promise cancellation/replay for unverified compatible services", () => {
    const entry = buildCatalog([asr], false).get("asr")!;
    expect(entry.supportsCancel).toBe(false);
    expect(entry.replaySafe).toBe(false);
  });
  it("rejects credential-bearing URLs", () =>
    expect(() =>
      buildCatalog([{ ...asr, baseUrl: "http://user:password@localhost/v1" }], false),
    ).toThrow());
  it("requires HTTPS for external endpoints", () =>
    expect(() => buildCatalog([{ ...asr, locality: "external" }], false)).toThrow());
  it("validates ws/wss connection URLs and publishes streaming capabilities", () => {
    expect(validateConnectionUrl("ws://127.0.0.1:10095", "local")).toBe("ws://127.0.0.1:10095");
    expect(validateConnectionUrl("wss://asr.example.com", "external")).toBe(
      "wss://asr.example.com",
    );
    expect(() => validateConnectionUrl("ws://asr.example.com", "external")).toThrow();
    expect(
      publicDeployment(buildCatalog([asr], false).get("asr") ?? ({} as Deployment)).streaming,
    ).toEqual(["sse", "ws"]);
    expect(
      publicDeployment(buildCatalog([tts], false).get("tts") ?? ({} as Deployment)).streaming,
    ).toEqual(["sse", "ws"]);
  });
  it("rejects duplicate IDs", () => expect(() => buildCatalog([asr, asr], false)).toThrow());
  it("does not publish disabled configurations", () =>
    expect(buildCatalog([{ ...asr, enabled: false }], false).size).toBe(0));

  it("compiles DB connections & deployments and hides disabled connections", () => {
    const dbCatalog = buildDbCatalog(
      [
        {
          id: "conn-1",
          name: "OpenAI",
          baseUrl: "https://api.example.test/v1/",
          locality: "external",
          encryptedApiKey: "v1.iv.tag.cipher",
          enabled: true,
        },
        {
          id: "conn-off",
          name: "Disabled",
          baseUrl: "http://127.0.0.1:8000/v1",
          locality: "local",
          encryptedApiKey: null,
          enabled: false,
        },
      ],
      [
        {
          id: "chat-1",
          name: "Chat",
          adapter: "openai-compatible.chat",
          operation: "text.generate",
          model: "gpt-4o",
          revision: "2026",
          connectionId: "conn-1",
          inputsConfig: { text: { maxChars: 5000 } },
          enabled: true,
        },
        {
          id: "chat-off",
          name: "Chat Off",
          adapter: "openai-compatible.chat",
          operation: "text.generate",
          model: "gpt-4o",
          revision: "2026",
          connectionId: "conn-off",
          inputsConfig: {},
          enabled: true,
        },
      ],
    );
    expect(dbCatalog.has("chat-1")).toBe(true);
    expect(dbCatalog.has("chat-off")).toBe(false);
    const merged = mergeCatalogs(buildCatalog([], true), dbCatalog);
    expect(merged.has("demo-echo")).toBe(true);
    expect(merged.has("chat-1")).toBe(true);
    const serialized = JSON.stringify(publicDeployment(merged.get("chat-1")!));
    expect(serialized).not.toContain("api.example.test");
    expect(serialized).not.toContain("v1.iv.tag.cipher");
  });
});

describe("encrypted connection secrets", () => {
  const master = "a-very-strong-master-secret-at-least-32-chars";
  it("encrypts and decrypts roundtrip bound to connectionId AAD", () => {
    const envelope = encryptSecret(master, "sk-test-secret-123", "conn-a");
    expect(envelope).not.toContain("sk-test-secret-123");
    expect(decryptSecret(master, envelope, "conn-a")).toBe("sk-test-secret-123");
    expect(() => decryptSecret(master, envelope, "conn-b")).toThrow();
    const tampered = `${envelope.slice(0, -2)}AA`;
    expect(() => decryptSecret(master, tampered, "conn-a")).toThrow();
  });
});

describe("HTTP byte range parsing", () => {
  it("parses explicit, open-ended, and suffix ranges and rejects invalid ones", () => {
    expect(parseByteRange(undefined, 100)).toBeNull();
    expect(parseByteRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=50-500", 100)).toEqual({ start: 50, end: 99 });
    expect(parseByteRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=100-120", 100)).toBe("invalid");
    expect(parseByteRange("bytes=20-10", 100)).toBe("invalid");
    expect(parseByteRange("bytes=0-1,2-3", 100)).toBe("invalid");
  });
});
