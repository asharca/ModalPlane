import { getAdapter } from "@modalplane/adapters";
import { connectDatabase } from "@modalplane/database";
import { readEnvironment } from "@modalplane/runtime/config";
import { createBoss, workDeadLetters, workTasks } from "@modalplane/runtime/queue";
import { LocalStorage } from "@modalplane/storage";
import { cleanupStaleUploads, failAbandonedTask, processTask } from "./process-task.ts";

const CLEANUP_INTERVAL_MS = 30 * 60 * 1000;

const env = readEnvironment();
const { db, pool } = connectDatabase(env.DATABASE_URL);
const storage = new LocalStorage(env.STORAGE_ROOT);
// Supervision stays on: it expires jobs whose worker stopped heartbeating so they are redelivered.
const boss = createBoss(env.DATABASE_URL, {
  instanceName: "worker",
  max: env.WORKER_CONCURRENCY + 4,
});
await boss.start();
const dependencies = { db, storage, env, boss, adapters: getAdapter };
await workTasks(boss, env.WORKER_CONCURRENCY, (job) => processTask(job, dependencies));
await workDeadLetters(boss, (taskId) => failAbandonedTask(db, taskId));
void cleanupStaleUploads(db, storage).catch(() => undefined);
const cleanupTimer = setInterval(() => {
  void cleanupStaleUploads(db, storage).catch(() => undefined);
}, CLEANUP_INTERVAL_MS);
cleanupTimer.unref();

console.info("ModalPlane worker started.");
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(cleanupTimer);
  const deadline = setTimeout(() => process.exit(1), 30_000);
  deadline.unref();
  // Waits for running handlers; jobs still active at the timeout are failed and their signals aborted.
  await boss.stop({ graceful: true, timeout: 25_000 });
  await pool.end();
  clearTimeout(deadline);
}
process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});
