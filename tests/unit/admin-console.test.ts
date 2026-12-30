import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UserRole } from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import { buildCatalog } from "@modalplane/runtime/catalog";
import { envSchema } from "@modalplane/runtime/config";
import type { Boss } from "@modalplane/runtime/queue";
import { LocalStorage } from "@modalplane/storage";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../apps/api/src/app.ts";
import type { Auth } from "../../apps/api/src/auth.ts";

const WEB_ORIGIN = "http://localhost:5173";

type MockIdentity = {
  ownerId: string;
  ownerRole: UserRole;
  authType: "session" | "apiKey";
};

function buildAdminTestApp(db: Database, storage: LocalStorage, identity: MockIdentity) {
  const env = envSchema.parse({
    NODE_ENV: "test",
    WEB_ORIGIN,
    BETTER_AUTH_URL: WEB_ORIGIN,
    BETTER_AUTH_SECRET: "unit-test-secret-not-for-deployment-1234567890",
    DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/modalplane_test",
    STORAGE_ROOT: "/tmp/modalplane-unit-admin",
  });
  const auth = {
    api: {
      getSession: async () =>
        identity.authType === "session" ? { user: { id: identity.ownerId } } : null,
      verifyApiKey: async () =>
        identity.authType === "apiKey"
          ? { valid: true, key: { id: "key-1", referenceId: identity.ownerId } }
          : { valid: false, error: { code: "INVALID" } },
    },
  } as unknown as Auth;
  return createApp({
    db,
    auth,
    env,
    storage,
    boss: {} as Boss,
    catalog: buildCatalog([], false),
  });
}

function authHeaders(identity: MockIdentity, extra: Record<string, string> = {}) {
  if (identity.authType === "apiKey") {
    return { Authorization: "Bearer mp_test_admin_key", ...extra };
  }
  return { Origin: WEB_ORIGIN, ...extra };
}

