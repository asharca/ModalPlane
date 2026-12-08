import { demoDescriptor, getDescriptor } from "@modalplane/adapters/descriptors";
import { DomainError, operationSchema, slotNameSchema } from "@modalplane/core";
import type {
  Deployment,
  ManagedDeploymentSnapshot,
  ModelConnectionSnapshot,
  UserRole,
} from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import { modelConnections, modelDeployments } from "@modalplane/database/schema";
import {
  DEMO_DEPLOYMENT_ID,
  deploymentFrom,
  limitSchema,
  listPublicDescriptors,
  validateConnectionUrl,
} from "@modalplane/runtime/catalog";
import type { Environment } from "@modalplane/runtime/config";
import { decryptSecret, encryptSecret } from "@modalplane/runtime/secrets";
import { asc, count, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

type AdminDeps = {
  db: Database;
  env: Environment;
  staticCatalog: Map<string, Deployment>;
};

const idSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);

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

export function createAdminRoutes({ db, env, staticCatalog }: AdminDeps) {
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
    const probePaths = ["/models", "/health", "/healthz", "/"];
    let lastStatus = 0;
    let reachable = false;
    for (const path of probePaths) {
      try {
        const res = await fetch(`${base}${path}`, {
          method: "GET",
          headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
          redirect: "error",
          signal: AbortSignal.timeout(5000),
        });
        await res.body?.cancel().catch(() => undefined);
        lastStatus = res.status;
        if (res.ok || res.status === 401 || res.status === 403) {
          reachable = res.ok;
          if (res.ok) break;
        }
      } catch {
        /* Try next probe path. */
      }
    }
    return c.json({ ok: reachable, status: lastStatus, latencyMs: Date.now() - started });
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
