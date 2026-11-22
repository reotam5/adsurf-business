// LIVE-MODE mock fullflow for the USD plan-sale lane: real Fastify + real Postgres + a FAKE
// LIVE Stripe provider (livemode: true everywhere) injected via deps. No network, no real
// Stripe objects, no charges. Verifies production-lane behavior end to end:
//   publish (immutable reviewed draft -> 1 product + 2 prices, idempotent resume),
//   embedded checkout creation, webhook lane gating (test-mode events refused),
//   checkout.session.completed + invoice.paid fulfillment, exact sale binding, monthly
//   credit grant + renewal reset semantics, tamper/dedupe handling, lifecycle cancel/delete.
// Run: scripts/run-billing-readiness-test.sh (disposable Docker Postgres only)
// (NODE_ENV stays development so no managed secret is read; the LIVE lane is simulated by
// the injected provider + getExpectedLivemode: () => true.)
process.env.NODE_ENV = "development"; // explicit: the LIVE lane is simulated by the injected provider + seam, never by NODE_ENV
process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "live-test-secret-0123456789abcdef0123456789";
process.env.STUDIO_BILLING_EFFECTS_ENABLED = "true";
process.env.STUDIO_BILLING_WEBHOOK_ENABLED = "true";
process.env.STUDIO_PLAN_SALES_ENABLED = "1";
process.env.STUDIO_USD_PACK_SALES_ENABLED = "1";
process.env.ADMIN_EMAILS = "qa-billing-admin@adsurf.test";
process.env.STRIPE_TEST_PUBLISHABLE_KEY = process.env.STRIPE_TEST_PUBLISHABLE_KEY ?? "pk_test_placeholder";
import { createHmac, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { assertBillingQaDatabaseIdentity, assertBillingQaSchemaEmpty, readBillingQaTarget } from "./billing-qa-safety.js";

let pass = 0, failCount = 0;
const ok = (name: string, cond: boolean, extra = "") => {
  if (cond) { pass++; console.log(`ok   ${name}`); }
  else { failCount++; console.log(`FAIL ${name} ${extra}`); }
};
const qaTarget = readBillingQaTarget(process.env);
const markerless = { ...process.env };
delete markerless.ADSURF_BILLING_QA_DISPOSABLE;
let directRefused = false;
try { readBillingQaTarget(markerless); } catch (error) { directRefused = String(error).includes("runner marker missing"); }
const direct = spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url)], {
  cwd: process.cwd(), encoding: "utf8",
  env: { ...process.env, ADSURF_BILLING_QA_DISPOSABLE: "", DATABASE_URL: "" },
});
ok("direct execution without the runner marker exits before database connection", directRefused && direct.status !== 0 && `${direct.stdout}${direct.stderr}`.includes("runner marker missing") && !`${direct.stdout}${direct.stderr}`.includes("DATABASE_URL is invalid"));
let nonRunnerRefused = false;
try { readBillingQaTarget({ ...process.env, DATABASE_URL: qaTarget.url.toString().replace(`/${qaTarget.database}`, "/postgres") }); }
catch (error) { nonRunnerRefused = String(error).includes("runner's loopback disposable Postgres URL"); }
let wrongContainerRefused = false;
try { assertBillingQaDatabaseIdentity({ database: qaTarget.database, username: "test", system_identifier: "12345678901234567890" }, qaTarget); }
catch (error) { wrongContainerRefused = String(error).includes("container identity check failed"); }
let nonEmptyRefused = false;
try { assertBillingQaSchemaEmpty(1); } catch (error) { nonEmptyRefused = String(error).includes("schema must be empty"); }
ok("non-runner URL, wrong Postgres container identity, and non-empty schema are refused before migrations", nonRunnerRefused && wrongContainerRefused && nonEmptyRefused);
const pg = postgres(qaTarget.url.toString(), { max: 4 });
const identity = await pg`SELECT current_database() AS database, current_user AS username, (SELECT system_identifier FROM pg_control_system())::text AS system_identifier`;
assertBillingQaDatabaseIdentity(identity[0], qaTarget);
const existing = await pg`SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')`;
assertBillingQaSchemaEmpty(Number(existing[0]?.count));
let nonEmptyProbeRefused=false,nonEmptyProbeRolledBack=false;
try{
  await pg.begin(async(tx:any)=>{
    await tx.unsafe('CREATE TABLE public.__adsurf_billing_qa_nonempty_probe (id integer)');
    const probe=await tx`SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')`;
    try{assertBillingQaSchemaEmpty(Number(probe[0]?.count))}catch(error){nonEmptyProbeRefused=String(error).includes('schema must be empty')}
    throw new Error('billing_qa_nonempty_probe_rollback');
  });
}catch(error){nonEmptyProbeRolledBack=String(error).includes('billing_qa_nonempty_probe_rollback')}
const afterProbe=await pg`SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')`;
ok('actual non-empty-schema preflight refuses the sentinel before migrations and its probe rolls back',nonEmptyProbeRefused&&nonEmptyProbeRolledBack&&Number(afterProbe[0]?.count)===0,JSON.stringify({refused:nonEmptyProbeRefused,rolledBack:nonEmptyProbeRolledBack,relations:afterProbe[0]?.count}));
const applyTransactionalMigration = async (path: URL) => {
  const source = readFileSync(path, "utf8");
  if (!/(^|\n)BEGIN;\s*/i.test(source) || !/COMMIT;\s*$/i.test(source)) throw new Error(`Expected explicit transaction in ${path.pathname}`);
  const body = source.replace(/(^|\n)BEGIN;\s*/i, "\n").replace(/COMMIT;\s*$/i, "");
  await pg.begin((tx) => tx.unsafe(body));
};

await pg`CREATE TABLE "user" (id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE, email_verified boolean NOT NULL DEFAULT false, image text, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now())`;
await pg`CREATE TABLE session (id text PRIMARY KEY, expires_at timestamp NOT NULL, token text NOT NULL UNIQUE, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(), ip_address text, user_agent text, user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE)`;
await pg.unsafe(readFileSync(new URL("./migration.sql", import.meta.url).pathname, "utf8"));
await pg.unsafe(readFileSync(new URL("./money-migration.sql", import.meta.url).pathname, "utf8"));
await pg.unsafe(readFileSync(new URL("./plan-sales-migration.sql", import.meta.url).pathname, "utf8"));
await pg.unsafe(readFileSync(new URL("./pending-events-migration.sql", import.meta.url).pathname, "utf8"));
// Full current schema chain: the persisted migrations, not ephemeral test setup.
await pg.unsafe(readFileSync(new URL("./money-marketplace-migration.sql", import.meta.url).pathname, "utf8"));
await pg.unsafe(readFileSync(new URL("./pack-refunds-migration.sql", import.meta.url).pathname, "utf8"));
await pg.unsafe(readFileSync(new URL("./pack-refund-attempts-migration.sql", import.meta.url).pathname, "utf8"));
await pg.unsafe(readFileSync(new URL("./plan-change-migration.sql", import.meta.url).pathname, "utf8"));
await pg.unsafe(readFileSync(new URL("./plan-current-binding-migration.sql", import.meta.url).pathname, "utf8"));
await pg.unsafe(readFileSync(new URL("../node-studio/migration.sql", import.meta.url).pathname, "utf8"));
await applyTransactionalMigration(new URL("../db/marketplace-publications-migration.sql", import.meta.url));
await pg.unsafe(readFileSync(new URL("../db/rcv-claim-migration.sql", import.meta.url).pathname, "utf8"));
const { initializeAdminState } = await import("../node-studio/admin-state.js");
await initializeAdminState();
await applyTransactionalMigration(new URL("./release-migrations/20261115-account-deletion-v1.sql", import.meta.url));
await pg`INSERT INTO "user" (id, name, email, email_verified) VALUES ('U1','Buyer','b@x.jp', true)`;
await pg`INSERT INTO "user" (id, name, email, email_verified) VALUES ('U2','Annual Buyer','annual@x.jp', true)`;
await pg`INSERT INTO "user" (id, name, email, email_verified) VALUES ('QA_ADMIN','Billing QA Admin','qa-billing-admin@adsurf.test', true)`;
await pg`INSERT INTO session (id, token, expires_at, user_id) VALUES ('s1','tok_u1', now() + interval '1 day', 'U1')`;

const { registerNodeBillingRoutes } = await import("./routes.js");
const { savePlanSaleDraft, publishPlanSale, readPlanSale } = await import("./plan-sales.js");
const { grantPlanSaleMonth, issueDuePlanSaleCredits } = await import("./plan-sale-credits.js");
const { applyEntry, debitCredits, GENERATION_LOT_ORDER } = await import("./ledger.js");
const { issuePlanChangeTopup } = await import("./plan-current-binding.js");
const { getPlanState } = await import("./helpers.js");
const { subscriptionAllowsAppUse } = await import("../node-studio/subscription-access.js");
const { sql, db } = await import("../db/index.js");
const { sql: drizzleSql } = await import("drizzle-orm");

const SECRET = process.env.BETTER_AUTH_SECRET!;
const cookieFor = (token: string) =>
  `better-auth.session_token=${encodeURIComponent(token + "." + createHmac("sha256", SECRET).update(token).digest("base64"))}`;
const {auth}=await import("../auth.js");
const {makeSignature}=await import("better-auth/crypto");
const authContext=await auth.$context;
const qaSession=await authContext.internalAdapter.createSession("U1");
const U1={cookie:authContext.authCookies.sessionToken.name+"="+encodeURIComponent(qaSession.token+"."+await makeSignature(qaSession.token,authContext.secret))};
const annualAuthSession=await authContext.internalAdapter.createSession("U2");
const U2={cookie:authContext.authCookies.sessionToken.name+"="+encodeURIComponent(annualAuthSession.token+"."+await makeSignature(annualAuthSession.token,authContext.secret))};
const adminAuthSession=await authContext.internalAdapter.createSession("QA_ADMIN");
const QAAdmin={cookie:authContext.authCookies.sessionToken.name+"="+encodeURIComponent(adminAuthSession.token+"."+await makeSignature(adminAuthSession.token,authContext.secret))};

// ---------- Fake LIVE provider (livemode: true on every object) ----------
const liveSessions: Record<string, any> = {};
const livePis: Record<string, any> = {};
const liveSubs: Record<string, any> = {};
const createdProducts: any[] = [];
const createdPrices: any[] = [];
const liveCustomers: Record<string, any> = {};
const liveCharges: Record<string, any> = {};
const liveInvoices: Record<string, any> = {};
let seq = 0;
const idemReplay = <T extends { _idem?: string }>(pool: T[], key?: string): T | undefined =>
  key ? pool.find((x) => x._idem === key) : undefined;
const fakeLive: any = {
  products: { create: async (params: any, opts: any) => {
    const dupe = idemReplay(createdProducts, opts?.idempotencyKey); if (dupe) return dupe;
    const p = { id: `prod_live_${++seq}`, _idem: opts?.idempotencyKey, livemode: true, ...params };
    createdProducts.push(p); return p;
  } },
  prices: {
    create: async (params: any, opts: any) => {
      const dupe = idemReplay(createdPrices, opts?.idempotencyKey); if (dupe) return dupe;
      const p = { id: `price_live_${++seq}`, _idem: opts?.idempotencyKey, livemode: true, active: true, ...params, type: params.recurring ? "recurring" : "one_time", ...(params.recurring ? { recurring: { interval_count: 1, ...params.recurring } } : {}) };
      createdPrices.push(p); return p;
    },
    list: async (params: any) => ({ object: "list", data: createdPrices.filter((p) => (!params?.lookup_keys || params.lookup_keys.includes(p.lookup_key)) && (params?.active === undefined || p.active === params.active)).slice(0, params?.limit ?? 10), has_more: false }),
  },
  customers: {
    create: async (params: any, opts: any) => {
      const id = `cus_live_${params.metadata?.userId ?? "unknown"}`;
      const customer = { id, _idem: opts?.idempotencyKey, livemode: true, email: null, invoice_settings: {}, ...params };
      liveCustomers[id] = customer;
      return customer;
    },
    retrieve: async (id: string) => { const customer = liveCustomers[id]; if (!customer) throw new Error("No such customer"); return customer; },
    update: async (id: string, params: any) => { const customer = liveCustomers[id]; if (!customer) throw new Error("No such customer"); Object.assign(customer, params); return customer; },
  },
  paymentIntents: { retrieve: async (id: string) => { const p = livePis[id]; if (!p) throw new Error("No such payment_intent"); return p; } },
  charges: { retrieve: async (id: string) => { const charge = liveCharges[id]; if (!charge) throw new Error("No such charge"); return charge; } },
  invoices: { retrieve: async (id: string) => { const invoice = liveInvoices[id]; if (!invoice) throw new Error("No such invoice"); return invoice; } },
  checkout: { sessions: {
    list: async (params: any) => ({ object: "list", data: Object.values(liveSessions).filter((x: any) => !params?.payment_intent || x.payment_intent === params.payment_intent).slice(0, params?.limit ?? 10), has_more: false }),
    listLineItems: async (id: string) => { const s = liveSessions[id]; if (!s) throw new Error("No such session"); return { object: "list", data: s._lines ?? [], has_more: false }; },
    create: async (params: any, opts: any) => {
      const dupe = idemReplay(Object.values(liveSessions), opts?.idempotencyKey); if (dupe) return dupe;
      const id = `cs_live_${++seq}${randomUUID().replaceAll("-", "").slice(0, 8)}`;
      const s = { id, _idem: opts?.idempotencyKey, object: "checkout.session", livemode: true, url: null, client_secret: `sec_${id}`, status: "open", payment_status: "unpaid", ...params };
      liveSessions[id] = s; return s;
    },
    retrieve: async (id: string, opts: any) => { const s = liveSessions[id]; if (!s) throw new Error("No such session"); return opts?.expand?.includes("payment_intent") ? {...s,payment_intent:livePis[s.payment_intent]??s.payment_intent} : s; },
    expire: async (id: string) => { const s = liveSessions[id]; if (!s) throw new Error("No such session"); s.status = "expired"; return s; },
  } },
  subscriptions: {
    retrieve: async (id: string) => { const sub = liveSubs[id]; if (!sub) throw new Error("No such subscription"); return sub; },
    update: async (id: string, params: any) => { const sub = liveSubs[id]; if (!sub) throw new Error("No such subscription"); Object.assign(sub, params); return sub; },
  },
  webhooks: { constructEvent: (raw: Buffer | string, sig: string, secret: string) => {
    if (sig !== "valid_live_sig" || secret !== "whsec_live") throw new Error("bad signature");
    return JSON.parse(Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw));
  } },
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
const get = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, headers });
const eventSec = () => Math.floor(Date.now() / 1000);
const providerObjectId = (value:any):string|null => typeof value==='string'?value:typeof value?.id==='string'?value.id:null;
const invoiceLinePrice = (line:any):string|null => providerObjectId(line?.pricing?.price_details?.price??line?.price);
const webhook = (evt: any, sig = "valid_live_sig") =>
  app.inject({ method: "POST", url: "/api/studio/billing/webhook", payload: JSON.stringify(evt), headers: { "content-type": "application/json", "stripe-signature": sig } });

// ---------- L1/L2: publish an approved-term draft (USD Pro $49/mo, $39/mo annual, 1,100cr) ----------
const TERMS = { currency: "usd", monthlyPriceCents: 4900, annualMonthlyPriceCents: 3900, monthlyCompareCents: 5900, annualMonthlyCompareCents: 5900, monthlyCredits: 1100, annualMonthlyCredits: 1100 };
const draft = await savePlanSaleDraft("plan_mid", TERMS);
ok("L1 draft saved with immutable identity", typeof draft.id === "string" && draft.status === "draft");
const pub1 = await publishPlanSale(fakeLive, "plan_mid", String(draft.id));
ok("L2 publish created exactly 1 product + 2 prices (month+year)", pub1.changed === true && createdProducts.length === 1 && createdPrices.length === 2);
const pMonth = createdPrices.find((p) => p.recurring?.interval === "month");
const pYear = createdPrices.find((p) => p.recurring?.interval === "year");
ok("L3 amounts: $49 monthly, $468 annual charge ($39/mo equivalent), usd", pMonth?.unit_amount === 4900 && pYear?.unit_amount === 46800 && pMonth?.currency === "usd" && pYear?.currency === "usd");
ok("L4 idempotency keys bind the reviewed sale row", createdProducts[0]._idem === `studio-sale-product:${draft.id}` && pMonth?._idem === `studio-sale-price:${draft.id}:month` && pYear?._idem === `studio-sale-price:${draft.id}:year`);
ok("L5 published row carries both price ids", String((pub1.sale as any).monthly_stripe_price_id) === pMonth.id && String((pub1.sale as any).annual_stripe_price_id) === pYear.id);
const before = createdProducts.length + createdPrices.length;
const pub2 = await publishPlanSale(fakeLive, "plan_mid", String(draft.id));
ok("L6 retry same reviewed id: changed:false, ZERO new provider objects", pub2.changed === false && createdProducts.length + createdPrices.length === before);
const publicOffersResponse = await get("/api/studio/billing/public-offers");
const publicOffers = publicOffersResponse.json();
const publicPro = publicOffers.plans?.find((p: any) => p.key === "plan_mid");
ok("L6a anonymous public offer uses the published sale row and states annual prepayment", publicOffersResponse.statusCode === 200 && publicPro?.published === true && publicPro?.monthlyChargeMinor === 4900 && publicPro?.annualChargeMinor === 46800 && publicPro?.annualMonthlyEquivalentMinor === 3900 && publicPro?.monthlyCredits === 1100 && publicOffers.packs?.find((p: any) => p.key === "pack_small")?.priceMinor === 1999);
ok("L6b unpublished plan terms never appear as prices", publicOffers.plans?.filter((p: any) => p.published === false).every((p: any) => p.monthlyChargeMinor === null && p.annualChargeMinor === null));

// ---------- L3: embedded checkout for the published USD plan ----------
let planPriceOverride: any = null;
let planPriceLookupFails = false;
fakeLive.prices.retrieve = async (id: string) => {
  if (planPriceLookupFails) throw new Error("simulated Stripe price lookup failure");
  return planPriceOverride ?? createdPrices.find((price) => price.id === id) ?? { id, livemode: true, active: false };
};
const planSessionsBeforePriceMismatch = Object.keys(liveSessions).length;
const mismatchedPlanPrices: Array<[string, (price: any) => any]> = [
  ["amount", (price) => ({ ...price, unit_amount: 4800 })],
  ["currency", (price) => ({ ...price, currency: "jpy" })],
  ["billing interval", (price) => ({ ...price, recurring: { ...price.recurring, interval: "year" } })],
  ["interval count", (price) => ({ ...price, recurring: { ...price.recurring, interval_count: 2 } })],
  ["livemode", (price) => ({ ...price, livemode: false })],
  ["inactive price", (price) => ({ ...price, active: false })],
  ["Stripe price id", (price) => ({ ...price, id: "price_live_unbound" })],
  ["plan metadata", (price) => ({ ...price, metadata: { ...price.metadata, plan_key: "plan_pro" } })],
  ["sale metadata", (price) => ({ ...price, metadata: { ...price.metadata, sale_id: "00000000-0000-4000-8000-000000000000" } })],
  ["inclusive tax behavior", (price) => ({ ...price, tax_behavior: "inclusive" })],
  ["one-time price", (price) => ({ ...price, type: "one_time" })],
];
for (const [mismatch, corrupt] of mismatchedPlanPrices) {
  planPriceOverride = corrupt({ ...pMonth, recurring: { ...pMonth.recurring }, metadata: { ...pMonth.metadata } });
  const response = await post("/api/studio/billing/checkout", { item: "plan_mid", interval: "month" }, U1);
  const body = response.json();
  ok(`L6c plan checkout rejects ${mismatch} before creating a session`,
    response.statusCode === 503 && body.error?.code === "plan_price_mismatch"
      && Object.keys(liveSessions).length === planSessionsBeforePriceMismatch,
    JSON.stringify({ status: response.statusCode, code: body.error?.code, sessions: Object.keys(liveSessions).length - planSessionsBeforePriceMismatch }));
}
planPriceOverride = null;
planPriceLookupFails = true;
const unavailablePlanPrice = await post("/api/studio/billing/checkout", { item: "plan_mid", interval: "month" }, U1);
const unavailablePlanPriceBody = unavailablePlanPrice.json();
ok("L6d plan checkout fails closed when Stripe price lookup is unavailable", unavailablePlanPrice.statusCode === 503
  && unavailablePlanPriceBody.error?.code === "plan_price_unavailable"
  && Object.keys(liveSessions).length === planSessionsBeforePriceMismatch,
  JSON.stringify({ status: unavailablePlanPrice.statusCode, code: unavailablePlanPriceBody.error?.code, sessions: Object.keys(liveSessions).length - planSessionsBeforePriceMismatch }));
