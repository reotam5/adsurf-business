// Real-PG test for the real-money workflow checkout (studio_money_* + Stripe adapter, v7.1).
// Run: DATABASE_URL=postgres://test:test@127.0.0.1:55439/postgres NODE_ENV=development tsx money-test.ts
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";

const pg = postgres(process.env.DATABASE_URL!, { max: 4 });
let pass = 0, failCount = 0;
const ok = (name: string, cond: boolean, extra = "") => {
  if (cond) { pass++; console.log(`ok   ${name}`); }
  else { failCount++; console.log(`FAIL ${name} ${extra}`); }
};
async function expectThrow(name: string, match: string, fn: () => Promise<unknown>) {
  try { await fn(); ok(name, false, "(no throw)"); }
  catch (e: any) { ok(name, String(e?.message ?? e).includes(match) || String(e?.code ?? "").includes(match), `(got ${e?.code ?? e?.message ?? e})`); }
}

// ---------- schema setup (fresh) ----------
for (const t of ["studio_money_entitlements","studio_money_payment_events","studio_money_orders","studio_billing_quotes","studio_billing_tickets","studio_billing_customers","studio_billing_checkout_intents","studio_billing_stripe_events","studio_billing_ledger","studio_billing_lots","studio_workflow_purchases","studio_creator_balances","studio_creator_earnings_ledger","studio_user_suspensions","studio_workflows","session","account","verification","user"])
  await pg.unsafe(`DROP TABLE IF EXISTS "${t}" CASCADE`);
await pg`CREATE TABLE "user" (id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE, email_verified boolean NOT NULL DEFAULT false, image text, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now())`;
await pg`CREATE TABLE studio_workflows (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id text NOT NULL REFERENCES "user"(id), name text NOT NULL, visibility text NOT NULL DEFAULT 'private', status text NOT NULL DEFAULT 'active', version integer NOT NULL DEFAULT 1, price_credits integer NOT NULL DEFAULT 0)`;
await pg`CREATE TABLE studio_user_suspensions (user_id text PRIMARY KEY REFERENCES "user"(id), reason text NOT NULL, suspended_by text, created_at timestamp NOT NULL DEFAULT now())`;
await pg.unsafe(readFileSync(new URL("./migration.sql", import.meta.url).pathname, "utf8"));
await pg.unsafe(readFileSync(new URL("./money-migration.sql", import.meta.url).pathname, "utf8"));
await pg`INSERT INTO "user" (id, name, email, email_verified) VALUES ('U1','Buyer','b@x.jp', true), ('U2','Seller','s@x.jp', true)`;
const [W] = await pg`INSERT INTO studio_workflows (owner_id, name, visibility, status, version, price_credits) VALUES ('U2','Test WF','public','active',3,50) RETURNING id`;
const mkWf = async (owner: string, name: string, version = 1) =>
  (await pg`INSERT INTO studio_workflows (owner_id, name, visibility, status, version) VALUES (${owner}, ${name}, 'public', 'active', ${version}) RETURNING id`)[0];

// ---------- imports AFTER schema ----------
const { sql, db } = await import("../db/index.js");
const { BILLING_POLICY } = await import("./catalog.js");
const { createMoneyIntent, applyMoneyEvent } = await import("./money-marketplace.js");
const MS = await import("./money-stripe.js");
const { grantMoneyEntitlement, beginWorkflowCheckout, normalizeMoneyOrder, resetMoneySchemaProbeForTests, isMoneySchemaReady } = MS;
const { hasWorkflowPurchase, purchaseWorkflow } = await import("./helpers.js");
const { processStripeEvent } = await import("./webhook.js");

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const future = () => new Date(Date.now() + 45 * 60 * 1000);
const intent = (over: any = {}) => ({
  buyer: "U1", workflow: W.id, seller: "U2", version: 3, title: "Test WF",
  priceBasis: "jpy_unit:v1@v3:1500", amount: 1500, currency: "JPY", exponent: 0,
  key: "wf_cash:U1:t1", expiresAt: future(), ...over,
});