describe("admin console authorization, validation, and asset download", () => {
  let root = "";
  let storage: LocalStorage;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "modalplane-admin-unit-"));
    storage = new LocalStorage(root);
  });

  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("blocks regular users and admin API keys from all admin console endpoints", async () => {
    const routes: Array<{ method: string; path: string }> = [
      { method: "GET", path: "/api/v1/admin/overview" },
      { method: "GET", path: "/api/v1/admin/quotas/defaults" },
      { method: "PUT", path: "/api/v1/admin/quotas/defaults" },
      { method: "GET", path: "/api/v1/admin/users" },
      { method: "PUT", path: "/api/v1/admin/users/user-1/role" },
      { method: "PUT", path: "/api/v1/admin/users/user-1/quotas" },
      { method: "GET", path: "/api/v1/admin/tasks" },
      { method: "GET", path: "/api/v1/admin/tasks/00000000-0000-4000-8000-000000000001" },
      { method: "GET", path: "/api/v1/admin/tasks/00000000-0000-4000-8000-000000000001/events" },
      { method: "POST", path: "/api/v1/admin/tasks/00000000-0000-4000-8000-000000000001/cancel" },
      { method: "DELETE", path: "/api/v1/admin/tasks/00000000-0000-4000-8000-000000000001" },
      { method: "GET", path: "/api/v1/admin/assets" },
      { method: "GET", path: "/api/v1/admin/assets/00000000-0000-4000-8000-000000000001/download" },
      { method: "DELETE", path: "/api/v1/admin/assets/00000000-0000-4000-8000-000000000001" },
    ];

    const userIdentity: MockIdentity = {
      ownerId: "user-1",
      ownerRole: "user",
      authType: "session",
    };
    const userDb = {
      select: () => ({
        from: () => ({
          where: async () => [{ id: "user-1", role: "user" }],
        }),
      }),
    } as unknown as Database;

    const adminKeyIdentity: MockIdentity = {
      ownerId: "admin-1",
      ownerRole: "admin",
      authType: "apiKey",
    };
    const adminDb = {
      select: () => ({
        from: () => ({
          where: async () => [{ id: "admin-1", role: "admin" }],
        }),
      }),
    } as unknown as Database;

    const userApp = buildAdminTestApp(userDb, storage, userIdentity);
    const adminApiKeyApp = buildAdminTestApp(adminDb, storage, adminKeyIdentity);

    for (const r of routes) {
      const userRes = await userApp.request(r.path, {
        method: r.method,
        headers: authHeaders(userIdentity),
      });
      expect(userRes.status).toBe(403);
      expect((await userRes.json()).error.code).toBe("FORBIDDEN");

      const keyRes = await adminApiKeyApp.request(r.path, {
        method: r.method,
        headers: authHeaders(adminKeyIdentity),
      });
      expect(keyRes.status).toBe(403);
      expect((await keyRes.json()).error.code).toBe("FORBIDDEN");
    }
  });

  it("validates UUID params, role enum, self-demotion, and last-admin protection", async () => {
    const adminIdentity: MockIdentity = {
      ownerId: "admin-1",
      ownerRole: "admin",
      authType: "session",
    };
    const mockDb = {
      select: () => ({
        from: () => ({
          where: async () => [{ id: "admin-1", role: "admin" }],
        }),
      }),
      transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
        let queryCount = 0;
        const tx = {
          select: () => ({
            from: () => ({
              where: () => ({
                for: async () => {
                  queryCount += 1;
                  if (queryCount === 1) {
                    return [
                      {
                        id: "other-admin",
                        name: "Other Admin",
                        email: "other@example.test",
                        role: "admin",
                      },
                    ];
                  }
                  // Only 1 admin exists in the system.
                  return [{ id: "other-admin" }];
                },
              }),
            }),
          }),
        };
        return fn(tx);
      },
    } as unknown as Database;

    const adminApp = buildAdminTestApp(mockDb, storage, adminIdentity);

    expect(
      (
        await adminApp.request("/api/v1/admin/tasks/not-a-uuid", {
          headers: authHeaders(adminIdentity),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await adminApp.request("/api/v1/admin/assets/not-a-uuid/download", {
          headers: authHeaders(adminIdentity),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await adminApp.request("/api/v1/admin/users/user-2/role", {
          method: "PUT",
          headers: authHeaders(adminIdentity, { "Content-Type": "application/json" }),
          body: JSON.stringify({ role: "superadmin" }),
        })
      ).status,
    ).toBe(400);

    const selfDemote = await adminApp.request("/api/v1/admin/users/admin-1/role", {
      method: "PUT",
      headers: authHeaders(adminIdentity, { "Content-Type": "application/json" }),
      body: JSON.stringify({ role: "user" }),
    });
    expect(selfDemote.status).toBe(409);
    expect((await selfDemote.json()).error.code).toBe("CANNOT_DEMOTE_SELF");

    const lastAdmin = await adminApp.request("/api/v1/admin/users/other-admin/role", {
      method: "PUT",
      headers: authHeaders(adminIdentity, { "Content-Type": "application/json" }),
      body: JSON.stringify({ role: "user" }),
    });
    expect(lastAdmin.status).toBe(409);
    expect((await lastAdmin.json()).error.code).toBe("LAST_ADMIN_PROTECTED");

    const invalidQuotaPayloads = [
      { maxActiveTasks: 0, maxAssets: null, maxStorageBytes: null, maxUploadBytes: null },
      { maxActiveTasks: -1, maxAssets: null, maxStorageBytes: null, maxUploadBytes: null },
      { maxActiveTasks: "foo", maxAssets: null, maxStorageBytes: null, maxUploadBytes: null },
      { maxActiveTasks: 1.5, maxAssets: null, maxStorageBytes: null, maxUploadBytes: null },
      {
        maxActiveTasks: null,
        maxAssets: null,
        maxStorageBytes: null,
        maxUploadBytes: null,
        extraKey: 1,
      },
    ];
    for (const payload of invalidQuotaPayloads) {
      const defaultsRes = await adminApp.request("/api/v1/admin/quotas/defaults", {
        method: "PUT",
        headers: authHeaders(adminIdentity, { "Content-Type": "application/json" }),
        body: JSON.stringify(payload),
      });
      expect(defaultsRes.status).toBe(400);

      const userRes = await adminApp.request("/api/v1/admin/users/user-2/quotas", {
        method: "PUT",
        headers: authHeaders(adminIdentity, { "Content-Type": "application/json" }),
        body: JSON.stringify(payload),
      });
      expect(userRes.status).toBe(400);
    }
  });

  it("serves inline/attachment downloads, byte ranges, 416, non-ready 404, and missing file 410", async () => {
    const content = "0123456789abcdef";
    const readyKey = "00000000-0000-4000-8000-000000000101";
    const missingKey = "00000000-0000-4000-8000-000000000102";
    await writeFile(storage.path(readyKey), content, "utf8");

    const readyId = "00000000-0000-4000-8000-000000000099";
    const missingId = "00000000-0000-4000-8000-000000000098";
    const pendingId = "00000000-0000-4000-8000-000000000097";

    const adminIdentity: MockIdentity = {
      ownerId: "admin-1",
      ownerRole: "admin",
      authType: "session",
    };

    const makeAppWithAsset = (row: {
      id: string;
      storageKey: string;
      mimeType: string;
      filename: string;
      status: string;
    }) => {
      let selectCalls = 0;
      const db = {
        select: () => ({
          from: () => ({
            where: async () => {
              selectCalls += 1;
              if (selectCalls === 1) return [{ id: "admin-1", role: "admin" }];
              return [row];
            },
          }),
        }),
      } as unknown as Database;
      return buildAdminTestApp(db, storage, adminIdentity);
    };

    const readyRow = {
      id: readyId,
      storageKey: readyKey,
      mimeType: "application/pdf",
      filename: "report.pdf",
      status: "ready",
    };

    const inlineRes = await makeAppWithAsset(readyRow).request(
      `/api/v1/admin/assets/${readyId}/download`,
      { headers: authHeaders(adminIdentity) },
    );
    expect(inlineRes.status).toBe(200);
    expect(inlineRes.headers.get("content-disposition")).toContain("inline;");
    expect(inlineRes.headers.get("accept-ranges")).toBe("bytes");
    expect(inlineRes.headers.get("cache-control")).toBe("private, no-store");
    expect(await inlineRes.text()).toBe(content);

    const attachRes = await makeAppWithAsset(readyRow).request(
      `/api/v1/admin/assets/${readyId}/download?download=1`,
      { headers: authHeaders(adminIdentity) },
    );
    expect(attachRes.status).toBe(200);
    expect(attachRes.headers.get("content-disposition")).toContain("attachment;");

    const rangeRes = await makeAppWithAsset(readyRow).request(
      `/api/v1/admin/assets/${readyId}/download`,
      { headers: authHeaders(adminIdentity, { Range: "bytes=2-5" }) },
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-range")).toBe(`bytes 2-5/${content.length}`);
    expect(await rangeRes.text()).toBe("2345");

    const badRangeRes = await makeAppWithAsset(readyRow).request(
      `/api/v1/admin/assets/${readyId}/download`,
      { headers: authHeaders(adminIdentity, { Range: "bytes=100-200" }) },
    );
    expect(badRangeRes.status).toBe(416);

    const missingFileRes = await makeAppWithAsset({
      ...readyRow,
      id: missingId,
      storageKey: missingKey,
    }).request(`/api/v1/admin/assets/${missingId}/download`, {
      headers: authHeaders(adminIdentity),
    });
    expect(missingFileRes.status).toBe(410);
    expect((await missingFileRes.json()).error.code).toBe("ASSET_FILE_MISSING");

    const nonReadyRes = await makeAppWithAsset({
      ...readyRow,
      id: pendingId,
      status: "pending",
    }).request(`/api/v1/admin/assets/${pendingId}/download`, {
      headers: authHeaders(adminIdentity),
    });
    expect(nonReadyRes.status).toBe(404);
    expect((await nonReadyRes.json()).error.code).toBe("ASSET_NOT_FOUND");
  });
});
