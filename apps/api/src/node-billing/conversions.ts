// TRK #58: server-side purchase conversion dispatch to ad platforms.
//
// Fires AFTER a verified billing fulfillment commits (pack grant / plan sale bind /
// renewal invoice). The caller passes only already-verified facts (amounts from the
// catalog/binding, never raw event payload arithmetic). Dispatch is best-effort and
// post-commit: it must never fail, delay or roll back a grant, so every call site
// uses fire-and-forget with a logged catch.
//
// Destinations (each inert until its managed secret is configured):
// - Meta Conversions API (CAPI):   meta-pixel-id + meta-capi-access-token
// - TikTok Events API:             tiktok-pixel-id + tiktok-access-token
// - GA4 Measurement Protocol:      google-analytics-id + ga-measurement-api-secret
// Google/YouTube Ads receives the same purchase via its GA4 link (import) or the
// optional browser-side AW- tag; no Google Ads API write happens here.
//
// Endpoint base URLs default to the official APIs and are overridable by env ONLY so
// the isolated test harness can point dispatch at a local stub receiver. Access tokens
// are never logged; only destination names and event ids appear in logs.
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { getManagedSecret } from "../admin-secrets.js";
import { users } from "../db/schema.js";
import { applyEntry } from "./ledger.js";

// db/index throws without DATABASE_URL at import time, and the fixture harness imports
// this module without a database - so every DB touch goes through this lazy accessor.
async function conversionsDb() {
  const { db } = await import("../db/index.js");
  return db;
}

export type ConversionClickIds = {
  gclid?: string | null;
  fbclid?: string | null;
  ttclid?: string | null;
  fbp?: string | null;
  fbc?: string | null;
  // GA4 client id from the browser's _ga cookie ("GA1.2.<a>.<b>" -> "<a>.<b>"), so the
  // server-side purchase joins the same GA4 user as the browser's page views.
  ga_cid?: string | null;
};

export type PurchaseConversion = {
  eventId: string; // deterministic: Stripe session id (first purchase/pack) or invoice id (renewal)
  userId: string;
  email?: string | null;
  valueUsd: number; // dollars, from verified catalog/binding facts
  currency: "usd";
  itemKey: string;
  kind: "pack" | "plan" | "plan_renewal";
  clickIds?: ConversionClickIds | null;
  occurredAt?: Date;
  // Durable exactly-once claim key (Stripe invoice id for renewals). When set, the
  // dispatch claims it inside the background job itself, so webhook call sites never
  // await the claim in the Stripe response path.
  claimDedupeKey?: string;
};

type Log = (level: "warn" | "error", obj: Record<string, unknown>, msg: string) => void;

const noopLog: Log = () => {};

const DISPATCH_TIMEOUT_MS = 5_000;

const sha256 = (value: string) => createHash("sha256").update(value.trim().toLowerCase()).digest("hex");

// Meta derives fbc from fbclid when the browser cookie is absent: "fb.1.<ms>.<fbclid>".
function metaFbc(clickIds: ConversionClickIds | null | undefined): string | undefined {
  if (clickIds?.fbc) return clickIds.fbc;
  if (clickIds?.fbclid) return `fb.1.${Date.now()}.${clickIds.fbclid}`;
  return undefined;
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ ok: boolean; status: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISPATCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return { ok: res.ok, status: res.status };
  } finally {
    clearTimeout(timer);
  }
}

async function dispatchMeta(
  pixelId: string,
  token: string,
  input: PurchaseConversion,
  eventTimeSec: number,
): Promise<void> {
  const base = process.env.ADSURF_CONVERSIONS_META_BASE_URL ?? "https://graph.facebook.com/v21.0";
  const userData: Record<string, unknown> = {};
  if (input.email) userData.em = [sha256(input.email)];
  const fbc = metaFbc(input.clickIds);
  if (fbc) userData.fbc = fbc;
  if (input.clickIds?.fbp) userData.fbp = input.clickIds.fbp;
  userData.external_id = [sha256(input.userId)];
  const body = {
    data: [
      {
        event_name: "Purchase",
        event_time: eventTimeSec,
        event_id: input.eventId,
        action_source: "website",
        user_data: userData,
        custom_data: { currency: input.currency.toUpperCase(), value: input.valueUsd },
      },
    ],
  };
  const res = await postJson(
    `${base}/${encodeURIComponent(pixelId)}/events?access_token=${encodeURIComponent(token)}`,
    body,
  );
  if (!res.ok) throw new Error(`meta_capi_http_${res.status}`);
}

