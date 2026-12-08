import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import {
  assertOwnedReadyAsset,
  createTaskSchema,
  createUploadSchema,
  DomainError,
  validateFilename,
} from "@modalplane/core";
import type {
  ApiKeySnapshot,
  AssetSnapshot,
  CreatedApiKeySnapshot,
  CurrentUserSnapshot,
  Deployment,
  TaskRequest,
  UserRole,
} from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import { apikey, assets, taskAssets, taskEvents, tasks, user } from "@modalplane/database/schema";
import { publicDeployment } from "@modalplane/runtime/catalog";
import type { Environment } from "@modalplane/runtime/config";
import type { Boss } from "@modalplane/runtime/queue";
import {
  detectAllowedMime,
  type LocalStorage,
  parseByteRange,
  StorageError,
} from "@modalplane/storage";
import { and, asc, count, desc, eq, ilike, inArray, like, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { createAdminRoutes } from "./admin.ts";
import { type Auth, SSO_PROVIDER_ID } from "./auth.ts";
import { buildOpenApiDocument, renderScalarDocsHtml } from "./openapi.ts";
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
};
const pageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
const taskQuerySchema = pageSchema.extend({
  status: z
    .enum(["queued", "running", "cancel_requested", "succeeded", "failed", "canceled"])
    .optional(),
  operation: z.string().max(80).optional(),
  q: z.string().trim().max(120).optional(),
});
const assetQuerySchema = pageSchema.extend({
  kind: z.enum(["image", "audio", "video", "document", "text", "other"]).optional(),
  q: z.string().trim().max(120).optional(),
});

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

function assetDto(asset: typeof assets.$inferSelect): AssetSnapshot {
  return {
    id: asset.id,
    filename: asset.filename,
    mimeType: asset.mimeType,
    byteSize: asset.byteSize,
    status: asset.status,
    createdAt: asset.createdAt.toISOString(),
  };
}

function escapeLike(raw: string): string {
  return raw.replace(/[%_\\]/g, "\\$&");
}

function isSafelyInlineMime(mimeType: string | null): boolean {
  if (!mimeType) return false;
  if (mimeType === "application/pdf") return true;
  if (mimeType.startsWith("audio/") || mimeType.startsWith("video/")) return true;
  return ["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp"].includes(mimeType);
}

