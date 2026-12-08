import { sql } from "drizzle-orm";
import type { ConstructorOptions, Db, DrizzleTransactionLike, JobWithMetadata } from "pg-boss";
import { fromDrizzle, PgBoss } from "pg-boss";

export const TASK_QUEUE = "modalplane-tasks";
/** Receives a task job once pg-boss has given up on it (retries exhausted or no heartbeat). */
export const TASK_DEAD_LETTER_QUEUE = "modalplane-tasks-dead";
export type TaskJobData = { taskId: string };
/** The job fields task processing relies on. */
export type TaskJob = Pick<
  JobWithMetadata<TaskJobData>,
  "id" | "data" | "retryCount" | "retryLimit" | "signal"
>;
export type Boss = PgBoss;

/** A worker that stops heartbeating for this long is considered gone and its job is retried. */
const HEARTBEAT_SECONDS = 30;
/** Upper bound for one synchronous execution step; long remote work should return `waiting` instead. */
const EXPIRE_SECONDS = 6 * 60 * 60;

/**
 * Producer-only processes pass `supervise: false`; only `pnpm db:migrate` passes `migrate: true`.
 * Cron scheduling is never used.
 */
export function createBoss(
  databaseUrl: string,
  options: Omit<ConstructorOptions, "connectionString"> = {},
) {
  const boss = new PgBoss({
    connectionString: databaseUrl,
    application_name: "modalplane-queue",
    max: 4,
    migrate: false,
    schedule: false,
    ...options,
  });
  // Without a listener an emitted `error` would crash the process. Messages may carry SQL; log the code only.
  boss.on("error", (error) =>
    console.error(
      JSON.stringify({ kind: "queue_error", code: "code" in error ? String(error.code) : null }),
    ),
  );
  return boss;
}

export async function ensureQueues(boss: PgBoss) {
  await boss.createQueue(TASK_DEAD_LETTER_QUEUE);
  // createQueue leaves an existing queue untouched; updateQueue converges the options that may change.
  await boss.createQueue(TASK_QUEUE, {
    heartbeatSeconds: HEARTBEAT_SECONDS,
    expireInSeconds: EXPIRE_SECONDS,
    deadLetter: TASK_DEAD_LETTER_QUEUE,
  });
  await boss.updateQueue(TASK_QUEUE, {
    expireInSeconds: EXPIRE_SECONDS,
    deadLetter: TASK_DEAD_LETTER_QUEUE,
  });
}

/** Runs pg-boss statements inside a Drizzle transaction, so a job commits or rolls back with it. */
export function sqlExecutor(tx: DrizzleTransactionLike): Db {
  return fromDrizzle(tx, sql);
}

/**
 * Enqueues one execution step for a task inside the caller's transaction.
 *
 * Replay-safe work gets real retries. Other work gets exactly one redelivery, which is not a retry of
 * the provider call: it lets a new worker fence a crashed attempt (failing it as uncertain) or resume
 * a remote job whose handle was already persisted.
 */
export async function enqueueTask(
  boss: PgBoss,
  tx: DrizzleTransactionLike,
  taskId: string,
  { replaySafe, startAfter }: { replaySafe: boolean; startAfter?: number },
) {
  const data: TaskJobData = { taskId };
  const id = await boss.send(TASK_QUEUE, data, {
    db: sqlExecutor(tx),
    ...(replaySafe
      ? { retryLimit: 3, retryBackoff: true, retryDelay: 2, retryDelayMax: 60 }
      : { retryLimit: 1, retryDelay: 0 }),
    ...(startAfter ? { startAfter } : {}),
  });
  if (!id) throw new Error("Task job was not enqueued");
  return id;
}

/** Registers the task processor with the options the worker and integration tests share. */
export function workTasks(
  boss: PgBoss,
  concurrency: number,
  handler: (job: TaskJob) => Promise<void>,
) {
  const options = {
    localConcurrency: concurrency,
    includeMetadata: true,
    batchSize: 1,
    pollingIntervalSeconds: 1,
  } as const;
  return boss.work<TaskJobData, void, typeof options>(TASK_QUEUE, options, async ([job]) =>
    handler(job),
  );
}
export function workDeadLetters(boss: PgBoss, handler: (taskId: string) => Promise<void>) {
  const options = { batchSize: 1 } as const;
  return boss.work<TaskJobData, void, typeof options>(
    TASK_DEAD_LETTER_QUEUE,
    options,
    async ([job]) => handler(job.data.taskId),
  );
}
