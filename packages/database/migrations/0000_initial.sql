CREATE TABLE "user" (
 id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE, email_verified boolean NOT NULL DEFAULT false,
 image text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE session (
 id text PRIMARY KEY, token text NOT NULL UNIQUE, expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 ip_address text, user_agent text, user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
);
CREATE INDEX session_user_idx ON session(user_id);
--> statement-breakpoint
CREATE TABLE account (
 id text PRIMARY KEY, account_id text NOT NULL, provider_id text NOT NULL,
 user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 access_token text, refresh_token text, id_token text, access_token_expires_at timestamptz,
 refresh_token_expires_at timestamptz, scope text, password text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX account_user_idx ON account(user_id);
CREATE UNIQUE INDEX account_provider_idx ON account(provider_id, account_id);
--> statement-breakpoint
CREATE TABLE verification (
 id text PRIMARY KEY, identifier text NOT NULL, value text NOT NULL, expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verification_identifier_idx ON verification(identifier);
--> statement-breakpoint
CREATE TABLE assets (
 id uuid PRIMARY KEY, owner_id text NOT NULL REFERENCES "user"(id), filename text NOT NULL,
 storage_key text NOT NULL UNIQUE, mime_type text, sha256 text,
 byte_size bigint NOT NULL CHECK(byte_size >= 0), status text NOT NULL DEFAULT 'pending',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assets_owner_created_idx ON assets(owner_id, created_at);
--> statement-breakpoint
CREATE TABLE tasks (
 id uuid PRIMARY KEY, owner_id text NOT NULL REFERENCES "user"(id),
 idempotency_key text NOT NULL, request_hash text NOT NULL, title text NOT NULL,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','cancel_requested','succeeded','failed','canceled')),
 phase text NOT NULL DEFAULT 'queued', request jsonb NOT NULL, deployment_snapshot jsonb NOT NULL,
 execution_token uuid, error_code text, result jsonb,
 created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz
);
CREATE UNIQUE INDEX task_user_idempotency_idx ON tasks(owner_id, idempotency_key);
CREATE INDEX tasks_owner_created_idx ON tasks(owner_id, created_at);
CREATE INDEX tasks_status_idx ON tasks(status);
--> statement-breakpoint
CREATE TABLE task_assets (
 id uuid PRIMARY KEY, task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 asset_id uuid NOT NULL REFERENCES assets(id), role text NOT NULL, position integer NOT NULL
);
CREATE UNIQUE INDEX task_asset_role_idx ON task_assets(task_id, role, position);
CREATE TABLE task_attempts (
 id uuid PRIMARY KEY, task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, error_code text
);
CREATE INDEX attempts_task_idx ON task_attempts(task_id);
CREATE TABLE task_events (
 id uuid PRIMARY KEY, task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
 kind text NOT NULL, message text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_task_created_idx ON task_events(task_id, created_at);
CREATE TABLE outbox (
 task_id uuid PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
 delivered_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
