import type { Deployment, ModelAdapter } from "@modalplane/core/types";
import { demoAdapter } from "./demo.ts";
import { compatibleAudioAdapter } from "./compatible-audio.ts";
export { ProviderError } from "./compatible-audio.ts";
const adapters: Record<Deployment["adapter"], ModelAdapter> = {
  "demo.echo": demoAdapter, "compatible.asr": compatibleAudioAdapter, "compatible.tts": compatibleAudioAdapter,
};
export function getAdapter(id: Deployment["adapter"]) {
  const adapter = adapters[id];
  if (!adapter) throw new Error("Unknown adapter");
  return adapter;
}
