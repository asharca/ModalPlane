import { z } from "zod";
import type { InputSlot, Operation, OutputKind, StreamTransport } from "./types.ts";

export * from "./policy.ts";
export * from "./types.ts";

export const operationSchema = z
  .string()
  .max(80)
  .regex(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/);
export const slotNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
export const inputSchema = z.discriminatedUnion("type", [
  z.strictObject({
    slot: slotNameSchema,
    type: z.literal("text"),
    text: z.string().min(1).max(32_000),
  }),
  z.strictObject({ slot: slotNameSchema, type: z.literal("asset"), assetId: z.uuid() }),
]);
export const createTaskSchema = z.strictObject({
  operation: operationSchema,
  deploymentId: z.string().min(1).max(80),
  inputs: z.array(inputSchema).min(1).max(16),
  parameters: z.record(z.string(), z.json()).default({}),
});
export const createUploadSchema = z.strictObject({
  filename: z.string().min(1).max(180),
  byteSize: z.number().int().positive(),
});

/**
 * What an adapter implementation can do. Deployment configuration may only narrow these
 * limits; the catalog merges both into the frozen `Deployment`.
 */
export type AdapterDescriptor = {
  id: string;
  /** Default capability; a deployment may declare another one this adapter serves. */
  operation: Operation;
  inputs: InputSlot[];
  outputs: OutputKind[];
  parameters: z.ZodType;
  replaySafe: boolean;
  supportsCancel: boolean;
  requiresConnection: boolean;
  streaming?: readonly StreamTransport[];
};
