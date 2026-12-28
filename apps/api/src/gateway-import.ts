import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { DomainError } from "@modalplane/core";
import type {
  DiscoveredDeploymentCandidate,
  GatewayGroupSnapshot,
  Operation,
} from "@modalplane/core/types";
import { validateConnectionUrl } from "@modalplane/runtime/catalog";
import { z } from "zod";

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const OAUTH_PENDING_TTL_MS = 10 * 60 * 1000;
const OAUTH_REFRESH_SKEW_MS = 30 * 1000;
const MCP_PROTOCOL_VERSION = "2025-03-26";
const ANTHROPIC_VERSION = "2023-06-01";
const MAX_ID_LENGTH = 80;

export type OAuthPendingPayload = {
  gatewayOrigin: string;
  inferenceOrigin: string;
  locality: "local" | "external";
  resource: string;
  tokenEndpoint: string;
  revocationEndpoint: string | null;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
  state: string;
  expiresAt: number;
};

export type OAuthSessionPayload = {
  gatewayOrigin: string;
  inferenceOrigin: string;
  locality: "local" | "external";
  resource: string;
  tokenEndpoint: string;
  revocationEndpoint: string | null;
  clientId: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
  canCreateApiKey: boolean;
};

export type DiscoveredRemoteModel = {
  id: string;
  displayName: string;
};

export type ExistingDeploymentRef = {
  id: string;
  connectionId: string | null;
  model: string;
  adapter: string;
};

export type GroupConnectionTarget = {
  suffix: string;
  labelSuffix?: string;
  baseUrl: string;
  protocolHint: "openai" | "anthropic" | "gemini" | "composite";
  modelFilter?: (modelId: string) => boolean;
};

const authServerMetaSchema = z.object({
  authorization_endpoint: z.string().url(),
  token_endpoint: z.string().url(),
  registration_endpoint: z.string().url(),
  revocation_endpoint: z.string().url().optional(),
  code_challenge_methods_supported: z.array(z.string()).default([]),
});

const protectedResourceMetaSchema = z.object({
  resource: z.string().url(),
});

const dcrResponseSchema = z.object({
  client_id: z.string().min(1).max(2048),
});

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive().optional(),
});