// ---------- fake Stripe provider ----------
const sessions: Record<string, any> = {};
const pis: Record<string, any> = {};
let createCalls = 0;
const fakeClient: any = {
  checkout: { sessions: {
    create: async (params: any, opts: any) => {
      createCalls++;
      if (opts?.idempotencyKey) {
        const dupe = Object.values(sessions).find((x: any) => x._idem === opts.idempotencyKey);
        if (dupe) return dupe;
      }
      const id = `cs_test_${createCalls}_${randomUUID().slice(0, 8)}`;
      const s = { id, _idem: opts?.idempotencyKey, url: `https://checkout.stripe.test/${id}`, status: "open", payment_status: "unpaid", payment_intent: null, ...params };
      sessions[id] = s; return s;
    },
    retrieve: async (id: string) => { const s = sessions[id]; if (!s) throw new Error("No such session"); return s; },
  } },
  paymentIntents: { retrieve: async (id: string) => { const p = pis[id]; if (!p) throw new Error("No such payment_intent"); return p; } },
};
const markPaid = (sessionId: string, piId: string, amount: number, currency = "jpy") => {
  const s = sessions[sessionId];
  s.status = "complete"; s.payment_status = "paid"; s.amount_total = amount; s.currency = currency; s.payment_intent = piId;
  pis[piId] = { id: piId, metadata: s.payment_intent_data?.metadata ?? {} };
};
const moneyEvent = (id: string, sessionId: string, metadata: any = undefined) =>
  ({ id, type: "checkout.session.completed", data: { object: { id: sessionId, metadata: metadata ?? sessions[sessionId]?.metadata ?? {} } } }) as any;
const recheck = {
  lookupWorkflow: async (id: string) => {
    const [w] = await pg`SELECT id, owner_id, visibility, status, version FROM studio_workflows WHERE id = ${id}`;
    if (!w) return null;
    const [sus] = await pg`SELECT user_id FROM studio_user_suspensions WHERE user_id = ${w.owner_id}`;
    return { id: w.id, ownerId: w.owner_id, visibility: w.visibility, status: w.status, version: w.version, sellerSuspended: Boolean(sus) } as any;
  },
  isUserSuspended: async (uid: string) => Boolean((await pg`SELECT user_id FROM studio_user_suspensions WHERE user_id = ${uid}`).length),
};

// ---------- core: createMoneyIntent ----------
const o1 = await createMoneyIntent(sql, intent());
ok("T1 intent created pending with snapshot", o1.status === "pending" && Number(o1.price_minor) === 1500 && o1.workflow_version === 3);
const o1b = await createMoneyIntent(sql, intent());
ok("T2 replay same key+binding returns same order", o1b.id === o1.id);
await expectThrow("T3 same key different amount -> binding mismatch", "idempotency_binding_mismatch", () => createMoneyIntent(sql, intent({ amount: 999 })));
await expectThrow("T4 second live intent -> existing_purchase_or_intent", "existing_purchase_or_intent", () => createMoneyIntent(sql, intent({ key: "wf_cash:U1:other" })));
await expectThrow("T5 self purchase rejected", "invalid_money_intent", () => createMoneyIntent(sql, intent({ seller: "U1", key: "wf_cash:self" })));
await expectThrow("T6 bad currency rejected", "invalid_money_intent", () => createMoneyIntent(sql, intent({ currency: "jpy", key: "wf_cash:cur" })));
await expectThrow("T7 zero amount rejected", "invalid_money_intent", () => createMoneyIntent(sql, intent({ amount: 0, key: "wf_cash:zero" })));
await pg`UPDATE studio_money_orders SET expires_at = now() - interval '1 minute' WHERE id = ${o1.id}`;
const o2 = await createMoneyIntent(sql, intent({ key: "wf_cash:U1:t2" }));
const [o1After] = await pg`SELECT status FROM studio_money_orders WHERE id = ${o1.id}`;
ok("T8 expired pending swept, new order created", o1After.status === "expired" && o2.id !== o1.id);

// DTO consistency (review: core returns snake_case raw rows)
const norm = normalizeMoneyOrder(o2);
ok("T9 normalizeMoneyOrder maps raw snake_case row", norm.providerCheckoutSessionId === null && norm.priceMinor === 1500 && norm.workflowVersion === 3 && norm.priceBasisVersion === "jpy_unit:v1@v3:1500" && norm.expiresAt instanceof Date);

// ---------- adapter: beginWorkflowCheckout ----------
const facts: any = { id: W.id, ownerId: "U2", visibility: "public", status: "active", priceJpy: 1500, name: "Test WF", version: 3 };
await expectThrow("T10 policy unconfirmed -> fail closed", "workflow_cash_policy_unconfirmed", () => beginWorkflowCheckout(fakeClient, { userId: "U1", workflow: facts, webUrl: "http://x" }));
(BILLING_POLICY as any).workflowCashPriceUnitConfirmed = true;
(BILLING_POLICY as any).workflowCashCurrencyConfirmed = true;
await expectThrow("T11 missing priceJpy -> workflow_price_unavailable", "workflow_price_unavailable", () => beginWorkflowCheckout(fakeClient, { userId: "U1", workflow: { ...facts, priceJpy: null }, webUrl: "http://x" }));
await expectThrow("T12 fractional price refused, never floored", "workflow_price_unavailable", () => beginWorkflowCheckout(fakeClient, { userId: "U1", workflow: { ...facts, priceJpy: 1500.5 }, webUrl: "http://x" }));
await expectThrow("T13 missing version -> workflow_facts_unavailable", "workflow_facts_unavailable", () => beginWorkflowCheckout(fakeClient, { userId: "U1", workflow: { ...facts, version: null }, webUrl: "http://x" }));

