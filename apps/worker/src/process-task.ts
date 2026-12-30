import { randomUUID } from "node:crypto";
import type { AdapterLookup } from "@modalplane/adapters";
import { ProviderError } from "@modalplane/adapters";
import { DomainError, isTerminal, validateFilename } from "@modalplane/core";
import type {
  AdapterContext,
  AdapterOutput,
  AdapterStep,
  Deployment,
  ExecutionInput,
  Json,
  NormalizedResult,
  ResultOutput,
} from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import {
  assets,
  taskAssets,
  taskAttempts,
  taskEvents,
  tasks,
  user,
} from "@modalplane/database/schema";
import type { Environment } from "@modalplane/runtime/config";
import type { Boss, TaskJob } from "@modalplane/runtime/queue";
import { enqueueTask } from "@modalplane/runtime/queue";
import { loadUserEffectiveQuotas } from "@modalplane/runtime/quotas";
import { resolveDeploymentApiKey } from "@modalplane/runtime/secrets";
import type { LocalStorage } from "@modalplane/storage";
import { StorageError } from "@modalplane/storage";
import { and, count, eq, inArray, lt, sql } from "drizzle-orm";

const MAX_OUTPUTS = 64;
const MAX_HANDLE_BYTES = 16 * 1024;
const PREVIEW_CHARS = 32_000;
const FENCE_CHECK_MS = 750;
const STALE_UPLOAD_AGE_MS = 2 * 60 * 60 * 1000;

export type ProcessDependencies = {
  db: Database;
  storage: LocalStorage;
  env: Environment;
  boss: Boss;
  adapters: AdapterLookup;
};
type Task = typeof tasks.$inferSelect;
type Claim =
  | { kind: "skip" }
  | { kind: "cancel"; task: Task }
  | { kind: "run"; task: Task; resume: boolean };

const event = (taskId: string, kind: string, message: string) => ({
  id: randomUUID(),
  taskId,
  kind,
  message,
});

async function cancelRemote(adapters: AdapterLookup, deployment: Deployment, handle: Json) {
  try {
    await adapters(deployment.adapter).cancel?.(deployment, handle);
  } catch {
    /* Best effort: the remote job may be finished, gone, or not cancelable. */
  }
}

/** Decides under the task row lock what this delivery of the job may do. */
function claim(db: Database, taskId: string, token: string) {
  return db.transaction(async (tx): Promise<Claim> => {
    const [current] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).for("update");
    if (!current || isTerminal(current.status)) return { kind: "skip" };
    if (current.status === "cancel_requested") return { kind: "cancel", task: current };
    // A persisted handle means the remote job was accepted; continuing it never resubmits work.
    const resume = current.status === "running" && current.remoteHandle !== null;
    if (current.status === "running" && !resume && !current.deploymentSnapshot.replaySafe) {
      // A previous executor may already have reached the provider. Never make a second paid call.
      await tx
        .update(tasks)
        .set({
          status: "failed",
          phase: "failed",
          errorCode: "PROVIDER_EXECUTION_UNCERTAIN",
          executionToken: null,
          completedAt: new Date(),
        })
        .where(eq(tasks.id, taskId));
      await tx.insert(taskEvents).values(event(taskId, "error", "PROVIDER_EXECUTION_UNCERTAIN"));
      if (current.executionToken)
        await tx
          .update(taskAttempts)
          .set({ finishedAt: new Date(), errorCode: "PROVIDER_EXECUTION_UNCERTAIN" })
          .where(eq(taskAttempts.id, current.executionToken));
      return { kind: "skip" };
    }
    if (current.executionToken)
      await tx
        .update(taskAttempts)
        .set({ finishedAt: new Date(), errorCode: "WORKER_RESTARTED" })
        .where(eq(taskAttempts.id, current.executionToken));
    const [claimed] = await tx
      .update(tasks)
      .set({
        status: "running",
        phase: resume ? current.phase : "preparing",
        executionToken: token,
        errorCode: null,
      })
      .where(eq(tasks.id, taskId))
      .returning();
    await tx.insert(taskAttempts).values({ id: token, taskId });
    await tx.insert(taskEvents).values(event(taskId, "status", resume ? "resuming" : "running"));
    return { kind: "run", task: claimed, resume };
  });
}

