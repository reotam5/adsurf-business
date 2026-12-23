// Route-level integration test: real Fastify + fastify-raw-body + real better-auth session
// cookies against real Postgres, with a FAKE Stripe provider injected via deps (no live
// Stripe, no network). Covers auth, suspension, effects/policy gates, checkout idempotency,
// and exact raw-body webhook behavior (dedupe/replay/tamper).
// Run: DATABASE_URL=postgres://test:test@127.0.0.1:55439/postgres NODE_ENV=development tsx route-test.ts
process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "route-test-secret-0123456789abcdef0123456789";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";

if (!process.env.DATABASE_URL || new URL(process.env.DATABASE_URL).pathname !== "/adsurf_billing_qa2698")
  throw new Error("Exact QA database required before any SQL");

const pg = postgres(process.env.DATABASE_URL!, { max: 4 });

let pass = 0,
  failCount = 0;

const ok = (name: string, cond: boolean, extra = "") => {
  if (cond) {
    pass++;
    console.log(`ok   ${name}`);
  } else {
    failCount++;
    console.log(`FAIL ${name} ${extra}`);
  }
};

for (const t of [
  "studio_money_entitlements",
  "studio_money_payment_events",
  "studio_money_orders",
  "studio_billing_quotes",
  "studio_billing_tickets",
  "studio_billing_customers",
  "studio_billing_checkout_intents",
  "studio_billing_stripe_events",
  "studio_billing_ledger",
  "studio_billing_lots",
  "studio_workflow_purchases",
  "studio_creator_balances",
  "studio_creator_earnings_ledger",
  "studio_user_suspensions",
  "studio_workflows",
  "session",
  "account",
  "verification",
  "user",
])
  await pg.unsafe(`DROP TABLE IF EXISTS "${t}" CASCADE`);

await pg`CREATE TABLE "user" (id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE, email_verified boolean NOT NULL DEFAULT false, image text, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now())`;

await pg`CREATE TABLE session (id text PRIMARY KEY, expires_at timestamp NOT NULL, token text NOT NULL UNIQUE, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(), ip_address text, user_agent text, user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE)`;

await pg`CREATE TABLE studio_workflows (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id text NOT NULL REFERENCES "user"(id), name text NOT NULL, visibility text NOT NULL DEFAULT 'private', status text NOT NULL DEFAULT 'active', version integer NOT NULL DEFAULT 1, price_credits integer NOT NULL DEFAULT 0)`;

await pg`CREATE TABLE studio_user_suspensions (user_id text PRIMARY KEY REFERENCES "user"(id), reason text NOT NULL, suspended_by text, created_at timestamp NOT NULL DEFAULT now())`;

await pg.unsafe(readFileSync(new URL("./migration.sql", import.meta.url).pathname, "utf8"));

await pg.unsafe(readFileSync(new URL("./money-migration.sql", import.meta.url).pathname, "utf8"));

await pg.unsafe(readFileSync(new URL("./pack-refunds-migration.sql", import.meta.url).pathname, "utf8"));

await pg`INSERT INTO "user" (id, name, email, email_verified) VALUES ('U1','Buyer','b@x.jp', true), ('U2','Seller','s@x.jp', true)`;

const [W] =
  await pg`INSERT INTO studio_workflows (owner_id, name, visibility, status, version, price_credits) VALUES ('U2','Test WF','public','active',3,0) RETURNING id`;

await pg`INSERT INTO session (id, token, expires_at, user_id) VALUES ('s1','tok_u1', now() + interval '1 day', 'U1'), ('s2','tok_u2', now() + interval '1 day', 'U2')`;

const { registerNodeBillingRoutes } = await import("./routes.js");
const { BILLING_POLICY } = await import("./catalog.js");
const { resetMoneySchemaProbeForTests } = await import("./money-stripe.js");
const { sql } = await import("../db/index.js");

const SECRET = process.env.BETTER_AUTH_SECRET!;

const cookieFor = (token: string) =>
  `better-auth.session_token=${encodeURIComponent(token + "." + createHmac("sha256", SECRET).update(token).digest("base64"))}`;

const sessions: Record<string, any> = {};
const pis: Record<string, any> = {};
let createCalls = 0;