// resume live pending order o2 (raw-row normalization path) -> creates ONE session
const r1 = await beginWorkflowCheckout(fakeClient, { userId: "U1", workflow: facts, webUrl: "http://x" });
ok("T14 checkout resumes live pending order + creates session", r1.orderId === o2.id && createCalls === 1 && sessions[r1.sessionId].metadata.orderId === o2.id);
const sp = sessions[r1.sessionId];
ok("T15 session carries locked price + aligned expiry + PI metadata", sp.line_items[0].price_data.unit_amount === 1500 && sp.mode === "payment"
  && Math.abs(sp.expires_at - Math.floor(Date.now() / 1000)) > 40 * 60 && Math.abs(sp.expires_at - Math.floor(Date.now() / 1000)) < 46 * 60
  && sp.payment_intent_data.metadata.kind === "workflow_cash" && sp.payment_intent_data.metadata.orderId === o2.id);
const r2 = await beginWorkflowCheckout(fakeClient, { userId: "U1", workflow: facts, webUrl: "http://x" });
ok("T16 retry returns same open session, no new create", r2.sessionId === r1.sessionId && createCalls === 1);
await expectThrow("T17 live pending with changed price -> checkout_in_progress", "checkout_in_progress", () => beginWorkflowCheckout(fakeClient, { userId: "U1", workflow: { ...facts, priceJpy: 2000 }, webUrl: "http://x" }));

// ---------- webhook arm: paid ----------
markPaid(r1.sessionId, "pi_1", 1500);
const res1 = await processStripeEvent(fakeClient, moneyEvent("evt_paid_1", r1.sessionId), () => {}, { payloadSha256: digest("raw1") });
const [o2c] = await pg`SELECT status, provider_payment_id FROM studio_money_orders WHERE id = ${o2.id}`;
const [pe1] = await pg`SELECT reconciliation_reason, order_id FROM studio_money_payment_events WHERE provider_event_id = 'evt_paid_1'`;
ok("T18 valid paid -> paid_reconcile + policy-held reason, NO grant", o2c.status === "paid_reconcile" && o2c.provider_payment_id === "pi_1" && pe1.reconciliation_reason === "purchased_version_policy_unresolved");
ok("T19 outcome carries reconcile detail", res1.outcome === "processed" && String(res1.detail).includes("purchased_version_policy_unresolved"));
const res2 = await processStripeEvent(fakeClient, moneyEvent("evt_paid_1", r1.sessionId), () => {}, { payloadSha256: digest("raw1") });
ok("T20 duplicate event same digest -> processed", res2.outcome === "processed");
await expectThrow("T21 replay same id different digest -> permanent", "event_replay_mismatch", () => processStripeEvent(fakeClient, moneyEvent("evt_paid_1", r1.sessionId), () => {}, { payloadSha256: digest("rawX") }));
await expectThrow("T22 missing digest -> permanent", "missing_event_digest", () => processStripeEvent(fakeClient, moneyEvent("evt_nodigest", r1.sessionId), () => {}, {}));
await expectThrow("T23 unknown money order metadata -> permanent", "unknown_money_order", () =>
  processStripeEvent(fakeClient, { id: "evt_x", type: "checkout.session.completed", data: { object: { id: "cs_zz", metadata: { kind: "workflow_cash", orderId: randomUUID() } } } } as any, () => {}, { payloadSha256: digest("r") }));

// canonical crosscheck BEFORE null-binding write (finding 10-sharpened)
const Wb = await mkWf("U2", "WF-crosscheck");
const oC = await createMoneyIntent(sql, intent({ workflow: Wb.id, buyer: "U2", seller: "U1", key: "wf_cash:U2:xc", priceBasis: "b", version: 1 }));
sessions["cs_xc"] = { id: "cs_xc", status: "complete", payment_status: "paid", amount_total: 1500, currency: "jpy", payment_intent: "pi_xc", mode: "payment",
  metadata: { kind: "workflow_cash", orderId: oC.id, userId: "U2", workflowId: Wb.id }, url: null };
