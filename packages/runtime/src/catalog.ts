import { readFileSync } from "node:fs";
import { z } from "zod";
import { DomainError, parameterSchemas } from "@modalplane/core";
import type { Deployment, PublicDeployment } from "@modalplane/core/types";

const itemSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/), name: z.string().min(1).max(120),
  adapter: z.enum(["compatible.asr", "compatible.tts"]), model: z.string().min(1).max(200),
  revision: z.string().min(1).max(120), locality: z.enum(["local", "external"]),
  enabled: z.boolean().default(false), baseUrl: z.url(),
  apiKeyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  maxInputBytes: z.number().int().positive().max(100 * 1024 ** 2).default(25 * 1024 ** 2),
  maxTextChars: z.number().int().positive().max(20_000).default(4000),
});
export function publicDeployment(deployment: Deployment): PublicDeployment {
  const { id, name, operation, model, revision, locality, acceptsText, acceptedMimeTypes, maxInputBytes, maxTextChars, supportsCancel, parameterSchema } = deployment;
  return { id, name, operation, model, revision, locality, acceptsText, acceptedMimeTypes, maxInputBytes, maxTextChars, supportsCancel, parameterSchema };
}
export function buildCatalog(config: unknown, demo: boolean): Map<string, Deployment> {
  const items = z.array(itemSchema).parse(config);
  const map = new Map<string, Deployment>();
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) throw new Error(`Duplicate deployment id: ${item.id}`);
    seen.add(item.id);
    if (!item.enabled) continue;
    const url = new URL(item.baseUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("Invalid model endpoint");
    if (item.locality === "external" && url.protocol !== "https:") throw new Error("External model endpoints require HTTPS");
    const isAsr = item.adapter === "compatible.asr";
    map.set(item.id, {
      id: item.id, name: item.name, model: item.model, revision: item.revision, adapter: item.adapter,
      operation: isAsr ? "audio.transcribe" : "audio.synthesize", locality: item.locality,
      acceptsText: !isAsr, acceptedMimeTypes: isAsr ? ["audio/mpeg", "audio/wav", "audio/x-wav", "audio/ogg", "audio/flac", "audio/x-flac", "audio/x-m4a", "audio/mp4", "audio/webm"] : [],
      maxInputBytes: item.maxInputBytes, maxTextChars: item.maxTextChars,
      replaySafe: false, supportsCancel: false,
      parameterSchema: z.toJSONSchema(parameterSchemas[item.adapter]),
      connection: { baseUrl: item.baseUrl, apiKeyEnv: item.apiKeyEnv },
    });
  }
  if (demo) {
    if (seen.has("demo-echo")) throw new Error("demo-echo is a reserved deployment id");
    map.set("demo-echo", {
      id: "demo-echo", name: "Pipeline Echo · 非 AI 测试", model: "echo", revision: "1", adapter: "demo.echo",
      operation: "system.echo", locality: "demo", acceptsText: true, acceptedMimeTypes: [],
      maxInputBytes: 0, maxTextChars: 20_000, replaySafe: true, supportsCancel: true,
      parameterSchema: z.toJSONSchema(parameterSchemas["demo.echo"]),
    });
  }
  return map;
}
export function loadCatalog(path: string, demo: boolean) {
  let parsed: unknown = [];
  try { parsed = JSON.parse(readFileSync(path, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  return buildCatalog(parsed, demo);
}
export function getDeployment(catalog: Map<string, Deployment>, id: string) {
  const value = catalog.get(id);
  if (!value) throw new DomainError("MODEL_NOT_AVAILABLE", 404);
  return value;
}
