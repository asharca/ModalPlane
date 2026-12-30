import { randomUUID } from "node:crypto";
import { getDescriptor } from "@modalplane/adapters/descriptors";
import { cancellationTarget, DomainError, isTerminal, validateInputs } from "@modalplane/core";
import { fingerprint } from "@modalplane/core/server";
import type {
  Deployment,
  Json,
  TaskInputDetail,
  TaskRequest,
  TaskSnapshot,
} from "@modalplane/core/types";
import type { Database } from "@modalplane/database";
import {
  assets,
  modelConnections,
  modelDeployments,
  taskAssets,
  taskEvents,
  tasks,
  user,
} from "@modalplane/database/schema";
import { buildDbCatalog, getDeployment, mergeCatalogs } from "@modalplane/runtime/catalog";
import type { Environment } from "@modalplane/runtime/config";
import type { Boss } from "@modalplane/runtime/queue";
import { enqueueTask } from "@modalplane/runtime/queue";
import { loadUserEffectiveQuotas } from "@modalplane/runtime/quotas";
import { and, count, eq, inArray } from "drizzle-orm";

export async function loadLiveCatalog(db: Database, staticCatalog: Map<string, Deployment>) {
  const [connections, deployments] = await Promise.all([
    db.select().from(modelConnections),
    db.select().from(modelDeployments),
  ]);
  return mergeCatalogs(staticCatalog, buildDbCatalog(connections, deployments));
}

export function serializeTask(task: typeof tasks.$inferSelect): TaskSnapshot {
  return {
    id: task.id,
    title: task.title,
    operation: task.request.operation,
    deploymentId: task.request.deploymentId,
    deploymentName: task.deploymentSnapshot.name,
    status: task.status,
    phase: task.phase,
    errorCode: task.errorCode,
    result: task.result,
    supportsCancel: task.deploymentSnapshot.supportsCancel,
    createdAt: task.createdAt.toISOString(),
    completedAt: task.completedAt?.toISOString() ?? null,
  };
}

export async function serializeTaskDetail(
  db: Database,
  task: typeof tasks.$inferSelect,
): Promise<TaskSnapshot> {
  const assetIds = task.request.inputs.flatMap((input) =>
    input.type === "asset" ? [input.assetId] : [],
  );
  const found = assetIds.length
    ? await db
        .select({
          id: assets.id,
          filename: assets.filename,
          mimeType: assets.mimeType,
          byteSize: assets.byteSize,
        })
        .from(assets)
        .where(and(eq(assets.ownerId, task.ownerId), inArray(assets.id, assetIds)))
    : [];
  const byId = new Map(found.map((item) => [item.id, item]));
  const inputs: TaskInputDetail[] = task.request.inputs.map((input) => {
    if (input.type === "text") return { slot: input.slot, type: "text", text: input.text };
    const meta = byId.get(input.assetId);
    return {
      slot: input.slot,
      type: "asset",
      assetId: input.assetId,
      ...(meta
        ? { filename: meta.filename, mimeType: meta.mimeType, byteSize: meta.byteSize }
        : {}),
    };
  });
  return {
    ...serializeTask(task),
    parameters: task.request.parameters,
    inputs,
  };
}