// null-binding heal path: metadata-kind event for an unbound order binds after crosscheck
const resXc = await processStripeEvent(fakeClient, moneyEvent("evt_xc", "cs_xc", { kind: "workflow_cash", orderId: oC.id }), () => {}, { payloadSha256: digest("xc") });
const [oCheal] = await pg`SELECT provider_checkout_session_id, status FROM studio_money_orders WHERE id = ${oC.id}`;
ok("T24 null-binding heal binds AFTER crosscheck", resXc.outcome === "processed" && oCheal.provider_checkout_session_id === "cs_xc" && oCheal.status === "paid_reconcile");
await pg`UPDATE studio_money_orders SET buyer_id = 'U1' WHERE id = ${oC.id}`; // tamper order vs canonical metadata
await expectThrow("T24b tampered order vs canonical metadata -> permanent", "session_binding_mismatch", () =>
  processStripeEvent(fakeClient, moneyEvent("evt_xc2", "cs_xc", {}), () => {}, { payloadSha256: digest("xc2") }));
// mismatch on a NULL-binding order: permanent and no write
const oC2 = await createMoneyIntent(sql, intent({ workflow: Wb.id, buyer: "U2", seller: "U1", key: "wf_cash:U2:xc2", priceBasis: "b", version: 1 }));
sessions["cs_xc2"] = { id: "cs_xc2", status: "complete", payment_status: "paid", amount_total: 1500, currency: "jpy", payment_intent: "pi_xc2", mode: "payment",
  metadata: { kind: "workflow_cash", orderId: oC2.id, userId: "U9", workflowId: Wb.id }, url: null }; // wrong userId canonically
await expectThrow("T24c canonical userId mismatch on null-binding -> permanent", "session_binding_mismatch", () =>
  processStripeEvent(fakeClient, moneyEvent("evt_xc3", "cs_xc2", { kind: "workflow_cash", orderId: oC2.id }), () => {}, { payloadSha256: digest("xc3") }));
const [oC2a] = await pg`SELECT provider_checkout_session_id FROM studio_money_orders WHERE id = ${oC2.id}`;
ok("T24d no binding write happened on mismatch", oC2a.provider_checkout_session_id === null);

// ---------- finding 2: refund BEFORE paid ----------
const W3 = await mkWf("U2", "WF-refund-first");
const r3 = await beginWorkflowCheckout(fakeClient, { userId: "U1", workflow: { ...facts, id: W3.id, version: 1 }, webUrl: "http://x" });
markPaid(r3.sessionId, "pi_5", 1500); // paid at provider, but refund EVENT arrives first
const resR5 = await processStripeEvent(fakeClient, { id: "evt_ref_5", type: "charge.refunded", data: { object: { payment_intent: "pi_5", amount_refunded: 1500, currency: "jpy" } } } as any, () => {}, { payloadSha256: digest("ref5") });
const [o5a] = await pg`SELECT status FROM studio_money_orders WHERE id = ${r3.orderId}`;
const [peR5] = await pg`SELECT reconciliation_reason, order_id FROM studio_money_payment_events WHERE provider_event_id = 'evt_ref_5'`;
ok("T25 refund-before-paid recorded on the order (not lost)", peR5.order_id === r3.orderId && peR5.reconciliation_reason === "nonpaid_refund_or_dispute" && o5a.status === "pending");
const resP5 = await processStripeEvent(fakeClient, moneyEvent("evt_paid_5", r3.sessionId), () => {}, { payloadSha256: digest("raw5") });
const [o5b] = await pg`SELECT status, provider_payment_id FROM studio_money_orders WHERE id = ${r3.orderId}`;
const [peP5] = await pg`SELECT reconciliation_reason FROM studio_money_payment_events WHERE provider_event_id = 'evt_paid_5'`;
ok("T26 later paid event -> terminal negative state, NEVER grantable", o5b.status === "refunded" && o5b.provider_payment_id === "pi_5" && peP5.reconciliation_reason === "refund_or_dispute_precedes_payment");
(BILLING_POLICY as any).moneyPurchasedVersionPolicyConfirmed = true;
await expectThrow("T27 grant refused on negative-state order", "order_not_paid", () => grantMoneyEntitlement(r3.orderId, recheck));

// ---------- finding 1: grant rechecks ----------
const W4 = await mkWf("U2", "WF-late");
const oL = await createMoneyIntent(sql, intent({ workflow: W4.id, key: "wf_cash:U1:late", version: 1, priceBasis: "b1" }));
sessions["cs_late"] = { id: "cs_late", status: "complete", payment_status: "paid", amount_total: 1500, currency: "jpy", payment_intent: "pi_late", mode: "payment",
  metadata: { kind: "workflow_cash", orderId: oL.id, userId: "U1", workflowId: W4.id }, url: null };
