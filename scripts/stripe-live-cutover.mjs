import "dotenv/config";
import Stripe from "stripe";
import { getManagedSecret } from "../apps/api/dist/admin-secrets.js";

const appUrl = process.env.APP_URL?.replace(/\/$/, "");
if (!appUrl) throw new Error("APP_URL is missing");

const apiKey = await getManagedSecret("stripe-live-secret-key");
if (!apiKey?.startsWith("sk_live_")) {
  throw new Error("A full Stripe live secret key must be staged in Admin Settings for the catalog setup.");
}

const stripe = new Stripe(apiKey);
const account = await stripe.accounts.retrieve();
if (!account.charges_enabled || !account.payouts_enabled) {
  throw new Error("The live Stripe account is not ready to accept and pay out charges.");
}

const catalog = [
  { key: "starter", name: "AdSurf ライト", description: "月間8,000クレジット", amount: 3980, credits: 8000, interval: "month", env: "STRIPE_PRICE_STARTER_MONTHLY" },
  { key: "growth", name: "AdSurf スタンダード", description: "月間22,000クレジット", amount: 9980, credits: 22000, interval: "month", env: "STRIPE_PRICE_GROWTH_MONTHLY" },
  { key: "studio", name: "AdSurf プロ", description: "月間56,000クレジット", amount: 24800, credits: 56000, interval: "month", env: "STRIPE_PRICE_STUDIO_MONTHLY" },
  { key: "credits_2000", name: "AdSurf 追加クレジット 2,000", description: "AdSurfで使える2,000クレジット", amount: 1300, credits: 2000, env: "STRIPE_PRICE_CREDITS_2000" },
  { key: "credits_6500", name: "AdSurf 追加クレジット 6,500", description: "AdSurfで使える6,500クレジット", amount: 4200, credits: 6500, env: "STRIPE_PRICE_CREDITS_6000" },
  { key: "credits_24000", name: "AdSurf 追加クレジット 24,000", description: "AdSurfで使える24,000クレジット", amount: 14800, credits: 24000, env: "STRIPE_PRICE_CREDITS_20000" },
];

const allProducts = await stripe.products.list({ limit: 100 });
const prices = {};
for (const item of catalog) {
  let product = allProducts.data.find((candidate) => candidate.metadata?.app === "adsurf-business" && candidate.metadata?.adsurf_product_key === item.key && candidate.active);
  if (!product) {
    product = await stripe.products.create({
      name: item.name,
      description: item.description,
      tax_code: "txcd_10103001",
      metadata: { app: "adsurf-business", adsurf_product_key: item.key },
    }, { idempotencyKey: `adsurf-business-live-product-${item.key}-v1` });
    allProducts.data.push(product);
  } else {
    product = await stripe.products.update(product.id, {
      name: item.name,
      description: item.description,
      active: true,
      tax_code: "txcd_10103001",
      metadata: { app: "adsurf-business", adsurf_product_key: item.key },
    });
  }

  const existingPrices = await stripe.prices.list({ product: product.id, active: true, limit: 100 });
  let price = existingPrices.data.find((candidate) =>
    candidate.currency === "jpy" &&
    candidate.unit_amount === item.amount &&
    (candidate.recurring?.interval ?? null) === (item.interval ?? null) &&
    candidate.metadata?.credits === String(item.credits) &&
    candidate.tax_behavior === "inclusive",
  );
  if (!price) {
    price = await stripe.prices.create({
      product: product.id,
      currency: "jpy",
      unit_amount: item.amount,
      tax_behavior: "inclusive",
      ...(item.interval ? { recurring: { interval: item.interval } } : {}),
      metadata: { app: "adsurf-business", adsurf_product_key: item.key, credits: String(item.credits) },
    }, { idempotencyKey: `adsurf-business-live-price-${item.key}-v1` });
  }
  prices[item.env] = price.id;
}

const oldEndpoints = await stripe.webhookEndpoints.list({ limit: 100 });
const webhookUrl = `${appUrl}/api/billing/webhook`;
let endpoint = oldEndpoints.data.find((candidate) => candidate.id === process.env.STRIPE_LIVE_WEBHOOK_ENDPOINT_ID && candidate.url === webhookUrl);
let webhookSecret = endpoint ? process.env.STRIPE_WEBHOOK_SECRET : null;
if (!endpoint || !webhookSecret) {
  endpoint = await stripe.webhookEndpoints.create({
    url: webhookUrl,
    enabled_events: ["checkout.session.completed", "payment_intent.succeeded", "invoice.paid", "invoice.payment_failed"],
    description: "AdSurf Business live billing events",
  }, { idempotencyKey: "adsurf-business-live-webhook-v1" });
  webhookSecret = endpoint.secret;
}

let retiredWebhookEndpoints = 0;
for (const oldEndpoint of oldEndpoints.data) {
  if (oldEndpoint.id !== endpoint.id && new URL(oldEndpoint.url).pathname === "/api/webhooks/payments") {
    await stripe.webhookEndpoints.del(oldEndpoint.id);
    retiredWebhookEndpoints++;
  }
}

const legacyProduct = allProducts.data.find((candidate) => candidate.active && candidate.name === "Adsurf monthly access" && candidate.metadata?.app !== "adsurf-business");
let retiredLegacyPrices = 0;
let retiredLegacyProduct = false;
let retainedLegacyDefaultPrice = false;
if (legacyProduct) {
  const legacyPrices = await stripe.prices.list({ product: legacyProduct.id, active: true, limit: 100 });
  const defaultPriceId = typeof legacyProduct.default_price === "string" ? legacyProduct.default_price : legacyProduct.default_price?.id ?? null;
  let defaultPriceCleared = !defaultPriceId;
  if (defaultPriceId) {
    try {
      await stripe.products.update(legacyProduct.id, { default_price: "" });
      defaultPriceCleared = true;
    } catch {
      defaultPriceCleared = false;
    }
  }
  await stripe.products.update(legacyProduct.id, { active: false });
  for (const legacyPrice of legacyPrices.data) {
    if (legacyPrice.id === defaultPriceId && !defaultPriceCleared) {
      retainedLegacyDefaultPrice = true;
      continue;
    }
    try {
      await stripe.prices.update(legacyPrice.id, { active: false });
    } catch (error) {
      if (legacyPrice.id === defaultPriceId) {
        retainedLegacyDefaultPrice = true;
        continue;
      }
      throw error;
    }
    retiredLegacyPrices++;
  }
  retiredLegacyProduct = true;
}

console.log(JSON.stringify({
  prices,
  webhookSecret,
  webhookEndpointId: endpoint.id,
  webhookUrl,
  productsConfigured: catalog.length,
  retiredWebhookEndpoints,
  retiredLegacyPrices,
  retiredLegacyProduct,
  retainedLegacyDefaultPrice,
}));