planPriceLookupFails = false;
let r = await post("/api/studio/billing/checkout", { item: "plan_mid", interval: "month" });
ok("L7 no cookie -> 401", r.statusCode === 401);
r = await post("/api/studio/billing/checkout", { item: "plan_mid", interval: "month" }, U1);
const sess = Object.values(liveSessions)[0] as any;
ok("L8 checkout 200, embedded clientSecret, publishable key", r.statusCode === 200 && typeof r.json().checkout?.clientSecret === "string" && r.json().checkout?.publishableKey === (process.env.STRIPE_TEST_PUBLISHABLE_KEY ?? "pk_test_placeholder"));
ok("L9 session: subscription mode, published USD price, bound metadata", sess?.mode === "subscription" && sess?.ui_mode === "embedded" && sess?.line_items?.[0]?.price === pMonth.id && sess?.metadata?.userId === "U1" && sess?.metadata?.itemKey === "plan_mid" && sess?.subscription_data?.metadata?.userId === "U1");
ok("L10 session carries live customer + idempotency key = durable intent", sess?.customer === "cus_live_U1" && typeof sess?._idem === "string" && sess._idem.startsWith("studio-intent:"));

// ---------- L4/L5: webhook lane gating ----------
r = await webhook({ id: "evt_t1", created: eventSec(), type: "ping", livemode: false, data: { object: {} } });
ok("L11 TEST-mode event on LIVE lane -> 400 unexpected_livemode", r.statusCode === 400 && r.json().error.code === "unexpected_livemode");
r = await webhook({ id: "evt_t2", created: eventSec(), type: "ping", livemode: true, data: { object: {} } }, "bad_sig");
ok("L12 bad signature -> 400 invalid_signature", r.statusCode === 400 && r.json().error.code === "invalid_signature");

// ---------- L6: checkout.session.completed (live) ----------
// Anchor: 1st of the current UTC month so the grant window contains "now".
const now = new Date();
const anchorSec = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0) / 1000);
const nextMonthSec = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0) / 1000);
const monthAfterSec = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1, 0, 0, 0) / 1000);
const twoMonthsAfterSec = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 3, 1, 0, 0, 0) / 1000);
const subId = `sub_live_${randomUUID().slice(0, 8)}`;
sess.status = "complete"; sess.payment_status = "paid"; sess.currency = "usd";
sess.amount_subtotal = 4900; sess.amount_total = 4900;
sess.total_details = { amount_tax: 0, amount_discount: 0, amount_shipping: 0 };
sess.subscription = subId; sess.customer = "cus_live_U1";
liveSubs[subId] = {
  id: subId, object: "subscription", livemode: true, status: "active", customer: "cus_live_U1",
  metadata: { userId: "U1", itemKey: "plan_mid" }, billing_cycle_anchor: anchorSec, cancel_at_period_end: false,
  items: { object: "list", data: [{ price: { id: pMonth.id }, quantity: 1, current_period_end: nextMonthSec }], has_more: false },
};
r = await webhook({ id: "evt_live_co", created: eventSec(), type: "checkout.session.completed", livemode: true, data: { object: sess } });
const [custRow] = await pg`SELECT plan_key, stripe_subscription_id, stripe_test_customer_id FROM studio_billing_customers WHERE user_id = 'U1'`;
const [coEvt] = await pg`SELECT outcome, livemode FROM studio_billing_stripe_events WHERE event_id = 'evt_live_co'`;
ok("L13 live checkout.session.completed processed; plan bound", r.statusCode === 200 && custRow?.plan_key === "plan_mid" && custRow?.stripe_subscription_id === subId && custRow?.stripe_test_customer_id === "cus_live_U1");
ok("L14 event row records REAL livemode true", coEvt?.outcome === "processed" && coEvt?.livemode === true);
r = await webhook({ id: "evt_live_co", created: eventSec(), type: "checkout.session.completed", livemode: true, data: { object: sess } });
ok("L15 redelivery -> duplicate:true, no reprocessing", r.statusCode === 200 && r.json().duplicate === true);

// ---------- L8: invoice.paid (live) -> sale binding + first month grant ----------
const invoice0 = {
  id: `in_live_0`, object: "invoice", livemode: true, status: "paid", billing_reason: "subscription_create", currency: "usd",
  amount_paid: 4900, amount_due: 4900, amount_remaining: 0, total: 4900, subtotal: 4900,
  total_excluding_tax: 4900, subtotal_excluding_tax: 4900, amount_shipping: 0,
  starting_balance: 0, pre_payment_credit_notes_amount: 0, post_payment_credit_notes_amount: 0,
  total_discount_amounts: [], total_pretax_credit_amounts: [], total_taxes: [],
  customer: "cus_live_U1", parent: { subscription_details: { subscription: subId } },
  lines: { object: "list", has_more: false, data: [{ pricing: { price_details: { price: pMonth.id } }, quantity: 1, amount: 4900, currency: "usd", period: { start: anchorSec, end: nextMonthSec } }] },
};
r = await webhook({ id: "evt_live_ip0", created: eventSec(), type: "invoice.paid", livemode: true, data: { object: invoice0 } });
const [binding] = await pg`SELECT plan_key, billing_interval, monthly_credits, stripe_price_id FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id = ${subId}`;
const [grant] = await pg`SELECT amount, lot, entry_type FROM studio_billing_ledger WHERE user_id = 'U1' AND entry_type = 'grant_plan_monthly'`;
const [cust2] = await pg`SELECT plan_current_period_end FROM studio_billing_customers WHERE user_id = 'U1'`;
ok("L16 live invoice.paid processed; immutable sale binding recorded", r.statusCode === 200 && binding?.plan_key === "plan_mid" && binding?.billing_interval === "month" && Number(binding?.monthly_credits) === 1100 && binding?.stripe_price_id === pMonth.id);
ok("L17 first month: 1,100 plan credits granted", Number(grant?.amount) === 1100 && grant?.lot === "plan");
ok("L18 plan_current_period_end = verified line period end", cust2 && Math.floor(new Date(cust2.plan_current_period_end).getTime() / 1000) === nextMonthSec);
r = await webhook({ id: "evt_live_ip0", created: eventSec(), type: "invoice.paid", livemode: true, data: { object: invoice0 } });
ok("L19 invoice redelivery -> duplicate:true", r.statusCode === 200 && r.json().duplicate === true);

// ---------- L9: tampered invoice -> permanent skip, no grant ----------
const tampered = { ...invoice0, id: "in_live_bad", amount_paid: 1, total: 1, amount_due: 1, lines: { ...invoice0.lines, data: [{ ...invoice0.lines.data[0], amount: 1 }] } };
r = await webhook({ id: "evt_live_bad", created: eventSec(), type: "invoice.paid", livemode: true, data: { object: tampered } });
const [badEvt] = await pg`SELECT outcome, detail FROM studio_billing_stripe_events WHERE event_id = 'evt_live_bad'`;
const [grants] = await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id = 'U1' AND entry_type = 'grant_plan_monthly'`;
ok("L20 amount-tampered invoice -> 200 recorded permanent skip, ZERO extra grants", r.statusCode === 200 && badEvt?.outcome === "skipped" && badEvt?.detail === "sale_invoice_mismatch" && grants?.n === 1);

// Each binding fact is tested independently against an already-owned subscription.
// The event is signed and accepted, but a single mismatched provider fact must be a
// permanent recorded skip with no second grant or paid-through mutation.
const planInvoiceMismatchCases=[
  {name:'customer',detail:'sale_invoice_mismatch',mutate:(invoice:any)=>{invoice.customer='cus_live_wrong'}},
  {name:'price',detail:'sale_invoice_line_mismatch',mutate:(invoice:any)=>{invoice.lines.data[0].pricing.price_details.price=pYear.id}},
  {name:'currency',detail:'currency_mismatch',mutate:(invoice:any)=>{invoice.currency='jpy';invoice.lines.data[0].currency='jpy'}},
  {name:'period',detail:'sale_calendar_period_mismatch',mutate:(invoice:any)=>{invoice.lines.data[0].period.start=anchorSec+60}},
  {name:'TEST/live lane',detail:'sale_invoice_mismatch',mutate:(invoice:any)=>{invoice.livemode=false}},
];
let planInvoiceMismatchesSafe=true;
for(let i=0;i<planInvoiceMismatchCases.length;i++){
  const check=planInvoiceMismatchCases[i],invoice=structuredClone(invoice0),eventId=`evt_live_invoice_binding_${i+1}`;
  invoice.id=`in_live_invoice_binding_${i+1}`;check.mutate(invoice);
  const response=await webhook({id:eventId,created:eventSec(),type:'invoice.paid',livemode:true,data:{object:invoice}});
  const [record]=await pg`SELECT outcome,detail FROM studio_billing_stripe_events WHERE event_id=${eventId}`;
  const [grantState]=await pg`SELECT count(*)::int AS n,coalesce(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id='U1' AND entry_type='grant_plan_monthly'`;
  const [bindingState]=await pg`SELECT paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${subId}`;
  const safe=response.statusCode===200&&record?.outcome==='skipped'&&record?.detail===check.detail&&Number(grantState?.n)===1&&Number(grantState?.amount)===1100&&new Date(bindingState?.paid_through).getTime()===nextMonthSec*1000;
  planInvoiceMismatchesSafe=planInvoiceMismatchesSafe&&safe;
  ok(`L20-${check.name} invoice mismatch records a skip without changing the first grant or paid period`,safe,JSON.stringify({eventId,expected:check.detail,record,grants:grantState?.n,amount:grantState?.amount,paidThrough:bindingState?.paid_through}));
}
ok('L20 aggregate subscription invoice binding negative suite passed',planInvoiceMismatchesSafe);

// ---------- L10: realistic renewal -> binding extends, THEN next month grants with reset ----------
// A next-month grant can only apply after a RENEWAL invoice.paid extends the binding
// (grantPlanSaleMonth requires plan_current_period_end > now; invoice0 paid through nextMonthSec).
const invoice1 = {
  ...invoice0, id: "in_live_1", billing_reason: "subscription_cycle",
  lines: { ...invoice0.lines, data: [{ ...invoice0.lines.data[0], period: { start: nextMonthSec, end: monthAfterSec } }] },
};
r = await webhook({ id: "evt_live_ip1", created: eventSec(), type: "invoice.paid", livemode: true, data: { object: invoice1 } });
const [binding1] = await pg`SELECT paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id = ${subId}`;
const [grants1] = await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id = 'U1' AND entry_type = 'grant_plan_monthly'`;
ok("L21 renewal invoice.paid processed; binding extended to next period; internal grant already_granted (still 1)",
  r.statusCode === 200 && binding1 && Math.floor(new Date(binding1.paid_through).getTime() / 1000) === monthAfterSec && grants1?.n === 1);
// Debit ~800 so the reset is observable: 300 -> 1,100 proves replace; 1,400 would prove rollover.
await db.transaction(async (tx) => {
  const d = await debitCredits(tx, "U1", { amount: 800, entryType: "generation", idempotencyKey: "qa-debit-l22", lotOrder: GENERATION_LOT_ORDER, refType: "qa", refId: "l22" });
  if (!d.applied) throw new Error("qa debit did not apply");
});
const [lotBefore] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id = 'U1' AND lot = 'plan'`;
ok("L22 plan lot debited to 300 before the renewal month", Number(lotBefore?.balance) === 300);
const renewed = await grantPlanSaleMonth("U1", subId, new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2)));
ok("L23 next-month grant applies inside the extended period", renewed.applied === true);
const [planLot] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id = 'U1' AND lot = 'plan'`;
ok("L24 no rollover: plan lot resets 300 -> 1,100 (replace, not accumulate)", Number(planLot?.balance) === 1100);

const invoice2 = { ...invoice1, id: "in_live_2", lines: { ...invoice1.lines, data: [{ ...invoice1.lines.data[0], period: { start: monthAfterSec, end: twoMonthsAfterSec } }] } };
r = await webhook({ id: "evt_live_ip2", created: eventSec(), type: "invoice.paid", livemode: true, data: { object: invoice2 } });
ok("L24a second renewal extends paid-through state for the manual-review boundary", r.statusCode===200&&new Date((await pg`SELECT paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${subId}`)[0]?.paid_through).getTime()===twoMonthsAfterSec*1000);

// Subscription refund/dispute events open a durable manual hold. They do not revoke
// current paid access or change existing credits; future monthly grants wait for an
// explicit admin decision with a written reason.
const reviewChargeId = "ch_live_plan_review";
const reviewPaymentIntentId = "pi_live_plan_review";
const reviewInvoice = { ...invoice2, payment_intent: reviewPaymentIntentId };
const reviewCharge = { id: reviewChargeId, object: "charge", livemode: true, invoice: reviewInvoice.id,
  payment_intent: reviewPaymentIntentId, customer: "cus_live_U1", currency: "usd", amount: 4900, amount_refunded: 2400 };
liveInvoices[reviewInvoice.id] = reviewInvoice;
liveCharges[reviewChargeId] = reviewCharge;
livePis[reviewPaymentIntentId] = { id: reviewPaymentIntentId, latest_charge: reviewChargeId };
const wrongSaleInvoiceId = "in_live_plan_review_wrong_sale";
const wrongSaleChargeId = "ch_live_plan_review_wrong_sale";
liveInvoices[wrongSaleInvoiceId] = { ...reviewInvoice, id: wrongSaleInvoiceId, lines: { ...reviewInvoice.lines,
  data: [{ ...reviewInvoice.lines.data[0], pricing: { price_details: { price: pYear.id } } }] } };
liveCharges[wrongSaleChargeId] = { ...reviewCharge, id: wrongSaleChargeId, invoice: wrongSaleInvoiceId,
  payment_intent: "pi_live_plan_review_wrong_sale", amount_refunded: 1 };
const wrongSaleResponse = await webhook({ id: "evt_live_plan_review_wrong_sale", created: eventSec(), type: "charge.refunded", livemode: true,
  data: { object: { ...liveCharges[wrongSaleChargeId] } } });
const [wrongSaleEvent] = await pg`SELECT outcome,detail FROM studio_billing_stripe_events WHERE event_id='evt_live_plan_review_wrong_sale'`;
const [wrongSaleHold] = await pg`SELECT id FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${wrongSaleChargeId}`;
ok("P54a a known Stripe price from another interval cannot open a hold for this subscription sale",
  wrongSaleResponse.statusCode===200&&wrongSaleEvent?.outcome==='skipped'&&wrongSaleEvent?.detail==='plan_review_sale_mismatch'&&!wrongSaleHold,
  JSON.stringify({status:wrongSaleResponse.statusCode,event:wrongSaleEvent,hold:wrongSaleHold}));
await db.transaction(async(tx:any)=>{
  await tx.execute(drizzleSql`SELECT id FROM "user" WHERE id='U1' FOR NO KEY UPDATE`);
  await applyEntry(tx,{userId:'U1',lot:'pack',amount:250,entryType:'qa_existing_pack_credits',idempotencyKey:'qa-review:existing-pack',refType:'qa',refId:reviewChargeId});
});
const [reviewPlanBefore] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='plan'`;
const [reviewPackBefore] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='pack'`;
const reviewAccessBefore = subscriptionAllowsAppUse(await getPlanState("U1"), new Date());
const reviewEventBase = eventSec();
const refundCreatedResponse = await webhook({ id: "evt_live_plan_refund_created", created: reviewEventBase - 60, type: "refund.created", livemode: true,
  data: { object: { id: "re_live_plan_refund_created", object: "refund", charge: reviewChargeId, payment_intent: reviewPaymentIntentId, amount: 2400, currency: "usd", status: "succeeded" } } });
const [refundCreatedHold] = await pg`SELECT kind,event_type,status,amount_minor,latest_event_id FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${reviewChargeId}`;
ok("P54b refund.created opens a subscription hold only after the canonical sale binding is verified",refundCreatedResponse.statusCode===200&&refundCreatedHold?.kind==='refunded'&&refundCreatedHold?.event_type==='refund.created'&&refundCreatedHold?.status==='open'&&Number(refundCreatedHold?.amount_minor)===2400&&refundCreatedHold?.latest_event_id==='evt_live_plan_refund_created',JSON.stringify({status:refundCreatedResponse.statusCode,hold:refundCreatedHold}));
const refundHoldEvent = { id: "evt_live_plan_refund_hold", created: reviewEventBase - 45, type: "charge.refunded", livemode: true,
  data: { object: { ...reviewCharge } } };
const refundHoldResponse = await webhook(refundHoldEvent);
const [refundHold] = await pg`SELECT id,kind,event_type,status,amount_minor,latest_event_id FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${reviewChargeId}`;
const [reviewSaleBinding] = await pg`SELECT sale_id,plan_key,billing_interval,stripe_price_id,amount_minor FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${subId} AND user_id='U1'`;
const [reviewPlanAfterRefund] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='plan'`;
const [reviewPackAfterRefund] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='pack'`;
const reviewAccessAfterRefund = subscriptionAllowsAppUse(await getPlanState("U1"), new Date());
const reviewGrantDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 2));
const dueWhileHeld = await grantPlanSaleMonth("U1", subId, reviewGrantDate);
const [reviewPlanAfterBlockedGrant] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='plan'`;
const disputeCreatedAt = reviewEventBase - 30;
const disputeClosedAt = reviewEventBase - 15;
const closedBeforeCreated = await webhook({ id: "evt_live_plan_dispute_closed_early", created: disputeClosedAt, type: "charge.dispute.closed", livemode: true,
  data: { object: { id: "dp_live_plan_review", charge: reviewChargeId, amount: 4900, currency: "usd", status: "won" } } });
const createdAfterClosed = await webhook({ id: "evt_live_plan_dispute_created_late", created: disputeCreatedAt, type: "charge.dispute.created", livemode: true,
  data: { object: { id: "dp_live_plan_review", charge: reviewChargeId, amount: 4900, currency: "usd", status: "needs_response" } } });
const duplicateDispute = await webhook({ id: "evt_live_plan_dispute_created_late", created: disputeCreatedAt, type: "charge.dispute.created", livemode: true,
  data: { object: { id: "dp_live_plan_review", charge: reviewChargeId, amount: 4900, currency: "usd", status: "needs_response" } } });
const [holdAfterOutOfOrder] = await pg`SELECT status,event_type,latest_event_id,latest_event_created FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${reviewChargeId}`;
const badResolution = await post(`/api/studio/billing/admin/plan-sale-review-holds/${refundHold?.id}/resolve`, { note: "short" }, QAAdmin);
const secondReviewChargeId = `${reviewChargeId}_second`;
await pg`INSERT INTO studio_plan_sale_review_holds
  (stripe_charge_id,stripe_payment_intent_id,stripe_invoice_id,stripe_subscription_id,user_id,kind,event_type,amount_minor,currency,status,latest_event_id)
  VALUES (${secondReviewChargeId},${reviewPaymentIntentId},${reviewInvoice.id},${subId},'U1','disputed','charge.dispute.created',1000,'USD','open','evt_live_plan_review_second')`;
const goodResolution = await post(`/api/studio/billing/admin/plan-sale-review-holds/${refundHold?.id}/resolve`, { note: "Reviewed provider state; resume future plan grants." }, QAAdmin);
const [resolvedHold] = await pg`SELECT status,review_note,reviewed_by,reviewed_at FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${reviewChargeId}`;
const staleAfterResolution = await webhook({ id: "evt_live_plan_dispute_stale_after_resolution", created: disputeCreatedAt, type: "charge.dispute.updated", livemode: true,
  data: { object: { id: "dp_live_plan_review", charge: reviewChargeId, amount: 4900, currency: "usd", status: "needs_response" } } });
const [stillResolvedHold] = await pg`SELECT status,event_type,latest_event_id,review_note,reviewed_by FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${reviewChargeId}`;
ok("P55 stale out-of-order dispute delivery cannot replace a newer provider event", holdAfterOutOfOrder?.status === "open"
  && holdAfterOutOfOrder?.event_type === "charge.dispute.closed"
  && holdAfterOutOfOrder?.latest_event_id === "evt_live_plan_dispute_closed_early",
  JSON.stringify({ closed: closedBeforeCreated.statusCode, late: createdAfterClosed.statusCode, hold: holdAfterOutOfOrder }));
ok("P56 stale out-of-order dispute delivery cannot reopen an admin-resolved hold", staleAfterResolution.statusCode === 200
  && stillResolvedHold?.status === "resolved"
  && stillResolvedHold?.event_type === "charge.dispute.closed"
  && stillResolvedHold?.latest_event_id === "evt_live_plan_dispute_closed_early"
  && stillResolvedHold?.review_note === "Reviewed provider state; resume future plan grants."
  && stillResolvedHold?.reviewed_by === "QA_ADMIN",
  JSON.stringify({ status: staleAfterResolution.statusCode, resolvedBefore: resolvedHold, holdAfter: stillResolvedHold }));
const grantAfterFirstResolution = await grantPlanSaleMonth("U1", subId, reviewGrantDate);
const secondHold = await pg`SELECT id FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${secondReviewChargeId}`;
const secondResolution = await post(`/api/studio/billing/admin/plan-sale-review-holds/${secondHold?.[0]?.id}/resolve`, { note: "Reviewed the separate dispute and confirmed the hold can close." }, QAAdmin);
const [resolvedSecondHold] = await pg`SELECT status,review_note,reviewed_by FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${secondReviewChargeId}`;
const resumedGrant = await grantPlanSaleMonth("U1", subId, reviewGrantDate);
const [reviewPlanAfterResume] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='plan'`;
const newerProviderEventAt = Math.floor(new Date(resolvedHold?.reviewed_at).getTime() / 1000) + 1;
const newerProviderEvent = await webhook({ id: "evt_live_plan_dispute_new_after_resolution", created: newerProviderEventAt, type: "charge.dispute.updated", livemode: true,
  data: { object: { id: "dp_live_plan_review", charge: reviewChargeId, amount: 4900, currency: "usd", status: "lost" } } });
