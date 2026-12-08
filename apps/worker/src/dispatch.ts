import { eq, isNull } from "drizzle-orm";
import type { Database } from "@modalplane/database";
import { outbox, tasks } from "@modalplane/database/schema";
import type { Queue } from "bullmq";
export async function dispatchOutbox(db: Database, queue: Queue) {
  const pending = await db.select({ taskId: outbox.taskId, snapshot: tasks.deploymentSnapshot }).from(outbox).innerJoin(tasks, eq(tasks.id, outbox.taskId)).where(isNull(outbox.deliveredAt)).limit(50);
  for (const entry of pending) {
    // Delivery may repeat after a crash. Stable jobId deduplicates while the job is retained.
    await queue.add("execute", { taskId: entry.taskId }, { jobId: entry.taskId, attempts: entry.snapshot.replaySafe ? 3 : 1, backoff: { type: "exponential", delay: 1000 } });
    await db.update(outbox).set({ deliveredAt: new Date() }).where(eq(outbox.taskId, entry.taskId));
  }
}
