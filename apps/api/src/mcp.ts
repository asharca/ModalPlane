import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import { Readable } from "node:stream";
import {
  assertOwnedReadyAsset,
  createTaskSchema,
  DomainError,
  isTerminal,
  validateFilename,
} from "@modalplane/core";
import type { Deployment, TaskRequest } from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import { assets, taskEvents, tasks } from "@modalplane/database/schema";
import { publicDeployment } from "@modalplane/runtime/catalog";
import type { Environment } from "@modalplane/runtime/config";
import type { Boss } from "@modalplane/runtime/queue";
import { loadUserEffectiveQuotas } from "@modalplane/runtime/quotas";
import {
  detectAllowedMime,
  detectMimeFromBuffer,
  type LocalStorage,
  StorageError,
} from "@modalplane/storage";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { createPresignedAssetToken } from "./presign.ts";
import {
  allocateUserAsset,
  assetDto,
  assetQuerySchema,
  deleteUserAsset,
  getCurrentUserSnapshot,
  queryUserAssets,
  queryUserTasks,
  taskQuerySchema,
} from "./service.ts";
import {
  cancelTask,
  deleteTask,
  loadLiveCatalog,
  serializeTask,
  serializeTaskDetail,
  submitTask,
} from "./tasks.ts";

export const MCP_TOOL_NAMES = [
  "get_account_info",
  "list_models",
  "create_upload_slot",
  "upload_asset",
  "list_assets",
  "read_asset",
  "delete_asset",
  "submit_task",
  "list_tasks",
  "get_task",
  "cancel_task",
  "delete_task",
] as const;

type McpDependencies = {
  db: Database;
  env: Environment;
  storage: LocalStorage;
  catalog: Map<string, Deployment>;
  boss: Boss;
};

const INLINE_BINARY_READ_CAP_BYTES = 4 * 1024 * 1024;
const INLINE_UPLOAD_CAP_BYTES = 16 * 1024 * 1024;
const MAX_REQUEST_BODY_BYTES = 24 * 1024 * 1024;

const TEXT_MIME_BY_EXT: Record<string, string> = {
  ".txt": "text/plain",
  ".log": "text/plain",
  ".csv": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".json": "application/json",
};

const INLINE_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function mcpJsonText(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
}

function mcpErrorResult(error: unknown) {
  if (error instanceof DomainError || error instanceof StorageError) {
    return {
      isError: true,
      content: [
        { type: "text" as const, text: JSON.stringify({ error: { code: error.code } }, null, 2) },
      ],
    };
  }
  if (error instanceof z.ZodError) {
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              error: {
                code: "INVALID_REQUEST",
                issues: error.issues.map((issue) => ({
                  path: issue.path.join("."),
                  message: issue.message,
                })),
              },
            },
            null,
            2,
          ),
        },
      ],
    };
  }
  return {
    isError: true,
    content: [
      { type: "text" as const, text: JSON.stringify({ error: { code: "INTERNAL_ERROR" } }) },
    ],
  };
}

async function runTool<T>(
  fn: () => Promise<T>,
  format: (value: T) => {
    content: Array<
      | { type: "text"; text: string }
      | { type: "image"; data: string; mimeType: string }
      | { type: "audio"; data: string; mimeType: string }
    >;
  } = mcpJsonText,
) {
  try {
    return format(await fn());
  } catch (error) {
    return mcpErrorResult(error);
  }
}

function decodeStrictBase64(raw: string): Buffer {
  const compact = raw.replace(/\s+/g, "");
  if (!compact || compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    throw new DomainError("INVALID_REQUEST", 400);
  }
  return Buffer.from(compact, "base64");
}

function resolveTextAssetMime(filename: string, rawText: string): string {
  if (rawText.includes("\0")) throw new StorageError("FILE_TYPE_NOT_SUPPORTED");
  const ext = extname(filename).toLowerCase();
  const mime = TEXT_MIME_BY_EXT[ext];
  if (!mime) throw new StorageError("FILE_TYPE_NOT_SUPPORTED");
  if (mime === "application/json") {
    try {
      JSON.parse(rawText);
    } catch {
      throw new DomainError("INVALID_REQUEST", 400);
    }
  }
  return mime;
}