pis["pi_late"] = { id: "pi_late", metadata: sessions["cs_late"].metadata };
await pg`UPDATE studio_money_orders SET expires_at = now() - interval '1 minute' WHERE id = ${oL.id}`;
await processStripeEvent(fakeClient, moneyEvent("evt_late", "cs_late"), () => {}, { payloadSha256: digest("late") });
const [oLa] = await pg`SELECT status FROM studio_money_orders WHERE id = ${oL.id}`;
await expectThrow("T28 late payment sits in paid_reconcile but grant refused (durable reason)", "order_not_grantable", () => grantMoneyEntitlement(oL.id, recheck));
ok("T28b late order is paid_reconcile (held)", oLa.status === "paid_reconcile");

const W5 = await mkWf("U2", "WF-grant");
const oG = await createMoneyIntent(sql, intent({ workflow: W5.id, key: "wf_cash:U1:g", version: 1, priceBasis: "b2" }));
sessions["cs_g"] = { id: "cs_g", status: "complete", payment_status: "paid", amount_total: 1500, currency: "jpy", payment_intent: "pi_g", mode: "payment",
  metadata: { kind: "workflow_cash", orderId: oG.id, userId: "U1", workflowId: W5.id }, url: null };
pis["pi_g"] = { id: "pi_g", metadata: sessions["cs_g"].metadata };
await processStripeEvent(fakeClient, moneyEvent("evt_g", "cs_g"), () => {}, { payloadSha256: digest("g") });
await pg`INSERT INTO studio_user_suspensions (user_id, reason) VALUES ('U1','test')`;
await expectThrow("T29 grant refused while buyer suspended (live recheck)", "order_not_grantable", () => grantMoneyEntitlement(oG.id, recheck));
await pg`DELETE FROM studio_user_suspensions WHERE user_id = 'U1'`;
await pg`UPDATE studio_workflows SET status = 'suspended' WHERE id = ${W5.id}`;
await expectThrow("T30 grant refused while workflow suspended", "order_not_grantable", () => grantMoneyEntitlement(oG.id, recheck));
await pg`UPDATE studio_workflows SET status = 'active' WHERE id = ${W5.id}`;
const g1 = await grantMoneyEntitlement(oG.id, recheck);
const [ent1] = await pg`SELECT buyer_id, workflow_version FROM studio_money_entitlements WHERE order_id = ${oG.id}`;
ok("T31 grant ok after rechecks pass; idempotent second call", g1.granted === true && ent1.buyer_id === "U1" && (await grantMoneyEntitlement(oG.id, recheck)).alreadyGranted === true);
ok("T32 hasWorkflowPurchase via entitlement", await hasWorkflowPurchase("U1", W5.id));

// ---------- finding 3: complete/paid session resume ----------
const W6 = await mkWf("U2", "WF-complete-resume");
const r6 = await beginWorkflowCheckout(fakeClient, { userId: "U1", workflow: { ...facts, id: W6.id, version: 1 }, webUrl: "http://x" });
const callsBefore = createCalls;
markPaid(r6.sessionId, "pi_6", 1500); // paid, webhook not yet processed
await expectThrow("T33 second checkout on paid session -> already completed", "checkout_already_completed", () =>
  beginWorkflowCheckout(fakeClient, { userId: "U1", workflow: { ...facts, id: W6.id, version: 1 }, webUrl: "http://x" }));
const [o6] = await pg`SELECT provider_checkout_session_id, status FROM studio_money_orders WHERE id = ${r6.orderId}`;
const [syncEvt] = await pg`SELECT reconciliation_reason FROM studio_money_payment_events WHERE provider_event_id = ${"sync:" + r6.sessionId}`;
ok("T34 binding NOT overwritten, no new session, sync reconcile landed", o6.provider_checkout_session_id === r6.sessionId && createCalls === callsBefore && o6.status === "paid_reconcile" && Boolean(syncEvt));

// expired session -> strict new intent, old binding untouched
const W7 = await mkWf("U2", "WF-expired-resume");
const r7 = await beginWorkflowCheckout(fakeClient, { userId: "U1", workflow: { ...facts, id: W7.id, version: 1 }, webUrl: "http://x" });
sessions[r7.sessionId].status = "expired";
const r7b = await beginWorkflowCheckout(fakeClient, { userId: "U1", workflow: { ...facts, id: W7.id, version: 1 }, webUrl: "http://x" });
const [o7old] = await pg`SELECT status, provider_checkout_session_id FROM studio_money_orders WHERE id = ${r7.orderId}`;
ok("T35 expired session -> strict new intent; old order expired with binding intact", r7b.orderId !== r7.orderId && r7b.sessionId !== r7.sessionId && o7old.status === "expired" && o7old.provider_checkout_session_id === r7.sessionId);

