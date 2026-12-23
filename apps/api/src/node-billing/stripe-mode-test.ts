// Pure unit test for stripe-mode.ts (no DB, no network, no Stripe SDK).
// Run: tsx stripe-mode-test.ts   (or: tsc + node, see PROPOSED-HUNKS.md)
import {
  expectedLivemodeFor,
  recoveryChargeEnabled,
  requirePublishableKey,
  requireSecretKey,
  requireWebhookSecret,
  stripeRuntimeMode,
} from "./stripe-mode.js";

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

const throws = (name: string, code: string, fn: () => unknown) => {
  try {
    fn();
    failCount++;
    console.log(`FAIL ${name} did not throw`);
  } catch (e: any) {
    if (e?.code === code) {
      pass++;
      console.log(`ok   ${name}`);
    } else {
      failCount++;
      console.log(`FAIL ${name} threw ${e?.code ?? e} expected ${code}`);
    }
  }
};

// Lane resolution
ok("M1 development -> test lane", stripeRuntimeMode("development") === "test");

ok("M2 production -> live lane", stripeRuntimeMode("production") === "live");

ok("M3 unset NODE_ENV -> live lane (fail to live expectations, never test)", stripeRuntimeMode(undefined) === "live");

ok("M4 staging/other -> live lane", stripeRuntimeMode("staging") === "live");

ok(
  "M5 expected livemode mirrors lane",
  expectedLivemodeFor("development") === false && expectedLivemodeFor("production") === true,
);

// Secret keys: live lane
ok("M6 sk_live accepted in live lane", requireSecretKey("sk_live_abc", "live") === "sk_live_abc");

ok("M7 rk_live accepted in live lane", requireSecretKey("rk_live_abc", "live") === "rk_live_abc");

throws("M8 sk_test REFUSED in live lane", "stripe_live_key_mismatch", () => requireSecretKey("sk_test_abc", "live"));

throws("M9 rk_test REFUSED in live lane", "stripe_live_key_mismatch", () => requireSecretKey("rk_test_abc", "live"));

throws("M10 missing key in live lane", "stripe_live_not_configured", () => requireSecretKey(null, "live"));

throws("M11 empty key in live lane", "stripe_live_not_configured", () => requireSecretKey("", "live"));

throws("M12 garbage key in live lane", "stripe_live_key_mismatch", () => requireSecretKey("whsec_abc", "live"));

// Secret keys: test lane
ok("M13 sk_test accepted in test lane", requireSecretKey("sk_test_abc", "test") === "sk_test_abc");

throws("M14 sk_live REFUSED in test lane", "stripe_test_key_mismatch", () => requireSecretKey("sk_live_abc", "test"));

throws("M15 missing key in test lane", "stripe_test_not_configured", () => requireSecretKey(undefined, "test"));

// Webhook secrets (same shape both lanes, lane only selects WHICH managed secret is read)
ok("M16 whsec_ accepted (live)", requireWebhookSecret("whsec_abc", "live") === "whsec_abc");

ok("M17 whsec_ accepted (test)", requireWebhookSecret("whsec_abc", "test") === "whsec_abc");

throws("M18 missing webhook secret (live)", "stripe_webhook_not_configured", () => requireWebhookSecret(null, "live"));

throws("M19 secret key is not a webhook secret", "stripe_webhook_not_configured", () =>
  requireWebhookSecret("sk_live_abc", "live"),
);

// Publishable keys
ok("M20 pk_live accepted in live lane", requirePublishableKey("pk_live_abc", "live") === "pk_live_abc");

ok("M21 pk_test accepted in test lane", requirePublishableKey("pk_test_abc", "test") === "pk_test_abc");

ok(
  "M22 absent publishable key stays null (client renders unavailable)",
  requirePublishableKey(null, "live") === null && requirePublishableKey(undefined, "test") === null,
);

throws("M23 pk_test REFUSED in live lane", "stripe_live_key_mismatch", () =>
  requirePublishableKey("pk_test_abc", "live"),
);

throws("M24 sk_live REFUSED as publishable (never hand a secret to the browser)", "stripe_live_key_mismatch", () =>
  requirePublishableKey("sk_live_abc", "live"),
);

throws("M25 pk_live REFUSED in test lane", "stripe_test_key_mismatch", () =>
  requirePublishableKey("pk_live_abc", "test"),
);

// Recovery-charge lane gate
ok(
  "M26 test lane: recovery charges allowed without the flag (existing dev behavior)",
  recoveryChargeEnabled("development", undefined) === true,
);

ok(
  "M27 live lane: recovery charges REFUSED without explicit flag",
  recoveryChargeEnabled("production", undefined) === false &&
    recoveryChargeEnabled("production", "1") === false &&
    recoveryChargeEnabled(undefined, undefined) === false,
);

ok("M28 live lane: recovery charges only with explicit 'true'", recoveryChargeEnabled("production", "true") === true);

console.log(`\n${pass} passed, ${failCount} failed`);

process.exit(failCount ? 1 : 0);