async function readAssetSlice(
  storage: LocalStorage,
  storageKey: string,
  totalBytes: number,
  maxBytes: number,
): Promise<{ buffer: Buffer; truncated: boolean }> {
  if (totalBytes <= 0 || maxBytes <= 0) {
    return { buffer: Buffer.alloc(0), truncated: totalBytes > maxBytes };
  }
  const end = Math.min(totalBytes, maxBytes) - 1;
  const chunks: Buffer[] = [];
  for await (const chunk of storage.read(storageKey, { start: 0, end })) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return { buffer: Buffer.concat(chunks), truncated: totalBytes > maxBytes };
}

async function sleepWithAbort(ms: number, signal?: AbortSignal) {
  if (signal?.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function pollTaskUntilTerminalOrTimeout(
  db: Database,
  ownerId: string,
  initial: typeof tasks.$inferSelect,
  waitSeconds: number,
  signal?: AbortSignal,
) {
  let current = initial;
  if (waitSeconds <= 0 || isTerminal(current.status)) {
    return { task: current, timedOutWaiting: false };
  }
  const deadline = Date.now() + waitSeconds * 1000;
  while (!isTerminal(current.status) && Date.now() < deadline && !signal?.aborted) {
    await sleepWithAbort(Math.min(500, Math.max(50, deadline - Date.now())), signal);
    if (signal?.aborted) break;
    const [latest] = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, current.id), eq(tasks.ownerId, ownerId)));
    if (!latest) throw new DomainError("TASK_NOT_FOUND", 404);
    current = latest;
  }
  return { task: current, timedOutWaiting: !isTerminal(current.status) };
}

function normalizeMcpPostRequest(req: Request): Request {
  if (req.method !== "POST") return req;
  const accept = (req.headers.get("accept") ?? "").toLowerCase();
  const hasJson = accept.includes("application/json");
  const hasSse = accept.includes("text/event-stream");
  if (hasJson && hasSse) return req;
  if (!accept || accept.includes("*/*") || hasJson) {
    const headers = new Headers(req.headers);
    headers.set("accept", "application/json, text/event-stream");
    return new Request(req, { headers });
  }
  return req;
}