const fakeClient: any = {
  checkout: {
    sessions: {
      create: async (params: any, opts: any) => {
        createCalls++;
        if (opts?.idempotencyKey) {
          const dupe = Object.values(sessions).find((x: any) => x._idem === opts.idempotencyKey);
          if (dupe) return dupe;
        }

        const id = `cs_rt_${createCalls}_${randomUUID().slice(0, 8)}`;
        const s = {
          id,
          _idem: opts?.idempotencyKey,
          url: `https://checkout.stripe.test/${id}`,
          status: "open",
          payment_status: "unpaid",
          payment_intent: null,
          ...params,
        };
        sessions[id] = s;
        return s;
      },
      retrieve: async (id: string) => {
        const s = sessions[id];
        if (!s) throw new Error("No such session");
        return s;
      },
      list: async (params: any) => ({
        object: "list",
        data: Object.values(sessions)
          .filter((x: any) => !params?.payment_intent || x.payment_intent === params.payment_intent)
          .slice(0, params?.limit ?? 10),
        has_more: false,
      }),
    },
  },
  paymentIntents: {
    retrieve: async (id: string) => {
      const p = pis[id];
      if (!p) throw new Error("No such payment_intent");
      return p;
    },
  },
  webhooks: {
    constructEvent: (raw: Buffer | string, sig: string, secret: string) => {
      if (sig !== "valid_sig" || secret !== "whsec_test") throw new Error("bad signature");
      return JSON.parse(Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw));
    },
  },
};

const Fastify = (await import("fastify")).default;
const rawBody = (await import("fastify-raw-body")).default;
const app = Fastify({ logger: false });

await app.register(rawBody, { field: "rawBody", global: false, runFirst: true });

registerNodeBillingRoutes(app, {
  isUserSuspended: async (uid: string) =>
    Boolean((await pg`SELECT user_id FROM studio_user_suspensions WHERE user_id = ${uid}`).length),
  lookupWorkflow: async (id: string) => {
    const [w] = await pg`SELECT * FROM studio_workflows WHERE id = ${id}`;
    if (!w) return null;
    const [sus] = await pg`SELECT user_id FROM studio_user_suspensions WHERE user_id = ${w.owner_id}`;
    return {
      id: w.id,
      ownerId: w.owner_id,
      priceCredits: w.price_credits,
      visibility: w.visibility,
      status: w.status,
      sellerSuspended: Boolean(sus),
      priceJpy: 1500,
      name: w.name,
      version: w.version,
    } as any;
  },
  getStripeClient: async () => fakeClient,
  getWebhookSecret: async () => "whsec_test",
});

const post = (url: string, body: any, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url, payload: body, headers: { "content-type": "application/json", ...headers } });

const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: "GET", url, headers });
const U1 = { cookie: cookieFor("tok_u1") };
const U2 = { cookie: cookieFor("tok_u2") };

// ---------- auth ----------
let r = await post("/api/studio/billing/workflow-checkout", { workflowId: W.id });

ok("R1 no cookie -> 401", r.statusCode === 401);

r = await post(
  "/api/studio/billing/workflow-checkout",
  { workflowId: W.id },
  { cookie: "better-auth.session_token=forged" },
);

ok("R2 forged/unsigned cookie -> 401", r.statusCode === 401);

r = await post(
  "/api/studio/billing/workflow-checkout",
  { workflowId: W.id },
  { cookie: cookieFor("tok_u1").replace(/.$/, "A") },
);

ok("R3 bad signature -> 401", r.statusCode === 401);

r = await get("/api/studio/billing/balance", U1);

ok("R4 valid session accepted (balance 200)", r.statusCode === 200);

// ---------- gates ----------
r = await post("/api/studio/billing/workflow-checkout", { workflowId: W.id }, U1);

ok(
  "R5 effects OFF -> 503 stripe_effects_not_enabled",
  r.statusCode === 503 && r.json().error.code === "stripe_effects_not_enabled",
);

process.env.STUDIO_BILLING_EFFECTS_ENABLED = "true";

await pg`INSERT INTO studio_user_suspensions (user_id, reason) VALUES ('U1','test')`;

r = await post("/api/studio/billing/workflow-checkout", { workflowId: W.id }, U1);

ok("R6 suspended buyer -> 403 user_suspended", r.statusCode === 403 && r.json().error.code === "user_suspended");

await pg`DELETE FROM studio_user_suspensions WHERE user_id = 'U1'`;

r = await post("/api/studio/billing/workflow-checkout", { workflowId: W.id }, U1);

ok(
  "R7 policy OFF -> 409, ZERO provider calls",
  r.statusCode === 409 && r.json().error.code === "workflow_cash_policy_unconfirmed" && createCalls === 0,
);

