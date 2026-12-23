// LOCAL CLONE VERIFICATION ONLY - deterministic capture mock for the Stripe
// client. Returned by getTestStripe() ONLY when BOTH:
//   1. STUDIO_STRIPE_MOCK_LOCAL=1 (explicit local opt-in), AND
//   2. NODE_ENV === "development" (hard environment gate in stripe.ts).
// While active NO Stripe network call exists: every method is in-process.
// Deterministic: every id/secret/url derives from sha256 of the idempotency
// key (or canonical params), so paired clones produce byte-identical objects.
// Capture: every mutation AND every control action is appended to an
// in-process log; the clone-gated route (STUDIO_MCP_CLONE, loopback+token)
// exposes it so the acceptance driver can bind returned session/refund/
// account ids to actual mock receipts. Control actions (complete a session,
// seed a payment intent) are capture-logged too - no silent state.
import { createHash } from "node:crypto";
import { BillingError } from "./errors.js";

const MOCK_ORIGIN = (process.env.STUDIO_STRIPE_MOCK_ORIGIN ?? "https://checkout.mock.local").replace(/\/+$/, "");
const FIXED_CREATED = 1767225600; // 2026-01-01T00:00:00Z - deterministic, no wall clock

const hash = (s: string, n = 24) => createHash("sha256").update(`stripe-mock:${s}`).digest("hex").slice(0, n);