const [reopenedAfterNewEvent] = await pg`SELECT status,latest_event_id,review_note,reviewed_by FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${reviewChargeId}`;
ok("P55 newer provider events remain visible and require a fresh manual review after resolution",newerProviderEvent.statusCode===200
  && reopenedAfterNewEvent?.status==='open'
  && reopenedAfterNewEvent?.latest_event_id==='evt_live_plan_dispute_new_after_resolution'
  && reopenedAfterNewEvent?.review_note===null
  && reopenedAfterNewEvent?.reviewed_by===null, JSON.stringify({ status: newerProviderEvent.statusCode, hold: reopenedAfterNewEvent }));
ok("P54 subscription refund opens a manual hold only after matching the owned sale; access and balances stay unchanged",refundHoldResponse.statusCode===200&&refundHold?.kind==='refunded'&&refundHold?.event_type==='charge.refunded'&&refundHold?.status==='open'&&Number(refundHold?.amount_minor)===2400&&reviewSaleBinding?.sale_id===String((pub1.sale as any).id)&&reviewSaleBinding?.plan_key==='plan_mid'&&reviewSaleBinding?.billing_interval==='month'&&reviewSaleBinding?.stripe_price_id===pMonth.id&&Number(reviewSaleBinding?.amount_minor)===4900&&reviewAccessBefore&&reviewAccessAfterRefund&&Number(reviewPlanBefore?.balance)===Number(reviewPlanAfterRefund?.balance)&&Number(reviewPackBefore?.balance)===250&&Number(reviewPackAfterRefund?.balance)===250&&dueWhileHeld.applied===false&&dueWhileHeld.reason==='manual_review_hold'&&Number(reviewPlanAfterBlockedGrant?.balance)===Number(reviewPlanBefore?.balance),JSON.stringify({saleBinding:reviewSaleBinding,hold:refundHold,balanceBefore:reviewPlanBefore?.balance,balanceAfter:reviewPlanAfterRefund?.balance,packBefore:reviewPackBefore?.balance,packAfter:reviewPackAfterRefund?.balance,accessBefore:reviewAccessBefore,accessAfter:reviewAccessAfterRefund,grant:dueWhileHeld}));
ok("P55 dispute close/create events remain held under out-of-order delivery and duplicates",closedBeforeCreated.statusCode===200&&createdAfterClosed.statusCode===200&&duplicateDispute.statusCode===200&&duplicateDispute.json().duplicate===true&&holdAfterOutOfOrder?.status==='open'&&holdAfterOutOfOrder?.event_type==='charge.dispute.closed'&&holdAfterOutOfOrder?.latest_event_id==='evt_live_plan_dispute_closed_early'&&new Date(holdAfterOutOfOrder?.latest_event_created).getTime()===disputeClosedAt*1000);
const fundsWithdrawnAt = newerProviderEventAt + 1;
const fundsReinstatedAt = newerProviderEventAt + 2;
const fundsWithdrawnEvent = { id: "evt_live_plan_dispute_funds_withdrawn", created: fundsWithdrawnAt, type: "charge.dispute.funds_withdrawn", livemode: true,
  data: { object: { id: "dp_live_plan_review", charge: reviewChargeId, amount: 4900, currency: "usd", status: "lost" } } };
const fundsReinstatedEvent = { id: "evt_live_plan_dispute_funds_reinstated", created: fundsReinstatedAt, type: "charge.dispute.funds_reinstated", livemode: true,
  data: { object: { id: "dp_live_plan_review", charge: reviewChargeId, amount: 4900, currency: "usd", status: "won" } } };
const fundsWithdrawnResponse = await webhook(fundsWithdrawnEvent);
const fundsReinstatedResponse = await webhook(fundsReinstatedEvent);
const fundsReinstatedReplay = await webhook(fundsReinstatedEvent);
const delayedFundsWithdrawn = await webhook({ ...fundsWithdrawnEvent, id: "evt_live_plan_dispute_funds_withdrawn_delayed" });
const [holdAfterFundsEvents] = await pg`SELECT kind,event_type,status,latest_event_id,latest_event_created FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${reviewChargeId}`;
const [planAfterFundsEvents] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='plan'`;
const [packAfterFundsEvents] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='pack'`;
const accessAfterFundsEvents = subscriptionAllowsAppUse(await getPlanState("U1"), new Date());
ok("P55 signed dispute funds-withdrawn and funds-reinstated events keep the hold open for manual review without moving access or credits",
  fundsWithdrawnResponse.statusCode === 200 && fundsReinstatedResponse.statusCode === 200
    && fundsReinstatedReplay.statusCode === 200 && fundsReinstatedReplay.json().duplicate === true
    && delayedFundsWithdrawn.statusCode === 200
    && holdAfterFundsEvents?.kind === 'disputed' && holdAfterFundsEvents?.event_type === 'charge.dispute.funds_reinstated'
    && holdAfterFundsEvents?.status === 'open' && holdAfterFundsEvents?.latest_event_id === 'evt_live_plan_dispute_funds_reinstated'
    && new Date(holdAfterFundsEvents?.latest_event_created).getTime() === fundsReinstatedAt * 1000
    && Number(planAfterFundsEvents?.balance) === Number(reviewPlanBefore?.balance)
    && Number(packAfterFundsEvents?.balance) === Number(reviewPackBefore?.balance)
    && accessAfterFundsEvents === reviewAccessBefore,
  JSON.stringify({ withdrawn: fundsWithdrawnResponse.statusCode, reinstated: fundsReinstatedResponse.statusCode, duplicate: fundsReinstatedReplay.json().duplicate, delayedWithdrawn: delayedFundsWithdrawn.statusCode, hold: holdAfterFundsEvents, planBalance: planAfterFundsEvents?.balance, packBalance: packAfterFundsEvents?.balance, access: accessAfterFundsEvents }));
ok("P56 future plan grants resume only after an admin resolves every open subscription hold",badResolution.statusCode===400&&goodResolution.statusCode===200&&goodResolution.json().futurePlanGrantsResumed===false&&resolvedHold?.status==='resolved'&&resolvedHold?.reviewed_by==='QA_ADMIN'&&resolvedHold?.review_note==='Reviewed provider state; resume future plan grants.'&&grantAfterFirstResolution.applied===false&&grantAfterFirstResolution.reason==='manual_review_hold'&&secondResolution.statusCode===200&&secondResolution.json().futurePlanGrantsResumed===true&&resolvedSecondHold?.status==='resolved'&&resolvedSecondHold?.reviewed_by==='QA_ADMIN'&&resumedGrant.applied===true&&Number(reviewPlanAfterResume?.balance)===1100&&subscriptionAllowsAppUse(await getPlanState("U1"),new Date()),JSON.stringify({badStatus:badResolution.statusCode,firstResolution:goodResolution.json(),resolvedHold,grantAfterFirstResolution,secondResolution:secondResolution.json(),resolvedSecondHold,resumedGrant,planBalance:reviewPlanAfterResume?.balance,packBalance:reviewPackAfterRefund?.balance,access:subscriptionAllowsAppUse(await getPlanState("U1"),new Date())}));
await db.transaction(async(tx:any)=>{
  await tx.execute(drizzleSql`SELECT id FROM "user" WHERE id='U1' FOR NO KEY UPDATE`);
  await applyEntry(tx,{userId:'U1',lot:'pack',amount:-250,entryType:'qa_fixture_cleanup',idempotencyKey:'qa-review:existing-pack-cleanup',refType:'qa',refId:reviewChargeId});
});
const [reviewPackAfterFixtureCleanup]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='pack'`;
ok('P56a manual-review fixture cleanup restores the pack lot before unrelated pack refund checks',Number(reviewPackAfterFixtureCleanup?.balance)===0,JSON.stringify({packBalance:reviewPackAfterFixtureCleanup?.balance}));

// Hold creation and monthly grants must serialize on the same user row. Keep the
// lock in a separate transaction, submit a canonical refund event, and confirm the
// webhook waits for that lock before it commits the hold.
const reviewRaceChargeId = `${reviewChargeId}_lock_race`;
liveCharges[reviewRaceChargeId] = { ...reviewCharge, id: reviewRaceChargeId };
let userLockReady!: () => void;
let releaseUserLock!: () => void;
const userLockAcquired = new Promise<void>((resolve) => { userLockReady = resolve; });
const userLockRelease = new Promise<void>((resolve) => { releaseUserLock = resolve; });
const heldUserRow = pg.begin(async (tx: any) => {
  await tx`SELECT id FROM "user" WHERE id='U1' FOR NO KEY UPDATE`;
  userLockReady();
  await userLockRelease;
});
await userLockAcquired;
const lockRaceEvent = { id: "evt_live_plan_review_lock_race", created: eventSec(), type: "refund.created", livemode: true,
  data: { object: { id: "re_live_plan_review_lock_race", object: "refund", charge: reviewRaceChargeId,
    payment_intent: reviewPaymentIntentId, amount: 2400, currency: "usd", status: "succeeded" } } };
const lockRaceRequest = webhook(lockRaceEvent);
let waitingOnUserLock = false;
for (let attempt = 0; attempt < 100; attempt++) {
  const [waiter] = await pg`SELECT count(*)::int AS count FROM pg_stat_activity
    WHERE pid <> pg_backend_pid() AND wait_event_type='Lock' AND query ILIKE '%FOR NO KEY UPDATE%'`;
  if (Number(waiter?.count) > 0) { waitingOnUserLock = true; break; }
  await new Promise((resolve) => setTimeout(resolve, 10));
}
releaseUserLock();
await heldUserRow;
const lockRaceResponse = await lockRaceRequest;
const [lockRaceHold] = await pg`SELECT kind,event_type,status FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${reviewRaceChargeId}`;
const grantAfterLockRace = await grantPlanSaleMonth("U1", subId, reviewGrantDate);
ok("P56b opening a subscription hold waits on the monthly-grant user lock and blocks later grants",
  waitingOnUserLock && lockRaceResponse.statusCode === 200 && lockRaceHold?.kind === "refunded"
    && lockRaceHold?.event_type === "refund.created" && lockRaceHold?.status === "open"
    && grantAfterLockRace.applied === false && grantAfterLockRace.reason === "manual_review_hold",
  JSON.stringify({ waitingOnUserLock, status: lockRaceResponse.statusCode, hold: lockRaceHold, grant: grantAfterLockRace }));

// A stale claim left by process death must be reclaimed by application-owned
// recovery after the checkout association already exists.
const staleReviewEvent = { id: "evt_live_plan_review_stale_claim", created: eventSec(), type: "refund.created", livemode: true,
  data: { object: { id: "re_live_plan_review_stale_claim", object: "refund", charge: reviewRaceChargeId,
    payment_intent: reviewPaymentIntentId, amount: 2400, currency: "usd", status: "succeeded" } } };
await pg`INSERT INTO studio_billing_pending_events (event_id,type,subscription_id,payload,state,detail,event_created,claimed_at)
  VALUES (${staleReviewEvent.id},${staleReviewEvent.type},${subId},${JSON.stringify(staleReviewEvent)}::jsonb,'replaying','process_crash',now() - interval '11 minutes',now() - interval '11 minutes')`;
await pg`INSERT INTO studio_billing_stripe_events (event_id,type,livemode,outcome,detail)
  VALUES (${staleReviewEvent.id},${staleReviewEvent.type},true,'pending','subscription_review_binding_not_committed')`;
const { recoverPendingInvoicePaidOnce } = await import("./webhook.js");
const { withRecoveryContext, newRecoveryCounts } = await import("../recovery-context.js");
await withRecoveryContext({ cap: 10, lanes: { invoice: newRecoveryCounts(), llm: newRecoveryCounts(), uncertain: newRecoveryCounts() } },
  async () => recoverPendingInvoicePaidOnce(fakeLive));
const [recoveredReviewEvent] = await pg`SELECT state FROM studio_billing_pending_events WHERE event_id=${staleReviewEvent.id}`;
const [recoveredReviewStripeEvent] = await pg`SELECT outcome FROM studio_billing_stripe_events WHERE event_id=${staleReviewEvent.id}`;
const [recoveredReviewHold] = await pg`SELECT kind,status,latest_event_id FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${reviewRaceChargeId}`;
ok("P56c recovery reclaims a stale replaying subscription review event and records its hold",
  recoveredReviewEvent?.state === "replayed" && recoveredReviewStripeEvent?.outcome === "processed"
    && recoveredReviewHold?.kind === "refunded" && recoveredReviewHold?.status === "open"
    && recoveredReviewHold?.latest_event_id === staleReviewEvent.id,
  JSON.stringify({ pending: recoveredReviewEvent, stripeEvent: recoveredReviewStripeEvent, hold: recoveredReviewHold }));
const pendingRefundUpdate = await webhook({ id: "evt_live_plan_refund_pending", created: eventSec(), type: "refund.updated", livemode: true,
  data: { object: { id: "re_live_plan_refund_pending", object: "refund", charge: reviewRaceChargeId,
    payment_intent: reviewPaymentIntentId, amount: 2400, currency: "usd", status: "canceled" } } });
const [pendingRefundHold] = await pg`SELECT kind,event_type,status FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${reviewRaceChargeId}`;
ok("P56c1 pending or canceled refund updates stay in the neutral manual-review lane",
  pendingRefundUpdate.statusCode === 200 && pendingRefundHold?.kind === "refund_review"
    && pendingRefundHold?.event_type === "refund.updated" && pendingRefundHold?.status === "open",
  JSON.stringify({ status: pendingRefundUpdate.statusCode, hold: pendingRefundHold }));

// Stripe Refund objects may omit charge; recover it from PaymentIntent.latest_charge
// and keep a failed refund distinct from a completed refund in the manual hold.
const reviewFailedChargeId = `${reviewChargeId}_refund_failed`;
liveCharges[reviewFailedChargeId] = { ...reviewCharge, id: reviewFailedChargeId };
livePis[reviewPaymentIntentId] = { id: reviewPaymentIntentId, latest_charge: reviewFailedChargeId };
const failedPlanRefund = await webhook({ id: "evt_live_plan_refund_failed", created: eventSec(), type: "refund.failed", livemode: true,
  data: { object: { id: "re_live_plan_refund_failed", object: "refund", charge: null,
    payment_intent: reviewPaymentIntentId, amount: 2400, currency: "usd", status: "failed" } } });
const [failedPlanRefundHold] = await pg`SELECT kind,event_type,status,latest_event_id FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${reviewFailedChargeId}`;
ok("P56d refund.failed uses PaymentIntent.latest_charge and opens a distinctly labeled manual hold",
  failedPlanRefund.statusCode === 200 && failedPlanRefundHold?.kind === "refund_failed"
    && failedPlanRefundHold?.event_type === "refund.failed" && failedPlanRefundHold?.status === "open"
    && failedPlanRefundHold?.latest_event_id === "evt_live_plan_refund_failed",
  JSON.stringify({ status: failedPlanRefund.statusCode, hold: failedPlanRefundHold }));

// ---------- P1-P6: canonical USD pack lane (approved 350/900/1800, subscriber-gated) ----------
const packPrices: any = {};
for (const [lk, amount] of [["studio_pack_small", 1999], ["studio_pack_medium", 4999], ["studio_pack_large", 9999]] as const) {
  packPrices[lk] = await fakeLive.prices.create({ lookup_key: lk, currency: "usd", unit_amount: amount, type: "one_time", recurring: null });
}
const { resolvePackPriceId } = await import('./stripe.js');
const priorLookupPrefix=process.env.STUDIO_TEST_PACK_LOOKUP_PREFIX;
process.env.STUDIO_TEST_PACK_LOOKUP_PREFIX='qa-resolver-';
const resolverLookup='qa-resolver-pack_small';
const validResolverPrice={id:'price_qa_resolver_valid',lookup_key:resolverLookup,active:true,livemode:true,currency:'usd',unit_amount:1999,type:'one_time',tax_behavior:'unspecified',recurring:null};
const resolverClient=(data:any[])=>({prices:{list:async()=>({data})}});
const resolverFailure=async(data:any[],expectedLivemode=true)=>{try{await resolvePackPriceId(resolverClient(data) as any,{key:'pack_small',priceMinor:1999,currency:'usd'},expectedLivemode);return''}catch(error){return String((error as any)?.code??'')}};
const resolverPass=await resolvePackPriceId(resolverClient([validResolverPrice]) as any,{key:'pack_small',priceMinor:1999,currency:'usd'},true);
const resolverFailures=await Promise.all([
  resolverFailure([]),
  resolverFailure([validResolverPrice,{...validResolverPrice,id:'price_qa_resolver_duplicate'}]),
  resolverFailure([{...validResolverPrice,lookup_key:'qa-resolver-pack_medium'}]),
  resolverFailure([{...validResolverPrice,active:false}]),
  resolverFailure([{...validResolverPrice,currency:'jpy'}]),
  resolverFailure([{...validResolverPrice,unit_amount:2000}]),
  resolverFailure([{...validResolverPrice,type:'recurring',recurring:{interval:'month'}}]),
  resolverFailure([{...validResolverPrice,tax_behavior:'inclusive'}]),
  resolverFailure([{...validResolverPrice,livemode:false}]),
]);
ok('P0 pack resolver refuses missing/duplicate/wrong-key/inactive/lane/currency/amount/recurring/inclusive provider prices',resolverPass===validResolverPrice.id&&resolverFailures.join(',')==='pack_price_unavailable,pack_price_mismatch,pack_price_mismatch,pack_price_mismatch,pack_price_mismatch,pack_price_mismatch,pack_price_mismatch,pack_price_mismatch,pack_price_mismatch',JSON.stringify({resolved:resolverPass,failures:resolverFailures}));
if(priorLookupPrefix===undefined)delete process.env.STUDIO_TEST_PACK_LOOKUP_PREFIX;else process.env.STUDIO_TEST_PACK_LOOKUP_PREFIX=priorLookupPrefix;
r = await get("/api/studio/billing/catalog", U1);
const packs = r.json().packs;
ok("P1 catalog: approved USD packs, correct amounts/credits, subscriber-available", packs?.length === 3 && packs[0].currency === "usd" && packs[0].priceUsdCents === 1999 && packs[0].credits === 350 && packs[1].priceUsdCents === 4999 && packs[1].credits === 900 && packs[2].priceUsdCents === 9999 && packs[2].credits === 1800 && packs.every((p: any) => p.available === true), JSON.stringify(packs));
r = await post("/api/studio/billing/checkout", { item: "pack_small" }, U1);
const packSess = Object.values(liveSessions).find((x: any) => x.mode === "payment") as any;
ok("P2 pack checkout: payment-mode session, verified USD price, card save (setup_future_usage on_session)", r.statusCode === 200 && packSess?.line_items?.[0]?.price === packPrices.studio_pack_small.id && packSess?.payment_intent_data?.setup_future_usage === "on_session" && packSess?.automatic_tax?.enabled===true);
packSess.status = "complete"; packSess.payment_status = "paid"; packSess.currency = "usd";
packSess.amount_subtotal = 1999; packSess.amount_total = 1999;
packSess.total_details = { amount_tax: 0, amount_discount: 0, amount_shipping: 0 };
packSess.payment_intent = "pi_live_pack1"; packSess.customer = "cus_live_U1";
packSess._lines = [{ quantity: 1, price: { id: packPrices.studio_pack_small.id }, currency: "usd", amount_subtotal: 1999, amount_tax: 0, amount_discount: 0, amount_total: 1999 }];
livePis["pi_live_pack1"] = { id: "pi_live_pack1", status: "succeeded", livemode: true, currency: "usd", amount_received: 1999, customer: "cus_live_U1" };
r = await webhook({ id: "evt_live_pack", created: eventSec(), type: "checkout.session.completed", livemode: true, data: { object: packSess } });
const [packGrant] = await pg`SELECT amount, lot, entry_type FROM studio_billing_ledger WHERE user_id = 'U1' AND entry_type = 'purchase_pack'`;
const [packIntent] = await pg`SELECT status FROM studio_billing_checkout_intents WHERE session_id = ${packSess.id}`;
ok("P3 live pack checkout.session.completed -> 350 pack credits, intent completed", r.statusCode === 200 && Number(packGrant?.amount) === 350 && packGrant?.lot === "pack" && packIntent?.status === "completed");
r = await webhook({ id: "evt_live_pack", created: eventSec(), type: "checkout.session.completed", livemode: true, data: { object: packSess } });
ok("P4 pack session redelivery -> duplicate:true, still one grant", r.statusCode === 200 && r.json().duplicate === true);
const packTampered = { ...packSess, amount_total: 2000, total_details: { amount_tax: 1, amount_discount: 0, amount_shipping: 0 } };
r = await webhook({ id: "evt_live_pack_bad", created: eventSec(), type: "checkout.session.completed", livemode: true, data: { object: packTampered } });
const [packBadEvt] = await pg`SELECT outcome, detail FROM studio_billing_stripe_events WHERE event_id = 'evt_live_pack_bad'`;
const [packGrants] = await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id = 'U1' AND entry_type = 'purchase_pack'`;
ok("P5 unverified-tax pack total -> recorded permanent skip (pack_checkout_mismatch), no extra grant", r.statusCode === 200 && packBadEvt?.outcome === "skipped" && packBadEvt?.detail === "pack_checkout_mismatch" && packGrants?.n === 1);
r = await webhook({ id: "evt_live_pack_ref", created: eventSec(), type: "charge.refunded", livemode: true, data: { object: { payment_intent: "pi_live_pack1", amount_refunded: 1999, currency: "usd" } } });
const [packRef] = await pg`SELECT kind, amount_minor, currency, status FROM studio_billing_pack_refunds WHERE event_id = 'evt_live_pack_ref'`;
const [packLot] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id = 'U1' AND lot = 'pack'`;
ok("P6 pack refund -> durable owner-visible record, credits UNTOUCHED (policy pending, fail-soft)", r.statusCode === 200 && packRef?.kind === "refunded" && Number(packRef?.amount_minor) === 1999 && packRef?.currency === "USD" && packRef?.status === "recorded" && Number(packLot?.balance) === 350);
r = await webhook({ id: "evt_live_pack_refund_created", created: eventSec(), type: "refund.created", livemode: true,
  data: { object: { id: "re_live_pack1", object: "refund", payment_intent: "pi_live_pack1", amount: 1999, currency: "usd", status: "succeeded" } } });
const [packRefundCreated] = await pg`SELECT kind,amount_minor,currency,status FROM studio_billing_pack_refunds WHERE event_id='evt_live_pack_refund_created'`;
const [packLotAfterRefundCreated] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='pack'`;
ok("P6b refund.created stays in the separate pack-refund lane and leaves credits unchanged",r.statusCode===200&&packRefundCreated?.kind==='refunded'&&Number(packRefundCreated?.amount_minor)===1999&&packRefundCreated?.currency==='USD'&&packRefundCreated?.status==='recorded'&&Number(packLotAfterRefundCreated?.balance)===350,JSON.stringify({refund:packRefundCreated,balance:packLotAfterRefundCreated?.balance}));
r = await webhook({ id: "evt_live_pack_refund_failed", created: eventSec(), type: "refund.failed", livemode: true,
  data: { object: { id: "re_live_pack_failed", object: "refund", payment_intent: "pi_live_pack1", amount: 1999, currency: "usd", status: "failed" } } });
