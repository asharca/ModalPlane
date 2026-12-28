import { Readable } from "node:stream";
import {
  assertOwnedReadyAsset,
  createTaskSchema,
  createUploadSchema,
  DomainError,
} from "@modalplane/core";
import type {
  ApiKeySnapshot,
  CreatedApiKeySnapshot,
  Deployment,
  TaskRequest,
  UserRole,
} from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import { apikey, assets, taskEvents, tasks, user } from "@modalplane/database/schema";
import { publicDeployment } from "@modalplane/runtime/catalog";
import type { Environment } from "@modalplane/runtime/config";
import type { Boss } from "@modalplane/runtime/queue";
import {
  detectAllowedMime,
  type LocalStorage,
  parseByteRange,
  StorageError,
} from "@modalplane/storage";
import { and, asc, count, desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { createAdminRoutes } from "./admin.ts";
import { type Auth, SSO_PROVIDER_ID } from "./auth.ts";
import { createMcpHandler } from "./mcp.ts";
import { buildOpenApiDocument, renderScalarDocsHtml } from "./openapi.ts";
import { verifyPresignedAssetToken } from "./presign.ts";
import {
  allocateUserAsset,
  assetDto,
  assetQuerySchema,
  deleteUserAsset,
  getCurrentUserSnapshot,
  queryUserAssets,
  queryUserTasks,
  taskQuerySchema,
  verifyBearerApiKey,
} from "./service.ts";
import { createStreamRoutes, StreamLimiter } from "./stream.ts";
import {
  cancelTask,
  deleteTask,
  loadLiveCatalog,
  serializeTask,
  serializeTaskDetail,
  submitTask,
} from "./tasks.ts";

type Dependencies = {
  db: Database;
  auth: Auth;
  env: Environment;
  storage: LocalStorage;
  catalog: Map<string, Deployment>;
  boss: Boss;
  limiter?: StreamLimiter;
};
const MAX_API_KEYS_PER_USER = 50;
const createApiKeySchema = z.strictObject({
  name: z.string().trim().min(1).max(64).optional(),
});

function apiKeyDto(row: {
  id: string;
  name: string | null;
  start: string | null;
  prefix: string | null;
  enabled: boolean;
  createdAt: Date | string;
  lastRequest: Date | string | null;
  expiresAt: Date | string | null;
}): ApiKeySnapshot {
  const iso = (v: Date | string | null) =>
    v ? (v instanceof Date ? v.toISOString() : new Date(v).toISOString()) : null;
  return {
    id: row.id,
    name: row.name,
    start: row.start,
    prefix: row.prefix,
    enabled: row.enabled,
    createdAt: iso(row.createdAt) ?? new Date().toISOString(),
    lastRequest: iso(row.lastRequest),
    expiresAt: iso(row.expiresAt),
  };
}

function isSafelyInlineMime(mimeType: string | null): boolean {
  if (!mimeType) return false;
  if (mimeType === "application/pdf") return true;
  if (mimeType.startsWith("audio/") || mimeType.startsWith("video/")) return true;
  return ["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp"].includes(mimeType);
}

export function createApp({ db, auth, env, storage, catalog, boss, limiter }: Dependencies) {
  const streamLimiter = limiter ?? new StreamLimiter(env.MAX_ACTIVE_TASKS_PER_USER);
  const app = new Hono<{
    Variables: {
      ownerId: string;
      ownerRole: UserRole;
      authType: "session" | "apiKey" | "presigned";
      apiKeyId?: string;
      presignedByteSize?: number;
    };
  }>();
  app.use("*", secureHeaders());
  app.use(
    "/api/*",
    cors({
      origin: env.WEB_ORIGIN,
      credentials: true,
      allowHeaders: ["Content-Type", "Idempotency-Key", "Authorization"],
      allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    }),
  );
  app.get("/healthz", (c) => c.json({ status: "ok" }));
  app.get("/readyz", async (c) => {
    await db.execute(sql`select 1`);
    return c.json({ status: "ok" });
  });
  app.get("/api/openapi", (c) => {
    const lang = c.req.query("lang") === "en" ? "en" : "zh";
    return c.json(buildOpenApiDocument(lang));
  });
  app.get("/docs", (c) => {
    const lang = c.req.query("lang") === "en" ? "en" : "zh";
    return c.html(renderScalarDocsHtml(lang));
  });
  const sso = env.OIDC_ISSUER
    ? { providerId: SSO_PROVIDER_ID, name: env.OIDC_PROVIDER_NAME }
    : null;
  app.get("/api/config", (c) =>
    c.json({ allowSignUp: env.ALLOW_SIGN_UP, maxUploadBytes: env.MAX_UPLOAD_BYTES, sso }),
  );
  app.use("/api/auth/*", bodyLimit({ maxSize: 64 * 1024 }));
  app.all("/api/auth/*", (c) => auth.handler(c.req.raw));
  app.use(
    "/mcp",
    cors({
      origin: env.WEB_ORIGIN,
      allowHeaders: [
        "Content-Type",
        "Authorization",
        "Accept",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
      ],
      exposeHeaders: ["Mcp-Session-Id"],
      allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
    }),
  );
  const mcpHandler = createMcpHandler({ db, env, storage, catalog, boss });
  app.use("/mcp", async (c, next) => {
    if (c.req.method === "OPTIONS") {
      await next();
      return;
    }
    try {
      const identity = await verifyBearerApiKey(auth, db, c.req.header("Authorization"));
      c.set("ownerId", identity.ownerId);
      c.set("ownerRole", identity.ownerRole);
      c.set("authType", "apiKey");
      c.set("apiKeyId", identity.apiKeyId);
    } catch (error) {
      if (error instanceof DomainError && error.status === 401) {
        c.header("WWW-Authenticate", 'Bearer realm="ModalPlane MCP"');
      }
      throw error;
    }
    await next();
  });
  app.post("/mcp", bodyLimit({ maxSize: 24 * 1024 * 1024 }));
  app.all("/mcp", (c) => mcpHandler(c.req.raw, c.get("ownerId")));

  app.use("/api/v1/*", async (c, next) => {
    const authHeader = c.req.header("Authorization");
    if (authHeader !== undefined) {
      const identity = await verifyBearerApiKey(auth, db, authHeader);
      c.set("ownerId", identity.ownerId);
      c.set("ownerRole", identity.ownerRole);
      c.set("authType", "apiKey");
      c.set("apiKeyId", identity.apiKeyId);
      await next();
      return;
    }

    const token = c.req.query("token");
    if (token !== undefined) {
      const uploadMatch =
        c.req.method === "PUT"
          ? /^\/api\/v1\/uploads\/([0-9a-f-]{36})\/content$/i.exec(c.req.path)
          : null;
      const downloadMatch =
        c.req.method === "GET"
          ? /^\/api\/v1\/assets\/([0-9a-f-]{36})\/download$/i.exec(c.req.path)
          : null;
      const target = uploadMatch
        ? { purpose: "upload" as const, assetId: uploadMatch[1] }
        : downloadMatch
          ? { purpose: "download" as const, assetId: downloadMatch[1] }
          : null;
      if (target) {
        const verified = verifyPresignedAssetToken(env.BETTER_AUTH_SECRET, token, target);
        const [accountRow] = await db
          .select({ id: user.id, role: user.role })
          .from(user)
          .where(eq(user.id, verified.ownerId));
        if (!accountRow) throw new DomainError("UNAUTHENTICATED", 401);
        c.set("ownerId", accountRow.id);
        c.set("ownerRole", accountRow.role === "admin" ? "admin" : "user");
        c.set("authType", "presigned");
        c.set("presignedByteSize", verified.byteSize);
        await next();
        return;
      }
    }

    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) throw new DomainError("UNAUTHENTICATED", 401);
    if (
      !["GET", "HEAD", "OPTIONS"].includes(c.req.method) &&
      c.req.header("Origin") !== env.WEB_ORIGIN
    )
      throw new DomainError("INVALID_ORIGIN", 403);
    const [accountRow] = await db
      .select({ role: user.role })
      .from(user)
      .where(eq(user.id, session.user.id));
    if (!accountRow) throw new DomainError("UNAUTHENTICATED", 401);
    c.set("ownerId", session.user.id);
    c.set("ownerRole", accountRow.role === "admin" ? "admin" : "user");
    c.set("authType", "session");
    await next();
  });

  app.get("/api/v1/me", async (c) =>
    c.json(await getCurrentUserSnapshot(db, env, c.get("ownerId"))),
  );

  app.get("/api/v1/models", async (c) => {
    const live = await loadLiveCatalog(db, catalog);
    return c.json({ items: [...live.values()].map(publicDeployment) });
  });

  app.get("/api/v1/tasks", async (c) => {
    const query = taskQuerySchema.parse(c.req.query());
    return c.json(await queryUserTasks(db, c.get("ownerId"), query));
  });

  app.post("/api/v1/tasks", bodyLimit({ maxSize: 128 * 1024 }), async (c) => {
    const key = z
      .string()
      .regex(/^[A-Za-z0-9_-]{16,100}$/)
      .parse(c.req.header("Idempotency-Key"));
    const request = createTaskSchema.parse(await c.req.json()) as TaskRequest;
    const live = await loadLiveCatalog(db, catalog);
    const result = await submitTask(
      db,
      boss,
      c.get("ownerId"),
      key,
      request,
      live,
      env.MAX_ACTIVE_TASKS_PER_USER,
    );
    return c.json(
      { task: serializeTask(result.task), reused: result.reused },
      result.reused ? 200 : 202,
    );
  });

  app.get("/api/v1/tasks/:id", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const [task] = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, id), eq(tasks.ownerId, c.get("ownerId"))));
    if (!task) throw new DomainError("TASK_NOT_FOUND", 404);
    return c.json(await serializeTaskDetail(db, task));
  });

  app.post("/api/v1/tasks/:id/cancel", async (c) =>
    c.json(
      serializeTask(
        await cancelTask(db, boss, c.get("ownerId"), z.uuid().parse(c.req.param("id"))),
      ),
    ),
  );

  app.delete("/api/v1/tasks/:id", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    await deleteTask(db, c.get("ownerId"), id);
    return c.body(null, 204);
  });

  app.get("/api/v1/tasks/:id/events", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const [task] = await db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.id, id), eq(tasks.ownerId, c.get("ownerId"))));
    if (!task) throw new DomainError("TASK_NOT_FOUND", 404);
    const items = await db
      .select({
        id: taskEvents.id,
        kind: taskEvents.kind,
        message: taskEvents.message,
        createdAt: taskEvents.createdAt,
      })
      .from(taskEvents)
      .where(eq(taskEvents.taskId, id))
      .orderBy(asc(taskEvents.createdAt), asc(taskEvents.id))
      .limit(200);
    return c.json({ items });
  });

  app.get("/api/v1/assets", async (c) => {
    const query = assetQuerySchema.parse(c.req.query());
    return c.json(await queryUserAssets(db, c.get("ownerId"), query));
  });

  app.post("/api/v1/uploads", bodyLimit({ maxSize: 8192 }), async (c) => {
    const input = createUploadSchema.parse(await c.req.json());
    const created = await allocateUserAsset(db, env, c.get("ownerId"), {
      filename: input.filename,
      byteSize: input.byteSize,
      status: "pending",
    });
    return c.json(
      { asset: assetDto(created), uploadUrl: `/api/v1/uploads/${created.id}/content` },
      201,
    );
  });

  app.put("/api/v1/uploads/:id/content", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const conditions = [
      eq(assets.id, id),
      eq(assets.ownerId, c.get("ownerId")),
      eq(assets.status, "pending"),
    ];
    if (c.get("authType") === "presigned") {
      const expectedBytes = c.get("presignedByteSize");
      if (typeof expectedBytes !== "number") throw new DomainError("UNAUTHENTICATED", 401);
      conditions.push(eq(assets.byteSize, expectedBytes));
    }
    const [asset] = await db
      .update(assets)
      .set({ status: "uploading" })
      .where(and(...conditions))
      .returning();
    if (!asset) throw new DomainError("UPLOAD_NOT_AVAILABLE", 409);
    try {
      const body = c.req.raw.body;
      if (!body) throw new DomainError("EMPTY_UPLOAD");
      const readable = Readable.fromWeb(body as import("node:stream/web").ReadableStream);
      const metadata = await storage.writeStream(
        asset.storageKey,
        readable,
        env.MAX_UPLOAD_BYTES,
        asset.byteSize,
      );
      const mimeType = await detectAllowedMime(storage.path(asset.storageKey));
      const [updated] = await db
        .update(assets)
        .set({ ...metadata, mimeType, status: "ready" })
        .where(eq(assets.id, id))
        .returning();
      return c.json(assetDto(updated));
    } catch (error) {
      // A lost database acknowledgement can follow a successful ready update.
      // Do not delete a file that another task may now reference.
      const [current] = await db.select().from(assets).where(eq(assets.id, id));
      if (current?.status === "ready") return c.json(assetDto(current));
      const [rejected] = await db
        .update(assets)
        .set({ status: "rejected" })
        .where(and(eq(assets.id, id), eq(assets.status, "uploading")))
        .returning();
      if (rejected) await storage.remove(asset.storageKey);
      // If the database is unavailable above, retain the object for reconciliation.
      throw error;
    }
  });

  app.get("/api/v1/assets/:id/download", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const [asset] = await db
      .select()
      .from(assets)
      .where(and(eq(assets.id, id), eq(assets.ownerId, c.get("ownerId"))));
    assertOwnedReadyAsset(asset, c.get("ownerId"));
    if (!asset) throw new DomainError("ASSET_NOT_FOUND", 404);
    const info = await storage.stat(asset.storageKey).catch(() => {
      throw new DomainError("ASSET_FILE_MISSING", 410);
    });
    const forceDownload = c.req.query("download") === "1";
    const disposition =
      !forceDownload && isSafelyInlineMime(asset.mimeType) ? "inline" : "attachment";
    c.header("Content-Type", asset.mimeType ?? "application/octet-stream");
    c.header(
      "Content-Disposition",
      `${disposition}; filename*=UTF-8''${encodeURIComponent(asset.filename)}`,
    );
    c.header("Accept-Ranges", "bytes");
    c.header("Cache-Control", "private, no-store");

    const range = parseByteRange(c.req.header("Range"), info.size);
    if (range === "invalid") {
      c.header("Content-Range", `bytes */${info.size}`);
      return c.body(null, 416);
    }
    if (range) {
      c.header("Content-Range", `bytes ${range.start}-${range.end}/${info.size}`);
      c.header("Content-Length", String(range.end - range.start + 1));
      return new Response(
        Readable.toWeb(
          storage.read(asset.storageKey, { start: range.start, end: range.end }),
        ) as ReadableStream,
        { status: 206, headers: c.res.headers },
      );
    }

    c.header("Content-Length", String(info.size));
    return new Response(Readable.toWeb(storage.read(asset.storageKey)) as ReadableStream, {
      headers: c.res.headers,
    });
  });

  app.delete("/api/v1/assets/:id", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    await deleteUserAsset(db, storage, c.get("ownerId"), id);
    return c.body(null, 204);
  });

  app.get("/api/v1/api-keys", async (c) => {
    if (c.get("authType") !== "session") throw new DomainError("FORBIDDEN", 403);
    c.header("Cache-Control", "private, no-store");
    const rows = await db
      .select({
        id: apikey.id,
        name: apikey.name,
        start: apikey.start,
        prefix: apikey.prefix,
        enabled: apikey.enabled,
        createdAt: apikey.createdAt,
        lastRequest: apikey.lastRequest,
        expiresAt: apikey.expiresAt,
      })
      .from(apikey)
      .where(eq(apikey.referenceId, c.get("ownerId")))
      .orderBy(desc(apikey.createdAt));
    return c.json({ items: rows.map(apiKeyDto) });
  });

  app.post("/api/v1/api-keys", bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    if (c.get("authType") !== "session") throw new DomainError("FORBIDDEN", 403);
    const raw = await c.req.text();
    const input = raw.trim() ? createApiKeySchema.parse(JSON.parse(raw)) : {};
    const ownerId = c.get("ownerId");
    const [existingCount] = await db
      .select({ count: count() })
      .from(apikey)
      .where(eq(apikey.referenceId, ownerId));
    if (existingCount.count >= MAX_API_KEYS_PER_USER) {
      throw new DomainError("API_KEY_LIMIT_REACHED", 409);
    }
    const created = await auth.api.createApiKey({
      body: {
        name: input.name,
        userId: ownerId,
        prefix: "mp_",
      },
    });
    c.header("Cache-Control", "no-store");
    const body: CreatedApiKeySnapshot = {
      ...apiKeyDto(created),
      key: created.key,
    };
    return c.json(body, 201);
  });

  app.delete("/api/v1/api-keys/:id", async (c) => {
    if (c.get("authType") !== "session") throw new DomainError("FORBIDDEN", 403);
    const id = z.string().min(1).max(128).parse(c.req.param("id"));
    const deleted = await db
      .delete(apikey)
      .where(and(eq(apikey.id, id), eq(apikey.referenceId, c.get("ownerId"))))
      .returning({ id: apikey.id });
    if (!deleted.length) throw new DomainError("NOT_FOUND", 404);
    return c.body(null, 204);
  });

  app.route("/api/v1/stream", createStreamRoutes({ db, env, catalog, limiter: streamLimiter }));
  app.route("/api/v1/admin", createAdminRoutes({ db, env, staticCatalog: catalog }));

  app.onError((error, c) => {
    if (error instanceof DomainError)
      return c.json({ error: { code: error.code } }, error.status as 400);
    if (error instanceof StorageError)
      return c.json({ error: { code: error.code } }, error.code === "UPLOAD_TOO_LARGE" ? 413 : 400);
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return c.json({ error: { code: "INVALID_REQUEST" } }, 400);
    if (error instanceof HTTPException)
      return c.json(
        { error: { code: error.status === 413 ? "UPLOAD_TOO_LARGE" : "REQUEST_FAILED" } },
        error.status,
      );
    console.error(JSON.stringify({ kind: "api_error", name: error.name }));
    return c.json({ error: { code: "INTERNAL_ERROR" } }, 500);
  });
  app.notFound((c) => c.json({ error: { code: "NOT_FOUND" } }, 404));
  return app;
}
