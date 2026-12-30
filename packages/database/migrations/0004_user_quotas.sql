-- Admin-managed global default quotas and per-user quota overrides.
-- Encoding: NULL = inherit fallback, 0 = unlimited, > 0 = explicit cap.
CREATE TABLE quota_defaults (
  id text PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
  max_active_tasks integer CHECK (max_active_tasks IS NULL OR max_active_tasks >= 0),
  max_assets integer CHECK (max_assets IS NULL OR max_assets >= 0),
  max_storage_bytes bigint CHECK (max_storage_bytes IS NULL OR max_storage_bytes >= 0),
  max_upload_bytes bigint CHECK (max_upload_bytes IS NULL OR max_upload_bytes >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE user_quotas (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  max_active_tasks integer CHECK (max_active_tasks IS NULL OR max_active_tasks >= 0),
  max_assets integer CHECK (max_assets IS NULL OR max_assets >= 0),
  max_storage_bytes bigint CHECK (max_storage_bytes IS NULL OR max_storage_bytes >= 0),
  max_upload_bytes bigint CHECK (max_upload_bytes IS NULL OR max_upload_bytes >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
