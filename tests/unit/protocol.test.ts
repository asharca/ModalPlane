import { describe, expect, it } from "vitest";
import { createTaskSchema, createUploadSchema, parameterSchemas } from "@modalplane/core";
import { buildCatalog, publicDeployment } from "@modalplane/runtime/catalog";
const valid = { operation: "system.echo", deploymentId: "demo-echo", inputs: [{ type: "text", text: "hello" }] };
describe("public request boundary", () => {
  it("accepts the shared protocol", () => expect(createTaskSchema.parse(valid).parameters).toEqual({}));
  it("rejects endpoint overrides", () => expect(() => createTaskSchema.parse({ ...valid, baseUrl: "http://evil.test" })).toThrow());
  it("rejects forged owner IDs", () => expect(() => createTaskSchema.parse({ ...valid, ownerId: "another-user" })).toThrow());
  it("rejects file paths instead of asset IDs", () => expect(() => createTaskSchema.parse({ ...valid, inputs: [{ type: "asset", path: "/etc/passwd" }] })).toThrow());
  it("rejects negative upload sizes", () => expect(() => createUploadSchema.parse({ filename: "x", byteSize: -1 })).toThrow());
  it("does not accept provider-specific injection parameters", () => expect(() => parameterSchemas["compatible.asr"].parse({ baseUrl: "http://evil.test" })).toThrow());
  it("rejects unbounded speech speed", () => expect(() => parameterSchemas["compatible.tts"].parse({ speed: 99 })).toThrow());
});
describe("capability catalog", () => {
  it("does not publish demo models unless explicitly enabled", () => expect(buildCatalog([], false).size).toBe(0));
  it("demo is visibly non-AI", () => expect(buildCatalog([], true).get("demo-echo")?.locality).toBe("demo"));
  const item = { id: "asr", name: "ASR", adapter: "compatible.asr", model: "whisper", revision: "1", locality: "local", enabled: true, baseUrl: "http://127.0.0.1:8000/v1", apiKeyEnv: "PRIVATE_SERVICE_KEY" };
  it("strips endpoint and key environment variable from public output", () => { const entry = buildCatalog([item], false).get("asr")!; const serialized = JSON.stringify(publicDeployment(entry)); expect(serialized).not.toContain("8000"); expect(serialized).not.toContain("PRIVATE_SERVICE_KEY"); expect(serialized).not.toContain("connection"); });
  it("does not promise cancellation/replay for unverified compatible services", () => { const entry = buildCatalog([item], false).get("asr")!; expect(entry.supportsCancel).toBe(false); expect(entry.replaySafe).toBe(false); });
  it("rejects credential-bearing URLs", () => expect(() => buildCatalog([{ ...item, baseUrl: "http://user:password@localhost/v1" }], false)).toThrow());
  it("requires HTTPS for external endpoints", () => expect(() => buildCatalog([{ ...item, locality: "external" }], false)).toThrow());
  it("rejects duplicate enabled IDs", () => expect(() => buildCatalog([item, item], false)).toThrow());
  it("does not publish disabled configurations", () => expect(buildCatalog([{ ...item, enabled: false }], false).size).toBe(0));
});
