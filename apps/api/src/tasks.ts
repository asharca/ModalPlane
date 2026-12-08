import { randomUUID } from "node:crypto";
import { and, count, eq, inArray } from "drizzle-orm";
import type { Database } from "@modalplane/database";
import { assets, tasks, taskAssets, taskEvents, user, outbox } from "@modalplane/database/schema";
import { DomainError, validateInputs, parameterSchemas, cancellationTarget } from "@modalplane/core";
import { fingerprint } from "@modalplane/core/server";
import type { Deployment, Json, TaskRequest, TaskSnapshot } from "@modalplane/core/types";
import { getDeployment } from "@modalplane/runtime/catalog";

export function serializeTask(task: typeof tasks.$inferSelect): TaskSnapshot {
  return {
    id: task.id, title: task.title, operation: task.request.operation,
    deploymentId: task.request.deploymentId, deploymentName: task.deploymentSnapshot.name,
    status: task.status, phase: task.phase, errorCode: task.errorCode, result: task.result,
    supportsCancel: task.deploymentSnapshot.supportsCancel,
    createdAt: task.createdAt.toISOString(), completedAt: task.completedAt?.toISOString() ?? null,
  };
}
export async function submitTask(db: Database, ownerId: string, key: string, request: TaskRequest, catalog: Map<string, Deployment>, maxActive: number) {
  const requestHash = fingerprint(JSON.parse(JSON.stringify({ ownerId, request })) as Json);
  return db.transaction(async (tx) => {
    // Serializes this owner's quota checks, asset deletion and idempotent creation.
    await tx.select({ id: user.id }).from(user).where(eq(user.id, ownerId)).for("update");
    const [prior] = await tx.select().from(tasks).where(and(eq(tasks.ownerId, ownerId), eq(tasks.idempotencyKey, key)));
    if (prior) {
      if (prior.requestHash !== requestHash) throw new DomainError("IDEMPOTENCY_CONFLICT", 409);
      return { task: prior, reused: true };
    }
    const deployment = getDeployment(catalog, request.deploymentId);
    const parameters = parameterSchemas[deployment.adapter].parse(request.parameters);
    const normalized: TaskRequest = { ...request, parameters: JSON.parse(JSON.stringify(parameters)) };
    const ids = request.inputs.flatMap((input) => input.type === "asset" ? [input.assetId] : []);
    const foundAssets = ids.length ? await tx.select().from(assets).where(and(eq(assets.ownerId, ownerId), inArray(assets.id, ids))) : [];
    validateInputs(deployment, request.operation, request.inputs, foundAssets, ownerId);
    const [active] = await tx.select({ count: count() }).from(tasks).where(and(eq(tasks.ownerId, ownerId), inArray(tasks.status, ["queued", "running", "cancel_requested"])));
    if (active.count >= maxActive) throw new DomainError("ACTIVE_TASK_LIMIT", 429);
    const id = randomUUID();
    const first = request.inputs[0];
    const title = first.type === "text" ? first.text.trim().slice(0, 80) : foundAssets[0].filename;
    const [created] = await tx.insert(tasks).values({ id, ownerId, idempotencyKey: key, requestHash, title, request: normalized, deploymentSnapshot: deployment }).returning();
    if (ids.length) await tx.insert(taskAssets).values(ids.map((assetId, position) => ({ id: randomUUID(), taskId: id, assetId, role: "input", position })));
    await tx.insert(outbox).values({ taskId: id });
    await tx.insert(taskEvents).values({ id: randomUUID(), taskId: id, kind: "status", message: "queued" });
    return { task: created, reused: false };
  });
}
export async function cancelTask(db: Database, ownerId: string, taskId: string) {
  return db.transaction(async (tx) => {
    const [task] = await tx.select().from(tasks).where(and(eq(tasks.id, taskId), eq(tasks.ownerId, ownerId))).for("update");
    if (!task) throw new DomainError("TASK_NOT_FOUND", 404);
    const status = cancellationTarget(task.status, task.deploymentSnapshot.supportsCancel);
    if (status === task.status) return task;
    const [updated] = await tx.update(tasks).set({ status, phase: status, completedAt: status === "canceled" ? new Date() : null }).where(eq(tasks.id, task.id)).returning();
    await tx.insert(taskEvents).values({ id: randomUUID(), taskId: task.id, kind: "status", message: status });
    return updated;
  });
}
