import { chmod, readFile, rename, unlink, writeFile } from "node:fs/promises";

const resultPath = process.argv[2];
if (!resultPath) throw new Error("Usage: node scripts/apply-stripe-live-config.mjs <private-result-file>");

const result = JSON.parse(await readFile(resultPath, "utf8"));
const envPath = ".env";
let envText = await readFile(envPath, "utf8");
const current = Object.fromEntries(envText.split(/\r?\n/).filter((line) => line && !line.startsWith("#")).map((line) => {
  const separator = line.indexOf("=");
  return separator < 0 ? [line, ""] : [line.slice(0, separator), line.slice(separator + 1)];
}));
const expectedWebhookUrl = `${String(current.APP_URL ?? "").replace(/\/$/, "")}/api/billing/webhook`;
if (!result.webhookUrl || result.webhookUrl !== expectedWebhookUrl) throw new Error("The live webhook URL does not match APP_URL.");
if (!String(result.webhookSecret).startsWith("whsec_")) throw new Error("The live webhook signing secret is missing.");
if (!String(result.webhookEndpointId).startsWith("we_")) throw new Error("The live webhook endpoint ID is missing.");

const updates = {
  STRIPE_SECRET_KEY: "",
  STRIPE_PUBLISHABLE_KEY: "",
  STRIPE_WEBHOOK_SECRET: result.webhookSecret,
  STRIPE_LIVE_WEBHOOK_ENDPOINT_ID: result.webhookEndpointId,
  ...result.prices,
};
for (const [name, value] of Object.entries(updates)) {
  if (name.startsWith("STRIPE_PRICE_") && !String(value).startsWith("price_")) throw new Error(`Missing live price for ${name}.`);
  const expression = new RegExp(`^${name}=.*$`, "m");
  envText = expression.test(envText) ? envText.replace(expression, `${name}=${value}`) : `${envText.trimEnd()}\n${name}=${value}\n`;
}

const temporaryPath = `${envPath}.stripe-cutover-${process.pid}`;
await writeFile(temporaryPath, envText, { mode: 0o600 });
await chmod(temporaryPath, 0o600);
await rename(temporaryPath, envPath);
await chmod(envPath, 0o600);
await unlink(resultPath);

console.log(JSON.stringify({
  liveStripeKeySource: "encrypted Admin Settings",
  livePricesConfigured: Object.keys(result.prices).length,
  webhookConfigured: true,
  retiredWebhookEndpoints: result.retiredWebhookEndpoints,
  retiredLegacyPrices: result.retiredLegacyPrices,
  retiredLegacyProduct: result.retiredLegacyProduct,
}));