const stableJson = (v: unknown): string => {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  return `{${Object.keys(v as Record<string, unknown>)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`)
    .join(",")}}`;
};

type CaptureEntry = {
  seq: number;
  kind: string;
  op: string;
  id: string;
  key: string | null;
  object: Record<string, unknown>;
};

const CAPTURE: CaptureEntry[] = [];
const OBJECTS = new Map<string, Record<string, unknown>>(); // id -> latest object state
const IDKIND = new Map<string, string>(); // id -> entity kind (getObj never crosses kinds)
const IDEMPOTENT = new Map<string, { paramsHash: string; capture: CaptureEntry }>(); // "kind:create:key" -> params hash

const record = (kind: string, op: string, id: string, key: string | null, object: Record<string, unknown>) => {
  OBJECTS.set(id, object);
  IDKIND.set(id, kind);
  CAPTURE.push({ seq: CAPTURE.length + 1, kind, op, id, key, object: JSON.parse(JSON.stringify(object)) });
  return object;
};

const KIND_ALIAS: Record<string, string> = { "checkout.session": "session" };

const getObj = (id: string, kind: string): Record<string, unknown> => {
  const o = OBJECTS.get(id);
  if (!o || IDKIND.get(id) !== (KIND_ALIAS[kind] ?? kind)) {
    const err = new Error(`No such ${kind}: ${id}`) as Error & { type?: string };
    err.type = "StripeInvalidRequestError";
    throw err;
  }

  return o;
};

// Stripe semantics: replaying a key with the SAME params returns the prior
// object; the SAME key with DIFFERENT params is an idempotency CONFLICT.
const idempotentReplay = (kind: string, key: string, params: unknown): Record<string, unknown> | null => {
  const hit = IDEMPOTENT.get(`${kind}:create:${key}`);
  if (!hit) return null;
  if (hit.paramsHash !== stableJson(params)) {
    const err = new Error(
      `Keys for idempotent requests can only be used with the same parameters they were first used with.`,
    ) as Error & { type?: string };
    err.type = "StripeIdempotencyError";
    throw err;
  }

  return JSON.parse(JSON.stringify(OBJECTS.get(hit.capture.id)));
};

const idempotentRemember = (kind: string, key: string, params: unknown, captureId: string) => {
  const entry = CAPTURE.find((c) => c.id === captureId);
  if (entry) IDEMPOTENT.set(`${kind}:create:${key}`, { paramsHash: stableJson(params), capture: entry });
};

// ---------- customers ----------
const customers = {
  create: async (params: { email?: string; metadata?: Record<string, string> }, opts?: { idempotencyKey?: string }) => {
    const key = opts?.idempotencyKey ?? `params:${stableJson(params)}`;
    const id = `cus_mock_${hash(`customer:${key}`, 16)}`;
    const replayed = idempotentReplay("customer", key, params);
    if (replayed) return replayed;
    const created = record("customer", "create", id, key, {
      id,
      object: "customer",
      created: FIXED_CREATED,
      email: params.email ?? null,
      metadata: params.metadata ?? {},
      invoice_settings: { default_payment_method: null },
      livemode: false,
    });
    idempotentRemember("customer", key, params, id);
    return created;
  },
  retrieve: async (id: string) => {
    if (OBJECTS.has(id) && IDKIND.get(id) === "customer") return JSON.parse(JSON.stringify(OBJECTS.get(id)));
    if (OBJECTS.has(id)) {
      // Existing id of a DIFFERENT kind: refuse, never overwrite.
      const err = new Error(`No such customer: ${id}`) as Error & { type?: string };
      err.type = "StripeInvalidRequestError";
      throw err;
    }

    // Fixture-seeded customers (deterministic fixture ids) materialize with a
    // saved mock payment method; any other id is REFUSED (never invented).
    if (id.startsWith("cus_mock_") || id.startsWith("stripe_cus_fixture_")) {
      return record("customer", "materialize", id, null, {
        id,
        object: "customer",
        created: FIXED_CREATED,
        email: null,
        metadata: {},
        invoice_settings: { default_payment_method: "pm_mock_local" },
        livemode: false,
      });
    }

    throw new BillingError("stripe_mock_refused", "Mock customer required", 503);
  },
  update: async (id: string, params: Record<string, unknown>, opts?: { idempotencyKey?: string }) => {
    const cur = await customers.retrieve(id);
    return record("customer", "update", id, opts?.idempotencyKey ?? null, { ...cur, ...params, id });
  },
};

const paymentMethods = {
  list: async () => ({
    object: "list",
    data: [{ id: "pm_mock_local", object: "payment_method", type: "card" }],
    has_more: false,
  }),
};

// ---------- payment intents ----------
const piFromParams = (
  params: {
    amount: number;
    currency: string;
    customer?: string;
    payment_method?: string;
    metadata?: Record<string, string>;
  },
  key: string,
) => {
  const id = `pi_mock_${hash(`pi:${key}`, 16)}`;
  return {
    id,
    object: "payment_intent",
    created: FIXED_CREATED,
    status: "succeeded",
    amount: Number(params.amount),
    currency: String(params.currency).toLowerCase(),
    customer: params.customer ?? null,
    payment_method: params.payment_method ?? null,
    metadata: params.metadata ?? {},
    livemode: false,
  };
};

const paymentIntents = {
  create: async (
    params: {
      amount: number;
      currency: string;
      customer?: string;
      payment_method?: string;
      metadata?: Record<string, string>;
    },
    opts?: { idempotencyKey?: string },
  ) => {
    const key = opts?.idempotencyKey ?? `params:${stableJson(params)}`;
    const replayed = idempotentReplay("payment_intent", key, params);
    if (replayed) return replayed;
    if (params.metadata && JSON.stringify(params.metadata).includes("[mock-declined]")) {
      const id = `pi_mock_${hash(`pi:${key}`, 16)}`;
      const err = new Error("Your card was declined.") as Error & {
        code?: string;
        raw?: { code: string; payment_intent: { id: string } };
      };
      err.code = "card_declined";
      err.raw = { code: "card_declined", payment_intent: { id } };
      record("payment_intent", "declined", id, key, {
        id,
        object: "payment_intent",
        status: "requires_payment_method",
      });
      throw err;
    }

    const pi = piFromParams(params, key);
    const created = record("payment_intent", "create", pi.id, key, pi);
    idempotentRemember("payment_intent", key, params, pi.id);
    return created;
  },
  retrieve: async (id: string) => JSON.parse(JSON.stringify(getObj(id, "payment_intent"))),
};

// ---------- checkout sessions ----------
type LineItem = {
  price?: string;
  price_data?: { currency: string; unit_amount: number; product_data?: { name?: string } };
  quantity?: number;
};

// Explicit env price map ONLY: price-id line items resolve to declared
// amounts; an unknown price id throws like the real API. No invented amounts.
const PRICE_MAP: Record<string, { unit_amount: number; currency: string }> = (() => {
  const raw = process.env.STUDIO_STRIPE_MOCK_PRICES ?? "{}";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BillingError("stripe_mock_refused", "STUDIO_STRIPE_MOCK_PRICES is not valid JSON - fail closed", 500);
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BillingError("stripe_mock_refused", "STUDIO_STRIPE_MOCK_PRICES must be an object map - fail closed", 500);
  }

  for (const [priceId, v] of Object.entries(parsed as Record<string, unknown>)) {
    const e = v as { unit_amount?: unknown; currency?: unknown };
    if (
      !e ||
      typeof e !== "object" ||
      !Number.isInteger(e.unit_amount) ||
      (e.unit_amount as number) < 0 ||
      typeof e.currency !== "string" ||
      !/^[a-zA-Z]{3}$/.test(e.currency)
    ) {
      throw new BillingError(
        "stripe_mock_refused",
        `STUDIO_STRIPE_MOCK_PRICES['${priceId}'] needs integer unit_amount >= 0 and a 3-letter currency - fail closed`,
        500,
      );
    }
  }

  return parsed as Record<string, { unit_amount: number; currency: string }>;
})();

const resolveLineItem = (
  li: LineItem,
): { unit_amount: number; currency: string; name: string | null; priceId: string | null } => {
  if (li.price_data)
    return {
      unit_amount: Number(li.price_data.unit_amount),
      currency: li.price_data.currency.toLowerCase(),
      name: li.price_data.product_data?.name ?? null,
      priceId: null,
    };
  if (li.price) {
    const p = PRICE_MAP[li.price];
    if (!p) {
      const err = new Error(`No such price: '${li.price}'`) as Error & { type?: string };
      err.type = "StripeInvalidRequestError";
      throw err;
    }

    return {
      unit_amount: Number(p.unit_amount),
      currency: String(p.currency).toLowerCase(),
      name: null,
      priceId: li.price,
    };
  }

  return { unit_amount: 0, currency: "jpy", name: null, priceId: null };
};

const sessionFromParams = (params: Record<string, unknown>, key: string) => {
  const id = `cs_test_mock${hash(`session:${key}`, 16)}`;
  const items = (params.line_items as LineItem[] | undefined) ?? [];
  const resolved = items.map(resolveLineItem);
  const amountTotal = resolved.reduce((s, r, i) => s + r.unit_amount * Number(items[i].quantity ?? 1), 0);
  const currency = (resolved[0]?.currency ?? (params.currency as string | undefined) ?? "jpy").toLowerCase();
  const embedded = params.ui_mode === "embedded";
  const token = hash(`session-token:${id}`, 24);
  // Subscription-mode sessions carry a deterministic subscription object.
  let subId: string | null = null;
  if (params.mode === "subscription") subId = `sub_mock_${hash(`sub:${id}`, 16)}`;
  const piId = params.mode === "payment" ? `pi_mock_${hash(`pi:session:${id}`, 16)}` : null;
  const sess: Record<string, unknown> = {
    id,
    object: "checkout.session",
    created: FIXED_CREATED,
    livemode: false,
    mode: params.mode ?? "payment",
    ui_mode: params.ui_mode ?? "hosted",
    status: "open",
    payment_status: "unpaid",
    url: embedded ? null : `${MOCK_ORIGIN}/pay/${token}`,
    client_secret: embedded ? `sec_mock_${hash(`secret:${id}`, 24)}` : null,
    customer: params.customer ?? null,
    currency,
    amount_total: params.mode === "payment" ? amountTotal : null,
    metadata: params.metadata ?? {},
    expires_at: params.expires_at ?? null,
    payment_intent: piId,
    subscription: subId,
    success_url: params.success_url ?? null,
    cancel_url: params.cancel_url ?? null,
    return_url: params.return_url ?? null,
  };
  const capturedItems = resolved.map((r, i) => ({
    id: `li_mock_${hash(`li:${id}:${i}`, 12)}`,
    object: "item",
    amount_subtotal: r.unit_amount * Number(items[i].quantity ?? 1),
    amount_tax: 0,
    amount_discount: 0,
    amount_total: r.unit_amount * Number(items[i].quantity ?? 1),
    currency: r.currency,
    quantity: Number(items[i].quantity ?? 1),
    price: { id: r.priceId, unit_amount: r.unit_amount, currency: r.currency, product: r.name },
  }));
  if (subId) {
    record("subscription", "create", subId, `session:${id}`, {
      id: subId,
      object: "subscription",
      created: FIXED_CREATED,
      status: "incomplete",
      cancel_at_period_end: false,
      customer: params.customer ?? null,
      current_period_end: FIXED_CREATED + 30 * 86400,
      items: { object: "list", data: [], has_more: false },
      livemode: false,
    });
  }

  // The capture record embeds the resolved line items (diagnostic record, not
  // a Stripe response shape) so receipt checks can bind price/amount/currency.
  record("session", "create", id, key, { ...sess, line_items_resolved: JSON.parse(JSON.stringify(capturedItems)) });
  OBJECTS.set(id, sess); // retrievable session stays Stripe-shaped; items live on the capture record + listLineItems
  OBJECTS.set(`lineitems:${id}`, { object: "list", data: JSON.parse(JSON.stringify(capturedItems)), has_more: false });
  if (piId) {
    record("payment_intent", "create", piId, `session:${id}`, {
      id: piId,
      object: "payment_intent",
      created: FIXED_CREATED,
      status: "requires_payment_method",
      amount: amountTotal,
      amount_received: 0,
      currency,
      customer: params.customer ?? null,
      payment_method: null,
      metadata: (params.payment_intent_data as { metadata?: Record<string, string> } | undefined)?.metadata ?? {},
      livemode: false,
    });
  }

  return sess;
};

const sessions = {
  create: async (params: Record<string, unknown>, opts?: { idempotencyKey?: string }) => {
    const key = opts?.idempotencyKey ?? `params:${stableJson(params)}`;
    const replayed = idempotentReplay("session", key, params);
    if (replayed) return replayed;
    const sess = sessionFromParams(params, key);
    idempotentRemember("session", key, params, String(sess.id));
    return JSON.parse(JSON.stringify(sess));
  },
  list: async (params?: { payment_intent?: string; limit?: number }) => {
    const all = [...OBJECTS.values()].filter(
      (o: any) =>
        o?.object === "checkout.session" && (!params?.payment_intent || o.payment_intent === params.payment_intent),
    );
    return JSON.parse(JSON.stringify({ object: "list", data: all.slice(0, params?.limit ?? 10), has_more: false }));
  },
  retrieve: async (id: string, opts?: { expand?: string[] }) => {
    const sess = JSON.parse(JSON.stringify(getObj(id, "checkout.session")));
    if (opts?.expand?.includes("payment_intent") && typeof sess.payment_intent === "string") {
      sess.payment_intent = JSON.parse(JSON.stringify(getObj(sess.payment_intent, "payment_intent")));
    }

    return sess;
  },
  listLineItems: async (id: string, _opts?: { limit?: number }) => {
    getObj(id, "checkout.session"); // unknown session refuses
    return JSON.parse(JSON.stringify(OBJECTS.get(`lineitems:${id}`)));
  },
  expire: async (id: string) => {
    const sess = getObj(id, "checkout.session") as { status: string };
    if (sess.status === "expired") return JSON.parse(JSON.stringify(sess));
    if (sess.status !== "open") {
      const err = new Error(`Cannot expire session in status ${sess.status}`) as Error & { type?: string };
      err.type = "StripeInvalidRequestError";
      throw err;
    }

    return record("session", "expire", id, null, { ...sess, status: "expired" });
  },
};

// ---------- prices (lookup-key resolution for findTestPriceId) ----------
// Deterministic catalog seam: lookup key `studio_<itemKey>` resolves to price
// id `price_mock_<lookupKey>`, listed ONLY when that id is present in the
// STUDIO_STRIPE_MOCK_PRICES registry (loaded + validated above). An unknown
// lookup key returns an empty list, so findTestPriceId fails closed with
// stripe_catalog_not_seeded - the honest unseeded-catalog failure, never a
// synthesized price. Amounts/currencies are never invented here: the registry
// is the single source and the executor must seed it from the real catalog.
const prices = {
  list: async (params: { lookup_keys?: string[]; active?: boolean; limit?: number }) => {
    const keys = params?.lookup_keys ?? [];
    const data = keys
      .map((k) => ({ key: k, id: `price_mock_${k}` }))
      .filter(({ id }) => PRICE_MAP[id])
      .map(({ key, id }) => ({
        id,
        object: "price",
        active: true,
        livemode: false,
        lookup_key: key,
        currency: String(PRICE_MAP[id].currency).toLowerCase(),
        unit_amount: Number(PRICE_MAP[id].unit_amount),
      }));
    return { object: "list", data, has_more: false };
  },
};

// ---------- refunds ----------
const refunds = {
  create: async (params: { payment_intent: string; amount?: number }, opts?: { idempotencyKey?: string }) => {
    const key = opts?.idempotencyKey ?? `params:${stableJson(params)}`;
    const replayed = idempotentReplay("refund", key, params);
    if (replayed) return replayed;
    const pi = getObj(params.payment_intent, "payment_intent") as {
      id: string;
      amount: number;
      currency: string;
      status: string;
    };
    if (pi.status !== "succeeded") {
      const err = new Error(`PaymentIntent ${pi.id} has not succeeded`) as Error & { type?: string };
      err.type = "StripeInvalidRequestError";
      throw err;
    }

    const prior = CAPTURE.filter(
      (c) =>
        c.kind === "refund" &&
        c.op === "create" &&
        (OBJECTS.get(c.id) as { payment_intent: string }).payment_intent === pi.id,
    );
    if (prior.length) {
      // Idempotent full-refund collapse: the charge is already refunded.
      throw new Error(`Charge ${pi.id} has already been refunded.`);
    }

    const id = `re_mock_${hash(`refund:${key}`, 16)}`;
    const status = key.includes("[mock-pending]") ? "pending" : "succeeded";
    const created = record("refund", "create", id, key, {
      id,
      object: "refund",
      created: FIXED_CREATED,
      status,
      amount: Number(params.amount ?? pi.amount),
      currency: pi.currency,
      payment_intent: pi.id,
      livemode: false,
    });
    idempotentRemember("refund", key, params, id);
    return created;
  },
  retrieve: async (id: string) => JSON.parse(JSON.stringify(getObj(id, "refund"))),
  list: async (params: { payment_intent: string; limit?: number }) => ({
    object: "list",
    data: CAPTURE.filter(
      (c) =>
        c.kind === "refund" &&
        (OBJECTS.get(c.id) as { payment_intent: string }).payment_intent === params.payment_intent,
    ).map((c) => JSON.parse(JSON.stringify(OBJECTS.get(c.id)))),
    has_more: false,
  }),
};

// ---------- subscriptions: minimal deterministic surface ----------
const subscriptions = {
  retrieve: async (id: string) => {
    if (OBJECTS.has(id) && IDKIND.get(id) === "subscription") return JSON.parse(JSON.stringify(OBJECTS.get(id)));
    if (OBJECTS.has(id)) {
      // Existing id of a DIFFERENT kind: refuse, never overwrite.
      const err = new Error(`No such subscription: '${id}'`) as Error & { type?: string };
      err.type = "StripeInvalidRequestError";
      throw err;
    }

    // Fixture/deterministic subscription ids materialize; anything else refuses.
    if (id.startsWith("sub_mock_") || id.startsWith("sub_fixture_") || id.startsWith("stripe_sub_fixture_")) {
      return record("subscription", "materialize", id, null, {
        id,
        object: "subscription",
        created: FIXED_CREATED,
        status: "active",
        cancel_at_period_end: false,
        customer: null,
        current_period_end: FIXED_CREATED + 30 * 86400,
        items: { object: "list", data: [], has_more: false },
        livemode: false,
      });
    }

    const err = new Error(`No such subscription: '${id}'`) as Error & { type?: string };
    err.type = "StripeInvalidRequestError";
    throw err;
  },
  update: async (id: string, params: Record<string, unknown>) => {
    const cur = await subscriptions.retrieve(id);
    return record("subscription", "update", id, null, { ...cur, ...params, id });
  },
};

// ---------- connect: deterministic local seam (clone-only) ----------
// The app's onboarding path creates recipient accounts through Accounts v2
// (stripe.ts createConnectRecipientAccountV2); under the mock gate that
// module delegates HERE - no api.stripe.com fetch exists in a clone.
// accounts.retrieve is REGISTRY-BACKED: known mock accounts return their
// registered state; unknown ids fail closed (never an invented account).
// v1 accounts.create stays REFUSED - the app uses the v2 path only.
const registeredAccount = (id: string, email: string | null) => ({
  id,
  object: "account",
  created: FIXED_CREATED,
  email: email ?? null,
  details_submitted: true,
  payouts_enabled: true,
  charges_enabled: true,
  requirements: { currently_due: [], disabled_reason: null },
  livemode: false,
});

const CONNECT_USERS = new Map<string, string>(); // userId -> account id (one recipient per creator)
const CONNECT_OWNERS = new Map<string, string>(); // account id -> userId

// Register a creator's recipient account. With no explicit id the account
// id derives from sha256 of the user id (paired clones mint byte-identical
// accounts); an EXPLICIT id (fixture-owned, e.g. a pre-seeded balance row's
// stripeConnectAccountId) registers that exact id. Conflicts fail closed:
// one creator -> one account, one account -> one creator. Capture-logged.
function registerMockConnectAccount(userId: string, contactEmail: string, explicitId?: string): string {
  if (!userId) throw new BillingError("stripe_mock_refused", "connect account requires a user id", 400);
  const id = explicitId ?? `acct_mock_${hash(`connect:${userId}`, 16)}`;
  const existingForUser = CONNECT_USERS.get(userId);
  if (existingForUser) {
    // No explicit id requested: the creator's registered account wins (it
    // may be fixture-owned, not the derived id) - plain replay.
    if (!explicitId) return existingForUser;
    if (existingForUser !== id)
      throw new BillingError(
        "stripe_mock_refused",
        `connect account CONFLICT: creator ${userId} already has ${existingForUser}, refusing ${id}`,
        409,
      );
    return id; // same creator, same account: replay (no second capture)
  }

  const ownerOfId = CONNECT_OWNERS.get(id);
  if (ownerOfId && ownerOfId !== userId)
    throw new BillingError(
      "stripe_mock_refused",
      `connect account CONFLICT: ${id} belongs to ${ownerOfId}, refusing ${userId}`,
      409,
    );
  CONNECT_USERS.set(userId, id);
  CONNECT_OWNERS.set(id, userId);
  record("account", "create", id, null, {
    ...registeredAccount(id, contactEmail || null),
    display_name: `AdSurf creator ${userId}`,
    contact_email: contactEmail ?? "",
  });
  return id;
}

// Called by stripe.ts createConnectRecipientAccountV2 under the mock gate.
// Deterministic: the account id derives from sha256 of the user id, so
// paired clones mint byte-identical accounts; creation is capture-logged.
export function createMockConnectAccount(userId: string, contactEmail: string): string {
  // Self-guard (same posture as getLocalMockStripe): the seam can never
  // exist outside an explicit development clone opt-in.
  if (process.env.NODE_ENV !== "development" || process.env.STUDIO_STRIPE_MOCK_LOCAL !== "1") {
    throw new BillingError(
      "stripe_mock_refused",
      "Local Stripe mock requires NODE_ENV=development and STUDIO_STRIPE_MOCK_LOCAL=1.",
      503,
    );
  }

  return registerMockConnectAccount(userId, contactEmail);
}

// Driver/fixture seam: register an EXPLICIT fixture-owned account id (the
// id a fixture balance row already carries) so accounts.retrieve and the
// link/session surfaces resolve it. Capture-logged like every control path.
export function seedMockConnectAccount(userId: string, accountId: string): string {
  if (process.env.NODE_ENV !== "development" || process.env.STUDIO_STRIPE_MOCK_LOCAL !== "1") {
    throw new BillingError(
      "stripe_mock_refused",
      "Local Stripe mock requires NODE_ENV=development and STUDIO_STRIPE_MOCK_LOCAL=1.",
      503,
    );
  }

  if (!accountId)
    throw new BillingError("stripe_mock_refused", "seeded connect account requires an explicit account id", 400);
  return registerMockConnectAccount(userId, "", accountId);
}

const accounts = {
  retrieve: async (id: string) => {
    if (OBJECTS.has(id) && IDKIND.get(id) === "account") return JSON.parse(JSON.stringify(OBJECTS.get(id)));
    throw new BillingError("stripe_mock_refused", `unknown mock connect account ${id} - fail closed`, 503);
  },
  create: async () => {
    throw new BillingError("stripe_mock_refused", "ローカルモックでは外部アカウントを作成しません。", 503);
  },
};

// Hosted onboarding/management links: deterministic id + url from the exact
// params (same params replay the same object; unknown accounts refuse).
const accountLinks = {
  create: async (params: { account?: string; type?: string; refresh_url?: string; return_url?: string }) => {
    const account = String(params?.account ?? "");
    getObj(account, "account"); // unknown account: typed refusal, never an invented link
    const type = String(params?.type ?? "");
    if (type !== "account_onboarding" && type !== "account_update") {
      throw new BillingError("stripe_mock_refused", `unsupported account link type ${type}`, 400);
    }

    const p = { account, type, refresh_url: params?.refresh_url ?? null, return_url: params?.return_url ?? null };
    const replayed = idempotentReplay("account_link", `params:${stableJson(p)}`, p);
    if (replayed) return replayed;
    const key = `params:${stableJson(p)}`;
    const id = `acctlink_mock_${hash(`accountlink:${key}`, 16)}`;
    const created = record("account_link", "create", id, key, {
      // `type` + `account` are mock-extension fields (a real account_link
      // carries no id/type/account) so capture checks can distinguish
      // onboarding vs management and bind the link to ITS account exactly.
      id,
      object: "account_link",
      type,
      account,
      created: FIXED_CREATED,
      expires_at: FIXED_CREATED + 3600,
      url: `${MOCK_ORIGIN}/connect/s/${hash(`accountlink-url:${key}`)}`,
      livemode: false,
    });
    idempotentRemember("account_link", key, p, id);
    return created;
  },
};

// Embedded onboarding (Account Sessions + connect-js): deterministic id and
// client_secret. The secret is a MOCK credential - receipt-comparable across
// clones, never a real one; capture carries the full object like every seam.
const accountSessions = {
  create: async (params: { account?: string; components?: Record<string, unknown> }) => {
    const account = String(params?.account ?? "");
    getObj(account, "account");
    const p = { account, components: params?.components ?? null };
    const key = `params:${stableJson(p)}`;
    const replayed = idempotentReplay("account_session", key, p);
    if (replayed) return replayed;
    const id = `acctsession_mock_${hash(`accountsession:${key}`, 16)}`;
    const created = record("account_session", "create", id, key, {
      id,
      object: "account_session",
      account,
      created: FIXED_CREATED,
      components: params?.components ?? {},
      client_secret: `acctsession_mock_secret_${hash(`accountsession-secret:${key}`, 32)}`,
      livemode: false,
    });
    idempotentRemember("account_session", key, p, id);
    return created;
  },
};

export function getLocalMockStripe() {
  // Self-guard (defense in depth under the stripe.ts branch): the mock can
  // never exist outside an explicit development clone opt-in.
  if (process.env.NODE_ENV !== "development" || process.env.STUDIO_STRIPE_MOCK_LOCAL !== "1") {
    throw new BillingError(
      "stripe_mock_refused",
      "Local Stripe mock requires NODE_ENV=development and STUDIO_STRIPE_MOCK_LOCAL=1.",
      503,
    );
  }

  return {
    customers,
    paymentMethods,
    paymentIntents,
    checkout: { sessions },
    refunds,
    subscriptions,
    accounts,
    accountLinks,
    accountSessions,
    prices,
  } as unknown as import("stripe").default;
}

// ---------- capture + driver control (clone-gated route reads these) ----------
export function getStripeMockCapture(): CaptureEntry[] {
  return JSON.parse(JSON.stringify(CAPTURE));
}

export function stripeMockControl(input: {
  action: string;
  sessionId?: string;
  id?: string;
  accountId?: string;
  amount?: number;
  currency?: string;
}): Record<string, unknown> {
  if (input.action === "complete_session") {
    const sess = getObj(String(input.sessionId), "checkout.session");
    const updated = record("session", "control_complete", String(sess.id), null, {
      ...sess,
      status: "complete",
      payment_status: "paid",
    });
    const piId = sess.payment_intent;
    if (typeof piId === "string" && OBJECTS.has(piId)) {
      const pi = getObj(piId, "payment_intent");
      record("payment_intent", "control_complete", piId, null, {
        ...pi,
        status: "succeeded",
        amount_received: (pi as { amount?: number }).amount ?? 0,
      });
    }

    return updated;
  }

  // Pre-onboarded fixture cell: register a creator's recipient account so
  // fixture-seeded balance rows (stripeConnectAccountId) resolve on
  // accounts.retrieve. accountId registers the EXACT fixture-owned id the
  // DB row carries; without it the deterministic per-creator id is minted.
  // Capture-logged like every control action.
  if (input.action === "seed_connect_account") {
    const userId = String(input.id ?? "");
    if (!userId) throw new BillingError("stripe_mock_refused", "seed_connect_account requires id=<userId>", 400);
    const accountId = input.accountId ? String(input.accountId) : undefined;
    return { id: accountId ? seedMockConnectAccount(userId, accountId) : createMockConnectAccount(userId, "") };
  }

  if (input.action === "seed_payment_intent") {
    if (!Number.isInteger(Number(input.amount)) || !input.currency)
      throw new BillingError("stripe_mock_refused", "seed_payment_intent requires integer amount + currency", 400);
    const id = input.id ?? `pi_mock_${hash(`pi:seed:${input.amount}:${input.currency}:${CAPTURE.length}`, 16)}`;
    return record("payment_intent", "control_seed", id, null, {
      id,
      object: "payment_intent",
      created: FIXED_CREATED,
      status: "succeeded",
      amount: Number(input.amount),
      currency: String(input.currency).toLowerCase(),
      customer: null,
      payment_method: "pm_mock_local",
      metadata: {},
      livemode: false,
    });
  }

  throw new BillingError("stripe_mock_refused", `unknown mock control action ${input.action}`, 400);
}
