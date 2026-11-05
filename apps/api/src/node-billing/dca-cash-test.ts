// DCA cash-marketplace route test: real Fastify + real Postgres + FAKE Stripe (no network).
// Covers the DCA package: price_jpy persistence via publish, sale DTOs (cash / legacy_credit
// / free), locked shared-view exclusion, server-adapter priceJpy wiring, and the money
// checkout path reading the persisted cash price (grant stays CLOSED pending owner policy).
// Run: DATABASE_URL=postgres://test:test@127.0.0.1:55439/postgres NODE_ENV=development tsx node-billing/dca-cash-test.ts
process.env.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? "dca-test-secret-0123456789abcdef0123456789";
process.env.NODE_ENV = process.env.NODE_ENV ?? "development";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";

const pg = postgres(process.env.DATABASE_URL!, { max: 4 });
let pass = 0, failCount = 0;
const ok = (name: string, cond: boolean, extra = "") => {
  if (cond) { pass++; console.log(`ok   ${name}`); }
  else { failCount++; console.log(`FAIL ${name} ${extra}`); }
};

for (const t of ["studio_creator_cash_ledger","studio_money_entitlements","studio_money_payment_events","studio_money_orders","studio_billing_quotes","studio_billing_tickets","studio_billing_customers","studio_billing_checkout_intents","studio_billing_stripe_events","studio_billing_ledger","studio_billing_lots","studio_workflow_purchases","studio_creator_balances","studio_creator_earnings_ledger","studio_user_suspensions","studio_reports","studio_assets","studio_node_runs","studio_compose_object_attempts","studio_workflows","session","account","verification","user"])
  await pg.unsafe(`DROP TABLE IF EXISTS "${t}" CASCADE`);
await pg`CREATE TABLE "user" (id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE, email_verified boolean NOT NULL DEFAULT false, image text, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now())`;
await pg`CREATE TABLE session (id text PRIMARY KEY, expires_at timestamp NOT NULL, token text NOT NULL UNIQUE, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(), ip_address text, user_agent text, user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE)`;
await pg.unsafe(readFileSync(new URL("../node-studio/migration.sql", import.meta.url).pathname, "utf8"));
await pg.unsafe(readFileSync(new URL("../db/cash-price-migration.sql", import.meta.url).pathname, "utf8"));
await pg.unsafe(readFileSync(new URL("./migration.sql", import.meta.url).pathname, "utf8"));
await pg.unsafe(readFileSync(new URL("./money-migration.sql", import.meta.url).pathname, "utf8"));
await pg.unsafe(readFileSync(new URL("./creator-cash-migration.sql", import.meta.url).pathname, "utf8"));
// Re-apply cash migration: idempotent (IF NOT EXISTS + guarded constraint).
await pg.unsafe(readFileSync(new URL("../db/cash-price-migration.sql", import.meta.url).pathname, "utf8"));
ok("cash migration re-apply is idempotent", true);

await pg`INSERT INTO "user" (id, name, email, email_verified) VALUES ('U1','Buyer','b@x.jp', true), ('U2','Seller','s@x.jp', true)`;
await pg`INSERT INTO session (id, token, expires_at, user_id) VALUES ('s1','tok_u1', now() + interval '1 day', 'U1'), ('s2','tok_u2', now() + interval '1 day', 'U2')`;

const SECRET = process.env.BETTER_AUTH_SECRET!;
const cookieFor = (token: string) =>
  `better-auth.session_token=${encodeURIComponent(token + "." + createHmac("sha256", SECRET).update(token).digest("base64"))}`;

// ---------- Part 1: full server adapter app (publish, DTOs, shared exclusion) ----------
const { app } = await import("../node-studio-server.js");
await app.ready();
const inject = (method: string, url: string, opts: { cookie?: string; body?: unknown } = {}) =>
  app.inject({ method, url, headers: { "content-type": "application/json", origin: "http://localhost:5173", ...(opts.cookie ? { cookie: opts.cookie } : {}) }, payload: opts.body ? JSON.stringify(opts.body) : undefined });

