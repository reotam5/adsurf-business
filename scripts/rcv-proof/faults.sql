-- ISOLATED TEST DB ONLY. Synthetic faults used for review proof.
CREATE TABLE IF NOT EXISTS rcv_faults(kind text PRIMARY KEY,run_id uuid);
CREATE OR REPLACE FUNCTION rcv_settle_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.status='refunded' AND EXISTS(SELECT 1 FROM rcv_faults f JOIN studio_node_runs r ON r.id=f.run_id WHERE f.kind='refusal' AND r.ticket_id=NEW.id::text) THEN RAISE EXCEPTION 'RCV synthetic failed-settlement transport'; END IF;
 RETURN NEW; END $$;
DROP TRIGGER IF EXISTS rcv_settle_fault ON studio_billing_tickets;
CREATE TRIGGER rcv_settle_fault BEFORE UPDATE ON studio_billing_tickets FOR EACH ROW EXECUTE FUNCTION rcv_settle_fault();
CREATE OR REPLACE FUNCTION rcv_publish_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.status='succeeded' AND EXISTS(SELECT 1 FROM rcv_faults WHERE kind='publish' AND run_id=NEW.id) THEN RAISE EXCEPTION 'RCV synthetic publication SQL failure'; END IF;
 RETURN NEW; END $$;
DROP TRIGGER IF EXISTS rcv_publish_fault ON studio_node_runs;
CREATE TRIGGER rcv_publish_fault BEFORE UPDATE ON studio_node_runs FOR EACH ROW EXECUTE FUNCTION rcv_publish_fault();
-- Insert ('refusal', run_id) before invalid/refused dispatch, or ('publish',run_id)
-- before normal dispatch. Observe persisted intent/receipt and actual throw.
-- Kill worker, remove fault row, expire claim, restart to prove recovery.
-- Never install these triggers on preview/production.