async function dispatchTikTok(
  pixelId: string,
  token: string,
  input: PurchaseConversion,
  eventTimeSec: number,
): Promise<void> {
  const base = process.env.ADSURF_CONVERSIONS_TIKTOK_BASE_URL ?? "https://business-api.tiktok.com/open_api/v1.3";
  const user: Record<string, unknown> = {};
  if (input.email) user.email = sha256(input.email);
  if (input.clickIds?.ttclid) user.ttclid = input.clickIds.ttclid;
  user.external_id = sha256(input.userId);
  const body = {
    event_source: "web",
    event_source_id: pixelId,
    data: [
      {
        event: "CompletePayment",
        event_time: eventTimeSec,
        event_id: input.eventId,
        user,
        properties: {
          currency: input.currency.toUpperCase(),
          value: input.valueUsd,
          content_type: "product",
          content_name: input.itemKey,
        },
      },
    ],
  };
  const res = await postJson(`${base}/event/track/`, body, { "Access-Token": token });
  if (!res.ok) throw new Error(`tiktok_events_http_${res.status}`);
}

async function dispatchGa4(measurementId: string, apiSecret: string, input: PurchaseConversion): Promise<void> {
  const base = process.env.ADSURF_CONVERSIONS_GA_BASE_URL ?? "https://www.google-analytics.com/mp/collect";
  const body = {
    // Prefer the browser's real GA4 client id so the purchase lands on the same user as
    // their page views; fall back to a stable synthetic id when no tag ever ran.
    client_id: input.clickIds?.ga_cid ?? `server.${input.userId}`,
    events: [
      {
        name: "purchase",
        params: {
          currency: input.currency.toUpperCase(),
          value: input.valueUsd,
          transaction_id: input.eventId,
          // gclid lets the GA4/Google Ads link attribute this purchase to the ad click.
          ...(input.clickIds?.gclid ? { gclid: input.clickIds.gclid } : {}),
          items: [{ item_id: input.itemKey, item_name: input.itemKey, price: input.valueUsd, quantity: 1 }],
        },
      },
    ],
  };
  const url = `${base}?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`;
  const res = await postJson(url, body);
  if (!res.ok) throw new Error(`ga4_mp_http_${res.status}`);
}

export type ConversionSecrets = {
  gaId: string | null;
  gaSecret: string | null;
  metaPixel: string | null;
  metaToken: string | null;
  tiktokPixel: string | null;
  tiktokToken: string | null;
};

async function resolveConversionSecrets(): Promise<ConversionSecrets> {
  const [gaId, gaSecret, metaPixel, metaToken, tiktokPixel, tiktokToken] = await Promise.all([
    getManagedSecret("google-analytics-id"),
    getManagedSecret("ga-measurement-api-secret"),
    getManagedSecret("meta-pixel-id"),
    getManagedSecret("meta-capi-access-token"),
    getManagedSecret("tiktok-pixel-id"),
    getManagedSecret("tiktok-access-token"),
  ]);
  return { gaId, gaSecret, metaPixel, metaToken, tiktokPixel, tiktokToken };
}

// Dispatch one verified purchase to every configured destination. Per-destination
// failures are logged and never thrown together: one platform's outage must not mask
// the others. Returns the destination names that accepted, for harness assertions.
// Exported with explicit secrets so the fixture harness drives the real HTTP path
// without a database; production callers use dispatchPurchaseConversion below.
export async function dispatchWithSecrets(
  input: PurchaseConversion,
  secrets: ConversionSecrets,
  log: Log = noopLog,
): Promise<string[]> {
  if (!Number.isFinite(input.valueUsd) || input.valueUsd <= 0) return [];
  const eventTimeSec = Math.floor((input.occurredAt ?? new Date()).getTime() / 1000);
  const jobs: [string, () => Promise<void>][] = [];
  if (secrets.metaPixel && secrets.metaToken)
    jobs.push(["meta", () => dispatchMeta(secrets.metaPixel!, secrets.metaToken!, input, eventTimeSec)]);
  if (secrets.tiktokPixel && secrets.tiktokToken)
    jobs.push(["tiktok", () => dispatchTikTok(secrets.tiktokPixel!, secrets.tiktokToken!, input, eventTimeSec)]);
  if (secrets.gaId && secrets.gaSecret) jobs.push(["ga4", () => dispatchGa4(secrets.gaId!, secrets.gaSecret!, input)]);
  const accepted: string[] = [];
  await Promise.all(
    jobs.map(async ([name, run]) => {
      try {
        await run();
        accepted.push(name);
      } catch (e) {
        log(
          "warn",
          {
            destination: name,
            eventId: input.eventId,
            kind: input.kind,
            err: e instanceof Error ? e.message : String(e),
          },
          "conversion dispatch failed (purchase fulfillment unaffected)",
        );
      }
    }),
  );
  return accepted;
}

