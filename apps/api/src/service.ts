import { randomUUID } from "node:crypto";
import { DomainError, validateFilename } from "@modalplane/core";
import type { AssetSnapshot, CurrentUserSnapshot, UserRole } from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import { assets, taskAssets, tasks, user } from "@modalplane/database/schema";
import type { Environment } from "@modalplane/runtime/config";
import type { LocalStorage } from "@modalplane/storage";
import { and, count, desc, eq, ilike, inArray, like, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Auth } from "./auth.ts";
import { serializeTask } from "./tasks.ts";

export const pageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export const taskQuerySchema = pageSchema.extend({
  status: z
    .enum(["queued", "running", "cancel_requested", "succeeded", "failed", "canceled"])
    .optional(),
  operation: z.string().max(80).optional(),
  q: z.string().trim().max(120).optional(),
});

export const assetQuerySchema = pageSchema.extend({
  kind: z.enum(["image", "audio", "video", "document", "text", "other"]).optional(),
  q: z.string().trim().max(120).optional(),
});

export function assetDto(asset: typeof assets.$inferSelect): AssetSnapshot {
  return {
    id: asset.id,
    filename: asset.filename,
    mimeType: asset.mimeType,
    byteSize: asset.byteSize,
    status: asset.status,
    createdAt: asset.createdAt.toISOString(),
  };
}

export function escapeLike(raw: string): string {
  return raw.replace(/[%_\\]/g, "\\$&");
}

/** Validates an `Authorization: Bearer <key>` header against Better Auth API keys. */
export async function verifyBearerApiKey(
  auth: Auth,
  db: Database,
  authHeader: string | undefined,
): Promise<{ ownerId: string; ownerRole: UserRole; apiKeyId: string }> {
  const match = authHeader?.match(/^Bearer\s+(\S+)$/i);
  if (!match?.[1]) throw new DomainError("UNAUTHENTICATED", 401);
  const verified = await auth.api.verifyApiKey({ body: { key: match[1] } });
  if (!verified.valid || !verified.key) {
    if (verified.error?.code === "RATE_LIMITED" || verified.error?.code === "RATE_LIMIT_EXCEEDED") {
      throw new DomainError("RATE_LIMIT_EXCEEDED", 429);
    }
    throw new DomainError("UNAUTHENTICATED", 401);
  }
  const [accountRow] = await db
    .select({ id: user.id, role: user.role })
    .from(user)
    .where(eq(user.id, verified.key.referenceId));
  if (!accountRow) throw new DomainError("UNAUTHENTICATED", 401);
  return {
    ownerId: accountRow.id,
    ownerRole: accountRow.role === "admin" ? "admin" : "user",
    apiKeyId: verified.key.id,
  };
}

/** Returns account profile and live task/asset quota usage for `ownerId`. */
export async function getCurrentUserSnapshot(
  db: Database,
  env: Environment,
  ownerId: string,
): Promise<CurrentUserSnapshot> {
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
        and(eq(assets.ownerId, ownerId), inArray(assets.status, ["pending", "uploading", "ready"])),
      ),
  ]);
  if (!accountRow) throw new DomainError("UNAUTHENTICATED", 401);
  return {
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
}

/** Lists tasks belonging to `ownerId` with optional status, operation, search, and pagination. */
export async function queryUserTasks(
  db: Database,
  ownerId: string,
  query: z.infer<typeof taskQuerySchema>,
) {
  const conditions = [eq(tasks.ownerId, ownerId)];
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
  return {
    items: items.map(serializeTask),
    total: totalRow.count,
    limit: query.limit,
    offset: query.offset,
  };
}

/** Lists assets belonging to `ownerId` with optional kind filter, search, and pagination. */
export async function queryUserAssets(
  db: Database,
  ownerId: string,
  query: z.infer<typeof assetQuerySchema>,
) {
  const conditions = [eq(assets.ownerId, ownerId)];
  if (query.q) conditions.push(ilike(assets.filename, `%${escapeLike(query.q)}%`));
  if (query.kind === "image") conditions.push(like(assets.mimeType, "image/%"));
  else if (query.kind === "audio") conditions.push(like(assets.mimeType, "audio/%"));
  else if (query.kind === "video") conditions.push(like(assets.mimeType, "video/%"));
  else if (query.kind === "text")
    conditions.push(or(like(assets.mimeType, "text/%"), eq(assets.mimeType, "application/json"))!);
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
  return {
    items: items.map(assetDto),
    total: totalRow.count,
    limit: query.limit,
    offset: query.offset,
  };
}

/** Reserves an asset row after enforcing filename, size, count, and storage quota limits. */
export async function allocateUserAsset(
  db: Database,
  env: Environment,
  ownerId: string,
  input: { filename: string; byteSize: number; status: "pending" | "uploading" },
) {
  validateFilename(input.filename);
  if (!Number.isInteger(input.byteSize) || input.byteSize <= 0) {
    throw new DomainError("INVALID_REQUEST", 400);
  }
  if (input.byteSize > env.MAX_UPLOAD_BYTES) throw new DomainError("UPLOAD_TOO_LARGE", 413);
  return db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, ownerId)).for("update");
    const [usage] = await tx
      .select({ count: count(), bytes: sql<string>`coalesce(sum(${assets.byteSize}),0)` })
      .from(assets)
      .where(
        and(eq(assets.ownerId, ownerId), inArray(assets.status, ["pending", "uploading", "ready"])),
      );
    if (
      usage.count >= env.MAX_ASSETS_PER_USER ||
      Number(usage.bytes) + input.byteSize > env.MAX_STORAGE_BYTES_PER_USER
    ) {
      throw new DomainError("ASSET_QUOTA_EXCEEDED", 429);
    }
    const [asset] = await tx
      .insert(assets)
      .values({
        id: randomUUID(),
        ownerId,
        filename: input.filename,
        storageKey: randomUUID(),
        byteSize: input.byteSize,
        status: input.status,
      })
      .returning();
    return asset;
  });
}

/** Deletes an unreferenced asset owned by `ownerId` and removes its backing object. */
export async function deleteUserAsset(
  db: Database,
  storage: LocalStorage,
  ownerId: string,
  assetId: string,
) {
  const removed = await db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, ownerId)).for("update");
    const [asset] = await tx
      .select()
      .from(assets)
      .where(and(eq(assets.id, assetId), eq(assets.ownerId, ownerId)))
      .for("update");
    if (!asset) throw new DomainError("ASSET_NOT_FOUND", 404);
    if (asset.status === "uploading") throw new DomainError("ASSET_BUSY", 409);
    const [ref] = await tx
      .select({ count: count() })
      .from(taskAssets)
      .where(eq(taskAssets.assetId, assetId));
    if (ref.count) throw new DomainError("ASSET_IN_USE", 409);
    await tx.delete(assets).where(eq(assets.id, assetId));
    return asset;
  });
  await storage.remove(removed.storageKey);
}