const graph = { nodes: [{ id: "n1", type: "studio", position: { x: 0, y: 0 }, data: { label: "テキスト", kind: "text", prompt: "秘密のプロンプト" } }], edges: [] };
const mkWorkflow = async (priceCredits = 0) => {
  const [w] = await pg`INSERT INTO studio_workflows (owner_id, name, visibility, status, version, price_credits, graph) VALUES ('U2', 'テストWF', 'private', 'active', 1, ${priceCredits}, ${JSON.stringify(graph)}::jsonb) RETURNING id`;
  return w.id as string;
};

// Legacy credit-priced workflow (100 credits, no cash price) - must never convert.
const legacyWf = await mkWorkflow(100);
let r = await inject("POST", `/api/studio/workflows/${legacyWf}/publish`, { cookie: cookieFor("tok_u2"), body: { visibility: "public" } });
ok("legacy publish (no priceJpy) succeeds", r.statusCode === 200, r.body);
let sale = r.json().workflow.sale;
ok("legacy sale mode legacy_credit, unavailable, no conversion", sale.mode === "legacy_credit" && sale.status === "unavailable" && sale.amountJpy === null && !!sale.note, JSON.stringify(sale));
let [row] = await pg`SELECT price_jpy, price_credits FROM studio_workflows WHERE id=${legacyWf}`;
ok("legacy row keeps credit price, cash stays NULL", row.price_jpy === null && row.price_credits === 100, JSON.stringify(row));

// Seller sets a cash price explicitly.
r = await inject("POST", `/api/studio/workflows/${legacyWf}/publish`, { cookie: cookieFor("tok_u2"), body: { visibility: "public", priceJpy: 980, displayName: "作者さん" } });
ok("cash publish succeeds", r.statusCode === 200, r.body);
sale = r.json().workflow.sale;
ok("cash sale: mode cash, ¥980, unavailable while effects gate OFF, note present", sale.mode === "cash" && sale.currency === "JPY" && sale.amountJpy === 980 && sale.status === "unavailable" && !!sale.note, JSON.stringify(sale));
[row] = await pg`SELECT price_jpy, price_credits FROM studio_workflows WHERE id=${legacyWf}`;
ok("cash publish clears legacy credit price (cash is sole path)", Number(row.price_jpy) === 980 && row.price_credits === 0, JSON.stringify(row));

// Omitting priceJpy preserves the cash price (incl. when hiding).
r = await inject("POST", `/api/studio/workflows/${legacyWf}/publish`, { cookie: cookieFor("tok_u2"), body: { visibility: "private" } });
[row] = await pg`SELECT price_jpy FROM studio_workflows WHERE id=${legacyWf}`;
ok("hiding preserves cash price", r.statusCode === 200 && Number(row.price_jpy) === 980, JSON.stringify(row));

// Explicit free clears both.
r = await inject("POST", `/api/studio/workflows/${legacyWf}/publish`, { cookie: cookieFor("tok_u2"), body: { visibility: "public", priceJpy: 0 } });
sale = r.json().workflow.sale;
[row] = await pg`SELECT price_jpy, price_credits FROM studio_workflows WHERE id=${legacyWf}`;
ok("explicit free clears both prices", sale.mode === "free" && Number(row.price_jpy) === 0 && row.price_credits === 0, JSON.stringify({ sale, row }));

// Validation.
for (const bad of [-1, 1.5, "980", null, 1_000_001]) {
  r = await inject("POST", `/api/studio/workflows/${legacyWf}/publish`, { cookie: cookieFor("tok_u2"), body: { visibility: "public", priceJpy: bad } });
  ok(`priceJpy ${JSON.stringify(bad)} rejected 400`, r.statusCode === 400, `${r.statusCode} ${r.body}`);
}

// Non-owner cannot publish.
r = await inject("POST", `/api/studio/workflows/${legacyWf}/publish`, { cookie: cookieFor("tok_u1"), body: { visibility: "public", priceJpy: 500 } });
ok("non-owner publish rejected 403", r.statusCode === 403, `${r.statusCode}`);