(BILLING_POLICY as any).workflowCashPriceUnitConfirmed = true;

(BILLING_POLICY as any).workflowCashCurrencyConfirmed = true;

r = await post("/api/studio/billing/workflow-checkout", { workflowId: randomUUID() }, U1);

ok("R8 unknown workflow -> 404", r.statusCode === 404 && r.json().error.code === "workflow_not_found");

r = await post("/api/studio/billing/workflow-checkout", { workflowId: W.id }, U2); // U2 is the seller

ok("R9 self purchase -> 409", r.statusCode === 409 && r.json().error.code === "self_purchase");

// ---------- checkout happy path + HTTP-level idempotency ----------
r = await post("/api/studio/billing/workflow-checkout", { workflowId: W.id }, U1);

ok(
  "R10 checkout 200 with provider URL",
  r.statusCode === 200 &&
    typeof r.json().checkout?.url === "string" &&
    r.json().checkout.url.startsWith("https://checkout.stripe.test/"),
);

const orderId = r.json().checkout.orderId;
const sessId = r.json().checkout.id;
const rB = await post("/api/studio/billing/workflow-checkout", { workflowId: W.id }, U1);

ok(
  "R11 HTTP retry returns same session, one provider create",
  rB.statusCode === 200 && rB.json().checkout.id === sessId && createCalls === 1,
);

const [oRow] =
  await pg`SELECT status, provider_checkout_session_id, price_minor, currency FROM studio_money_orders WHERE id = ${orderId}`;

ok(
  "R12 durable order pending + session bound + price snapshot",
  oRow.status === "pending" &&
    oRow.provider_checkout_session_id === sessId &&
    Number(oRow.price_minor) === 1500 &&
    oRow.currency === "JPY",
);

// ---------- catalog capability ----------
r = await get("/api/studio/billing/catalog", U1);

ok(
  "R13 catalog capability true when effects+policy on",
  r.statusCode === 200 && r.json().workflowPurchasesEnabled === true,
);

delete process.env.STUDIO_BILLING_EFFECTS_ENABLED;

r = await get("/api/studio/billing/catalog", U1);

const c13 = r.json();

ok(
  "R14 catalog capability false + note when effects off",
  c13.workflowPurchasesEnabled === false &&
    typeof c13.workflowPurchaseNote === "string" &&
    c13.purchasesEnabled === false,
);

process.env.STUDIO_BILLING_EFFECTS_ENABLED = "true";

// ---------- webhook over real HTTP with exact raw body ----------
const markPaid = (sessionId: string, piId: string, amount: number) => {
  const s = sessions[sessionId];
  s.status = "complete";
  s.payment_status = "paid";
  s.amount_total = amount;
  s.currency = "jpy";
  s.payment_intent = piId;
  pis[piId] = { id: piId, metadata: s.payment_intent_data?.metadata ?? {} };
};

const webhook = (evt: any, sig = "valid_sig") =>
  app.inject({
    method: "POST",
    url: "/api/studio/billing/webhook",
    payload: JSON.stringify(evt),
    headers: { "content-type": "application/json", "stripe-signature": sig },
  });

r = await webhook({ id: "e0", type: "ping", data: { object: {} } });

ok("W1 webhook OFF -> 503 webhook_disabled", r.statusCode === 503 && r.json().error.code === "webhook_disabled");

process.env.STUDIO_BILLING_WEBHOOK_ENABLED = "true";

r = await webhook({ id: "e0", type: "ping", data: { object: {} } }, "bad_sig");

ok("W2 bad signature -> 400 invalid_signature", r.statusCode === 400 && r.json().error.code === "invalid_signature");

r = await webhook({ id: "e0", type: "ping", livemode: true, data: { object: {} } });

ok("W3 livemode -> 400 unexpected_livemode", r.statusCode === 400 && r.json().error.code === "unexpected_livemode");

markPaid(sessId, "pi_rt1", 1500);

const evtPaid = {
  id: "evt_http_1",
  type: "checkout.session.completed",
  livemode: false,
  data: { object: { id: sessId, metadata: sessions[sessId].metadata } },
};

r = await webhook(evtPaid);

const [oPaid] = await pg`SELECT status, provider_payment_id FROM studio_money_orders WHERE id = ${orderId}`;
const [recEvt] = await pg`SELECT outcome, detail FROM studio_billing_stripe_events WHERE event_id = 'evt_http_1'`;

