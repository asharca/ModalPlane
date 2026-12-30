import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AdapterLookup } from "@modalplane/adapters";
import { getAdapter } from "@modalplane/adapters";
import type { Deployment, Json, ModelAdapter } from "@modalplane/core/types";
import { connectDatabase } from "@modalplane/database";
import {
  assets,
  modelConnections,
  modelDeployments,
  quotaDefaults,
  tasks,
  user,
  userQuotas,
} from "@modalplane/database/schema";
import { buildCatalog } from "@modalplane/runtime/catalog";
import type { Environment } from "@modalplane/runtime/config";
import { envSchema } from "@modalplane/runtime/config";
import type { Boss, TaskJob } from "@modalplane/runtime/queue";
import {
  createBoss,
  enqueueTask,
  ensureQueues,
  TASK_QUEUE,
  workTasks,
} from "@modalplane/runtime/queue";
import { LocalStorage } from "@modalplane/storage";
import { eq, inArray } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../apps/api/src/app.ts";
import { createAuth } from "../../apps/api/src/auth.ts";
import type { ProcessDependencies } from "../../apps/worker/src/process-task.ts";
import { processTask } from "../../apps/worker/src/process-task.ts";

const databaseUrl = process.env.INTEGRATION_DATABASE_URL;

/** Test-only remote adapter: start accepts a remote job, resume collects its result. */
const remote = { started: 0, resumed: [] as Json[] };
const remoteAdapter: ModelAdapter = {
  async start() {
    remote.started += 1;
    return { state: "waiting", handle: { remoteId: "remote-1" }, pollAfterSeconds: 600 };
  },
  async resume(_deployment, handle, context) {
    remote.resumed.push(handle);
    await context.emit({
      kind: "text",
      filename: "remote.txt",
      mimeType: "text/plain",
      body: (async function* () {
        yield new TextEncoder().encode("remote result");
      })(),
    });
    return { state: "completed", warnings: [] };
  },
};
const adapters: AdapterLookup = (id) => (id === "test.remote" ? remoteAdapter : getAdapter(id));

