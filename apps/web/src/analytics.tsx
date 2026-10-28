import { useEffect, useRef, useState } from "react";
import { useRouterState } from "@tanstack/react-router";

type AnalyticsConfig = { googleAnalyticsId: string | null; microsoftClarityId: string | null };

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    clarity?: (...args: unknown[]) => void;
    __adsurfGoogleAnalyticsId?: string;
    __adsurfClarityProjectId?: string;
  }
}

function safeAnalyticsPath(pathname: string) {
  if (/^\/projects\/[^/]+$/.test(pathname)) return "/projects/:projectId";
  if (/^\/onboarding\/\d+$/.test(pathname)) return "/onboarding/:step";
  return pathname || "/";
}

function safeReferrer(previousPath: string | null) {
  if (previousPath) return `${window.location.origin}${previousPath}`;
  try {
    const referrer = new URL(document.referrer);
    return referrer.origin === window.location.origin
      ? `${referrer.origin}${safeAnalyticsPath(referrer.pathname)}`
      : referrer.origin;
  } catch {
    return "";
  }
}

function installGoogleAnalytics(id: string) {
  if (window.__adsurfGoogleAnalyticsId === id) return;
  window.dataLayer = window.dataLayer ?? [];
  // Match Google's documented gtag bootstrap: the loader consumes queued
  // commands from the function's arguments object.
  window.gtag = window.gtag ?? function () { window.dataLayer?.push(arguments); };
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
  script.dataset.adsurfGoogleAnalytics = id;
  document.head.appendChild(script);
  window.gtag("js", new Date());
  window.gtag("config", id, {
    send_page_view: false,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });
  window.__adsurfGoogleAnalyticsId = id;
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

export function AnalyticsRuntime() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [config, setConfig] = useState<AnalyticsConfig | null>(null);
  const previousPath = useRef<string | null>(null);
  const lastPageView = useRef("");

  useEffect(() => {
    let active = true;
    void fetch("/api/analytics-config", { cache: "no-store", credentials: "omit" })
      .then((response) => response.ok ? response.json() : null)
      .then((value) => {
        if (active) setConfig(value ? {
          googleAnalyticsId: typeof value.googleAnalyticsId === "string" ? value.googleAnalyticsId : null,
          microsoftClarityId: typeof value.microsoftClarityId === "string" ? value.microsoftClarityId : null,
        } : { googleAnalyticsId: null, microsoftClarityId: null });
      })
      .catch(() => { if (active) setConfig({ googleAnalyticsId: null, microsoftClarityId: null }); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!config) return;
    const pagePath = safeAnalyticsPath(pathname);
    if (config.googleAnalyticsId) {
      installGoogleAnalytics(config.googleAnalyticsId);
      const eventKey = `${config.googleAnalyticsId}:${pagePath}`;
      if (lastPageView.current !== eventKey) {
        window.gtag?.("event", "page_view", {
          page_path: pagePath,
          page_location: `${window.location.origin}${pagePath}`,
          page_referrer: safeReferrer(previousPath.current),
          page_title: document.title,
        });
        lastPageView.current = eventKey;
      }
    }
    if (config.microsoftClarityId) installClarity(config.microsoftClarityId);
    previousPath.current = pagePath;
  }, [config, pathname]);

  return null;
}
