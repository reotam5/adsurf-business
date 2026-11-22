// TRK #58: analytics + ad conversion tracking runtime.
//
// Loads Google Analytics 4, Microsoft Clarity, Meta Pixel and TikTok Pixel ONLY for the
// destinations configured server-side (GET /api/studio/analytics-config; unset = that
// vendor's script is never requested and no events leave the browser). Captures ad click
// IDs (gclid/fbclid/ttclid) on landing and attaches them to checkout requests so the
// server-side purchase conversion (Stripe webhook) can carry them back to the platforms.
//
// Browser events: page_view (SPA), sign_up (once per new account), begin_checkout /
// InitiateCheckout (when a checkout session is created). The purchase event itself is
// server-only (webhook), so browser/server never double-count it.
import { useEffect, useRef, useState } from "react";
import { useRouterState } from "@tanstack/react-router";

export type AnalyticsConfig = {
  googleAnalyticsId: string | null;
  microsoftClarityId: string | null;
  metaPixelId: string | null;
  tiktokPixelId: string | null;
  googleAdsId: string | null;
};

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    fbq?: (...args: unknown[]) => void;
    ttq?: { track: (...args: unknown[]) => void; page: () => void };
    clarity?: (...args: unknown[]) => void;
    __adsurfGoogleAnalyticsId?: string;
    __adsurfClarityProjectId?: string;
    __adsurfMetaPixelId?: string;
    __adsurfTiktokPixelId?: string;
  }
}

// ---------- ad click attribution (last-touch; stored 90 days) ----------

const ATTRIBUTION_KEY = "adsurf:attribution:v1";
const SIGNUP_FIRED_KEY = "adsurf:signup-fired:v1";
const CLICK_ID_PATTERN = /^[\w.:-]{1,200}$/;

export type CheckoutAttribution = {
  gclid?: string;
  fbclid?: string;
  ttclid?: string;
  fbp?: string;
  fbc?: string;
};

