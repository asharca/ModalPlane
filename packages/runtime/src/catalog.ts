import { readFileSync } from "node:fs";
import { z } from "zod";
import { DomainError, operationSchema, slotNameSchema } from "@modalplane/core";
import type { AdapterDescriptor } from "@modalplane/core";
import type { Deployment, InputSlot, PublicDeployment } from "@modalplane/core/types";
import { demoDescriptor, getDescriptor } from "@modalplane/adapters/descriptors";

const DEMO_DEPLOYMENT_ID = "demo-echo";
const limitSchema = z.strictObject({
  maxBytes: z.number().int().positive().optional(),
  maxChars: z.number().int().positive().optional(),
  maxItems: z.number().int().positive().optional(),
  mimeTypes: z.array(z.string().min(1).max(120)).min(1).optional(),
});
const itemSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/), name: z.string().min(1).max(120),
  adapter: z.string().min(1).max(80), operation: operationSchema.optional(),
  model: z.string().min(1).max(200), revision: z.string().min(1).max(120),
  locality: z.enum(["local", "external"]), enabled: z.boolean().default(false),
  baseUrl: z.url().optional(), apiKeyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  inputs: z.record(slotNameSchema, limitSchema).optional(),
});
type Item = z.infer<typeof itemSchema>;
type Limits = z.infer<typeof limitSchema>;

/** Browser-safe view: adapter id, replay policy and connection never leave the server. */
export function publicDeployment(deployment: Deployment): PublicDeployment {
  const { id, name, operation, model, revision, locality, inputs, outputs, supportsCancel, parameterSchema } = deployment;
  return { id, name, operation, model, revision, locality, inputs, outputs, supportsCancel, parameterSchema };
}

/** Applies configured limits to a descriptor slot. Configuration may only narrow what the adapter supports. */
function narrowSlot(deploymentId: string, slot: InputSlot, limits: Limits): InputSlot {
  const fail = (reason: string) => { throw new Error(`Deployment ${deploymentId}, input ${slot.name}: ${reason}`); };
  const above = (value: number | undefined, max: number) => value !== undefined && value > max;
  if (slot.type === "text") {
    if (limits.maxBytes !== undefined || limits.maxItems !== undefined || limits.mimeTypes !== undefined) fail("text inputs only accept maxChars");
    if (above(limits.maxChars, slot.maxChars)) fail("maxChars exceeds the adapter limit");
    return { ...slot, maxChars: limits.maxChars ?? slot.maxChars };
  }
  if (limits.maxChars !== undefined) fail("asset inputs do not accept maxChars");
  if (above(limits.maxBytes, slot.maxBytes)) fail("maxBytes exceeds the adapter limit");
  if (above(limits.maxItems, slot.maxItems)) fail("maxItems exceeds the adapter limit");
  if (limits.mimeTypes?.some((type) => !slot.mimeTypes.includes(type))) fail("mimeTypes are not all supported by the adapter");
  return {
    ...slot,
    maxBytes: limits.maxBytes ?? slot.maxBytes, maxItems: limits.maxItems ?? slot.maxItems,
    mimeTypes: [...(limits.mimeTypes ?? slot.mimeTypes)],
  };
}
function connectionFor(item: Item, descriptor: AdapterDescriptor): Deployment["connection"] {
  if (!descriptor.requiresConnection) {
    if (item.baseUrl !== undefined || item.apiKeyEnv !== undefined) throw new Error(`Deployment ${item.id}: adapter ${descriptor.id} takes no baseUrl/apiKeyEnv`);
    return undefined;
  }
  if (item.baseUrl === undefined || item.apiKeyEnv === undefined) throw new Error(`Deployment ${item.id}: adapter ${descriptor.id} requires baseUrl and apiKeyEnv`);
  const url = new URL(item.baseUrl);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("Invalid model endpoint");
  if (item.locality === "external" && url.protocol !== "https:") throw new Error("External model endpoints require HTTPS");
  return { baseUrl: item.baseUrl, apiKeyEnv: item.apiKeyEnv };
}
function deploymentFrom(
  descriptor: AdapterDescriptor,
  base: Pick<Deployment, "id" | "name" | "model" | "revision" | "locality" | "connection"> & { operation?: string; inputs?: Record<string, Limits> },
): Deployment {
  const limits = base.inputs ?? {};
  for (const name of Object.keys(limits)) {
    if (!descriptor.inputs.some((slot) => slot.name === name)) throw new Error(`Deployment ${base.id}: unknown input ${name} for adapter ${descriptor.id}`);
  }
  return {
    id: base.id, name: base.name, model: base.model, revision: base.revision, locality: base.locality,
    operation: base.operation ?? descriptor.operation, adapter: descriptor.id,
    inputs: descriptor.inputs.map((slot) => narrowSlot(base.id, slot, limits[slot.name] ?? {})),
    outputs: [...descriptor.outputs],
    replaySafe: descriptor.replaySafe, supportsCancel: descriptor.supportsCancel,
    parameterSchema: z.toJSONSchema(descriptor.parameters),
    ...(base.connection ? { connection: base.connection } : {}),
  };
}

export function buildCatalog(config: unknown, demo: boolean): Map<string, Deployment> {
  const items = z.array(itemSchema).parse(config);
  const map = new Map<string, Deployment>();
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) throw new Error(`Duplicate deployment id: ${item.id}`);
    seen.add(item.id);
    if (item.id === DEMO_DEPLOYMENT_ID) throw new Error(`${DEMO_DEPLOYMENT_ID} is a reserved deployment id`);
    if (item.adapter === demoDescriptor.id) throw new Error(`${demoDescriptor.id} is enabled only through ENABLE_DEMO_ADAPTER`);
    // Every entry is validated, so a disabled deployment cannot hide an unsafe configuration until enabled.
    const descriptor = getDescriptor(item.adapter);
    const deployment = deploymentFrom(descriptor, { ...item, connection: connectionFor(item, descriptor) });
    if (item.enabled) map.set(item.id, deployment);
  }
  if (demo) {
    map.set(DEMO_DEPLOYMENT_ID, deploymentFrom(demoDescriptor, {
      id: DEMO_DEPLOYMENT_ID, name: "Pipeline Echo · 非 AI 测试", model: "echo", revision: "1", locality: "demo",
    }));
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
