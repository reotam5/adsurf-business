// LIVE-MODE mock fullflow for the USD plan-sale lane: real Fastify + real Postgres + a FAKE
// LIVE Stripe provider (livemode: true everywhere) injected via deps. No network, no real
// Stripe objects, no charges. Verifies production-lane behavior end to end:
//   publish (immutable reviewed draft -> 1 product + 2 prices, idempotent resume),
//   embedded checkout creation, webhook lane gating (test-mode events refused),
//   checkout.session.completed + invoice.paid fulfillment, exact sale binding, monthly
//   credit grant + renewal reset semantics, tamper/dedupe handling, lifecycle cancel/delete.
// Run: DATABASE_URL=postgres://test:test@127.0.0.1:55439/postgres NODE_ENV=development tsx live-readiness-test.ts
// (NODE_ENV stays development so no managed secret is read; the LIVE lane is simulated by
// the injected provider + getExpectedLivemode: () => true.)
process.env.NODE_ENV = "development"; // explicit: the LIVE lane is simulated by the injected provider + seam, never by NODE_ENV

process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "live-test-secret-0123456789abcdef0123456789";

process.env.STUDIO_BILLING_EFFECTS_ENABLED = "true";

process.env.STUDIO_BILLING_WEBHOOK_ENABLED = "true";

process.env.STUDIO_PLAN_SALES_ENABLED = "1";

process.env.STUDIO_USD_PACK_SALES_ENABLED = "1";

process.env.STRIPE_TEST_PUBLISHABLE_KEY = process.env.STRIPE_TEST_PUBLISHABLE_KEY ?? "pk_test_placeholder";
import { createHmac, randomUUID } from "node:crypto";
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
  "studio_plan_sale_credit_periods",
  "studio_plan_sale_subscriptions",
  "studio_plan_sales",
  "studio_money_entitlements",
  "studio_money_payment_events",
  "studio_money_orders",
  "studio_billing_quotes",
  "studio_billing_tickets",
  "studio_billing_customers",
  "studio_billing_checkout_intents",
  "studio_billing_stripe_events",
  "studio_billing_pending_events",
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

await pg.unsafe(readFileSync(new URL("./migration.sql", import.meta.url).pathname, "utf8"));

await pg.unsafe(readFileSync(new URL("./money-migration.sql", import.meta.url).pathname, "utf8"));

await pg.unsafe(readFileSync(new URL("./plan-sales-migration.sql", import.meta.url).pathname, "utf8"));

await pg.unsafe(readFileSync(new URL("./pending-events-migration.sql", import.meta.url).pathname, "utf8"));

// Full current schema chain: the persisted migrations, not ephemeral test setup.
await pg.unsafe(readFileSync(new URL("./money-marketplace-migration.sql", import.meta.url).pathname, "utf8"));

await pg.unsafe("DROP TABLE IF EXISTS studio_billing_pack_refunds");

await pg.unsafe(readFileSync(new URL("./pack-refunds-migration.sql", import.meta.url).pathname, "utf8"));

await pg`INSERT INTO "user" (id, name, email, email_verified) VALUES ('U1','Buyer','b@x.jp', true)`;

await pg`INSERT INTO session (id, token, expires_at, user_id) VALUES ('s1','tok_u1', now() + interval '1 day', 'U1')`;

const { registerNodeBillingRoutes } = await import("./routes.js");
const { savePlanSaleDraft, publishPlanSale, readPlanSale } = await import("./plan-sales.js");
const { grantPlanSaleMonth } = await import("./plan-sale-credits.js");
const { debitCredits, GENERATION_LOT_ORDER } = await import("./ledger.js");
const { sql, db } = await import("../db/index.js");
const { initializeAdminState } = await import("../node-studio/admin-state.js");

await initializeAdminState();

const SECRET = process.env.BETTER_AUTH_SECRET!;

const cookieFor = (token: string) =>
  `better-auth.session_token=${encodeURIComponent(token + "." + createHmac("sha256", SECRET).update(token).digest("base64"))}`;

const { auth } = await import("../auth.js");
const { makeSignature } = await import("better-auth/crypto");
const authContext = await auth.$context;
const qaSession = await authContext.internalAdapter.createSession("U1");

const U1 = {
  cookie:
    authContext.authCookies.sessionToken.name +
    "=" +
    encodeURIComponent(qaSession.token + "." + (await makeSignature(qaSession.token, authContext.secret))),
};

// ---------- Fake LIVE provider (livemode: true on every object) ----------
const liveSessions: Record<string, any> = {};
const livePis: Record<string, any> = {};
const liveSubs: Record<string, any> = {};
const createdProducts: any[] = [];
const createdPrices: any[] = [];
let seq = 0;

