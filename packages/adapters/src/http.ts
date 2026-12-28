import type { AdapterContext, Deployment } from "@modalplane/core/types";
import OpenAI from "openai";
import { ProviderError } from "./errors.ts";

export const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

/** Resolves the upstream credential via Worker-injected resolver or env var fallback. */
export function resolveProviderCredential(
  deployment: Deployment,
  context: AdapterContext,
): {
  baseUrl: string;
  apiKey: string | undefined;
} {
  if (!deployment.connection) throw new ProviderError("PROVIDER_NOT_CONFIGURED");
  const apiKey = context.resolveApiKey
    ? context.resolveApiKey(deployment)
    : deployment.connection.kind === "db"
      ? undefined
      : process.env[deployment.connection.apiKeyEnv]?.trim() || undefined;
  if (!apiKey && deployment.locality === "external") {
    throw new ProviderError("PROVIDER_CREDENTIAL_MISSING");
  }
  return { baseUrl: deployment.connection.baseUrl.replace(/\/+$/, ""), apiKey };
}

export function createOpenAIClient(deployment: Deployment, context: AdapterContext): OpenAI {
  const { baseUrl, apiKey } = resolveProviderCredential(deployment, context);
  return new OpenAI({
    baseURL: baseUrl,
    apiKey: apiKey || "local-no-key",
    maxRetries: 0,
    timeout: DEFAULT_TIMEOUT_MS,
    fetch: (url, init) => fetch(url, { ...init, redirect: "error" }),
  });
}

export function mapProviderFailure(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  if (error instanceof OpenAI.APIError && error.status && error.status < 500) {
    return new ProviderError("PROVIDER_REJECTED_REQUEST");
  }
  return new ProviderError("PROVIDER_EXECUTION_UNCERTAIN");
}

export type ProviderAuthScheme = "bearer" | "x-api-key" | "x-goog-api-key";

export async function providerFetch(
  deployment: Deployment,
  context: AdapterContext,
  pathOrUrl: string,
  init: RequestInit & { authScheme?: ProviderAuthScheme } = {},
  timeoutMs = 120_000,
): Promise<Response> {
  const { authScheme = "bearer", ...fetchInit } = init;
  const { baseUrl, apiKey } = resolveProviderCredential(deployment, context);
  const target =
    pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")
      ? pathOrUrl
      : `${baseUrl}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
  const headers = new Headers(fetchInit.headers);
  if (apiKey) {
    if (authScheme === "x-api-key") headers.set("x-api-key", apiKey);
    else if (authScheme === "x-goog-api-key") headers.set("x-goog-api-key", apiKey);
    else headers.set("Authorization", `Bearer ${apiKey}`);
  }
  const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), context.signal]);
  let response: Response;
  try {
    response = await fetch(target, { ...fetchInit, headers, signal, redirect: "error" });
  } catch {
    context.signal.throwIfAborted();
    throw new ProviderError("PROVIDER_EXECUTION_UNCERTAIN");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status < 500 && response.status !== 429) {
      throw new ProviderError("PROVIDER_REJECTED_REQUEST");
    }
    throw new ProviderError("PROVIDER_EXECUTION_UNCERTAIN");
  }
  return response;
}

export async function readStreamToBuffer(
  stream: AsyncIterable<Uint8Array>,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    signal?.throwIfAborted();
    total += chunk.byteLength;
    if (total > maxBytes) throw new ProviderError("INVALID_ADAPTER_INPUT");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function readBoundedBytes(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) throw new ProviderError("INVALID_PROVIDER_OUTPUT");
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new ProviderError("PROVIDER_OUTPUT_TOO_LARGE");
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError("PROVIDER_EXECUTION_UNCERTAIN");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const bytes = await readBoundedBytes(response, maxBytes);
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new ProviderError("INVALID_PROVIDER_OUTPUT");
  }
}

/** Detects common raster image MIME types strictly from leading file signature bytes. */
export function detectImageFormat(bytes: Buffer): { mime: string; ext: string } | null {
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return { mime: "image/png", ext: "png" };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { mime: "image/webp", ext: "webp" };
  }
  if (
    bytes.length >= 6 &&
    (bytes.subarray(0, 6).toString("ascii") === "GIF87a" ||
      bytes.subarray(0, 6).toString("ascii") === "GIF89a")
  ) {
    return { mime: "image/gif", ext: "gif" };
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return { mime: "image/bmp", ext: "bmp" };
  }
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))
  ) {
    return { mime: "image/tiff", ext: "tiff" };
  }
  return null;
}
