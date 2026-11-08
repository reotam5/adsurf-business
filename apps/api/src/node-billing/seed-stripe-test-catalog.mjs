// Idempotent seed of the revamp billing catalog into Stripe TEST mode.
// LEAD-RUN ONLY after verifying catalog creation is authorized; creates test-mode
// products/prices with lookup_keys. Never touches live mode: refuses non-test keys.
// Usage: STRIPE_TEST_SECRET_KEY=sk_test_... node apps/api/src/node-billing/seed-stripe-test-catalog.mjs
import Stripe from "stripe";

const key = process.env.STRIPE_TEST_SECRET_KEY;
if (!key || (!key.startsWith("sk_test_") && !key.startsWith("rk_test_"))) {
  console.error("STRIPE_TEST_SECRET_KEY must be a test-mode key (sk_test_/rk_test_). Refusing to run.");
  process.exit(1);
}
const stripe = new Stripe(key);

const items = [
  { lookup_key: "studio_pack_small", name: "クレジットパック スモール (100クレジット)", jpy: 700, recurring: null },
  { lookup_key: "studio_pack_medium", name: "クレジットパック ミディアム (300クレジット)", jpy: 2100, recurring: null },
  { lookup_key: "studio_pack_large", name: "クレジットパック ラージ (1000クレジット)", jpy: 7000, recurring: null },
  { lookup_key: "studio_plan_intro", name: "月額プラン 入門 (165クレジット/月・10GB)", jpy: 980, recurring: { interval: "month" } },
  { lookup_key: "studio_plan_mid", name: "月額プラン 中間 (500クレジット/月・30GB)", jpy: 2980, recurring: { interval: "month" } },
  { lookup_key: "studio_plan_pro", name: "月額プラン 上位 (1650クレジット/月・100GB)", jpy: 9800, recurring: { interval: "month" } },
];

for (const item of items) {
  const existing = await stripe.prices.list({ lookup_keys: [item.lookup_key], active: true, limit: 1 });
  if (existing.data.length) {
    console.log(`exists  ${item.lookup_key} -> ${existing.data[0].id}`);
    continue;
  }
  const product = await stripe.products.create({ name: item.name, tax_code: "txcd_10103000", metadata: { lookup_key: item.lookup_key, revamp: "node-studio" } }); // tax_code: TEST-mode Managed Payments eligibility, not a live tax policy statement
  const price = await stripe.prices.create({
    product: product.id, currency: "jpy", unit_amount: item.jpy,
    tax_behavior: "inclusive", // TEST catalog baseline: exercise the webhook exact-total guard with tax-inclusive totals. Not a live pricing/tax policy statement.
    lookup_key: item.lookup_key, ...(item.recurring ? { recurring: item.recurring } : {}),
  });
  console.log(`created ${item.lookup_key} -> ${price.id}`);
}
console.log("done (test mode)");
