-- Better Auth @better-auth/api-key table for programmatic API access.
CREATE TABLE apikey (
  id text PRIMARY KEY,
  config_id text NOT NULL DEFAULT 'default',
  name text,
  start text,
  prefix text,
  key text NOT NULL,
  reference_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  refill_interval integer,
  refill_amount integer,
  last_refill_at timestamptz,
  enabled boolean NOT NULL DEFAULT true,
  rate_limit_enabled boolean NOT NULL DEFAULT true,
  rate_limit_time_window integer,
  rate_limit_max integer,
  request_count integer NOT NULL DEFAULT 0,
  remaining integer,
  last_request timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  permissions text,
  metadata text
);
--> statement-breakpoint
CREATE INDEX apikey_config_idx ON apikey(config_id);
CREATE INDEX apikey_reference_idx ON apikey(reference_id);
CREATE INDEX apikey_key_idx ON apikey(key);