// ---------- Part 2: marketplace + shared DTOs and locked exclusion ----------
const cashWf = await mkWorkflow(0);
await inject("POST", `/api/studio/workflows/${cashWf}/publish`, { cookie: cookieFor("tok_u2"), body: { visibility: "public", priceJpy: 1500, displayName: "作者さん" } });
const freeWf = await mkWorkflow(0);
await inject("POST", `/api/studio/workflows/${freeWf}/publish`, { cookie: cookieFor("tok_u2"), body: { visibility: "public", priceJpy: 0 } });
const legacyPubWf = await mkWorkflow(100);
await inject("POST", `/api/studio/workflows/${legacyPubWf}/publish`, { cookie: cookieFor("tok_u2"), body: { visibility: "public" } });

r = await inject("GET", "/api/studio/marketplace");
const market = r.json().workflows as any[];
const saleOf = (id: string) => market.find((w) => w.id === id)?.sale;
ok("marketplace: cash sale listed with amount", saleOf(cashWf)?.mode === "cash" && saleOf(cashWf)?.amountJpy === 1500, JSON.stringify(saleOf(cashWf)));
ok("marketplace: free sale listed", saleOf(freeWf)?.mode === "free", JSON.stringify(saleOf(freeWf)));
ok("marketplace: legacy listed unavailable, never converted", saleOf(legacyPubWf)?.mode === "legacy_credit" && saleOf(legacyPubWf)?.amountJpy === null, JSON.stringify(saleOf(legacyPubWf)));
ok("marketplace: restricted rows carry no graph", market.every((w) => !("graph" in w)), "");

// Anonymous shared view of a cash-paid workflow: locked, no graph/prompts.
r = await inject("GET", `/api/studio/shared/${cashWf}`);
let shared = r.json();
ok("anon shared cash: access anonymous, canCopy false", shared.access === "anonymous" && shared.canCopy === false, JSON.stringify(shared.access));
ok("anon shared cash: sale cash ¥1500 visible, graph/prompt excluded", shared.workflow.sale?.mode === "cash" && shared.workflow.sale?.amountJpy === 1500 && !("graph" in shared.workflow) && JSON.stringify(shared.workflow).indexOf("秘密のプロンプト") === -1, JSON.stringify(shared.workflow));

// Logged-in non-buyer: purchase_required, still locked.
r = await inject("GET", `/api/studio/shared/${cashWf}`, { cookie: cookieFor("tok_u1") });
shared = r.json();
ok("buyer shared cash: purchase_required, locked, no graph", shared.access === "purchase_required" && shared.canCopy === false && !("graph" in shared.workflow), JSON.stringify(shared.access));

// Owner sees full content.
r = await inject("GET", `/api/studio/shared/${cashWf}`, { cookie: cookieFor("tok_u2") });
shared = r.json();
ok("owner shared: granted with graph", shared.access === "granted" && Array.isArray(shared.workflow.graph?.nodes), "");

// Free workflow: logged-in viewer is granted without purchase.
r = await inject("GET", `/api/studio/shared/${freeWf}`, { cookie: cookieFor("tok_u1") });
shared = r.json();
ok("free shared: granted, graph visible", shared.access === "granted" && Array.isArray(shared.workflow.graph?.nodes), JSON.stringify(shared.access));

// Legacy credit-priced: still requires purchase, honest unavailable note, no conversion.
r = await inject("GET", `/api/studio/shared/${legacyPubWf}`, { cookie: cookieFor("tok_u1") });
shared = r.json();
ok("legacy shared: purchase_required, unavailable, no cash amount", shared.access === "purchase_required" && shared.workflow.sale?.mode === "legacy_credit" && shared.workflow.sale?.amountJpy === null && !!shared.workflow.sale?.note, JSON.stringify(shared.workflow.sale));

await app.close();

// ---------- Part 3: money checkout reads the persisted cash price (fake Stripe) ----------
process.env.STUDIO_BILLING_EFFECTS_ENABLED = "true";
process.env.STUDIO_BILLING_WEBHOOK_ENABLED = "true";
const { registerNodeBillingRoutes } = await import("./routes.js");
const { hasWorkflowPurchase } = await import("./helpers.js");
const { default: Fastify } = await import("fastify");
const { default: rawBody } = await import("fastify-raw-body");