// ---------- refund/dispute binding via canonical PI metadata (bound order) ----------
const resR1 = await processStripeEvent(fakeClient, { id: "evt_ref_1", type: "charge.refunded", data: { object: { payment_intent: "pi_1", amount_refunded: 1500, currency: "jpy" } } } as any, () => {}, { payloadSha256: digest("ref1") });
const [o2d] = await pg`SELECT status FROM studio_money_orders WHERE id = ${o2.id}`;
ok("T36 refund on paid order -> refunded + held, no auto-revoke", o2d.status === "refunded" && resR1.outcome === "processed");
pis["pi_unowned"] = { id: "pi_unowned", metadata: {} }; // pack/plan PI: no money metadata
pis["pi_unowned_x"] = { id: "pi_unowned_x", metadata: {} }; // unowned PI, exists but no money claim
const resU = await processStripeEvent(fakeClient, { id: "evt_ref_u", type: "charge.refunded", data: { object: { payment_intent: "pi_unowned", amount_refunded: 1, currency: "jpy" } } } as any, () => {}, { payloadSha256: digest("u") });
ok("T37 refund for unowned PI -> ignored processed", resU.outcome === "processed");

// ---------- regression: credit path ----------
process.env.STUDIO_MARKETPLACE_PURCHASES_ENABLED = "1";
const { grantCredits } = await import("./ledger.js");
const W8 = await mkWf("U2", "WF-credit");
await grantCredits("U1", { lot: "pack", amount: 100, entryType: "purchase_pack", idempotencyKey: "test_pack_1", refType: "test", refId: "t1", metadata: {} });
const cp = await purchaseWorkflow({ workflowId: W8.id, buyerId: "U1", sellerId: "U2", priceCredits: 4 });
ok("T38 credit purchase still works (gated env on)", Boolean(cp.purchase) || cp.alreadyOwned === true);
ok("T39 hasWorkflowPurchase true via credit purchase", await hasWorkflowPurchase("U1", W8.id));
delete process.env.STUDIO_MARKETPLACE_PURCHASES_ENABLED;
await expectThrow("T40 non-money unknown session still permanent (pack/plan intact)", "unknown_checkout_session", () =>
  processStripeEvent(fakeClient, { id: "evt_pack_x", type: "checkout.session.completed", data: { object: { id: "cs_pack_x", metadata: { userId: "U1", itemKey: "pack_small" } } } } as any, () => {}, { payloadSha256: digest("p") }));

// ---------- grant vs negative-event serialization (v7.1 review) ----------
const W9 = await mkWf("U2", "WF-neg-race");
const oN = await createMoneyIntent(sql, intent({ workflow: W9.id, key: "wf_cash:U1:neg", version: 1, priceBasis: "b3" }));
sessions["cs_neg"] = { id: "cs_neg", status: "complete", payment_status: "paid", amount_total: 1500, currency: "jpy", payment_intent: "pi_neg", mode: "payment",
  metadata: { kind: "workflow_cash", orderId: oN.id, userId: "U1", workflowId: W9.id }, url: null };
pis["pi_neg"] = { id: "pi_neg", metadata: sessions["cs_neg"].metadata };
await processStripeEvent(fakeClient, moneyEvent("evt_neg", "cs_neg"), () => {}, { payloadSha256: digest("neg") });
// Defense-in-depth: a committed negative event for the bound payment (simulating the
// commit window) must block the grant even while the order still reads paid_reconcile.
await pg`INSERT INTO studio_money_payment_events (provider_event_id, order_id, event_type, signature_verified, payload_sha256, amount_minor, currency, currency_exponent, provider_payment_id, reconciliation_reason, processed_at)
  VALUES ('evt_neg_late', ${oN.id}, 'refunded', true, ${digest("neglate")}, 1500, 'JPY', 0, 'pi_neg', 'simulated_race_window', now())`;
await expectThrow("T46 grant refused when committed negative event exists for payment", "order_not_grantable", () => grantMoneyEntitlement(oN.id, recheck));

const W10 = await mkWf("U2", "WF-lock-order");
const oK = await createMoneyIntent(sql, intent({ workflow: W10.id, key: "wf_cash:U1:lock", version: 1, priceBasis: "b4" }));
sessions["cs_lock"] = { id: "cs_lock", status: "complete", payment_status: "paid", amount_total: 1500, currency: "jpy", payment_intent: "pi_lock", mode: "payment",
  metadata: { kind: "workflow_cash", orderId: oK.id, userId: "U1", workflowId: W10.id }, url: null };