const jsonRpcResponseSchema = z.object({
  result: z.unknown().optional(),
  error: z
    .object({
      code: z.number().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

const mcpToolResultSchema = z.object({
  isError: z.boolean().optional(),
  content: z
    .array(
      z.object({
        type: z.string(),
        text: z.string().optional(),
      }),
    )
    .default([]),
});

const OPERATION_LABEL_SUFFIX: Partial<Record<Operation, string>> = {
  "text.generate": "对话",
  "image.describe": "视觉",
  "audio.describe": "音频理解",
  "video.describe": "视频理解",
  "image.generate": "生图",
  "video.generate": "生视频",
  "audio.synthesize": "语音合成",
  "audio.transcribe": "语音转写",
};

const ADAPTER_ID_SUFFIX: Readonly<Record<string, string>> = {
  "openai-compatible.chat": "chat",
  "openai-compatible.vision": "vision",
  "openai-compatible.audio-chat": "audio",
  "openai-compatible.video-frames": "video",
  "openai-compatible.image-generate": "img",
  "openai-compatible.video-generate": "vidgen",
  "openai-compatible.speech": "tts",
  "openai-compatible.transcription": "asr",
  "anthropic.messages": "chat",
  "anthropic.vision": "vision",
  "gemini.generate": "chat",
  "gemini.vision": "vision",
  "gemini.audio": "audio",
  "gemini.video": "video",
  "gemini.image-generate": "img",
};

const SKIP_OPENAI_MODEL_RE = /embedding|bge-|rerank|moderation/i;
const SKIP_GEMINI_MODEL_RE = /embedding|aqa|^veo/i;
const GEMINI_IMAGE_MODEL_RE = /imagen|image|nano-banana/i;
const GEMINI_MODEL_RE = /gemini|imagen|banana/i;
const CLAUDE_MODEL_RE = /claude/i;
const VIDEO_GEN_RE = /sora|grok-imagine-video|video-gen|seedance/i;
const IMAGE_GEN_RE =
  /gpt-image|dall-e|flux|grok-2-image|grok-imagine-image|kolors|cogview|wanx.*image|imagen/i;
const SPEECH_TTS_RE = /tts-|cosyvoice|speech/i;
const TRANSCRIPTION_ASR_RE = /whisper|transcribe|funasr|sensevoice/i;
const AUDIO_CHAT_RE = /audio-preview|gpt-4o-audio|omni/i;
const VISION_LLM_RE =
  /gpt-4o|gpt-4\.1|gpt-5|o1|o3|o4|grok-2-vision|grok-3|grok-4|claude-|gemini-|qwen.*vl|qwen3|glm-4v|glm-4\.5|kimi-vl|doubao.*vision|internvl|pixtral|llama-4/i;

export function isGeminiModelId(modelId: string): boolean {
  return GEMINI_MODEL_RE.test(modelId);
}

/** Converts arbitrary names/model IDs into a valid ModalPlane resource slug (≤ 80 chars). */
export function slugifyResourceId(parts: readonly string[], fallbackPrefix = "m"): string {
  const cleanFallback =
    fallbackPrefix
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "m";
  const raw = parts
    .join("-")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  let candidate = raw || cleanFallback;
  if (!/^[a-z0-9]/.test(candidate)) candidate = `${cleanFallback}-${candidate}`;
  if (candidate.length > MAX_ID_LENGTH) {
    candidate = candidate.slice(0, MAX_ID_LENGTH).replace(/-+$/g, "");
  }
  return candidate || cleanFallback;
}

function allocateUniqueSlug(
  parts: readonly string[],
  usedIds: Set<string>,
  fallbackPrefix = "m",
): string {
  const base = slugifyResourceId(parts, fallbackPrefix);
  if (!usedIds.has(base)) {
    usedIds.add(base);
    return base;
  }
  for (let i = 2; i < 10_000; i += 1) {
    const suffix = `-${i}`;
    const trimmed = base.slice(0, MAX_ID_LENGTH - suffix.length).replace(/-+$/g, "") || "m";
    const candidate = `${trimmed}${suffix}`;
    if (!usedIds.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
  }
  const fallback = slugifyResourceId([base.slice(0, 40), randomBytes(6).toString("hex")], "m");
  usedIds.add(fallback);
  return fallback;
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

async function readBoundedText(response: Response, maxBytes = MAX_RESPONSE_BYTES): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new Error("Response too large");
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function boundedFetchResponse(
  url: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Response> {
  return fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
}

function validateEndpointUrl(
  rawUrl: string,
  locality: "local" | "external",
  requiredOrigin?: string,
): string {
  const normalized = validateConnectionUrl(rawUrl, locality);
  if (requiredOrigin && new URL(normalized).origin !== requiredOrigin) {
    throw new Error("Endpoint origin mismatch");
  }
  return normalized;
}

/** Discovers Sub2API OAuth 2.1 metadata, registers a public PKCE client, and returns the authorize URL. */
export async function startGatewayOAuth(input: {
  gatewayUrl: string;
  inferenceUrl?: string;
  locality: "local" | "external";
  webOrigin: string;
}): Promise<{ authorizeUrl: string; pending: OAuthPendingPayload }> {
  let gatewayOrigin: string;
  let inferenceOrigin: string;
  try {
    gatewayOrigin = new URL(validateConnectionUrl(input.gatewayUrl, input.locality)).origin;
    inferenceOrigin = input.inferenceUrl?.trim()
      ? new URL(validateConnectionUrl(input.inferenceUrl, input.locality)).origin
      : gatewayOrigin;
  } catch {
    throw new DomainError("INVALID_REQUEST", 400);
  }

  let authMeta: z.infer<typeof authServerMetaSchema>;
  try {
    const res = await boundedFetchResponse(
      `${gatewayOrigin}/.well-known/oauth-authorization-server`,
    );
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error("Metadata status error");
    }
    const parsed = authServerMetaSchema.safeParse(JSON.parse(await readBoundedText(res)));
    if (!parsed.success) throw new Error("Invalid metadata");
    authMeta = parsed.data;
  } catch {
    throw new DomainError("OAUTH_DISCOVERY_FAILED", 502);
  }

  if (!authMeta.code_challenge_methods_supported.includes("S256")) {
    throw new DomainError("OAUTH_DISCOVERY_FAILED", 502);
  }

  let authorizationEndpoint: string;
  let tokenEndpoint: string;
  let registrationEndpoint: string;
  let revocationEndpoint: string | null = null;
  try {
    authorizationEndpoint = validateEndpointUrl(authMeta.authorization_endpoint, input.locality);
    tokenEndpoint = validateEndpointUrl(authMeta.token_endpoint, input.locality, gatewayOrigin);
    registrationEndpoint = validateEndpointUrl(
      authMeta.registration_endpoint,
      input.locality,
      gatewayOrigin,
    );
    if (authMeta.revocation_endpoint) {
      revocationEndpoint = validateEndpointUrl(
        authMeta.revocation_endpoint,
        input.locality,
        gatewayOrigin,
      );
    }
  } catch {
    throw new DomainError("OAUTH_DISCOVERY_FAILED", 502);
  }

  let resource = `${gatewayOrigin}/api/v1/mcp`;
  try {
    const res = await boundedFetchResponse(`${gatewayOrigin}/.well-known/oauth-protected-resource`);
    if (res.ok) {
      const parsed = protectedResourceMetaSchema.safeParse(JSON.parse(await readBoundedText(res)));
      if (parsed.success) {
        const candidate = validateEndpointUrl(parsed.data.resource, input.locality, gatewayOrigin);
        resource = candidate;
      }
    } else {
      await res.body?.cancel().catch(() => undefined);
    }
  } catch {
    /* Fall back to canonical /api/v1/mcp resource path. */
  }

  const redirectUri = `${input.webOrigin.replace(/\/+$/, "")}/admin/models`;
  let clientId: string;
  try {
    const regRes = await boundedFetchResponse(registrationEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "ModalPlane",
        token_endpoint_auth_method: "none",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    });
    if (!regRes.ok) {
      await regRes.body?.cancel().catch(() => undefined);
      throw new Error("DCR failed");
    }
    const parsed = dcrResponseSchema.safeParse(JSON.parse(await readBoundedText(regRes)));
    if (!parsed.success) throw new Error("Invalid DCR response");
    clientId = parsed.data.client_id;
  } catch {
    throw new DomainError("OAUTH_DISCOVERY_FAILED", 502);
  }

  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  const state = randomBytes(24).toString("base64url");

  const authUrl = new URL(authorizationEndpoint);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("scope", "mcp");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("resource", resource);

  const pending: OAuthPendingPayload = {
    gatewayOrigin,
    inferenceOrigin,
    locality: input.locality,
    resource,
    tokenEndpoint,
    revocationEndpoint,
    clientId,
    redirectUri,
    codeVerifier,
    state,
    expiresAt: Date.now() + OAUTH_PENDING_TTL_MS,
  };

  return { authorizeUrl: authUrl.toString(), pending };
}

/** Exchanges an OAuth 2.1 authorization code + PKCE verifier without Authorization or client_secret. */
export async function exchangeGatewayOAuth(
  pending: OAuthPendingPayload,
  params: { code: string; state: string },
): Promise<OAuthSessionPayload> {
  if (!safeEqualStrings(pending.state, params.state) || Date.now() >= pending.expiresAt) {
    throw new DomainError("OAUTH_STATE_INVALID", 400);
  }

  let tokens: z.infer<typeof tokenResponseSchema>;
  try {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: pending.clientId,
      code: params.code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.codeVerifier,
      resource: pending.resource,
    }).toString();
    const res = await boundedFetchResponse(pending.tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error("Token exchange rejected");
    }
    const parsed = tokenResponseSchema.safeParse(JSON.parse(await readBoundedText(res)));
    if (!parsed.success) throw new Error("Invalid token payload");
    tokens = parsed.data;
  } catch {
    throw new DomainError("OAUTH_EXCHANGE_FAILED", 502);
  }

  return {
    gatewayOrigin: pending.gatewayOrigin,
    inferenceOrigin: pending.inferenceOrigin,
    locality: pending.locality,
    resource: pending.resource,
    tokenEndpoint: pending.tokenEndpoint,
    revocationEndpoint: pending.revocationEndpoint,
    clientId: pending.clientId,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? null,
    expiresAt: Date.now() + (tokens.expires_in ?? 600) * 1000,
    canCreateApiKey: false,
  };
}

/** Refreshes a near-expired Sub2API MCP OAuth access token using the rotated refresh token. */
export async function refreshGatewayOAuth(
  session: OAuthSessionPayload,
): Promise<OAuthSessionPayload> {
  if (!session.refreshToken) {
    throw new DomainError("OAUTH_SESSION_EXPIRED", 401);
  }
  try {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: session.clientId,
      refresh_token: session.refreshToken,
    }).toString();
    const res = await boundedFetchResponse(session.tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error("Token refresh rejected");
    }
    const parsed = tokenResponseSchema.safeParse(JSON.parse(await readBoundedText(res)));
    if (!parsed.success) throw new Error("Invalid refresh payload");
    return {
      ...session,
      accessToken: parsed.data.access_token,
      refreshToken: parsed.data.refresh_token ?? session.refreshToken,
      expiresAt: Date.now() + (parsed.data.expires_in ?? 600) * 1000,
    };
  } catch {
    throw new DomainError("OAUTH_SESSION_EXPIRED", 401);
  }
}

export function needsOAuthRefresh(session: OAuthSessionPayload): boolean {
  return Date.now() + OAUTH_REFRESH_SKEW_MS >= session.expiresAt;
}

/** Best-effort RFC 7009 token revocation. */
export async function revokeGatewayOAuth(session: OAuthSessionPayload): Promise<void> {
  if (!session.revocationEndpoint) return;
  const token = session.refreshToken ?? session.accessToken;
  if (!token) return;
  try {
    const body = new URLSearchParams({
      token,
      client_id: session.clientId,
    }).toString();
    const res = await boundedFetchResponse(session.revocationEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    await res.body?.cancel().catch(() => undefined);
  } catch {
    /* Best-effort revocation; local session cookie is cleared regardless. */
  }
}

function parseJsonOrSseText(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Empty MCP response");
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  for (const line of trimmed.split(/\r?\n/)) {
    if (line.startsWith("data:")) {
      const payload = line.slice(5).trim();
      if (payload.startsWith("{")) return JSON.parse(payload);
    }
  }
  throw new Error("Unrecognized MCP response");
}

/** Sends a single stateless JSON-RPC 2.0 request to Sub2API's Management MCP endpoint. */
export async function callGatewayMcp(
  session: OAuthSessionPayload,
  method: string,
  params: Record<string, unknown> = {},
): Promise<unknown> {
  let rawText: string;
  try {
    const res = await boundedFetchResponse(session.resource, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${session.accessToken}`,
        "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: randomUUID(),
        method,
        params,
      }),
    });
    if (res.status === 401) {
      await res.body?.cancel().catch(() => undefined);
      throw new DomainError("OAUTH_SESSION_EXPIRED", 401);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new DomainError("UPSTREAM_MCP_FAILED", 502);
    }
    rawText = await readBoundedText(res, 2 * 1024 * 1024);
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError("UPSTREAM_MCP_FAILED", 502);
  }

  let parsed: z.infer<typeof jsonRpcResponseSchema>;
  try {
    const result = jsonRpcResponseSchema.safeParse(parseJsonOrSseText(rawText));
    if (!result.success || result.data.error) throw new Error("JSON-RPC error");
    parsed = result.data;
  } catch {
    throw new DomainError("UPSTREAM_MCP_FAILED", 502);
  }
  return parsed.result;
}

export async function listMcpTools(session: OAuthSessionPayload): Promise<Set<string>> {
  const result = await callGatewayMcp(session, "tools/list", {});
  const parsed = z
    .object({ tools: z.array(z.object({ name: z.string() })).default([]) })
    .safeParse(result);
  if (!parsed.success) throw new DomainError("UPSTREAM_MCP_FAILED", 502);
  return new Set(parsed.data.tools.map((tool) => tool.name));
}

export async function callMcpTool(
  session: OAuthSessionPayload,
  name: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  const raw = await callGatewayMcp(session, "tools/call", { name, arguments: args });
  const parsed = mcpToolResultSchema.safeParse(raw);
  if (!parsed.success || parsed.data.isError) {
    throw new DomainError("UPSTREAM_MCP_FAILED", 502);
  }
  const text = parsed.data.content.find((item) => item.type === "text")?.text;
  if (!text) throw new DomainError("UPSTREAM_MCP_FAILED", 502);

  let wrapped: { http_status?: number; result?: unknown };
  try {
    wrapped = JSON.parse(text) as { http_status?: number; result?: unknown };
  } catch {
    throw new DomainError("UPSTREAM_MCP_FAILED", 502);
  }
  if (
    typeof wrapped.http_status === "number" &&
    (wrapped.http_status < 200 || wrapped.http_status >= 300)
  ) {
    throw new DomainError("UPSTREAM_MCP_FAILED", 502);
  }
  const inner = wrapped.result;
  if (inner && typeof inner === "object" && !Array.isArray(inner)) {
    const obj = inner as Record<string, unknown>;
    if (typeof obj.code === "number" && "data" in obj) {
      if (obj.code !== 0) throw new DomainError("UPSTREAM_MCP_FAILED", 502);
      return obj.data;
    }
  }
  return inner;
}

const rawGroupSchema = z.object({
  id: z.number().int(),
  name: z.string().min(1),
  description: z.string().optional().default(""),
  platform: z.string().min(1),
  status: z.string().optional().default("active"),
  rate_multiplier: z.number().optional(),
  allow_image_generation: z.boolean().optional(),
});

export async function fetchGatewayGroups(
  session: OAuthSessionPayload,
): Promise<GatewayGroupSnapshot[]> {
  const data = await callMcpTool(session, "user_list_groups", {});
  const items = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as Record<string, unknown>).items)
      ? ((data as Record<string, unknown>).items as unknown[])
      : [];
  const groups: GatewayGroupSnapshot[] = [];
  for (const item of items) {
    const parsed = rawGroupSchema.safeParse(item);
    if (!parsed.success) continue;
    groups.push({
      id: parsed.data.id,
      name: parsed.data.name,
      description: parsed.data.description,
      platform: parsed.data.platform.toLowerCase(),
      status: parsed.data.status,
      ...(parsed.data.rate_multiplier !== undefined
        ? { rateMultiplier: parsed.data.rate_multiplier }
        : {}),
      ...(parsed.data.allow_image_generation !== undefined
        ? { allowImageGeneration: parsed.data.allow_image_generation }
        : {}),
    });
  }
  return groups;
}

export async function createGatewayApiKey(
  session: OAuthSessionPayload,
  input: { groupId: number; name: string },
): Promise<string> {
  const data = await callMcpTool(session, "user_create_api_key", {
    idempotency_key: randomUUID(),
    body: {
      name: input.name.slice(0, 100),
      group_id: input.groupId,
    },
  });
  const parsed = z.object({ key: z.string().min(1) }).safeParse(data);
  if (!parsed.success) throw new DomainError("UPSTREAM_MCP_FAILED", 502);
  return parsed.data.key;
}

export function connectionTargetsForGroup(input: {
  inferenceOrigin: string;
  platform: string;
}): GroupConnectionTarget[] {
  const origin = input.inferenceOrigin.replace(/\/+$/, "");
  const platform = input.platform.toLowerCase();
  if (platform === "gemini") {
    return [{ suffix: "", baseUrl: `${origin}/v1beta`, protocolHint: "gemini" }];
  }
  if (platform === "anthropic") {
    return [{ suffix: "", baseUrl: `${origin}/v1`, protocolHint: "anthropic" }];
  }
  if (platform === "antigravity") {
    return [
      {
        suffix: "claude",
        labelSuffix: "Claude",
        baseUrl: `${origin}/antigravity/v1`,
        protocolHint: "anthropic",
        modelFilter: (id) => CLAUDE_MODEL_RE.test(id),
      },
      {
        suffix: "gemini",
        labelSuffix: "Gemini",
        baseUrl: `${origin}/antigravity/v1beta`,
        protocolHint: "gemini",
        modelFilter: (id) => GEMINI_MODEL_RE.test(id),
      },
    ];
  }
  if (platform === "composite") {
    return [{ suffix: "", baseUrl: `${origin}/v1`, protocolHint: "composite" }];
  }
  return [{ suffix: "", baseUrl: `${origin}/v1`, protocolHint: "openai" }];
}

function parseModelListPayload(raw: unknown): DiscoveredRemoteModel[] {
  const seen = new Set<string>();
  const out: DiscoveredRemoteModel[] = [];
  const push = (rawId: string, displayName?: string) => {
    const id = rawId.trim().replace(/^models\//, "");
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ id, displayName: displayName?.trim() || id });
  };

  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.data)) {
      for (const item of obj.data) {
        if (item && typeof item === "object") {
          const entry = item as Record<string, unknown>;
          if (typeof entry.id === "string") {
            push(entry.id, typeof entry.display_name === "string" ? entry.display_name : undefined);
          }
        }
      }
    }
    if (Array.isArray(obj.models)) {
      for (const item of obj.models) {
        if (item && typeof item === "object") {
          const entry = item as Record<string, unknown>;
          if (typeof entry.name === "string") {
            push(entry.name, typeof entry.displayName === "string" ? entry.displayName : undefined);
          } else if (typeof entry.id === "string") {
            push(entry.id, typeof entry.display_name === "string" ? entry.display_name : undefined);
          }
        }
      }
    }
  }
  return out;
}

/** Fetches model metadata from an upstream OpenAI/Anthropic/Gemini endpoint without query-param keys. */
export async function fetchRemoteModels(
  baseUrl: string,
  apiKey: string | undefined,
): Promise<DiscoveredRemoteModel[]> {
  const clean = baseUrl.replace(/\/+$/, "");
  const isGemini = /\/v1beta(\/|$)/.test(clean);
  const url = `${clean}/models`;

  const attempts: Array<Record<string, string>> = isGemini
    ? apiKey
      ? [{ "x-goog-api-key": apiKey }, { Authorization: `Bearer ${apiKey}` }]
      : [{}]
    : apiKey
      ? [
          { Authorization: `Bearer ${apiKey}` },
          { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
        ]
      : [{}];

  let lastOk = false;
  for (let i = 0; i < attempts.length; i += 1) {
    let res: Response;
    try {
      res = await boundedFetchResponse(url, { method: "GET", headers: attempts[i] });
    } catch {
      throw new DomainError("MODEL_DISCOVERY_FAILED", 502);
    }
    if (res.ok) {
      lastOk = true;
      try {
        const parsed = JSON.parse(await readBoundedText(res, 2 * 1024 * 1024));
        return parseModelListPayload(parsed);
      } catch {
        throw new DomainError("MODEL_DISCOVERY_FAILED", 502);
      }
    }
    const status = res.status;
    await res.body?.cancel().catch(() => undefined);
    if ((status === 401 || status === 403) && i + 1 < attempts.length) {
      continue;
    }
    break;
  }

  if (!lastOk) throw new DomainError("MODEL_DISCOVERY_FAILED", 502);
  return [];
}

function capabilitiesForModel(
  modelId: string,
  baseUrl: string,
  platformHint?: string,
): Array<{
  adapter: string;
  operation: Operation;
  protocol: "openai" | "anthropic" | "gemini";
  recommended: boolean;
}> {
  const lowerPlatform = platformHint?.toLowerCase() ?? "";
  const isGeminiEndpoint = /\/v1beta(\/|$)/.test(baseUrl) || lowerPlatform === "gemini";

  if (isGeminiEndpoint) {
    if (SKIP_GEMINI_MODEL_RE.test(modelId)) return [];
    if (GEMINI_IMAGE_MODEL_RE.test(modelId)) {
      return [
        {
          adapter: "gemini.image-generate",
          operation: "image.generate",
          protocol: "gemini",
          recommended: true,
        },
      ];
    }
    return [
      {
        adapter: "gemini.generate",
        operation: "text.generate",
        protocol: "gemini",
        recommended: true,
      },
      {
        adapter: "gemini.vision",
        operation: "image.describe",
        protocol: "gemini",
        recommended: true,
      },
      {
        adapter: "gemini.audio",
        operation: "audio.describe",
        protocol: "gemini",
        recommended: false,
      },
      {
        adapter: "gemini.video",
        operation: "video.describe",
        protocol: "gemini",
        recommended: false,
      },
    ];
  }

  const isAnthropicEndpoint =
    lowerPlatform === "anthropic" ||
    baseUrl.includes("/antigravity/v1") ||
    (lowerPlatform === "composite" && /^claude/i.test(modelId));

  if (isAnthropicEndpoint) {
    if (SKIP_OPENAI_MODEL_RE.test(modelId)) return [];
    return [
      {
        adapter: "anthropic.messages",
        operation: "text.generate",
        protocol: "anthropic",
        recommended: true,
      },
      {
        adapter: "anthropic.vision",
        operation: "image.describe",
        protocol: "anthropic",
        recommended: true,
      },
    ];
  }

  if (SKIP_OPENAI_MODEL_RE.test(modelId)) return [];
  if (VIDEO_GEN_RE.test(modelId)) {
    return [
      {
        adapter: "openai-compatible.video-generate",
        operation: "video.generate",
        protocol: "openai",
        recommended: true,
      },
    ];
  }
  if (IMAGE_GEN_RE.test(modelId)) {
    return [
      {
        adapter: "openai-compatible.image-generate",
        operation: "image.generate",
        protocol: "openai",
        recommended: true,
      },
    ];
  }
  if (SPEECH_TTS_RE.test(modelId)) {
    return [
      {
        adapter: "openai-compatible.speech",
        operation: "audio.synthesize",
        protocol: "openai",
        recommended: true,
      },
    ];
  }
  if (TRANSCRIPTION_ASR_RE.test(modelId)) {
    return [
      {
        adapter: "openai-compatible.transcription",
        operation: "audio.transcribe",
        protocol: "openai",
        recommended: true,
      },
    ];
  }
  if (AUDIO_CHAT_RE.test(modelId)) {
    return [
      {
        adapter: "openai-compatible.chat",
        operation: "text.generate",
        protocol: "openai",
        recommended: true,
      },
      {
        adapter: "openai-compatible.vision",
        operation: "image.describe",
        protocol: "openai",
        recommended: true,
      },
      {
        adapter: "openai-compatible.audio-chat",
        operation: "audio.describe",
        protocol: "openai",
        recommended: true,
      },
    ];
  }
  if (VISION_LLM_RE.test(modelId)) {
    return [
      {
        adapter: "openai-compatible.chat",
        operation: "text.generate",
        protocol: "openai",
        recommended: true,
      },
      {
        adapter: "openai-compatible.vision",
        operation: "image.describe",
        protocol: "openai",
        recommended: true,
      },
      {
        adapter: "openai-compatible.video-frames",
        operation: "video.describe",
        protocol: "openai",
        recommended: false,
      },
    ];
  }
  return [
    {
      adapter: "openai-compatible.chat",
      operation: "text.generate",
      protocol: "openai",
      recommended: true,
    },
  ];
}

/** Maps discovered remote models into deployable ModalPlane capability candidates. */
export function suggestDeploymentsForModels(input: {
  models: readonly DiscoveredRemoteModel[];
  connectionId: string;
  baseUrl: string;
  platformHint?: string;
  existingDeployments: readonly ExistingDeploymentRef[];
  reservedIds: ReadonlySet<string>;
}): DiscoveredDeploymentCandidate[] {
  const usedIds = new Set<string>(input.reservedIds);
  for (const dep of input.existingDeployments) usedIds.add(dep.id);

  const candidates: DiscoveredDeploymentCandidate[] = [];
  for (const model of input.models) {
    const caps = capabilitiesForModel(model.id, input.baseUrl, input.platformHint);
    for (const cap of caps) {
      const existing = input.existingDeployments.find(
        (dep) =>
          dep.connectionId === input.connectionId &&
          dep.model === model.id &&
          dep.adapter === cap.adapter,
      );
      const idSuffix = ADAPTER_ID_SUFFIX[cap.adapter] ?? cap.operation.replace(/\./g, "-");
      const suggestedId = existing
        ? existing.id
        : allocateUniqueSlug([input.connectionId, model.id, idSuffix], usedIds, "dep");
      const labelSuffix = OPERATION_LABEL_SUFFIX[cap.operation] ?? cap.operation;
      const suggestedName = `${model.displayName} · ${labelSuffix}`.slice(0, 120);
      candidates.push({
        suggestedId,
        suggestedName,
        model: model.id,
        displayName: model.displayName,
        adapter: cap.adapter,
        operation: cap.operation,
        connectionId: input.connectionId,
        protocol: cap.protocol,
        recommended: cap.recommended,
        ...(existing ? { existingDeploymentId: existing.id } : {}),
      });
    }
  }
  return candidates;
}

/** Discovers and classifies all deployable model capabilities for an existing connection. */
export async function discoverConnectionModels(input: {
  baseUrl: string;
  apiKey: string | undefined;
  connectionId: string;
  platformHint?: string;
  existingDeployments: readonly ExistingDeploymentRef[];
  reservedIds: ReadonlySet<string>;
  modelFilter?: (modelId: string) => boolean;
}): Promise<DiscoveredDeploymentCandidate[]> {
  const rawModels = await fetchRemoteModels(input.baseUrl, input.apiKey);
  const filter = input.modelFilter;
  const filtered = filter ? rawModels.filter((m) => filter(m.id)) : rawModels;
  return suggestDeploymentsForModels({
    models: filtered,
    connectionId: input.connectionId,
    baseUrl: input.baseUrl,
    platformHint: input.platformHint,
    existingDeployments: input.existingDeployments,
    reservedIds: input.reservedIds,
  });
}