const idemReplay = <T extends { _idem?: string }>(pool: T[], key?: string): T | undefined =>
  key ? pool.find((x) => x._idem === key) : undefined;

const fakeLive: any = {
  products: {
    create: async (params: any, opts: any) => {
      const dupe = idemReplay(createdProducts, opts?.idempotencyKey);
      if (dupe) return dupe;
      const p = { id: `prod_live_${++seq}`, _idem: opts?.idempotencyKey, livemode: true, ...params };
      createdProducts.push(p);
      return p;
    },
  },
  prices: {
    create: async (params: any, opts: any) => {
      const dupe = idemReplay(createdPrices, opts?.idempotencyKey);
      if (dupe) return dupe;
      const p = { id: `price_live_${++seq}`, _idem: opts?.idempotencyKey, livemode: true, active: true, ...params };
      createdPrices.push(p);
      return p;
    },
    list: async (params: any) => ({
      object: "list",
      data: createdPrices
        .filter(
          (p) =>
            (!params?.lookup_keys || params.lookup_keys.includes(p.lookup_key)) &&
            (params?.active === undefined || p.active === params.active),
        )
        .slice(0, params?.limit ?? 10),
      has_more: false,
    }),
  },
  customers: {
    create: async (params: any, opts: any) => ({
      id: `cus_live_U1`,
      _idem: opts?.idempotencyKey,
      livemode: true,
      email: null,
      invoice_settings: {},
      ...params,
    }),
    retrieve: async (id: string) => {
      if (id !== "cus_live_U1") throw new Error("No such customer");
      return { id, livemode: true, email: null, invoice_settings: {} };
    },
    update: async (id: string, params: any) => ({ id, livemode: true, ...params }),
  },
  paymentIntents: {
    retrieve: async (id: string) => {
      const p = livePis[id];
      if (!p) throw new Error("No such payment_intent");
      return p;
    },
  },
  checkout: {
    sessions: {
      list: async (params: any) => ({
        object: "list",
        data: Object.values(liveSessions)
          .filter((x: any) => !params?.payment_intent || x.payment_intent === params.payment_intent)
          .slice(0, params?.limit ?? 10),
        has_more: false,
      }),
      listLineItems: async (id: string) => {
        const s = liveSessions[id];
        if (!s) throw new Error("No such session");
        return { object: "list", data: s._lines ?? [], has_more: false };
      },
      create: async (params: any, opts: any) => {
        const dupe = idemReplay(Object.values(liveSessions), opts?.idempotencyKey);
        if (dupe) return dupe;
        const id = `cs_live_${++seq}${randomUUID().replaceAll("-", "").slice(0, 8)}`;
        const s = {
          id,
          _idem: opts?.idempotencyKey,
          object: "checkout.session",
          livemode: true,
          url: null,
          client_secret: `sec_${id}`,
          status: "open",
          payment_status: "unpaid",
          ...params,
        };
        liveSessions[id] = s;
        return s;
      },
      retrieve: async (id: string, opts: any) => {
        const s = liveSessions[id];
        if (!s) throw new Error("No such session");
        return opts?.expand?.includes("payment_intent")
          ? { ...s, payment_intent: livePis[s.payment_intent] ?? s.payment_intent }
          : s;
      },
      expire: async (id: string) => {
        const s = liveSessions[id];
        if (!s) throw new Error("No such session");
        s.status = "expired";
        return s;
      },
    },
  },
  subscriptions: {
    retrieve: async (id: string) => {
      const sub = liveSubs[id];
      if (!sub) throw new Error("No such subscription");
      return sub;
    },
    update: async (id: string, params: any) => {
      const sub = liveSubs[id];
      if (!sub) throw new Error("No such subscription");
      Object.assign(sub, params);
      return sub;
    },
  },
  webhooks: {
    constructEvent: (raw: Buffer | string, sig: string, secret: string) => {
      if (sig !== "valid_live_sig" || secret !== "whsec_live") throw new Error("bad signature");
      return JSON.parse(Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw));
    },
  },
};

const Fastify = (await import("fastify")).default;
const rawBody = (await import("fastify-raw-body")).default;
const app = Fastify({ logger: true }); // keep on: a 500 must print the real stack

await app.register(rawBody, { field: "rawBody", global: false, runFirst: true });

registerNodeBillingRoutes(app, {
  isUserSuspended: async () => false,
  getStripeClient: async () => fakeLive,
  getWebhookSecret: async () => "whsec_live",
  getExpectedLivemode: async () => true, // simulate the PRODUCTION lane
});