ok(
  "W4 exact raw-body paid delivery -> 200, order paid_reconcile, outcome recorded",
  r.statusCode === 200 &&
    r.json().received === true &&
    oPaid.status === "paid_reconcile" &&
    oPaid.provider_payment_id === "pi_rt1" &&
    recEvt.outcome === "processed" &&
    String(recEvt.detail).includes("purchased_version_policy_unresolved"),
);

r = await webhook(evtPaid);

ok("W5 exact redelivery -> duplicate:true, no reprocessing", r.statusCode === 200 && r.json().duplicate === true);

const tampered = { ...evtPaid, data: { object: { ...evtPaid.data.object, amount_total: 1 } } };

r = await webhook(tampered);

const [oPaid2] = await pg`SELECT status FROM studio_money_orders WHERE id = ${orderId}`;

const [cnt] =
  await pg`SELECT count(*)::int AS n FROM studio_money_payment_events WHERE provider_event_id = 'evt_http_1'`;

ok(
  "W6 tampered same-id redelivery -> duplicate, state untouched",
  r.statusCode === 200 && r.json().duplicate === true && oPaid2.status === "paid_reconcile" && cnt.n === 1,
);

const evtRefund = {
  id: "evt_http_ref",
  type: "charge.refunded",
  livemode: false,
  data: { object: { payment_intent: "pi_rt1", amount_refunded: 1500, currency: "jpy" } },
};

r = await webhook(evtRefund);

const [oRef] = await pg`SELECT status FROM studio_money_orders WHERE id = ${orderId}`;

ok("W7 refund via HTTP -> order refunded, no auto-revoke", r.statusCode === 200 && oRef.status === "refunded");

r = await webhook({
  id: "evt_http_x",
  type: "checkout.session.completed",
  livemode: false,
  data: { object: { id: "cs_unknown", metadata: { kind: "workflow_cash", orderId: randomUUID() } } },
});

ok(
  "W8 unknown money order -> 200 recorded skip",
  r.statusCode === 200 && r.json().received === true && r.json().skipped === "unknown_money_order",
);

// ---------- v7.3: schema regression while money events arrive (HTTP evidence) ----------
for (const t of ["studio_money_entitlements", "studio_money_payment_events", "studio_money_orders"])
  await pg.unsafe(`DROP TABLE IF EXISTS ${t} CASCADE`);

resetMoneySchemaProbeForTests();

r = await webhook({
  id: "evt_http_nr1",
  type: "checkout.session.completed",
  livemode: false,
  data: { object: { id: "cs_nr", metadata: { kind: "workflow_cash", orderId: randomUUID() } } },
});

const [nrEvt1] = await pg`SELECT count(*)::int AS n FROM studio_billing_stripe_events WHERE event_id = 'evt_http_nr1'`;

ok(
  "W9 money-claimed completion on dropped schema -> 500 retryable, NOT acknowledged (no event row)",
  r.statusCode === 500 && r.json().error.code === "webhook_failed" && nrEvt1.n === 0,
);

r = await webhook({
  id: "evt_http_nr2",
  type: "checkout.session.completed",
  livemode: false,
  data: { object: { id: "cs_pack_nr", metadata: { userId: "U1", itemKey: "pack_small" } } },
});

ok("W10 non-money session on dropped schema -> 200 fall-through to pack path", r.statusCode === 200);

r = await webhook({
  id: "evt_http_nr3",
  type: "charge.refunded",
  livemode: false,
  data: { object: { payment_intent: "pi_rt1", amount_refunded: 1500, currency: "jpy" } },
});

const [nrEvt3] = await pg`SELECT count(*)::int AS n FROM studio_billing_stripe_events WHERE event_id = 'evt_http_nr3'`;

ok(
  "W11 money-claimed refund on dropped schema -> 500 retryable, NOT acknowledged",
  r.statusCode === 500 && nrEvt3.n === 0,
);

pis["pi_unowned_rt"] = { id: "pi_unowned_rt", metadata: {} };

r = await webhook({
  id: "evt_http_nr4",
  type: "charge.refunded",
  livemode: false,
  data: { object: { payment_intent: "pi_unowned_rt", amount_refunded: 1, currency: "jpy" } },
});

ok("W12 refund of unowned PI on dropped schema -> 200 processed no-op", r.statusCode === 200);

await sql.end();

await pg.end();

console.log(`\n${pass} passed, ${failCount} failed`);

process.exit(failCount ? 1 : 0);