async function confirmCancel(db: Database, adapters: AdapterLookup, task: Task) {
  if (task.remoteHandle !== null)
    await cancelRemote(adapters, task.deploymentSnapshot, task.remoteHandle);
  await db.transaction(async (tx) => {
    const [current] = await tx.select().from(tasks).where(eq(tasks.id, task.id)).for("update");
    if (current?.status !== "cancel_requested") return;
    await tx
      .update(tasks)
      .set({ status: "canceled", phase: "canceled", completedAt: new Date(), executionToken: null })
      .where(eq(tasks.id, task.id));
    if (current.executionToken)
      await tx
        .update(taskAttempts)
        .set({ finishedAt: new Date(), errorCode: "CANCELED" })
        .where(eq(taskAttempts.id, current.executionToken));
    await tx.insert(taskEvents).values(event(task.id, "status", "canceled"));
  });
}

/**
 * Runs one delivery of a task job. Returns normally when the task reached a state that needs no
 * redelivery; throws only when pg-boss should retry (replay-safe work) or record an unexpected failure.
 */
export async function processTask(
  job: TaskJob,
  { db, storage, env, boss, adapters }: ProcessDependencies,
) {
  const taskId = job.data.taskId;
  const token = randomUUID();
  const claimed = await claim(db, taskId, token);
  if (claimed.kind === "skip") return;
  if (claimed.kind === "cancel") return confirmCancel(db, adapters, claimed.task);
  const { task, resume } = claimed;
  const deployment = task.deploymentSnapshot;
  const initialQuotas = await loadUserEffectiveQuotas(db, env, task.ownerId);
  const controller = new AbortController();
  // pg-boss aborts job.signal when this worker loses the job (expiry, missed heartbeat, shutdown).
  const signal = AbortSignal.any([controller.signal, job.signal]);
  const staged: (typeof assets.$inferInsert)[] = [];
  const outputs: ResultOutput[] = [];
  let emitted = 0;
  let closed = false;
  let checking = false;
  const check = async () => {
    if (checking || controller.signal.aborted) return;
    checking = true;
    try {
      const [current] = await db
        .select({ status: tasks.status, token: tasks.executionToken })
        .from(tasks)
        .where(eq(tasks.id, taskId));
      if (!current || current.token !== token || current.status === "cancel_requested")
        controller.abort();
    } catch {
      controller.abort();
    } finally {
      checking = false;
    }
  };
  const timer = setInterval(() => {
    void check();
  }, FENCE_CHECK_MS);
  const emit = async (output: AdapterOutput): Promise<{ assetId: string }> => {
    if (closed) throw new DomainError("INVALID_ADAPTER_OUTPUT");
    signal.throwIfAborted();
    emitted += 1;
    if (
      emitted > MAX_OUTPUTS ||
      !deployment.outputs.includes(output.kind) ||
      !/^[\w.+-]+\/[\w.+-]+$/.test(output.mimeType)
    )
      throw new DomainError("INVALID_ADAPTER_OUTPUT");
    validateFilename(output.filename);
    const id = randomUUID();
    const storageKey = randomUUID();
    const isTextual =
      output.kind === "text" || output.kind === "document" || output.kind === "json";
    const decoder = isTextual ? new TextDecoder() : null;
    let preview = "";
    async function* source() {
      for await (const chunk of output.body instanceof Uint8Array ? [output.body] : output.body) {
        signal.throwIfAborted();
        if (decoder && preview.length < PREVIEW_CHARS)
          preview += decoder.decode(chunk, { stream: true });
        yield chunk;
      }
      if (decoder && preview.length < PREVIEW_CHARS) preview += decoder.decode();
    }
    let metadata: { byteSize: number; sha256: string };
    try {
      metadata = await storage.writeStream(storageKey, source(), initialQuotas.maxUploadBytes);
    } catch (error) {
      if (error instanceof StorageError && error.code === "UPLOAD_TOO_LARGE")
        throw new DomainError("PROVIDER_OUTPUT_TOO_LARGE");
      throw error;
    }
    staged.push({
      id,
      storageKey,
      ownerId: task.ownerId,
      filename: output.filename,
      mimeType: output.mimeType,
      status: "ready",
      ...metadata,
    });
    outputs.push({
      kind: output.kind,
      assetId: id,
      filename: output.filename,
      mimeType: output.mimeType,
      ...(decoder ? { preview: preview.slice(0, PREVIEW_CHARS) } : {}),
    });
    return { assetId: id };
  };
  const context: AdapterContext = {
    signal,
    emit,
    resolveApiKey: (target) => resolveDeploymentApiKey(target, env.BETTER_AUTH_SECRET),
    progress: async (phase) => {
      await db
        .update(tasks)
        .set({ phase: phase.slice(0, 120) })
        .where(
          and(eq(tasks.id, taskId), eq(tasks.executionToken, token), eq(tasks.status, "running")),
        );
    },
  };
  try {
    const adapter = adapters(deployment.adapter);
    let step: AdapterStep;
    if (resume) {
      if (!adapter.resume) throw new DomainError("ADAPTER_RESUME_UNSUPPORTED");
      step = await adapter.resume(deployment, task.remoteHandle, context);
    } else {
      const inputs: ExecutionInput[] = [];
      for (const input of task.request.inputs) {
        if (input.type === "text") {
          inputs.push({ slot: input.slot, type: "text", text: input.text });
          continue;
        }
        const [asset] = await db
          .select()
          .from(assets)
          .where(
            and(
              eq(assets.id, input.assetId),
              eq(assets.ownerId, task.ownerId),
              eq(assets.status, "ready"),
            ),
          );
        if (!asset?.mimeType) throw new DomainError("ASSET_NOT_FOUND", 404);
        const { storageKey } = asset;
        inputs.push({
          slot: input.slot,
          type: "asset",
          assetId: asset.id,
          filename: asset.filename,
          mimeType: asset.mimeType,
          byteSize: asset.byteSize,
          open: () => storage.read(storageKey),
        });
      }
      step = await adapter.start(deployment, inputs, task.request.parameters, context);
    }
    closed = true;
    if (step.state === "waiting") {
      const { handle, pollAfterSeconds } = step;
      const encoded = JSON.stringify(handle);
      if (
        emitted ||
        !adapter.resume ||
        handle === null ||
        encoded === undefined ||
        Buffer.byteLength(encoded) > MAX_HANDLE_BYTES ||
        !Number.isFinite(pollAfterSeconds)
      ) {
        // The remote job cannot be followed, so do not leave it running.
        await cancelRemote(adapters, deployment, handle);
        throw new DomainError("INVALID_ADAPTER_OUTPUT");
      }
      const startAfter = Math.min(3600, Math.max(1, Math.ceil(pollAfterSeconds)));
      const persisted = await db.transaction(async (tx) => {
        const [current] = await tx
          .select({ token: tasks.executionToken, status: tasks.status })
          .from(tasks)
          .where(eq(tasks.id, taskId))
          .for("update");
        if (
          !current ||
          current.token !== token ||
          (current.status !== "running" && current.status !== "cancel_requested")
        )
          return false;
        const canceling = current.status === "cancel_requested";
        await tx
          .update(tasks)
          .set({
            remoteHandle: handle,
            executionToken: null,
            ...(canceling ? {} : { phase: "waiting_remote" }),
          })
          .where(eq(tasks.id, taskId));
        await tx
          .update(taskAttempts)
          .set({ finishedAt: new Date() })
          .where(eq(taskAttempts.id, token));
        await tx.insert(taskEvents).values(event(taskId, "status", "waiting_remote"));
        // A cancel requested meanwhile is confirmed right away by the next job, which can cancel by handle.
        await enqueueTask(boss, tx, taskId, {
          replaySafe: deployment.replaySafe,
          startAfter: canceling ? undefined : startAfter,
        });
        return true;
      });
      if (!persisted) {
        // Another executor owns the task; this remote job will never be collected.
        await cancelRemote(adapters, deployment, handle);
        throw new DomainError("EXECUTION_FENCED", 409);
      }
      return;
    }
    if (!outputs.length) throw new DomainError("INVALID_ADAPTER_OUTPUT");
    const normalized: NormalizedResult = { schemaVersion: 1, outputs, warnings: step.warnings };
    await db.transaction(async (tx) => {
      await tx.select({ id: user.id }).from(user).where(eq(user.id, task.ownerId)).for("update");
      const [current] = await tx
        .select({ token: tasks.executionToken, status: tasks.status })
        .from(tasks)
        .where(eq(tasks.id, taskId))
        .for("update");
      if (!current || current.token !== token || current.status !== "running")
        throw new DomainError("EXECUTION_FENCED", 409);
      const [usage] = await tx
        .select({ count: count(), bytes: sql<string>`coalesce(sum(${assets.byteSize}),0)` })
        .from(assets)
        .where(
          and(
            eq(assets.ownerId, task.ownerId),
            inArray(assets.status, ["pending", "uploading", "ready"]),
          ),
        );
      const quotas = await loadUserEffectiveQuotas(tx, env, task.ownerId);
      const newBytes = staged.reduce((sum, asset) => sum + asset.byteSize, 0);
      if (
        (quotas.maxAssets !== null && usage.count + staged.length > quotas.maxAssets) ||
        (quotas.maxStorageBytes !== null && Number(usage.bytes) + newBytes > quotas.maxStorageBytes)
      )
        throw new DomainError("ASSET_QUOTA_EXCEEDED", 429);
      await tx.insert(assets).values(staged);
      await tx.insert(taskAssets).values(
        outputs.map((output, position) => ({
          id: randomUUID(),
          taskId,
          assetId: output.assetId,
          role: "output",
          position,
        })),
      );
      await tx
        .update(tasks)
        .set({
          status: "succeeded",
          phase: "completed",
          result: normalized,
          completedAt: new Date(),
          executionToken: null,
        })
        .where(eq(tasks.id, taskId));
      await tx
        .update(taskAttempts)
        .set({ finishedAt: new Date() })
        .where(eq(taskAttempts.id, token));
      await tx.insert(taskEvents).values(event(taskId, "status", "succeeded"));
    });
  } catch (error) {
    closed = true;
    // If a COMMIT acknowledgement was lost, never delete a possibly committed output.
    for (const item of staged) {
      try {
        const [persisted] = await db
          .select({ id: assets.id })
          .from(assets)
          .where(eq(assets.storageKey, item.storageKey));
        if (!persisted) await storage.remove(item.storageKey);
      } catch {
        /* Leave uncertain/orphaned files for operator reconciliation. */
      }
    }
    const retry = deployment.replaySafe && job.retryCount < job.retryLimit;
    const code =
      error instanceof DomainError || error instanceof ProviderError
        ? error.code
        : "EXECUTION_FAILED";
    const outcome = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).for("update");
      if (!current || current.executionToken !== token || isTerminal(current.status)) return null;
      const canceled = current.status === "cancel_requested";
      const status = canceled ? "canceled" : retry ? "queued" : "failed";
      // A retry starts over, so it must not resume the abandoned remote job.
      await tx
        .update(tasks)
        .set({
          status,
          phase: status,
          errorCode: canceled ? null : code,
          completedAt: status === "queued" ? null : new Date(),
          executionToken: null,
          ...(status === "queued" ? { remoteHandle: null } : {}),
        })
        .where(eq(tasks.id, taskId));
      await tx
        .update(taskAttempts)
        .set({ finishedAt: new Date(), errorCode: canceled ? "CANCELED" : code })
        .where(eq(taskAttempts.id, token));
      await tx.insert(taskEvents).values(event(taskId, "status", canceled ? "canceled" : code));
      return { status, handle: current.remoteHandle };
    });
    if (!outcome) return;
    // Its result will never be collected now, whatever the outcome.
    if (outcome.handle !== null) await cancelRemote(adapters, deployment, outcome.handle);
    // Throwing hands the job back to pg-boss, which redelivers it after its retry backoff.
    if (outcome.status === "queued") throw new Error(code);
  } finally {
    clearInterval(timer);
  }
}