// Production entry: resolves managed secrets (DB-backed admin settings, env fallback),
// resolves the buyer email itself, then dispatches. Callers run this AFTER the grant
// commits (fire-and-forget), so a slow or failing user lookup here can never 500 the
// webhook or delay a grant - it only degrades match quality for that one dispatch.
export async function dispatchPurchaseConversion(input: PurchaseConversion, log: Log = noopLog): Promise<string[]> {
  if (input.claimDedupeKey) {
    const claimed = await claimConversionDispatch(input.userId, input.claimDedupeKey);
    if (!claimed) return [];
  }

  let email = input.email ?? null;
  if (!email) {
    try {
      const db = await conversionsDb();
      const [buyer] = await db.select({ email: users.email }).from(users).where(eq(users.id, input.userId));
      email = buyer?.email ?? null;
    } catch {
      email = null; // best-effort: never let attribution plumbing break fulfillment
    }
  }

  return dispatchWithSecrets({ ...input, email }, await resolveConversionSecrets(), log);
}

// Durable exactly-once claim for conversions NOT already gated by a credit grant (plan
// renewals: the monthly grant can be suppressed by an unrelated timer/refresh path).
// A zero-amount ledger marker keyed by the Stripe invoice id: only the first claim across
// webhook/reconcile/replay returns true. Zero amount keeps every balance untouched.
export async function claimConversionDispatch(userId: string, dedupeKey: string): Promise<boolean> {
  try {
    const db = await conversionsDb();
    return await db.transaction(async (tx) => {
      // Same per-user serialization convention as every ledger mutation.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("no key update");
      return applyEntry(tx, {
        userId,
        lot: "plan",
        amount: 0,
        entryType: "conversion_reported",
        idempotencyKey: `conversion_reported:${dedupeKey}`,
        refType: "stripe",
        refId: dedupeKey,
      });
    });
  } catch {
    // A failed claim must not break fulfillment; skipping the dispatch is the safe side.
    return false;
  }
}

// Fire-and-forget wrapper for webhook call sites: never awaited into the grant path.
export function dispatchPurchaseConversionInBackground(input: PurchaseConversion, log: Log = noopLog): void {
  void dispatchPurchaseConversion(input, log).catch((e) => {
    log(
      "warn",
      { eventId: input.eventId, kind: input.kind, err: e instanceof Error ? e.message : String(e) },
      "conversion dispatch failed (purchase fulfillment unaffected)",
    );
  });
}

// Attribution passed from the browser at checkout start. Strictly validated: unknown
// keys rejected, values length-capped (Stripe metadata values cap at 500 chars).
const CLICK_ID_MAX = 200;

export function validateAttribution(raw: unknown): ConversionClickIds | null {
  if (raw == null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: ConversionClickIds = {};
  let any = false;
  for (const key of ["gclid", "fbclid", "ttclid", "fbp", "fbc", "ga_cid"] as const) {
    const value = (raw as Record<string, unknown>)[key];
    if (value == null || value === "") continue;
    if (typeof value !== "string" || value.length > CLICK_ID_MAX || !/^[\w.:-]+$/.test(value)) return null;
    out[key] = value;
    any = true;
  }

  return any ? out : null;
}

export function attributionFromMetadata(
  metadata: Record<string, string | undefined> | null | undefined,
): ConversionClickIds | null {
  if (!metadata) return null;
  const out: ConversionClickIds = {};
  let any = false;
  for (const key of ["gclid", "fbclid", "ttclid", "fbp", "fbc", "ga_cid"] as const) {
    const value = metadata[key];
    if (typeof value === "string" && value) {
      out[key] = value;
      any = true;
    }
  }

  return any ? out : null;
}
