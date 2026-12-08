export type Operation =
  | "system.echo"
  | "document.parse"
  | "image.describe"
  | "audio.transcribe"
  | "audio.synthesize"
  | "video.describe"
  | "image.generate"
  | "video.generate";

export const operationLabels: Record<Operation, string> = {
  "system.echo": "链路测试（不调用 AI）",
  "document.parse": "文档解析",
  "image.describe": "图片理解",
  "audio.transcribe": "音频转写",
  "audio.synthesize": "文字转语音",
  "video.describe": "视频理解",
  "image.generate": "图片生成",
  "video.generate": "视频生成",
};
export type TaskStatus = "queued" | "running" | "cancel_requested" | "succeeded" | "failed" | "canceled";
export type Input = { type: "text"; text: string } | { type: "asset"; assetId: string };
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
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
  acceptsText: boolean;
  acceptedMimeTypes: string[];
  maxInputBytes: number;
  maxTextChars: number;
  supportsCancel: boolean;
  parameterSchema: Record<string, unknown>;
};
/** Server-only frozen deployment configuration. Do NOT serialize to the browser. */
export type Deployment = PublicDeployment & {
  adapter: "demo.echo" | "compatible.asr" | "compatible.tts";
  replaySafe: boolean;
  connection?: { baseUrl: string; apiKeyEnv: string };
};
export type AssetSnapshot = {
  id: string; filename: string; mimeType: string | null;
  byteSize: number; status: string; createdAt: string;
};
export type ResultOutput = {
  kind: "text" | "audio" | "image" | "video" | "json";
  assetId: string; filename: string; mimeType: string; preview?: string;
};
export type NormalizedResult = { schemaVersion: 1; outputs: ResultOutput[]; warnings: string[] };
export type TaskSnapshot = {
  id: string; title: string; operation: Operation; deploymentId: string;
  deploymentName: string; status: TaskStatus; phase: string;
  errorCode: string | null; result: NormalizedResult | null;
  createdAt: string; completedAt: string | null; supportsCancel: boolean;
};
export type AdapterOutput = {
  kind: ResultOutput["kind"]; filename: string; mimeType: string; bytes: Uint8Array;
};
export type ExecutionInput =
  | { type: "text"; text: string }
  | { type: "asset"; assetId: string; path: string; mimeType: string; filename: string };
export type AdapterContext = { signal: AbortSignal; progress: (phase: string) => Promise<void> };
export interface ModelAdapter {
  execute(
    deployment: Deployment,
    inputs: ExecutionInput[],
    parameters: Record<string, Json>,
    context: AdapterContext,
  ): Promise<{ outputs: AdapterOutput[]; warnings: string[] }>;
}
