import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { envSchema } from "@modalplane/runtime/config";
import {
  dbValueToOverride,
  hasAnyQuotaOverride,
  overrideToDbValue,
  quotaOverridesInputSchema,
  resolveEffectiveQuotas,
  resolveQuotaDefaults,
  resolveUserQuotaSnapshot,
} from "@modalplane/runtime/quotas";
import { LocalStorage } from "@modalplane/storage";
import { describe, expect, it } from "vitest";
import { StreamLimiter } from "../../apps/api/src/stream.ts";

const testEnv = envSchema.parse({
  NODE_ENV: "test",
  WEB_ORIGIN: "http://localhost:5173",
  BETTER_AUTH_URL: "http://localhost:5173",
  BETTER_AUTH_SECRET: "quota-unit-test-secret-not-for-deployment-123456",
  DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/modalplane_test",
  MAX_ACTIVE_TASKS_PER_USER: "6",
  MAX_ASSETS_PER_USER: "1000",
  MAX_STORAGE_BYTES_PER_USER: String(10 * 1024 ** 3),
  MAX_UPLOAD_BYTES: String(100 * 1024 ** 2),
});

describe("quota resolution, unlimited encoding, and enforcement helpers", () => {
  it("encodes and decodes DB values cleanly including undefined fallback", () => {
    expect(dbValueToOverride(undefined)).toBeNull();
    expect(dbValueToOverride(null)).toBeNull();
    expect(dbValueToOverride(0)).toBe("unlimited");
    expect(dbValueToOverride(42)).toBe(42);

    expect(overrideToDbValue(null)).toBeNull();
    expect(overrideToDbValue("unlimited")).toBe(0);
    expect(overrideToDbValue(42)).toBe(42);

    expect(
      hasAnyQuotaOverride({
        maxActiveTasks: null,
        maxAssets: null,
        maxStorageBytes: null,
        maxUploadBytes: null,
      }),
    ).toBe(false);
    expect(
      hasAnyQuotaOverride({
        maxActiveTasks: "unlimited",
        maxAssets: null,
        maxStorageBytes: null,
        maxUploadBytes: null,
      }),
    ).toBe(true);
  });

  it("resolves 3-tier hierarchy: user override > global default override > env default", () => {
    const defaultsSnap = resolveQuotaDefaults(testEnv, {
      maxActiveTasks: 20,
      maxAssets: 0, // unlimited
      maxStorageBytes: null,
      maxUploadBytes: 500 * 1024 ** 2,
    });
    expect(defaultsSnap.effective).toEqual({
      maxActiveTasks: 20,
      maxAssets: null,
      maxStorageBytes: 10 * 1024 ** 3,
      maxUploadBytes: 500 * 1024 ** 2,
    });
    expect(defaultsSnap.overrides).toEqual({
      maxActiveTasks: 20,
      maxAssets: "unlimited",
      maxStorageBytes: null,
      maxUploadBytes: 500 * 1024 ** 2,
    });

    const userEffective = resolveEffectiveQuotas(
      testEnv,
      {
        maxActiveTasks: 20,
        maxAssets: 0,
        maxStorageBytes: null,
        maxUploadBytes: 500 * 1024 ** 2,
      },
      {
        maxActiveTasks: 0, // unlimited overrides global 20
        maxAssets: 5, // explicit cap overrides global unlimited
        maxStorageBytes: null, // inherits env default
        maxUploadBytes: 0, // unlimited overrides global 500 MiB
      },
    );
    expect(userEffective).toEqual({
      maxActiveTasks: null,
      maxAssets: 5,
      maxStorageBytes: 10 * 1024 ** 3,
      maxUploadBytes: null,
    });

    const userSnap = resolveUserQuotaSnapshot(testEnv, null, null);
    expect(userSnap.overrides).toEqual({
      maxActiveTasks: null,
      maxAssets: null,
      maxStorageBytes: null,
      maxUploadBytes: null,
    });
    expect(userSnap.effective.maxActiveTasks).toBe(6);
  });

  it("validates quota override payloads strictly", () => {
    expect(
      quotaOverridesInputSchema.parse({
        maxActiveTasks: "unlimited",
        maxAssets: 500,
        maxStorageBytes: null,
        maxUploadBytes: 1024,
      }),
    ).toEqual({
      maxActiveTasks: "unlimited",
      maxAssets: 500,
      maxStorageBytes: null,
      maxUploadBytes: 1024,
    });

    expect(() =>
      quotaOverridesInputSchema.parse({
        maxActiveTasks: 0,
        maxAssets: null,
        maxStorageBytes: null,
        maxUploadBytes: null,
      }),
    ).toThrow();
    expect(() =>
      quotaOverridesInputSchema.parse({
        maxActiveTasks: 1.2,
        maxAssets: null,
        maxStorageBytes: null,
        maxUploadBytes: null,
      }),
    ).toThrow();
    expect(() =>
      quotaOverridesInputSchema.parse({
        maxActiveTasks: null,
        maxAssets: null,
        maxStorageBytes: null,
        maxUploadBytes: null,
        unknown: 1,
      }),
    ).toThrow();
  });

  it("allows unlimited concurrent streams when StreamLimiter maxConcurrent is null", () => {
    const limiter = new StreamLimiter(1);
    const releases = [
      limiter.acquire("u1", null),
      limiter.acquire("u1", null),
      limiter.acquire("u1", null),
    ];
    expect(() => limiter.acquire("u1", 1)).toThrow("ACTIVE_TASK_LIMIT");
    for (const release of releases) release();
    const r = limiter.acquire("u1", 1);
    r();
  });

  it("supports maxBytes=null in LocalStorage.writeStream while still checking expectedBytes", async () => {
    const root = await mkdtemp(join(tmpdir(), "modalplane-quota-storage-"));
    try {
      const storage = new LocalStorage(root);
      const payload = new TextEncoder().encode("hello unlimited upload");
      const meta = await storage.writeStream(
        "00000000-0000-4000-8000-000000000777",
        (async function* () {
          yield payload;
        })(),
        null,
        payload.byteLength,
      );
      expect(meta.byteSize).toBe(payload.byteLength);

      await expect(
        storage.writeStream(
          "00000000-0000-4000-8000-000000000778",
          (async function* () {
            yield new TextEncoder().encode("too-long");
          })(),
          null,
          3,
        ),
      ).rejects.toThrow("UPLOAD_TOO_LARGE");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
