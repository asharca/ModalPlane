import type { ModelAdapter } from "@modalplane/core/types";
import { demoAdapter } from "./demo.ts";
import { speechAdapter, transcriptionAdapter } from "./compatible-audio.ts";
import { descriptors } from "./descriptors.ts";
export { ProviderError } from "./errors.ts";
export { descriptors, getDescriptor } from "./descriptors.ts";

export type AdapterLookup = (id: string) => ModelAdapter;

const adapters: Record<string, ModelAdapter> = {
  "demo.echo": demoAdapter,
  "openai-compatible.transcription": transcriptionAdapter,
  "openai-compatible.speech": speechAdapter,
};
for (const id of Object.keys(descriptors)) {
  if (!Object.hasOwn(adapters, id)) throw new Error(`Adapter descriptor without implementation: ${id}`);
}

export const getAdapter: AdapterLookup = (id) => {
  if (!Object.hasOwn(adapters, id)) throw new Error(`Unknown adapter: ${id}`);
  return adapters[id];
};
