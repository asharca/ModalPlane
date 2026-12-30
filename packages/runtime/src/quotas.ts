import type {
  AdminQuotaDefaultsSnapshot,
  AdminUserQuotaSnapshot,
  EffectiveQuotas,
  QuotaOverrides,
  QuotaOverrideValue,
} from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import { quotaDefaults, userQuotas } from "@modalplane/database/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Environment } from "./config.ts";

export const MAX_CUSTOM_ACTIVE_TASKS = 10_000;
export const MAX_CUSTOM_ASSETS = 100_000_000;
export const MAX_CUSTOM_STORAGE_BYTES = 1024 ** 5; // 1 PiB
export const MAX_CUSTOM_UPLOAD_BYTES = 1024 ** 4; // 1 TiB

const quotaFieldSchema = (max: number) =>
  z.union([z.null(), z.literal("unlimited"), z.number().int().min(1).max(max)]);

export const quotaOverridesInputSchema = z.strictObject({
  maxActiveTasks: quotaFieldSchema(MAX_CUSTOM_ACTIVE_TASKS),
  maxAssets: quotaFieldSchema(MAX_CUSTOM_ASSETS),
  maxStorageBytes: quotaFieldSchema(MAX_CUSTOM_STORAGE_BYTES),
  maxUploadBytes: quotaFieldSchema(MAX_CUSTOM_UPLOAD_BYTES),
});

export type QuotaRow = {
  maxActiveTasks?: number | null;
  maxAssets?: number | null;
  maxStorageBytes?: number | null;
  maxUploadBytes?: number | null;
};

type DbReader = Pick<Database, "select">;

/** Decodes DB integer encoding (`NULL` = inherit, `0` = unlimited, `> 0` = explicit cap). */
export function dbValueToOverride(value: number | null | undefined): QuotaOverrideValue {
  if (typeof value !== "number") return null;
  return value === 0 ? "unlimited" : value;
}

/** Encodes API override value for DB storage (`null` -> `NULL`, `"unlimited"` -> `0`). */
export function overrideToDbValue(value: QuotaOverrideValue): number | null {
  if (value === null) return null;
  return value === "unlimited" ? 0 : value;
}

export function rowToQuotaOverrides(row?: QuotaRow | null): QuotaOverrides {
  return {
    maxActiveTasks: dbValueToOverride(row?.maxActiveTasks),
    maxAssets: dbValueToOverride(row?.maxAssets),
    maxStorageBytes: dbValueToOverride(row?.maxStorageBytes),
    maxUploadBytes: dbValueToOverride(row?.maxUploadBytes),
  };
}

export function hasAnyQuotaOverride(overrides: QuotaOverrides): boolean {
  return (
    overrides.maxActiveTasks !== null ||
    overrides.maxAssets !== null ||
    overrides.maxStorageBytes !== null ||
    overrides.maxUploadBytes !== null
  );
}

export function envDefaultQuotas(env: Environment) {
  return {
    maxActiveTasks: env.MAX_ACTIVE_TASKS_PER_USER,
    maxAssets: env.MAX_ASSETS_PER_USER,
    maxStorageBytes: env.MAX_STORAGE_BYTES_PER_USER,
    maxUploadBytes: env.MAX_UPLOAD_BYTES,
  };
}

function applyOverride(fallback: number | null, override: QuotaOverrideValue): number | null {
  if (override === null) return fallback;
  return override === "unlimited" ? null : override;
}

export function resolveQuotaDefaults(
  env: Environment,
  defaultsRow?: QuotaRow | null,
): AdminQuotaDefaultsSnapshot {
  const envDefaults = envDefaultQuotas(env);
  const overrides = rowToQuotaOverrides(defaultsRow);
  const effective: EffectiveQuotas = {
    maxActiveTasks: applyOverride(envDefaults.maxActiveTasks, overrides.maxActiveTasks),
    maxAssets: applyOverride(envDefaults.maxAssets, overrides.maxAssets),
    maxStorageBytes: applyOverride(envDefaults.maxStorageBytes, overrides.maxStorageBytes),
    maxUploadBytes: applyOverride(envDefaults.maxUploadBytes, overrides.maxUploadBytes),
  };
  return { envDefaults, overrides, effective };
}

export function resolveEffectiveQuotas(
  env: Environment,
  defaultsRow?: QuotaRow | null,
  userRow?: QuotaRow | null,
): EffectiveQuotas {
  const globalEffective = resolveQuotaDefaults(env, defaultsRow).effective;
  const userOverrides = rowToQuotaOverrides(userRow);
  return {
    maxActiveTasks: applyOverride(globalEffective.maxActiveTasks, userOverrides.maxActiveTasks),
    maxAssets: applyOverride(globalEffective.maxAssets, userOverrides.maxAssets),
    maxStorageBytes: applyOverride(globalEffective.maxStorageBytes, userOverrides.maxStorageBytes),
    maxUploadBytes: applyOverride(globalEffective.maxUploadBytes, userOverrides.maxUploadBytes),
  };
}

export function resolveUserQuotaSnapshot(
  env: Environment,
  defaultsRow?: QuotaRow | null,
  userRow?: QuotaRow | null,
): AdminUserQuotaSnapshot {
  return {
    effective: resolveEffectiveQuotas(env, defaultsRow, userRow),
    overrides: rowToQuotaOverrides(userRow),
  };
}

export async function loadQuotaDefaultsRow(db: DbReader) {
  const [row] = await db
    .select({
      maxActiveTasks: quotaDefaults.maxActiveTasks,
      maxAssets: quotaDefaults.maxAssets,
      maxStorageBytes: quotaDefaults.maxStorageBytes,
      maxUploadBytes: quotaDefaults.maxUploadBytes,
    })
    .from(quotaDefaults)
    .where(eq(quotaDefaults.id, "default"));
  return row ?? null;
}

export async function loadUserEffectiveQuotas(
  db: DbReader,
  env: Environment,
  userId: string,
): Promise<EffectiveQuotas> {
  const [defaultsRow, [userRow]] = await Promise.all([
    loadQuotaDefaultsRow(db),
    db
      .select({
        maxActiveTasks: userQuotas.maxActiveTasks,
        maxAssets: userQuotas.maxAssets,
        maxStorageBytes: userQuotas.maxStorageBytes,
        maxUploadBytes: userQuotas.maxUploadBytes,
      })
      .from(userQuotas)
      .where(eq(userQuotas.userId, userId)),
  ]);
  return resolveEffectiveQuotas(env, defaultsRow, userRow ?? null);
}
