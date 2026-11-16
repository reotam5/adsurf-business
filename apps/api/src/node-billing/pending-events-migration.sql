-- Buffers signature-verified invoice.paid events that arrive before their
-- checkout.session.completed association commits (commit-ordering race); rows are
-- replayed after association and reclaimed after a stale claim lease (crash recovery).
-- Matches the studioBillingPendingEvents runtime schema exactly; IF NOT EXISTS so it is
-- a no-op where the table already exists.
CREATE TABLE IF NOT EXISTS studio_billing_pending_events (
  event_id text PRIMARY KEY,
  type text NOT NULL,
  subscription_id text NOT NULL,
  payload jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending', -- pending | replaying | replayed | rejected
  detail text,
  event_created timestamp NOT NULL,
  recorded_at timestamp NOT NULL DEFAULT now(),
  claimed_at timestamp,
  resolved_at timestamp
);
CREATE INDEX IF NOT EXISTS studio_billing_pending_events_sub_state_idx ON studio_billing_pending_events (subscription_id, state);
