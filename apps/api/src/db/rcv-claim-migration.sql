-- RCV durable executor: dispatch claim + fencing columns on studio_node_runs.
-- Applied at controlled install only (coordinated window); idempotent.
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS claimed_by text;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS claim_expires_at timestamptz;

-- REC durable retry/escalation state (no balance or ledger changes).
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS reconcile_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS reconcile_next_at timestamptz;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS reconcile_blocked boolean NOT NULL DEFAULT false;
ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS reconcile_reason text;

ALTER TABLE studio_node_runs ADD COLUMN IF NOT EXISTS llm_terminal_intent jsonb;