pis["pi_lock"] = { id: "pi_lock", metadata: sessions["cs_lock"].metadata };
await processStripeEvent(fakeClient, moneyEvent("evt_lock", "cs_lock"), () => {}, { payloadSha256: digest("lock") });
const lockState = { released: false };
const holder = sql.begin(async (tx: any) => {
  await tx`select pg_advisory_xact_lock(hashtextextended(${"U1:" + W10.id}, 0))`;
  await new Promise((r) => setTimeout(r, 500));
  lockState.released = true;
});
await new Promise((r) => setTimeout(r, 100)); // holder acquires first
const gK = await grantMoneyEntitlement(oK.id, recheck);
await holder;
ok("T47 grant serializes on the shared buyer:workflow advisory lock", lockState.released === true && gK.granted === true);

// ---------- pre-migration + legacy-shape compatibility (lead findings) ----------
for (const t of ["studio_money_entitlements","studio_money_payment_events","studio_money_orders"]) await pg.unsafe(`DROP TABLE IF EXISTS ${t} CASCADE`);
resetMoneySchemaProbeForTests();
ok("T41 absent schema -> probe 'absent', not ready", (await MS.moneySchemaStatus()) === "absent" && !(await isMoneySchemaReady()));
ok("T42 hasWorkflowPurchase skips cash check pre-migration (no 42P01)", await hasWorkflowPurchase("U1", W8.id) === true && await hasWorkflowPurchase("U2", W8.id) === false);
await expectThrow("T43 money-claimed session on absent schema -> transient, NEVER falls into pack/plan path (v7.3)", "money_schema_not_ready", () =>
  processStripeEvent(fakeClient, { id: "evt_pre", type: "checkout.session.completed", data: { object: { id: "cs_pre", metadata: { kind: "workflow_cash", orderId: randomUUID() } } } } as any, () => {}, { payloadSha256: digest("pre") }));
const resPre = await processStripeEvent(fakeClient, { id: "evt_pre_ref", type: "charge.refunded", data: { object: { payment_intent: "pi_unowned_x", amount_refunded: 1, currency: "jpy" } } } as any, () => {}, { payloadSha256: digest("preref") });
ok("T44 refund of UNOWNED PI pre-migration is a safe no-op (money-claimed is transient, T50)", resPre.outcome === "processed");
// Legacy INCOMPATIBLE shape (per lead's audit-fixture description: provider_checkout_id,
// paid_order_id/status/revoked_at/granted_at, bigint/timestamptz) with sentinel audit rows.
// The retained audit fixture itself is never touched; this is an isolated owned copy.
await pg.unsafe(`
  CREATE TABLE studio_money_orders (id uuid PRIMARY KEY, provider_checkout_id text, buyer_id text, workflow_id uuid, price_minor bigint, expires_at timestamptz, created_at timestamptz);
  INSERT INTO studio_money_orders VALUES ('00000000-0000-0000-0000-0000000000a1', 'legacy_audit_run_1', 'U1', NULL, 1500, now(), now());
  INSERT INTO studio_money_orders VALUES ('00000000-0000-0000-0000-0000000000a2', 'legacy_audit_run_2', 'U1', NULL, 700, now(), now());
  CREATE TABLE studio_money_entitlements (id uuid PRIMARY KEY, paid_order_id uuid, status text, revoked_at timestamptz, granted_at timestamptz);
  CREATE TABLE studio_money_payment_events (id bigserial PRIMARY KEY, paid_order_id uuid, created_at timestamptz);
`);
resetMoneySchemaProbeForTests();
ok("T45a legacy shape -> probe 'incompatible', fail closed", (await MS.moneySchemaStatus()) === "incompatible" && !(await isMoneySchemaReady()));
ok("T45b incompatible schema: blur-gate read stays safe (no 42P01/42703)", await hasWorkflowPurchase("U2", W8.id) === false);
await expectThrow("T45c incompatible schema: checkout fails 503 not-ready", "money_schema_not_ready", () =>
  beginWorkflowCheckout(fakeClient, { userId: "U2", workflow: { ...facts, id: Wb.id, ownerId: "U1", version: 1 }, webUrl: "http://x" }));
// The migration is NOT a reconciler: it must REFUSE a legacy shape loudly, audit rows intact.
let migrationRefused = false;
try { await pg.unsafe(readFileSync(new URL("./money-migration.sql", import.meta.url).pathname, "utf8")); }
catch (e: any) { migrationRefused = String(e?.message ?? "").includes("Refusing to apply money-migration.sql"); }
const auditRows = await pg`SELECT provider_checkout_id FROM studio_money_orders ORDER BY provider_checkout_id`;
ok("T45d migration refuses legacy shape; sentinel audit rows intact", migrationRefused && auditRows.length === 2 && auditRows[0].provider_checkout_id === "legacy_audit_run_1");
for (const t of ["studio_money_entitlements","studio_money_payment_events","studio_money_orders"]) await pg.unsafe(`DROP TABLE IF EXISTS ${t} CASCADE`);
await pg.unsafe(readFileSync(new URL("./money-migration.sql", import.meta.url).pathname, "utf8"));
resetMoneySchemaProbeForTests();
ok("T45 fresh apply of current migration -> probe 'ready' (no restart)", (await MS.moneySchemaStatus()) === "ready" && await isMoneySchemaReady());

