/** Dotted capability id such as `audio.transcribe`. Deployments declare it; code never branches on it. */
export type Operation = string;
export type TaskStatus = "queued" | "running" | "cancel_requested" | "succeeded" | "failed" | "canceled";
export type OutputKind = "text" | "json" | "document" | "image" | "audio" | "video";
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** One named input a deployment accepts. Limits are the effective ones after configuration narrowing. */
export type InputSlot =
  | { name: string; label: string; type: "text"; required: boolean; maxChars: number }
  | { name: string; label: string; type: "asset"; required: boolean; maxItems: number; mimeTypes: string[]; maxBytes: number };

export type Input =
  | { slot: string; type: "text"; text: string }
  | { slot: string; type: "asset"; assetId: string };
export type TaskRequest = {
  operation: Operation;
  deploymentId: string;
  inputs: Input[];
  parameters: Record<string, Json>;
};
export type PublicDeployment = {
  id: string;
  name: string;
  operation: Operation;
  model: string;
  revision: string;
  locality: "local" | "external" | "demo";
  inputs: InputSlot[];
  outputs: OutputKind[];
  supportsCancel: boolean;
  parameterSchema: Record<string, unknown>;
};
/** Server-only frozen deployment configuration. Do NOT serialize to the browser. */
export type Deployment = PublicDeployment & {
  adapter: string;
  replaySafe: boolean;
  connection?: { baseUrl: string; apiKeyEnv: string };
};
export type AssetSnapshot = {
  id: string; filename: string; mimeType: string | null;
  byteSize: number; status: string; createdAt: string;
};
export type ResultOutput = {
  kind: OutputKind;
  assetId: string; filename: string; mimeType: string; preview?: string;
};
export type NormalizedResult = { schemaVersion: 1; outputs: ResultOutput[]; warnings: string[] };
export type TaskSnapshot = {
  id: string; title: string; operation: Operation; deploymentId: string;
  deploymentName: string; status: TaskStatus; phase: string;
  errorCode: string | null; result: NormalizedResult | null;
  createdAt: string; completedAt: string | null; supportsCancel: boolean;
};

/** Adapter view of one input. Assets are opened as streams; adapters never see storage keys or paths. */
export type ExecutionInput =
  | { slot: string; type: "text"; text: string }
  | { slot: string; type: "asset"; assetId: string; filename: string; mimeType: string; byteSize: number; open: () => AsyncIterable<Uint8Array> };
export type AdapterOutput = {
  kind: OutputKind; filename: string; mimeType: string;
  body: Uint8Array | AsyncIterable<Uint8Array>;
};
export type AdapterContext = {
  signal: AbortSignal;
  progress: (phase: string) => Promise<void>;
  /** Streams one output into private storage. It becomes visible only when the task commits. */
  emit: (output: AdapterOutput) => Promise<void>;
};
/**
 * `completed`: every output was emitted.
 * `waiting`: a remote job was accepted; the worker persists `handle` and calls `resume` after `pollAfterSeconds`.
 */
export type AdapterStep =
  | { state: "completed"; warnings: string[] }
  | { state: "waiting"; handle: Json; pollAfterSeconds: number };
export interface ModelAdapter {
  start(deployment: Deployment, inputs: ExecutionInput[], parameters: Record<string, Json>, context: AdapterContext): Promise<AdapterStep>;
  /** Continues a persisted remote job. Must be safe to call repeatedly with the same handle. */
  resume?(deployment: Deployment, handle: Json, context: AdapterContext): Promise<AdapterStep>;
  /** Best-effort remote cancellation of a persisted remote job. */
  cancel?(deployment: Deployment, handle: Json): Promise<void>;
}
