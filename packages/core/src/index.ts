import { z } from "zod";
export * from "./types.ts";
export * from "./policy.ts";

export const operationSchema = z.enum([
  "system.echo", "document.parse", "image.describe", "audio.transcribe",
  "audio.synthesize", "video.describe", "image.generate", "video.generate",
]);
export const inputSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string().min(1).max(20_000) }),
  z.strictObject({ type: z.literal("asset"), assetId: z.uuid() }),
]);
export const createTaskSchema = z.strictObject({
  operation: operationSchema,
  deploymentId: z.string().min(1).max(80),
  inputs: z.array(inputSchema).min(1).max(8),
  parameters: z.record(z.string(), z.json()).default({}),
});
export const createUploadSchema = z.strictObject({
  filename: z.string().min(1).max(180),
  byteSize: z.number().int().positive(),
});
export const parameterSchemas = {
  "demo.echo": z.strictObject({ delayMs: z.number().int().min(0).max(5000).default(300) }),
  "compatible.asr": z.strictObject({ language: z.string().regex(/^[a-z]{2}$/).optional() }),
  "compatible.tts": z.strictObject({ voice: z.string().min(1).max(80).default("alloy"), speed: z.number().min(0.25).max(4).default(1) }),
};
