import { describe, expect, it } from "vitest";
import { createTaskSchema, createUploadSchema } from "@modalplane/core";
import type { Deployment } from "@modalplane/core/types";
import { getDescriptor } from "@modalplane/adapters/descriptors";
import { buildCatalog, publicDeployment } from "@modalplane/runtime/catalog";
import { readEnvironment } from "@modalplane/runtime/config";

const valid = { operation: "system.echo", deploymentId: "demo-echo", inputs: [{ slot: "text", type: "text", text: "hello" }] };
describe("public request boundary", () => {
  it("accepts the shared protocol", () => expect(createTaskSchema.parse(valid).parameters).toEqual({}));
  it("requires a named slot on every input", () => expect(() => createTaskSchema.parse({ ...valid, inputs: [{ type: "text", text: "hello" }] })).toThrow());
  it("rejects malformed slot names", () => expect(() => createTaskSchema.parse({ ...valid, inputs: [{ slot: "../audio", type: "text", text: "hello" }] })).toThrow());
  it("accepts ordered inputs for several slots", () => {
    const inputs = [{ slot: "image", type: "asset", assetId: "6d4a3f0e-2c1b-4f6a-9b8e-1a2b3c4d5e6f" }, { slot: "prompt", type: "text", text: "describe" }];
    expect(createTaskSchema.parse({ ...valid, inputs }).inputs.map((input) => input.slot)).toEqual(["image", "prompt"]);
  });
  it("rejects endpoint overrides", () => expect(() => createTaskSchema.parse({ ...valid, baseUrl: "http://evil.test" })).toThrow());
  it("rejects forged owner IDs", () => expect(() => createTaskSchema.parse({ ...valid, ownerId: "another-user" })).toThrow());
  it("rejects file paths instead of asset IDs", () => expect(() => createTaskSchema.parse({ ...valid, inputs: [{ slot: "audio", type: "asset", path: "/etc/passwd" }] })).toThrow());
  it("rejects undotted operations", () => expect(() => createTaskSchema.parse({ ...valid, operation: "echo" })).toThrow());
  it("rejects negative upload sizes", () => expect(() => createUploadSchema.parse({ filename: "x", byteSize: -1 })).toThrow());
});
describe("single sign-on configuration", () => {
  const base = { WEB_ORIGIN: "https://mp.example.test", BETTER_AUTH_URL: "https://mp.example.test", BETTER_AUTH_SECRET: "x".repeat(40), DATABASE_URL: "postgresql://db/modalplane", NODE_ENV: "production" };
  const oidc = { OIDC_ISSUER: "https://sso.example.test/realms/main", OIDC_CLIENT_ID: "modalplane", OIDC_CLIENT_SECRET: "secret" };
  it("stays disabled without OIDC settings, including empty values from Compose", () => expect(readEnvironment({ ...base, OIDC_ISSUER: "", OIDC_CLIENT_ID: "", OIDC_CLIENT_SECRET: "" }).OIDC_ISSUER).toBeUndefined());
  it("accepts a complete HTTPS configuration", () => expect(readEnvironment({ ...base, ...oidc }).OIDC_CLIENT_ID).toBe("modalplane"));
  it("rejects a partial configuration instead of silently disabling SSO", () => expect(() => readEnvironment({ ...base, OIDC_ISSUER: oidc.OIDC_ISSUER, OIDC_CLIENT_ID: "modalplane" })).toThrow(/together/));
  it("requires an HTTPS issuer in production", () => expect(() => readEnvironment({ ...base, ...oidc, OIDC_ISSUER: "http://sso.example.test/realms/main" })).toThrow(/HTTPS/));
});
describe("adapter descriptors", () => {
  it("does not accept provider-specific injection parameters", () => expect(() => getDescriptor("openai-compatible.transcription").parameters.parse({ baseUrl: "http://evil.test" })).toThrow());
  it("rejects unbounded speech speed", () => expect(() => getDescriptor("openai-compatible.speech").parameters.parse({ speed: 99 })).toThrow());
  it("bounds the echo delay", () => expect(() => getDescriptor("demo.echo").parameters.parse({ delayMs: 60_000 })).toThrow());
  it("fills parameter defaults", () => expect(getDescriptor("openai-compatible.speech").parameters.parse({})).toEqual({ voice: "alloy", speed: 1 }));
  it("rejects unknown adapters", () => expect(() => getDescriptor("unknown.adapter")).toThrow());
});
describe("capability catalog", () => {
  const asr = { id: "asr", name: "ASR", adapter: "openai-compatible.transcription", model: "whisper", revision: "1", locality: "local", enabled: true, baseUrl: "http://127.0.0.1:8000/v1", apiKeyEnv: "PRIVATE_SERVICE_KEY" };
  const tts = { ...asr, id: "tts", adapter: "openai-compatible.speech" };
  const audioSlot = (entry: Map<string, Deployment>) => entry.get("asr")!.inputs.find((slot) => slot.name === "audio");
  it("does not publish demo models unless explicitly enabled", () => expect(buildCatalog([], false).size).toBe(0));
  it("demo is visibly non-AI", () => expect(buildCatalog([], true).get("demo-echo")?.locality).toBe("demo"));
  it("does not let the file configure the demo adapter", () => expect(() => buildCatalog([{ ...asr, adapter: "demo.echo", baseUrl: undefined, apiKeyEnv: undefined }], false)).toThrow());
  it("reserves the demo deployment id", () => expect(() => buildCatalog([{ ...asr, id: "demo-echo" }], true)).toThrow());
  it("derives operation, slots and outputs from the descriptor", () => {
    const entry = buildCatalog([asr], false).get("asr")!;
    expect(entry.operation).toBe("audio.transcribe");
    expect(entry.outputs).toEqual(["text"]);
    expect(audioSlot(buildCatalog([asr], false))).toMatchObject({ type: "asset", required: true, maxItems: 1, maxBytes: 25 * 1024 ** 2 });
  });
  it("applies narrowed limits", () => {
    const narrowed = buildCatalog([{ ...asr, inputs: { audio: { maxBytes: 1024, mimeTypes: ["audio/wav"] } } }], false);
    expect(audioSlot(narrowed)).toMatchObject({ maxBytes: 1024, mimeTypes: ["audio/wav"] });
    const text = buildCatalog([{ ...tts, inputs: { text: { maxChars: 100 } } }], false).get("tts")!.inputs[0];
    expect(text).toMatchObject({ type: "text", maxChars: 100 });
  });
  it("rejects an unknown slot", () => expect(() => buildCatalog([{ ...asr, inputs: { video: { maxBytes: 1 } } }], false)).toThrow());
  it("rejects a limit above the adapter's", () => expect(() => buildCatalog([{ ...asr, inputs: { audio: { maxBytes: 26 * 1024 ** 2 } } }], false)).toThrow());
  it("rejects more items than the adapter accepts", () => expect(() => buildCatalog([{ ...asr, inputs: { audio: { maxItems: 2 } } }], false)).toThrow());
  it("rejects a MIME type the adapter does not accept", () => expect(() => buildCatalog([{ ...asr, inputs: { audio: { mimeTypes: ["video/mp4"] } } }], false)).toThrow());
  it("rejects limits of the other slot type", () => {
    expect(() => buildCatalog([{ ...asr, inputs: { audio: { maxChars: 10 } } }], false)).toThrow();
    expect(() => buildCatalog([{ ...tts, inputs: { text: { maxBytes: 10 } } }], false)).toThrow();
  });
  it("requires a connection for remote adapters", () => expect(() => buildCatalog([{ ...asr, baseUrl: undefined }], false)).toThrow());
  it("strips adapter, replay policy, endpoint and key environment variable from public output", () => {
    const serialized = JSON.stringify(publicDeployment(buildCatalog([asr], false).get("asr")!));
    for (const secret of ["8000", "PRIVATE_SERVICE_KEY", "connection", "openai-compatible", "replaySafe"]) expect(serialized).not.toContain(secret);
  });
  it("publishes the parameter schema as JSON Schema", () => expect(publicDeployment(buildCatalog([tts], false).get("tts")!).parameterSchema).toMatchObject({ type: "object", properties: { speed: { maximum: 4 } } }));
  it("does not promise cancellation/replay for unverified compatible services", () => { const entry = buildCatalog([asr], false).get("asr")!; expect(entry.supportsCancel).toBe(false); expect(entry.replaySafe).toBe(false); });
  it("rejects credential-bearing URLs", () => expect(() => buildCatalog([{ ...asr, baseUrl: "http://user:password@localhost/v1" }], false)).toThrow());
  it("requires HTTPS for external endpoints", () => expect(() => buildCatalog([{ ...asr, locality: "external" }], false)).toThrow());
  it("rejects duplicate IDs", () => expect(() => buildCatalog([asr, asr], false)).toThrow());
  it("does not publish disabled configurations", () => expect(buildCatalog([{ ...asr, enabled: false }], false).size).toBe(0));
});
