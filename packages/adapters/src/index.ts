import type { ModelAdapter } from "@modalplane/core/types";
import {
  cosyvoicePresetAdapter,
  funasrBatchAdapter,
  speechAdapter,
  transcriptionAdapter,
} from "./compatible-audio.ts";
import {
  audioChatAdapter,
  chatAdapter,
  imageGenerateAdapter,
  visionAdapter,
} from "./compatible-multimodal.ts";
import { videoFramesAdapter, videoGenerateAdapter } from "./compatible-video.ts";
import { demoAdapter } from "./demo.ts";
import { descriptors } from "./descriptors.ts";
import { mineruAdapter } from "./mineru.ts";

export { descriptors, getDescriptor } from "./descriptors.ts";
export { ProviderError } from "./errors.ts";

export type AdapterLookup = (id: string) => ModelAdapter;

const adapters: Record<string, ModelAdapter> = {
  "demo.echo": demoAdapter,
  "openai-compatible.chat": chatAdapter,
  "openai-compatible.vision": visionAdapter,
  "openai-compatible.transcription": transcriptionAdapter,
  "openai-compatible.audio-chat": audioChatAdapter,
  "openai-compatible.speech": speechAdapter,
  "openai-compatible.image-generate": imageGenerateAdapter,
  "openai-compatible.video-frames": videoFramesAdapter,
  "openai-compatible.video-generate": videoGenerateAdapter,
  "mineru.v2": mineruAdapter,
  "funasr.batch": funasrBatchAdapter,
  "cosyvoice.preset": cosyvoicePresetAdapter,
};
for (const id of Object.keys(descriptors)) {
  if (!Object.hasOwn(adapters, id))
    throw new Error(`Adapter descriptor without implementation: ${id}`);
}

export const getAdapter: AdapterLookup = (id) => {
  if (!Object.hasOwn(adapters, id)) throw new Error(`Unknown adapter: ${id}`);
  return adapters[id];
};