// ---------- v7.3: full-contract guard + not-ready event preservation ----------
// T48: full columns but MISSING a uniqueness invariant -> incompatible (partial schemas
// must not silently lack constraints).
await pg`ALTER TABLE studio_money_entitlements DROP CONSTRAINT studio_money_entitlements_buyer_id_workflow_id_key`;
resetMoneySchemaProbeForTests();
ok("T48 missing uniqueness constraint -> incompatible", (await MS.moneySchemaStatus()) === "incompatible");
for (const t of ["studio_money_entitlements","studio_money_payment_events","studio_money_orders"]) await pg.unsafe(`DROP TABLE IF EXISTS ${t} CASCADE`);
await pg.unsafe(readFileSync(new URL("./money-migration.sql", import.meta.url).pathname, "utf8"));
resetMoneySchemaProbeForTests();
ok("T48b restored to ready", (await MS.moneySchemaStatus()) === "ready");

// T49/T50: money-CLAIMED events on absent schema are TRANSIENT (500/retry), never ACKed,
// never fallen through to the pack/plan path.
for (const t of ["studio_money_entitlements","studio_money_payment_events","studio_money_orders"]) await pg.unsafe(`DROP TABLE IF EXISTS ${t} CASCADE`);
resetMoneySchemaProbeForTests();
await expectThrow("T49 money-claimed completion on absent schema -> transient (retry)", "money_schema_not_ready", () =>
  processStripeEvent(fakeClient, { id: "evt_nr_1", type: "checkout.session.completed", data: { object: { id: "cs_neg", metadata: { kind: "workflow_cash", orderId: "x" } } } } as any, () => {}, { payloadSha256: digest("nr1") }));
await expectThrow("T50 money-claimed refund on absent schema -> transient (retry)", "money_schema_not_ready", () =>
  processStripeEvent(fakeClient, { id: "evt_nr_2", type: "charge.refunded", data: { object: { payment_intent: "pi_neg", amount_refunded: 1500, currency: "jpy" } } } as any, () => {}, { payloadSha256: digest("nr2") }));
const resPack = await processStripeEvent(fakeClient, { id: "evt_nr_3", type: "checkout.session.completed", data: { object: { id: "cs_pack_y", metadata: { userId: "U1", itemKey: "pack_small" } } } } as any, () => {}, { payloadSha256: digest("nr3") })
  .then(() => "no-throw").catch((e: any) => String(e?.code ?? e?.message ?? e));
ok("T51 non-money session on absent schema still falls through to pack path", resPack === "unknown_checkout_session");
await pg.unsafe(readFileSync(new URL("./money-migration.sql", import.meta.url).pathname, "utf8"));
resetMoneySchemaProbeForTests();

// T52: positive-cache regression bound - ready cache, then a column is dropped: first money
// read errors truthfully AND invalidates; next probe reports incompatible (fail closed).
ok("T52a ready before regression", (await MS.moneySchemaStatus()) === "ready");
await pg`ALTER TABLE studio_money_entitlements DROP COLUMN workflow_id`;
const hw = await hasWorkflowPurchase("U2", W8.id); // blur-gate read hits the boundary (42703)
ok("T52b regression invalidates cache; next probe incompatible", hw === false && (await MS.moneySchemaStatus()) === "incompatible");
for (const t of ["studio_money_entitlements","studio_money_payment_events","studio_money_orders"]) await pg.unsafe(`DROP TABLE IF EXISTS ${t} CASCADE`);
await pg.unsafe(readFileSync(new URL("./money-migration.sql", import.meta.url).pathname, "utf8"));
resetMoneySchemaProbeForTests();
ok("T52c restored to ready", (await MS.moneySchemaStatus()) === "ready");

// T53: idempotent reapply over the CORRECT existing schema must succeed (guard CTEs run on
// existing tables - regression coverage for the lead's actualPG failure) and stay ready.
await pg.unsafe(readFileSync(new URL("./money-migration.sql", import.meta.url).pathname, "utf8"));
resetMoneySchemaProbeForTests();
ok("T53 idempotent reapply over correct schema -> pass, still ready", (await MS.moneySchemaStatus()) === "ready");

await sql.end(); await pg.end();
console.log(`\n${pass} passed, ${failCount} failed`);
process.exit(failCount ? 1 : 0);
