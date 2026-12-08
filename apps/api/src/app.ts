import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { HTTPException } from "hono/http-exception";
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { DomainError, createTaskSchema, createUploadSchema, validateFilename, assertOwnedReadyAsset } from "@modalplane/core";
import type { AssetSnapshot, Deployment, TaskRequest } from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import { assets, tasks, taskEvents, taskAssets, user } from "@modalplane/database/schema";
import type { Environment } from "@modalplane/runtime/config";
import { publicDeployment } from "@modalplane/runtime/catalog";
import type { Boss } from "@modalplane/runtime/queue";
import { LocalStorage, StorageError, detectAllowedMime } from "@modalplane/storage";
import { SSO_PROVIDER_ID, type Auth } from "./auth.ts";
import { submitTask, cancelTask, serializeTask } from "./tasks.ts";

type Dependencies = { db: Database; auth: Auth; env: Environment; storage: LocalStorage; catalog: Map<string, Deployment>; boss: Boss };
const pageSchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), offset: z.coerce.number().int().min(0).max(100_000).default(0) });
function assetDto(asset: typeof assets.$inferSelect): AssetSnapshot {
  return { id: asset.id, filename: asset.filename, mimeType: asset.mimeType, byteSize: asset.byteSize, status: asset.status, createdAt: asset.createdAt.toISOString() };
}
export function createApp({ db, auth, env, storage, catalog, boss }: Dependencies) {
  const app = new Hono<{ Variables: { ownerId: string } }>();
  app.use("*", secureHeaders());
  app.use("/api/*", cors({ origin: env.WEB_ORIGIN, credentials: true, allowHeaders: ["Content-Type", "Idempotency-Key"], allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"] }));
  app.get("/healthz", (c) => c.json({ status: "ok" }));
  app.get("/readyz", async (c) => { await db.execute(sql`select 1`); return c.json({ status: "ok" }); });
  const sso = env.OIDC_ISSUER ? { providerId: SSO_PROVIDER_ID, name: env.OIDC_PROVIDER_NAME } : null;
  app.get("/api/config", (c) => c.json({ allowSignUp: env.ALLOW_SIGN_UP, maxUploadBytes: env.MAX_UPLOAD_BYTES, sso }));
  app.use("/api/auth/*", bodyLimit({ maxSize: 64 * 1024 }));
  app.all("/api/auth/*", (c) => auth.handler(c.req.raw));
  app.use("/api/v1/*", async (c, next) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) throw new DomainError("UNAUTHENTICATED", 401);
    if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && c.req.header("Origin") !== env.WEB_ORIGIN) throw new DomainError("INVALID_ORIGIN", 403);
    c.set("ownerId", session.user.id);
    await next();
  });
  app.get("/api/v1/models", (c) => c.json({ items: [...catalog.values()].map(publicDeployment) }));
  app.get("/api/v1/tasks", async (c) => {
    const page = pageSchema.parse(c.req.query());
    const items = await db.select().from(tasks).where(eq(tasks.ownerId, c.get("ownerId"))).orderBy(desc(tasks.createdAt), desc(tasks.id)).limit(page.limit).offset(page.offset);
    return c.json({ items: items.map(serializeTask), ...page });
  });
  app.post("/api/v1/tasks", bodyLimit({ maxSize: 128 * 1024 }), async (c) => {
    const key = z.string().regex(/^[A-Za-z0-9_-]{16,100}$/).parse(c.req.header("Idempotency-Key"));
    const request = createTaskSchema.parse(await c.req.json()) as TaskRequest;
    const result = await submitTask(db, boss, c.get("ownerId"), key, request, catalog, env.MAX_ACTIVE_TASKS_PER_USER);
    return c.json({ task: serializeTask(result.task), reused: result.reused }, result.reused ? 200 : 202);
  });
  app.get("/api/v1/tasks/:id", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const [task] = await db.select().from(tasks).where(and(eq(tasks.id, id), eq(tasks.ownerId, c.get("ownerId"))));
    if (!task) throw new DomainError("TASK_NOT_FOUND", 404);
    return c.json(serializeTask(task));
  });
  app.post("/api/v1/tasks/:id/cancel", async (c) => c.json(serializeTask(await cancelTask(db, boss, c.get("ownerId"), z.uuid().parse(c.req.param("id"))))));
  app.get("/api/v1/tasks/:id/events", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const [task] = await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.id, id), eq(tasks.ownerId, c.get("ownerId"))));
    if (!task) throw new DomainError("TASK_NOT_FOUND", 404);
    const items = await db.select({ id: taskEvents.id, kind: taskEvents.kind, message: taskEvents.message, createdAt: taskEvents.createdAt }).from(taskEvents).where(eq(taskEvents.taskId, id)).orderBy(asc(taskEvents.createdAt), asc(taskEvents.id)).limit(200);
    return c.json({ items });
  });
  app.get("/api/v1/assets", async (c) => {
    const page = pageSchema.parse(c.req.query());
    const items = await db.select().from(assets).where(eq(assets.ownerId, c.get("ownerId"))).orderBy(desc(assets.createdAt), desc(assets.id)).limit(page.limit).offset(page.offset);
    return c.json({ items: items.map(assetDto), ...page });
  });
  app.post("/api/v1/uploads", bodyLimit({ maxSize: 8192 }), async (c) => {
    const input = createUploadSchema.parse(await c.req.json());
    validateFilename(input.filename);
    if (input.byteSize > env.MAX_UPLOAD_BYTES) throw new DomainError("UPLOAD_TOO_LARGE", 413);
    const ownerId = c.get("ownerId");
    const created = await db.transaction(async (tx) => {
      await tx.select({ id: user.id }).from(user).where(eq(user.id, ownerId)).for("update");
      const [usage] = await tx.select({ count: count(), bytes: sql<string>`coalesce(sum(${assets.byteSize}),0)` }).from(assets).where(and(eq(assets.ownerId, ownerId), inArray(assets.status, ["pending", "uploading", "ready"])));
      if (usage.count >= env.MAX_ASSETS_PER_USER || Number(usage.bytes) + input.byteSize > env.MAX_STORAGE_BYTES_PER_USER) throw new DomainError("ASSET_QUOTA_EXCEEDED", 429);
      const id = randomUUID();
      const [asset] = await tx.insert(assets).values({ id, ownerId, filename: input.filename, storageKey: randomUUID(), byteSize: input.byteSize }).returning();
      return asset;
    });
    return c.json({ asset: assetDto(created), uploadUrl: `/api/v1/uploads/${created.id}/content` }, 201);
  });
  app.put("/api/v1/uploads/:id/content", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const [asset] = await db.update(assets).set({ status: "uploading" }).where(and(eq(assets.id, id), eq(assets.ownerId, c.get("ownerId")), eq(assets.status, "pending"))).returning();
    if (!asset) throw new DomainError("UPLOAD_NOT_AVAILABLE", 409);
    try {
      const body = c.req.raw.body;
      if (!body) throw new DomainError("EMPTY_UPLOAD");
      const readable = Readable.fromWeb(body as import("node:stream/web").ReadableStream);
      const metadata = await storage.writeStream(asset.storageKey, readable, env.MAX_UPLOAD_BYTES, asset.byteSize);
      const mimeType = await detectAllowedMime(storage.path(asset.storageKey));
      const [updated] = await db.update(assets).set({ ...metadata, mimeType, status: "ready" }).where(eq(assets.id, id)).returning();
      return c.json(assetDto(updated));
    } catch (error) {
      // A lost database acknowledgement can follow a successful ready update.
      // Do not delete a file that another task may now reference.
      const [current] = await db.select().from(assets).where(eq(assets.id, id));
      if (current?.status === "ready") return c.json(assetDto(current));
      const [rejected] = await db.update(assets).set({ status: "rejected" })
        .where(and(eq(assets.id, id), eq(assets.status, "uploading"))).returning();
      if (rejected) await storage.remove(asset.storageKey);
      // If the database is unavailable above, retain the object for reconciliation.
      throw error;
    }
  });
  app.get("/api/v1/assets/:id/download", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const [asset] = await db.select().from(assets).where(and(eq(assets.id, id), eq(assets.ownerId, c.get("ownerId"))));
    assertOwnedReadyAsset(asset, c.get("ownerId"));
    if (!asset) throw new DomainError("ASSET_NOT_FOUND", 404);
    const info = await storage.stat(asset.storageKey).catch(() => { throw new DomainError("ASSET_FILE_MISSING", 410); });
    c.header("Content-Type", asset.mimeType ?? "application/octet-stream");
    c.header("Content-Length", String(info.size));
    c.header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(asset.filename)}`);
    c.header("Cache-Control", "private, no-store");
    return new Response(Readable.toWeb(storage.read(asset.storageKey)) as ReadableStream, { headers: c.res.headers });
  });
  app.delete("/api/v1/assets/:id", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const ownerId = c.get("ownerId");
    const removed = await db.transaction(async (tx) => {
      await tx.select({ id: user.id }).from(user).where(eq(user.id, ownerId)).for("update");
      const [asset] = await tx.select().from(assets).where(and(eq(assets.id, id), eq(assets.ownerId, ownerId))).for("update");
      if (!asset) throw new DomainError("ASSET_NOT_FOUND", 404);
      if (asset.status === "uploading") throw new DomainError("ASSET_BUSY", 409);
      const [ref] = await tx.select({ count: count() }).from(taskAssets).where(eq(taskAssets.assetId, id));
      if (ref.count) throw new DomainError("ASSET_IN_USE", 409);
      await tx.delete(assets).where(eq(assets.id, id));
      return asset;
    });
    await storage.remove(removed.storageKey);
    return c.body(null, 204);
  });
  app.onError((error, c) => {
    if (error instanceof DomainError) return c.json({ error: { code: error.code } }, error.status as 400);
    if (error instanceof StorageError) return c.json({ error: { code: error.code } }, error.code === "UPLOAD_TOO_LARGE" ? 413 : 400);
    if (error instanceof z.ZodError || error instanceof SyntaxError) return c.json({ error: { code: "INVALID_REQUEST" } }, 400);
    if (error instanceof HTTPException) return c.json({ error: { code: error.status === 413 ? "UPLOAD_TOO_LARGE" : "REQUEST_FAILED" } }, error.status);
    console.error(JSON.stringify({ kind: "api_error", name: error.name }));
    return c.json({ error: { code: "INTERNAL_ERROR" } }, 500);
  });
  app.notFound((c) => c.json({ error: { code: "NOT_FOUND" } }, 404));
  return app;
}
