import {creatorCountryDefaults,type CreatorCountry} from "./connect-country.js";
import {createHash} from "node:crypto";
// Stripe access for the revamp billing module. STAGING = TEST MODE ONLY.
// Hard guard mirrors legacy server.ts: when NODE_ENV is not "development" this module
// refuses to initialize any Stripe client at all, so no live charge/refund/payout is possible.
// Never reads live secrets. Test secrets come from the existing standalone admin-secrets module.
import Stripe from "stripe";
import { getManagedSecret } from "../admin-secrets.js";
import { BillingError } from "./errors.js";
import { expectedLivemodeFor, requirePublishableKey, requireSecretKey, requireWebhookSecret } from "./stripe-mode.js";

const isDevEnvironment = process.env.NODE_ENV === "development";

let cached: { key: string; client: Stripe } | null = null;

export async function getTestStripe(): Promise<Stripe> {
  if (!isDevEnvironment) {
    throw new BillingError("billing_disabled_in_this_environment", "この環境では決済は無効です。", 503);
  }
  // MCP clone environment: the app must run against the deterministic capture
  // mock (stripe-mock.ts), not the render-only canned block below - the
  // clone-gated /api/studio/dev/mock-capture + mock-control endpoints read the
  // capture log IN-PROCESS, so only the capture client keeps the app and the
  // control surface on the same mock. Scoped to STUDIO_MCP_CLONE=1 so the
  // ordinary dev render path (gitignored .env, no clone flag) is unchanged.
  if (process.env.STUDIO_MCP_CLONE === "1" && process.env.STUDIO_STRIPE_MOCK_LOCAL === "1") {
    const { getLocalMockStripe } = await import("./stripe-mock.js");
    return getLocalMockStripe() as unknown as Stripe;
  }
  // LOCAL RENDERED-STATE VERIFICATION ONLY: STUDIO_STRIPE_MOCK_LOCAL=1 lives in the
  // gitignored dev .env. Returns canned Connect state with zero network calls so the
  // publish dialog's registered UI can be rendered and verified locally. Account
  // creation/onboarding is REFUSED here: no external Stripe account is ever created.
  if (process.env.STUDIO_STRIPE_MOCK_LOCAL === "1") {
    const registered = { details_submitted: true, payouts_enabled: true, charges_enabled: true, requirements: { currently_due: [], disabled_reason: null } };
    return {
      customers: { retrieve: async (id: string) => {
        if (!id.startsWith("cus_mock_")) throw new BillingError("stripe_mock_refused", "Mock customer required", 503);
        return { id, invoice_settings: { default_payment_method: "pm_mock_local" } };
      } },
      paymentMethods: { list: async () => ({ data: [{ id: "pm_mock_local" }] }) },
      accounts: {
        retrieve: async () => ({ ...registered }),
        create: async () => { throw new BillingError("stripe_mock_refused", "ローカルモックでは外部アカウントを作成しません。", 503); },
      },
      accountLinks: { create: async () => { throw new BillingError("stripe_mock_refused", "ローカルモックでは外部アカウントを作成しません。", 503); } },
    } as unknown as Stripe;
  }
  const key = await getTestStripeKey();
  if (!cached || cached.key !== key) cached = { key, client: new Stripe(key) };
  return cached.client;
}

export async function getTestStripeKey(): Promise<string> {
  if (!isDevEnvironment) {
    throw new BillingError("billing_disabled_in_this_environment", "この環境では決済は無効です。", 503);
  }
  const key = await getManagedSecret("stripe-test-secret-key");
  if (!key || (!key.startsWith("sk_test_") && !key.startsWith("rk_test_"))) {
    throw new BillingError("stripe_test_not_configured", "Stripeテストモードが設定されていません。", 503);
  }
  return key;
}

