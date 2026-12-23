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
  googleAdsConversionLabel: string | null;
};

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    fbq?: (...args: unknown[]) => void;
    ttq?: { track: (...args: unknown[]) => void; page: () => void };
    clarity?: (...args: unknown[]) => void;
    __adsurfGtagScriptId?: string;
    __adsurfGoogleAnalyticsId?: string;
    __adsurfClarityProjectId?: string;
    __adsurfMetaPixelId?: string;
    __adsurfTiktokPixelId?: string;
    __adsurfAnalyticsConfig?: AnalyticsConfig;
    __adsurfAnalyticsConfigFailed?: boolean;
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
  ga_cid?: string;
};

function readStoredAttribution(): CheckoutAttribution {
  try {
    const raw = localStorage.getItem(ATTRIBUTION_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { savedAt?: unknown } & CheckoutAttribution;
    if (typeof parsed.savedAt !== "number" || Date.now() - parsed.savedAt > 90 * 24 * 60 * 60 * 1000) return {};
    const out: CheckoutAttribution = {};
    for (const key of ["gclid", "fbclid", "ttclid", "fbp", "fbc", "ga_cid"] as const) {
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
    const match = document.cookie
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${name}=`));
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
  } catch {
    /* storage unavailable: attribution is best-effort */
  }
}

// The browser's GA4 client id from the _ga cookie ("GA1.<level>.<a>.<b>" -> "<a>.<b>").
// Sent with checkout attribution so the server-side purchase event can reuse it and the
// purchase joins the same GA4 user as this browser's page views.
function readGaClientId(): string | undefined {
  const raw = readCookie("_ga");
  if (!raw) return undefined;
  const parts = raw.split(".");
  if (parts.length < 3) return undefined;
  const cid = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  return CLICK_ID_PATTERN.test(cid) ? cid : undefined;
}

// Attribution payload for the checkout request: stored click IDs plus the live Meta and
// GA cookies when present. Returns null when there is nothing to report.
export function getCheckoutAttribution(): CheckoutAttribution | null {
  const stored = readStoredAttribution();
  const fbp = readCookie("_fbp") ?? stored.fbp;
  const fbc = readCookie("_fbc") ?? stored.fbc;
  const ga_cid = readGaClientId() ?? stored.ga_cid;
  const out: CheckoutAttribution = {
    ...stored,
    ...(fbp ? { fbp } : {}),
    ...(fbc ? { fbc } : {}),
    ...(ga_cid ? { ga_cid } : {}),
  };
  return Object.keys(out).length > 0 ? out : null;
}

// ---------- tag loaders (installed at most once, only when configured) ----------

// One shared gtag install serves GA4 and/or the Google Ads (AW-) tag: an AW-only config
// still loads gtag.js so Ads conversions can fire. Each configured id gets its own
// gtag("config"); the GA marker gates GA4 events below.
function installGtag(gaId: string | null, adsId: string | null) {
  const scriptId = gaId ?? adsId;
  if (!scriptId) return;
  if (window.__adsurfGtagScriptId !== scriptId) {
    window.dataLayer = window.dataLayer ?? [];
    // Google's documented gtag bootstrap: the loader consumes queued commands from the
    // function's arguments object.
    window.gtag =
      window.gtag ??
      function () {
        window.dataLayer?.push(arguments);
      };
    const script = document.createElement("script");
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(scriptId)}`;
    script.dataset.adsurfGtag = scriptId;
    document.head.appendChild(script);
    window.gtag("js", new Date());
    if (gaId) window.gtag("config", gaId, { send_page_view: false });
    // Optional Google Ads (AW-) tag shares the same gtag install; SPA conversions fire as
    // gtag events below. Ads also imports GA4's sign_up/purchase via the account link.
    if (adsId) window.gtag("config", adsId);
    window.__adsurfGtagScriptId = scriptId;
  }

  if (gaId) window.__adsurfGoogleAnalyticsId = gaId;
}

function installClarity(id: string) {
  if (window.__adsurfClarityProjectId === id) return;
  window.clarity =
    window.clarity ??
    function (...args: unknown[]) {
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
    const fbq: any = function (...args: unknown[]) {
      fbq.queue ? fbq.queue.push(args) : fbq.callMethod?.(...args);
    };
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
  // No PageView here: trackPageView (below) emits the single deduped PageView per route,
  // including the landing route right after install.
  window.__adsurfMetaPixelId = id;
}

function installTikTokPixel(id: string) {
  if (window.__adsurfTiktokPixelId === id) return;
  // TikTok's documented pixel bootstrap (queueing stub until events.js loads).
  const w = window as any;
  const ttq = (w.ttq = w.ttq ?? []);
  ttq.methods = [
    "page",
    "track",
    "identify",
    "instances",
    "debug",
    "on",
    "off",
    "once",
    "ready",
    "alias",
    "group",
    "enableCookie",
    "disableCookie",
    "holdConsent",
    "revokeConsent",
    "grantConsent",
  ];
  ttq.setAndDefer = (target: any, method: string) => {
    target[method] = (...args: unknown[]) => {
      target.push([method, ...args]);
    };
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
  // No ttq.page() here: trackPageView (below) emits the single deduped page event.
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
  } catch {
    /* analytics must never break the app */
  }
}

// sign_up: fired once per new account (account created within the last 15 minutes),
// deduplicated per user id in this browser (an account switch A->B->A fires for A and B
// once each). Covers email and Google sign-up uniformly. Never MARKED before at least one
// destination tag is installed: a slow analytics-config fetch would otherwise burn the
// one-shot marker and lose the signup; the app re-invokes this when tags report ready.
const SIGNUP_WINDOW_MS = 15 * 60 * 1000;

export function trackSignupIfNewAccount(user: { id: string; createdAt?: string | Date } | null | undefined): void {
  try {
    if (!user?.id || !user.createdAt) return;
    const created = new Date(user.createdAt).getTime();
    if (!Number.isFinite(created) || Date.now() - created > SIGNUP_WINDOW_MS) return;
    if (!window.__adsurfGoogleAnalyticsId && !window.__adsurfMetaPixelId && !window.__adsurfTiktokPixelId) return;
    const raw = localStorage.getItem(SIGNUP_FIRED_KEY);
    let fired: string[] = [];
    try {
      const parsed = JSON.parse(raw ?? "[]");
      if (Array.isArray(parsed)) fired = parsed.filter((x): x is string => typeof x === "string");
      else if (typeof parsed === "string") fired = [parsed]; // legacy single-id marker
    } catch {
      if (raw) fired = [raw];
    }

    if (fired.includes(user.id)) return;
    if (window.__adsurfGoogleAnalyticsId) window.gtag?.("event", "sign_up");
    if (window.__adsurfMetaPixelId) window.fbq?.("track", "CompleteRegistration");
    if (window.__adsurfTiktokPixelId) window.ttq?.track?.("CompleteRegistration");
    fired.push(user.id);
    localStorage.setItem(SIGNUP_FIRED_KEY, JSON.stringify(fired.slice(-20)));
  } catch {
    /* best-effort */
  }
}

// begin_checkout: fired when a checkout session was created, deduplicated by session id so
// resuming the SAME open session never double-counts the funnel step. The value comes from
// the server's checkout response (verified catalog amount) - the browser never invents prices.
// Like sign_up, the marker is never written before a destination tag exists: an early
// checkout while the config is still loading stays pending and the runtime drains it once
// the tags are installed (slow config never loses the funnel step).
const CHECKOUT_STARTED_KEY = "adsurf:checkout-started:v1";
const CHECKOUT_PENDING_KEY = "adsurf:checkout-pending:v1";

function readJsonArray(key: string): unknown[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readIdMarker(key: string): string[] {
  return readJsonArray(key).filter((x): x is string => typeof x === "string");
}

// Pending queues are a short-lived bridge across a config load, not permanent storage:
// entries older than a day are dropped (a tag that never showed up for 24h will not
// retroactively count that funnel step). Entries without a timestamp predate the cap
// and are kept until their next drain.
const PENDING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function prunePending<T extends { queuedAt?: unknown }>(entries: T[]): T[] {
  const now = Date.now();
  return entries.filter((e) => typeof e?.queuedAt !== "number" || now - e.queuedAt < PENDING_MAX_AGE_MS);
}

const anyEventDestination = () =>
  !!(window.__adsurfGoogleAnalyticsId || window.__adsurfMetaPixelId || window.__adsurfTiktokPixelId);

export function trackCheckoutStart(
  itemKey: string,
  opts?: { sessionId?: string; amountMinor?: number; currency?: string },
): void {
  try {
    if (!itemKey) return;
    if (!anyEventDestination()) {
      // Stash only while the config is UNRESOLVED: a resolved config with every
      // destination off means drop, not queue (nothing will ever drain it).
      if (window.__adsurfAnalyticsConfig === undefined && opts?.sessionId) {
        const pending = prunePending(readJsonArray(CHECKOUT_PENDING_KEY) as Array<Record<string, unknown>>);
        if (!pending.some((p) => p?.sessionId === opts.sessionId)) {
          pending.push({ itemKey, ...opts, queuedAt: Date.now() });
          localStorage.setItem(CHECKOUT_PENDING_KEY, JSON.stringify(pending.slice(-20)));
        }
      }

      return;
    }

    if (opts?.sessionId) {
      const started = readIdMarker(CHECKOUT_STARTED_KEY);
      if (started.includes(opts.sessionId)) return;
      started.push(opts.sessionId);
      localStorage.setItem(CHECKOUT_STARTED_KEY, JSON.stringify(started.slice(-50)));
    }

    const value = typeof opts?.amountMinor === "number" && opts.amountMinor > 0 ? opts.amountMinor / 100 : undefined;
    const currency = (opts?.currency ?? "usd").toUpperCase();
    if (window.__adsurfGoogleAnalyticsId)
      window.gtag?.("event", "begin_checkout", {
        currency,
        ...(value !== undefined ? { value } : {}),
        items: [{ item_id: itemKey, ...(value !== undefined ? { price: value } : {}), quantity: 1 }],
      });
    if (window.__adsurfMetaPixelId)
      window.fbq?.("track", "InitiateCheckout", {
        content_ids: [itemKey],
        content_type: "product",
        currency,
        ...(value !== undefined ? { value } : {}),
      });
    if (window.__adsurfTiktokPixelId)
      window.ttq?.track?.("InitiateCheckout", {
        content_id: itemKey,
        content_type: "product",
        currency,
        ...(value !== undefined ? { value } : {}),
      });
  } catch {
    /* best-effort */
  }
}

// Drain events that arrived before their tags existed. Called by the runtime right after
// installs; each tracker re-checks readiness and applies its own dedupe.
function drainPendingCheckoutStarts(): void {
  try {
    const pending = prunePending(
      readJsonArray(CHECKOUT_PENDING_KEY) as Array<{
        itemKey?: unknown;
        sessionId?: string;
        amountMinor?: number;
        currency?: string;
        queuedAt?: number;
      }>,
    );
    if (pending.length === 0) {
      localStorage.removeItem(CHECKOUT_PENDING_KEY);
      return;
    }

    localStorage.removeItem(CHECKOUT_PENDING_KEY);
    for (const p of pending)
      if (p && typeof p.itemKey === "string")
        trackCheckoutStart(p.itemKey, p as { sessionId?: string; amountMinor?: number; currency?: string });
  } catch {
    /* best-effort */
  }
}

// Google Ads (AW-) purchase conversion, fired only after the SERVER verified fulfillment
// (checkout-completion controller). Deduped by Stripe session id locally, and Google
// dedupes again on transaction_id. The matching value/identity-rich purchase also goes
// server-side via the webhook; both share that transaction id.
const ADS_CONVERSION_FIRED_KEY = "adsurf:ads-conversion-fired:v1";
const ADS_CONVERSION_PENDING_KEY = "adsurf:ads-conversion-pending:v1";

export function trackAdsPurchaseConversion(sessionId: string): void {
  try {
    if (!sessionId) return;
    const config = window.__adsurfAnalyticsConfig;
    if (config === undefined) {
      // Config still loading (cold return page where reconcile wins the race) or its
      // fetch failed (__adsurfAnalyticsConfigFailed): keep the VERIFIED session pending
      // either way - the next load retries the fetch and drains. A RESOLVED config
      // without the Ads destination drops below; a transient failure must not.
      const pending = prunePending(
        readJsonArray(ADS_CONVERSION_PENDING_KEY) as Array<{ sessionId?: unknown; queuedAt?: number }>,
      );
      if (!pending.some((p) => p?.sessionId === sessionId)) {
        pending.push({ sessionId, queuedAt: Date.now() });
        localStorage.setItem(ADS_CONVERSION_PENDING_KEY, JSON.stringify(pending.slice(-20)));
      }

      return;
    }

    const adsId = config.googleAdsId;
    const label = config.googleAdsConversionLabel;
    if (!adsId || !label || !window.gtag) return; // destination configured off: drop
    const fired = readIdMarker(ADS_CONVERSION_FIRED_KEY);
    if (fired.includes(sessionId)) return;
    fired.push(sessionId);
    localStorage.setItem(ADS_CONVERSION_FIRED_KEY, JSON.stringify(fired.slice(-50)));
    window.gtag("event", "conversion", { send_to: `${adsId}/${label}`, transaction_id: sessionId });
  } catch {
    /* best-effort */
  }
}

function drainPendingAdsConversions(): void {
  try {
    const pending = prunePending(
      readJsonArray(ADS_CONVERSION_PENDING_KEY) as Array<{ sessionId?: unknown; queuedAt?: number }>,
    );
    if (pending.length === 0) {
      localStorage.removeItem(ADS_CONVERSION_PENDING_KEY);
      return;
    }

    localStorage.removeItem(ADS_CONVERSION_PENDING_KEY);
    for (const p of pending) if (p && typeof p.sessionId === "string") trackAdsPurchaseConversion(p.sessionId);
  } catch {
    /* best-effort */
  }
}

// Pending events belong to the account that created them: after a sign-out/sign-in on
// the same browser, account B must never fire account A's queued begin_checkout or
// verified purchase conversion under B's session. The last-seen user id lives in
// localStorage (survives page loads and works across tabs); a different non-null id
// clears both queues. Called by the session effect before any event fires.
const SESSION_USER_KEY = "adsurf:analytics-session-user:v1";

export function resetPendingOnAccountSwitch(userId: string | null | undefined): void {
  try {
    if (!userId) return;
    const last = localStorage.getItem(SESSION_USER_KEY);
    if (last && last !== userId) {
      localStorage.removeItem(CHECKOUT_PENDING_KEY);
      localStorage.removeItem(ADS_CONVERSION_PENDING_KEY);
    }

    localStorage.setItem(SESSION_USER_KEY, userId);
  } catch {
    /* best-effort */
  }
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
      .then((response) => {
        // A non-OK response is an outage, not "all destinations off": route it to the
        // failure path so pending verified conversions are retained, not drained away.
        if (!response.ok) throw new Error(`analytics-config ${response.status}`);
        return response.json();
      })
      .then((value) => {
        if (!active) return;
        setConfig({
          googleAnalyticsId: typeof value?.googleAnalyticsId === "string" ? value.googleAnalyticsId : null,
          microsoftClarityId: typeof value?.microsoftClarityId === "string" ? value.microsoftClarityId : null,
          metaPixelId: typeof value?.metaPixelId === "string" ? value.metaPixelId : null,
          tiktokPixelId: typeof value?.tiktokPixelId === "string" ? value.tiktokPixelId : null,
          googleAdsId: typeof value?.googleAdsId === "string" ? value.googleAdsId : null,
          googleAdsConversionLabel:
            typeof value?.googleAdsConversionLabel === "string" ? value.googleAdsConversionLabel : null,
        });
      })
      .catch(() => {
        // Fetch failure is NOT "all destinations off": marking it resolved would drain
        // and delete pending verified conversions. Stay unresolved (no setConfig, no
        // drains) so queues are retained for the next load's retry; the 24h age cap
        // bounds them. The flag is diagnostic for the trackers' comments and tests.
        if (active) window.__adsurfAnalyticsConfigFailed = true;
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    captureAttributionFromLocation();
    if (!config) return;
    if (config.googleAnalyticsId || config.googleAdsId) installGtag(config.googleAnalyticsId, config.googleAdsId);
    if (config.microsoftClarityId) installClarity(config.microsoftClarityId);
    if (config.metaPixelId) installMetaPixel(config.metaPixelId);
    if (config.tiktokPixelId) installTikTokPixel(config.tiktokPixelId);
    window.__adsurfAnalyticsConfig = config;
    // Tags are installed: drain events that arrived before they existed (Ads purchase
    // conversion, begin_checkout), then let pending signup tracking fire.
    drainPendingAdsConversions();
    drainPendingCheckoutStarts();
    window.dispatchEvent(new Event("adsurf:analytics-ready"));
    // Dedupe on the RAW pathname: scrubbing is for outbound payloads only, and two
    // different studio/w pages must each count a page view.
    if (lastPageView.current !== pathname) {
      lastPageView.current = pathname;
      trackPageView(pathname);
    }
  }, [config, pathname]);

  return null;
}
