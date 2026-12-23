// Environment/mode resolution for Stripe access. Pure and import-light (errors.ts only):
// unit-testable without a database, network or the Stripe SDK. stripe.ts wires these to
// managed secrets; routes.ts derives webhook expectations through the same rules.
//
// Strict test/live separation:
// - development ("test" lane): TEST keys only; live secrets are never read.
// - any other NODE_ENV ("live" lane): LIVE keys only; test secrets are never read.
// The expected webhook/object livemode derives from the environment lane, and the
// configured key's prefix must agree with the lane, so a mis-pasted secret fails closed
// at access time instead of silently operating against the wrong mode.
import { BillingError } from "./errors.js";

export type StripeRuntimeMode = "test" | "live";

export function stripeRuntimeMode(nodeEnv: string | undefined): StripeRuntimeMode {
  return nodeEnv === "development" ? "test" : "live";
}

export function expectedLivemodeFor(nodeEnv: string | undefined): boolean {
  return stripeRuntimeMode(nodeEnv) === "live";
}

const LIVE_SECRET = /^[sr]k_live_/;
const TEST_SECRET = /^[sr]k_test_/;
const LIVE_PUBLISHABLE = /^pk_live_/;
const TEST_PUBLISHABLE = /^pk_test_/;
const WEBHOOK_SECRET = /^whsec_/;

// A configured secret key must exist and match the lane. Fail closed (503) otherwise:
// billing stays unavailable, never cross-mode.
export function requireSecretKey(key: string | null | undefined, mode: StripeRuntimeMode): string {
  if (!key) {
    throw new BillingError(
      mode === "live" ? "stripe_live_not_configured" : "stripe_test_not_configured",
      mode === "live" ? "Stripe本番モードが設定されていません。" : "Stripeテストモードが設定されていません。",
      503,
    );
  }

  const ok = mode === "live" ? LIVE_SECRET.test(key) : TEST_SECRET.test(key);
  if (!ok) {
    throw new BillingError(
      mode === "live" ? "stripe_live_key_mismatch" : "stripe_test_key_mismatch",
      "Stripeキーがこの環境のモードと一致しません。",
      503,
    );
  }

  return key;
}

export function requireWebhookSecret(secret: string | null | undefined, mode: StripeRuntimeMode): string {
  if (!secret || !WEBHOOK_SECRET.test(secret)) {
    throw new BillingError(
      "stripe_webhook_not_configured",
      mode === "live"
        ? "Stripe本番用Webhook署名シークレットが未設定です。"
        : "Stripeテスト用Webhook署名シークレットが未設定です。",
      503,
    );
  }

  return secret;
}

// Publishable keys are browser-safe but still lane-checked when present; absent is allowed
// (callers already render "unavailable" for a null key).
export function requirePublishableKey(key: string | null | undefined, mode: StripeRuntimeMode): string | null {
  if (!key) return null;
  if (mode === "live" && !LIVE_PUBLISHABLE.test(key)) {
    throw new BillingError(
      "stripe_live_key_mismatch",
      "Stripe本番用公開可能キーがこの環境のモードと一致しません。",
      503,
    );
  }

  if (mode === "test" && !TEST_PUBLISHABLE.test(key)) {
    throw new BillingError(
      "stripe_test_key_mismatch",
      "Stripeテスト用公開可能キーがこの環境のモードと一致しません。",
      503,
    );
  }

  return key;
}

// Off-session saved-card recovery charges: the test lane allows them (existing dev/test
// behavior); the live lane requires the explicit operator flag STUDIO_BILLING_RECOVERY_ENABLED=true
// (default OFF), so enabling subscription billing can never implicitly enable saved-card debits.
export function recoveryChargeEnabled(nodeEnv: string | undefined, flag: string | undefined): boolean {
  if (stripeRuntimeMode(nodeEnv) === "test") return true;
  return flag === "true";
}
