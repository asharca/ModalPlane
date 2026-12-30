/** Dotted capability id such as `audio.transcribe`. Deployments declare it; code never branches on it. */
export type Operation = string;
export type TaskStatus =
  | "queued"
  | "running"
  | "cancel_requested"
  | "succeeded"
  | "failed"
  | "canceled";
export type OutputKind = "text" | "json" | "document" | "image" | "audio" | "video";
export type StreamTransport = "sse" | "ws";
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** One named input a deployment accepts. Limits are the effective ones after configuration narrowing. */
export type InputSlot =
  | { name: string; label: string; type: "text"; required: boolean; maxChars: number }
  | {
      name: string;
      label: string;
      type: "asset";
      required: boolean;
      maxItems: number;
      mimeTypes: string[];
      maxBytes: number;
    };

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
  streaming?: readonly StreamTransport[];
  parameterSchema: Record<string, unknown>;
};
/** Server-only connection descriptor for a deployment. */
export type DeploymentConnection =
  | { kind?: "env"; baseUrl: string; apiKeyEnv: string }
  | { kind: "db"; baseUrl: string; connectionId: string; encryptedApiKey: string | null };

/** Server-only frozen deployment configuration. Do NOT serialize to the browser. */
export type Deployment = PublicDeployment & {
  adapter: string;
  replaySafe: boolean;
  connection?: DeploymentConnection;
};
export type AssetSnapshot = {
  id: string;
  filename: string;
  mimeType: string | null;
  byteSize: number;
  status: string;
  createdAt: string;
};
export type ResultOutput = {
  kind: OutputKind;
  assetId: string;
  filename: string;
  mimeType: string;
  preview?: string;
};
export type NormalizedResult = { schemaVersion: 1; outputs: ResultOutput[]; warnings: string[] };
export type TaskInputDetail =
  | { slot: string; type: "text"; text: string }
  | {
      slot: string;
      type: "asset";
      assetId: string;
      filename?: string;
      mimeType?: string | null;
      byteSize?: number;
    };
export type TaskSnapshot = {
  id: string;
  title: string;
  operation: Operation;
  deploymentId: string;
  deploymentName: string;
  status: TaskStatus;
  phase: string;
  errorCode: string | null;
  result: NormalizedResult | null;
  createdAt: string;
  completedAt: string | null;
  supportsCancel: boolean;
  parameters?: Record<string, Json>;
  inputs?: TaskInputDetail[];
};

export type PublicAdapterDescriptor = {
  id: string;
  operation: Operation;
  inputs: InputSlot[];
  outputs: OutputKind[];
  replaySafe: boolean;
  supportsCancel: boolean;
  requiresConnection: boolean;
  parameterSchema: Record<string, unknown>;
};

export type ModelConnectionSnapshot = {
  id: string;
  name: string;
  baseUrl: string;
  locality: "local" | "external";
  enabled: boolean;
  apiKeyConfigured: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ManagedDeploymentSnapshot = {
  id: string;
  name: string;
  adapter: string;
  operation: Operation;
  model: string;
  revision: string;
  locality: "local" | "external" | "demo";
  connectionId: string | null;
  inputsConfig: Record<string, unknown>;
  enabled: boolean;
  source: "db" | "file" | "demo";
  createdAt?: string;
  updatedAt?: string;
};

export type GatewayGroupSnapshot = {
  id: number;
  name: string;
  description: string;
  platform: string;
  status: string;
  rateMultiplier?: number;
  allowImageGeneration?: boolean;
};

export type DiscoveredDeploymentCandidate = {
  suggestedId: string;
  suggestedName: string;
  model: string;
  displayName: string;
  adapter: string;
  operation: Operation;
  connectionId: string;
  protocol: "openai" | "anthropic" | "gemini";
  recommended: boolean;
  existingDeploymentId?: string;
};

export type OAuthImportSessionSnapshot = {
  connected: boolean;
  gatewayOrigin?: string;
  inferenceOrigin?: string;
  locality?: "local" | "external";
  canCreateApiKey?: boolean;
  groups?: GatewayGroupSnapshot[];
};

export type UserRole = "user" | "admin";

export type AdminUserSummary = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
};