const post = (url: string, body: any, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url, payload: body, headers: { "content-type": "application/json", ...headers } });

const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: "GET", url, headers });
const eventSec = () => Math.floor(Date.now() / 1000);

const webhook = (evt: any, sig = "valid_live_sig") =>
  app.inject({
    method: "POST",
    url: "/api/studio/billing/webhook",
    payload: JSON.stringify(evt),
    headers: { "content-type": "application/json", "stripe-signature": sig },
  });

// ---------- L1/L2: publish an approved-term draft (USD Pro $49/mo, $39/mo annual, 1,100cr) ----------
const TERMS = {
  currency: "usd",
  monthlyPriceCents: 4900,
  annualMonthlyPriceCents: 3900,
  monthlyCompareCents: 5900,
  annualMonthlyCompareCents: 5900,
  monthlyCredits: 1100,
  annualMonthlyCredits: 1100,
};

const draft = await savePlanSaleDraft("plan_mid", TERMS);

ok("L1 draft saved with immutable identity", typeof draft.id === "string" && draft.status === "draft");

const pub1 = await publishPlanSale(fakeLive, "plan_mid", String(draft.id));

ok(
  "L2 publish created exactly 1 product + 2 prices (month+year)",
  pub1.changed === true && createdProducts.length === 1 && createdPrices.length === 2,
);

const pMonth = createdPrices.find((p) => p.recurring?.interval === "month");
const pYear = createdPrices.find((p) => p.recurring?.interval === "year");

ok(
  "L3 amounts: $49 monthly, $468 annual charge ($39/mo equivalent), usd",
  pMonth?.unit_amount === 4900 &&
    pYear?.unit_amount === 46800 &&
    pMonth?.currency === "usd" &&
    pYear?.currency === "usd",
);

ok(
  "L4 idempotency keys bind the reviewed sale row",
  createdProducts[0]._idem === `studio-sale-product:${draft.id}` &&
    pMonth?._idem === `studio-sale-price:${draft.id}:month` &&
    pYear?._idem === `studio-sale-price:${draft.id}:year`,
);

ok(
  "L5 published row carries both price ids",
  String((pub1.sale as any).monthly_stripe_price_id) === pMonth.id &&
    String((pub1.sale as any).annual_stripe_price_id) === pYear.id,
);

const before = createdProducts.length + createdPrices.length;
const pub2 = await publishPlanSale(fakeLive, "plan_mid", String(draft.id));

ok(
  "L6 retry same reviewed id: changed:false, ZERO new provider objects",
  pub2.changed === false && createdProducts.length + createdPrices.length === before,
);

// ---------- L3: embedded checkout for the published USD plan ----------
let r = await post("/api/studio/billing/checkout", { item: "plan_mid", interval: "month" });

ok("L7 no cookie -> 401", r.statusCode === 401);

r = await post("/api/studio/billing/checkout", { item: "plan_mid", interval: "month" }, U1);

const sess = Object.values(liveSessions)[0] as any;

ok(
  "L8 checkout 200, embedded clientSecret, publishable key",
  r.statusCode === 200 &&
    typeof r.json().checkout?.clientSecret === "string" &&
    r.json().checkout?.publishableKey === "pk_test_placeholder",
);

ok(
  "L9 session: subscription mode, published USD price, bound metadata",
  sess?.mode === "subscription" &&
    sess?.ui_mode === "embedded" &&
    sess?.line_items?.[0]?.price === pMonth.id &&
    sess?.metadata?.userId === "U1" &&
    sess?.metadata?.itemKey === "plan_mid" &&
    sess?.subscription_data?.metadata?.userId === "U1",
);

ok(
  "L10 session carries live customer + idempotency key = durable intent",
  sess?.customer === "cus_live_U1" && typeof sess?._idem === "string" && sess._idem.startsWith("studio-intent:"),
);

// ---------- L4/L5: webhook lane gating ----------
r = await webhook({ id: "evt_t1", created: eventSec(), type: "ping", livemode: false, data: { object: {} } });

ok(
  "L11 TEST-mode event on LIVE lane -> 400 unexpected_livemode",
  r.statusCode === 400 && r.json().error.code === "unexpected_livemode",
);

r = await webhook({ id: "evt_t2", created: eventSec(), type: "ping", livemode: true, data: { object: {} } }, "bad_sig");

ok("L12 bad signature -> 400 invalid_signature", r.statusCode === 400 && r.json().error.code === "invalid_signature");