export async function submitTask(
  db: Database,
  boss: Boss,
  ownerId: string,
  key: string,
  request: TaskRequest,
  catalog: Map<string, Deployment>,
  env: Environment,
) {
  const requestHash = fingerprint(JSON.parse(JSON.stringify({ ownerId, request })) as Json);
  return db.transaction(async (tx) => {
    // Serializes this owner's quota checks, asset deletion and idempotent creation.
    await tx.select({ id: user.id }).from(user).where(eq(user.id, ownerId)).for("update");
    const [prior] = await tx
      .select()
      .from(tasks)
      .where(and(eq(tasks.ownerId, ownerId), eq(tasks.idempotencyKey, key)));
    if (prior) {
      if (prior.requestHash !== requestHash) throw new DomainError("IDEMPOTENCY_CONFLICT", 409);
      return { task: prior, reused: true };
    }
    const deployment = getDeployment(catalog, request.deploymentId);
    const parameters = getDescriptor(deployment.adapter).parameters.parse(request.parameters);
    const normalized: TaskRequest = {
      ...request,
      parameters: JSON.parse(JSON.stringify(parameters)),
    };
    const ids = request.inputs.flatMap((input) => (input.type === "asset" ? [input.assetId] : []));
    const foundAssets = ids.length
      ? await tx
          .select()
          .from(assets)
          .where(and(eq(assets.ownerId, ownerId), inArray(assets.id, ids)))
      : [];
    validateInputs(deployment, request.operation, request.inputs, foundAssets, ownerId);
    const quotas = await loadUserEffectiveQuotas(tx, env, ownerId);
    if (quotas.maxActiveTasks !== null) {
      const [active] = await tx
        .select({ count: count() })
        .from(tasks)
        .where(
          and(
            eq(tasks.ownerId, ownerId),
            inArray(tasks.status, ["queued", "running", "cancel_requested"]),
          ),
        );
      if (active.count >= quotas.maxActiveTasks) throw new DomainError("ACTIVE_TASK_LIMIT", 429);
    }
    const id = randomUUID();
    const first = request.inputs[0];
    const title =
      first.type === "text"
        ? first.text.trim().slice(0, 80)
        : (foundAssets.find((asset) => asset.id === first.assetId)?.filename ?? "");
    const [created] = await tx
      .insert(tasks)
      .values({
        id,
        ownerId,
        idempotencyKey: key,
        requestHash,
        title,
        request: normalized,
        deploymentSnapshot: deployment,
      })
      .returning();
    if (ids.length)
      await tx.insert(taskAssets).values(
        ids.map((assetId, position) => ({
          id: randomUUID(),
          taskId: id,
          assetId,
          role: "input",
          position,
        })),
      );
    await tx
      .insert(taskEvents)
      .values({ id: randomUUID(), taskId: id, kind: "status", message: "queued" });
    // The job row commits or rolls back with the task row.
    await enqueueTask(boss, tx, id, { replaySafe: deployment.replaySafe });
    return { task: created, reused: false };
  });
}

export async function cancelTask(db: Database, boss: Boss, ownerId: string, taskId: string) {
  return db.transaction(async (tx) => {
    const [task] = await tx
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerId, ownerId)))
      .for("update");
    if (!task) throw new DomainError("TASK_NOT_FOUND", 404);
    const status = cancellationTarget(task.status, task.deploymentSnapshot.supportsCancel);
    if (status === task.status) return task;
    const [updated] = await tx
      .update(tasks)
      .set({ status, phase: status, completedAt: status === "canceled" ? new Date() : null })
      .where(eq(tasks.id, task.id))
      .returning();
    await tx
      .insert(taskEvents)
      .values({ id: randomUUID(), taskId: task.id, kind: "status", message: status });
    // A task waiting on a remote job has no live executor to notice the request; its follow-up job may
    // be scheduled far ahead. Deliver one now so the worker cancels the remote job and confirms.
    if (
      status === "cancel_requested" &&
      task.remoteHandle !== null &&
      task.executionToken === null
    ) {
      await enqueueTask(boss, tx, task.id, { replaySafe: task.deploymentSnapshot.replaySafe });
    }
    return updated;
  });
}

export async function deleteTask(db: Database, ownerId: string, taskId: string) {
  await db.transaction(async (tx) => {
    const [task] = await tx
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerId, ownerId)))
      .for("update");
    if (!task) throw new DomainError("TASK_NOT_FOUND", 404);
    if (!isTerminal(task.status)) throw new DomainError("TASK_ACTIVE", 409);
    await tx.delete(tasks).where(eq(tasks.id, task.id));
  });
}
