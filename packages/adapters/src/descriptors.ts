// Capability descriptors only. This module must stay free of provider SDK imports so the API
// and catalog can read limits and parameter schemas without loading adapter implementations.

import type { AdapterDescriptor } from "@modalplane/core";
import { z } from "zod";

const MiB = 1024 ** 2;

export const demoDescriptor: AdapterDescriptor = {
  id: "demo.echo",
  operation: "system.echo",
  inputs: [{ name: "text", label: "文本", type: "text", required: true, maxChars: 20_000 }],
  outputs: ["text"],
  parameters: z.strictObject({ delayMs: z.number().int().min(0).max(5000).default(300) }),
  replaySafe: true,
  supportsCancel: true,
  requiresConnection: false,
};

const transcriptionDescriptor: AdapterDescriptor = {
  id: "openai-compatible.transcription",
  operation: "audio.transcribe",
  inputs: [
    {
      name: "audio",
      label: "音频",
      type: "asset",
      required: true,
      maxItems: 1,
      maxBytes: 25 * MiB,
      mimeTypes: [
        "audio/mpeg",
        "audio/wav",
        "audio/x-wav",
        "audio/ogg",
        "audio/flac",
        "audio/x-flac",
        "audio/x-m4a",
        "audio/mp4",
        "audio/webm",
      ],
    },
  ],
  outputs: ["text"],
  parameters: z.strictObject({
    language: z
      .string()
      .regex(/^[a-z]{2}$/)
      .optional(),
  }),
  // A paid remote call may have run even when the response was lost.
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

const speechDescriptor: AdapterDescriptor = {
  id: "openai-compatible.speech",
  operation: "audio.synthesize",
  inputs: [{ name: "text", label: "文本", type: "text", required: true, maxChars: 4000 }],
  outputs: ["audio"],
  parameters: z.strictObject({
    voice: z.string().min(1).max(80).default("alloy"),
    speed: z.number().min(0.25).max(4).default(1),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

export const descriptors: Readonly<Record<string, AdapterDescriptor>> = Object.fromEntries(
  [demoDescriptor, transcriptionDescriptor, speechDescriptor].map((descriptor) => [
    descriptor.id,
    descriptor,
  ]),
);

export function getDescriptor(id: string): AdapterDescriptor {
  if (!Object.hasOwn(descriptors, id)) throw new Error(`Unknown adapter: ${id}`);
  return descriptors[id];
}
