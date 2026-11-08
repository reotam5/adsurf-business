// Stripe access for the revamp billing module. STAGING = TEST MODE ONLY.
// Hard guard mirrors legacy server.ts: when NODE_ENV is not "development" this module
// refuses to initialize any Stripe client at all, so no live charge/refund/payout is possible.
// Never reads live secrets. Test secrets come from the existing standalone admin-secrets module.
import Stripe from "stripe";
import { getManagedSecret } from "../admin-secrets.js";
import { BillingError } from "./errors.js";

const isDevEnvironment = process.env.NODE_ENV === "development";

let cached: { key: string; client: Stripe } | null = null;

export async function getTestStripe(): Promise<Stripe> {
  if (!isDevEnvironment) {
    throw new BillingError("billing_disabled_in_this_environment", "この環境では決済は無効です。", 503);
  }
  // LOCAL RENDERED-STATE VERIFICATION ONLY: STUDIO_STRIPE_MOCK_LOCAL=1 lives in the
  // gitignored dev .env. Returns canned Connect state with zero network calls so the
  // publish dialog's registered UI can be rendered and verified locally. Account
  // creation/onboarding is REFUSED here: no external Stripe account is ever created.
  if (process.env.STUDIO_STRIPE_MOCK_LOCAL === "1") {
    const registered = { details_submitted: true, payouts_enabled: true, charges_enabled: true, requirements: { currently_due: [], disabled_reason: null } };
    return {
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
export async function createConnectRecipientAccountV2(userId: string, contactEmail: string): Promise<string> {
  const key = await getTestStripeKey();
  const res = await fetch("https://api.stripe.com/v2/core/accounts", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Stripe-Version": "2026-10-28.preview",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      display_name: `AdSurf creator ${userId}`,
      contact_email: contactEmail,
      dashboard: "express",
      identity: { country: "jp", entity_type: "individual" },
      configuration: {
        recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
        merchant: { capabilities: { card_payments: { requested: true } } },
      },
      defaults: {
        currency: "jpy",
        locales: ["ja-JP"],
        responsibilities: { fees_collector: "application", losses_collector: "application" },
      },
    }),
  });
  const json: any = await res.json().catch(() => null);
  if (!res.ok || !json?.id) {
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
export async function findTestPriceId(client: Stripe, lookupKey: string): Promise<string> {
  const prices = await client.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  const price = prices.data[0];
  if (!price) {
    throw new BillingError("stripe_catalog_not_seeded", "Stripeテスト用の商品カタログが未作成です。管理者がシードを実行する必要があります。", 409);
  }
  return price.id;
}