export function createApp({ db, auth, env, storage, catalog, boss }: Dependencies) {
  const app = new Hono<{
    Variables: {
      ownerId: string;
      ownerRole: UserRole;
      authType: "session" | "apiKey";
      apiKeyId?: string;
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
  app.use("/api/v1/*", async (c, next) => {
    const authHeader = c.req.header("Authorization");
    if (authHeader !== undefined) {
      const match = authHeader.match(/^Bearer\s+(\S+)$/i);
      if (!match?.[1]) throw new DomainError("UNAUTHENTICATED", 401);
      const verified = await auth.api.verifyApiKey({ body: { key: match[1] } });
      if (!verified.valid || !verified.key) {
        if (
          verified.error?.code === "RATE_LIMITED" ||
          verified.error?.code === "RATE_LIMIT_EXCEEDED"
        ) {
          throw new DomainError("RATE_LIMIT_EXCEEDED", 429);
        }
        throw new DomainError("UNAUTHENTICATED", 401);
      }
      const [accountRow] = await db
        .select({ id: user.id, role: user.role })
        .from(user)
        .where(eq(user.id, verified.key.referenceId));
      if (!accountRow) throw new DomainError("UNAUTHENTICATED", 401);
      c.set("ownerId", accountRow.id);
      c.set("ownerRole", accountRow.role === "admin" ? "admin" : "user");
      c.set("authType", "apiKey");
      c.set("apiKeyId", verified.key.id);
      await next();
      return;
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

  app.get("/api/v1/me", async (c) => {
    const ownerId = c.get("ownerId");
    const [[accountRow], [activeUsage], [assetUsage]] = await Promise.all([
      db
        .select({ id: user.id, name: user.name, email: user.email, role: user.role })
        .from(user)
        .where(eq(user.id, ownerId)),
      db
        .select({ count: count() })
        .from(tasks)
        .where(
          and(
            eq(tasks.ownerId, ownerId),
            inArray(tasks.status, ["queued", "running", "cancel_requested"]),
          ),
        ),
      db
        .select({ count: count(), bytes: sql<string>`coalesce(sum(${assets.byteSize}),0)` })
        .from(assets)
        .where(
          and(
            eq(assets.ownerId, ownerId),
            inArray(assets.status, ["pending", "uploading", "ready"]),
          ),
        ),
    ]);
    if (!accountRow) throw new DomainError("UNAUTHENTICATED", 401);
    const me: CurrentUserSnapshot = {
      id: accountRow.id,
      name: accountRow.name,
      email: accountRow.email,
      role: accountRow.role === "admin" ? "admin" : "user",
      quotas: {
        activeTasks: activeUsage.count,
        maxActiveTasks: env.MAX_ACTIVE_TASKS_PER_USER,
        assetCount: assetUsage.count,
        maxAssets: env.MAX_ASSETS_PER_USER,
        storageBytes: Number(assetUsage.bytes),
        maxStorageBytes: env.MAX_STORAGE_BYTES_PER_USER,
        maxUploadBytes: env.MAX_UPLOAD_BYTES,
      },
    };
    return c.json(me);
  });

  app.get("/api/v1/models", async (c) => {
    const live = await loadLiveCatalog(db, catalog);
    return c.json({ items: [...live.values()].map(publicDeployment) });
  });

  app.get("/api/v1/tasks", async (c) => {
    const query = taskQuerySchema.parse(c.req.query());
    const conditions = [eq(tasks.ownerId, c.get("ownerId"))];
    if (query.status) conditions.push(eq(tasks.status, query.status));
    if (query.operation) conditions.push(sql`${tasks.request}->>'operation' = ${query.operation}`);
    if (query.q) conditions.push(ilike(tasks.title, `%${escapeLike(query.q)}%`));
    const where = and(...conditions);
    const [items, [totalRow]] = await Promise.all([
      db
        .select()
        .from(tasks)
        .where(where)
        .orderBy(desc(tasks.createdAt), desc(tasks.id))
        .limit(query.limit)
        .offset(query.offset),
      db.select({ count: count() }).from(tasks).where(where),
    ]);
    return c.json({
      items: items.map(serializeTask),
      total: totalRow.count,
      limit: query.limit,
      offset: query.offset,
    });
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
    const conditions = [eq(assets.ownerId, c.get("ownerId"))];
    if (query.q) conditions.push(ilike(assets.filename, `%${escapeLike(query.q)}%`));
    if (query.kind === "image") conditions.push(like(assets.mimeType, "image/%"));
    else if (query.kind === "audio") conditions.push(like(assets.mimeType, "audio/%"));
    else if (query.kind === "video") conditions.push(like(assets.mimeType, "video/%"));
    else if (query.kind === "text")
      conditions.push(
        or(like(assets.mimeType, "text/%"), eq(assets.mimeType, "application/json"))!,
      );
    else if (query.kind === "document") {
      conditions.push(
        inArray(assets.mimeType, [
          "application/pdf",
          "text/markdown",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ]),
      );
    }
    const where = and(...conditions);
    const [items, [totalRow]] = await Promise.all([
      db
        .select()
        .from(assets)
        .where(where)
        .orderBy(desc(assets.createdAt), desc(assets.id))
        .limit(query.limit)
        .offset(query.offset),
      db.select({ count: count() }).from(assets).where(where),
    ]);
    return c.json({
      items: items.map(assetDto),
      total: totalRow.count,
      limit: query.limit,
      offset: query.offset,
    });
  });

  app.post("/api/v1/uploads", bodyLimit({ maxSize: 8192 }), async (c) => {
    const input = createUploadSchema.parse(await c.req.json());
    validateFilename(input.filename);
    if (input.byteSize > env.MAX_UPLOAD_BYTES) throw new DomainError("UPLOAD_TOO_LARGE", 413);
    const ownerId = c.get("ownerId");
    const created = await db.transaction(async (tx) => {
      await tx.select({ id: user.id }).from(user).where(eq(user.id, ownerId)).for("update");
      const [usage] = await tx
        .select({ count: count(), bytes: sql<string>`coalesce(sum(${assets.byteSize}),0)` })
        .from(assets)
        .where(
          and(
            eq(assets.ownerId, ownerId),
            inArray(assets.status, ["pending", "uploading", "ready"]),
          ),
        );
      if (
        usage.count >= env.MAX_ASSETS_PER_USER ||
        Number(usage.bytes) + input.byteSize > env.MAX_STORAGE_BYTES_PER_USER
      )
        throw new DomainError("ASSET_QUOTA_EXCEEDED", 429);
      const id = randomUUID();
      const [asset] = await tx
        .insert(assets)
        .values({
          id,
          ownerId,
          filename: input.filename,
          storageKey: randomUUID(),
          byteSize: input.byteSize,
        })
        .returning();
      return asset;
    });
    return c.json(
      { asset: assetDto(created), uploadUrl: `/api/v1/uploads/${created.id}/content` },
      201,
    );
  });

  app.put("/api/v1/uploads/:id/content", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const [asset] = await db
      .update(assets)
      .set({ status: "uploading" })
      .where(
        and(eq(assets.id, id), eq(assets.ownerId, c.get("ownerId")), eq(assets.status, "pending")),
      )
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
    const ownerId = c.get("ownerId");
    const removed = await db.transaction(async (tx) => {
      await tx.select({ id: user.id }).from(user).where(eq(user.id, ownerId)).for("update");
      const [asset] = await tx
        .select()
        .from(assets)
        .where(and(eq(assets.id, id), eq(assets.ownerId, ownerId)))
        .for("update");
      if (!asset) throw new DomainError("ASSET_NOT_FOUND", 404);
      if (asset.status === "uploading") throw new DomainError("ASSET_BUSY", 409);
      const [ref] = await tx
        .select({ count: count() })
        .from(taskAssets)
        .where(eq(taskAssets.assetId, id));
      if (ref.count) throw new DomainError("ASSET_IN_USE", 409);
      await tx.delete(assets).where(eq(assets.id, id));
      return asset;
    });
    await storage.remove(removed.storageKey);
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