/** Dead-letter handler: pg-boss gave up on a job without the task reaching a final state. */
export async function failAbandonedTask(db: Database, taskId: string) {
  await db.transaction(async (tx) => {
    const [current] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).for("update");
    if (!current || isTerminal(current.status)) return;
    // Fences any executor that is somehow still running.
    await tx
      .update(tasks)
      .set({
        status: "failed",
        phase: "failed",
        errorCode: "WORKER_FAILED_UNCERTAIN",
        executionToken: null,
        completedAt: new Date(),
      })
      .where(eq(tasks.id, taskId));
    if (current.executionToken)
      await tx
        .update(taskAttempts)
        .set({ finishedAt: new Date(), errorCode: "WORKER_FAILED_UNCERTAIN" })
        .where(eq(taskAttempts.id, current.executionToken));
    await tx.insert(taskEvents).values(event(taskId, "error", "WORKER_FAILED_UNCERTAIN"));
  });
}

/** Marks timed-out pending/uploading assets as rejected and removes stale temporary part files. */
export async function cleanupStaleUploads(
  db: Database,
  storage: LocalStorage,
  maxAgeMs = STALE_UPLOAD_AGE_MS,
) {
  const cutoff = new Date(Date.now() - maxAgeMs);
  const stale = await db
    .update(assets)
    .set({ status: "rejected" })
    .where(and(inArray(assets.status, ["pending", "uploading"]), lt(assets.createdAt, cutoff)))
    .returning({ storageKey: assets.storageKey });
  for (const item of stale) {
    await storage.remove(item.storageKey).catch(() => undefined);
  }
  await storage.cleanupStalePartFiles(maxAgeMs);
  return stale.length;
}