describe.skipIf(!databaseUrl)("PostgreSQL-backed authenticated API", () => {
  let connection: ReturnType<typeof connectDatabase>;
  let app: ReturnType<typeof createApp>;
  let storage: LocalStorage;
  let env: Environment;
  let boss: Boss;
  let dependencies: ProcessDependencies;
  let root = "";
  let alice = "";
  let bob = "";
  let aliceId = "";
  const userIds: string[] = [];
  const origin = "http://localhost:5173";
  const headers = (cookie: string) => ({
    "Content-Type": "application/json",
    Origin: origin,
    Cookie: cookie,
  });
  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (url.pathname !== "/modalplane_test")
      throw new Error("Integration tests require a separate database named modalplane_test");
    connection = connectDatabase(databaseUrl!);
    await migrate(connection.db, { migrationsFolder: resolve("packages/database/migrations") });
    boss = createBoss(databaseUrl!, { migrate: true, supervise: false });
    await boss.start();
    await ensureQueues(boss);
    // Jobs left by an earlier run would be picked up by this run's worker.
    await boss.deleteQueuedJobs(TASK_QUEUE);
    root = await mkdtemp(join(tmpdir(), "modalplane-integration-"));
    storage = new LocalStorage(root);
    env = envSchema.parse({
      NODE_ENV: "test",
      WEB_ORIGIN: origin,
      BETTER_AUTH_URL: origin,
      BETTER_AUTH_SECRET: "integration-test-secret-not-for-deployment-1234567890",
      ALLOW_SIGN_UP: "true",
      DATABASE_URL: databaseUrl,
      STORAGE_ROOT: root,
      ENABLE_DEMO_ADAPTER: "true",
    });
    dependencies = { db: connection.db, storage, env, boss, adapters };
    app = createApp({
      db: connection.db,
      auth: createAuth(connection.db, env),
      env,
      storage,
      boss,
      catalog: buildCatalog([], true),
    });
    async function signup(name: string) {
      const response = await app.request("/api/auth/sign-up/email", {
        method: "POST",
        headers: headers(""),
        body: JSON.stringify({
          email: `${name}-${randomUUID()}@example.test`,
          name,
          password: "test-password-very-long-123",
        }),
      });
      expect(response.status).toBe(200);
      const data = await response.json();
      userIds.push(data.user.id);
      return {
        id: data.user.id as string,
        cookie: response.headers
          .getSetCookie()
          .map((value) => value.split(";")[0])
          .join("; "),
      };
    }
    const first = await signup("alice");
    alice = first.cookie;
    aliceId = first.id;
    bob = (await signup("bob")).cookie;
  });
  afterAll(async () => {
    await boss?.stop();
    if (connection) {
      await connection.db.delete(quotaDefaults).where(eq(quotaDefaults.id, "default"));
      await connection.db.delete(modelDeployments).where(eq(modelDeployments.id, "int-chat"));
      await connection.db.delete(modelConnections).where(eq(modelConnections.id, "int-conn"));
      if (userIds.length) {
        await connection.db.delete(userQuotas).where(inArray(userQuotas.userId, userIds));
        await connection.db.delete(tasks).where(inArray(tasks.ownerId, userIds));
        await connection.db.delete(assets).where(inArray(assets.ownerId, userIds));
        await connection.db.delete(user).where(inArray(user.id, userIds));
      }
      await connection.pool.end();
    }
    if (root) await rm(root, { recursive: true, force: true });
  });
  const create = (text: string, key = randomUUID()) =>
    app.request("/api/v1/tasks", {
      method: "POST",
      headers: { ...headers(alice), "Idempotency-Key": key },
      body: JSON.stringify({
        operation: "system.echo",
        deploymentId: "demo-echo",
        inputs: [{ slot: "text", type: "text", text }],
        parameters: { delayMs: 0 },
      }),
    });
  const jobsFor = (taskId: string) => boss.findJobs(TASK_QUEUE, { data: { taskId } });
  const job = (taskId: string, retryCount = 0): TaskJob => ({
    id: randomUUID(),
    data: { taskId },
    retryCount,
    retryLimit: 1,
    signal: new AbortController().signal,
  });
  const read = async (taskId: string) =>
    (await connection.db.select().from(tasks).where(eq(tasks.id, taskId)))[0];
  /** Inserts a task for the test-only remote adapter, bypassing the API catalog. */
  async function insertRemoteTask(values: Partial<typeof tasks.$inferInsert> = {}) {
    const id = randomUUID();
    const deploymentSnapshot: Deployment = {
      id: "test-remote",
      name: "Remote test",
      operation: "test.remote",
      model: "fake",
      revision: "1",
      locality: "demo",
      inputs: [{ name: "text", label: "文本", type: "text", required: true, maxChars: 100 }],
      outputs: ["text"],
      supportsCancel: false,
      parameterSchema: {},
      adapter: "test.remote",
      replaySafe: false,
    };
    await connection.db.insert(tasks).values({
      id,
      ownerId: aliceId,
      idempotencyKey: randomUUID(),
      requestHash: "test",
      title: "remote",
      deploymentSnapshot,
      request: {
        operation: "test.remote",
        deploymentId: "test-remote",
        inputs: [{ slot: "text", type: "text", text: "remote" }],
        parameters: {},
      },
      ...values,
    });
    return id;
  }

  it("rejects unauthenticated requests", async () =>
    expect((await app.request("/api/v1/tasks")).status).toBe(401));
  it("rejects a cross-origin cookie-authenticated mutation", async () => {
    const response = await app.request("/api/v1/tasks", {
      method: "POST",
      headers: { ...headers(alice), Origin: "https://other.example" },
      body: "{}",
    });
    expect(response.status).toBe(403);
  });
  it("rejects inputs for a slot the deployment does not have", async () => {
    const response = await app.request("/api/v1/tasks", {
      method: "POST",
      headers: { ...headers(alice), "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        operation: "system.echo",
        deploymentId: "demo-echo",
        inputs: [{ slot: "audio", type: "text", text: "x" }],
        parameters: {},
      }),
    });
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("INPUT_SLOT_UNKNOWN");
  });
  it("enqueues exactly one job with the task and deduplicates a request", async () => {
    const key = randomUUID();
    const firstResponse = await create("same-request", key);
    expect(firstResponse.status).toBe(202);
    const first = await firstResponse.json();
    expect(await jobsFor(first.task.id)).toHaveLength(1);
    const repeat = await create("same-request", key);
    expect(repeat.status).toBe(200);
    expect((await repeat.json()).task.id).toBe(first.task.id);
    expect((await create("changed-request", key)).status).toBe(409);
    expect(await jobsFor(first.task.id)).toHaveLength(1);
    expect(
      (await app.request(`/api/v1/tasks/${first.task.id}`, { headers: headers(bob) })).status,
    ).toBe(404);
  });
  it("rolls the job back with its transaction", async () => {
    const taskId = randomUUID();
    await expect(
      connection.db.transaction(async (tx) => {
        await enqueueTask(boss, tx, taskId, { replaySafe: false });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await jobsFor(taskId)).toHaveLength(0);
  });
  it("uploads a bounded file, verifies MIME and isolates downloads", async () => {
    const bytes = "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n";
    const pending = await app.request("/api/v1/uploads", {
      method: "POST",
      headers: headers(alice),
      body: JSON.stringify({ filename: "source.pdf", byteSize: Buffer.byteLength(bytes) }),
    });
    expect(pending.status).toBe(201);
    const data = await pending.json();
    const uploaded = await app.request(data.uploadUrl, {
      method: "PUT",
      headers: { Origin: origin, Cookie: alice, "Content-Type": "text/html" },
      body: bytes,
    });
    expect(uploaded.status).toBe(200);
    expect((await uploaded.json()).mimeType).toBe("application/pdf");
    expect(
      (await app.request(`/api/v1/assets/${data.asset.id}/download`, { headers: headers(bob) }))
        .status,
    ).toBe(404);
    const own = await app.request(`/api/v1/assets/${data.asset.id}/download`, {
      headers: headers(alice),
    });
    expect(own.status).toBe(200);
    expect(await own.text()).toBe(bytes);
  });
  it("cancels queued work without invoking a provider", async () => {
    const created = await (await create("cancel-me")).json();
    const response = await app.request(`/api/v1/tasks/${created.task.id}/cancel`, {
      method: "POST",
      headers: headers(alice),
    });
    expect((await response.json()).status).toBe("canceled");
  });
  it("persists the remote handle and waiting phase, then a later job resumes it", async () => {
    const taskId = await insertRemoteTask();
    await processTask(job(taskId), dependencies);
    const waiting = await read(taskId);
    expect(waiting).toMatchObject({
      status: "running",
      phase: "waiting_remote",
      remoteHandle: { remoteId: "remote-1" },
      executionToken: null,
    });
    const followUps = await jobsFor(taskId);
    expect(followUps).toHaveLength(1);
    expect(followUps[0].startAfter.getTime()).toBeGreaterThan(Date.now());
    await processTask(job(taskId), dependencies);
    const done = await read(taskId);
    expect(done.status).toBe("succeeded");
    expect(done.result?.outputs[0].preview).toBe("remote result");
    expect(remote.started).toBe(1);
    expect(remote.resumed).toEqual([{ remoteId: "remote-1" }]);
  });
  it("resumes a persisted remote job after a worker crash instead of failing it", async () => {
    const taskId = await insertRemoteTask({
      status: "running",
      phase: "calling_model",
      executionToken: randomUUID(),
      remoteHandle: { remoteId: "remote-2" },
    });
    await processTask(job(taskId, 1), dependencies);
    expect((await read(taskId)).status).toBe("succeeded");
    expect(remote.resumed.at(-1)).toEqual({ remoteId: "remote-2" });
  });
  it("fails a crashed non-replayable execution without a handle as uncertain", async () => {
    const taskId = await insertRemoteTask({
      status: "running",
      phase: "calling_model",
      executionToken: randomUUID(),
    });
    const started = remote.started;
    await processTask(job(taskId, 1), dependencies);
    expect(await read(taskId)).toMatchObject({
      status: "failed",
      errorCode: "PROVIDER_EXECUTION_UNCERTAIN",
    });
    expect(remote.started).toBe(started);
  });
  it("runs echo through a pg-boss worker and persists downloadable output", async () => {
    const created = await (await create("integration-echo")).json();
    const finished = new EventEmitter();
    const processed = once(finished, "processed");
    // Registered after the commit, so the worker can only find the job through pg-boss.
    const workerId = await workTasks(boss, 1, async (delivered) => {
      try {
        await processTask(delivered, dependencies);
      } finally {
        if (delivered.data.taskId === created.task.id) finished.emit("processed");
      }
    });
    try {
      await processed;
      const current = await (
        await app.request(`/api/v1/tasks/${created.task.id}`, { headers: headers(alice) })
      ).json();
      expect(current.status).toBe("succeeded");
      const output = current.result.outputs[0];
      const download = await app.request(`/api/v1/assets/${output.assetId}/download`, {
        headers: headers(alice),
      });
      expect(await download.text()).toContain("integration-echo");
      expect(current.result.warnings.join(" ")).toContain("不调用任何模型");
    } finally {
      await boss.offWork(TASK_QUEUE, { id: workerId });
    }
  });

  it("supports HTTP Range 206 downloads and 416 out-of-range responses", async () => {
    const bytes = "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n";
    const pending = await app.request("/api/v1/uploads", {
      method: "POST",
      headers: headers(alice),
      body: JSON.stringify({ filename: "range.pdf", byteSize: Buffer.byteLength(bytes) }),
    });
    const data = await pending.json();
    await app.request(data.uploadUrl, {
      method: "PUT",
      headers: { Origin: origin, Cookie: alice, "Content-Type": "application/octet-stream" },
      body: bytes,
    });

    const partial = await app.request(`/api/v1/assets/${data.asset.id}/download`, {
      headers: { Cookie: alice, Range: "bytes=0-8" },
    });
    expect(partial.status).toBe(206);
    expect(partial.headers.get("Content-Range")).toBe(`bytes 0-8/${Buffer.byteLength(bytes)}`);
    expect(await partial.text()).toBe(bytes.slice(0, 9));

    const invalidRange = await app.request(`/api/v1/assets/${data.asset.id}/download`, {
      headers: { Cookie: alice, Range: "bytes=9999-10000" },
    });
    expect(invalidRange.status).toBe(416);
  });

  it("enforces admin role, encrypts connection secrets, and merges DB deployments into catalog", async () => {
    const meRes = await app.request("/api/v1/me", { headers: { Cookie: alice } });
    expect(meRes.status).toBe(200);
    expect((await meRes.json()).role).toBe("user");

    expect(
      (await app.request("/api/v1/admin/connections", { headers: { Cookie: alice } })).status,
    ).toBe(403);

    await connection.db.update(user).set({ role: "admin" }).where(eq(user.id, aliceId));

    const putConn = await app.request("/api/v1/admin/connections/int-conn", {
      method: "PUT",
      headers: headers(alice),
      body: JSON.stringify({
        name: "Int Local",
        baseUrl: "http://127.0.0.1:9999/v1",
        locality: "local",
        enabled: true,
        apiKey: "sk-int-secret",
      }),
    });
    expect(putConn.status).toBe(200);
    expect(JSON.stringify(await putConn.json())).not.toContain("sk-int-secret");

    const putDep = await app.request("/api/v1/admin/deployments/int-chat", {
      method: "PUT",
      headers: headers(alice),
      body: JSON.stringify({
        name: "Int Chat",
        adapter: "openai-compatible.chat",
        model: "qwen-plus",
        revision: "1",
        connectionId: "int-conn",
        enabled: true,
      }),
    });
    expect(putDep.status).toBe(200);

    const models = await (await app.request("/api/v1/models", { headers: { Cookie: bob } })).json();
    const serializedModels = JSON.stringify(models);
    expect(serializedModels).toContain("int-chat");
    expect(serializedModels).not.toContain("sk-int-secret");
    expect(serializedModels).not.toContain("9999");

    expect(
      (
        await app.request("/api/v1/admin/deployments/int-chat", {
          method: "DELETE",
          headers: headers(alice),
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await app.request("/api/v1/admin/connections/int-conn", {
          method: "DELETE",
          headers: headers(alice),
        })
      ).status,
    ).toBe(204);
  });

  it("exposes cross-user admin console endpoints while keeping personal endpoints isolated", async () => {
    const bobId = userIds[1];
    const bobPdf = "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n";
    const uploadSlot = await app.request("/api/v1/uploads", {
      method: "POST",
      headers: headers(bob),
      body: JSON.stringify({ filename: "bob-private.pdf", byteSize: Buffer.byteLength(bobPdf) }),
    });
    expect(uploadSlot.status).toBe(201);
    const { asset: bobAsset, uploadUrl } = (await uploadSlot.json()) as {
      asset: { id: string };
      uploadUrl: string;
    };
    const putBody = await app.request(uploadUrl, {
      method: "PUT",
      headers: { Origin: origin, Cookie: bob, "Content-Type": "application/octet-stream" },
      body: bobPdf,
    });
    expect(putBody.status).toBe(200);

    const bobTaskRes = await app.request("/api/v1/tasks", {
      method: "POST",
      headers: { ...headers(bob), "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        operation: "system.echo",
        deploymentId: "demo-echo",
        inputs: [{ slot: "text", type: "text", text: "bob private task" }],
        parameters: { delayMs: 0 },
      }),
    });
    expect(bobTaskRes.status).toBe(202);
    const bobTaskId = ((await bobTaskRes.json()) as { task: { id: string } }).task.id;

    // Regular user cannot reach admin console endpoints.
    expect((await app.request("/api/v1/admin/overview", { headers: { Cookie: bob } })).status).toBe(
      403,
    );
    expect((await app.request("/api/v1/admin/tasks", { headers: { Cookie: bob } })).status).toBe(
      403,
    );
    expect((await app.request("/api/v1/admin/assets", { headers: { Cookie: bob } })).status).toBe(
      403,
    );
    expect((await app.request("/api/v1/admin/users", { headers: { Cookie: bob } })).status).toBe(
      403,
    );

    // Admin Bearer API key also cannot reach admin console endpoints.
    const adminKeyRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: headers(alice),
      body: JSON.stringify({ name: "Admin Console Denied Key" }),
    });
    expect(adminKeyRes.status).toBe(201);
    const adminKey = (await adminKeyRes.json()) as { id: string; key: string };
    expect(
      (
        await app.request("/api/v1/admin/overview", {
          headers: { Authorization: `Bearer ${adminKey.key}` },
        })
      ).status,
    ).toBe(403);
    await app.request(`/api/v1/api-keys/${adminKey.id}`, {
      method: "DELETE",
      headers: headers(alice),
    });

    // Personal endpoints remain strictly isolated even for admins.
    const personalTasks = (await (
      await app.request("/api/v1/tasks?limit=100", { headers: { Cookie: alice } })
    ).json()) as { items: Array<{ id: string }> };
    expect(personalTasks.items.some((t) => t.id === bobTaskId)).toBe(false);
    const personalAssets = (await (
      await app.request("/api/v1/assets?limit=100", { headers: { Cookie: alice } })
    ).json()) as { items: Array<{ id: string }> };
    expect(personalAssets.items.some((a) => a.id === bobAsset.id)).toBe(false);

    // Admin session can inspect overview, users, tasks (detail + events), and assets (Range).
    const overview = (await (
      await app.request("/api/v1/admin/overview", { headers: { Cookie: alice } })
    ).json()) as { userCount: number; totalTasks: number; assetCount: number };
    expect(overview.userCount).toBeGreaterThanOrEqual(2);
    expect(overview.totalTasks).toBeGreaterThanOrEqual(1);
    expect(overview.assetCount).toBeGreaterThanOrEqual(1);

    const adminUsers = (await (
      await app.request("/api/v1/admin/users?limit=100", { headers: { Cookie: alice } })
    ).json()) as {
      items: Array<{ id: string; stats: { totalTasks: number; assetCount: number } }>;
    };
    const bobEntry = adminUsers.items.find((u) => u.id === bobId);
    expect(bobEntry).toBeDefined();
    expect(bobEntry?.stats.totalTasks).toBeGreaterThanOrEqual(1);
    expect(bobEntry?.stats.assetCount).toBeGreaterThanOrEqual(1);

    const adminTasks = (await (
      await app.request(`/api/v1/admin/tasks?ownerId=${encodeURIComponent(bobId)}`, {
        headers: { Cookie: alice },
      })
    ).json()) as { items: Array<{ id: string; owner: { id: string } }> };
    expect(adminTasks.items.some((t) => t.id === bobTaskId && t.owner.id === bobId)).toBe(true);

    const adminTaskDetail = await app.request(`/api/v1/admin/tasks/${bobTaskId}`, {
      headers: { Cookie: alice },
    });
    expect(adminTaskDetail.status).toBe(200);
    expect(((await adminTaskDetail.json()) as { owner: { id: string } }).owner.id).toBe(bobId);

    const adminEvents = await app.request(`/api/v1/admin/tasks/${bobTaskId}/events`, {
      headers: { Cookie: alice },
    });
    expect(adminEvents.status).toBe(200);
    expect(((await adminEvents.json()) as { items: unknown[] }).items.length).toBeGreaterThan(0);

    const adminAssets = (await (
      await app.request(`/api/v1/admin/assets?ownerId=${encodeURIComponent(bobId)}`, {
        headers: { Cookie: alice },
      })
    ).json()) as { items: Array<{ id: string; owner: { id: string } }> };
    expect(adminAssets.items.some((a) => a.id === bobAsset.id && a.owner.id === bobId)).toBe(true);

    const rangeDl = await app.request(`/api/v1/admin/assets/${bobAsset.id}/download`, {
      headers: { Cookie: alice, Range: "bytes=0-3" },
    });
    expect(rangeDl.status).toBe(206);
    expect(await rangeDl.text()).toBe("%PDF");

    // Admin can cancel and then delete another user's task, and delete unreferenced assets.
    const cancelRes = await app.request(`/api/v1/admin/tasks/${bobTaskId}/cancel`, {
      method: "POST",
      headers: headers(alice),
    });
    expect(cancelRes.status).toBe(200);
    expect(((await cancelRes.json()) as { status: string }).status).toBe("canceled");

    expect(
      (
        await app.request(`/api/v1/admin/tasks/${bobTaskId}`, {
          method: "DELETE",
          headers: headers(alice),
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await app.request(`/api/v1/admin/assets/${bobAsset.id}`, {
          method: "DELETE",
          headers: headers(alice),
        })
      ).status,
    ).toBe(204);

    // Self-demotion is blocked; promoting and demoting another user works.
    const selfDemote = await app.request(`/api/v1/admin/users/${aliceId}/role`, {
      method: "PUT",
      headers: headers(alice),
      body: JSON.stringify({ role: "user" }),
    });
    expect(selfDemote.status).toBe(409);

    const promoteBob = await app.request(`/api/v1/admin/users/${bobId}/role`, {
      method: "PUT",
      headers: headers(alice),
      body: JSON.stringify({ role: "admin" }),
    });
    expect(promoteBob.status).toBe(200);
    expect(((await promoteBob.json()) as { role: string }).role).toBe("admin");

    const demoteBob = await app.request(`/api/v1/admin/users/${bobId}/role`, {
      method: "PUT",
      headers: headers(alice),
      body: JSON.stringify({ role: "user" }),
    });
    expect(demoteBob.status).toBe(200);
    expect(((await demoteBob.json()) as { role: string }).role).toBe("user");
  });

  it("allows deleting terminal tasks while protecting active tasks", async () => {
    const created = await (await create("to-delete")).json();
    expect(
      (
        await app.request(`/api/v1/tasks/${created.task.id}`, {
          method: "DELETE",
          headers: headers(alice),
        })
      ).status,
    ).toBe(409);
    await app.request(`/api/v1/tasks/${created.task.id}/cancel`, {
      method: "POST",
      headers: headers(alice),
    });
    expect(
      (
        await app.request(`/api/v1/tasks/${created.task.id}`, {
          method: "DELETE",
          headers: headers(alice),
        })
      ).status,
    ).toBe(204);
    expect(
      (await app.request(`/api/v1/tasks/${created.task.id}`, { headers: { Cookie: alice } }))
        .status,
    ).toBe(404);
  });

  it("serves bilingual OpenAPI JSON and Scalar API reference docs", async () => {
    const openapiZh = await app.request("/api/openapi?lang=zh");
    expect(openapiZh.status).toBe(200);
    const zhDoc = (await openapiZh.json()) as {
      openapi: string;
      paths: Record<string, unknown>;
    };
    expect(zhDoc.openapi).toBe("3.1.0");
    expect(zhDoc.paths).toHaveProperty("/api/v1/tasks");

    const docsRes = await app.request("/docs?lang=en");
    expect(docsRes.status).toBe(200);
    const docsHtml = await docsRes.text();
    expect(docsHtml).toContain("Scalar.createApiReference");
    expect(docsHtml).toContain("/api/openapi?lang=en");
  });

  it("creates, authenticates with Bearer token, enforces boundaries, and revokes API keys", async () => {
    // API key endpoint requires a web session (admin or normal user)
    expect((await app.request("/api/v1/api-keys")).status).toBe(401);

    const createKeyRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: headers(alice),
      body: JSON.stringify({ name: "Integration CLI Key" }),
    });
    expect(createKeyRes.status).toBe(201);
    const createdKey = (await createKeyRes.json()) as {
      id: string;
      key: string;
      start: string | null;
    };
    expect(createdKey.key.startsWith("mp_")).toBe(true);

    // Listing must never return the plaintext secret or stored hash
    const listRes = await app.request("/api/v1/api-keys", {
      headers: { Cookie: alice },
    });
    expect(listRes.status).toBe(200);
    const listText = await listRes.text();
    expect(listText).toContain("Integration CLI Key");
    expect(listText).not.toContain(createdKey.key);

    const bearerHeaders = { Authorization: `Bearer ${createdKey.key}` };

    // Bearer token accesses /api/v1/models and mutations without requiring Origin header
    expect((await app.request("/api/v1/models", { headers: bearerHeaders })).status).toBe(200);

    const pdfBytes = "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n";
    const up = await app.request("/api/v1/uploads", {
      method: "POST",
      headers: { ...bearerHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "bearer-source.pdf",
        byteSize: Buffer.byteLength(pdfBytes),
      }),
    });
    expect(up.status).toBe(201);
    const upBody = (await up.json()) as { asset: { id: string }; uploadUrl: string };

    const putContent = await app.request(upBody.uploadUrl, {
      method: "PUT",
      headers: { ...bearerHeaders, "Content-Type": "application/octet-stream" },
      body: pdfBytes,
    });
    expect(putContent.status).toBe(200);
    expect(
      (await app.request(`/api/v1/assets/${upBody.asset.id}/download`, { headers: bearerHeaders }))
        .status,
    ).toBe(200);

    const taskRes = await app.request("/api/v1/tasks", {
      method: "POST",
      headers: {
        ...bearerHeaders,
        "Content-Type": "application/json",
        "Idempotency-Key": `bearer_key_${randomUUID()}`,
      },
      body: JSON.stringify({
        operation: "system.echo",
        deploymentId: "demo-echo",
        inputs: [{ slot: "text", type: "text", text: "from api key" }],
        parameters: { delayMs: 0 },
      }),
    });
    expect(taskRes.status).toBe(202);
    const taskBody = (await taskRes.json()) as { task: { id: string } };
    expect(
      (await app.request(`/api/v1/tasks/${taskBody.task.id}`, { headers: bearerHeaders })).status,
    ).toBe(200);

    // Boundary checks: API key cannot manage keys or call admin routes (even for admin user Alice)
    expect((await app.request("/api/v1/api-keys", { headers: bearerHeaders })).status).toBe(403);
    expect(
      (
        await app.request("/api/v1/admin/connections", {
          headers: bearerHeaders,
        })
      ).status,
    ).toBe(403);

    // Revoke via session -> Bearer token immediately stops working
    const delRes = await app.request(`/api/v1/api-keys/${createdKey.id}`, {
      method: "DELETE",
      headers: headers(alice),
    });
    expect(delRes.status).toBe(204);
    expect((await app.request("/api/v1/models", { headers: bearerHeaders })).status).toBe(401);
  });

  it("serves Streamable HTTP MCP server with Bearer auth, tools, resources, and owner isolation", async () => {
    const { MCP_TOOL_NAMES } = await import("../../apps/api/src/mcp.ts");

    const createKey = async (cookie: string, name: string) => {
      const res = await app.request("/api/v1/api-keys", {
        method: "POST",
        headers: headers(cookie),
        body: JSON.stringify({ name }),
      });
      expect(res.status).toBe(201);
      return (await res.json()) as { id: string; key: string };
    };

    const aliceKey = await createKey(alice, "Alice MCP Key");
    const bobKey = await createKey(bob, "Bob MCP Key");

    const initBody = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "modalplane-test", version: "1.0.0" },
      },
    };

    // Unauthenticated & cookie-only requests must be rejected with 401 + WWW-Authenticate
    const unauthRes = await app.request("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(initBody),
    });
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("www-authenticate")).toContain("Bearer");

    const cookieOnlyRes = await app.request("/mcp", {
      method: "POST",
      headers: headers(alice),
      body: JSON.stringify(initBody),
    });
    expect(cookieOnlyRes.status).toBe(401);
    expect(cookieOnlyRes.headers.get("www-authenticate")).toContain("Bearer");

    const invalidBearerRes = await app.request("/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer mp_invalid_token_value",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(initBody),
    });
    expect(invalidBearerRes.status).toBe(401);

    const mcpRpc = async (
      token: string,
      method: string,
      params?: Record<string, unknown>,
      id = Math.floor(Math.random() * 100_000) + 1,
    ) => {
      const res = await app.request("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        jsonrpc: string;
        id: number;
        result?: Record<string, unknown>;
        error?: Record<string, unknown>;
      };
    };

    // Initialize works even without text/event-stream Accept header (normalized server-side)
    const compatInit = await app.request("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${aliceKey.key}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(initBody),
    });
    expect(compatInit.status).toBe(200);
    const compatJson = (await compatInit.json()) as { result?: { serverInfo?: { name: string } } };
    expect(compatJson.result?.serverInfo?.name).toBe("ModalPlane");

    // tools/list returns all 11 multimodal tools and zero admin/api-key tools
    const listTools = await mcpRpc(aliceKey.key, "tools/list", {});
    const toolNames = ((listTools.result?.tools as Array<{ name: string }>) ?? []).map(
      (tool) => tool.name,
    );
    expect(toolNames.sort()).toEqual([...MCP_TOOL_NAMES].sort());
    expect(toolNames.some((n) => n.includes("admin") || n.includes("api_key"))).toBe(false);

    // resources/list and resources/read return live models + account quotas
    const listResources = await mcpRpc(aliceKey.key, "resources/list", {});
    const resourceUris = ((listResources.result?.resources as Array<{ uri: string }>) ?? []).map(
      (r) => r.uri,
    );
    expect(resourceUris).toContain("modalplane://models");
    expect(resourceUris).toContain("modalplane://account");

    const readModelsResource = await mcpRpc(aliceKey.key, "resources/read", {
      uri: "modalplane://models",
    });
    const modelContents =
      (readModelsResource.result?.contents as Array<{ text: string }> | undefined)?.[0]?.text ?? "";
    expect(JSON.parse(modelContents).items.some((m: { id: string }) => m.id === "demo-echo")).toBe(
      true,
    );

    const readAccountResource = await mcpRpc(aliceKey.key, "resources/read", {
      uri: "modalplane://account",
    });
    const accountText =
      (readAccountResource.result?.contents as Array<{ text: string }> | undefined)?.[0]?.text ??
      "";
    expect(JSON.parse(accountText).id).toBe(aliceId);

    const callTool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
      const rpc = await mcpRpc(token, "tools/call", { name, arguments: args });
      const result = rpc.result as {
        isError?: boolean;
        content: Array<{ type: string; text?: string }>;
      };
      return result;
    };

    const acct = await callTool(aliceKey.key, "get_account_info");
    expect(acct.isError).not.toBe(true);
    expect(JSON.parse(acct.content[0].text!).id).toBe(aliceId);

    const modelsTool = await callTool(aliceKey.key, "list_models", { operation: "system.echo" });
    expect(modelsTool.isError).not.toBe(true);
    expect(JSON.parse(modelsTool.content[0].text!).items).toHaveLength(1);

    // upload_asset (PDF via base64 + Markdown via UTF-8 textContent)
    const pdfPayload = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n").toString(
      "base64",
    );
    const upPdf = await callTool(aliceKey.key, "upload_asset", {
      filename: "mcp-doc.pdf",
      contentBase64: pdfPayload,
    });
    expect(upPdf.isError).not.toBe(true);
    const pdfAsset = JSON.parse(upPdf.content[0].text!).asset as { id: string; mimeType: string };
    expect(pdfAsset.mimeType).toBe("application/pdf");

    const upText = await callTool(aliceKey.key, "upload_asset", {
      filename: "notes.md",
      textContent: "# ModalPlane MCP\nHello UTF-8",
    });
    expect(upText.isError).not.toBe(true);
    const textAsset = JSON.parse(upText.content[0].text!).asset as { id: string; mimeType: string };
    expect(textAsset.mimeType).toBe("text/markdown");

    const listedAssets = await callTool(aliceKey.key, "list_assets", { q: "notes.md" });
    expect(JSON.parse(listedAssets.content[0].text!).items[0].id).toBe(textAsset.id);

    const readTextAsset = await callTool(aliceKey.key, "read_asset", { assetId: textAsset.id });
    const parsedTextRead = JSON.parse(readTextAsset.content[0].text!);
    expect(parsedTextRead.content).toBe("# ModalPlane MCP\nHello UTF-8");
    expect(parsedTextRead.truncated).toBe(false);

    const readPdfAsset = await callTool(aliceKey.key, "read_asset", { assetId: pdfAsset.id });
    const parsedPdfRead = JSON.parse(readPdfAsset.content[0].text!);
    expect(parsedPdfRead.downloadPath).toBe(`/api/v1/assets/${pdfAsset.id}/download`);
    expect(parsedPdfRead.presignedDownloadUrl).toContain("?token=");

    // Out-of-band presigned upload & download workflow
    const slotRes = await callTool(aliceKey.key, "create_upload_slot", {
      filename: "oob-presigned.pdf",
      byteSize: Buffer.byteLength("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n"),
    });
    expect(slotRes.isError).not.toBe(true);
    const slotData = JSON.parse(slotRes.content[0].text!) as {
      asset: { id: string; status: string };
      presignedUploadUrl: string;
    };
    expect(slotData.asset.status).toBe("pending");
    const uploadTokenPath = `${new URL(slotData.presignedUploadUrl).pathname}${new URL(slotData.presignedUploadUrl).search}`;
    const oobPdfBytes = "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n";

    // Upload token cannot be abused on download or other /api/v1 endpoints
    expect(
      (
        await app.request(
          `/api/v1/assets/${slotData.asset.id}/download${new URL(slotData.presignedUploadUrl).search}`,
        )
      ).status,
    ).toBe(401);
    expect(
      (await app.request(`/api/v1/tasks${new URL(slotData.presignedUploadUrl).search}`)).status,
    ).toBe(401);

    // Unauthenticated HTTP PUT with presigned upload URL succeeds and finalizes asset
    const oobPut = await app.request(uploadTokenPath, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: oobPdfBytes,
    });
    expect(oobPut.status).toBe(200);
    expect(((await oobPut.json()) as { status: string }).status).toBe("ready");

    // Replaying the same presigned upload URL fails with 409 (single-use)
    const oobReplay = await app.request(uploadTokenPath, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: oobPdfBytes,
    });
    expect(oobReplay.status).toBe(409);

    // Presigned download URL from read_asset works without Authorization header + supports Range
    const readOob = await callTool(aliceKey.key, "read_asset", { assetId: slotData.asset.id });
    const oobMeta = JSON.parse(readOob.content[0].text!) as { presignedDownloadUrl: string };
    const dlUrl = new URL(oobMeta.presignedDownloadUrl);
    const dlPath = `${dlUrl.pathname}${dlUrl.search}`;

    // Download token cannot be abused on upload or /api/v1/tasks
    expect(
      (
        await app.request(`/api/v1/uploads/${slotData.asset.id}/content${dlUrl.search}`, {
          method: "PUT",
        })
      ).status,
    ).toBe(401);
    expect((await app.request(`/api/v1/tasks${dlUrl.search}`)).status).toBe(401);

    const oobGet = await app.request(dlPath);
    expect(oobGet.status).toBe(200);
    expect(await oobGet.text()).toBe(oobPdfBytes);

    const oobRange = await app.request(dlPath, { headers: { Range: "bytes=0-3" } });
    expect(oobRange.status).toBe(206);
    expect(await oobRange.text()).toBe("%PDF");

    // Clean up out-of-band asset
    const delOob = await callTool(aliceKey.key, "delete_asset", { assetId: slotData.asset.id });
    expect(delOob.isError).not.toBe(true);

    // submit_task + worker processing + get_task(includeEvents)
    const submitted = await callTool(aliceKey.key, "submit_task", {
      operation: "system.echo",
      deploymentId: "demo-echo",
      inputs: [{ slot: "text", type: "text", text: "mcp echo payload" }],
      parameters: { delayMs: 0 },
    });
    expect(submitted.isError).not.toBe(true);
    const submittedTask = JSON.parse(submitted.content[0].text!).task as { id: string };

    await processTask(job(submittedTask.id), dependencies);

    const taskDetail = await callTool(aliceKey.key, "get_task", {
      taskId: submittedTask.id,
      includeEvents: true,
    });
    expect(taskDetail.isError).not.toBe(true);
    const taskDetailBody = JSON.parse(taskDetail.content[0].text!);
    expect(taskDetailBody.task.status).toBe("succeeded");
    expect(taskDetailBody.events.length).toBeGreaterThanOrEqual(2);

    const listedTasks = await callTool(aliceKey.key, "list_tasks", { status: "succeeded" });
    expect(
      JSON.parse(listedTasks.content[0].text!).items.some(
        (item: { id: string }) => item.id === submittedTask.id,
      ),
    ).toBe(true);

    // Cross-user isolation: Bob's Bearer key cannot access Alice's assets or tasks
    const bobReadAsset = await callTool(bobKey.key, "read_asset", { assetId: textAsset.id });
    expect(bobReadAsset.isError).toBe(true);
    expect(bobReadAsset.content[0].text).toContain("ASSET_NOT_FOUND");

    const bobDeleteAsset = await callTool(bobKey.key, "delete_asset", { assetId: textAsset.id });
    expect(bobDeleteAsset.isError).toBe(true);
    expect(bobDeleteAsset.content[0].text).toContain("ASSET_NOT_FOUND");

    const bobGetTask = await callTool(bobKey.key, "get_task", { taskId: submittedTask.id });
    expect(bobGetTask.isError).toBe(true);
    expect(bobGetTask.content[0].text).toContain("TASK_NOT_FOUND");

    // Submit a queued task -> cancel_task -> delete_task; and delete_asset cleanup
    const queuedTaskRes = await callTool(aliceKey.key, "submit_task", {
      operation: "system.echo",
      deploymentId: "demo-echo",
      inputs: [{ slot: "text", type: "text", text: "to cancel via mcp" }],
      parameters: { delayMs: 0 },
    });
    const queuedTaskId = (JSON.parse(queuedTaskRes.content[0].text!).task as { id: string }).id;

    const canceledRes = await callTool(aliceKey.key, "cancel_task", { taskId: queuedTaskId });
    expect(canceledRes.isError).not.toBe(true);
    expect(JSON.parse(canceledRes.content[0].text!).task.status).toBe("canceled");

    const deletedTaskRes = await callTool(aliceKey.key, "delete_task", { taskId: queuedTaskId });
    expect(deletedTaskRes.isError).not.toBe(true);
    expect(JSON.parse(deletedTaskRes.content[0].text!).deleted).toBe(true);

    const deletedAssetRes = await callTool(aliceKey.key, "delete_asset", { assetId: pdfAsset.id });
    expect(deletedAssetRes.isError).not.toBe(true);
    expect(JSON.parse(deletedAssetRes.content[0].text!).deleted).toBe(true);

    // Clean up keys created in this test
    for (const keyId of [aliceKey.id, bobKey.id]) {
      const cookie = keyId === aliceKey.id ? alice : bob;
      await app.request(`/api/v1/api-keys/${keyId}`, {
        method: "DELETE",
        headers: headers(cookie),
      });
    }
  });

  it("enforces admin-managed global default and per-user quotas including unlimited", async () => {
    const bobMeBefore = await (await app.request("/api/v1/me", { headers: headers(bob) })).json();
    const bobId = bobMeBefore.id as string;

    // Ensure Alice is admin for the test
    await connection.db.update(user).set({ role: "admin" }).where(eq(user.id, aliceId));
    const createdTaskIds: string[] = [];
    const createdAssetIds: string[] = [];

    try {
      const defaultsBefore = await app.request("/api/v1/admin/quotas/defaults", {
        headers: headers(alice),
      });
      expect(defaultsBefore.status).toBe(200);
      expect(await defaultsBefore.json()).toMatchObject({
        overrides: {
          maxActiveTasks: null,
          maxAssets: null,
          maxStorageBytes: null,
          maxUploadBytes: null,
        },
        effective: {
          maxActiveTasks: env.MAX_ACTIVE_TASKS_PER_USER,
          maxAssets: env.MAX_ASSETS_PER_USER,
          maxStorageBytes: env.MAX_STORAGE_BYTES_PER_USER,
          maxUploadBytes: env.MAX_UPLOAD_BYTES,
        },
      });

      // Set tight per-user quota on Bob
      const tightRes = await app.request(
        `/api/v1/admin/users/${encodeURIComponent(bobId)}/quotas`,
        {
          method: "PUT",
          headers: headers(alice),
          body: JSON.stringify({
            maxActiveTasks: 1,
            maxAssets: 1,
            maxStorageBytes: 1024,
            maxUploadBytes: 32,
          }),
        },
      );
      expect(tightRes.status).toBe(200);
      expect(await tightRes.json()).toMatchObject({
        userId: bobId,
        quotas: {
          overrides: {
            maxActiveTasks: 1,
            maxAssets: 1,
            maxStorageBytes: 1024,
            maxUploadBytes: 32,
          },
          effective: {
            maxActiveTasks: 1,
            maxAssets: 1,
            maxStorageBytes: 1024,
            maxUploadBytes: 32,
          },
        },
      });

      const bobUsersList = await (
        await app.request("/api/v1/admin/users?limit=50", { headers: headers(alice) })
      ).json();
      const bobRow = bobUsersList.items.find((item: { id: string }) => item.id === bobId);
      expect(bobRow.quotas.effective).toEqual({
        maxActiveTasks: 1,
        maxAssets: 1,
        maxStorageBytes: 1024,
        maxUploadBytes: 32,
      });

      // 1st task succeeds; 2nd active task blocked by maxActiveTasks=1
      const t1 = await app.request("/api/v1/tasks", {
        method: "POST",
        headers: { ...headers(bob), "Idempotency-Key": `quota-t1-${randomUUID()}` },
        body: JSON.stringify({
          operation: "system.echo",
          deploymentId: "demo-echo",
          inputs: [{ slot: "text", type: "text", text: "first task" }],
          parameters: { delayMs: 0 },
        }),
      });
      expect(t1.status).toBe(202);
      const task1Id = (await t1.json()).task.id as string;
      createdTaskIds.push(task1Id);

      const t2Blocked = await app.request("/api/v1/tasks", {
        method: "POST",
        headers: { ...headers(bob), "Idempotency-Key": `quota-t2-${randomUUID()}` },
        body: JSON.stringify({
          operation: "system.echo",
          deploymentId: "demo-echo",
          inputs: [{ slot: "text", type: "text", text: "second task" }],
          parameters: { delayMs: 0 },
        }),
      });
      expect(t2Blocked.status).toBe(429);
      expect((await t2Blocked.json()).error.code).toBe("ACTIVE_TASK_LIMIT");

      // Oversized upload blocked by maxUploadBytes=32
      const bigUpload = await app.request("/api/v1/uploads", {
        method: "POST",
        headers: headers(bob),
        body: JSON.stringify({ filename: "big.txt", byteSize: 64 }),
      });
      expect(bigUpload.status).toBe(413);
      expect((await bigUpload.json()).error.code).toBe("UPLOAD_TOO_LARGE");

      // 1st small upload succeeds; 2nd upload blocked by maxAssets=1
      const tinyPdf = "%PDF-1.4\n%%EOF\n";
      const smallUpload1 = await app.request("/api/v1/uploads", {
        method: "POST",
        headers: headers(bob),
        body: JSON.stringify({ filename: "small1.pdf", byteSize: tinyPdf.length }),
      });
      expect(smallUpload1.status).toBe(201);
      const small1 = await smallUpload1.json();
      createdAssetIds.push(small1.asset.id);
      const putSmall1 = await app.request(small1.uploadUrl, {
        method: "PUT",
        headers: { Origin: origin, Cookie: bob, "Content-Type": "application/octet-stream" },
        body: tinyPdf,
      });
      expect(putSmall1.status).toBe(200);

      const smallUpload2Blocked = await app.request("/api/v1/uploads", {
        method: "POST",
        headers: headers(bob),
        body: JSON.stringify({ filename: "small2.pdf", byteSize: tinyPdf.length }),
      });
      expect(smallUpload2Blocked.status).toBe(429);
      expect((await smallUpload2Blocked.json()).error.code).toBe("ASSET_QUOTA_EXCEEDED");

      // Worker output streaming enforces maxUploadBytes=32
      await expect(processTask(job(task1Id, 0), dependencies)).rejects.toThrow(
        "PROVIDER_OUTPUT_TOO_LARGE",
      );

      // Raise maxUploadBytes to 1024 while keeping maxAssets=1; Worker commit hits ASSET_QUOTA_EXCEEDED
      const assetQuotaRes = await app.request(
        `/api/v1/admin/users/${encodeURIComponent(bobId)}/quotas`,
        {
          method: "PUT",
          headers: headers(alice),
          body: JSON.stringify({
            maxActiveTasks: 1,
            maxAssets: 1,
            maxStorageBytes: 1024,
            maxUploadBytes: 1024,
          }),
        },
      );
      expect(assetQuotaRes.status).toBe(200);
      await processTask(job(task1Id, 1), dependencies);
      const [failedTask] = await connection.db.select().from(tasks).where(eq(tasks.id, task1Id));
      expect(failedTask.status).toBe("failed");
      expect(failedTask.errorCode).toBe("ASSET_QUOTA_EXCEEDED");

      // Upgrade Bob to unlimited across all 4 dimensions
      const unlimitedRes = await app.request(
        `/api/v1/admin/users/${encodeURIComponent(bobId)}/quotas`,
        {
          method: "PUT",
          headers: headers(alice),
          body: JSON.stringify({
            maxActiveTasks: "unlimited",
            maxAssets: "unlimited",
            maxStorageBytes: "unlimited",
            maxUploadBytes: "unlimited",
          }),
        },
      );
      expect(unlimitedRes.status).toBe(200);
      const bobMeUnlimited = await (
        await app.request("/api/v1/me", { headers: headers(bob) })
      ).json();
      expect(bobMeUnlimited.quotas).toMatchObject({
        maxActiveTasks: null,
        maxAssets: null,
        maxStorageBytes: null,
        maxUploadBytes: null,
      });

      // Now Bob can upload more assets and run tasks with Worker output commit
      const smallUpload2 = await app.request("/api/v1/uploads", {
        method: "POST",
        headers: headers(bob),
        body: JSON.stringify({ filename: "small2.txt", byteSize: 8 }),
      });
      expect(smallUpload2.status).toBe(201);
      createdAssetIds.push((await smallUpload2.json()).asset.id);

      const t3 = await app.request("/api/v1/tasks", {
        method: "POST",
        headers: { ...headers(bob), "Idempotency-Key": `quota-t3-${randomUUID()}` },
        body: JSON.stringify({
          operation: "system.echo",
          deploymentId: "demo-echo",
          inputs: [{ slot: "text", type: "text", text: "unlimited task" }],
          parameters: { delayMs: 0 },
        }),
      });
      expect(t3.status).toBe(202);
      const task3Id = (await t3.json()).task.id as string;
      createdTaskIds.push(task3Id);
      await processTask(job(task3Id), dependencies);
      const [succeededTask] = await connection.db.select().from(tasks).where(eq(tasks.id, task3Id));
      expect(succeededTask.status).toBe("succeeded");
      for (const out of succeededTask.result?.outputs ?? []) {
        createdAssetIds.push(out.assetId);
      }

      // Reset Bob's overrides to inherit global defaults (set global default to unlimited assets & tasks)
      const globalSet = await app.request("/api/v1/admin/quotas/defaults", {
        method: "PUT",
        headers: headers(alice),
        body: JSON.stringify({
          maxActiveTasks: "unlimited",
          maxAssets: "unlimited",
          maxStorageBytes: null,
          maxUploadBytes: null,
        }),
      });
      expect(globalSet.status).toBe(200);
      await app.request(`/api/v1/admin/users/${encodeURIComponent(bobId)}/quotas`, {
        method: "PUT",
        headers: headers(alice),
        body: JSON.stringify({
          maxActiveTasks: null,
          maxAssets: null,
          maxStorageBytes: null,
          maxUploadBytes: null,
        }),
      });
      const bobInherited = await (
        await app.request("/api/v1/me", { headers: headers(bob) })
      ).json();
      expect(bobInherited.quotas).toMatchObject({
        maxActiveTasks: null,
        maxAssets: null,
        maxStorageBytes: env.MAX_STORAGE_BYTES_PER_USER,
        maxUploadBytes: env.MAX_UPLOAD_BYTES,
      });

      // Reset global defaults back to env defaults
      const globalReset = await app.request("/api/v1/admin/quotas/defaults", {
        method: "PUT",
        headers: headers(alice),
        body: JSON.stringify({
          maxActiveTasks: null,
          maxAssets: null,
          maxStorageBytes: null,
          maxUploadBytes: null,
        }),
      });
      expect(globalReset.status).toBe(200);
      const bobEnv = await (await app.request("/api/v1/me", { headers: headers(bob) })).json();
      expect(bobEnv.quotas).toMatchObject({
        maxActiveTasks: env.MAX_ACTIVE_TASKS_PER_USER,
        maxAssets: env.MAX_ASSETS_PER_USER,
        maxStorageBytes: env.MAX_STORAGE_BYTES_PER_USER,
        maxUploadBytes: env.MAX_UPLOAD_BYTES,
      });
    } finally {
      await connection.db.delete(quotaDefaults).where(eq(quotaDefaults.id, "default"));
      await connection.db.delete(userQuotas).where(eq(userQuotas.userId, bobId));
      if (createdTaskIds.length) {
        await connection.db.delete(tasks).where(inArray(tasks.id, createdTaskIds));
      }
      if (createdAssetIds.length) {
        await connection.db.delete(assets).where(inArray(assets.id, createdAssetIds));
      }
    }
  });
});
