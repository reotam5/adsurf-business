// TRK #58: analytics/conversion destination configuration.
//
// Public route exposes ONLY the browser-side IDs (GA measurement id, Clarity project id,
// Meta/TikTok pixel ids, Google Ads AW- id). These are public by design: they appear in
// any page's injected tags. Server tokens (CAPI/TikTok/GA4 MP) are never returned by any
// route; the admin status view shows only masked suffixes, same as other managed secrets.
import type { FastifyInstance } from "fastify";
import { refreshAdminState } from "./admin-state.js";
import { requireUser, requireAdmin } from "./access.js";
import { StudioError } from "./types.js";
import {
  getManagedSecret,
  getManagedSecretStatus,
  saveManagedSecret,
  deleteManagedSecret,
  isManagedSecretName,
  type ManagedSecretName,
} from "../admin-secrets.js";

// The destinations an admin may manage through this route, with per-key validation.
const INTEGRATION_RULES: Record<string, { pattern: RegExp; hint: string }> = {
  "google-analytics-id": { pattern: /^G-[A-Z0-9]{6,16}$/i, hint: "G-XXXXXXXXXX 形式の測定IDを入力してください" },
  "ga-measurement-api-secret": {
    pattern: /^[\w-]{8,128}$/,
    hint: "Measurement Protocol のAPIシークレットを入力してください",
  },
  "microsoft-clarity-id": { pattern: /^[A-Za-z0-9]{6,32}$/, hint: "ClarityのプロジェクトIDを入力してください" },
  "meta-pixel-id": { pattern: /^\d{8,25}$/, hint: "Metaピクセルの数字IDを入力してください" },
  "meta-capi-access-token": {
    pattern: /^[\w-]{20,512}$/,
    hint: "Meta Conversions APIのアクセストークンを入力してください",
  },
  "tiktok-pixel-id": { pattern: /^[A-Z0-9]{16,32}$/i, hint: "TikTokピクセルIDを入力してください" },
  "tiktok-access-token": {
    pattern: /^[A-Fa-f0-9]{32,128}$/,
    hint: "TikTok Events APIのアクセストークンを入力してください",
  },
  "google-ads-id": { pattern: /^AW-\d{6,15}$/, hint: "AW-から始まるGoogle AdsのコンバージョンIDを入力してください" },
  "google-ads-conversion-label": {
    pattern: /^[A-Za-z0-9_-]{3,64}$/,
    hint: "Google Adsのコンバージョンラベルを入力してください",
  },
};

const INTEGRATION_NAMES = Object.keys(INTEGRATION_RULES);

async function principal(req: any) {
  await refreshAdminState();
  const user = await requireUser(req);
  requireAdmin(user);
  return user;
}

export function registerIntegrationRoutes(app: FastifyInstance) {
  // Public, no-auth: the SPA fetches this once at boot to decide which tags to load.
  // Null means "not configured" and the client loads nothing for that destination.
  app.get("/api/studio/analytics-config", async () => {
    const [googleAnalyticsId, microsoftClarityId, metaPixelId, tiktokPixelId, googleAdsId, googleAdsConversionLabel] =
      await Promise.all([
        getManagedSecret("google-analytics-id"),
        getManagedSecret("microsoft-clarity-id"),
        getManagedSecret("meta-pixel-id"),
        getManagedSecret("tiktok-pixel-id"),
        getManagedSecret("google-ads-id"),
        getManagedSecret("google-ads-conversion-label"),
      ]);
    // The conversion label is public-by-design like the pixel ids: it appears in the
    // gtag send_to of any browser-side Ads conversion.
    return { googleAnalyticsId, microsoftClarityId, metaPixelId, tiktokPixelId, googleAdsId, googleAdsConversionLabel };
  });

  app.get("/api/studio/admin/integrations", async (req: any) => {
    await principal(req);
    const names = INTEGRATION_NAMES.filter((n): n is ManagedSecretName => isManagedSecretName(n));
    return { integrations: await Promise.all(names.map((n) => getManagedSecretStatus(n))) };
  });

  app.put("/api/studio/admin/integrations/:name", async (req: any) => {
    const user = await principal(req);
    const name = String(req.params.name);
    const rule = INTEGRATION_RULES[name];
    if (!rule || !isManagedSecretName(name))
      throw new StudioError(404, "unknown_integration", "この連携キーは管理できません");
    const value = typeof req.body?.value === "string" ? req.body.value.trim() : "";
    if (!rule.pattern.test(value)) throw new StudioError(400, "invalid_integration_value", rule.hint);
    await saveManagedSecret(name, value, user.id);
    req.log?.info?.({ name }, "admin integration updated");
    return { integration: await getManagedSecretStatus(name) };
  });

  app.delete("/api/studio/admin/integrations/:name", async (req: any) => {
    await principal(req);
    const name = String(req.params.name);
    if (!INTEGRATION_RULES[name] || !isManagedSecretName(name))
      throw new StudioError(404, "unknown_integration", "この連携キーは管理できません");
    await deleteManagedSecret(name);
    req.log?.info?.({ name }, "admin integration cleared");
    return { integration: await getManagedSecretStatus(name) };
  });
}