const sessions2: Record<string, any> = {};
let providerCreateCalls = 0;
const fakeClient: any = {
  checkout: { sessions: {
    create: async (params: any) => { providerCreateCalls++; const id = `cs_dca_${randomUUID().slice(0, 8)}`; const s = { id, url: `https://checkout.stripe.test/${id}`, status: "open", payment_status: "unpaid", payment_intent: null, ...params }; sessions2[id] = s; return s; },
    retrieve: async (id: string) => sessions2[id],
  } },
  paymentIntents: { retrieve: async () => { throw new Error("none"); } },
  webhooks: { constructEvent: (raw: any, sig: string, secret: string) => { if (sig !== "valid_sig" || secret !== "whsec_test") throw new Error("bad sig"); return JSON.parse(String(raw)); } },
};

// Mirror of the node-studio-server.ts adapter: persisted price_jpy ONLY, NULL stays NULL.
const lookupWorkflow = async (id: string) => {
  const [w] = await pg`SELECT * FROM studio_workflows WHERE id=${id}`;
  return w ? { id: w.id, ownerId: w.owner_id, name: w.name, version: w.version, priceJpy: w.price_jpy ?? null, priceCredits: w.price_credits, visibility: w.visibility, status: w.status, sellerSuspended: false } : null;
};

