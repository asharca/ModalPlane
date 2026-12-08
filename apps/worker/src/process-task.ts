import { randomUUID } from "node:crypto";
import { and, count, eq, inArray, sql } from "drizzle-orm";
import { UnrecoverableError } from "bullmq";
import type { Job } from "bullmq";
import { DomainError, isTerminal, validateFilename } from "@modalplane/core";
import type { ExecutionInput, NormalizedResult, ResultOutput } from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import { tasks, taskAssets, taskAttempts, taskEvents, assets, user } from "@modalplane/database/schema";
import type { LocalStorage } from "@modalplane/storage";
import { getAdapter, ProviderError } from "@modalplane/adapters";
import type { Environment } from "@modalplane/runtime/config";

export async function processTask(job: Job<{ taskId: string }>, db: Database, storage: LocalStorage, env: Environment) {
  const taskId = job.data.taskId;
  const token = randomUUID();
  const task = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).for("update");
    if (!current || isTerminal(current.status)) return null;
    if (current.status === "cancel_requested") {
      await tx.update(tasks).set({ status: "canceled", phase: "canceled", completedAt: new Date(), executionToken: null }).where(eq(tasks.id, taskId));
      return null;
    }
    if (current.status === "running" && !current.deploymentSnapshot.replaySafe) {
      await tx.update(tasks).set({ status: "failed", phase: "failed", errorCode: "PROVIDER_EXECUTION_UNCERTAIN", executionToken: null, completedAt: new Date() }).where(eq(tasks.id, taskId));
      await tx.insert(taskEvents).values({ id: randomUUID(), taskId, kind: "error", message: "PROVIDER_EXECUTION_UNCERTAIN" });
      if (current.executionToken) await tx.update(taskAttempts).set({ finishedAt: new Date(), errorCode: "PROVIDER_EXECUTION_UNCERTAIN" }).where(eq(taskAttempts.id, current.executionToken));
      return null;
    }
    if (current.executionToken) await tx.update(taskAttempts).set({ finishedAt: new Date(), errorCode: "WORKER_RESTARTED" }).where(eq(taskAttempts.id, current.executionToken));
    const [claimed] = await tx.update(tasks).set({ status: "running", phase: "preparing", executionToken: token, errorCode: null }).where(eq(tasks.id, taskId)).returning();
    await tx.insert(taskAttempts).values({ id: token, taskId });
    await tx.insert(taskEvents).values({ id: randomUUID(), taskId, kind: "status", message: "running" });
    return claimed;
  });
  if (!task) return;
  const controller = new AbortController();
  const staged: (typeof assets.$inferInsert)[] = [];
  let checking = false;
  const check = async () => {
    if (checking || controller.signal.aborted) return;
    checking = true;
    try {
      const [current] = await db.select({ status: tasks.status, token: tasks.executionToken }).from(tasks).where(eq(tasks.id, taskId));
      if (!current || current.token !== token || current.status === "cancel_requested") controller.abort();
    } catch { controller.abort(); }
    finally { checking = false; }
  };
  const timer = setInterval(() => { void check(); }, 750);
  try {
    const inputs: ExecutionInput[] = [];
    for (const input of task.request.inputs) {
      if (input.type === "text") { inputs.push(input); continue; }
      const [asset] = await db.select().from(assets).where(and(eq(assets.id, input.assetId), eq(assets.ownerId, task.ownerId), eq(assets.status, "ready")));
      if (!asset?.mimeType) throw new DomainError("ASSET_NOT_FOUND", 404);
      inputs.push({ type: "asset", assetId: asset.id, filename: asset.filename, mimeType: asset.mimeType, path: storage.path(asset.storageKey) });
    }
    const result = await getAdapter(task.deploymentSnapshot.adapter).execute(task.deploymentSnapshot, inputs, task.request.parameters, {
      signal: controller.signal,
      progress: async (phase) => {
        await db.update(tasks).set({ phase: phase.slice(0, 120) }).where(and(eq(tasks.id, taskId), eq(tasks.executionToken, token), eq(tasks.status, "running")));
      },
    });
    controller.signal.throwIfAborted();
    if (!result.outputs.length || result.outputs.length > 8) throw new DomainError("INVALID_ADAPTER_OUTPUT");
    const outputs: ResultOutput[] = [];
    for (const output of result.outputs) {
      if (output.bytes.byteLength > env.MAX_UPLOAD_BYTES) throw new DomainError("PROVIDER_OUTPUT_TOO_LARGE");
      validateFilename(output.filename);
      const id = randomUUID(); const storageKey = randomUUID();
      const metadata = await storage.writeBytes(storageKey, output.bytes);
      staged.push({ id, storageKey, ownerId: task.ownerId, filename: output.filename, mimeType: output.mimeType, status: "ready", ...metadata });
      outputs.push({ kind: output.kind, assetId: id, filename: output.filename, mimeType: output.mimeType, ...(output.kind === "text" ? { preview: new TextDecoder().decode(output.bytes).slice(0, 32_000) } : {}) });
    }
    const normalized: NormalizedResult = { schemaVersion: 1, outputs, warnings: result.warnings };
    await db.transaction(async (tx) => {
      await tx.select({ id: user.id }).from(user).where(eq(user.id, task.ownerId)).for("update");
      const [current] = await tx.select({ token: tasks.executionToken, status: tasks.status }).from(tasks).where(eq(tasks.id, taskId)).for("update");
      if (!current || current.token !== token || current.status !== "running") throw new DomainError("EXECUTION_FENCED", 409);
      const [usage] = await tx.select({ count: count(), bytes: sql<string>`coalesce(sum(${assets.byteSize}),0)` }).from(assets).where(and(eq(assets.ownerId, task.ownerId), inArray(assets.status, ["pending", "uploading", "ready"])));
      const newBytes = staged.reduce((sum, asset) => sum + asset.byteSize, 0);
      if (usage.count + staged.length > env.MAX_ASSETS_PER_USER || Number(usage.bytes) + newBytes > env.MAX_STORAGE_BYTES_PER_USER) throw new DomainError("ASSET_QUOTA_EXCEEDED", 429);
      await tx.insert(assets).values(staged);
      await tx.insert(taskAssets).values(outputs.map((output, position) => ({ id: randomUUID(), taskId, assetId: output.assetId, role: "output", position })));
      await tx.update(tasks).set({ status: "succeeded", phase: "completed", result: normalized, completedAt: new Date() }).where(eq(tasks.id, taskId));
      await tx.update(taskAttempts).set({ finishedAt: new Date() }).where(eq(taskAttempts.id, token));
      await tx.insert(taskEvents).values({ id: randomUUID(), taskId, kind: "status", message: "succeeded" });
    });
  } catch (error) {
    // If a COMMIT acknowledgement was lost, never delete a possibly committed output.
    for (const item of staged) {
      try {
        const [persisted] = await db.select({ id: assets.id }).from(assets).where(eq(assets.storageKey, item.storageKey));
        if (!persisted) await storage.remove(item.storageKey);
      } catch { /* Leave uncertain/orphaned files for operator reconciliation. */ }
    }
    const retry = task.deploymentSnapshot.replaySafe && job.attemptsMade + 1 < (job.opts.attempts ?? 1);
    const code = error instanceof DomainError || error instanceof ProviderError ? error.code : "EXECUTION_FAILED";
    const action = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).for("update");
      if (!current || current.executionToken !== token || isTerminal(current.status)) return "ignore";
      const canceled = current.status === "cancel_requested";
      const status = canceled ? "canceled" : retry ? "queued" : "failed";
      await tx.update(tasks).set({ status, phase: status, errorCode: canceled ? null : code, completedAt: retry && !canceled ? null : new Date(), executionToken: null }).where(eq(tasks.id, taskId));
      await tx.update(taskAttempts).set({ finishedAt: new Date(), errorCode: canceled ? "CANCELED" : code }).where(eq(taskAttempts.id, token));
      await tx.insert(taskEvents).values({ id: randomUUID(), taskId, kind: "status", message: canceled ? "canceled" : code });
      return canceled ? "ignore" : retry ? "retry" : "fail";
    });
    if (action === "retry") throw new Error(code);
    if (action === "fail") throw new UnrecoverableError(code);
  } finally { clearInterval(timer); }
}
