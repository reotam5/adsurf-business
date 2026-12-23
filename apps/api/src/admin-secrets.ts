import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "./db/index.js";
import { adminSecrets } from "./db/schema.js";

export const managedSecretDefinitions = {
  "kie-api-key": { label: "Kie API key", envName: "KIE_API_KEY" },
  "stripe-live-secret-key": { label: "Stripe 本番用シークレットキー", envName: "STRIPE_LIVE_SECRET_KEY" },
  "stripe-live-webhook-secret": {
    label: "Stripe 本番用Webhook署名シークレット",
    envName: "STRIPE_LIVE_WEBHOOK_SECRET",
  },
  "stripe-publishable-key": { label: "Stripe 本番用公開可能キー", envName: "STRIPE_PUBLISHABLE_KEY" },
  "stripe-test-secret-key": { label: "Stripe テスト用シークレットキー", envName: "STRIPE_TEST_SECRET_KEY" },
  "stripe-test-publishable-key": { label: "Stripe テスト用公開可能キー", envName: "STRIPE_TEST_PUBLISHABLE_KEY" },
  "stripe-test-webhook-secret": {
    label: "Stripe テスト用Webhook署名シークレット",
    envName: "STRIPE_TEST_WEBHOOK_SECRET",
  },
  "google-analytics-id": { label: "Google Analytics 測定ID", envName: "GOOGLE_ANALYTICS_ID" },
  "microsoft-clarity-id": { label: "Microsoft Clarity プロジェクトID", envName: "MICROSOFT_CLARITY_ID" },
  // TRK #58: paid-ads conversion destinations. Pixel IDs are public-by-design values the
  // browser needs; tokens are server-only and never leave the API.
  "ga-measurement-api-secret": {
    label: "Google Analytics Measurement Protocol APIシークレット",
    envName: "GA_MEASUREMENT_API_SECRET",
  },
  "meta-pixel-id": { label: "Meta ピクセルID", envName: "META_PIXEL_ID" },
  "meta-capi-access-token": { label: "Meta Conversions API アクセストークン", envName: "META_CAPI_ACCESS_TOKEN" },
  "tiktok-pixel-id": { label: "TikTok ピクセルID", envName: "TIKTOK_PIXEL_ID" },
  "tiktok-access-token": { label: "TikTok Events API アクセストークン", envName: "TIKTOK_ACCESS_TOKEN" },
  "google-ads-id": { label: "Google Ads コンバージョンID (AW-)", envName: "GOOGLE_ADS_ID" },
  // Optional: enables the browser-side gtag purchase conversion (send_to AW-xxx/label).
  // Without it Google Ads still imports GA4's purchase via the account link.
  "google-ads-conversion-label": { label: "Google Ads コンバージョンラベル", envName: "GOOGLE_ADS_CONVERSION_LABEL" },
} as const;

export type ManagedSecretName = keyof typeof managedSecretDefinitions;

const keyCache = new Map<ManagedSecretName, { value: string | null; expiresAt: number }>();
const cacheTtlMs = 5_000;

function encryptionKey() {
  const root = process.env.BETTER_AUTH_SECRET;
  if (!root) throw new Error("BETTER_AUTH_SECRET is required to encrypt managed provider keys");
  return createHash("sha256").update(`adsurf-admin-secrets:v1\0${root}`).digest();
}

function encrypt(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

function decrypt(record: { ciphertext: string; iv: string; authTag: string }) {
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(record.iv, "base64"));
  decipher.setAuthTag(Buffer.from(record.authTag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(record.ciphertext, "base64")), decipher.final()]).toString("utf8");
}

export function isManagedSecretName(name: string): name is ManagedSecretName {
  return Object.prototype.hasOwnProperty.call(managedSecretDefinitions, name);
}

export async function getManagedSecret(name: ManagedSecretName) {
  const cached = keyCache.get(name);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const [record] = await db.select().from(adminSecrets).where(eq(adminSecrets.name, name)).limit(1);
  const value = record ? decrypt(record) : process.env[managedSecretDefinitions[name].envName]?.trim() || null;
  keyCache.set(name, { value, expiresAt: Date.now() + cacheTtlMs });
  return value;
}

export async function getManagedSecretStatus(name: ManagedSecretName) {
  const [record] = await db.select().from(adminSecrets).where(eq(adminSecrets.name, name)).limit(1);
  const envValue = process.env[managedSecretDefinitions[name].envName]?.trim() || null;
  const value = record ? decrypt(record) : envValue;
  return {
    name,
    label: managedSecretDefinitions[name].label,
    configured: Boolean(value),
    source: record ? ("admin" as const) : envValue ? ("environment" as const) : null,
    maskedSuffix: value ? value.slice(-4) : null,
    updatedAt: record?.updatedAt?.toISOString() ?? null,
  };
}

export async function saveManagedSecret(name: ManagedSecretName, value: string, updatedBy: string) {
  const encrypted = encrypt(value);
  await db
    .insert(adminSecrets)
    .values({ name, ...encrypted, updatedBy, updatedAt: new Date() })
    .onConflictDoUpdate({ target: adminSecrets.name, set: { ...encrypted, updatedBy, updatedAt: new Date() } });
  keyCache.delete(name);
}

export async function deleteManagedSecret(name: ManagedSecretName) {
  await db.delete(adminSecrets).where(eq(adminSecrets.name, name));
  keyCache.delete(name);
}