const app2 = new (Fastify as any)({ logger: true });
await app2.register(rawBody, { field: "rawBody", global: false, runFirst: true });
registerNodeBillingRoutes(app2, { isUserSuspended: async () => false, lookupWorkflow, getStripeClient: async () => fakeClient, getWebhookSecret: async () => "whsec_test" });
await app2.ready();
const inject2 = (method: string, url: string, opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
  app2.inject({ method, url, headers: { "content-type": "application/json", ...(opts.cookie ? { cookie: opts.cookie } : {}), ...(opts.headers ?? {}) }, payload: opts.body ? (Buffer.isBuffer(opts.body) ? opts.body : JSON.stringify(opts.body)) : undefined });

// FAIL CLOSED first: grant policy (purchased-version semantics) is UNCONFIRMED, so
// checkout must refuse even with effects + webhook ON - it cannot accept real payment
// while the entitlement promise is unsettled.
let rc = await inject2("POST", "/api/studio/billing/workflow-checkout", { cookie: cookieFor("tok_u1"), body: { workflowId: cashWf } });
ok("checkout FAILS CLOSED while grant policy unconfirmed (409 workflow_cash_policy_unconfirmed)", rc.statusCode === 409 && rc.json().error?.code === "workflow_cash_policy_unconfirmed", `${rc.statusCode} ${rc.body}`);
rc = await inject2("GET", "/api/studio/billing/catalog", { cookie: cookieFor("tok_u1") });
ok("capability DTO fails closed too (workflowPurchasesEnabled false + note)", rc.statusCode === 200 && rc.json().workflowPurchasesEnabled === false && !!rc.json().workflowPurchaseNote, `${rc.statusCode} ${rc.body.slice(0,200)}`);
let nOrders = (await pg`SELECT id FROM studio_money_orders`).length;
ok("no order created while closed", nOrders === 0, `${nOrders}`);
ok("provider NEVER called while closed (zero external effect)", providerCreateCalls === 0, `${providerCreateCalls}`);

// Partial readiness still fails closed: version policy confirmed but refund/revocation
// policy NOT grounded -> checkout still refuses, provider still untouched.
const { BILLING_POLICY } = await import("./catalog.js");
BILLING_POLICY.moneyPurchasedVersionPolicyConfirmed = true;
rc = await inject2("POST", "/api/studio/billing/workflow-checkout", { cookie: cookieFor("tok_u1"), body: { workflowId: cashWf } });
ok("version policy alone insufficient: still 409 while refund/revocation unconfirmed", rc.statusCode === 409 && rc.json().error?.code === "workflow_cash_policy_unconfirmed", `${rc.statusCode} ${rc.body}`);
ok("provider still untouched under partial readiness", providerCreateCalls === 0, `${providerCreateCalls}`);

// TEST-ONLY fixture: temporarily confirm BOTH policies IN MEMORY to verify the full
// grant + creator-accrual path end to end. Never flipped in shipped config.
BILLING_POLICY.moneyRefundRevocationPolicyConfirmed = true;

// Cash workflow: checkout creates an order bound to the persisted price.
rc = await inject2("POST", "/api/studio/billing/workflow-checkout", { cookie: cookieFor("tok_u1"), body: { workflowId: cashWf } });
ok("cash workflow-checkout 200 with fake provider (policy fixture on)", rc.statusCode === 200 && !!rc.json().checkout?.url, `${rc.statusCode} ${rc.body}`);
const orderId = rc.json().checkout.orderId;
const sessId = rc.json().checkout.id;
rc = await inject2("GET", "/api/studio/billing/catalog", { cookie: cookieFor("tok_u1") });
ok("capability DTO true under fixture", rc.json().workflowPurchasesEnabled === true && !("workflowPurchaseNote" in rc.json()), rc.body.slice(0,200));
const [order] = await pg`SELECT * FROM studio_money_orders WHERE id=${orderId}`;
ok("order bound to persisted cash price (¥1500 JPY v-snapshot)", Number(order.price_minor) === 1500 && order.currency === "JPY" && Number(order.workflow_version) >= 1 && order.status === "pending", JSON.stringify({ p: order.price_minor, c: order.currency, s: order.status }));
Object.assign(sessions2[sessId], { amount_total: 1500, currency: "jpy" });
ok("stripe session unit_amount equals persisted price", sessions2[sessId]?.line_items?.[0]?.price_data?.unit_amount === 1500, JSON.stringify(sessions2[sessId]?.line_items));

// Paid webhook: recorded, but grant stays CLOSED (purchased-version policy unresolved).
sessions2[sessId].status = "complete"; sessions2[sessId].payment_status = "paid"; sessions2[sessId].payment_intent = "pi_dca_1";
const evt = { id: "evt_dca_paid", type: "checkout.session.completed", data: { object: { ...sessions2[sessId], metadata: { kind: "workflow_cash", orderId, userId: "U1", workflowId: cashWf } } } };
rc = await inject2("POST", "/api/studio/billing/webhook", { body: evt, headers: { "stripe-signature": "valid_sig" } });
ok("paid webhook accepted", rc.statusCode === 200, `${rc.statusCode} ${rc.body}`);
const [order2] = await pg`SELECT status FROM studio_money_orders WHERE id=${orderId}`;
const ents = await pg`SELECT id FROM studio_money_entitlements WHERE workflow_id=${cashWf}`;
ok("paid webhook grants entitlement (policy fixture on)", order2.status === "paid" && ents.length === 1, `${order2.status} ents=${ents.length}`);
const accr = await pg`SELECT * FROM studio_creator_cash_ledger WHERE order_id=${orderId}`;
ok("creator cash accrual: one ledger row, seller U2, gross 1500", accr.length === 1 && accr[0].creator_id === "U2" && Number(accr[0].gross_minor) === 1500 && accr[0].currency === "JPY", JSON.stringify(accr[0]));
ok("creator cash accrual: exact 80/20 in tenths (12000/3000)", Number(accr[0].creator_tenths) === 12000 && Number(accr[0].operator_tenths) === 3000, JSON.stringify({ c: accr[0]?.creator_tenths, o: accr[0]?.operator_tenths }));
ok("buyer now has purchase access (unlock path)", (await hasWorkflowPurchase("U1", cashWf)) === true, "");

// Billing return state: buyer reads their own order status; others cannot.
rc = await inject2("GET", `/api/studio/billing/orders/${orderId}`, { cookie: cookieFor("tok_u1") });
ok("order status: buyer sees paid order + purchased flag", rc.statusCode === 200 && rc.json().order?.status === "paid" && rc.json().order?.amountMinor === 1500 && rc.json().purchased === true, `${rc.statusCode} ${rc.body}`);
rc = await inject2("GET", `/api/studio/billing/orders/${orderId}`, { cookie: cookieFor("tok_u2") });
ok("order status: non-buyer gets 404 (no leak)", rc.statusCode === 404 && rc.json().error?.code === "order_not_found", `${rc.statusCode} ${rc.body}`);
rc = await inject2("GET", `/api/studio/billing/orders/${orderId}`);
ok("order status: anonymous gets 401", rc.statusCode === 401, `${rc.statusCode}`);

// Idempotent re-delivery: same webhook again must not double-grant or double-accrue.
rc = await inject2("POST", "/api/studio/billing/webhook", { body: evt, headers: { "stripe-signature": "valid_sig" } });
const ents2 = await pg`SELECT id FROM studio_money_entitlements WHERE workflow_id=${cashWf}`;
const accr2 = await pg`SELECT id FROM studio_creator_cash_ledger WHERE order_id=${orderId}`;
ok("webhook re-delivery idempotent: 1 entitlement, 1 accrual", rc.statusCode === 200 && ents2.length === 1 && accr2.length === 1, `${rc.statusCode} ents=${ents2.length} accr=${accr2.length}`);

// Legacy NULL cash price: checkout fails closed, never converts credits.
rc = await inject2("POST", "/api/studio/billing/workflow-checkout", { cookie: cookieFor("tok_u1"), body: { workflowId: legacyPubWf } });
ok("legacy credit-priced workflow: workflow_price_unavailable, no conversion", rc.statusCode === 409 && rc.json().error?.code === "workflow_price_unavailable", `${rc.statusCode} ${rc.body}`);

// Explicitly free workflow: no checkout.
rc = await inject2("POST", "/api/studio/billing/workflow-checkout", { cookie: cookieFor("tok_u1"), body: { workflowId: freeWf } });
ok("free workflow: workflow_price_unavailable (nothing to buy)", rc.statusCode === 409, `${rc.statusCode} ${rc.body}`);

// Self-purchase blocked.
rc = await inject2("POST", "/api/studio/billing/workflow-checkout", { cookie: cookieFor("tok_u2"), body: { workflowId: cashWf } });
ok("self-purchase blocked", rc.statusCode === 409 && rc.json().error?.code === "self_purchase", `${rc.statusCode} ${rc.body}`);

// Creator cash earnings: all-time SUM independent of the 50-row history window.
await pg`INSERT INTO "user" (id, name, email, email_verified) VALUES ('U3','Seller3','s3@x.jp', true)`;
await pg`INSERT INTO session (id, token, expires_at, user_id) VALUES ('s3','tok_u3', now() + interval '1 day', 'U3')`;
const mkOrder = async (seller: string, price: number) => {
  const [o] = await pg`INSERT INTO studio_money_orders (buyer_id, workflow_id, seller_id, workflow_version, workflow_title_snapshot, seller_reference_snapshot, price_basis_version, price_minor, currency, currency_exponent, idempotency_key, status, expires_at)
    VALUES ('U1', ${cashWf}, ${seller}, 1, 't', 'r', 'v', ${price}, 'JPY', 0, ${randomUUID()}, 'paid', now() + interval '1 day') RETURNING id`;
  return o.id as string;
};
for (let i = 0; i < 60; i++) {
  await pg`INSERT INTO studio_creator_cash_ledger (creator_id, order_id, workflow_id, gross_minor, creator_tenths, operator_tenths, currency) VALUES ('U3', ${await mkOrder('U3', 10)}, ${cashWf}, 10, 8, 2, 'JPY')`;
}
// A stray row for another seller must not leak into U3's total (mixed sellers).
await pg`INSERT INTO studio_creator_cash_ledger (creator_id, order_id, workflow_id, gross_minor, creator_tenths, operator_tenths, currency) VALUES ('U2', ${await mkOrder('U2', 100)}, ${cashWf}, 100, 80, 20, 'JPY')`;
let re = await inject2("GET", "/api/studio/billing/creator/earnings", { cookie: cookieFor("tok_u3") });
ok("creator earnings: all-time SUM over ALL 60 rows (480), not 50-row window", re.statusCode === 200 && re.json().creator?.cashTenthsJpy === 480, `${re.statusCode} ${JSON.stringify(re.json().creator?.cashTenthsJpy)}`);
ok("creator earnings: history still capped at 50", re.json().creator?.cashEntries?.length === 50, `${re.json().creator?.cashEntries?.length}`);
re = await inject2("GET", "/api/studio/billing/creator/earnings", { cookie: cookieFor("tok_u2") });
ok("creator earnings: U2 total independent (12000 grant accrual + 80 stray)", re.json().creator?.cashTenthsJpy === 12080, `${JSON.stringify(re.json().creator?.cashTenthsJpy)}`);

await app2.close();
await pg.end();
console.log(`\n${pass} passed, ${failCount} failed`);
process.exit(failCount ? 1 : 0);