const [packRefundFailed] = await pg`SELECT kind,amount_minor,currency,status FROM studio_billing_pack_refunds WHERE event_id='evt_live_pack_refund_failed'`;
const [packLotAfterRefundFailed] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='pack'`;
ok("P6c refund.failed is a distinct pack record and leaves credits unchanged",r.statusCode===200&&packRefundFailed?.kind==='refund_failed'&&Number(packRefundFailed?.amount_minor)===1999&&packRefundFailed?.currency==='USD'&&packRefundFailed?.status==='recorded'&&Number(packLotAfterRefundFailed?.balance)===350,JSON.stringify({refund:packRefundFailed,balance:packLotAfterRefundFailed?.balance}));
r = await webhook({ id: "evt_live_pack_refund_canceled", created: eventSec(), type: "refund.updated", livemode: true,
  data: { object: { id: "re_live_pack_canceled", object: "refund", payment_intent: "pi_live_pack1", amount: 1999, currency: "usd", status: "canceled" } } });
const [packRefundCanceled] = await pg`SELECT kind,amount_minor,currency,status FROM studio_billing_pack_refunds WHERE event_id='evt_live_pack_refund_canceled'`;
ok("P6d canceled pack refunds are visible without being labeled refunded",r.statusCode===200&&packRefundCanceled?.kind==='refund_review'&&Number(packRefundCanceled?.amount_minor)===1999&&packRefundCanceled?.currency==='USD'&&packRefundCanceled?.status==='recorded');
r = await webhook({ id: "evt_live_pack_dispute", created: eventSec(), type: "charge.dispute.created", livemode: true, data: { object: { payment_intent: "pi_live_pack1", amount: 1999, currency: "usd" } } });
const [packDispute] = await pg`SELECT kind,amount_minor,currency,status FROM studio_billing_pack_refunds WHERE event_id='evt_live_pack_dispute'`;
const [packLotAfterDispute] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='pack'`;
ok("P6a dashboard dispute is recorded for manual review and leaves pack credits unchanged",r.statusCode===200&&packDispute?.kind==='disputed'&&Number(packDispute?.amount_minor)===1999&&packDispute?.currency==='USD'&&packDispute?.status==='recorded'&&Number(packLotAfterDispute?.balance)===350);