export type QuotaOverrideValue = number | "unlimited" | null;

export type QuotaOverrides = {
  maxActiveTasks: QuotaOverrideValue;
  maxAssets: QuotaOverrideValue;
  maxStorageBytes: QuotaOverrideValue;
  maxUploadBytes: QuotaOverrideValue;
};

export type EffectiveQuotas = {
  maxActiveTasks: number | null;
  maxAssets: number | null;
  maxStorageBytes: number | null;
  maxUploadBytes: number | null;
};

export type AdminUserQuotaSnapshot = {
  effective: EffectiveQuotas;
  overrides: QuotaOverrides;
};

export type AdminQuotaDefaultsSnapshot = {
  envDefaults: {
    maxActiveTasks: number;
    maxAssets: number;
    maxStorageBytes: number;
    maxUploadBytes: number;
  };
  overrides: QuotaOverrides;
  effective: EffectiveQuotas;
};

export type AdminUserSnapshot = AdminUserSummary & {
  createdAt: string;
  stats: {
    totalTasks: number;
    activeTasks: number;
    assetCount: number;
    storageBytes: number;
    apiKeyCount: number;
  };
  quotas: AdminUserQuotaSnapshot;
};

export type AdminOverviewSnapshot = {
  userCount: number;
  adminCount: number;
  totalTasks: number;
  activeTasks: number;
  assetCount: number;
  storageBytes: number;
  enabledDeployments: number;
};

export type AdminTaskSnapshot = TaskSnapshot & {
  owner: AdminUserSummary;
};

export type AdminAssetSnapshot = AssetSnapshot & {
  owner: AdminUserSummary;
};

export type ApiKeySnapshot = {
  id: string;
  name: string | null;
  start: string | null;
  prefix: string | null;
  enabled: boolean;
  createdAt: string;
  lastRequest: string | null;
  expiresAt: string | null;
};

export type CreatedApiKeySnapshot = ApiKeySnapshot & {
  key: string;
};

export type CurrentUserSnapshot = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  quotas: {
    activeTasks: number;
    maxActiveTasks: number | null;
    assetCount: number;
    maxAssets: number | null;
    storageBytes: number;
    maxStorageBytes: number | null;
    maxUploadBytes: number | null;
  };
};

/** Adapter view of one input. Assets are opened as streams; adapters never see storage keys or paths. */
export type ExecutionInput =
  | { slot: string; type: "text"; text: string }
  | {
      slot: string;
      type: "asset";
      assetId: string;
      filename: string;
      mimeType: string;
      byteSize: number;
      open: () => AsyncIterable<Uint8Array>;
    };
export type AdapterOutput = {
  kind: OutputKind;
  filename: string;
  mimeType: string;
  body: Uint8Array | AsyncIterable<Uint8Array>;
};
export type AdapterContext = {
  signal: AbortSignal;
  progress: (phase: string) => Promise<void>;
  /** Streams one output into private storage. It becomes visible only when the task commits. */
  emit: (output: AdapterOutput) => Promise<{ assetId: string }>;
  /** Resolves the server-side API key for a deployment without exposing encryption internals to adapters. */
  resolveApiKey?: (deployment: Deployment) => string | undefined;
};
/**
 * `completed`: every output was emitted.
 * `waiting`: a remote job was accepted; the worker persists `handle` and calls `resume` after `pollAfterSeconds`.
 */
export type AdapterStep =
  | { state: "completed"; warnings: string[] }
  | { state: "waiting"; handle: Json; pollAfterSeconds: number };
export interface ModelAdapter {
  start(
    deployment: Deployment,
    inputs: ExecutionInput[],
    parameters: Record<string, Json>,
    context: AdapterContext,
  ): Promise<AdapterStep>;
  /** Continues a persisted remote job. Must be safe to call repeatedly with the same handle. */
  resume?(deployment: Deployment, handle: Json, context: AdapterContext): Promise<AdapterStep>;
  /** Best-effort remote cancellation of a persisted remote job. */
  cancel?(deployment: Deployment, handle: Json): Promise<void>;
}