function createUserMcpServer(deps: McpDependencies, ownerId: string): McpServer {
  const { db, env, storage, catalog, boss } = deps;
  const server = new McpServer({ name: "ModalPlane", version: "0.2.0" });

  server.registerTool(
    "get_account_info",
    {
      title: "Get Account Info",
      description: "Get the current authenticated user's profile and active task / storage quotas.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => runTool(() => getCurrentUserSnapshot(db, env, ownerId)),
  );

  server.registerTool(
    "list_models",
    {
      title: "List Available Models",
      description:
        "List enabled multimodal model deployments, input slot requirements, and JSON parameter schemas.",
      inputSchema: {
        operation: z
          .string()
          .max(80)
          .optional()
          .describe(
            "Optional capability filter, e.g. text.generate, document.parse, image.describe",
          ),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(async () => {
        const live = await loadLiveCatalog(db, catalog);
        const items = [...live.values()]
          .filter((item) => !args.operation || item.operation === args.operation)
          .map(publicDeployment);
        return { items };
      }),
  );

  server.registerTool(
    "create_upload_slot",
    {
      title: "Create Presigned Out-of-Band Upload Slot",
      description:
        "Reserve a private upload slot up to MAX_UPLOAD_BYTES and return a short-lived presigned PUT URL so large binary files can stream directly out-of-band without base64 or model context bloat.",
      inputSchema: {
        filename: z.string().min(1).max(180).describe("File name with extension"),
        byteSize: z.number().int().positive().describe("Exact byte length of the file to upload"),
      },
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    (args) =>
      runTool(async () => {
        const asset = await allocateUserAsset(db, env, ownerId, {
          filename: args.filename,
          byteSize: args.byteSize,
          status: "pending",
        });
        const uploadPath = `/api/v1/uploads/${asset.id}/content`;
        const { token, expiresAt } = createPresignedAssetToken(env.BETTER_AUTH_SECRET, {
          purpose: "upload",
          assetId: asset.id,
          ownerId,
          byteSize: asset.byteSize,
          ttlSeconds: 300,
        });
        const presignedUploadUrl = `${env.WEB_ORIGIN}${uploadPath}?token=${encodeURIComponent(token)}`;
        return {
          asset: assetDto(asset),
          method: "PUT",
          uploadPath,
          uploadUrl: `${env.WEB_ORIGIN}${uploadPath}`,
          presignedUploadUrl,
          expiresAt,
          headers: { "Content-Type": "application/octet-stream" },
          curlExample: `curl -fsS -X PUT -H "Content-Type: application/octet-stream" --data-binary @<file> "${presignedUploadUrl}"`,
          note: "Stream the exact byteSize directly to presignedUploadUrl via HTTP PUT (single-use, no Bearer header required), then pass asset.id to submit_task.",
        };
      }),
  );

  server.registerTool(
    "upload_asset",
    {
      title: "Upload Private Asset",
      description:
        "Upload small private assets using base64 bytes (<= 16 MiB, prefer create_upload_slot for binary files over a few hundred KB) or UTF-8 textContent (.txt/.md/.json).",
      inputSchema: {
        filename: z.string().min(1).max(180).describe("File name with extension"),
        contentBase64: z
          .string()
          .min(1)
          .optional()
          .describe("Base64-encoded binary payload (mutually exclusive with textContent)"),
        textContent: z
          .string()
          .min(1)
          .optional()
          .describe(
            "UTF-8 text, Markdown, or JSON payload (mutually exclusive with contentBase64)",
          ),
      },
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    (args) =>
      runTool(async () => {
        const { contentBase64, textContent } = args;
        if ((contentBase64 !== undefined) === (textContent !== undefined)) {
          throw new DomainError("INVALID_REQUEST", 400);
        }
        validateFilename(args.filename);
        const bytes =
          contentBase64 !== undefined
            ? decodeStrictBase64(contentBase64)
            : Buffer.from(textContent ?? "", "utf8");
        const quotas = await loadUserEffectiveQuotas(db, env, ownerId);
        const inlineCap =
          quotas.maxUploadBytes === null
            ? INLINE_UPLOAD_CAP_BYTES
            : Math.min(quotas.maxUploadBytes, INLINE_UPLOAD_CAP_BYTES);
        if (bytes.byteLength <= 0) throw new DomainError("INVALID_REQUEST", 400);
        if (bytes.byteLength > inlineCap) throw new DomainError("UPLOAD_TOO_LARGE", 413);

        let resolvedTextMime: string | null = null;
        if (textContent !== undefined) {
          if ((await detectMimeFromBuffer(bytes)) !== null) {
            throw new StorageError("FILE_TYPE_NOT_SUPPORTED");
          }
          resolvedTextMime = resolveTextAssetMime(args.filename, textContent);
        }

        const asset = await allocateUserAsset(db, env, ownerId, {
          filename: args.filename,
          byteSize: bytes.byteLength,
          status: "uploading",
        });

        try {
          const metadata = await storage.writeStream(
            asset.storageKey,
            Readable.from([bytes]),
            inlineCap,
            bytes.byteLength,
          );
          const mimeType =
            resolvedTextMime ?? (await detectAllowedMime(storage.path(asset.storageKey)));
          const [updated] = await db
            .update(assets)
            .set({ ...metadata, mimeType, status: "ready" })
            .where(eq(assets.id, asset.id))
            .returning();
          return { asset: assetDto(updated) };
        } catch (error) {
          const [current] = await db.select().from(assets).where(eq(assets.id, asset.id));
          if (current?.status === "ready") return { asset: assetDto(current) };
          const [rejected] = await db
            .update(assets)
            .set({ status: "rejected" })
            .where(and(eq(assets.id, asset.id), eq(assets.status, "uploading")))
            .returning();
          if (rejected) await storage.remove(asset.storageKey);
          throw error;
        }
      }),
  );

  server.registerTool(
    "list_assets",
    {
      title: "List Private Assets",
      description: "List uploaded inputs and generated outputs owned by the current user.",
      inputSchema: {
        kind: z
          .enum(["image", "audio", "video", "document", "text", "other"])
          .optional()
          .describe("Optional media kind filter"),
        q: z.string().trim().max(120).optional().describe("Optional filename substring search"),
        limit: z.number().int().min(1).max(100).optional().describe("Page size (default 20)"),
        offset: z.number().int().min(0).max(100_000).optional().describe("Pagination offset"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(() =>
        queryUserAssets(
          db,
          ownerId,
          assetQuerySchema.parse({
            kind: args.kind,
            q: args.q,
            limit: args.limit ?? 20,
            offset: args.offset ?? 0,
          }),
        ),
      ),
  );

  server.registerTool(
    "read_asset",
    {
      title: "Read Asset Content or Metadata",
      description:
        "Read an owned ready asset: UTF-8 text/JSON content, inline image/audio blocks (<= 4 MiB), or metadata + downloadPath for large files/PDF/video.",
      inputSchema: {
        assetId: z.uuid().describe("Asset UUID"),
        maxBytes: z
          .number()
          .int()
          .min(1)
          .max(524_288)
          .optional()
          .describe("Maximum bytes for text/JSON reads (default 262144)"),
        includeBinary: z
          .boolean()
          .optional()
          .describe("Return inline image/audio content block when <= 4 MiB (default true)"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(
        async () => {
          const [asset] = await db
            .select()
            .from(assets)
            .where(and(eq(assets.id, args.assetId), eq(assets.ownerId, ownerId)));
          assertOwnedReadyAsset(asset, ownerId);
          if (!asset) throw new DomainError("ASSET_NOT_FOUND", 404);
          const info = await storage.stat(asset.storageKey).catch(() => {
            throw new DomainError("ASSET_FILE_MISSING", 410);
          });
          const mime = asset.mimeType ?? "application/octet-stream";
          const snapshot = assetDto(asset);
          const downloadPath = `/api/v1/assets/${asset.id}/download`;
          const downloadUrl = `${env.WEB_ORIGIN}${downloadPath}`;
          const { token: downloadToken, expiresAt: presignedExpiresAt } = createPresignedAssetToken(
            env.BETTER_AUTH_SECRET,
            {
              purpose: "download",
              assetId: asset.id,
              ownerId,
              ttlSeconds: 300,
            },
          );
          const presignedDownloadUrl = `${downloadUrl}?token=${encodeURIComponent(downloadToken)}`;

          if (mime.startsWith("text/") || mime === "application/json") {
            const limit = args.maxBytes ?? 262_144;
            const { buffer, truncated } = await readAssetSlice(
              storage,
              asset.storageKey,
              info.size,
              limit,
            );
            return [
              {
                type: "text" as const,
                text: JSON.stringify(
                  {
                    asset: snapshot,
                    downloadPath,
                    downloadUrl,
                    presignedDownloadUrl,
                    presignedExpiresAt,
                    encoding: "utf-8",
                    truncated,
                    content: buffer.toString("utf8"),
                  },
                  null,
                  2,
                ),
              },
            ];
          }

          const allowBinary = args.includeBinary !== false;
          if (
            allowBinary &&
            info.size <= INLINE_BINARY_READ_CAP_BYTES &&
            INLINE_IMAGE_MIMES.has(mime)
          ) {
            const { buffer } = await readAssetSlice(
              storage,
              asset.storageKey,
              info.size,
              info.size,
            );
            return [
              { type: "image" as const, data: buffer.toString("base64"), mimeType: mime },
              {
                type: "text" as const,
                text: JSON.stringify(
                  {
                    asset: snapshot,
                    downloadPath,
                    downloadUrl,
                    presignedDownloadUrl,
                    presignedExpiresAt,
                  },
                  null,
                  2,
                ),
              },
            ];
          }

          if (
            allowBinary &&
            info.size <= INLINE_BINARY_READ_CAP_BYTES &&
            mime.startsWith("audio/")
          ) {
            const { buffer } = await readAssetSlice(
              storage,
              asset.storageKey,
              info.size,
              info.size,
            );
            return [
              { type: "audio" as const, data: buffer.toString("base64"), mimeType: mime },
              {
                type: "text" as const,
                text: JSON.stringify(
                  {
                    asset: snapshot,
                    downloadPath,
                    downloadUrl,
                    presignedDownloadUrl,
                    presignedExpiresAt,
                  },
                  null,
                  2,
                ),
              },
            ];
          }

          return [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  asset: snapshot,
                  downloadPath,
                  downloadUrl,
                  presignedDownloadUrl,
                  presignedExpiresAt,
                  note: "Binary asset metadata returned; stream directly from presignedDownloadUrl (or downloadUrl with Bearer authentication). Supports HTTP Range.",
                },
                null,
                2,
              ),
            },
          ];
        },
        (content) => ({ content }),
      ),
  );

  server.registerTool(
    "delete_asset",
    {
      title: "Delete Unreferenced Asset",
      description: "Delete a private asset that is no longer referenced by any task.",
      inputSchema: {
        assetId: z.uuid().describe("Asset UUID"),
      },
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(async () => {
        await deleteUserAsset(db, storage, ownerId, args.assetId);
        return { deleted: true, assetId: args.assetId };
      }),
  );

  server.registerTool(
    "submit_task",
    {
      title: "Submit Multimodal Task",
      description:
        "Submit a unified multimodal task to an enabled deployment and optionally wait up to 55 seconds for completion.",
      inputSchema: {
        operation: z.string().min(3).max(80).describe("Target operation matching deploymentId"),
        deploymentId: z.string().min(1).max(80).describe("Enabled deploymentId from list_models"),
        inputs: z
          .array(
            z.object({
              slot: z.string().min(1).max(40).describe("Slot name declared by the deployment"),
              type: z.enum(["text", "asset"]).describe("Input kind"),
              text: z.string().optional().describe("Text value when type is text"),
              assetId: z.uuid().optional().describe("Asset UUID when type is asset"),
            }),
          )
          .min(1)
          .max(16)
          .describe("Inputs matching deployment slots"),
        parameters: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Optional model parameters"),
        idempotencyKey: z
          .string()
          .regex(/^[A-Za-z0-9_-]{16,100}$/)
          .optional()
          .describe("Optional 16-100 char idempotency key"),
        waitSeconds: z
          .number()
          .int()
          .min(0)
          .max(55)
          .optional()
          .describe("Wait up to 55 seconds for terminal status (default 0)"),
      },
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    (args, extra) =>
      runTool(async () => {
        const mappedInputs = args.inputs.map((item) =>
          item.type === "text"
            ? { slot: item.slot, type: "text" as const, text: item.text ?? "" }
            : { slot: item.slot, type: "asset" as const, assetId: item.assetId ?? "" },
        );
        const taskRequest = createTaskSchema.parse({
          operation: args.operation,
          deploymentId: args.deploymentId,
          inputs: mappedInputs,
          parameters: args.parameters ?? {},
        }) as TaskRequest;
        const key = args.idempotencyKey ?? `mcp_${randomUUID().replace(/-/g, "")}`;
        const live = await loadLiveCatalog(db, catalog);
        const result = await submitTask(db, boss, ownerId, key, taskRequest, live, env);
        const polled = await pollTaskUntilTerminalOrTimeout(
          db,
          ownerId,
          result.task,
          args.waitSeconds ?? 0,
          extra.signal,
        );
        return {
          task: await serializeTaskDetail(db, polled.task),
          reused: result.reused,
          timedOutWaiting: polled.timedOutWaiting,
        };
      }),
  );

  server.registerTool(
    "list_tasks",
    {
      title: "List Tasks",
      description: "List multimodal tasks owned by the current user.",
      inputSchema: {
        status: z
          .enum(["queued", "running", "cancel_requested", "succeeded", "failed", "canceled"])
          .optional(),
        operation: z.string().max(80).optional(),
        q: z.string().trim().max(120).optional(),
        limit: z.number().int().min(1).max(100).optional().describe("Page size (default 20)"),
        offset: z.number().int().min(0).max(100_000).optional().describe("Pagination offset"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(() =>
        queryUserTasks(
          db,
          ownerId,
          taskQuerySchema.parse({
            status: args.status,
            operation: args.operation,
            q: args.q,
            limit: args.limit ?? 20,
            offset: args.offset ?? 0,
          }),
        ),
      ),
  );

  server.registerTool(
    "get_task",
    {
      title: "Get Task Detail",
      description:
        "Inspect task status, inputs, outputs, and optional execution events, optionally waiting up to 55 seconds for completion.",
      inputSchema: {
        taskId: z.uuid().describe("Task UUID"),
        waitSeconds: z
          .number()
          .int()
          .min(0)
          .max(55)
          .optional()
          .describe("Wait up to 55 seconds for terminal status (default 0)"),
        includeEvents: z.boolean().optional().describe("Include task event timeline"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args, extra) =>
      runTool(async () => {
        const [initial] = await db
          .select()
          .from(tasks)
          .where(and(eq(tasks.id, args.taskId), eq(tasks.ownerId, ownerId)));
        if (!initial) throw new DomainError("TASK_NOT_FOUND", 404);
        const polled = await pollTaskUntilTerminalOrTimeout(
          db,
          ownerId,
          initial,
          args.waitSeconds ?? 0,
          extra.signal,
        );
        const detail = await serializeTaskDetail(db, polled.task);
        if (!args.includeEvents) {
          return { task: detail, timedOutWaiting: polled.timedOutWaiting };
        }
        const events = await db
          .select({
            id: taskEvents.id,
            kind: taskEvents.kind,
            message: taskEvents.message,
            createdAt: taskEvents.createdAt,
          })
          .from(taskEvents)
          .where(eq(taskEvents.taskId, polled.task.id))
          .orderBy(asc(taskEvents.createdAt), asc(taskEvents.id))
          .limit(200);
        return { task: detail, events, timedOutWaiting: polled.timedOutWaiting };
      }),
  );

  server.registerTool(
    "cancel_task",
    {
      title: "Cancel Task",
      description: "Cancel a queued or running task when supported by its deployment.",
      inputSchema: {
        taskId: z.uuid().describe("Task UUID"),
      },
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(async () => ({
        task: serializeTask(await cancelTask(db, boss, ownerId, args.taskId)),
      })),
  );

  server.registerTool(
    "delete_task",
    {
      title: "Delete Terminal Task",
      description: "Delete a terminal task record (succeeded, failed, or canceled).",
      inputSchema: {
        taskId: z.uuid().describe("Task UUID"),
      },
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(async () => {
        await deleteTask(db, ownerId, args.taskId);
        return { deleted: true, taskId: args.taskId };
      }),
  );

  server.registerResource(
    "modalplane-models",
    "modalplane://models",
    {
      title: "ModalPlane Enabled Models",
      description: "Live enabled multimodal model deployments configured on this server.",
      mimeType: "application/json",
    },
    async (uri) => {
      const live = await loadLiveCatalog(db, catalog);
      const items = [...live.values()].map(publicDeployment);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify({ items }, null, 2),
          },
        ],
      };
    },
  );

  server.registerResource(
    "modalplane-account",
    "modalplane://account",
    {
      title: "ModalPlane Account & Quotas",
      description: "Current authenticated user profile and active quota utilization.",
      mimeType: "application/json",
    },
    async (uri) => {
      const snapshot = await getCurrentUserSnapshot(db, env, ownerId);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(snapshot, null, 2),
          },
        ],
      };
    },
  );

  return server;
}

/** Handles one stateless Streamable HTTP MCP request bound to an authenticated `ownerId`. */
export function createMcpHandler(deps: McpDependencies) {
  return async (req: Request, ownerId: string): Promise<Response> => {
    const server = createUserMcpServer(deps, ownerId);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
    });
    const normalizedReq = normalizeMcpPostRequest(req);
    try {
      await server.connect(transport);
      return await transport.handleRequest(normalizedReq);
    } finally {
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    }
  };
}