// Independent tax-bearing and canonical-binding regression proofs.
r = await post("/api/studio/billing/checkout", { item: "pack_small" }, U1);
const taxed = Object.values(liveSessions).filter((x:any)=>x.mode==='payment').at(-1) as any;
taxed.status='complete';taxed.payment_status='paid';taxed.currency='usd';taxed.amount_subtotal=1999;taxed.amount_total=2239;taxed.total_details={amount_tax:240,amount_discount:0,amount_shipping:0};taxed.automatic_tax={enabled:true,status:'complete'};taxed.customer='cus_live_U1';taxed.payment_intent='pi_live_taxed';taxed._lines=[{quantity:1,price:{id:packPrices.studio_pack_small.id},currency:'usd',amount_subtotal:1999,amount_tax:240,amount_discount:0,amount_total:2239}];livePis.pi_live_taxed={id:'pi_live_taxed',status:'succeeded',livemode:true,currency:'usd',amount_received:2239,customer:'cus_live_U1'};
let negativeSeq=0;
async function rejectPack(label:string,mutate:()=>void,restore:()=>void,detail:string){mutate();const id='evt_live_packnegative'+(++negativeSeq);const rr=await webhook({id,created:eventSec(),type:'checkout.session.completed',livemode:true,data:{object:taxed}});restore();const [ev]=await pg`SELECT outcome,detail FROM studio_billing_stripe_events WHERE event_id=${id}`;const [n]=await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id='U1' AND entry_type='purchase_pack'`;ok(label,rr.statusCode===200&&ev?.outcome==='skipped'&&ev?.detail===detail&&n?.n===1,JSON.stringify(ev));}
await rejectPack('P8 wrong customer refuses without grant',()=>{taxed.customer='cus_wrong'},()=>{taxed.customer='cus_live_U1'},'pack_customer_mismatch');
await rejectPack('P9 wrong canonical price refuses',()=>{taxed._lines[0].price.id='price_wrong'},()=>{taxed._lines[0].price.id=packPrices.studio_pack_small.id},'pack_line_mismatch');
await rejectPack('P10 extra canonical line refuses',()=>{taxed._lines.push({...taxed._lines[0]})},()=>{taxed._lines.pop()},'pack_line_mismatch');
await rejectPack('P11 wrong PI paid total refuses',()=>{livePis.pi_live_taxed.amount_received=1999},()=>{livePis.pi_live_taxed.amount_received=2239},'pack_payment_mismatch');
await rejectPack('P12 wrong PI customer refuses',()=>{livePis.pi_live_taxed.customer='cus_wrong'},()=>{livePis.pi_live_taxed.customer='cus_live_U1'},'pack_payment_mismatch');
await rejectPack('P15 canonical line tax mismatch refuses',()=>{taxed._lines[0].amount_tax=241},()=>{taxed._lines[0].amount_tax=240},'pack_line_mismatch');
await rejectPack('P16 canonical line discount refuses',()=>{taxed._lines[0].amount_discount=1},()=>{taxed._lines[0].amount_discount=0},'pack_line_mismatch');
r=await webhook({id:'evt_live_packtaxed',created:eventSec(),type:'checkout.session.completed',livemode:true,data:{object:taxed}});
const [taxGrant]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='pack'`;
ok('P13 verified nonzero automatic tax grants exactly350, paid2239/base1999',r.statusCode===200&&Number(taxGrant?.balance)===700,r.body);
r=await post('/api/studio/billing/checkout/reconcile',{sessionId:taxed.id},U1);
const [taxGrantAfter]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U1' AND lot='pack'`;
ok('P14 reconcile taxed webhook purchase idempotent, no second grant',r.statusCode===200&&r.json().reconcile?.status==='fulfilled'&&r.json().reconcile?.newlyGranted===false&&Number(taxGrantAfter?.balance)===700,r.body);

// MCP and HTTP use the same catalog/checkout implementation. Gate blocks before provider calls.
const appBilling=await import("../node-studio/app/billing.js");
const mcpDeps={isUserSuspended:async()=>false,getStripeClient:async()=>fakeLive,getExpectedLivemode:async()=>true};
const mcpCatalog=await appBilling.getBillingCatalog({id:"U1"},mcpDeps);
ok("P17 MCP catalog shares USD prices and subscriber availability",mcpCatalog.packs[0].priceUsdCents===1999&&mcpCatalog.packs[0].credits===350&&mcpCatalog.packs[0].available);
process.env.STUDIO_USD_PACK_SALES_ENABLED="0";
const sessionCount=Object.keys(liveSessions).length;
r=await post("/api/studio/billing/checkout",{item:"pack_small"},U1);
let mcpBlocked=false;try{await appBilling.createCheckout({id:"U1"},mcpDeps,{item:"pack_small"})}catch(e:any){mcpBlocked=e.code==="pack_sales_unavailable"}
const blockedCatalog=await appBilling.getBillingCatalog({id:"U1"},mcpDeps);
ok("P18 public pack gate OFF blocks HTTP and MCP before session creation",r.statusCode===503&&r.json().error.code==="pack_sales_unavailable"&&mcpBlocked&&Object.keys(liveSessions).length===sessionCount&&blockedCatalog.packs.every((p:any)=>p.available===false));
let planExistingGuard=false;try{await appBilling.createCheckout({id:"U1"},mcpDeps,{item:"plan_mid",interval:"month"})}catch(e:any){planExistingGuard=e.code==="plan_already_active"}
ok("P19 pack gate OFF preserves existing subscription checkout guard",planExistingGuard);
process.env.STUDIO_USD_PACK_SALES_ENABLED="1";
const mcpPack=await appBilling.createCheckout({id:"U1"},mcpDeps,{item:"pack_small"});
ok("P20 MCP pack uses shared USD checkout",!!mcpPack.checkout.id&&Object.values(liveSessions).some((x:any)=>x.id===mcpPack.checkout.id&&x.mode==="payment"));

// ---------- L11/L12: lifecycle ----------
liveSubs[subId].cancel_at_period_end = true;
r = await webhook({ id: "evt_live_su", created: eventSec(), type: "customer.subscription.updated", livemode: true, data: { object: liveSubs[subId] } });
const [cust3] = await pg`SELECT cancel_at_period_end FROM studio_billing_customers WHERE user_id = 'U1'`;
ok("L25 subscription.updated -> cancel_at_period_end recorded (non-vacuous: real bound state)", r.statusCode === 200 && cust3?.cancel_at_period_end === true);
liveSubs[subId].status = "canceled";
r = await webhook({ id: "evt_live_sd", created: eventSec(), type: "customer.subscription.deleted", livemode: true, data: { object: { ...liveSubs[subId] } } });
const [cust4] = await pg`SELECT plan_key, stripe_subscription_id, plan_current_period_end FROM studio_billing_customers WHERE user_id = 'U1'`;
ok("L26 subscription.deleted -> plan cleared", r.statusCode === 200 && cust4?.plan_key === null && cust4?.stripe_subscription_id === null && cust4?.plan_current_period_end === null);
r = await webhook({ id: "evt_live_sd2", created: eventSec(), type: "customer.subscription.deleted", livemode: true, data: { object: { ...liveSubs[subId] } } });
ok("L27 stale lifecycle redelivery -> skipped, state untouched", r.statusCode === 200 && r.json().skipped === "stale_subscription_event");

r = await post("/api/studio/billing/checkout", { item: "pack_medium" }, U1);
ok("P7 no active subscription -> 402 subscription_required, no pack session", r.statusCode === 402 && r.json().error.code === "subscription_required");

// ---------- L13: annual prepayment buys monthly credit periods, not a yearly lump ----------
const annualCheckout = await post("/api/studio/billing/checkout", { item: "plan_mid", interval: "year" }, U2);
const annualCheckoutSession = Object.values(liveSessions).find((x: any) => x.metadata?.userId === "U2" && x.mode === "subscription") as any;
ok("L28 annual checkout uses the published annual price", annualCheckout.statusCode === 200 && annualCheckoutSession?.line_items?.[0]?.price === pYear.id && annualCheckoutSession?.customer === "cus_live_U2");
const annualSubId = `sub_live_annual_${randomUUID().slice(0, 8)}`;
const annualEndSec = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 12, 1, 0, 0, 0) / 1000);
annualCheckoutSession.status = "complete";
annualCheckoutSession.payment_status = "paid";
annualCheckoutSession.currency = "usd";
annualCheckoutSession.amount_subtotal = 46800;
annualCheckoutSession.amount_total = 46800;
annualCheckoutSession.total_details = { amount_tax: 0, amount_discount: 0, amount_shipping: 0 };
annualCheckoutSession.subscription = annualSubId;
liveSubs[annualSubId] = {
  id: annualSubId, object: "subscription", livemode: true, status: "active", customer: "cus_live_U2",
  metadata: { userId: "U2", itemKey: "plan_mid" }, billing_cycle_anchor: anchorSec, cancel_at_period_end: false,
  items: { object: "list", data: [{ id: "si_annual_U2", price: { id: pYear.id }, quantity: 1, current_period_start: anchorSec, current_period_end: annualEndSec }], has_more: false },
};
annualCheckoutSession.customer = "cus_live_U2";
const annualInvoice = {
  id: "in_live_annual_0", object: "invoice", livemode: true, status: "paid", billing_reason: "subscription_create", currency: "usd",
  amount_paid: 46800, amount_due: 46800, amount_remaining: 0, total: 46800, subtotal: 46800,
  total_excluding_tax: 46800, subtotal_excluding_tax: 46800, amount_shipping: 0,
  starting_balance: 0, pre_payment_credit_notes_amount: 0, post_payment_credit_notes_amount: 0,
  total_discount_amounts: [], total_pretax_credit_amounts: [], total_taxes: [],
  customer: "cus_live_U2", parent: { subscription_details: { subscription: annualSubId } },
  lines: { object: "list", has_more: false, data: [{ pricing: { price_details: { price: pYear.id } }, quantity: 1, amount: 46800, currency: "usd", period: { start: anchorSec, end: annualEndSec } }] },
};
const annualPaidEvent = { id: "evt_live_annual_invoice", created: eventSec(), type: "invoice.paid", livemode: true, data: { object: annualInvoice } };
r = await webhook(annualPaidEvent);
const [annualPending] = await pg`SELECT state,detail FROM studio_billing_pending_events WHERE event_id='evt_live_annual_invoice'`;
const [annualBeforeCheckoutBinding] = await pg`SELECT stripe_subscription_id FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${annualSubId}`;
const [annualBeforeCheckoutGrant] = await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id='U2' AND entry_type='grant_plan_monthly'`;
ok("L28a out-of-order annual invoice is durably pending before checkout association, with no binding or credits", annualPending?.state === "pending" && !annualBeforeCheckoutBinding && Number(annualBeforeCheckoutGrant?.n) === 0);
r = await webhook({ id: "evt_live_annual_checkout", created: eventSec(), type: "checkout.session.completed", livemode: true, data: { object: annualCheckoutSession } });
const [annualBinding] = await pg`SELECT billing_interval, amount_minor, monthly_credits FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id = ${annualSubId}`;
const [annualFirstGrant] = await pg`SELECT amount FROM studio_billing_ledger WHERE user_id='U2' AND entry_type='grant_plan_monthly'`;
const [annualPendingAfterReplay] = await pg`SELECT state FROM studio_billing_pending_events WHERE event_id='evt_live_annual_invoice'`;
ok("L29 checkout replays the earlier signed annual invoice and grants one first credit period", r.statusCode === 200 && annualPendingAfterReplay?.state === "replayed" && annualBinding?.billing_interval === "year" && Number(annualBinding?.amount_minor) === 46800 && Number(annualBinding?.monthly_credits) === 1100 && Number(annualFirstGrant?.amount) === 1100,JSON.stringify({checkout:r.statusCode,pending:annualPendingAfterReplay?.state,binding:annualBinding,grant:annualFirstGrant?.amount}));
const annualEventReplay = await webhook(annualPaidEvent);
const [annualGrantAfterReplay] = await pg`SELECT count(*)::int AS n,coalesce(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id='U2' AND entry_type='grant_plan_monthly'`;
ok("L29a late duplicate of the original annual invoice does not create another credit period", annualEventReplay.statusCode === 200 && annualEventReplay.json().duplicate === true && Number(annualGrantAfterReplay?.n) === 1 && Number(annualGrantAfterReplay?.amount) === 1100);
await db.transaction(async (tx) => {
  const d = await debitCredits(tx, "U2", { amount: 800, entryType: "generation", idempotencyKey: "qa-annual-debit", lotOrder: GENERATION_LOT_ORDER, refType: "qa", refId: "annual" });
  if (!d.applied) throw new Error("qa annual debit did not apply");
});
const annualMonthTwo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2, 0, 0, 0));
const annualRenewal = await issueDuePlanSaleCredits(annualMonthTwo, 100);
const annualRenewalReplay = await issueDuePlanSaleCredits(annualMonthTwo, 100);
const [annualLot] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U2' AND lot='plan'`;
const [annualPeriods] = await pg`SELECT count(*)::int AS n FROM studio_plan_sale_credit_periods WHERE stripe_subscription_id=${annualSubId}`;
ok("L30 production due-credit issuer resets annual plan leftovers once and its retry is idempotent", annualRenewal.checked === 1 && annualRenewal.applied === 1 && annualRenewalReplay.checked === 1 && annualRenewalReplay.applied === 0 && Number(annualLot?.balance) === 1100 && Number(annualPeriods?.n) === 2);
const annualExpired = await grantPlanSaleMonth("U2", annualSubId, new Date(annualEndSec * 1000));
ok("L31 annual plan grants nothing at its paid-through boundary", annualExpired.applied === false && annualExpired.reason === "inactive_or_unbound" && Number(annualPeriods?.n) === 2);

// ---------- L32-L40: plan-change service and persistence seams ----------
// Run these only in this explicitly disposable fixture. Provider writes below mutate
// the in-memory LIVE-shaped fake; no Stripe request or payment is made by this section.
process.env.STUDIO_PLAN_CHANGES_ENABLED = "1";
process.env.STUDIO_PLAN_CHANGE_FULFILLMENT_ENABLED = "1";
const { appPlanChangeDeps } = await import("./plan-change-app.js");
const { prepareUpgradeQuote, confirmUpgrade, reconcileUpgrade } = await import("./plan-change-service.js");
const { prepareDowngrade, confirmDowngrade, reconcileDowngrade } = await import("./plan-change-downgrade.js");
const { addIntervalEnd } = await import("./plan-change-schedule.js");
const proDraft = await savePlanSaleDraft("plan_pro", { currency: "usd", monthlyPriceCents: 9900, annualMonthlyPriceCents: 7900, monthlyCompareCents: 11900, annualMonthlyCompareCents: 11900, monthlyCredits: 2400, annualMonthlyCredits: 2400 });
const proPublication = await publishPlanSale(fakeLive, "plan_pro", String(proDraft.id));
const proYearPrice = createdPrices.find((p) => p.id === (proPublication.sale as any).annual_stripe_price_id);
const proTermsPublished = (proPublication.sale as any).terms;
ok("L32 Pro target sale publishes canonical $99/month, $948/year, 2,400-credit terms", proYearPrice?.unit_amount === 94800 && proYearPrice?.currency === "usd" && proYearPrice?.recurring?.interval === "year" && proTermsPublished?.monthlyCredits === 2400 && proTermsPublished?.annualMonthlyCredits === 2400);

const upgradeInvoices: Record<string, any> = { [annualInvoice.id]: annualInvoice };
const u3SubId = "sub_live_qa_monthly_u3", u3CustomerId = "cus_live_U3", u3ItemId = "si_live_qa_monthly_u3";
const u3Invoice = { id: "in_live_qa_monthly_u3", object: "invoice", livemode: true, status: "paid", billing_reason: "subscription_create", currency: "usd", customer: u3CustomerId, amount_paid: 4900, amount_due: 4900, amount_remaining: 0, parent: { subscription_details: { subscription: u3SubId } }, lines: { data: [{ pricing: { price_details: { price: pMonth.id } } }] } };
upgradeInvoices[u3Invoice.id] = u3Invoice;
await pg`INSERT INTO "user" (id,name,email,email_verified) VALUES ('U3','Monthly Buyer','monthly@qa.test',true)`;
await pg`INSERT INTO studio_billing_customers (user_id,stripe_test_customer_id,plan_key,stripe_subscription_id,plan_current_period_end) VALUES ('U3',${u3CustomerId},'plan_mid',${u3SubId},${new Date(nextMonthSec*1000).toISOString()}::timestamp)`;
await pg`INSERT INTO studio_plan_sale_subscriptions (stripe_subscription_id,user_id,plan_key,sale_id,currency,amount_minor,billing_interval,stripe_price_id,monthly_credits,credit_anchor,paid_through) VALUES (${u3SubId},'U3','plan_mid',${String((pub1.sale as any).id)}::uuid,'usd',4900,'month',${pMonth.id},1100,${new Date(anchorSec*1000).toISOString()}::timestamptz,${new Date(nextMonthSec*1000).toISOString()}::timestamptz)`;
liveCustomers[u3CustomerId] = { id: u3CustomerId, livemode: true, email: "monthly@qa.test", invoice_settings: {} };
const proSub = liveSubs[annualSubId];
Object.assign(proSub, { collection_method: "charge_automatically", billing_mode: { type: "classic" }, default_payment_method: { id: "pm_live_U2", type: "card" }, latest_invoice: annualInvoice.id, cancel_at: null, pause_collection: null, pending_update: null, schedule: null });
proSub.items.data[0].price = pYear;
const u3Sub = liveSubs[u3SubId] = { id: u3SubId, object: "subscription", livemode: true, status: "active", customer: u3CustomerId, metadata: { userId: "U3", itemKey: "plan_mid" }, collection_method: "charge_automatically", billing_mode: { type: "classic" }, default_payment_method: { id: "pm_live_U3", type: "card" }, latest_invoice: u3Invoice.id, billing_cycle_anchor: anchorSec, cancel_at_period_end: false, cancel_at: null, pause_collection: null, pending_update: null, schedule: null, items: { object: "list", has_more: false, data: [{ id: u3ItemId, price: pMonth, quantity: 1, current_period_start: anchorSec, current_period_end: nextMonthSec }] } };
fakeLive.prices.retrieve = async (id: string) => createdPrices.find((p) => p.id === id) ?? { id, livemode: true, active: false };
fakeLive.invoices = {
  retrieve: async (id: string) => { const invoice = upgradeInvoices[id]; if (!invoice) throw new Error(`No such fake invoice ${id}`); return invoice; },
  createPreview: async (input: any) => {
    const sub = liveSubs[input.subscription]; if (!sub) throw new Error("No such fake subscription for preview");
    const targetPriceId = input.subscription_details.items[0].price;
    const itemId = sub.items.data[0].id;
    return { id: "upcoming_qa", object: "invoice", livemode: true, customer: sub.customer, currency: "usd", amount_due: previewAmountMinor, parent: { subscription_details: { subscription: sub.id } }, lines: { has_more: false, data: [{ pricing: { price_details: { price: sub.items.data[0].price.id } }, parent: { subscription_item_details: { subscription_item: itemId } } }, { pricing: { price_details: { price: targetPriceId } }, parent: { subscription_item_details: { subscription_item: itemId } } }] } };
  },
};
let previewAmountMinor = 41900, subscriptionUpdateCount = 0;
fakeLive.subscriptions.update = async (id: string, params: any, opts: any) => {
  const sub = liveSubs[id]; if (!sub) throw new Error("No such fake subscription");
  subscriptionUpdateCount++;
  const item = sub.items.data[0], target = createdPrices.find((p) => p.id === params.items?.[0]?.price);
  if (!target || !opts?.idempotencyKey?.startsWith("plan-change:")) throw new Error("Unexpected fake plan-change update");
  const interval = target.recurring.interval;
  const start = params.billing_cycle_anchor === "now" ? Number(params.proration_date) : item.current_period_start;
  const end = interval === item.price.recurring.interval ? item.current_period_end : addIntervalEnd(start, interval);
  item.price = target; item.current_period_start = start; item.current_period_end = end;
  if (params.billing_cycle_anchor === "now") sub.billing_cycle_anchor = start;
  const invoiceId = `in_live_qa_plan_change_${subscriptionUpdateCount}`;
  sub.latest_invoice = invoiceId;
  upgradeInvoices[invoiceId] = { id: invoiceId, object: "invoice", livemode: true, status: "paid", billing_reason: "subscription_update", currency: "usd", customer: sub.customer, amount_paid: previewAmountMinor, amount_due: previewAmountMinor, amount_remaining: 0, created: eventSec(), parent: { subscription_details: { subscription: sub.id } }, lines: { has_more: false, data: [{ pricing: { price_details: { price: target.id } }, quantity: 1, amount: previewAmountMinor, currency: "usd", period: { start, end }, parent: { subscription_item_details: { subscription_item: item.id } } }] } };
  return sub;
};
const planDeps = (now = () => Math.floor(Date.now() / 1000)) => appPlanChangeDeps(fakeLive, { expectedLivemode: async () => true, fulfillmentReady: () => true, now });
const u3Quote = await prepareUpgradeQuote(planDeps(), "U3", "qa-u3-month-to-year", "plan_mid", "year");
const u3RequestId = String(u3Quote.id), u3Change = u3Quote.change_snapshot as any, u3Pinned = u3Quote.provider_quote as any;
ok("L33 month-to-year quote is a provider preview pinned to the exact request and target", u3Quote.kind === "upgrade" && u3Change.current.interval === "month" && u3Change.target.interval === "year" && u3Pinned?.subscriptionId === u3SubId && u3Pinned?.targetPriceId === pYear.id && u3Pinned?.amountDueMinor === 41900);
let wrongAmountRejected = false;
try { await confirmUpgrade(planDeps(), "U3", u3RequestId, 41901); } catch { wrongAmountRejected = true; }
ok("L34 wrong displayed amount is refused before any provider mutation", wrongAmountRejected && subscriptionUpdateCount === 0);
const u3Result = await confirmUpgrade(planDeps(), "U3", u3RequestId, 41900);
const [u3Version] = await pg`SELECT version,billing_interval,stripe_price_id FROM studio_plan_current_bindings WHERE subscription_id=${u3SubId} ORDER BY version DESC LIMIT 1`;
const [u3Topups] = await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id='U3' AND entry_type='grant_plan_change_topup'`;
ok("L35 paid month-to-year transition resets anchor to the paid year and does not invent a credit top-up", u3Result.status === "finalized" && u3Version?.billing_interval === "year" && u3Version?.stripe_price_id === pYear.id && Number(u3Topups?.n) === 0 && liveSubs[u3SubId].billing_cycle_anchor === u3Change.prorationAt);
await reconcileUpgrade(planDeps(), "U3", u3RequestId);
const [u3ReplayTopups] = await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id='U3' AND entry_type='grant_plan_change_topup'`;
ok("L36 repeating plan-change reconciliation preserves one version and no top-up", Number(u3ReplayTopups?.n) === 0 && subscriptionUpdateCount === 1);

previewAmountMinor = 24800;
const u2Quote = await prepareUpgradeQuote(planDeps(), "U2", "qa-u2-mid-to-pro-year", "plan_pro", "year");
const u2RequestId = String(u2Quote.id), u2Change = u2Quote.change_snapshot as any, u2Pinned = u2Quote.provider_quote as any;
const { upgradeRequest } = await import("./plan-change-policy.js");
const u2RequestShape = upgradeRequest(u2Change);
ok("L37 cross-tier annual upgrade quote binds the exact $948/year sale, provider amount, and pinned update", u2Quote.kind === "upgrade" && u2Change.kind === "upgrade" && u2Change.current.planKey === "plan_mid" && u2Change.target.planKey === "plan_pro" && u2Change.target.amountMinor === 94800 && u2Pinned?.amountDueMinor === 24800 && u2RequestShape.items[0].price === proYearPrice.id && u2RequestShape.proration_behavior === "always_invoice" && u2RequestShape.proration_date === u2Change.prorationAt && u2RequestShape.payment_behavior === "pending_if_incomplete");
const u2Result = await confirmUpgrade(planDeps(), "U2", u2RequestId, 24800);
const [u2RequestState] = await pg`SELECT status,hold_reason,invoice_id,provider_sent_at,provider_expires_at FROM studio_plan_change_requests WHERE id=${u2RequestId}::uuid`;
const [u2Version] = await pg`SELECT version,plan_key,billing_interval,stripe_price_id FROM studio_plan_current_bindings WHERE subscription_id=${annualSubId} ORDER BY version DESC LIMIT 1`;
const [u2Topup] = await pg`SELECT amount,metadata FROM studio_billing_ledger WHERE user_id='U2' AND entry_type='grant_plan_change_topup' AND idempotency_key=${`sale-plan-change-topup:${annualSubId}:${u2RequestId}`}`;
const [u2Original] = await pg`SELECT credit_anchor,paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${annualSubId}`;
const { dueCreditMonth } = await import("./plan-sale-terms.js");
const u2CreditPeriod = dueCreditMonth(new Date(u2Original.credit_anchor), new Date(u2Original.paid_through), new Date(Number(u2Change.prorationAt) * 1000));
const u2ExpectedTopup = Math.floor(1300 * ((u2CreditPeriod!.end.getTime() - Number(u2Change.prorationAt) * 1000) / (u2CreditPeriod!.end.getTime() - u2CreditPeriod!.start.getTime())));
ok("L38 annual cross-tier upgrade finalizes the version and exact proration-based top-up atomically", u2Result.status === "finalized" && u2Version?.plan_key === "plan_pro" && u2Version?.billing_interval === "year" && u2Version?.stripe_price_id === proYearPrice.id && Number(u2Topup?.amount) === u2ExpectedTopup && Number(u2ExpectedTopup) > 0 && Number(u2ExpectedTopup) < 1300, JSON.stringify({result:u2Result,status:u2RequestState?.status,version:u2Version?.plan_key,topup:u2Topup?.amount,expected:u2ExpectedTopup,requestId:u2RequestId}));
await reconcileUpgrade(planDeps(), "U2", u2RequestId);
const [u2TopupCount] = await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id='U2' AND entry_type='grant_plan_change_topup' AND idempotency_key=${`sale-plan-change-topup:${annualSubId}:${u2RequestId}`}`;
ok("L39 duplicate finalization replays the same invoice/version without a second top-up", Number(u2TopupCount?.n) === 1 && subscriptionUpdateCount === 2, JSON.stringify({count:u2TopupCount?.n,updates:subscriptionUpdateCount}));
const [u2FinalCustomer] = await pg`SELECT plan_key FROM studio_billing_customers WHERE user_id='U2'`;
ok("L40 billing account and immutable original purchase remain separate after upgrade", u2FinalCustomer?.plan_key === "plan_pro" && (await pg`SELECT plan_key FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${annualSubId}`)[0]?.plan_key === "plan_mid", JSON.stringify({customer:u2FinalCustomer,original:(await pg`SELECT plan_key FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${annualSubId}`)[0]}));
const u2UpgradeInvoiceId=String(u2RequestState.invoice_id);
const u2UpgradeInvoice=upgradeInvoices[u2UpgradeInvoiceId];
const u2UpgradeReviewChargeId="ch_live_u2_versioned_sale_review";
const u2UpgradeReviewPaymentIntentId="pi_live_u2_versioned_sale_review";
u2UpgradeInvoice.payment_intent=u2UpgradeReviewPaymentIntentId;
liveCharges[u2UpgradeReviewChargeId]={id:u2UpgradeReviewChargeId,object:"charge",livemode:true,invoice:u2UpgradeInvoiceId,
  payment_intent:u2UpgradeReviewPaymentIntentId,customer:"cus_live_U2",currency:"usd",amount:24800,amount_refunded:100};
const u2UpgradeReview=await webhook({id:"evt_live_u2_versioned_sale_review",created:eventSec(),type:"charge.refunded",livemode:true,
  data:{object:{...liveCharges[u2UpgradeReviewChargeId]}}});
const [u2UpgradeReviewHold]=await pg`SELECT stripe_invoice_id,stripe_subscription_id,user_id,kind,status FROM studio_plan_sale_review_holds WHERE stripe_charge_id=${u2UpgradeReviewChargeId}`;
ok("L40c cross-tier plan-change invoice opens a hold against its versioned owned sale",u2UpgradeReview.statusCode===200&&u2UpgradeReviewHold?.stripe_invoice_id===u2UpgradeInvoiceId&&u2UpgradeReviewHold?.stripe_subscription_id===annualSubId&&u2UpgradeReviewHold?.user_id==='U2'&&u2UpgradeReviewHold?.kind==='refunded'&&u2UpgradeReviewHold?.status==='open',JSON.stringify({status:u2UpgradeReview.statusCode,invoice:u2UpgradeInvoiceId,hold:u2UpgradeReviewHold}));

// Upgrade top-up rounding and debt-offset edge cases use the real ledger transition
// helper against the disposable DB, including a zero amount idempotency marker.
await pg`INSERT INTO "user" (id,name,email,email_verified) VALUES ('U8','Top-up Edge Buyer','topup-edge@qa.test',true)`;
const edgeSubscriptionId=`sub_live_qa_topup_${randomUUID().slice(0,8)}`;
await pg`INSERT INTO studio_plan_sale_subscriptions (stripe_subscription_id,user_id,plan_key,sale_id,currency,amount_minor,billing_interval,stripe_price_id,monthly_credits,credit_anchor,paid_through) VALUES (${edgeSubscriptionId},'U8','plan_mid',${String((pub1.sale as any).id)}::uuid,'usd',4900,'month',${pMonth.id},1100,${new Date(anchorSec*1000).toISOString()}::timestamptz,${new Date(nextMonthSec*1000).toISOString()}::timestamptz)`;
await db.transaction(tx=>applyEntry(tx,{userId:'U8',lot:'plan',amount:-500,entryType:'generation',idempotencyKey:'qa-topup-start-negative',refType:'qa',refId:edgeSubscriptionId}));
const edgeStartMs=anchorSec*1000,edgeEndMs=nextMonthSec*1000,zeroAt=new Date(edgeEndMs-1000);
const zeroTopup=await db.transaction(tx=>issuePlanChangeTopup(tx,{userId:'U8',subscriptionId:edgeSubscriptionId,requestId:'qa-zero-rounded-topup',invoiceId:'in_qa_zero_topup',previousMonthlyCredits:1100,newMonthlyCredits:2400,at:zeroAt,bindingVersion:1}));
const [zeroEntry]=await pg`SELECT amount FROM studio_billing_ledger WHERE user_id='U8' AND idempotency_key=${`sale-plan-change-topup:${edgeSubscriptionId}:qa-zero-rounded-topup`}`;
const [zeroBalance]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U8' AND lot='plan'`;
ok('L40a rounded-zero upgrade top-up is recorded once and preserves the existing negative plan balance',zeroTopup.applied&&zeroTopup.amount===0&&Number(zeroEntry?.amount)===0&&Number(zeroBalance?.balance)===-500,JSON.stringify({topup:zeroTopup,ledger:zeroEntry?.amount,balance:zeroBalance?.balance}));
const halfwayAt=new Date(edgeStartMs+Math.floor((edgeEndMs-edgeStartMs)/2));
const expectedDebtTopup=Math.floor(1300*((edgeEndMs-halfwayAt.getTime())/(edgeEndMs-edgeStartMs)));
const debtTopup=await db.transaction(tx=>issuePlanChangeTopup(tx,{userId:'U8',subscriptionId:edgeSubscriptionId,requestId:'qa-negative-balance-topup',invoiceId:'in_qa_negative_topup',previousMonthlyCredits:1100,newMonthlyCredits:2400,at:halfwayAt,bindingVersion:2}));
const [debtEntry]=await pg`SELECT amount FROM studio_billing_ledger WHERE user_id='U8' AND idempotency_key=${`sale-plan-change-topup:${edgeSubscriptionId}:qa-negative-balance-topup`}`;
const [debtBalance]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U8' AND lot='plan'`;
const [edgePackBalance]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U8' AND lot='pack'`;
ok('L40b exact positive proration offsets negative plan debt without changing the pack lot',debtTopup.applied&&debtTopup.amount===expectedDebtTopup&&expectedDebtTopup>0&&Number(debtEntry?.amount)===expectedDebtTopup&&Number(debtBalance?.balance)===-500+expectedDebtTopup&&Number(edgePackBalance?.balance??0)===0,JSON.stringify({topup:debtTopup.amount,expected:expectedDebtTopup,planBalance:debtBalance?.balance,packBalance:edgePackBalance?.balance??0}));

// ---------- L41-L45: year-to-month / cross-tier downgrade schedule ----------
const fakeSchedules: Record<string, any> = {};
let scheduleCreateCount = 0, scheduleUpdateCount = 0, scheduleUpdateKey = "", loseScheduleCreateResponse = true, loseScheduleUpdateResponse = true;
fakeLive.subscriptionSchedules = {
  create: async (params: any, opts: any) => {
    if (!params?.from_subscription || !opts?.idempotencyKey?.endsWith(":schedule-create")) throw new Error("Unexpected schedule create request");
    scheduleCreateCount++;
    const sub = liveSubs[params.from_subscription], item = sub?.items?.data?.[0];
    if (!sub || !item) throw new Error("Missing fake subscription for schedule create");
    const id = "sub_sched_qa_u2";
    const schedule = { id, object: "subscription_schedule", livemode: true, customer: sub.customer, subscription: sub.id, status: "active", end_behavior: "release", current_phase: { start_date: item.current_period_start, end_date: item.current_period_end }, phases: [{ start_date: item.current_period_start, end_date: item.current_period_end, items: [{ price: item.price.id, quantity: 1 }], proration_behavior: "none" }] };
    sub.schedule = id; fakeSchedules[id] = schedule;
    if(loseScheduleCreateResponse){loseScheduleCreateResponse=false;throw new Error("QA injected lost create response after provider commit")}
    return schedule;
  },
  retrieve: async (id: string) => { const schedule = fakeSchedules[id]; if (!schedule) throw new Error("No such fake schedule"); return schedule; },
  update: async (id: string, payload: any, opts: any) => {
    const schedule = fakeSchedules[id]; if (!schedule || !opts?.idempotencyKey?.endsWith(":schedule-update")) throw new Error("Unexpected schedule update request");
    scheduleUpdateCount++; scheduleUpdateKey = opts.idempotencyKey;
    schedule.phases = payload.phases.map((p: any, i: number) => ({ ...p, items: p.items.map((item: any) => ({ ...item })), ...(i === 1 && p.duration ? { end_date: addIntervalEnd(p.start_date, p.duration.interval) } : {}) }));
    if(loseScheduleUpdateResponse){loseScheduleUpdateResponse=false;throw new Error("QA injected lost update response after provider commit")}
    return schedule;
  },
};
const upgradeCountBeforeDowngrade = subscriptionUpdateCount;
const scheduleRequest = await prepareDowngrade(planDeps(), "U2", "qa-u2-year-to-month-tier-down", "plan_mid", "month");
const scheduleRequestId = String(scheduleRequest.id), scheduleChange = scheduleRequest.change_snapshot as any;
const scheduleFirstAttempt = await confirmDowngrade(planDeps(), "U2", scheduleRequestId);
const [createLostRow] = await pg`SELECT status,schedule_id,schedule_create_sent_at FROM studio_plan_change_requests WHERE id=${scheduleRequestId}::uuid`;
const scheduleUpdateRecovery = await reconcileDowngrade(planDeps(), "U2", scheduleRequestId);
const [updateLostRow] = await pg`SELECT status,schedule_id,schedule_update_sent_at FROM studio_plan_change_requests WHERE id=${scheduleRequestId}::uuid`;
const scheduleResult = await reconcileDowngrade(planDeps(), "U2", scheduleRequestId);
const writesBeforeDowngradeReplay={create:scheduleCreateCount,update:scheduleUpdateCount};
const [scheduledRow] = await pg`SELECT status,schedule_id,schedule_create_key,schedule_update_key,schedule_payload FROM studio_plan_change_requests WHERE id=${scheduleRequestId}::uuid`;
ok("L41 year-to-month cross-tier downgrade is scheduled at the current paid period end", scheduleResult.status === "scheduled" && scheduleResult.effectiveAt === annualEndSec && scheduleChange.kind === "downgrade" && scheduleChange.current.interval === "year" && scheduleChange.target.interval === "month" && scheduleChange.target.planKey === "plan_mid");
ok("L42 schedule contains exact target monthly price/credits, no proration, and release behavior", scheduledRow?.status === "scheduled" && scheduledRow?.schedule_id === "sub_sched_qa_u2" && scheduledRow?.schedule_payload?.end_behavior === "release" && scheduledRow?.schedule_payload?.proration_behavior === "none" && scheduledRow?.schedule_payload?.phases?.[1]?.items?.[0]?.price === pMonth.id && scheduleChange.target.monthlyCredits === 1100);
ok("L43 downgrade schedules one provider create/update with durable idempotency keys and no immediate charge", scheduleCreateCount === 1 && scheduleUpdateCount === 1 && scheduleUpdateKey === scheduledRow?.schedule_update_key && upgradeCountBeforeDowngrade === subscriptionUpdateCount && scheduleResult.status === "scheduled");
const scheduleReplay = await reconcileDowngrade(planDeps(), "U2", scheduleRequestId);
ok("L44 lost create and update responses recover the same TEST schedule without a second write", scheduleFirstAttempt.status === "held" && createLostRow?.status === "held" && !createLostRow?.schedule_id && !!createLostRow?.schedule_create_sent_at && scheduleUpdateRecovery.status === "held" && updateLostRow?.status === "held" && !!updateLostRow?.schedule_id && !!updateLostRow?.schedule_update_sent_at && scheduleResult.status === "scheduled" && scheduleReplay.status === "scheduled" && scheduleCreateCount === writesBeforeDowngradeReplay.create && scheduleUpdateCount === writesBeforeDowngradeReplay.update && scheduleCreateCount === 1 && scheduleUpdateCount === 1, JSON.stringify({first:scheduleFirstAttempt.status,createLostRow,updateRecovery:scheduleUpdateRecovery.status,updateLostRow,recovered:scheduleResult.status,replay:scheduleReplay.status,creates:scheduleCreateCount,updates:scheduleUpdateCount}));
const [currentBeforeBoundary] = await pg`SELECT plan_key FROM studio_billing_customers WHERE user_id='U2'`;
ok("L45 scheduled downgrade does not change today's current plan or plan credits", currentBeforeBoundary?.plan_key === "plan_pro" && scheduledRow?.schedule_id === "sub_sched_qa_u2");

// ---------- P46-P49: deterministic owner-reviewed pack refund outcomes ----------
const { processAdminPackRefund } = await import("./pack-refunds.js");
const refundSessions: Record<string, any> = {}, refundPaymentIntents: Record<string, any> = {}, refundCharges: Record<string, any> = {};
let providerRefundCreateCount = 0, providerRefundListCount = 0;
const fakeRefundClient: any = {
  checkout: { sessions: { retrieve: async (id: string) => refundSessions[id] } },
  paymentIntents: { retrieve: async (id: string) => refundPaymentIntents[id] },
  charges: { retrieve: async (id: string) => refundCharges[id] },
  refunds: {
    list: async () => { providerRefundListCount++; return { has_more: false, data: [] }; },
    create: async (params: any, opts: any) => { providerRefundCreateCount++; return { id: "re_qa_pack_unused", object: "refund", status: "succeeded", livemode: false, payment_intent: params.payment_intent, amount: params.amount, currency: "usd", metadata: params.metadata, idempotency_key: opts.idempotencyKey }; },
  },
};
const seedRefundPurchase = async (userId: string, sessionId: string, piId: string, consumedCredits = 0) => {
  await pg`INSERT INTO "user" (id,name,email,email_verified) VALUES (${userId},${userId},${`${userId}@qa.test`},true)`;
  await pg`INSERT INTO studio_billing_checkout_intents (session_id,user_id,item_key,kind,status,stripe_price_id,stripe_customer_id) VALUES (${sessionId},${userId},'pack_small','pack','completed','price_qa_pack_small',${`cus_${userId}`})`;
  await db.transaction(async (tx) => {
    await applyEntry(tx, { userId, lot: "pack", amount: 350, entryType: "purchase_pack", idempotencyKey: `stripe:${sessionId}`, refType: "stripe_checkout", refId: sessionId });
    if (consumedCredits) await applyEntry(tx, { userId, lot: "pack", amount: -consumedCredits, entryType: "generation", idempotencyKey: `qa-consume:${userId}`, refType: "qa", refId: sessionId });
  });
  const piIdValue = piId, customer = `cus_${userId}`, chargeId = `ch_${userId}`;
  refundSessions[sessionId] = { id: sessionId, object: "checkout.session", livemode: false, mode: "payment", payment_status: "paid", customer, payment_intent: piIdValue };
  refundPaymentIntents[piIdValue] = { id: piIdValue, object: "payment_intent", livemode: false, status: "succeeded", currency: "usd", amount_received: 1999, customer, latest_charge: chargeId };
  refundCharges[chargeId] = { id: chargeId, object: "charge", livemode: false, payment_intent: piIdValue, customer, currency: "usd", paid: true, captured: true, amount: 1999, amount_captured: 1999, amount_refunded: 0, created: eventSec() };
};
await seedRefundPurchase("U5", "cs_test_qa_pack_unused", "pi_test_qa_pack_unused");
const unusedPackRefund = await processAdminPackRefund(fakeRefundClient, { sessionId: "cs_test_qa_pack_unused", adminUserId: "U1" });
const unusedRefundReplay = await processAdminPackRefund(fakeRefundClient, { sessionId: "cs_test_qa_pack_unused", adminUserId: "U1" });
const [unusedRefundState] = await pg`SELECT status,provider_refund_id,attempt_count FROM studio_billing_pack_refund_attempts WHERE session_id='cs_test_qa_pack_unused'`;
const [unusedPackLot] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U5' AND lot='pack'`;
const [unusedClawback] = await pg`SELECT amount FROM studio_billing_ledger WHERE user_id='U5' AND entry_type='refund_pack_clawback' AND idempotency_key='pack-refund-clawback:cs_test_qa_pack_unused:1'`;
ok("P46 full unused-pack refund applies an exact ledger clawback after a verified TEST merchant refund", unusedPackRefund.attempt?.status === "applied" && unusedRefundState?.status === "applied" && unusedRefundState?.provider_refund_id === "re_qa_pack_unused" && Number(unusedPackLot?.balance) === 0 && Number(unusedClawback?.amount) === -350);
ok("P47 repeated pack-refund request is idempotent and does not create a second provider refund", unusedRefundReplay.attempt?.status === "applied" && Number(unusedRefundState?.attempt_count) === 1 && providerRefundCreateCount === 1);
await seedRefundPurchase("U6", "cs_test_qa_pack_used", "pi_test_qa_pack_used", 1);
let usedPackRefundRejected = false;
try { await processAdminPackRefund(fakeRefundClient, { sessionId: "cs_test_qa_pack_used", adminUserId: "U1" }); } catch (error) { usedPackRefundRejected = (error as any)?.code === "pack_refund_not_eligible"; }
const [usedPackLot] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U6' AND lot='pack'`;
ok("P48 any pack-credit use blocks automatic refund for manual review without provider mutation", usedPackRefundRejected && Number(usedPackLot?.balance) === 349 && providerRefundCreateCount === 1);

// Expired Checkout is a terminal no-grant state and never creates paid app access.
await pg`INSERT INTO "user" (id,name,email,email_verified) VALUES ('U9','Expired Checkout Buyer','expired-checkout@qa.test',true)`;
const expiredAuthSession=await authContext.internalAdapter.createSession('U9');
const U9={cookie:authContext.authCookies.sessionToken.name+"="+encodeURIComponent(expiredAuthSession.token+"."+await makeSignature(expiredAuthSession.token,authContext.secret))};
await post('/api/studio/billing/checkout',{item:'plan_mid',interval:'month'},U9);
const expiredCheckoutSession=Object.values(liveSessions).filter((session:any)=>session.mode==='subscription'&&session.metadata?.userId==='U9').at(-1) as any;
await fakeLive.checkout.sessions.expire(expiredCheckoutSession.id);
const expiredCheckoutReconcile=await post('/api/studio/billing/checkout/reconcile-plan-session',{sessionId:expiredCheckoutSession.id},U9);
const expiredCheckoutReplay=await post('/api/studio/billing/checkout/reconcile-plan-session',{sessionId:expiredCheckoutSession.id},U9);
const [expiredCheckoutGrant]=await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id='U9' AND entry_type='grant_plan_monthly'`;
ok('P49 expired subscription Checkout stays expired on reconcile/replay with no grant or app access',expiredCheckoutReconcile.statusCode===200&&expiredCheckoutReconcile.json().reconcile?.status==='expired'&&expiredCheckoutReplay.statusCode===200&&expiredCheckoutReplay.json().reconcile?.status==='expired'&&Number(expiredCheckoutGrant?.n)===0&&!subscriptionAllowsAppUse(await getPlanState('U9')));

// A failed/unpaid subscription invoice is deliberately not fulfillment. Later success
// on the same pending Checkout intent proves recovery, first grant, and replay safety.
await pg`INSERT INTO "user" (id,name,email,email_verified) VALUES ('U7','Recovery Buyer','recovery@qa.test',true)`;
const recoveryAuthSession = await authContext.internalAdapter.createSession("U7");
const U7 = { cookie: authContext.authCookies.sessionToken.name + "=" + encodeURIComponent(recoveryAuthSession.token + "." + await makeSignature(recoveryAuthSession.token, authContext.secret)) };
await pg`UPDATE session SET expires_at=${new Date(twoMonthsAfterSec * 1000).toISOString()}::timestamp WHERE id=${recoveryAuthSession.id}`;
const recoveryCheckout = await post("/api/studio/billing/checkout", { item: "plan_mid", interval: "month" }, U7);
const recoverySess = Object.values(liveSessions).find((s: any) => s.mode === "subscription" && s.status === "open" && s.metadata?.userId === "U7") as any;
const recoverySubId = "sub_live_qa_recovery_u7", recoveryInvoiceId = "in_live_qa_recovery_u7";
liveSubs[recoverySubId] = { id: recoverySubId, object: "subscription", livemode: true, status: "incomplete", customer: recoverySess?.customer, metadata: { userId: "U7", itemKey: "plan_mid" }, collection_method: "charge_automatically", billing_mode: { type: "classic" }, default_payment_method: { id: "pm_live_U7", type: "card" }, latest_invoice: recoveryInvoiceId, billing_cycle_anchor: anchorSec, cancel_at_period_end: false, cancel_at: null, pause_collection: null, pending_update: null, schedule: null, items: { object: "list", has_more: false, data: [{ id: "si_live_qa_recovery_u7", price: pMonth, quantity: 1, current_period_start: anchorSec, current_period_end: nextMonthSec }] } };
const failedInvoice = { id: recoveryInvoiceId, object: "invoice", livemode: true, status: "open", billing_reason: "subscription_create", currency: "usd", customer: recoverySess?.customer, amount_paid: 0, amount_due: 4900, amount_remaining: 4900, parent: { subscription_details: { subscription: recoverySubId } }, lines: { object: "list", has_more: false, data: [{ pricing: { price_details: { price: pMonth.id } }, quantity: 1, amount: 4900, currency: "usd", period: { start: anchorSec, end: nextMonthSec } }] } };
r = await webhook({ id: "evt_live_recovery_failed", created: eventSec(), type: "invoice.payment_failed", livemode: true, data: { object: failedInvoice } });
const [recoveryFailedGrant] = await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id='U7' AND entry_type='grant_plan_monthly'`;
const [recoveryFailedCustomer] = await pg`SELECT plan_key,stripe_subscription_id FROM studio_billing_customers WHERE user_id='U7'`;
ok("P50 failed unpaid invoice leaves plan inactive, generation locked, and credits untouched", r.statusCode === 200 && Number(recoveryFailedGrant?.n) === 0 && !recoveryFailedCustomer?.plan_key && !recoveryFailedCustomer?.stripe_subscription_id && !subscriptionAllowsAppUse(await getPlanState('U7')));
Object.assign(recoverySess, { status: "complete", payment_status: "paid", currency: "usd", amount_subtotal: 4900, amount_total: 4900, total_details: { amount_tax: 0, amount_discount: 0, amount_shipping: 0 }, subscription: recoverySubId });
liveSubs[recoverySubId].status = "active";
upgradeInvoices[recoveryInvoiceId] = { ...failedInvoice, status: "paid", amount_paid: 4900, amount_remaining: 0 };
const recoveredInvoice = upgradeInvoices[recoveryInvoiceId];
r = await webhook({ id: "evt_live_recovery_paid", created: eventSec(), type: "invoice.paid", livemode: true, data: { object: recoveredInvoice } });
const [recoveryPendingBeforeCheckout] = await pg`SELECT state FROM studio_billing_pending_events WHERE event_id='evt_live_recovery_paid'`;
const [recoveryNoBindingBeforeCheckout] = await pg`SELECT stripe_subscription_id FROM studio_billing_customers WHERE user_id='U7'`;
const [recoveryNoGrantBeforeCheckout] = await pg`SELECT count(*)::int AS n FROM studio_billing_ledger WHERE user_id='U7' AND entry_type='grant_plan_monthly'`;
ok("P51 paid invoice delivered before checkout completion is retained without binding or grant",r.statusCode===200&&recoveryPendingBeforeCheckout?.state==='pending'&&!recoveryNoBindingBeforeCheckout?.stripe_subscription_id&&Number(recoveryNoGrantBeforeCheckout?.n)===0);
r = await webhook({ id: "evt_live_recovery_checkout", created: eventSec(), type: "checkout.session.completed", livemode: true, data: { object: recoverySess } });
const [recoveryGrant] = await pg`SELECT count(*)::int AS n,COALESCE(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id='U7' AND entry_type='grant_plan_monthly'`;
const [recoveryPendingAfterCheckout] = await pg`SELECT state FROM studio_billing_pending_events WHERE event_id='evt_live_recovery_paid'`;
ok("P52 checkout association replays later verified payment on same subscription and grants one first month", r.statusCode === 200 && recoveryPendingAfterCheckout?.state==='replayed' && Number(recoveryGrant?.n) === 1 && Number(recoveryGrant?.amount) === 1100 && subscriptionAllowsAppUse(await getPlanState('U7')),JSON.stringify({checkout:r.statusCode,pending:recoveryPendingAfterCheckout?.state,grants:recoveryGrant?.n,amount:recoveryGrant?.amount,appUse:subscriptionAllowsAppUse(await getPlanState('U7'))}));
r = await webhook({ id: "evt_live_recovery_paid", created: eventSec(), type: "invoice.paid", livemode: true, data: { object: recoveredInvoice } });
const [recoveryReplayGrant] = await pg`SELECT count(*)::int AS n,COALESCE(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id='U7' AND entry_type='grant_plan_monthly'`;
ok("P53 duplicate delayed invoice delivery keeps the grant exactly once", r.statusCode === 200 && r.json().duplicate === true && Number(recoveryReplayGrant?.n) === 1 && Number(recoveryReplayGrant?.amount) === 1100);
const delayedFailureReplay = await webhook({ id: "evt_live_recovery_failed", created: eventSec(), type: "invoice.payment_failed", livemode: true, data: { object: failedInvoice } });
const [recoveryAfterDelayedFailure] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U7' AND lot='plan'`;
const [recoveryBindingAfterDelayedFailure] = await pg`SELECT paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${recoverySubId} AND user_id='U7'`;
const [recoveryGrantAfterDelayedFailure] = await pg`SELECT count(*)::int AS n,COALESCE(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id='U7' AND entry_type='grant_plan_monthly'`;
ok("P54 delayed duplicate failure after same-invoice recovery preserves paid-through, access, and grants",
  delayedFailureReplay.statusCode === 200 && delayedFailureReplay.json().duplicate === true
    && new Date(recoveryBindingAfterDelayedFailure?.paid_through).getTime() === nextMonthSec * 1000
    && Number(recoveryAfterDelayedFailure?.balance) === 1100
    && Number(recoveryGrantAfterDelayedFailure?.n) === 1 && Number(recoveryGrantAfterDelayedFailure?.amount) === 1100
    && subscriptionAllowsAppUse(await getPlanState('U7')),
  JSON.stringify({ status: delayedFailureReplay.statusCode, duplicate: delayedFailureReplay.json().duplicate, paidThrough: recoveryBindingAfterDelayedFailure?.paid_through, balance: recoveryAfterDelayedFailure?.balance, grants: recoveryGrantAfterDelayedFailure?.n }));
liveInvoices[recoveryInvoiceId] = recoveredInvoice;
const recoveryReconcile = await post('/api/studio/billing/checkout/reconcile-plan-session', { sessionId: recoverySess.id }, U7);
const recoveryReconcileReplay = await post('/api/studio/billing/checkout/reconcile-plan-session', { sessionId: recoverySess.id }, U7);
const [reconciledRecoveryBinding] = await pg`SELECT paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${recoverySubId} AND user_id='U7'`;
const [reconciledRecoveryLot] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U7' AND lot='plan'`;
const [reconciledRecoveryGrants] = await pg`SELECT count(*)::int AS n,COALESCE(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id='U7' AND entry_type='grant_plan_monthly'`;
ok("P55 explicit reconciliation and replay after same-invoice recovery leave binding, access, and ledger unchanged",
  recoveryReconcile.statusCode === 200 && recoveryReconcile.json().reconcile?.status === 'fulfilled'
    && recoveryReconcile.json().reconcile?.sessionId === recoverySess.id
    && recoveryReconcileReplay.statusCode === 200 && recoveryReconcileReplay.json().reconcile?.status === 'fulfilled'
    && new Date(reconciledRecoveryBinding?.paid_through).getTime() === nextMonthSec * 1000
    && Number(reconciledRecoveryLot?.balance) === 1100
    && Number(reconciledRecoveryGrants?.n) === 1 && Number(reconciledRecoveryGrants?.amount) === 1100
    && subscriptionAllowsAppUse(await getPlanState('U7')),
  JSON.stringify({ first: recoveryReconcile.json().reconcile, replay: recoveryReconcileReplay.json().reconcile, paidThrough: reconciledRecoveryBinding?.paid_through, balance: reconciledRecoveryLot?.balance, grants: reconciledRecoveryGrants?.n }));

// Exercise reconciliation against a recovered renewal invoice, rather than only the
// subscription_create invoice above. A failed latest invoice must not extend access;
// after payment, reconciling the original Checkout session must safely replay the
// current subscription_cycle invoice without another paid-through extension or grant.
await db.transaction(async (tx: any) => {
  await tx.execute(drizzleSql`SELECT id FROM "user" WHERE id='U7' FOR NO KEY UPDATE`);
  await applyEntry(tx, { userId: 'U7', lot: 'plan', amount: -300, entryType: 'qa_spent_before_recovery_renewal', idempotencyKey: 'qa-recovery-renewal:spent-before', refType: 'qa', refId: recoverySubId });
});
const renewalInvoiceId = 'in_live_qa_recovery_renewal_u7';
const renewalStartSec = nextMonthSec, renewalEndSec = monthAfterSec;
const failedRenewalInvoice = {
  ...recoveredInvoice,
  id: renewalInvoiceId,
  status: 'open',
  billing_reason: 'subscription_cycle',
  amount_paid: 0,
  amount_due: 4900,
  amount_remaining: 4900,
  lines: { ...recoveredInvoice.lines, data: [{ ...recoveredInvoice.lines.data[0], period: { start: renewalStartSec, end: renewalEndSec } }] },
};
liveInvoices[renewalInvoiceId] = failedRenewalInvoice;
upgradeInvoices[renewalInvoiceId] = failedRenewalInvoice;
liveSubs[recoverySubId].latest_invoice = renewalInvoiceId;
liveSubs[recoverySubId].status = 'past_due';
liveSubs[recoverySubId].items.data[0].current_period_start = renewalStartSec;
liveSubs[recoverySubId].items.data[0].current_period_end = renewalEndSec;
const renewalFailureEvent = { id: 'evt_live_renewal_recovery_failed', created: eventSec(), type: 'invoice.payment_failed', livemode: true, data: { object: failedRenewalInvoice } };
const renewalFailureResponse = await webhook(renewalFailureEvent);
const failedRenewalReconcile = await post('/api/studio/billing/checkout/reconcile-plan-session', { sessionId: recoverySess.id }, U7);
const [failedRenewalBinding] = await pg`SELECT paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${recoverySubId} AND user_id='U7'`;
const [failedRenewalLot] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U7' AND lot='plan'`;
const [failedRenewalGrants] = await pg`SELECT count(*)::int AS n,COALESCE(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id='U7' AND entry_type='grant_plan_monthly'`;
ok('P56 reconciliation after an unpaid subscription_cycle invoice leaves paid-through and credits unchanged',
  renewalFailureResponse.statusCode === 200 && failedRenewalReconcile.statusCode === 409
    && new Date(failedRenewalBinding?.paid_through).getTime() === renewalStartSec * 1000
    && Number(failedRenewalLot?.balance) === 800
    && Number(failedRenewalGrants?.n) === 1 && Number(failedRenewalGrants?.amount) === 1100
    && !subscriptionAllowsAppUse(await getPlanState('U7'), new Date((renewalStartSec + 1) * 1000)),
  JSON.stringify({ failure: renewalFailureResponse.statusCode, reconcile: failedRenewalReconcile.statusCode, paidThrough: failedRenewalBinding?.paid_through, balance: failedRenewalLot?.balance, grants: failedRenewalGrants?.n }));

const paidRenewalInvoice = { ...failedRenewalInvoice, status: 'paid', amount_paid: 4900, amount_remaining: 0 };
liveInvoices[renewalInvoiceId] = paidRenewalInvoice;
upgradeInvoices[renewalInvoiceId] = paidRenewalInvoice;
liveSubs[recoverySubId].status = 'active';
const frozenRecoveryRun = async <T>(atMs: number, run: () => Promise<T>): Promise<T> => {
  const originalDate = globalThis.Date;
  const frozenDate = new Proxy(originalDate, {
    construct(target, args, newTarget) { return Reflect.construct(target, args.length ? args : [atMs], newTarget); },
    get(target, property) { return property === 'now' ? () => atMs : Reflect.get(target, property, target); },
  });
  globalThis.Date = frozenDate as DateConstructor;
  try { return await run(); } finally { globalThis.Date = originalDate; }
};
const paidRenewalEvent = { id: 'evt_live_renewal_recovery_paid', created: eventSec(), type: 'invoice.paid', livemode: true, data: { object: paidRenewalInvoice } };
const paidRenewalResponse = await frozenRecoveryRun((renewalStartSec + 1) * 1000, () => webhook(paidRenewalEvent));
const renewalReconcile = await frozenRecoveryRun((renewalStartSec + 1) * 1000, () => post('/api/studio/billing/checkout/reconcile-plan-session', { sessionId: recoverySess.id }, U7));
const renewalReconcileReplay = await frozenRecoveryRun((renewalStartSec + 1) * 1000, () => post('/api/studio/billing/checkout/reconcile-plan-session', { sessionId: recoverySess.id }, U7));
const [paidRenewalBinding] = await pg`SELECT paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${recoverySubId} AND user_id='U7'`;
const [paidRenewalLot] = await pg`SELECT balance FROM studio_billing_lots WHERE user_id='U7' AND lot='plan'`;
const [paidRenewalGrants] = await pg`SELECT count(*)::int AS n,COALESCE(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id='U7' AND entry_type='grant_plan_monthly'`;
const [paidRenewalGrant] = await pg`SELECT amount,metadata->>'monthlyCredits' AS monthly_credits,metadata->>'periodStart' AS period_start FROM studio_billing_ledger WHERE user_id='U7' AND entry_type='grant_plan_monthly' ORDER BY created_at DESC LIMIT 1`;
const [paidRenewalPeriods] = await pg`SELECT count(*)::int AS n FROM studio_plan_sale_credit_periods WHERE stripe_subscription_id=${recoverySubId}`;
ok('P57 recovery and reconciliation replay on a paid subscription_cycle invoice preserve one exact current period grant',
  paidRenewalResponse.statusCode === 200 && renewalReconcile.statusCode === 200 && renewalReconcile.json().reconcile?.status === 'fulfilled'
    && renewalReconcile.json().reconcile?.sessionId === recoverySess.id && renewalReconcileReplay.statusCode === 200
    && renewalReconcileReplay.json().reconcile?.status === 'fulfilled'
    && new Date(paidRenewalBinding?.paid_through).getTime() === renewalEndSec * 1000
    && Number(paidRenewalLot?.balance) === 1100
    && Number(paidRenewalGrants?.n) === 2 && Number(paidRenewalGrants?.amount) === 1400
    && Number(paidRenewalGrant?.amount) === 300 && Number(paidRenewalGrant?.monthly_credits) === 1100
    && new Date(paidRenewalGrant?.period_start as string).getTime() === renewalStartSec * 1000
    && Number(paidRenewalPeriods?.n) === 2
    && subscriptionAllowsAppUse(await getPlanState('U7'), new Date((renewalStartSec + 1) * 1000)),
  JSON.stringify({ paid: paidRenewalResponse.statusCode, first: renewalReconcile.json().reconcile, replay: renewalReconcileReplay.json().reconcile, paidThrough: paidRenewalBinding?.paid_through, balance: paidRenewalLot?.balance, grants: paidRenewalGrants?.n, ledgerAmount: paidRenewalGrants?.amount, currentGrant: paidRenewalGrant, periods: paidRenewalPeriods?.n }));

// Optional guarded provider pass. This uses Stripe TEST credentials, a separate
// namespaced QA pack catalog, and this same disposable database. No live key is ever
// accepted by the wrapper or this test. The webhook events are retrieved from Stripe's
// TEST API and signed locally for this loopback handler; this proves event parsing and
// fulfillment against real TEST objects, not external webhook delivery/retries.
if (process.env.ADSURF_BILLING_QA_STRIPE_TEST === "1") {
  const Stripe = (await import("stripe")).default;
  const { chromium } = await import("playwright");
  const crypto = await import("node:crypto");
  const secretKey = process.env.STRIPE_TEST_SECRET_KEY;
  const publishableKey = process.env.STRIPE_TEST_PUBLISHABLE_KEY;
  const webhookSecret = process.env.STRIPE_TEST_WEBHOOK_SECRET;
  if (!secretKey?.startsWith("sk_test_") || !publishableKey?.startsWith("pk_test_") || !webhookSecret?.startsWith("whsec_")) {
    throw new Error("Guarded Stripe TEST pass requires TEST-only secret, publishable, and webhook keys");
  }
  process.env.STUDIO_TEST_PACK_LOOKUP_PREFIX = "studio_uiqa2893_";
  const stripe = new Stripe(secretKey);
  const testPrices = await stripe.prices.list({ active: true, limit: 100 });
  if (testPrices.data.some((price) => price.livemode !== false)) throw new Error("Stripe TEST catalog read returned a non-TEST price");
  const { resolvePackPriceId } = await import("./stripe.js");
  const packDefinitions = [{key:"pack_small",priceMinor:1999,currency:"usd"},{key:"pack_medium",priceMinor:4999,currency:"usd"},{key:"pack_large",priceMinor:9999,currency:"usd"}] as const;
  const qaPackPrices = await Promise.all(packDefinitions.map((pack) => resolvePackPriceId(stripe as any, pack)));
  ok("S1 real Stripe TEST catalog resolves three isolated USD one-time packs; legacy keys unchanged", qaPackPrices.length === 3 && packDefinitions.every((pack, i) => {
    const row = testPrices.data.find((price) => price.id === qaPackPrices[i]);
    return !!row && row.livemode === false && row.currency === "usd" && row.unit_amount === pack.priceMinor && !row.recurring && row.lookup_key === `studio_uiqa2893_${pack.key}`;
  }));

  // Resume a previously created TEST sale product/price pair when available. The
  // original provider idempotency keys are the sale UUID, so resuming the publication
  // does not create another product or price pair.
  const qaProducts = await stripe.products.list({ active: true, limit: 100 });
  const candidates: { saleId: string; created: number; monthly: string; annual: string }[] = [];
  for (const product of qaProducts.data) {
    const saleId = product.metadata?.sale_id;
    if (product.metadata?.plan_key !== "plan_mid" || !saleId || !/^[a-f0-9-]{36}$/i.test(saleId)) continue;
    const productPrices = await stripe.prices.list({ product: product.id, active: true, limit: 100 });
    const month = productPrices.data.find((price) => price.livemode === false && price.currency === "usd" && price.unit_amount === 4900 && price.recurring?.interval === "month" && price.metadata?.sale_id === saleId);
    const year = productPrices.data.find((price) => price.livemode === false && price.currency === "usd" && price.unit_amount === 46800 && price.recurring?.interval === "year" && price.metadata?.sale_id === saleId);
    if (month && year) candidates.push({ saleId, created: product.created, monthly: month.id, annual: year.id });
  }
  const reusable = candidates.sort((a, b) => b.created - a.created)[0];
  const realSaleDraft = await savePlanSaleDraft("plan_mid", TERMS);
  let saleId = String(realSaleDraft.id);
  if (reusable) {
    // Reuse only the exact same sale UUID so Stripe replays the existing idempotent
    // product/price writes instead of accumulating disposable catalog objects.
    const [rebound] = await pg`UPDATE studio_plan_sales SET id=${reusable.saleId}::uuid WHERE id=${saleId}::uuid AND status='draft' RETURNING id`;
    if (String(rebound?.id) !== reusable.saleId) throw new Error("Could not bind the reusable Stripe TEST sale identity");
    saleId = reusable.saleId;
  }
  const realSale = await publishPlanSale(stripe as any, "plan_mid", saleId);
  const realMonthPrice = String((realSale.sale as any).monthly_stripe_price_id);
  const realYearPrice = String((realSale.sale as any).annual_stripe_price_id);
  const realPriceObjects = await Promise.all([stripe.prices.retrieve(realMonthPrice), stripe.prices.retrieve(realYearPrice)]);
  ok("S2 real TEST publication binds Mid at $49/month and $468/year", realPriceObjects.every((price) => price.livemode === false && price.currency === "usd") && realPriceObjects[0].unit_amount === 4900 && realPriceObjects[0].recurring?.interval === "month" && realPriceObjects[1].unit_amount === 46800 && realPriceObjects[1].recurring?.interval === "year");

  const addQaUser = async (id: string, email: string) => {
    await pg`INSERT INTO "user" (id,name,email,email_verified) VALUES (${id},'TEST Billing Buyer',${email},true)`;
    const ctx = await auth.$context;
    const session = await ctx.internalAdapter.createSession(id);
    const cookie = ctx.authCookies.sessionToken.name + "=" + encodeURIComponent(session.token + "." + await makeSignature(session.token, ctx.secret));
    return { cookie };
  };
  const qaRunId = Date.now().toString(36) + randomUUID().replaceAll("-", "").slice(0, 6);
  const s3Id = `qa_s3_${qaRunId}`;
  const s4Id = `qa_s4_${qaRunId}`;
  const s3Email = `adsurf.qa.s3.${qaRunId}@example.com`;
  const s4Email = `adsurf.qa.s4.${qaRunId}@example.com`;
  const S3 = await addQaUser(s3Id, s3Email);
  const S4 = await addQaUser(s4Id, s4Email);
  // Keep provider failures visible in the guarded TEST run. The webhook route returns
  // a stable public 500 body; Fastify's error log carries the internal cause needed to
  // diagnose a failing candidate without exposing details to end users.
  const realApp = Fastify({ logger: { level: "error" } });
  await realApp.register(rawBody, { field: "rawBody", global: false, runFirst: true });
  registerNodeBillingRoutes(realApp, {
    isUserSuspended: async () => false,
    getStripeClient: async () => stripe as any,
    getWebhookSecret: async () => webhookSecret,
    getExpectedLivemode: async () => false,
  });
  let currentCheckout: { clientSecret: string; publishableKey: string } | null = null;
  realApp.get("/__qa/embedded-checkout", async (_req, reply) => {
    if (!currentCheckout) return reply.code(404).send("no active TEST checkout");
    const clientSecret = JSON.stringify(currentCheckout.clientSecret);
    const pk = JSON.stringify(currentCheckout.publishableKey);
    return reply.type("text/html; charset=utf-8").send(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>AdSurf TEST checkout</title></head><body><h1>AdSurf TEST checkout</h1><div id="checkout"></div><p id="qa-status" role="status">Loading embedded checkout</p><script src="https://js.stripe.com/v3/"></script><script>(async()=>{const s=Stripe(${pk});const c=await s.initEmbeddedCheckout({clientSecret:${clientSecret},onComplete:()=>{document.body.dataset.completed='true';document.querySelector('#qa-status').textContent='Completed'}});c.mount('#checkout');document.body.dataset.mounted='true';document.querySelector('#qa-status').textContent='Mounted'})().catch(e=>{document.body.dataset.error=String(e);document.querySelector('#qa-status').textContent='Checkout failed'})</script></body></html>`);
  });
  const address = await realApp.listen({ host: "127.0.0.1", port: 0 });
  const origin = new URL(address).origin;
  const sessions: any[] = [];
  const subscriptions: string[] = [];
  const webhookEvents: any[] = [];
  const createCheckout = async (cookie: string, item: string, interval?: "month" | "year") => {
    const response = await realApp.inject({ method: "POST", url: "/api/studio/billing/checkout", headers: { cookie }, payload: { item, ...(interval ? { interval } : {}) } });
    if (response.statusCode !== 200) throw new Error(`Stripe TEST checkout route returned ${response.statusCode}: ${response.body}`);
    const checkout = response.json().checkout;
    if (!checkout?.id || !checkout?.clientSecret || checkout.publishableKey !== publishableKey) throw new Error("Stripe TEST checkout route did not return a complete embedded session");
    const session = await stripe.checkout.sessions.retrieve(checkout.id, { expand: ["line_items.data.price"] });
    if (session.livemode !== false || session.ui_mode !== "embedded" || session.client_secret !== checkout.clientSecret) throw new Error("Stripe TEST Checkout Session mode/client secret did not match the route response");
    sessions.push(session);
    currentCheckout = { clientSecret: checkout.clientSecret, publishableKey };
    return session;
  };
  const payEmbedded = async (label: string, locale: "en-US" | "ja-JP", sessionId: string, expectedEmail: string) => {
    const verifyLockedCustomerEmail = async (page: any) => {
      const frames = await Promise.all(page.frames().map(async (frame: any) => ({
        text: await frame.locator("body").innerText().catch(() => ""),
        inputs: await frame.locator("input").evaluateAll((nodes: any[]) => nodes.map((node: any) => ({
          type: String(node.type ?? "").toLowerCase(),
          name: String(node.name ?? "").toLowerCase(),
          autocomplete: String(node.autocomplete ?? "").toLowerCase(),
          value: String(node.value ?? ""),
          readonly: Boolean(node.readOnly || node.hasAttribute("readonly")),
          disabled: Boolean(node.disabled),
          visible: Boolean(node.getClientRects().length),
        }))).catch(() => []),
      })));
      const emailInputs = frames.flatMap((frame: any) => frame.inputs).filter((input: any) =>
        input.type === "email" || input.name.includes("email") || input.autocomplete.includes("email"));
      const emailVisible = frames.some((frame: any) => frame.text.toLowerCase().includes(expectedEmail.toLowerCase()))
        || emailInputs.some((input: any) => input.value.toLowerCase() === expectedEmail.toLowerCase());
      const editableEmailInputs = emailInputs.filter((input: any) => input.visible && !input.readonly && !input.disabled);
      const locked = emailVisible && editableEmailInputs.length === 0;
      ok(`${label}: actual Stripe TEST Checkout shows the AdSurf account email as non-editable`, locked,
        JSON.stringify({ expectedEmail, emailVisible, emailInputs, frameText: frames.map((frame: any) => frame.text.slice(0, 1200)) }));
      if (!locked) throw new Error(`${label}: actual Stripe TEST Checkout did not show the expected locked account email`);
    };
    const interactive = process.env.ADSURF_BILLING_QA_INTERACTIVE === "1";
    if (interactive) {
      // Inspect real Stripe embedded Checkout before handing this TEST session to
      // the visible browser; the visual suite's mock field alone is not evidence.
      const inspectBrowser = await chromium.launch({ headless: true });
      try {
        const inspectPage = await inspectBrowser.newPage({ viewport: { width: 900, height: 950 }, locale });
        await inspectPage.goto(`${origin}/__qa/embedded-checkout`, { waitUntil: "domcontentloaded" });
        await inspectPage.waitForFunction(() => document.body.dataset.mounted === "true", { timeout: 60000 });
        await inspectPage.waitForTimeout(2000);
        await verifyLockedCustomerEmail(inspectPage);
      } finally { await inspectBrowser.close(); }
      const checkoutWaitMs = 15 * 60 * 1000;
      // In interactive TEST mode, leave Checkout in a browser the operator can see
      // and solve any provider challenge there. Poll Stripe's canonical TEST session
      // rather than waiting for a DOM callback in a separate Playwright context: a
      // second visible tab may complete this same session after hCaptcha.
      console.log(`${label}: complete the TEST-only checkout in a visible browser at ${origin}/__qa/embedded-checkout (locale=${locale}).`);
      let latest: any;
      for (let attempt = 0; attempt < checkoutWaitMs / 1500; attempt++) {
        latest = await stripe.checkout.sessions.retrieve(sessionId);
        if (latest.livemode !== false) throw new Error(`${label}: refusing a non-TEST Checkout Session`);
        if (latest.status === "complete" && latest.payment_status === "paid") return true;
        if (latest.status === "expired") throw new Error(`${label}: Stripe TEST Checkout Session expired before payment`);
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      throw new Error(`${label}: visible TEST Checkout did not complete within ${checkoutWaitMs / 60_000} minutes; status=${latest?.status}; payment_status=${latest?.payment_status}`);
    }
    const browser = await chromium.launch({ headless: !interactive });
    try {
      const page = await browser.newPage({ viewport: { width: 900, height: 950 }, locale });
      await page.goto(`${origin}/__qa/embedded-checkout`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.body.dataset.mounted === "true", { timeout: 60000 });
      await page.waitForTimeout(1500);
      await verifyLockedCustomerEmail(page);
      const fill = async (selectors: string[], value: string) => {
        for (const frame of page.frames()) for (const selector of selectors) {
          const field = frame.locator(selector).first();
          if (await field.count().catch(() => 0)) {
            const visible = await field.isVisible().catch(() => false);
            if (visible) { await field.fill(value); return true; }
          }
        }
        return false;
      };
      const card = await fill(['input[autocomplete="cc-number"]','input[name="number"]','input[placeholder*="1234"]'], "4242424242424242");
      const expiry = await fill(['input[autocomplete="cc-exp"]','input[name="expiry"]','input[placeholder*="MM"]'], "1234");
      const cvc = await fill(['input[autocomplete="cc-csc"]','input[name="cvc"]'], "123");
      const cardholder = await fill(['input[autocomplete="cc-name"]','input[name="billingName"]'], "AdSurf Test Buyer");
      // Stripe Tax collects a complete postal locality before payment.
      const postal = await fill(['input[autocomplete*="postal-code"]','input[name="postalCode"]','input[name="postal_code"]'], "V6B 3K9");
      let country = false;
      for (const frame of page.frames()) {
        const select = frame.getByLabel(/country or region/i).first();
        if (await select.count().catch(() => 0) && await select.isVisible().catch(() => false)) {
          const tag = await select.evaluate((node: any) => node.tagName).catch(() => "");
          if (tag === "SELECT") { await select.selectOption({ label: "Canada" }).catch(() => undefined); country = true; }
        }
      }
      if (!card || !expiry || !cvc || !cardholder || !postal) {
        const frames = await Promise.all(page.frames().map(async (frame) => ({ host: (() => { try { return new URL(frame.url()).host; } catch { return "local"; } })(), inputs: await frame.locator("input").evaluateAll((nodes) => nodes.map((node: any) => ({name:node.name,placeholder:node.placeholder,autocomplete:node.autocomplete,visible:!!node.getClientRects().length}))).catch(() => []) })));
        throw new Error(`${label}: Stripe TEST embedded card fields were not found: ${JSON.stringify(frames)}`);
      }
      if (!country) console.log(`${label}: retained Stripe's preselected billing country.`);
      let submitted = false;
      for (const frame of page.frames()) {
        const button = frame.locator("button").filter({ hasText: /(?:subscribe|申し込む|支払う|pay(?:\s+now)?)/i }).first();
        if (await button.count().catch(() => 0) && await button.isVisible().catch(() => false)) { await button.click(); submitted = true; break; }
      }
      if (!submitted) {
        const buttons = await Promise.all(page.frames().map(async (frame) => ({
          host: (() => { try { return new URL(frame.url()).host; } catch { return "local"; } })(),
          buttons: await frame.locator("button").evaluateAll((nodes) => nodes.map((node: any) => ({text:node.innerText,aria:node.getAttribute("aria-label"),disabled:node.disabled,visible:!!node.getClientRects().length}))).catch(() => []),
        })));
        const screenshot = `/tmp/adsurf-stripe-test-${label.replace(/[^a-zA-Z0-9]+/g, "-")}-submit.png`;
        await page.screenshot({ path: screenshot, fullPage: true }).catch(() => undefined);
        throw new Error(`${label}: no visible Stripe TEST submit button was found; buttons=${JSON.stringify(buttons)}; screenshot=${screenshot}`);
      }
      try {
        // Embedded Checkout redirects to the configured return URL after completion
        // (`redirect_on_completion=always`). The harness callback can run immediately
        // before that navigation, so accept the redirect as a signal to re-read Stripe;
        // processPurchaseEvents below still requires the canonical session to be paid.
        await page.waitForFunction(() => document.body.dataset.completed === "true" || location.pathname !== "/__qa/embedded-checkout", null, { timeout: interactive ? 300000 : 90000 });
      } catch (error) {
        const state = await Promise.all(page.frames().map(async (frame) => ({
          host: (() => { try { return new URL(frame.url()).host; } catch { return "local"; } })(),
          text: (await frame.locator("body").innerText().catch(() => "")).slice(0, 1600),
          inputs: await frame.locator("input").evaluateAll((nodes) => nodes.map((node: any) => ({name:node.name,placeholder:node.placeholder,autocomplete:node.autocomplete,value:node.value,visible:!!node.getClientRects().length}))).catch(() => []),
        })));
        const screenshot = `/tmp/adsurf-stripe-test-${label.replace(/[^a-zA-Z0-9]+/g, "-")}.png`;
        await page.screenshot({ path: screenshot, fullPage: true }).catch(() => undefined);
        throw new Error(`${label}: embedded checkout stayed incomplete; status=${await page.locator("#qa-status").innerText().catch(() => "unknown")}; frames=${JSON.stringify(state)}; screenshot=${screenshot}; cause=${String(error)}`);
      }
      return true;
    } finally { await browser.close(); }
  };
  const signedWebhook = async (event: any) => {
    if (event.livemode !== false) throw new Error(`Refusing non-TEST Stripe event ${event.id}`);
    const body = JSON.stringify(event);
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = crypto.createHmac("sha256", webhookSecret).update(`${timestamp}.${body}`).digest("hex");
    const response = await realApp.inject({ method: "POST", url: "/api/studio/billing/webhook", headers: { "content-type": "application/json", "stripe-signature": `t=${timestamp},v1=${signature}` }, payload: body });
    if (response.statusCode !== 200) throw new Error(`Locally signed Stripe TEST event ${event.id} failed: ${response.statusCode} ${response.body}`);
    webhookEvents.push(event);
    return response;
  };
  const findRealEvent = async (type: string, objectId: string) => {
    const floor = Math.floor(Date.now() / 1000) - 600;
    for (let attempt = 0; attempt < 20; attempt++) {
      const page = await stripe.events.list({ type: type as any, created: { gte: floor }, limit: 100 });
      const found = page.data.find((event: any) => event.type === type && event.data?.object?.id === objectId);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    throw new Error(`Stripe TEST event ${type} for ${objectId} did not appear`);
  };
  const clockOnly = process.env.ADSURF_BILLING_QA_CLOCK_ONLY === "1";
  if (clockOnly) {
    const { runStripeClockReadinessTest } = await import("./stripe-clock-readiness-test.js");
    await runStripeClockReadinessTest({
      stripe: stripe as any,
      db,
      pg,
      qaRunId,
      midSaleId: String((realSale.sale as any).id),
      midMonthPriceId: realMonthPrice,
      signedWebhook,
      resolvePlanSaleReviewHold: (holdId, note) => realApp.inject({
        method: "POST",
        url: `/api/studio/billing/admin/plan-sale-review-holds/${holdId}/resolve`,
        headers: { cookie: QAAdmin.cookie },
        payload: { note },
      }),
      ok,
    });
  }
  const processPurchaseEvents = async (session: any, userCookie: string, expectedPlan?: string, locale: "en-US" | "ja-JP" = "en-US") => {
    const expectedEmail = userCookie === S3.cookie ? s3Email : s4Email;
    await payEmbedded(`checkout ${session.id}`, locale, session.id, expectedEmail);
    const completed = await stripe.checkout.sessions.retrieve(session.id, { expand: ["subscription", "payment_intent"] });
    if (completed.status !== "complete" || completed.payment_status !== "paid" || completed.livemode !== false) throw new Error(`Stripe TEST Checkout did not complete paid: ${session.id}`);
    if (expectedPlan) {
      const subId = typeof completed.subscription === "string" ? completed.subscription : completed.subscription?.id;
      if (!subId) throw new Error("Stripe TEST subscription missing from completed session");
      subscriptions.push(subId);
      const sub = await stripe.subscriptions.retrieve(subId);
      const userId = userCookie === S3.cookie ? s3Id : s4Id;
      const price = session.line_items?.data?.[0]?.price;
      const sessionCustomerId = typeof session.customer === "string" ? session.customer : session.customer?.id;
      const subscriptionCustomerId = typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
      const interval = price?.recurring?.interval;
      const expectedAmount = interval === "year" ? 46800 : 4900;
      const expectedPriceId = interval === "year" ? realYearPrice : realMonthPrice;
      const [intent] = await pg`SELECT user_id,item_key,kind,status,stripe_price_id,stripe_customer_id,stripe_subscription_id FROM studio_billing_checkout_intents WHERE session_id=${session.id}`;
      if (sub.livemode !== false || sub.status !== "active" || sub.metadata?.userId !== userId || sessionCustomerId !== intent?.stripe_customer_id || subscriptionCustomerId !== intent?.stripe_customer_id || intent?.user_id !== userId || intent?.item_key !== expectedPlan || intent?.kind !== "plan" || intent?.stripe_price_id !== expectedPriceId || price?.id !== expectedPriceId || price?.currency !== "usd" || price?.unit_amount !== expectedAmount || price?.recurring?.interval !== interval || !["month","year"].includes(interval)) throw new Error(`Stripe TEST subscription/session/intent binding mismatch: ${JSON.stringify({session:session.id,userId,intent,subId,price})}`);
      const checkoutEvent = await findRealEvent("checkout.session.completed", session.id);
      await signedWebhook(checkoutEvent);
      const invoiceId = typeof sub.latest_invoice === "string" ? sub.latest_invoice : sub.latest_invoice?.id;
      if (!invoiceId) throw new Error("Stripe TEST subscription has no latest invoice");
      const invoice=await stripe.invoices.retrieve(invoiceId,{expand:["lines.data.price"]});
      const invoiceLine=(invoice.lines?.data??[]).find((line:any)=>invoiceLinePrice(line)===expectedPriceId);
      const item=sub.items?.data?.[0];
      if(invoice.livemode!==false||invoice.status!=="paid"||invoice.billing_reason!=="subscription_create"||invoice.currency!=="usd"||invoice.amount_paid<expectedAmount||Number(invoice.subtotal_excluding_tax??invoice.subtotal)!==expectedAmount||!invoiceLine||invoiceLine.currency!=="usd"||invoiceLine.amount!==expectedAmount||Number(invoiceLine.period?.start)!==Number(item?.current_period_start)||Number(invoiceLine.period?.end)!==Number(item?.current_period_end)||!completed.automatic_tax?.enabled)throw new Error(`Stripe TEST initial invoice/period did not match the published pre-tax offer: ${JSON.stringify({invoice:invoice.id,status:invoice.status,amount:invoice.amount_paid,subtotal:invoice.subtotal_excluding_tax??invoice.subtotal,line:invoiceLine,period:item})}`);
      const invoiceEvent = await findRealEvent("invoice.paid", invoiceId);
      await signedWebhook(invoiceEvent);
      const [intentAfterCheckout]=await pg`SELECT stripe_subscription_id,status FROM studio_billing_checkout_intents WHERE session_id=${session.id} AND user_id=${userId}`;
      if(intentAfterCheckout?.stripe_subscription_id!==subId||intentAfterCheckout?.status!=='completed')throw new Error(`Stripe TEST checkout completion did not bind its subscription intent: ${JSON.stringify({intentAfterCheckout,subId})}`);
      const balanceResponse = await realApp.inject({ method: "GET", url: "/api/studio/billing/balance", headers: { cookie: userCookie } });
      const account = balanceResponse.json();
      const [binding] = await pg`SELECT sale_id,billing_interval,amount_minor,stripe_price_id,monthly_credits,credit_anchor,paid_through FROM studio_plan_sale_subscriptions WHERE stripe_subscription_id=${subId} AND user_id=${userId}`;
      const [grant] = await pg`SELECT count(*)::int AS n,coalesce(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id=${userId} AND entry_type='grant_plan_monthly'`;
      const reconcile = await realApp.inject({ method: "POST", url: "/api/studio/billing/checkout/reconcile-plan-session", headers: { cookie: userCookie }, payload: { sessionId: session.id } });
      const checkoutReplay=await signedWebhook(checkoutEvent);
      const invoiceReplay=await signedWebhook(invoiceEvent);
      ok(`${interval} real Stripe TEST Checkout binds exact published price, interval, paid period, customer, immutable sale, and one first grant`,balanceResponse.statusCode===200&&account.plan?.planKey===expectedPlan&&binding?.sale_id===String((realSale.sale as any).id)&&binding?.billing_interval===interval&&binding?.stripe_price_id===expectedPriceId&&Number(binding?.amount_minor)===expectedAmount&&Number(binding?.monthly_credits)===1100&&new Date(binding?.credit_anchor).getTime()===Number(item?.current_period_start)*1000&&new Date(binding?.paid_through).getTime()===Number(item?.current_period_end)*1000&&grant?.n===1&&Number(grant?.amount)===1100&&reconcile.statusCode===200&&reconcile.json().reconcile?.status==='fulfilled'&&reconcile.json().reconcile?.sessionId===session.id&&checkoutReplay.statusCode===200&&checkoutReplay.json().duplicate===true&&invoiceReplay.statusCode===200&&invoiceReplay.json().duplicate===true);
      console.log(`TEST evidence subscription session=${session.id} subscription=${subId} customer=${intent?.stripe_customer_id} interval=${interval} amount=${expectedAmount} price=${expectedPriceId} sale=${binding?.sale_id} invoice=${invoiceId} checkout_event=${checkoutEvent.id} invoice_event=${invoiceEvent.id} binding={interval:${binding?.billing_interval},amount:${binding?.amount_minor},credits:${binding?.monthly_credits},period:${binding?.credit_anchor}..${binding?.paid_through}} ledger={count:${grant?.n},amount:${grant?.amount}} reconcile=${reconcile.json().reconcile?.status}`);
      const [duplicateGrant] = await pg`SELECT count(*)::int AS n,coalesce(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id=${userId} AND entry_type='grant_plan_monthly'`;
      ok("S4 real Stripe TEST duplicate events do not grant a second credit period", Number(duplicateGrant?.n) === 1 && Number(duplicateGrant?.amount) === 1100);
      return {completed,checkoutEvent,invoiceEvent,subId,invoiceId,userId};
    } else {
      const completedEvent = await findRealEvent("checkout.session.completed", session.id);
      await signedWebhook(completedEvent);
      const reconcile = await realApp.inject({ method: "POST", url: "/api/studio/billing/checkout/reconcile", headers: { cookie: userCookie }, payload: { sessionId: session.id } });
      const [grant] = await pg`SELECT amount FROM studio_billing_ledger WHERE user_id=${s3Id} AND entry_type='purchase_pack' AND idempotency_key=${`stripe:${session.id}`}`;
      ok("S5 real Stripe TEST pack payment grants exact credits through the public reconcile route", reconcile.statusCode === 200 && reconcile.json().reconcile?.status === "fulfilled" && Number(grant?.amount) === 350);
      console.log(`TEST evidence pack session=${session.id} payment_intent=${typeof completed.payment_intent === "string" ? completed.payment_intent : completed.payment_intent?.id} event=${completedEvent.id}`);
      return {completed,completedEvent,userId:s3Id};
    }
  };

  try {
    if (!clockOnly) {
      // The actual checkout flows above are sequential on purpose: first prove the
      // subscription session before using the subscriber-only pack checkout, then prove
      // annual binding on a separate user/customer.
      const monthlySession = await createCheckout(S3.cookie, "plan_mid", "month");
      ok("S3 monthly real Stripe TEST checkout binds the published monthly price in embedded mode", monthlySession.mode === "subscription" && monthlySession.ui_mode === "embedded" && monthlySession.livemode === false && monthlySession.line_items?.data?.[0]?.price?.id === realMonthPrice);
      await processPurchaseEvents(monthlySession, S3.cookie, "plan_mid", "ja-JP");
      const packSession = await createCheckout(S3.cookie, "pack_small");
      ok("S5 pack TEST session uses isolated $19.99 USD one-time QA price", packSession.mode === "payment" && packSession.ui_mode === "embedded" && packSession.line_items?.data?.[0]?.price?.id === qaPackPrices[0] && packSession.livemode === false);
      const packPurchase=await processPurchaseEvents(packSession, S3.cookie, undefined, "en-US");
      const annualSession = await createCheckout(S4.cookie, "plan_mid", "year");
      ok("S6 annual real Stripe TEST checkout binds $468/year to the published annual price", annualSession.mode === "subscription" && annualSession.ui_mode === "embedded" && annualSession.livemode === false && annualSession.line_items?.data?.[0]?.price?.id === realYearPrice && annualSession.line_items?.data?.[0]?.price?.unit_amount === 46800);
      await processPurchaseEvents(annualSession, S4.cookie, "plan_mid", "en-US");
      // Use the canonical post-payment session returned by processPurchaseEvents.
      // `packSession` is the pre-checkout snapshot from createCheckout and remains
      // open/unpaid even after the visible operator completes its hosted payment.
      const refundSession=packPurchase.completed;
      const [packIntentAfterPayment]=await pg`SELECT user_id,item_key,kind,status,stripe_customer_id,stripe_price_id FROM studio_billing_checkout_intents WHERE session_id=${refundSession.id}`;
      const [packBalanceBeforeRefund]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${s3Id} AND lot='pack'`;
      const packRefundResponse=await realApp.inject({method:'POST',url:'/api/studio/billing/admin/pack-refunds',headers:{cookie:QAAdmin.cookie},payload:{sessionId:refundSession.id}});
      if(packRefundResponse.statusCode!==200)throw new Error(`TEST admin pack refund route failed: ${packRefundResponse.statusCode} ${packRefundResponse.body}`);
      const packRefundAttempt=packRefundResponse.json().attempt;
      const packRefundId=String(packRefundAttempt?.providerRefundId??'');
      const providerRefund:any=await stripe.refunds.retrieve(packRefundId);
      const paymentIntent=typeof packPurchase.completed.payment_intent==='string'?await stripe.paymentIntents.retrieve(packPurchase.completed.payment_intent):packPurchase.completed.payment_intent;
      const packRefundReplay=await realApp.inject({method:'POST',url:'/api/studio/billing/admin/pack-refunds',headers:{cookie:QAAdmin.cookie},payload:{sessionId:refundSession.id}});
      const refundedCharge=typeof paymentIntent?.latest_charge==='string'?await stripe.charges.retrieve(paymentIntent.latest_charge):paymentIntent?.latest_charge;
      const providerRefundEvent=await findRealEvent('charge.refunded',String(refundedCharge?.id??''));
      const refundWebhook=await signedWebhook(providerRefundEvent);
      const [packRefundState]=await pg`SELECT status,provider_refund_id,payment_intent_id,amount_minor,currency,credits,attempt_count FROM studio_billing_pack_refund_attempts WHERE session_id=${refundSession.id}`;
      const [packBalanceAfterRefund]=await pg`SELECT balance FROM studio_billing_lots WHERE user_id=${s3Id} AND lot='pack'`;
      const [packClawback]=await pg`SELECT count(*)::int AS n,coalesce(sum(amount),0)::int AS amount FROM studio_billing_ledger WHERE user_id=${s3Id} AND entry_type='refund_pack_clawback' AND ref_id=${refundSession.id}`;
      const [refundHistory]=await pg`SELECT kind,amount_minor,currency,status FROM studio_billing_pack_refunds WHERE event_id=${providerRefundEvent.id}`;
      const refundChecks={
        paidCheckout:packIntentAfterPayment?.user_id===s3Id&&packIntentAfterPayment?.item_key==='pack_small'&&packIntentAfterPayment?.kind==='pack'&&packIntentAfterPayment?.status==='completed'&&packIntentAfterPayment?.stripe_price_id===qaPackPrices[0]&&refundSession.livemode===false&&refundSession.status==='complete'&&refundSession.payment_status==='paid',
        originalGrant:Number(packBalanceBeforeRefund?.balance)===350,
        refundAttempt:packRefundAttempt?.status==='applied'&&packRefundState?.status==='applied'&&packRefundState?.provider_refund_id===packRefundId&&Number(packRefundState?.attempt_count)===1,
        providerRefund:providerRefund.status==='succeeded'&&providerRefund.payment_intent===paymentIntent?.id&&providerRefund.amount===paymentIntent?.amount_received&&providerRefund.currency==='usd'&&paymentIntent?.livemode===false&&refundedCharge?.livemode===false&&Number(refundedCharge?.amount_refunded)===providerRefund.amount,
        replay:packRefundReplay.statusCode===200&&packRefundReplay.json().attempt?.status==='applied'&&packRefundReplay.json().attempt?.providerRefundId===packRefundId,
        localRefund:packRefundState?.payment_intent_id===paymentIntent?.id&&Number(packRefundState?.amount_minor)===providerRefund.amount&&packRefundState?.currency==='USD'&&Number(packRefundState?.credits)===350,
        exactClawback:Number(packBalanceAfterRefund?.balance)===0&&Number(packClawback?.n)===1&&Number(packClawback?.amount)===-350,
        signedWebhook:providerRefundEvent.livemode===false&&refundWebhook.statusCode===200&&refundHistory?.kind==='refunded'&&Number(refundHistory?.amount_minor)===providerRefund.amount&&refundHistory?.currency==='USD'&&refundHistory?.status==='recorded',
      };
      ok('S8 actual TEST pack purchase refund is paid by Stripe, claws back exactly 350 unused credits once, and webhook records the event',Object.values(refundChecks).every(Boolean),JSON.stringify({checks:refundChecks,session:refundSession.id,paymentIntent:paymentIntent?.id,charge:refundedCharge?.id,refund:providerRefund.id,refundStatus:providerRefund.status,refundAmount:providerRefund.amount,refundEvent:providerRefundEvent.id,attempt:packRefundState?.status,credits:packRefundState?.credits,clawback:packClawback?.amount,balance:packBalanceAfterRefund?.balance,webhook:refundWebhook.statusCode}));
      console.log(`TEST evidence pack session=${refundSession.id} payment_intent=${paymentIntent?.id} charge=${refundedCharge?.id} refund=${providerRefund.id} event=${providerRefundEvent.id} amount=${providerRefund.amount} credits=350 clawback=${packClawback?.amount} balance=${packBalanceAfterRefund?.balance}`);
    }
  } finally {
    for (const session of sessions) {
      try {
        const current = await stripe.checkout.sessions.retrieve(session.id);
        if (current.livemode !== false) throw new Error("Refusing to clean a non-TEST Checkout Session");
        if (current.status === "open") await stripe.checkout.sessions.expire(current.id);
        const subscriptionId = typeof current.subscription === "string" ? current.subscription : (current.subscription as any)?.id;
        if (subscriptionId) {
          const sub = await stripe.subscriptions.retrieve(subscriptionId);
          if (sub.livemode === false && sub.status === "active") await stripe.subscriptions.cancel(subscriptionId, { invoice_now: false, prorate: false } as any);
        }
      } catch (error) { console.warn(`Stripe TEST cleanup needs review for ${session.id}: ${String(error)}`); }
    }
    await realApp.close();
  }
}

await sql.end();await pg.end();console.log(pass+' passed, '+failCount+' failed');process.exit(failCount?1:0);