// ---------- L6: checkout.session.completed (live) ----------
// Anchor: 1st of the current UTC month so the grant window contains "now".
const now = new Date();
const anchorSec = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0) / 1000);
const nextMonthSec = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0) / 1000);
const monthAfterSec = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1, 0, 0, 0) / 1000);
const subId = `sub_live_${randomUUID().slice(0, 8)}`;

sess.status = "complete";

sess.payment_status = "paid";

sess.currency = "usd";

sess.amount_subtotal = 4900;

sess.amount_total = 4900;

sess.total_details = { amount_tax: 0, amount_discount: 0, amount_shipping: 0 };

sess.subscription = subId;

sess.customer = "cus_live_U1";

liveSubs[subId] = {
  id: subId,
  object: "subscription",
  livemode: true,
  status: "active",
  customer: "cus_live_U1",
  metadata: { userId: "U1", itemKey: "plan_mid" },
  billing_cycle_anchor: anchorSec,
  cancel_at_period_end: false,
  items: {
    object: "list",
    data: [{ price: { id: pMonth.id }, quantity: 1, current_period_end: nextMonthSec }],
    has_more: false,
  },
};

r = await webhook({
  id: "evt_live_co",
  created: eventSec(),
  type: "checkout.session.completed",
  livemode: true,
  data: { object: sess },
});

const [custRow] =
  await pg`SELECT plan_key, stripe_subscription_id, stripe_test_customer_id FROM studio_billing_customers WHERE user_id = 'U1'`;

const [coEvt] = await pg`SELECT outcome, livemode FROM studio_billing_stripe_events WHERE event_id = 'evt_live_co'`;

ok(
  "L13 live checkout.session.completed processed; plan bound",
  r.statusCode === 200 &&
    custRow?.plan_key === "plan_mid" &&
    custRow?.stripe_subscription_id === subId &&
    custRow?.stripe_test_customer_id === "cus_live_U1",
);

ok("L14 event row records REAL livemode true", coEvt?.outcome === "processed" && coEvt?.livemode === true);

r = await webhook({
  id: "evt_live_co",
  created: eventSec(),
  type: "checkout.session.completed",
  livemode: true,
  data: { object: sess },
});

ok("L15 redelivery -> duplicate:true, no reprocessing", r.statusCode === 200 && r.json().duplicate === true);

// ---------- L8: invoice.paid (live) -> sale binding + first month grant ----------
const invoice0 = {
  id: `in_live_0`,
  object: "invoice",
  livemode: true,
  status: "paid",
  currency: "usd",
  amount_paid: 4900,
  amount_due: 4900,
  amount_remaining: 0,
  total: 4900,
  subtotal: 4900,
  total_excluding_tax: 4900,
  subtotal_excluding_tax: 4900,
  amount_shipping: 0,
  starting_balance: 0,
  pre_payment_credit_notes_amount: 0,
  post_payment_credit_notes_amount: 0,
  total_discount_amounts: [],
  total_pretax_credit_amounts: [],
  total_taxes: [],
  customer: "cus_live_U1",
  parent: { subscription_details: { subscription: subId } },
  lines: {
    object: "list",
    has_more: false,
    data: [
      {
        pricing: { price_details: { price: pMonth.id } },
        quantity: 1,
        amount: 4900,
        currency: "usd",
        period: { start: anchorSec, end: nextMonthSec },
      },
    ],
  },
};

r = await webhook({
  id: "evt_live_ip0",
  created: eventSec(),
  type: "invoice.paid",
  livemode: true,
  data: { object: invoice0 },
});

const [binding] =
  await pg`SELECT plan_key, billing_interval, monthly_credits, stripe_price_id FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id = ${subId}`;

const [grant] =
  await pg`SELECT amount, lot, entry_type FROM studio_billing_ledger WHERE user_id = 'U1' AND entry_type = 'grant_plan_monthly'`;

const [cust2] = await pg`SELECT plan_current_period_end FROM studio_billing_customers WHERE user_id = 'U1'`;

ok(
  "L16 live invoice.paid processed; immutable sale binding recorded",
  r.statusCode === 200 &&
    binding?.plan_key === "plan_mid" &&
    binding?.billing_interval === "month" &&
    Number(binding?.monthly_credits) === 1100 &&
    binding?.stripe_price_id === pMonth.id,
);

ok("L17 first month: 1,100 plan credits granted", Number(grant?.amount) === 1100 && grant?.lot === "plan");

ok(
  "L18 plan_current_period_end = verified line period end",
  cust2 && Math.floor(new Date(cust2.plan_current_period_end).getTime() / 1000) === nextMonthSec,
);

r = await webhook({
  id: "evt_live_ip0",
  created: eventSec(),
  type: "invoice.paid",
  livemode: true,
  data: { object: invoice0 },
});

