-- Recordings of a conversation (with everyone's consent) and documents.
ALTER TABLE assets DROP CONSTRAINT assets_kind_check;
ALTER TABLE assets ADD CONSTRAINT assets_kind_check CHECK (kind IN ('photo', 'voice', 'conversation', 'document', 'transcript'));
ALTER TABLE assets ADD COLUMN consent jsonb; -- who confirmed it and when, for conversations

-- Requests to the customer: a link plus a code sent to their phone.
CREATE TABLE customer_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id uuid NOT NULL REFERENCES visits ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  phone text NOT NULL,
  message text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  session_hash text UNIQUE,
  session_expires_at timestamptz,
  created_by uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX customer_requests_one_open ON customer_requests (visit_id) WHERE status = 'open';
-- Tasks with a request are for the customer, the others for the field worker.
ALTER TABLE tasks ADD COLUMN request_id uuid REFERENCES customer_requests ON DELETE CASCADE;

-- Two-step sign-in. Only hashes of recovery codes are stored.
ALTER TABLE users ADD COLUMN phone text;
ALTER TABLE users ADD COLUMN recovery_hashes jsonb NOT NULL DEFAULT '[]';
CREATE TABLE verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  secret_hash text NOT NULL UNIQUE,
  purpose text NOT NULL CHECK (purpose IN ('login', 'enable', 'disable', 'customer')),
  subject_id uuid NOT NULL, -- a user, or a customer request
  phone text NOT NULL,
  provider_id text, -- null: the message could not be sent
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX verifications_phone ON verifications (phone, created_at);
CREATE INDEX verifications_subject ON verifications (subject_id, created_at);

-- Other systems and AI assistants.
ALTER TABLE visits ADD COLUMN external_id text;
CREATE UNIQUE INDEX visits_external ON visits (org_id, external_id) WHERE external_id IS NOT NULL;
CREATE TABLE api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  scopes jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE TABLE webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs,
  url text NOT NULL,
  secret text NOT NULL, -- needed in clear text to sign each message
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
-- Written in the same transaction as the approval, so a message can't get lost. It may arrive more than once.
CREATE TABLE webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  webhook_id uuid NOT NULL REFERENCES webhooks ON DELETE CASCADE,
  visit_id uuid REFERENCES visits ON DELETE CASCADE,
  type text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  run_after timestamptz NOT NULL DEFAULT now(),
  last_result text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_deliveries_due ON webhook_deliveries (run_after) WHERE status = 'pending';

-- Follow-ups suggested by an AI assistant. A planner has to send them.
CREATE TABLE drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id uuid NOT NULL REFERENCES visits ON DELETE CASCADE,
  created_by text NOT NULL,
  audience text NOT NULL CHECK (audience IN ('field', 'customer')),
  reason text NOT NULL,
  tasks jsonb NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'used', 'dismissed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX drafts_visit ON drafts (visit_id, status);
