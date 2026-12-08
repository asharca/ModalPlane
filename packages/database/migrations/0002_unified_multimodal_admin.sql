-- Hand-reviewed migration: add user roles for administrator access control and persistent
-- database-backed model connections (with AES-256-GCM encrypted credentials) and deployments.
ALTER TABLE "user" ADD COLUMN role text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin'));
--> statement-breakpoint
CREATE TABLE model_connections (
  id text PRIMARY KEY,
  name text NOT NULL,
  base_url text NOT NULL,
  locality text NOT NULL CHECK (locality IN ('local', 'external')),
  encrypted_api_key text,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE model_deployments (
  id text PRIMARY KEY,
  name text NOT NULL,
  adapter text NOT NULL,
  operation text NOT NULL,
  model text NOT NULL,
  revision text NOT NULL DEFAULT 'default',
  connection_id text REFERENCES model_connections(id) ON DELETE RESTRICT,
  inputs_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX model_deployments_connection_idx ON model_deployments(connection_id);
CREATE INDEX model_deployments_operation_idx ON model_deployments(operation);
