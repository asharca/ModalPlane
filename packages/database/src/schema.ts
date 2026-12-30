import type {
  Deployment,
  Json,
  NormalizedResult,
  TaskRequest,
  TaskStatus,
  UserRole,
} from "@modalplane/core/types";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const time = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

// Better Auth field names follow its Drizzle adapter contract.
export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  role: text("role").$type<UserRole>().notNull().default("user"),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
});
export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    expiresAt: time("expires_at").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("session_user_idx").on(t.userId)],
);
export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: time("access_token_expires_at"),
    refreshTokenExpiresAt: time("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("account_user_idx").on(t.userId),
    uniqueIndex("account_provider_idx").on(t.providerId, t.accountId),
  ],
);
export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: time("expires_at").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id),
    filename: text("filename").notNull(),
    storageKey: text("storage_key").notNull().unique(),
    mimeType: text("mime_type"),
    sha256: text("sha256"),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    status: text("status").notNull().default("pending"),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("assets_owner_created_idx").on(t.ownerId, t.createdAt),
    check("assets_size_positive", sql`${t.byteSize} >= 0`),
  ],
);
export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    title: text("title").notNull(),
    status: text("status").$type<TaskStatus>().notNull().default("queued"),
    phase: text("phase").notNull().default("queued"),
    request: jsonb("request").$type<TaskRequest>().notNull(),
    deploymentSnapshot: jsonb("deployment_snapshot").$type<Deployment>().notNull(),
    executionToken: uuid("execution_token"),
    errorCode: text("error_code"),
    result: jsonb("result").$type<NormalizedResult>(),
    // Opaque adapter handle of an accepted remote job; set while phase is waiting_remote.
    remoteHandle: jsonb("remote_handle").$type<Json>(),
    createdAt: time("created_at").notNull().defaultNow(),
    completedAt: time("completed_at"),
  },
  (t) => [
    uniqueIndex("task_user_idempotency_idx").on(t.ownerId, t.idempotencyKey),
    index("tasks_owner_created_idx").on(t.ownerId, t.createdAt),
    index("tasks_status_idx").on(t.status),
    check(
      "tasks_status_valid",
      sql`${t.status} in ('queued','running','cancel_requested','succeeded','failed','canceled')`,
    ),
  ],
);
export const taskAssets = pgTable(
  "task_assets",
  {
    id: uuid("id").primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id),
    role: text("role").notNull(),
    position: integer("position").notNull(),
  },
  (t) => [uniqueIndex("task_asset_role_idx").on(t.taskId, t.role, t.position)],
);
export const taskAttempts = pgTable(
  "task_attempts",
  {
    id: uuid("id").primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    startedAt: time("started_at").notNull().defaultNow(),
    finishedAt: time("finished_at"),
    errorCode: text("error_code"),
  },
  (t) => [index("attempts_task_idx").on(t.taskId)],
);
export const taskEvents = pgTable(
  "task_events",
  {
    id: uuid("id").primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    message: text("message").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (t) => [index("events_task_created_idx").on(t.taskId, t.createdAt)],
);

export const modelConnections = pgTable(
  "model_connections",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    baseUrl: text("base_url").notNull(),
    locality: text("locality").$type<"local" | "external">().notNull(),
    encryptedApiKey: text("encrypted_api_key"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [check("model_connections_locality_valid", sql`${t.locality} in ('local','external')`)],
);

export const modelDeployments = pgTable(
  "model_deployments",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    adapter: text("adapter").notNull(),
    operation: text("operation").notNull(),
    model: text("model").notNull(),
    revision: text("revision").notNull().default("default"),
    connectionId: text("connection_id").references(() => modelConnections.id, {
      onDelete: "restrict",
    }),
    inputsConfig: jsonb("inputs_config").$type<Record<string, unknown>>().notNull().default({}),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("model_deployments_connection_idx").on(t.connectionId),
    index("model_deployments_operation_idx").on(t.operation),
  ],
);

// Better Auth `@better-auth/api-key` table definition (model name: `apikey`).
export const apikey = pgTable(
  "apikey",
  {
    id: text("id").primaryKey(),
    configId: text("config_id").notNull().default("default"),
    name: text("name"),
    start: text("start"),
    prefix: text("prefix"),
    key: text("key").notNull(),
    referenceId: text("reference_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    refillInterval: integer("refill_interval"),
    refillAmount: integer("refill_amount"),
    lastRefillAt: time("last_refill_at"),
    enabled: boolean("enabled").notNull().default(true),
    rateLimitEnabled: boolean("rate_limit_enabled").notNull().default(true),
    rateLimitTimeWindow: integer("rate_limit_time_window"),
    rateLimitMax: integer("rate_limit_max"),
    requestCount: integer("request_count").notNull().default(0),
    remaining: integer("remaining"),
    lastRequest: time("last_request"),
    expiresAt: time("expires_at"),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
    permissions: text("permissions"),
    metadata: text("metadata"),
  },
  (t) => [
    index("apikey_config_idx").on(t.configId),
    index("apikey_reference_idx").on(t.referenceId),
    index("apikey_key_idx").on(t.key),
  ],
);

// Admin-managed global default quotas and per-user quota overrides.
// Encoding: NULL = inherit fallback, 0 = unlimited, > 0 = explicit cap.
export const quotaDefaults = pgTable(
  "quota_defaults",
  {
    id: text("id").primaryKey().default("default"),
    maxActiveTasks: integer("max_active_tasks"),
    maxAssets: integer("max_assets"),
    maxStorageBytes: bigint("max_storage_bytes", { mode: "number" }),
    maxUploadBytes: bigint("max_upload_bytes", { mode: "number" }),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check("quota_defaults_id_valid", sql`${t.id} = 'default'`),
    check(
      "quota_defaults_max_active_tasks_valid",
      sql`${t.maxActiveTasks} IS NULL OR ${t.maxActiveTasks} >= 0`,
    ),
    check("quota_defaults_max_assets_valid", sql`${t.maxAssets} IS NULL OR ${t.maxAssets} >= 0`),
    check(
      "quota_defaults_max_storage_bytes_valid",
      sql`${t.maxStorageBytes} IS NULL OR ${t.maxStorageBytes} >= 0`,
    ),
    check(
      "quota_defaults_max_upload_bytes_valid",
      sql`${t.maxUploadBytes} IS NULL OR ${t.maxUploadBytes} >= 0`,
    ),
  ],
);

export const userQuotas = pgTable(
  "user_quotas",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    maxActiveTasks: integer("max_active_tasks"),
    maxAssets: integer("max_assets"),
    maxStorageBytes: bigint("max_storage_bytes", { mode: "number" }),
    maxUploadBytes: bigint("max_upload_bytes", { mode: "number" }),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check(
      "user_quotas_max_active_tasks_valid",
      sql`${t.maxActiveTasks} IS NULL OR ${t.maxActiveTasks} >= 0`,
    ),
    check("user_quotas_max_assets_valid", sql`${t.maxAssets} IS NULL OR ${t.maxAssets} >= 0`),
    check(
      "user_quotas_max_storage_bytes_valid",
      sql`${t.maxStorageBytes} IS NULL OR ${t.maxStorageBytes} >= 0`,
    ),
    check(
      "user_quotas_max_upload_bytes_valid",
      sql`${t.maxUploadBytes} IS NULL OR ${t.maxUploadBytes} >= 0`,
    ),
  ],
);
