import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { eq, inArray } from "drizzle-orm";
import { Queue, Worker } from "bullmq";
import { connectDatabase } from "@modalplane/database";
import { user, tasks, assets, outbox } from "@modalplane/database/schema";
import { envSchema } from "@modalplane/runtime/config";
import { redisConnection } from "@modalplane/runtime/queue";
import { buildCatalog } from "@modalplane/runtime/catalog";
import { LocalStorage } from "@modalplane/storage";
import { createApp } from "../../apps/api/src/app.ts";
import { createAuth } from "../../apps/api/src/auth.ts";
import { dispatchOutbox } from "../../apps/worker/src/dispatch.ts";
import { processTask } from "../../apps/worker/src/process-task.ts";
const databaseUrl = process.env.INTEGRATION_DATABASE_URL;
const redisUrl = process.env.INTEGRATION_REDIS_URL;

describe.skipIf(!databaseUrl)("PostgreSQL-backed authenticated API", () => {
  let connection: ReturnType<typeof connectDatabase>;
  let app: ReturnType<typeof createApp>;
  let storage: LocalStorage;
  let env: ReturnType<typeof envSchema.parse>;
  let root = ""; let alice = ""; let bob = "";
  const userIds: string[] = [];
  const origin = "http://localhost:5173";
  const headers = (cookie: string) => ({ "Content-Type": "application/json", Origin: origin, Cookie: cookie });
  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (url.pathname !== "/modalplane_test") throw new Error("Integration tests require a separate database named modalplane_test");
    connection = connectDatabase(databaseUrl!);
    await migrate(connection.db, { migrationsFolder: resolve("packages/database/migrations") });
    root = await mkdtemp(join(tmpdir(), "modalplane-integration-"));
    storage = new LocalStorage(root);
    env = envSchema.parse({ NODE_ENV: "test", WEB_ORIGIN: origin, BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: "integration-test-secret-not-for-deployment-1234567890", ALLOW_SIGN_UP: "true", DATABASE_URL: databaseUrl, REDIS_URL: redisUrl ?? "redis://localhost:6379/15", STORAGE_ROOT: root, ENABLE_DEMO_ADAPTER: "true" });
    app = createApp({ db: connection.db, auth: createAuth(connection.db, env), env, storage, catalog: buildCatalog([], true) });
    async function signup(name: string) {
      const response = await app.request("/api/auth/sign-up/email", { method: "POST", headers: headers(""), body: JSON.stringify({ email: `${name}-${randomUUID()}@example.test`, name, password: "test-password-very-long-123" }) });
      expect(response.status).toBe(200);
      const data = await response.json(); userIds.push(data.user.id);
      return response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
    }
    alice = await signup("alice"); bob = await signup("bob");
  });
  afterAll(async () => {
    if (connection) {
      if (userIds.length) { await connection.db.delete(tasks).where(inArray(tasks.ownerId, userIds)); await connection.db.delete(assets).where(inArray(assets.ownerId, userIds)); await connection.db.delete(user).where(inArray(user.id, userIds)); }
      await connection.pool.end();
    }
    if (root) await rm(root, { recursive: true, force: true });
  });
  const create = (text: string, key = randomUUID()) => app.request("/api/v1/tasks", { method: "POST", headers: { ...headers(alice), "Idempotency-Key": key }, body: JSON.stringify({ operation: "system.echo", deploymentId: "demo-echo", inputs: [{ type: "text", text }], parameters: { delayMs: 0 } }) });
  it("rejects unauthenticated requests", async () => expect((await app.request("/api/v1/tasks")).status).toBe(401));
  it("rejects a cross-origin cookie-authenticated mutation", async () => {
    const response = await app.request("/api/v1/tasks", { method: "POST", headers: { ...headers(alice), Origin: "https://other.example" }, body: "{}" });
    expect(response.status).toBe(403);
  });
  it("atomically writes an outbox record and deduplicates a request", async () => {
    const key = randomUUID(); const firstResponse = await create("same-request", key); expect(firstResponse.status).toBe(202);
    const first = await firstResponse.json();
    const [event] = await connection.db.select().from(outbox).where(eq(outbox.taskId, first.task.id)); expect(event.deliveredAt).toBeNull();
    const repeat = await create("same-request", key); expect(repeat.status).toBe(200); expect((await repeat.json()).task.id).toBe(first.task.id);
    expect((await create("changed-request", key)).status).toBe(409);
    expect((await app.request(`/api/v1/tasks/${first.task.id}`, { headers: headers(bob) })).status).toBe(404);
  });
  it("uploads a bounded file, verifies MIME and isolates downloads", async () => {
    const bytes = "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n";
    const pending = await app.request("/api/v1/uploads", { method: "POST", headers: headers(alice), body: JSON.stringify({ filename: "source.pdf", byteSize: Buffer.byteLength(bytes) }) });
    expect(pending.status).toBe(201);
    const data = await pending.json();
    const uploaded = await app.request(data.uploadUrl, { method: "PUT", headers: { Origin: origin, Cookie: alice, "Content-Type": "text/html" }, body: bytes });
    expect(uploaded.status).toBe(200); expect((await uploaded.json()).mimeType).toBe("application/pdf");
    expect((await app.request(`/api/v1/assets/${data.asset.id}/download`, { headers: headers(bob) })).status).toBe(404);
    const own = await app.request(`/api/v1/assets/${data.asset.id}/download`, { headers: headers(alice) });
    expect(own.status).toBe(200); expect(await own.text()).toBe(bytes);
  });
  it("cancels queued work without invoking a provider", async () => {
    const created = await (await create("cancel-me")).json();
    const response = await app.request(`/api/v1/tasks/${created.task.id}/cancel`, { method: "POST", headers: headers(alice) });
    expect((await response.json()).status).toBe("canceled");
  });
  it.skipIf(!redisUrl)("delivers through Redis/BullMQ and persists downloadable output", async () => {
    const queueName = `modalplane-test-${randomUUID()}`;
    const queue = new Queue(queueName, { connection: { ...redisConnection(redisUrl!), maxRetriesPerRequest: 1 } });
    const worker = new Worker(queueName, (job) => processTask(job, connection.db, storage, env), { connection: { ...redisConnection(redisUrl!), maxRetriesPerRequest: null } });
    try {
      await worker.waitUntilReady();
      const created = await (await create("integration-echo")).json();
      await dispatchOutbox(connection.db, queue);
      let current;
      for (let attempt = 0; attempt < 100; attempt++) {
        const response = await app.request(`/api/v1/tasks/${created.task.id}`, { headers: headers(alice) });
        current = await response.json(); if (current.status === "succeeded" || current.status === "failed") break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(current.status).toBe("succeeded");
      const output = current.result.outputs[0];
      const download = await app.request(`/api/v1/assets/${output.assetId}/download`, { headers: headers(alice) });
      expect(await download.text()).toContain("integration-echo");
      expect(current.result.warnings.join(" ")).toContain("不调用任何模型");
    } finally { await worker.close(); await queue.obliterate({ force: true }); await queue.close(); }
  });
});