function readStoredAttribution(): CheckoutAttribution {
  try {
    const raw = localStorage.getItem(ATTRIBUTION_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { savedAt?: unknown } & CheckoutAttribution;
    if (typeof parsed.savedAt !== "number" || Date.now() - parsed.savedAt > 90 * 24 * 60 * 60 * 1000) return {};
    const out: CheckoutAttribution = {};
    for (const key of ["gclid", "fbclid", "ttclid", "fbp", "fbc"] as const) {
      const value = parsed[key];
      if (typeof value === "string" && CLICK_ID_PATTERN.test(value)) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function readCookie(name: string): string | undefined {
  try {
    const match = document.cookie.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
    const value = match ? decodeURIComponent(match.slice(name.length + 1)) : "";
    return value && CLICK_ID_PATTERN.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

// Capture click IDs from the current URL. Called on module import and on every route
// change; a present ID overwrites the stored one (last-touch), absent IDs never erase.
export function captureAttributionFromLocation(): void {
  try {
    const params = new URLSearchParams(window.location.search);
    const found: Partial<CheckoutAttribution> = {};
    for (const key of ["gclid", "fbclid", "ttclid"] as const) {
      const value = params.get(key);
      if (value && CLICK_ID_PATTERN.test(value)) found[key] = value;
    }
    if (Object.keys(found).length === 0) return;
    const next = { ...readStoredAttribution(), ...found, savedAt: Date.now() };
    localStorage.setItem(ATTRIBUTION_KEY, JSON.stringify(next));
  } catch { /* storage unavailable: attribution is best-effort */ }
}

// Attribution payload for the checkout request: stored click IDs plus the live Meta
// cookies when present. Returns null when there is nothing to report.
export function getCheckoutAttribution(): CheckoutAttribution | null {
  const stored = readStoredAttribution();
  const fbp = readCookie("_fbp") ?? stored.fbp;
  const fbc = readCookie("_fbc") ?? stored.fbc;
  const out: CheckoutAttribution = { ...stored, ...(fbp ? { fbp } : {}), ...(fbc ? { fbc } : {}) };
  return Object.keys(out).length > 0 ? out : null;
}

// ---------- tag loaders (installed at most once, only when configured) ----------

function installGoogleAnalytics(gaId: string, adsId: string | null) {
  if (window.__adsurfGoogleAnalyticsId === gaId) return;
  window.dataLayer = window.dataLayer ?? [];
  // Google's documented gtag bootstrap: the loader consumes queued commands from the
  // function's arguments object.
  window.gtag = window.gtag ?? function () { window.dataLayer?.push(arguments); };
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gaId)}`;
  script.dataset.adsurfGoogleAnalytics = gaId;
  document.head.appendChild(script);
  window.gtag("js", new Date());
  window.gtag("config", gaId, { send_page_view: false });
  // Optional Google Ads (AW-) tag shares the same gtag install; SPA conversions fire as
  // gtag events below. Ads also imports GA4's sign_up/purchase via the account link.
  if (adsId) window.gtag("config", adsId);
  window.__adsurfGoogleAnalyticsId = gaId;
}

function installClarity(id: string) {
  if (window.__adsurfClarityProjectId === id) return;
  window.clarity = window.clarity ?? function (...args: unknown[]) {
    const clarity = window.clarity as ((...items: unknown[]) => void) & { q?: unknown[][] };
    clarity.q = clarity.q ?? [];
    clarity.q.push(args);
  };
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.clarity.ms/tag/${encodeURIComponent(id)}`;
  script.dataset.adsurfClarity = id;
  document.head.appendChild(script);
  window.__adsurfClarityProjectId = id;
}

function installMetaPixel(id: string) {
  if (window.__adsurfMetaPixelId === id) return;
  // Meta's documented pixel bootstrap (queueing stub until fbevents.js loads).
  const w = window as unknown as { fbq?: any; _fbq?: any };
  if (!w.fbq) {
    const fbq: any = function (...args: unknown[]) { fbq.queue ? fbq.queue.push(args) : fbq.callMethod?.(...args); };
    fbq.queue = [];
    fbq.loaded = true;
    fbq.version = "2.0";
    w.fbq = fbq;
    w._fbq = fbq;
    const script = document.createElement("script");
    script.async = true;
    script.src = "https://connect.facebook.net/en_US/fbevents.js";
    script.dataset.adsurfMetaPixel = id;
    document.head.appendChild(script);
  }
  w.fbq("init", id);
  w.fbq("track", "PageView");
  window.__adsurfMetaPixelId = id;
}

function installTikTokPixel(id: string) {
  if (window.__adsurfTiktokPixelId === id) return;
  // TikTok's documented pixel bootstrap (queueing stub until events.js loads).
  const w = window as any;
  const ttq = (w.ttq = w.ttq ?? []);
  ttq.methods = ["page", "track", "identify", "instances", "debug", "on", "off", "once", "ready", "alias", "group", "enableCookie", "disableCookie", "holdConsent", "revokeConsent", "grantConsent"];
  ttq.setAndDefer = (target: any, method: string) => {
    target[method] = (...args: unknown[]) => { target.push([method, ...args]); };
  };
  for (const method of ttq.methods) ttq.setAndDefer(ttq, method);
  ttq.load = (sdkId: string) => {
    const script = document.createElement("script");
    script.async = true;
    script.src = `https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(sdkId)}&lib=ttq`;
    script.dataset.adsurfTiktokPixel = sdkId;
    const first = document.getElementsByTagName("script")[0];
    first?.parentNode?.insertBefore(script, first);
  };
  ttq.load(id);
  ttq.page();
  window.__adsurfTiktokPixelId = id;
}

// ---------- events (no-ops until the matching tag is installed) ----------

// Exported for the fixture harness; not part of the app UI surface.
export function safeAnalyticsPath(pathname: string) {
  // Never send workflow or document ids to third parties.
  if (/^\/studio\/[^/]+$/.test(pathname)) return "/studio/:workflowId";
  if (/^\/w\/[^/]+$/.test(pathname)) return "/w/:workflowId";
  return pathname || "/";
}

function trackPageView(pathname: string) {
  const pagePath = safeAnalyticsPath(pathname);
  try {
    if (window.__adsurfGoogleAnalyticsId) {
      window.gtag?.("event", "page_view", {
        page_path: pagePath,
        page_location: `${window.location.origin}${pagePath}`,
        page_title: document.title,
      });
    }
    if (window.__adsurfMetaPixelId) window.fbq?.("track", "PageView");
    if (window.__adsurfTiktokPixelId) window.ttq?.page?.();
  } catch { /* analytics must never break the app */ }
}

// sign_up: fired once per new account (account created within the last 15 minutes),
// deduplicated per user id in this browser. Covers email and Google sign-up uniformly.
const SIGNUP_WINDOW_MS = 15 * 60 * 1000;
export function trackSignupIfNewAccount(user: { id: string; createdAt?: string | Date } | null | undefined): void {
  try {
    if (!user?.id || !user.createdAt) return;
    const created = new Date(user.createdAt).getTime();
    if (!Number.isFinite(created) || Date.now() - created > SIGNUP_WINDOW_MS) return;
    if (localStorage.getItem(SIGNUP_FIRED_KEY) === user.id) return;
    localStorage.setItem(SIGNUP_FIRED_KEY, user.id);
    if (window.__adsurfGoogleAnalyticsId) window.gtag?.("event", "sign_up");
    if (window.__adsurfMetaPixelId) window.fbq?.("track", "CompleteRegistration");
    if (window.__adsurfTiktokPixelId) window.ttq?.track?.("CompleteRegistration");
  } catch { /* best-effort */ }
}

// begin_checkout: fired when a checkout session was just created. No value is sent from
// the browser (the server-side purchase event carries the exact verified amount).
export function trackCheckoutStart(itemKey: string): void {
  try {
    if (!itemKey) return;
    if (window.__adsurfGoogleAnalyticsId) window.gtag?.("event", "begin_checkout", { currency: "USD", items: [{ item_id: itemKey }] });
    if (window.__adsurfMetaPixelId) window.fbq?.("track", "InitiateCheckout", { content_ids: [itemKey], content_type: "product", currency: "USD" });
    if (window.__adsurfTiktokPixelId) window.ttq?.track?.("InitiateCheckout", { content_id: itemKey, content_type: "product", currency: "USD" });
  } catch { /* best-effort */ }
}

// Capture attribution as early as module evaluation (before React mounts), so a landing
// with click IDs is recorded even if the visitor leaves before any route change.
if (typeof window !== "undefined") captureAttributionFromLocation();

// ---------- runtime component (mounted once at the router root) ----------

export function AnalyticsRuntime() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [config, setConfig] = useState<AnalyticsConfig | null>(null);
  const lastPageView = useRef("");

  useEffect(() => {
    let active = true;
    void fetch("/api/studio/analytics-config", { cache: "no-store", credentials: "omit" })
      .then((response) => (response.ok ? response.json() : null))
      .then((value) => {
        if (!active) return;
        setConfig({
          googleAnalyticsId: typeof value?.googleAnalyticsId === "string" ? value.googleAnalyticsId : null,
          microsoftClarityId: typeof value?.microsoftClarityId === "string" ? value.microsoftClarityId : null,
          metaPixelId: typeof value?.metaPixelId === "string" ? value.metaPixelId : null,
          tiktokPixelId: typeof value?.tiktokPixelId === "string" ? value.tiktokPixelId : null,
          googleAdsId: typeof value?.googleAdsId === "string" ? value.googleAdsId : null,
        });
      })
      .catch(() => { if (active) setConfig({ googleAnalyticsId: null, microsoftClarityId: null, metaPixelId: null, tiktokPixelId: null, googleAdsId: null }); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    captureAttributionFromLocation();
    if (!config) return;
    if (config.googleAnalyticsId) installGoogleAnalytics(config.googleAnalyticsId, config.googleAdsId);
    if (config.microsoftClarityId) installClarity(config.microsoftClarityId);
    if (config.metaPixelId) installMetaPixel(config.metaPixelId);
    if (config.tiktokPixelId) installTikTokPixel(config.tiktokPixelId);
    const pagePath = safeAnalyticsPath(pathname);
    if (lastPageView.current !== pagePath) {
      lastPageView.current = pagePath;
      trackPageView(pathname);
    }
  }, [config, pathname]);

  return null;
}