ok("L19 invoice redelivery -> duplicate:true", r.statusCode === 200 && r.json().duplicate === true);

// ---------- L9: tampered invoice -> permanent skip, no grant ----------
const tampered = {
  ...invoice0,
  id: "in_live_bad",
  amount_paid: 1,
  total: 1,
  amount_due: 1,
  lines: { ...invoice0.lines, data: [{ ...invoice0.lines.data[0], amount: 1 }] },
};

r = await webhook({
  id: "evt_live_bad",
  created: eventSec(),
  type: "invoice.paid",
  livemode: true,
  data: { object: tampered },
});

const [badEvt] = await pg`SELECT outcome, detail FROM studio_billing_stripe_events WHERE event_id = 'evt_live_bad'`;

const [grants] =
  await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id = 'U1' AND entry_type = 'grant_plan_monthly'`;

ok(
  "L20 amount-tampered invoice -> 200 recorded permanent skip, ZERO extra grants",
  r.statusCode === 200 &&
    badEvt?.outcome === "skipped" &&
    badEvt?.detail === "sale_invoice_mismatch" &&
    grants?.n === 1,
);

// ---------- L10: realistic renewal -> binding extends, THEN next month grants with reset ----------
// A next-month grant can only apply after a RENEWAL invoice.paid extends the binding
// (grantPlanSaleMonth requires plan_current_period_end > now; invoice0 paid through nextMonthSec).
const invoice1 = {
  ...invoice0,
  id: "in_live_1",
  lines: {
    ...invoice0.lines,
    data: [{ ...invoice0.lines.data[0], period: { start: nextMonthSec, end: monthAfterSec } }],
  },
};

r = await webhook({
  id: "evt_live_ip1",
  created: eventSec(),
  type: "invoice.paid",
  livemode: true,
  data: { object: invoice1 },
});

const [binding1] =
  await pg`SELECT paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id = ${subId}`;

const [grants1] =
  await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id = 'U1' AND entry_type = 'grant_plan_monthly'`;

ok(
  "L21 renewal invoice.paid processed; binding extended to next period; internal grant already_granted (still 1)",
  r.statusCode === 200 &&
    binding1 &&
    Math.floor(new Date(binding1.paid_through).getTime() / 1000) === monthAfterSec &&
    grants1?.n === 1,
);

// Debit ~800 so the reset is observable: 300 -> 1,100 proves replace; 1,400 would prove rollover.
await db.transaction(async (tx) => {
  const d = await debitCredits(tx, "U1", {
    amount: 800,
    entryType: "generation",
    idempotencyKey: "qa-debit-l22",
    lotOrder: GENERATION_LOT_ORDER,
    refType: "qa",
    refId: "l22",
  });
  if (!d.applied) throw new Error("qa debit did not apply");
});

const [lotBefore] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id = 'U1' AND lot = 'plan'`;

ok("L22 plan lot debited to 300 before the renewal month", Number(lotBefore?.balance) === 300);

const renewed = await grantPlanSaleMonth(
  "U1",
  subId,
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2)),
);

ok("L23 next-month grant applies inside the extended period", renewed.applied === true);

const [planLot] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id = 'U1' AND lot = 'plan'`;

ok("L24 no rollover: plan lot resets 300 -> 1,100 (replace, not accumulate)", Number(planLot?.balance) === 1100);

// ---------- P1-P6: canonical USD pack lane (approved 350/900/1800, subscriber-gated) ----------
const packPrices: any = {};

for (const [lk, amount] of [
  ["studio_pack_small", 1999],
  ["studio_pack_medium", 4999],
  ["studio_pack_large", 9999],
] as const) {
  packPrices[lk] = await fakeLive.prices.create({
    lookup_key: lk,
    currency: "usd",
    unit_amount: amount,
    type: "one_time",
    recurring: null,
  });
}

r = await get("/api/studio/billing/catalog", U1);

const packs = r.json().packs;

ok(
  "P1 catalog: approved USD packs, correct amounts/credits, subscriber-available",
  packs?.length === 3 &&
    packs[0].currency === "usd" &&
    packs[0].priceUsdCents === 1999 &&
    packs[0].credits === 350 &&
    packs[1].priceUsdCents === 4999 &&
    packs[1].credits === 900 &&
    packs[2].priceUsdCents === 9999 &&
    packs[2].credits === 1800 &&
    packs.every((p: any) => p.available === true) &&
    packs.every((p: any) => p.priceJpy === 0),
  JSON.stringify(packs),
);

r = await post("/api/studio/billing/checkout", { item: "pack_small" }, U1);

const packSess = Object.values(liveSessions).find((x: any) => x.mode === "payment") as any;

