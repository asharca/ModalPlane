import { demoDescriptor, getDescriptor } from "@modalplane/adapters/descriptors";
import { DomainError, operationSchema, slotNameSchema } from "@modalplane/core";
import type {
  AdminAssetSnapshot,
  AdminOverviewSnapshot,
  AdminTaskSnapshot,
  AdminUserSnapshot,
  AdminUserSummary,
  Deployment,
  DiscoveredDeploymentCandidate,
  ManagedDeploymentSnapshot,
  ModelConnectionSnapshot,
  OAuthImportSessionSnapshot,
  UserRole,
} from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import {
  apikey,
  assets,
  modelConnections,
  modelDeployments,
  quotaDefaults,
  taskEvents,
  tasks,
  user,
  userQuotas,
} from "@modalplane/database/schema";
import {
  DEMO_DEPLOYMENT_ID,
  deploymentFrom,
  limitSchema,
  listPublicDescriptors,
  validateConnectionUrl,
} from "@modalplane/runtime/catalog";
import type { Environment } from "@modalplane/runtime/config";
import type { Boss } from "@modalplane/runtime/queue";
import {
  hasAnyQuotaOverride,
  loadQuotaDefaultsRow,
  overrideToDbValue,
  quotaOverridesInputSchema,
  resolveQuotaDefaults,
  resolveUserQuotaSnapshot,
} from "@modalplane/runtime/quotas";
import { decryptSecret, encryptSecret } from "@modalplane/runtime/secrets";
import type { LocalStorage } from "@modalplane/storage";
import { and, asc, count, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import WebSocket from "ws";
import { z } from "zod";
import {
  connectionTargetsForGroup,
  createGatewayApiKey,
  discoverConnectionModels,
  exchangeGatewayOAuth,
  fetchGatewayGroups,
  fetchRemoteModels,
  isGeminiModelId,
  listMcpTools,
  needsOAuthRefresh,
  type OAuthPendingPayload,
  type OAuthSessionPayload,
  refreshGatewayOAuth,
  revokeGatewayOAuth,
  slugifyResourceId,
  startGatewayOAuth,
  suggestDeploymentsForModels,
} from "./gateway-import.ts";
import {
  assetDto,
  assetQuerySchema,
  buildAssetKindCondition,
  deleteUserAsset,
  escapeLike,
  pageSchema,
  serveAssetDownload,
  taskQuerySchema,
} from "./service.ts";
import {
  cancelTask,
  deleteTask,
  loadLiveCatalog,
  serializeTask,
  serializeTaskDetail,
} from "./tasks.ts";

type AdminDeps = {
  db: Database;
  env: Environment;
  storage: LocalStorage;
  boss: Boss;
  staticCatalog: Map<string, Deployment>;
};

const idSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const userIdSchema = z.string().trim().min(1).max(128);
const adminUserRoleSchema = z.strictObject({
  role: z.enum(["user", "admin"]),
});
const adminUsersQuerySchema = pageSchema.extend({
  role: z.enum(["user", "admin"]).optional(),
  q: z.string().trim().max(120).optional(),
});
const adminTaskQuerySchema = taskQuerySchema.extend({
  ownerId: userIdSchema.optional(),
});
const adminAssetQuerySchema = assetQuerySchema.extend({
  ownerId: userIdSchema.optional(),
  status: z.enum(["pending", "uploading", "ready", "rejected"]).optional(),
});
const ACTIVE_TASK_STATUSES = ["queued", "running", "cancel_requested"] as const;
const COUNTED_ASSET_STATUSES = ["pending", "uploading", "ready"] as const;

function userSummary(row: {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}): AdminUserSummary {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role === "admin" ? "admin" : "user",
  };
}

const connectionBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  baseUrl: z.string().trim().url().max(2048),
  locality: z.enum(["local", "external"]),
  enabled: z.boolean().default(true),
  apiKey: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .refine(
      (value) => Array.from(value).every((ch) => ch.charCodeAt(0) > 31 && ch.charCodeAt(0) !== 127),
      "Invalid credential characters",
    )
    .optional(),
  clearApiKey: z.boolean().optional(),
});

const deploymentBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  adapter: z.string().trim().min(1).max(80),
  operation: operationSchema.optional(),
  model: z.string().trim().min(1).max(200),
  revision: z.string().trim().min(1).max(120).default("default"),
  connectionId: idSchema.nullable().optional(),
  inputsConfig: z.record(slotNameSchema, limitSchema).default({}),
  enabled: z.boolean().default(true),
});

const batchDeploymentBodySchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: idSchema,
        name: z.string().trim().min(1).max(120),
        adapter: z.string().trim().min(1).max(80),
        operation: operationSchema.optional(),
        model: z.string().trim().min(1).max(200),
        revision: z.string().trim().min(1).max(120).default("default"),
        connectionId: idSchema.nullable().optional(),
        inputsConfig: z.record(slotNameSchema, limitSchema).default({}),
        enabled: z.boolean().default(true),
      }),
    )
    .min(1)
    .max(100),
});

const oauthStartSchema = z.strictObject({
  gatewayUrl: z.string().trim().url().max(2048),
  inferenceUrl: z.string().trim().url().max(2048).optional(),
  locality: z.enum(["local", "external"]).default("local"),
});

const oauthExchangeSchema = z.strictObject({
  code: z.string().trim().min(1).max(2048),
  state: z.string().trim().min(1).max(512),
});

const oauthProvisionGroupSchema = z.strictObject({
  groupId: z.number().int().positive(),
});

