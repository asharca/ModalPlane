import { Worker } from "bullmq";
import { and, eq, inArray } from "drizzle-orm";
import { connectDatabase } from "@modalplane/database";
import { tasks } from "@modalplane/database/schema";
import { readEnvironment } from "@modalplane/runtime/config";
import { createQueue, QUEUE_NAME, redisConnection } from "@modalplane/runtime/queue";
import { LocalStorage } from "@modalplane/storage";
import { dispatchOutbox } from "./dispatch.ts";
import { processTask } from "./process-task.ts";

const env = readEnvironment();
const { db, pool } = connectDatabase(env.DATABASE_URL);
const storage = new LocalStorage(env.STORAGE_ROOT);
const queue = createQueue(env.REDIS_URL);
queue.on("error", () => console.error("Queue connection error"));
const worker = new Worker(QUEUE_NAME, (job) => processTask(job, db, storage, env), {
  connection: { ...redisConnection(env.REDIS_URL), maxRetriesPerRequest: null },
  concurrency: env.WORKER_CONCURRENCY, lockDuration: 60_000, maxStalledCount: 1,
});
worker.on("error", () => console.error("Worker connection error"));
worker.on("failed", (job) => {
  if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
  // A processor may never run on a final stalled failure. Fence any stale executor.
  void db.update(tasks).set({ status: "failed", phase: "failed", errorCode: "WORKER_FAILED_UNCERTAIN", executionToken: null, completedAt: new Date() })
    .where(and(eq(tasks.id, job.data.taskId), inArray(tasks.status, ["queued", "running", "cancel_requested"])))
    .catch(() => console.error("Failed to persist final worker status"));
});
let busy = false; let stopping = false;
async function dispatch() {
  if (busy || stopping) return;
  busy = true;
  try { await dispatchOutbox(db, queue); }
  catch { console.error("Outbox delivery deferred; records remain durable"); }
  finally { busy = false; }
}
const timer = setInterval(() => { void dispatch(); }, 2000);
void dispatch();
console.info("ModalPlane worker started.");
async function shutdown() {
  if (stopping) return; stopping = true; clearInterval(timer);
  const deadline = setTimeout(() => process.exit(1), 30_000); deadline.unref();
  await worker.close();
  while (busy) await new Promise((resolve) => setTimeout(resolve, 100));
  await queue.close(); await pool.end(); clearTimeout(deadline);
}
process.on("SIGINT", () => { void shutdown(); }); process.on("SIGTERM", () => { void shutdown(); });
