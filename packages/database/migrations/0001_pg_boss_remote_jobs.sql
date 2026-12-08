-- Hand-reviewed migration: task delivery moves from outbox + Redis/BullMQ to pg-boss jobs written
-- in the task transaction, and tasks gain a persisted remote job handle.
-- Tasks still in flight were accepted under the old request/deployment shape and their jobs lived
-- in Redis, which is no longer read. They cannot be executed or resumed, so they are failed here.
WITH retired AS (
  UPDATE tasks
  SET status = 'failed', phase = 'failed', error_code = 'TASK_PROTOCOL_RETIRED',
      execution_token = NULL, completed_at = now()
  WHERE status IN ('queued', 'running', 'cancel_requested')
  RETURNING id
)
INSERT INTO task_events (id, task_id, kind, message)
SELECT gen_random_uuid(), id, 'error', 'TASK_PROTOCOL_RETIRED' FROM retired;
--> statement-breakpoint
UPDATE task_attempts SET finished_at = now(), error_code = 'TASK_PROTOCOL_RETIRED' WHERE finished_at IS NULL;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN remote_handle jsonb;
--> statement-breakpoint
DROP TABLE outbox;