const OAUTH_PENDING_COOKIE = "mp_oauth_pending";
const OAUTH_SESSION_COOKIE = "mp_oauth_session";
const OAUTH_COOKIE_PATH = "/api/v1/admin/oauth-import";
const OAUTH_PENDING_MAX_AGE_S = 10 * 60;
const OAUTH_SESSION_MAX_AGE_S = 30 * 60;
const ANTHROPIC_VERSION = "2023-06-01";

function connectionSnapshot(row: typeof modelConnections.$inferSelect): ModelConnectionSnapshot {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.baseUrl,
    locality: row.locality,
    enabled: row.enabled,
    apiKeyConfigured: Boolean(row.encryptedApiKey),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function deploymentSnapshot(row: typeof modelDeployments.$inferSelect): ManagedDeploymentSnapshot {
  return {
    id: row.id,
    name: row.name,
    adapter: row.adapter,
    operation: row.operation,
    model: row.model,
    revision: row.revision,
    locality: "local",
    connectionId: row.connectionId,
    inputsConfig: row.inputsConfig,
    enabled: row.enabled,
    source: "db",
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function createAdminRoutes({ db, env, storage, boss, staticCatalog }: AdminDeps) {
  const admin = new Hono<{
    Variables: {
      ownerId: string;
      ownerRole: UserRole;
      authType: "session" | "apiKey";
      apiKeyId?: string;
    };
  }>();

  admin.use("*", async (c, next) => {
    if (c.get("authType") !== "session" || c.get("ownerRole") !== "admin") {
      throw new DomainError("FORBIDDEN", 403);
    }
    await next();
  });

  admin.get("/overview", async (c) => {
    const [[userTotals], [taskTotals], [assetTotals], liveCatalog] = await Promise.all([
      db
        .select({
          total: count(),
          admins: sql<string>`count(*) filter (where ${user.role} = 'admin')`,
        })
        .from(user),
      db
        .select({
          total: count(),
          active: sql<string>`count(*) filter (where ${inArray(tasks.status, ACTIVE_TASK_STATUSES)})`,
        })
        .from(tasks),
      db
        .select({
          count: count(),
          bytes: sql<string>`coalesce(sum(${assets.byteSize}), 0)`,
        })
        .from(assets)
        .where(inArray(assets.status, COUNTED_ASSET_STATUSES)),
      loadLiveCatalog(db, staticCatalog),
    ]);
    const overview: AdminOverviewSnapshot = {
      userCount: Number(userTotals?.total ?? 0),
      adminCount: Number(userTotals?.admins ?? 0),
      totalTasks: Number(taskTotals?.total ?? 0),
      activeTasks: Number(taskTotals?.active ?? 0),
      assetCount: Number(assetTotals?.count ?? 0),
      storageBytes: Number(assetTotals?.bytes ?? 0),
      enabledDeployments: liveCatalog.size,
    };
    return c.json(overview);
  });

  admin.get("/users", async (c) => {
    const query = adminUsersQuerySchema.parse(c.req.query());
    const conditions = [];
    if (query.role) conditions.push(eq(user.role, query.role));
    if (query.q) {
      const pattern = `%${escapeLike(query.q)}%`;
      conditions.push(or(ilike(user.name, pattern), ilike(user.email, pattern)));
    }
    const where = conditions.length ? and(...conditions) : undefined;
    const [rows, [totalRow]] = await Promise.all([
      db
        .select({
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          createdAt: user.createdAt,
        })
        .from(user)
        .where(where)
        .orderBy(desc(user.createdAt), asc(user.id))
        .limit(query.limit)
        .offset(query.offset),
      db.select({ count: count() }).from(user).where(where),
    ]);

    const ids = rows.map((row) => row.id);
    const [defaultsRow, taskStats, assetStats, keyStats, quotaRows] = await Promise.all([
      loadQuotaDefaultsRow(db),
      ids.length
        ? db
            .select({
              ownerId: tasks.ownerId,
              total: count(),
              active: sql<string>`count(*) filter (where ${inArray(tasks.status, ACTIVE_TASK_STATUSES)})`,
            })
            .from(tasks)
            .where(inArray(tasks.ownerId, ids))
            .groupBy(tasks.ownerId)
        : Promise.resolve([]),
      ids.length
        ? db
            .select({
              ownerId: assets.ownerId,
              count: count(),
              bytes: sql<string>`coalesce(sum(${assets.byteSize}), 0)`,
            })
            .from(assets)
            .where(
              and(inArray(assets.ownerId, ids), inArray(assets.status, COUNTED_ASSET_STATUSES)),
            )
            .groupBy(assets.ownerId)
        : Promise.resolve([]),
      ids.length
        ? db
            .select({
              ownerId: apikey.referenceId,
              count: count(),
            })
            .from(apikey)
            .where(inArray(apikey.referenceId, ids))
            .groupBy(apikey.referenceId)
        : Promise.resolve([]),
      ids.length
        ? db
            .select({
              userId: userQuotas.userId,
              maxActiveTasks: userQuotas.maxActiveTasks,
              maxAssets: userQuotas.maxAssets,
              maxStorageBytes: userQuotas.maxStorageBytes,
              maxUploadBytes: userQuotas.maxUploadBytes,
            })
            .from(userQuotas)
            .where(inArray(userQuotas.userId, ids))
        : Promise.resolve([]),
    ]);

    const taskByOwner = new Map(taskStats.map((row) => [row.ownerId, row]));
    const assetByOwner = new Map(assetStats.map((row) => [row.ownerId, row]));
    const keyByOwner = new Map(keyStats.map((row) => [row.ownerId, row]));
    const quotaByUser = new Map(quotaRows.map((row) => [row.userId, row]));

    const items: AdminUserSnapshot[] = rows.map((row) => {
      const t = taskByOwner.get(row.id);
      const a = assetByOwner.get(row.id);
      const k = keyByOwner.get(row.id);
      return {
        ...userSummary(row),
        createdAt: row.createdAt.toISOString(),
        stats: {
          totalTasks: Number(t?.total ?? 0),
          activeTasks: Number(t?.active ?? 0),
          assetCount: Number(a?.count ?? 0),
          storageBytes: Number(a?.bytes ?? 0),
          apiKeyCount: Number(k?.count ?? 0),
        },
        quotas: resolveUserQuotaSnapshot(env, defaultsRow, quotaByUser.get(row.id)),
      };
    });

    return c.json({
      items,
      total: Number(totalRow?.count ?? 0),
      limit: query.limit,
      offset: query.offset,
    });
  });

  admin.get("/quotas/defaults", async (c) => {
    const defaultsRow = await loadQuotaDefaultsRow(db);
    return c.json(resolveQuotaDefaults(env, defaultsRow));
  });

  admin.put("/quotas/defaults", async (c) => {
    const input = quotaOverridesInputSchema.parse(await c.req.json());
    const savedRow = await db.transaction(async (tx) => {
      if (!hasAnyQuotaOverride(input)) {
        await tx.delete(quotaDefaults).where(eq(quotaDefaults.id, "default"));
        return null;
      }
      const values = {
        id: "default" as const,
        maxActiveTasks: overrideToDbValue(input.maxActiveTasks),
        maxAssets: overrideToDbValue(input.maxAssets),
        maxStorageBytes: overrideToDbValue(input.maxStorageBytes),
        maxUploadBytes: overrideToDbValue(input.maxUploadBytes),
        updatedAt: new Date(),
      };
      const [saved] = await tx
        .insert(quotaDefaults)
        .values(values)
        .onConflictDoUpdate({
          target: quotaDefaults.id,
          set: {
            maxActiveTasks: values.maxActiveTasks,
            maxAssets: values.maxAssets,
            maxStorageBytes: values.maxStorageBytes,
            maxUploadBytes: values.maxUploadBytes,
            updatedAt: values.updatedAt,
          },
        })
        .returning({
          maxActiveTasks: quotaDefaults.maxActiveTasks,
          maxAssets: quotaDefaults.maxAssets,
          maxStorageBytes: quotaDefaults.maxStorageBytes,
          maxUploadBytes: quotaDefaults.maxUploadBytes,
        });
      return saved ?? null;
    });
    return c.json(resolveQuotaDefaults(env, savedRow));
  });

  admin.put("/users/:id/quotas", async (c) => {
    const targetId = userIdSchema.parse(c.req.param("id"));
    const input = quotaOverridesInputSchema.parse(await c.req.json());
    const result = await db.transaction(async (tx) => {
      const [target] = await tx
        .select({ id: user.id })
        .from(user)
        .where(eq(user.id, targetId))
        .for("update");
      if (!target) throw new DomainError("NOT_FOUND", 404);
      let savedRow: {
        maxActiveTasks: number | null;
        maxAssets: number | null;
        maxStorageBytes: number | null;
        maxUploadBytes: number | null;
      } | null = null;
      if (!hasAnyQuotaOverride(input)) {
        await tx.delete(userQuotas).where(eq(userQuotas.userId, targetId));
      } else {
        const values = {
          userId: targetId,
          maxActiveTasks: overrideToDbValue(input.maxActiveTasks),
          maxAssets: overrideToDbValue(input.maxAssets),
          maxStorageBytes: overrideToDbValue(input.maxStorageBytes),
          maxUploadBytes: overrideToDbValue(input.maxUploadBytes),
          updatedAt: new Date(),
        };
        const [saved] = await tx
          .insert(userQuotas)
          .values(values)
          .onConflictDoUpdate({
            target: userQuotas.userId,
            set: {
              maxActiveTasks: values.maxActiveTasks,
              maxAssets: values.maxAssets,
              maxStorageBytes: values.maxStorageBytes,
              maxUploadBytes: values.maxUploadBytes,
              updatedAt: values.updatedAt,
            },
          })
          .returning({
            maxActiveTasks: userQuotas.maxActiveTasks,
            maxAssets: userQuotas.maxAssets,
            maxStorageBytes: userQuotas.maxStorageBytes,
            maxUploadBytes: userQuotas.maxUploadBytes,
          });
        savedRow = saved ?? null;
      }
      const defaultsRow = await loadQuotaDefaultsRow(tx);
      return {
        userId: targetId,
        quotas: resolveUserQuotaSnapshot(env, defaultsRow, savedRow),
      };
    });
    return c.json(result);
  });

  admin.put("/users/:id/role", async (c) => {
    const targetId = userIdSchema.parse(c.req.param("id"));
    const input = adminUserRoleSchema.parse(await c.req.json());
    if (targetId === c.get("ownerId") && input.role !== "admin") {
      throw new DomainError("CANNOT_DEMOTE_SELF", 409);
    }

    const updated = await db.transaction(async (tx) => {
      const [target] = await tx
        .select({
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
        })
        .from(user)
        .where(eq(user.id, targetId))
        .for("update");
      if (!target) throw new DomainError("NOT_FOUND", 404);
      if (target.role === "admin" && input.role !== "admin") {
        const admins = await tx
          .select({ id: user.id })
          .from(user)
          .where(eq(user.role, "admin"))
          .for("update");
        if (admins.length <= 1) {
          throw new DomainError("LAST_ADMIN_PROTECTED", 409);
        }
      }
      if (target.role === input.role) return target;
      const [saved] = await tx
        .update(user)
        .set({ role: input.role, updatedAt: new Date() })
        .where(eq(user.id, targetId))
        .returning({
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
        });
      return saved;
    });

    return c.json(userSummary(updated));
  });

  admin.get("/tasks", async (c) => {
    const query = adminTaskQuerySchema.parse(c.req.query());
    const conditions = [];
    if (query.ownerId) conditions.push(eq(tasks.ownerId, query.ownerId));
    if (query.status) conditions.push(eq(tasks.status, query.status));
    if (query.operation) conditions.push(sql`${tasks.request}->>'operation' = ${query.operation}`);
    if (query.q) {
      const pattern = `%${escapeLike(query.q)}%`;
      conditions.push(
        or(ilike(tasks.title, pattern), ilike(user.name, pattern), ilike(user.email, pattern)),
      );
    }
    const where = conditions.length ? and(...conditions) : undefined;
    const [rows, [totalRow]] = await Promise.all([
      db
        .select({
          task: tasks,
          owner: {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
          },
        })
        .from(tasks)
        .innerJoin(user, eq(tasks.ownerId, user.id))
        .where(where)
        .orderBy(desc(tasks.createdAt), desc(tasks.id))
        .limit(query.limit)
        .offset(query.offset),
      db
        .select({ count: count() })
        .from(tasks)
        .innerJoin(user, eq(tasks.ownerId, user.id))
        .where(where),
    ]);
    const items: AdminTaskSnapshot[] = rows.map((row) => ({
      ...serializeTask(row.task),
      owner: userSummary(row.owner),
    }));
    return c.json({
      items,
      total: Number(totalRow?.count ?? 0),
      limit: query.limit,
      offset: query.offset,
    });
  });

  admin.get("/tasks/:id", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const [row] = await db
      .select({
        task: tasks,
        owner: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
      })
      .from(tasks)
      .innerJoin(user, eq(tasks.ownerId, user.id))
      .where(eq(tasks.id, id));
    if (!row) throw new DomainError("TASK_NOT_FOUND", 404);
    const snapshot: AdminTaskSnapshot = {
      ...(await serializeTaskDetail(db, row.task)),
      owner: userSummary(row.owner),
    };
    return c.json(snapshot);
  });

  admin.get("/tasks/:id/events", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const [task] = await db.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, id));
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

  admin.post("/tasks/:id/cancel", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const [row] = await db
      .select({
        ownerId: tasks.ownerId,
        owner: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
      })
      .from(tasks)
      .innerJoin(user, eq(tasks.ownerId, user.id))
      .where(eq(tasks.id, id));
    if (!row) throw new DomainError("TASK_NOT_FOUND", 404);
    const updated = await cancelTask(db, boss, row.ownerId, id);
    const snapshot: AdminTaskSnapshot = {
      ...serializeTask(updated),
      owner: userSummary(row.owner),
    };
    return c.json(snapshot);
  });

  admin.delete("/tasks/:id", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const [task] = await db.select({ ownerId: tasks.ownerId }).from(tasks).where(eq(tasks.id, id));
    if (!task) throw new DomainError("TASK_NOT_FOUND", 404);
    await deleteTask(db, task.ownerId, id);
    return c.body(null, 204);
  });

  admin.get("/assets", async (c) => {
    const query = adminAssetQuerySchema.parse(c.req.query());
    const conditions = [];
    if (query.ownerId) conditions.push(eq(assets.ownerId, query.ownerId));
    if (query.status) conditions.push(eq(assets.status, query.status));
    const kindCondition = buildAssetKindCondition(query.kind);
    if (kindCondition) conditions.push(kindCondition);
    if (query.q) {
      const pattern = `%${escapeLike(query.q)}%`;
      conditions.push(
        or(ilike(assets.filename, pattern), ilike(user.name, pattern), ilike(user.email, pattern)),
      );
    }
    const where = conditions.length ? and(...conditions) : undefined;
    const [rows, [totalRow]] = await Promise.all([
      db
        .select({
          asset: assets,
          owner: {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
          },
        })
        .from(assets)
        .innerJoin(user, eq(assets.ownerId, user.id))
        .where(where)
        .orderBy(desc(assets.createdAt), desc(assets.id))
        .limit(query.limit)
        .offset(query.offset),
      db
        .select({ count: count() })
        .from(assets)
        .innerJoin(user, eq(assets.ownerId, user.id))
        .where(where),
    ]);
    const items: AdminAssetSnapshot[] = rows.map((row) => ({
      ...assetDto(row.asset),
      owner: userSummary(row.owner),
    }));
    return c.json({
      items,
      total: Number(totalRow?.count ?? 0),
      limit: query.limit,
      offset: query.offset,
    });
  });

  admin.get("/assets/:id/download", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const [asset] = await db.select().from(assets).where(eq(assets.id, id));
    if (asset?.status !== "ready") throw new DomainError("ASSET_NOT_FOUND", 404);
    return serveAssetDownload(c, storage, asset);
  });

  admin.delete("/assets/:id", async (c) => {
    const id = z.uuid().parse(c.req.param("id"));
    const [asset] = await db
      .select({ ownerId: assets.ownerId })
      .from(assets)
      .where(eq(assets.id, id));
    if (!asset) throw new DomainError("ASSET_NOT_FOUND", 404);
    await deleteUserAsset(db, storage, asset.ownerId, id);
    return c.body(null, 204);
  });

  admin.get("/adapters", (c) => c.json({ items: listPublicDescriptors(false) }));

  admin.get("/connections", async (c) => {
    const rows = await db.select().from(modelConnections).orderBy(asc(modelConnections.name));
    return c.json({ items: rows.map(connectionSnapshot) });
  });

  admin.put("/connections/:id", async (c) => {
    const id = idSchema.parse(c.req.param("id"));
    const input = connectionBodySchema.parse(await c.req.json());
    if (input.apiKey && input.clearApiKey) throw new DomainError("INVALID_REQUEST", 400);
    let normalizedUrl: string;
    try {
      normalizedUrl = validateConnectionUrl(input.baseUrl, input.locality);
    } catch {
      throw new DomainError("INVALID_REQUEST", 400);
    }
    const [existing] = await db.select().from(modelConnections).where(eq(modelConnections.id, id));
    const encryptedApiKey = input.clearApiKey
      ? null
      : input.apiKey
        ? encryptSecret(env.BETTER_AUTH_SECRET, input.apiKey, id)
        : (existing?.encryptedApiKey ?? null);
    const now = new Date();
    const [saved] = await db
      .insert(modelConnections)
      .values({
        id,
        name: input.name,
        baseUrl: normalizedUrl,
        locality: input.locality,
        encryptedApiKey,
        enabled: input.enabled,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: modelConnections.id,
        set: {
          name: input.name,
          baseUrl: normalizedUrl,
          locality: input.locality,
          encryptedApiKey,
          enabled: input.enabled,
          updatedAt: now,
        },
      })
      .returning();
    return c.json(connectionSnapshot(saved));
  });

  admin.delete("/connections/:id", async (c) => {
    const id = idSchema.parse(c.req.param("id"));
    const [ref] = await db
      .select({ count: count() })
      .from(modelDeployments)
      .where(eq(modelDeployments.connectionId, id));
    if (ref.count > 0) throw new DomainError("CONNECTION_IN_USE", 409);
    const deleted = await db
      .delete(modelConnections)
      .where(eq(modelConnections.id, id))
      .returning();
    if (!deleted.length) throw new DomainError("NOT_FOUND", 404);
    return c.body(null, 204);
  });

  admin.post("/connections/:id/test", async (c) => {
    const id = idSchema.parse(c.req.param("id"));
    const [conn] = await db.select().from(modelConnections).where(eq(modelConnections.id, id));
    if (!conn) throw new DomainError("NOT_FOUND", 404);
    let apiKey: string | undefined;
    if (conn.encryptedApiKey) {
      apiKey = decryptSecret(env.BETTER_AUTH_SECRET, conn.encryptedApiKey, conn.id);
    }
    const base = conn.baseUrl.replace(/\/+$/, "");
    const started = Date.now();
    if (base.startsWith("ws://") || base.startsWith("wss://")) {
      const ok = await new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (result: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            ws.terminate();
          } catch {
            /* Ignore terminate error. */
          }
          resolve(result);
        };
        const ws = new WebSocket(base, {
          handshakeTimeout: 5000,
          ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
        });
        const timer = setTimeout(() => finish(false), 5000);
        ws.on("open", () => finish(true));
        ws.on("error", () => finish(false));
      });
      return c.json({ ok, status: ok ? 101 : 0, latencyMs: Date.now() - started });
    }
    const isGemini = /\/v1beta(\/|$)/.test(base);
    const probePaths = ["/models", "/health", "/healthz", "/"];
    let lastStatus = 0;
    let reachable = false;
    for (const path of probePaths) {
      const headerAttempts: Array<Record<string, string>> =
        path === "/models" && apiKey
          ? isGemini
            ? [{ "x-goog-api-key": apiKey }, { Authorization: `Bearer ${apiKey}` }]
            : [
                { Authorization: `Bearer ${apiKey}` },
                { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
              ]
          : [apiKey ? { Authorization: `Bearer ${apiKey}` } : {}];

      for (let i = 0; i < headerAttempts.length; i += 1) {
        try {
          const res = await fetch(`${base}${path}`, {
            method: "GET",
            headers: headerAttempts[i],
            redirect: "error",
            signal: AbortSignal.timeout(5000),
          });
          await res.body?.cancel().catch(() => undefined);
          lastStatus = res.status;
          if (res.ok) {
            reachable = true;
            break;
          }
          if ((res.status === 401 || res.status === 403) && i + 1 < headerAttempts.length) {
            continue;
          }
          break;
        } catch {
          break;
        }
      }
      if (reachable) break;
    }
    return c.json({ ok: reachable, status: lastStatus, latencyMs: Date.now() - started });
  });

  admin.post("/connections/:id/discover", async (c) => {
    const id = idSchema.parse(c.req.param("id"));
    const [conn] = await db.select().from(modelConnections).where(eq(modelConnections.id, id));
    if (!conn) throw new DomainError("NOT_FOUND", 404);
    const apiKey = conn.encryptedApiKey
      ? decryptSecret(env.BETTER_AUTH_SECRET, conn.encryptedApiKey, conn.id)
      : undefined;
    const existingDeployments = await db
      .select({
        id: modelDeployments.id,
        connectionId: modelDeployments.connectionId,
        model: modelDeployments.model,
        adapter: modelDeployments.adapter,
      })
      .from(modelDeployments);
    const reservedIds = new Set<string>([DEMO_DEPLOYMENT_ID, ...staticCatalog.keys()]);
    const models = await discoverConnectionModels({
      baseUrl: conn.baseUrl,
      apiKey,
      connectionId: conn.id,
      existingDeployments,
      reservedIds,
    });
    return c.json({ connection: connectionSnapshot(conn), models });
  });

  const cookieSecure = env.WEB_ORIGIN.startsWith("https://");
  const sealOAuthCookie = (ownerId: string, purpose: string, payload: unknown) =>
    encryptSecret(env.BETTER_AUTH_SECRET, JSON.stringify(payload), `${purpose}:${ownerId}`);
  const openOAuthCookie = <T>(
    raw: string | undefined,
    ownerId: string,
    purpose: string,
  ): T | null => {
    if (!raw) return null;
    try {
      return JSON.parse(decryptSecret(env.BETTER_AUTH_SECRET, raw, `${purpose}:${ownerId}`)) as T;
    } catch {
      return null;
    }
  };
  const clearOAuthCookies = (c: Parameters<typeof deleteCookie>[0]) => {
    deleteCookie(c, OAUTH_PENDING_COOKIE, { path: OAUTH_COOKIE_PATH, secure: cookieSecure });
    deleteCookie(c, OAUTH_SESSION_COOKIE, { path: OAUTH_COOKIE_PATH, secure: cookieSecure });
  };
  const setSessionCookie = (
    c: Parameters<typeof setCookie>[0],
    ownerId: string,
    session: OAuthSessionPayload,
  ) => {
    setCookie(c, OAUTH_SESSION_COOKIE, sealOAuthCookie(ownerId, "oauth-session", session), {
      httpOnly: true,
      sameSite: "Lax",
      path: OAUTH_COOKIE_PATH,
      secure: cookieSecure,
      maxAge: OAUTH_SESSION_MAX_AGE_S,
    });
  };
  const ensureFreshOAuthSession = async (
    c: Parameters<typeof setCookie>[0],
    ownerId: string,
  ): Promise<OAuthSessionPayload> => {
    const raw = getCookie(c, OAUTH_SESSION_COOKIE);
    const current = openOAuthCookie<OAuthSessionPayload>(raw, ownerId, "oauth-session");
    if (!current) {
      deleteCookie(c, OAUTH_SESSION_COOKIE, { path: OAUTH_COOKIE_PATH, secure: cookieSecure });
      throw new DomainError("OAUTH_SESSION_EXPIRED", 401);
    }
    if (!needsOAuthRefresh(current)) return current;
    try {
      const refreshed = await refreshGatewayOAuth(current);
      setSessionCookie(c, ownerId, refreshed);
      return refreshed;
    } catch {
      deleteCookie(c, OAUTH_SESSION_COOKIE, { path: OAUTH_COOKIE_PATH, secure: cookieSecure });
      throw new DomainError("OAUTH_SESSION_EXPIRED", 401);
    }
  };

  admin.post("/oauth-import/start", async (c) => {
    const input = oauthStartSchema.parse(await c.req.json());
    const { authorizeUrl, pending } = await startGatewayOAuth({
      gatewayUrl: input.gatewayUrl,
      inferenceUrl: input.inferenceUrl,
      locality: input.locality,
      webOrigin: env.WEB_ORIGIN,
    });
    const ownerId = c.get("ownerId");
    setCookie(c, OAUTH_PENDING_COOKIE, sealOAuthCookie(ownerId, "oauth-pending", pending), {
      httpOnly: true,
      sameSite: "Lax",
      path: OAUTH_COOKIE_PATH,
      secure: cookieSecure,
      maxAge: OAUTH_PENDING_MAX_AGE_S,
    });
    return c.json({ authorizeUrl });
  });

  admin.post("/oauth-import/exchange", async (c) => {
    const ownerId = c.get("ownerId");
    const pendingRaw = getCookie(c, OAUTH_PENDING_COOKIE);
    deleteCookie(c, OAUTH_PENDING_COOKIE, { path: OAUTH_COOKIE_PATH, secure: cookieSecure });
    const pending = openOAuthCookie<OAuthPendingPayload>(pendingRaw, ownerId, "oauth-pending");
    if (!pending) throw new DomainError("OAUTH_STATE_INVALID", 400);

    const input = oauthExchangeSchema.parse(await c.req.json());
    const session = await exchangeGatewayOAuth(pending, input);
    const [tools, groups] = await Promise.all([listMcpTools(session), fetchGatewayGroups(session)]);
    const updatedSession: OAuthSessionPayload = {
      ...session,
      canCreateApiKey: tools.has("user_create_api_key"),
    };
    setSessionCookie(c, ownerId, updatedSession);
    const snapshot: OAuthImportSessionSnapshot = {
      connected: true,
      gatewayOrigin: updatedSession.gatewayOrigin,
      inferenceOrigin: updatedSession.inferenceOrigin,
      locality: updatedSession.locality,
      canCreateApiKey: updatedSession.canCreateApiKey,
      groups,
    };
    return c.json(snapshot);
  });

  admin.get("/oauth-import/session", async (c) => {
    const ownerId = c.get("ownerId");
    const raw = getCookie(c, OAUTH_SESSION_COOKIE);
    if (!raw) return c.json({ connected: false } satisfies OAuthImportSessionSnapshot);
    let session: OAuthSessionPayload;
    try {
      session = await ensureFreshOAuthSession(c, ownerId);
      const groups = await fetchGatewayGroups(session);
      const snapshot: OAuthImportSessionSnapshot = {
        connected: true,
        gatewayOrigin: session.gatewayOrigin,
        inferenceOrigin: session.inferenceOrigin,
        locality: session.locality,
        canCreateApiKey: session.canCreateApiKey,
        groups,
      };
      return c.json(snapshot);
    } catch {
      deleteCookie(c, OAUTH_SESSION_COOKIE, { path: OAUTH_COOKIE_PATH, secure: cookieSecure });
      return c.json({ connected: false } satisfies OAuthImportSessionSnapshot);
    }
  });

  admin.post("/oauth-import/provision-group", async (c) => {
    const ownerId = c.get("ownerId");
    const session = await ensureFreshOAuthSession(c, ownerId);
    if (!session.canCreateApiKey) {
      throw new DomainError("OAUTH_READ_ONLY_CONSENT", 403);
    }
    const input = oauthProvisionGroupSchema.parse(await c.req.json());
    const groups = await fetchGatewayGroups(session);
    const group = groups.find((item) => item.id === input.groupId);
    if (!group) throw new DomainError("INVALID_REQUEST", 400);

    const apiKey = await createGatewayApiKey(session, {
      groupId: group.id,
      name: `ModalPlane · ${group.name}`,
    });

    const hostSlug = new URL(session.gatewayOrigin).hostname;
    const targets = connectionTargetsForGroup({
      inferenceOrigin: session.inferenceOrigin,
      platform: group.platform,
    });
    const existingDeployments = await db
      .select({
        id: modelDeployments.id,
        connectionId: modelDeployments.connectionId,
        model: modelDeployments.model,
        adapter: modelDeployments.adapter,
      })
      .from(modelDeployments);
    const reservedIds = new Set<string>([DEMO_DEPLOYMENT_ID, ...staticCatalog.keys()]);
    const usedCandidateIds = new Set<string>([
      ...reservedIds,
      ...existingDeployments.map((d) => d.id),
    ]);

    const savedConnections: ModelConnectionSnapshot[] = [];
    const discoveredModels: DiscoveredDeploymentCandidate[] = [];
    const now = new Date();

    const persistConnection = async (params: {
      id: string;
      name: string;
      baseUrl: string;
    }): Promise<ModelConnectionSnapshot> => {
      const normalizedUrl = validateConnectionUrl(params.baseUrl, session.locality);
      const encryptedApiKey = encryptSecret(env.BETTER_AUTH_SECRET, apiKey, params.id);
      const [existing] = await db
        .select({ createdAt: modelConnections.createdAt })
        .from(modelConnections)
        .where(eq(modelConnections.id, params.id));
      const [saved] = await db
        .insert(modelConnections)
        .values({
          id: params.id,
          name: params.name,
          baseUrl: normalizedUrl,
          locality: session.locality,
          encryptedApiKey,
          enabled: true,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: modelConnections.id,
          set: {
            name: params.name,
            baseUrl: normalizedUrl,
            locality: session.locality,
            encryptedApiKey,
            enabled: true,
            updatedAt: now,
          },
        })
        .returning();
      return connectionSnapshot(saved);
    };

    for (const target of targets) {
      const connId = slugifyResourceId(
        ["gw", hostSlug, String(group.id), target.suffix].filter(Boolean),
        "gw",
      );
      const connName = target.labelSuffix
        ? `${group.name} (${target.labelSuffix})`.slice(0, 120)
        : group.name.slice(0, 120);
      const saved = await persistConnection({
        id: connId,
        name: connName,
        baseUrl: target.baseUrl,
      });
      savedConnections.push(saved);

      try {
        const models = await discoverConnectionModels({
          baseUrl: target.baseUrl,
          apiKey,
          connectionId: connId,
          platformHint: target.protocolHint,
          existingDeployments,
          reservedIds: usedCandidateIds,
          modelFilter: target.modelFilter,
        });
        for (const item of models) {
          usedCandidateIds.add(item.suggestedId);
          discoveredModels.push(item);
        }
      } catch {
        /* Keep the provisioned connection even if model listing fails on one sub-endpoint. */
      }
    }

    if (group.platform.toLowerCase() === "composite") {
      const geminiBaseUrl = `${session.inferenceOrigin.replace(/\/+$/, "")}/v1beta`;
      try {
        const geminiRaw = await fetchRemoteModels(geminiBaseUrl, apiKey);
        const geminiModels = geminiRaw.filter((m) => isGeminiModelId(m.id));
        if (geminiModels.length > 0) {
          const geminiConnId = slugifyResourceId(
            ["gw", hostSlug, String(group.id), "gemini"],
            "gw",
          );
          const savedGemini = await persistConnection({
            id: geminiConnId,
            name: `${group.name} (Gemini)`.slice(0, 120),
            baseUrl: geminiBaseUrl,
          });
          savedConnections.push(savedGemini);
          const geminiCandidates = suggestDeploymentsForModels({
            models: geminiModels,
            connectionId: geminiConnId,
            baseUrl: geminiBaseUrl,
            platformHint: "gemini",
            existingDeployments,
            reservedIds: usedCandidateIds,
          });
          for (const item of geminiCandidates) {
            usedCandidateIds.add(item.suggestedId);
            discoveredModels.push(item);
          }
        }
      } catch {
        /* Composite group may not expose Gemini /v1beta models. */
      }
    }

    return c.json({ connections: savedConnections, models: discoveredModels });
  });

  admin.post("/oauth-import/disconnect", async (c) => {
    const ownerId = c.get("ownerId");
    const session = openOAuthCookie<OAuthSessionPayload>(
      getCookie(c, OAUTH_SESSION_COOKIE),
      ownerId,
      "oauth-session",
    );
    clearOAuthCookies(c);
    if (session) await revokeGatewayOAuth(session);
    return c.json({ disconnected: true });
  });

  admin.get("/deployments", async (c) => {
    const [dbRows, connRows] = await Promise.all([
      db.select().from(modelDeployments).orderBy(asc(modelDeployments.name)),
      db.select().from(modelConnections),
    ]);
    const connById = new Map(connRows.map((row) => [row.id, row]));
    const dbItems: ManagedDeploymentSnapshot[] = dbRows.map((row) => ({
      ...deploymentSnapshot(row),
      locality:
        (row.connectionId ? connById.get(row.connectionId)?.locality : undefined) ?? "local",
    }));
    const staticItems: ManagedDeploymentSnapshot[] = [...staticCatalog.values()].map((dep) => ({
      id: dep.id,
      name: dep.name,
      adapter: dep.adapter,
      operation: dep.operation,
      model: dep.model,
      revision: dep.revision,
      locality: dep.locality,
      connectionId: null,
      inputsConfig: {},
      enabled: true,
      source: dep.id === DEMO_DEPLOYMENT_ID ? "demo" : "file",
    }));
    return c.json({ items: [...dbItems, ...staticItems] });
  });

  admin.put("/deployments/:id", async (c) => {
    const id = idSchema.parse(c.req.param("id"));
    if (id === DEMO_DEPLOYMENT_ID || staticCatalog.has(id)) {
      throw new DomainError("DEPLOYMENT_ID_RESERVED", 409);
    }
    const input = deploymentBodySchema.parse(await c.req.json());
    if (input.adapter === demoDescriptor.id) throw new DomainError("INVALID_REQUEST", 400);
    let descriptor: ReturnType<typeof getDescriptor>;
    try {
      descriptor = getDescriptor(input.adapter);
    } catch {
      throw new DomainError("INVALID_REQUEST", 400);
    }
    let connLocality: "local" | "external" = "local";
    if (descriptor.requiresConnection) {
      if (!input.connectionId) throw new DomainError("INVALID_REQUEST", 400);
      const [conn] = await db
        .select()
        .from(modelConnections)
        .where(eq(modelConnections.id, input.connectionId));
      if (!conn) throw new DomainError("NOT_FOUND", 404);
      connLocality = conn.locality;
    } else if (input.connectionId) {
      throw new DomainError("INVALID_REQUEST", 400);
    }

    const operation = input.operation ?? descriptor.operation;
    try {
      deploymentFrom(descriptor, {
        id,
        name: input.name,
        model: input.model,
        revision: input.revision,
        locality: connLocality,
        operation,
        inputs: input.inputsConfig,
      });
    } catch {
      throw new DomainError("INVALID_REQUEST", 400);
    }

    const now = new Date();
    const [existing] = await db.select().from(modelDeployments).where(eq(modelDeployments.id, id));
    const [saved] = await db
      .insert(modelDeployments)
      .values({
        id,
        name: input.name,
        adapter: input.adapter,
        operation,
        model: input.model,
        revision: input.revision,
        connectionId: input.connectionId ?? null,
        inputsConfig: input.inputsConfig,
        enabled: input.enabled,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: modelDeployments.id,
        set: {
          name: input.name,
          adapter: input.adapter,
          operation,
          model: input.model,
          revision: input.revision,
          connectionId: input.connectionId ?? null,
          inputsConfig: input.inputsConfig,
          enabled: input.enabled,
          updatedAt: now,
        },
      })
      .returning();

    return c.json({
      ...deploymentSnapshot(saved),
      locality: connLocality,
    });
  });

  admin.post("/deployments/batch", async (c) => {
    const input = batchDeploymentBodySchema.parse(await c.req.json());
    const seenIds = new Set<string>();
    for (const item of input.items) {
      if (seenIds.has(item.id)) throw new DomainError("INVALID_REQUEST", 400);
      seenIds.add(item.id);
      if (item.id === DEMO_DEPLOYMENT_ID || staticCatalog.has(item.id)) {
        throw new DomainError("DEPLOYMENT_ID_RESERVED", 409);
      }
      if (item.adapter === demoDescriptor.id) throw new DomainError("INVALID_REQUEST", 400);
    }

    const saved = await db.transaction(async (tx) => {
      const connRows = await tx.select().from(modelConnections);
      const connById = new Map(connRows.map((row) => [row.id, row]));
      const now = new Date();
      const results: ManagedDeploymentSnapshot[] = [];

      for (const item of input.items) {
        let descriptor: ReturnType<typeof getDescriptor>;
        try {
          descriptor = getDescriptor(item.adapter);
        } catch {
          throw new DomainError("INVALID_REQUEST", 400);
        }
        let connLocality: "local" | "external" = "local";
        if (descriptor.requiresConnection) {
          if (!item.connectionId) throw new DomainError("INVALID_REQUEST", 400);
          const conn = connById.get(item.connectionId);
          if (!conn) throw new DomainError("NOT_FOUND", 404);
          connLocality = conn.locality;
        } else if (item.connectionId) {
          throw new DomainError("INVALID_REQUEST", 400);
        }

        const operation = item.operation ?? descriptor.operation;
        try {
          deploymentFrom(descriptor, {
            id: item.id,
            name: item.name,
            model: item.model,
            revision: item.revision,
            locality: connLocality,
            operation,
            inputs: item.inputsConfig,
          });
        } catch {
          throw new DomainError("INVALID_REQUEST", 400);
        }

        const [existing] = await tx
          .select({ createdAt: modelDeployments.createdAt })
          .from(modelDeployments)
          .where(eq(modelDeployments.id, item.id));
        const [row] = await tx
          .insert(modelDeployments)
          .values({
            id: item.id,
            name: item.name,
            adapter: item.adapter,
            operation,
            model: item.model,
            revision: item.revision,
            connectionId: item.connectionId ?? null,
            inputsConfig: item.inputsConfig,
            enabled: item.enabled,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: modelDeployments.id,
            set: {
              name: item.name,
              adapter: item.adapter,
              operation,
              model: item.model,
              revision: item.revision,
              connectionId: item.connectionId ?? null,
              inputsConfig: item.inputsConfig,
              enabled: item.enabled,
              updatedAt: now,
            },
          })
          .returning();
        results.push({ ...deploymentSnapshot(row), locality: connLocality });
      }
      return results;
    });

    return c.json({ items: saved });
  });

  admin.delete("/deployments/:id", async (c) => {
    const id = idSchema.parse(c.req.param("id"));
    if (id === DEMO_DEPLOYMENT_ID || staticCatalog.has(id)) {
      throw new DomainError("DEPLOYMENT_ID_RESERVED", 409);
    }
    const deleted = await db
      .delete(modelDeployments)
      .where(eq(modelDeployments.id, id))
      .returning();
    if (!deleted.length) throw new DomainError("NOT_FOUND", 404);
    return c.body(null, 204);
  });

  return admin;
}
