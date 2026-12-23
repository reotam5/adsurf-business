import { initializePlanValueSchema, planValueEnabled } from "../node-billing/plan-value.js";
import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { StudioError } from "./types.js";
const environmentAdmins = new Set(
  (process.env.ADMIN_EMAILS ?? "reotamai5@gmail.com")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean),
);

let adminIds = new Set<string>(),
  disabledModels = new Set<string>(),
  valueFlags = new Map<string, { maxPreview: boolean }>();

export const currentModelValueFlags = (id: string) => valueFlags.get(id) ?? { maxPreview: false };

export const currentAdmin = (u: { id: string; email?: string | null } | null) =>
  !!u &&
  (adminIds.has(u.id) ||
    environmentAdmins.has(
      String(u.email ?? "")
        .trim()
        .toLowerCase(),
    ));

export const currentNodeTypeEnabled = (kind: string) => !disabledNodeTypes.has(kind);
let disabledNodeTypes = new Set<string>();
export const currentModelEnabled = (id: string) => !disabledModels.has(id);

export async function refreshAdminState(connection: Pick<typeof db, "execute"> = db) {
  const [n, a, m] = await Promise.all([
    connection.execute(sql`SELECT key FROM studio_admin_settings WHERE key LIKE 'node_type_enabled:%' AND value_int=0`),
    connection.execute(sql`SELECT user_id FROM studio_admin_memberships`),
    connection.execute(sql`SELECT model_id,enabled,max_preview,free_image_eligible FROM studio_admin_model_overrides`),
  ]);
  disabledNodeTypes = new Set(n.map((r: any) => String(r.key).slice("node_type_enabled:".length)));
  adminIds = new Set(a.map((r: any) => String(r.user_id)));
  disabledModels = new Set(m.filter((r: any) => r.enabled === false).map((r: any) => String(r.model_id)));
  valueFlags = new Map(m.map((r: any) => [String(r.model_id), { maxPreview: r.max_preview === true }]));
}

export async function requireModelEnabled(id: string, userId?: string) {
  if (userId && planValueEnabled(userId)) {
    const flags = await db.execute(sql`SELECT max_preview FROM studio_admin_model_overrides WHERE model_id=${id}`);
    if (flags[0]?.max_preview === true) {
      const plan = await db.execute(
        sql`SELECT plan_key FROM studio_billing_customers WHERE user_id=${userId} AND plan_current_period_end>now()`,
      );
      if (plan[0]?.plan_key !== "plan_pro")
        throw new StudioError(403, "max_plan_required", "このモデルにはMaxプランが必要です。");
    }
  }

  const r = await db.execute(sql`SELECT enabled FROM studio_admin_model_overrides WHERE model_id=${id}`);
  if (r[0]?.enabled === false) throw new StudioError(403, "model_disabled", "このモデルは現在利用できません。");
}

export async function initializeAdminState() {
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS studio_admin_memberships(user_id text PRIMARY KEY REFERENCES "user"(id),added_by text REFERENCES "user"(id),created_at timestamptz NOT NULL DEFAULT now())`,
  );
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS studio_admin_settings(key text PRIMARY KEY,value_int integer NOT NULL,updated_by text REFERENCES "user"(id),updated_at timestamptz NOT NULL DEFAULT now())`,
  );
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS studio_admin_model_overrides(model_id text PRIMARY KEY,enabled boolean NOT NULL,updated_by text REFERENCES "user"(id),updated_at timestamptz NOT NULL DEFAULT now())`,
  );
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS studio_admin_reward_snapshots(ticket_id uuid PRIMARY KEY REFERENCES studio_billing_tickets(id),bps integer NOT NULL CHECK(bps BETWEEN 0 AND 10000),rate_num_usd_micros numeric(78,0),rate_den_credits numeric(78,0),rate_source text,created_at timestamptz NOT NULL DEFAULT now())`,
  );
  await db.execute(
    sql`ALTER TABLE studio_admin_reward_snapshots ADD COLUMN IF NOT EXISTS rate_num_usd_micros numeric(78,0),ADD COLUMN IF NOT EXISTS rate_den_credits numeric(78,0),ADD COLUMN IF NOT EXISTS rate_source text`,
  );
  await initializePlanValueSchema();
  await db.execute(
    sql`CREATE TABLE IF NOT EXISTS studio_admin_access_adjustments(id uuid PRIMARY KEY,actor_id text NOT NULL REFERENCES "user"(id),user_id text NOT NULL REFERENCES "user"(id),reason text NOT NULL,request jsonb NOT NULL,before_state jsonb NOT NULL,after_state jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now())`,
  );
  await db.execute(
    sql`ALTER TABLE studio_billing_customers ADD COLUMN IF NOT EXISTS access_source text NOT NULL DEFAULT 'subscription'`,
  );
  await db.execute(
    sql`CREATE OR REPLACE FUNCTION studio_billing_access_source_guard() RETURNS trigger LANGUAGE plpgsql AS $guard$ BEGIN IF NEW.stripe_subscription_id IS NOT NULL THEN NEW.access_source='subscription'; END IF; RETURN NEW; END $guard$`,
  );
  await db.execute(
    sql`DO $guard$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='studio_billing_access_source_guard_trigger') THEN CREATE TRIGGER studio_billing_access_source_guard_trigger BEFORE INSERT OR UPDATE ON studio_billing_customers FOR EACH ROW EXECUTE FUNCTION studio_billing_access_source_guard(); END IF; END $guard$`,
  );
  await refreshAdminState();
}