ok(
  "P2 pack checkout: payment-mode session, verified USD price, card save (setup_future_usage on_session)",
  r.statusCode === 200 &&
    packSess?.line_items?.[0]?.price === packPrices.studio_pack_small.id &&
    packSess?.payment_intent_data?.setup_future_usage === "on_session" &&
    packSess?.automatic_tax?.enabled === true,
);

packSess.status = "complete";

packSess.payment_status = "paid";

packSess.currency = "usd";

packSess.amount_subtotal = 1999;

packSess.amount_total = 1999;

packSess.total_details = { amount_tax: 0, amount_discount: 0, amount_shipping: 0 };

packSess.payment_intent = "pi_live_pack1";

packSess.customer = "cus_live_U1";

packSess._lines = [
  {
    quantity: 1,
    price: { id: packPrices.studio_pack_small.id },
    currency: "usd",
    amount_subtotal: 1999,
    amount_tax: 0,
    amount_discount: 0,
    amount_total: 1999,
  },
];

livePis["pi_live_pack1"] = {
  id: "pi_live_pack1",
  status: "succeeded",
  livemode: true,
  currency: "usd",
  amount_received: 1999,
  customer: "cus_live_U1",
};

r = await webhook({
  id: "evt_live_pack",
  created: eventSec(),
  type: "checkout.session.completed",
  livemode: true,
  data: { object: packSess },
});

const [packGrant] =
  await pg`SELECT amount, lot, entry_type FROM studio_billing_ledger WHERE user_id = 'U1' AND entry_type = 'purchase_pack'`;

const [packIntent] = await pg`SELECT status FROM studio_billing_checkout_intents WHERE session_id = ${packSess.id}`;

ok(
  "P3 live pack checkout.session.completed -> 350 pack credits, intent completed",
  r.statusCode === 200 &&
    Number(packGrant?.amount) === 350 &&
    packGrant?.lot === "pack" &&
    packIntent?.status === "completed",
);

r = await webhook({
  id: "evt_live_pack",
  created: eventSec(),
  type: "checkout.session.completed",
  livemode: true,
  data: { object: packSess },
});

ok(
  "P4 pack session redelivery -> duplicate:true, still one grant",
  r.statusCode === 200 && r.json().duplicate === true,
);

const packTampered = {
  ...packSess,
  amount_total: 2000,
  total_details: { amount_tax: 1, amount_discount: 0, amount_shipping: 0 },
};

r = await webhook({
  id: "evt_live_pack_bad",
  created: eventSec(),
  type: "checkout.session.completed",
  livemode: true,
  data: { object: packTampered },
});

const [packBadEvt] =
  await pg`SELECT outcome, detail FROM studio_billing_stripe_events WHERE event_id = 'evt_live_pack_bad'`;

const [packGrants] =
  await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id = 'U1' AND entry_type = 'purchase_pack'`;

ok(
  "P5 unverified-tax pack total -> recorded permanent skip (pack_checkout_mismatch), no extra grant",
  r.statusCode === 200 &&
    packBadEvt?.outcome === "skipped" &&
    packBadEvt?.detail === "pack_checkout_mismatch" &&
    packGrants?.n === 1,
);

r = await webhook({
  id: "evt_live_pack_ref",
  created: eventSec(),
  type: "charge.refunded",
  livemode: true,
  data: { object: { payment_intent: "pi_live_pack1", amount_refunded: 1999, currency: "usd" } },
});

const [packRef] =
  await pg`SELECT kind, amount_minor, currency, status FROM studio_billing_pack_refunds WHERE event_id = 'evt_live_pack_ref'`;

const [packLot] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id = 'U1' AND lot = 'pack'`;

ok(
  "P6 pack refund -> durable owner-visible record, credits UNTOUCHED (policy pending, fail-soft)",
  r.statusCode === 200 &&
    packRef?.kind === "refunded" &&
    Number(packRef?.amount_minor) === 1999 &&
    packRef?.currency === "USD" &&
    packRef?.status === "recorded" &&
    Number(packLot?.balance) === 350,
);

// Independent tax-bearing and canonical-binding regression proofs.
r = await post("/api/studio/billing/checkout", { item: "pack_small" }, U1);

const taxed = Object.values(liveSessions)
  .filter((x: any) => x.mode === "payment")
  .at(-1) as any;

taxed.status = "complete";

taxed.payment_status = "paid";

taxed.currency = "usd";

taxed.amount_subtotal = 1999;

taxed.amount_total = 2239;

taxed.total_details = { amount_tax: 240, amount_discount: 0, amount_shipping: 0 };

