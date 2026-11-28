CREATE TABLE orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'planner', 'field')),
  email text UNIQUE,
  password_hash text, -- field workers pair a phone instead
  CHECK (role = 'field' OR (email IS NOT NULL AND password_hash IS NOT NULL))
);

-- Only hashes of tokens and codes are stored.
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE pairing_codes (
  code_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE TABLE devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);

CREATE TABLE checklists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  name text NOT NULL,
  definition jsonb NOT NULL,
  UNIQUE (org_id, name)
);

CREATE TABLE visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  -- A copy, not a reference: editing a template must not change visits that already use it.
  checklist jsonb NOT NULL,
  customer_name text NOT NULL,
  address text NOT NULL DEFAULT '',
  scheduled_at timestamptz NOT NULL,
  assignee_id uuid REFERENCES users,
  status text NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'in_progress', 'submitted', 'in_review', 'needs_field', 'approved')),
  -- Increases with every change to the evidence or answers. A result is current if it was made from this version.
  version integer NOT NULL DEFAULT 1,
  result jsonb,
  result_version integer,
  approved_by uuid REFERENCES users,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX visits_org_schedule ON visits (org_id, scheduled_at);
CREATE INDEX visits_assignee ON visits (assignee_id, status);

CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id uuid NOT NULL REFERENCES visits ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('photo', 'question')),
  part_id text, -- photo slot
  item_id text, -- question
  title text NOT NULL,
  instructions text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  created_by uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
CREATE INDEX tasks_visit ON tasks (visit_id, status);

CREATE TABLE assets (
  id uuid PRIMARY KEY, -- generated on the phone, so a retried upload is the same asset
  visit_id uuid NOT NULL REFERENCES visits ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('photo', 'voice', 'transcript')),
  label text NOT NULL, -- photo_001, note1, t1: the id the pipeline cites
  name text NOT NULL,
  sha256 text NOT NULL,
  mime text NOT NULL,
  bytes integer NOT NULL,
  storage_key text NOT NULL,
  captured_at timestamptz NOT NULL,
  hint_part_id text, -- the slot the worker took the photo for
  task_id uuid REFERENCES tasks,
  transcript jsonb, -- conversations, and voice notes once transcribed
  check_result jsonb, -- quick photo check shown on site
  created_by uuid REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (visit_id, label)
);

CREATE TABLE answers (
  visit_id uuid NOT NULL REFERENCES visits ON DELETE CASCADE,
  item_id text NOT NULL,
  value jsonb, -- null: deliberately left empty
  seen jsonb NOT NULL,
  user_id uuid NOT NULL REFERENCES users,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (visit_id, item_id)
);

CREATE TABLE jobs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('analyse', 'check_photo', 'transcribe')),
  visit_id uuid NOT NULL REFERENCES visits ON DELETE CASCADE,
  asset_id uuid REFERENCES assets ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  run_after timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz, -- a running job whose lease has expired is picked up again
  lease_token uuid, -- a worker that lost its lease can't write its late result
  progress text NOT NULL DEFAULT '',
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX jobs_next ON jobs (run_after) WHERE status IN ('queued', 'running');
-- Many changes in a row need one new analysis, not one each.
CREATE UNIQUE INDEX jobs_one_queued ON jobs (kind, visit_id, COALESCE(asset_id, visit_id)) WHERE status = 'queued';

-- Audit trail, and the source for live updates.
CREATE TABLE events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs,
  visit_id uuid REFERENCES visits ON DELETE CASCADE,
  actor text NOT NULL,
  type text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_org ON events (org_id, id);
CREATE INDEX events_visit ON events (visit_id, id);