// Accounts v2 (POST /v2/core/accounts): Stripe rejects Accounts v1 creation for Connect
// integrations enabled after the v2 recommendation. Stripe documents v1 interop for v2
// account IDs (AccountSession, accounts.retrieve), so embedded onboarding and the hosted
// AccountLink fallback below are unchanged. Verified against the sandbox 2026-11-08.
// NOTE: v2 requires merchant.card_payments together with recipient.stripe_transfers;
// the capability is requested but the platform never routes customer charges to
// connected accounts (payout-only by design).
export async function createConnectRecipientAccountV2(userId: string, contactEmail: string, country: CreatorCountry): Promise<string> {
  const location = creatorCountryDefaults(country);
  // MCP clone: no api.stripe.com fetch exists in a clone - delegate to the
  // deterministic capture mock (stripe-mock.ts createMockConnectAccount), which
  // mints the per-creator acct_mock_ id and capture-logs the account create.
  // Same scope rule as the getTestStripe clone seam above.
  if (process.env.STUDIO_MCP_CLONE === "1" && process.env.STUDIO_STRIPE_MOCK_LOCAL === "1") {
    const { createMockConnectAccount } = await import("./stripe-mock.js");
    return createMockConnectAccount(userId, contactEmail);
  }
  const key = await (isDevEnvironment ? getTestStripeKey() : getLiveStripeKey());
  const res = await fetch("https://api.stripe.com/v2/core/accounts", {
    method: "POST",
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${key}`,
      "Stripe-Version": "2026-10-28.endive",
      "Content-Type": "application/json",
      "Idempotency-Key": "creator-connect-v1-" + createHash("sha256").update(`${expectedLivemodeFor(process.env.NODE_ENV)}:${userId}`).digest("hex"),
    },
    body: JSON.stringify({
      display_name: `AdSurf creator ${userId}`,
      include: ["identity"],
      contact_email: contactEmail,
      dashboard: "none",
      identity: { country: location.country },
      configuration: {
        recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
        merchant: { capabilities: { card_payments: { requested: true } } },
      },
      defaults: {
        currency: location.currency,
        locales: location.locales,
        responsibilities: { fees_collector: "application", losses_collector: "application" },
      },
    }),
  });
  const json: any = await res.json().catch(() => null);
  if (!res.ok || typeof json?.id !== "string" || !/^acct_[A-Za-z0-9]+$/.test(json.id) || json.livemode !== expectedLivemodeFor(process.env.NODE_ENV) || json.identity?.country?.toLowerCase() !== location.country) {
    throw new BillingError("stripe_connect_create_failed", "Stripeの受取アカウントを作成できませんでした。時間をおいてもう一度お試しください。", 502);
  }
  return json.id as string;
}

export async function getTestWebhookSecret(): Promise<string> {
  if (!isDevEnvironment) {
    throw new BillingError("billing_disabled_in_this_environment", "この環境では決済は無効です。", 503);
  }
  const secret = await getManagedSecret("stripe-test-webhook-secret");
  if (!secret?.startsWith("whsec_")) {
    throw new BillingError("stripe_webhook_not_configured", "Stripeテスト用Webhook署名シークレットが未設定です。", 503);
  }
  return secret;
}

// Resolve a price by lookup_key. Does NOT create Stripe objects: catalog seeding is a
// separate, lead-authorized step (node-billing/seed-stripe-test-catalog.mjs).
// Canonical pack price resolution, ANY lane (the client's mode IS the lane). The resolved
// price must EXACTLY match the approved pack definition - lookup key, currency, pre-tax
// amount, one-time - so a mis-seeded live catalog refuses checkout (503) instead of
// charging a wrong amount. Never invents or approximates a price.
export async function resolvePackPriceId(client: Stripe, pack: { key: string; priceMinor: number; currency: string }, expectedLivemodeOverride?: boolean): Promise<string> {
  const lookupKey = `${process.env.NODE_ENV === "development" ? (process.env.STUDIO_TEST_PACK_LOOKUP_PREFIX || "studio_") : "studio_"}${pack.key}`;
  const expectedLivemode = expectedLivemodeOverride ?? await expectedStripeLivemode();
  const prices = await client.prices.list({ lookup_keys: [lookupKey], active: true, limit: 2 });
  const price = prices.data[0];
  if (!price) {
    throw new BillingError("pack_price_unavailable", "クレジットパックの価格を準備中です。しばらくしてからもう一度お試しください。", 503);
  }
  if (prices.data.length !== 1 || price.lookup_key !== lookupKey || price.active !== true
      || price.livemode !== expectedLivemode || price.currency !== pack.currency
      || Number(price.unit_amount) !== pack.priceMinor || price.recurring || price.type === "recurring"
      || (price.type !== undefined && price.type !== "one_time") || price.tax_behavior === "inclusive") {
    throw new BillingError("pack_price_mismatch", "クレジットパックの価格設定を確認中です。しばらくしてからもう一度お試しください。", 503);
  }
  return price.id;
}

// A published plan row names the immutable Stripe Price used for that sale. Verify
// the provider object before creating Checkout so a stale or misbound ID cannot
// charge a customer under different terms and only be rejected at webhook time.
export async function resolvePlanPriceId(client: Stripe, expected: {
  planKey: string;
  saleId: string;
  stripePriceId: string;
  amountMinor: number;
  currency: string;
  interval: "month" | "year";
}, expectedLivemodeOverride?: boolean): Promise<string> {
  const expectedLivemode = expectedLivemodeOverride ?? await expectedStripeLivemode();
  let price: Stripe.Price;
  try {
    price = await client.prices.retrieve(expected.stripePriceId);
  } catch {
    throw new BillingError("plan_price_unavailable", "プラン価格を確認できません。しばらくしてからもう一度お試しください。", 503);
  }
  if (price.id !== expected.stripePriceId || price.active !== true
      || price.livemode !== expectedLivemode || price.currency !== expected.currency
      || price.unit_amount !== expected.amountMinor || price.type !== "recurring"
      || price.recurring?.interval !== expected.interval || price.recurring.interval_count !== 1
      || price.metadata?.plan_key !== expected.planKey || price.metadata?.sale_id !== expected.saleId
      || price.tax_behavior === "inclusive") {
    throw new BillingError("plan_price_mismatch", "プラン価格の設定を確認中です。しばらくしてからもう一度お試しください。", 503);
  }
  return price.id;
}

export async function findTestPriceId(client: Stripe, lookupKey: string): Promise<string> {
  const prices = await client.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  const price = prices.data[0];
  if (!price) {
    throw new BillingError("stripe_catalog_not_seeded", "Stripeテスト用の商品カタログが未作成です。管理者がシードを実行する必要があります。", 409);
  }
  return price.id;
}

// CRD: the livemode every billing object must carry. Derived from the environment lane
// (stripe-mode.ts): development expects test-mode objects, any other NODE_ENV expects
// live-mode objects. The lane's key prefix is independently enforced at access time
// (requireSecretKey) and the webhook signature secret is lane-specific, so an object or
// event from the wrong mode can never verify against this environment. The MCP clone
// seam (injected deterministic mock) is always test-mode.
export async function expectedStripeLivemode(): Promise<boolean> {
  if (process.env.STUDIO_MCP_CLONE === "1" && process.env.STUDIO_STRIPE_MOCK_LOCAL === "1") return false;
  return expectedLivemodeFor(process.env.NODE_ENV);
}

// ---- Environment-aware access (PRODUCTION lane: NODE_ENV !== "development") ----
// getStripe/getWebhookSecret/getPublishableKey resolve the TEST accessors in development
// (identical behavior to today) and the LIVE managed secrets elsewhere. The two lanes
// never share secret names: live mode reads only stripe-live-secret-key,
// stripe-live-webhook-secret and stripe-publishable-key, and refuses test-prefixed values.
let cachedLive: { key: string; client: Stripe } | null = null;

export async function getLiveStripeKey(): Promise<string> {
  if (isDevEnvironment) {
    throw new BillingError("stripe_live_unavailable_in_development", "開発環境では本番キーは利用できません。", 503);
  }
  return requireSecretKey(await getManagedSecret("stripe-live-secret-key"), "live");
}

export async function getStripe(): Promise<Stripe> {
  if (isDevEnvironment) return getTestStripe();
  const key = await getLiveStripeKey();
  if (!cachedLive || cachedLive.key !== key) cachedLive = { key, client: new Stripe(key) };
  return cachedLive.client;
}

/** Sentinel returned as `key` on MOCK lanes: marks "no real credential", so
 * a bound-lane v2 fetcher can serve mock evidence instead of sending a raw
 * api.stripe.com request with a mismatched real key (HIS R3 review). */
export const STRIPE_MOCK_LANE_KEY = "stripe-mock-lane-no-credential";

/** R3 lane credential: ONE managed-secret resolution whose returned client is
 * the instance cached for THIS key. A whole commit/evidence lane built on
 * this pair (v1 account reads, v2 raw fetch with `key`, transfer execution)
 * shares one credential - closing the rotation window between independent
 * key reads inside a lane. Rotation BETWEEN two separate lane bindings
 * remains possible and is caught by the route fingerprint compare, which
 * re-reads platform identity per lane.
 * Mock isolation (HIS R3 review): the clone/render mock seams are honored
 * BEFORE any secret access, mirroring getTestStripe's early returns; a mock
 * lane returns the deterministic mock client + STRIPE_MOCK_LANE_KEY and never
 * touches a real secret. The real test lane resolves the secret ONCE and
 * constructs/caches the client for exactly that key, like production. */
export async function getBoundStripeCredential(): Promise<{ client: Stripe; key: string }> {
  if (isDevEnvironment) {
    if (process.env.STUDIO_MCP_CLONE === "1" && process.env.STUDIO_STRIPE_MOCK_LOCAL === "1") {
      const { getLocalMockStripe } = await import("./stripe-mock.js");
      return { client: getLocalMockStripe() as unknown as Stripe, key: STRIPE_MOCK_LANE_KEY };
    }
    if (process.env.STUDIO_STRIPE_MOCK_LOCAL === "1") {
      return { client: await getTestStripe(), key: STRIPE_MOCK_LANE_KEY };
    }
    const key = await getTestStripeKey();
    if (!cached || cached.key !== key) cached = { key, client: new Stripe(key) };
    return { client: cached.client, key };
  }
  const key = await getLiveStripeKey();
  if (!cachedLive || cachedLive.key !== key) cachedLive = { key, client: new Stripe(key) };
  return { client: cachedLive.client, key };
}

export async function getWebhookSecret(): Promise<string> {
  if (isDevEnvironment) return getTestWebhookSecret();
  return requireWebhookSecret(await getManagedSecret("stripe-live-webhook-secret"), "live");
}

// Browser-side key for embedded checkout/connect. Never a secret key; null stays a
// truthful "unavailable" to the client, exactly as the test lane behaves today.
export async function getPublishableKey(): Promise<string | null> {
  if (isDevEnvironment) return requirePublishableKey(process.env.STRIPE_TEST_PUBLISHABLE_KEY ?? null, "test");
  return requirePublishableKey(await getManagedSecret("stripe-publishable-key"), "live");
}