taxed.automatic_tax = { enabled: true, status: "complete" };

taxed.customer = "cus_live_U1";

taxed.payment_intent = "pi_live_taxed";

taxed._lines = [
  {
    quantity: 1,
    price: { id: packPrices.studio_pack_small.id },
    currency: "usd",
    amount_subtotal: 1999,
    amount_tax: 240,
    amount_discount: 0,
    amount_total: 2239,
  },
];

livePis.pi_live_taxed = {
  id: "pi_live_taxed",
  status: "succeeded",
  livemode: true,
  currency: "usd",
  amount_received: 2239,
  customer: "cus_live_U1",
};

let negativeSeq = 0;

async function rejectPack(label: string, mutate: () => void, restore: () => void, detail: string) {
  mutate();
  const id = "evt_live_packnegative" + ++negativeSeq;
  const rr = await webhook({
    id,
    created: eventSec(),
    type: "checkout.session.completed",
    livemode: true,
    data: { object: taxed },
  });
  restore();
  const [ev] = await pg`SELECT outcome,detail FROM studio_billing_stripe_events WHERE event_id=${id}`;
  const [n] =
    await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id='U1' AND entry_type='purchase_pack'`;
  ok(
    label,
    rr.statusCode === 200 && ev?.outcome === "skipped" && ev?.detail === detail && n?.n === 1,
    JSON.stringify(ev),
  );
}

await rejectPack(
  "P8 wrong customer refuses without grant",
  () => {
    taxed.customer = "cus_wrong";
  },
  () => {
    taxed.customer = "cus_live_U1";
  },
  "pack_customer_mismatch",
);

await rejectPack(
  "P9 wrong canonical price refuses",
  () => {
    taxed._lines[0].price.id = "price_wrong";
  },
  () => {
    taxed._lines[0].price.id = packPrices.studio_pack_small.id;
  },
  "pack_line_mismatch",
);

await rejectPack(
  "P10 extra canonical line refuses",
  () => {
    taxed._lines.push({ ...taxed._lines[0] });
  },
  () => {
    taxed._lines.pop();
  },
  "pack_line_mismatch",
);

await rejectPack(
  "P11 wrong PI paid total refuses",
  () => {
    livePis.pi_live_taxed.amount_received = 1999;
  },
  () => {
    livePis.pi_live_taxed.amount_received = 2239;
  },
  "pack_payment_mismatch",
);

await rejectPack(
  "P12 wrong PI customer refuses",
  () => {
    livePis.pi_live_taxed.customer = "cus_wrong";
  },
  () => {
    livePis.pi_live_taxed.customer = "cus_live_U1";
  },
  "pack_payment_mismatch",
);

await rejectPack(
  "P15 canonical line tax mismatch refuses",
  () => {
    taxed._lines[0].amount_tax = 241;
  },
  () => {
    taxed._lines[0].amount_tax = 240;
  },
  "pack_line_mismatch",
);

await rejectPack(
  "P16 canonical line discount refuses",
  () => {
    taxed._lines[0].amount_discount = 1;
  },
  () => {
    taxed._lines[0].amount_discount = 0;
  },
  "pack_line_mismatch",
);

r = await webhook({
  id: "evt_live_packtaxed",
  created: eventSec(),
  type: "checkout.session.completed",
  livemode: true,
  data: { object: taxed },
});

const [taxGrant] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='pack'`;

ok(
  "P13 verified nonzero automatic tax grants exactly350, paid2239/base1999",
  r.statusCode === 200 && Number(taxGrant?.balance) === 700,
  r.body,
);

r = await post("/api/studio/billing/checkout/reconcile", { sessionId: taxed.id }, U1);

const [taxGrantAfter] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='pack'`;

ok(
  "P14 reconcile taxed webhook purchase idempotent, no second grant",
  r.statusCode === 200 &&
    r.json().reconcile?.status === "fulfilled" &&
    r.json().reconcile?.newlyGranted === false &&
    Number(taxGrantAfter?.balance) === 700,
  r.body,
);

// MCP and HTTP use the same catalog/checkout implementation. Gate blocks before provider calls.
const appBilling = await import("../node-studio/app/billing.js");
const mcpDeps = { isUserSuspended: async () => false, getStripeClient: async () => fakeLive };
const mcpCatalog = await appBilling.getBillingCatalog({ id: "U1" }, mcpDeps);

ok(
  "P17 MCP catalog shares USD prices and subscriber availability",
  mcpCatalog.packs[0].priceUsdCents === 1999 && mcpCatalog.packs[0].credits === 350 && mcpCatalog.packs[0].available,
);

process.env.STUDIO_USD_PACK_SALES_ENABLED = "0";

const sessionCount = Object.keys(liveSessions).length;

r = await post("/api/studio/billing/checkout", { item: "pack_small" }, U1);

let mcpBlocked = false;

try {
  await appBilling.createCheckout({ id: "U1" }, mcpDeps, { item: "pack_small" });
} catch (e: any) {
  mcpBlocked = e.code === "pack_sales_unavailable";
}

const blockedCatalog = await appBilling.getBillingCatalog({ id: "U1" }, mcpDeps);

ok(
  "P18 public pack gate OFF blocks HTTP and MCP before session creation",
  r.statusCode === 503 &&
    r.json().error.code === "pack_sales_unavailable" &&
    mcpBlocked &&
    Object.keys(liveSessions).length === sessionCount &&
    blockedCatalog.packs.every((p: any) => p.available === false),
);

let planExistingGuard = false;

try {
  await appBilling.createCheckout({ id: "U1" }, mcpDeps, { item: "plan_mid", interval: "month" });
} catch (e: any) {
  planExistingGuard = e.code === "plan_already_active";
}

ok("P19 pack gate OFF preserves existing subscription checkout guard", planExistingGuard);

process.env.STUDIO_USD_PACK_SALES_ENABLED = "1";

const mcpPack = await appBilling.createCheckout({ id: "U1" }, mcpDeps, { item: "pack_small" });

ok(
  "P20 MCP pack uses shared USD checkout",
  !!mcpPack.checkout.id &&
    Object.values(liveSessions).some((x: any) => x.id === mcpPack.checkout.id && x.mode === "payment"),
);

// ---------- L11/L12: lifecycle ----------
liveSubs[subId].cancel_at_period_end = true;

r = await webhook({
  id: "evt_live_su",
  created: eventSec(),
  type: "customer.subscription.updated",
  livemode: true,
  data: { object: liveSubs[subId] },
});

const [cust3] = await pg`SELECT cancel_at_period_end FROM studio_billing_customers WHERE user_id = 'U1'`;

ok(
  "L25 subscription.updated -> cancel_at_period_end recorded (non-vacuous: real bound state)",
  r.statusCode === 200 && cust3?.cancel_at_period_end === true,
);

liveSubs[subId].status = "canceled";

r = await webhook({
  id: "evt_live_sd",
  created: eventSec(),
  type: "customer.subscription.deleted",
  livemode: true,
  data: { object: { ...liveSubs[subId] } },
});

const [cust4] =
  await pg`SELECT plan_key, stripe_subscription_id, plan_current_period_end FROM studio_billing_customers WHERE user_id = 'U1'`;

ok(
  "L26 subscription.deleted -> plan cleared",
  r.statusCode === 200 &&
    cust4?.plan_key === null &&
    cust4?.stripe_subscription_id === null &&
    cust4?.plan_current_period_end === null,
);

r = await webhook({
  id: "evt_live_sd2",
  created: eventSec(),
  type: "customer.subscription.deleted",
  livemode: true,
  data: { object: { ...liveSubs[subId] } },
});

ok(
  "L27 stale lifecycle redelivery -> skipped, state untouched",
  r.statusCode === 200 && r.json().skipped === "stale_subscription_event",
);

r = await post("/api/studio/billing/checkout", { item: "pack_medium" }, U1);

ok(
  "P7 no active subscription -> 402 subscription_required, no pack session",
  r.statusCode === 402 && r.json().error.code === "subscription_required",
);

// QA cleanup (2819 host guard + FK-safe order preserved): pack_refunds added to the per-user
// delete list; stripe_events has no user_id and is recreated at run start like the other tables.
if (new URL(process.env.DATABASE_URL!).pathname !== "/adsurf_billing_qa2698") throw new Error("QA DB guard");

await pg.unsafe(
  "DELETE FROM studio_plan_sale_credit_periods WHERE stripe_subscription_id IN (SELECT stripe_subscription_id FROM studio_plan_sale_subscriptions WHERE user_id='U1')",
);

for (const t of [
  "studio_plan_sale_subscriptions",
  "studio_billing_ledger",
  "studio_billing_lots",
  "studio_billing_checkout_intents",
  "studio_billing_customers",
  "studio_billing_pack_refunds",
])
  await pg.unsafe("DELETE FROM " + t + " WHERE user_id='U1'");

await pg.unsafe("DELETE FROM session WHERE user_id='U1'");

await pg.unsafe(`DELETE FROM "user" WHERE id='U1'`);

await sql.end();

await pg.end();

console.log(pass + " passed, " + failCount + " failed");

process.exit(failCount ? 1 : 0);
