// Durable, request-bound account binding for the OAuth consent UI decision.
// Full design + dist evidence: patches/consent-account-binding.md.
//
//   * display: one binding per signed request (sig). No silent cross-account
//     rebind; same-account re-display (refresh) is fine; a consumed request
//     stays consumed (tombstone) and can never be re-bound.
//   * decision: atomic single-consume WITH the account match inside the
//     condition; missing / expired / replayed / cross-account all fail closed.
import { and, eq, gt, isNull } from "drizzle-orm";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { db } from "../db/index.js";
import { oauthConsentDisplay } from "../db/oauth-consent-schema.js";
import { StudioError } from "./types.js";

// Keep only the signed parameters, so the page's own parameters cannot break
// the signature (provider docs helper logic, verbatim).
export function signedQueryString(params: URLSearchParams): string {
  const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  return new URLSearchParams([...params].filter(([key]) => signed.has(key))).toString();
}

export async function verifySignedOAuthQuery(query: string, secret: string): Promise<URLSearchParams | null> {
  if (!(await verifyOAuthQueryParams(query, secret))) return null;
  return new URLSearchParams(query);
}

// The signed query's own exp claim (unix seconds), set by the provider's
// signParams and covered by the signature: per-request exact validity.
export function signedQueryExpiry(q: URLSearchParams): Date {
  const expSec = Number(q.get("exp") ?? 0);
  if (!Number.isFinite(expSec) || expSec * 1000 <= Date.now()) {
    throw new StudioError(400, "invalid_request", "リクエストが無効です。連携画面を開き直してください。");
  }

  return new Date(expSec * 1000);
}

// Bind THIS signed request to the account displaying it. Throws 409
// consent_bound_elsewhere when a live row belongs to another account (a fresh
// authorize redirect always mints a new sig, so this only fires on a reused
// stale link). Same-account re-display (refresh) proceeds. A consumed request
// can be DISPLAYED again (read-only metadata) but never re-decided.
export async function recordConsentDisplay(q: URLSearchParams, userId: string): Promise<void> {
  const sig = q.get("sig");
  if (!sig) throw new StudioError(400, "invalid_request", "リクエストが無効です。連携画面を開き直してください。");
  const expiresAt = signedQueryExpiry(q);
  const inserted = await db
    .insert(oauthConsentDisplay)
    .values({ sig, userId, expiresAt })
    .onConflictDoNothing()
    .returning({ sig: oauthConsentDisplay.sig });
  if (inserted.length) return;
  const [existing] = await db.select().from(oauthConsentDisplay).where(eq(oauthConsentDisplay.sig, sig)).limit(1);
  const live = existing && existing.expiresAt.getTime() > Date.now() && !existing.consumedAt;
  if (live && existing.userId !== userId) {
    throw new StudioError(
      409,
      "consent_bound_elsewhere",
      "この連携リクエストは別のアカウントで表示されています。アプリからもう一度開始してください。",
    );
  }
}

// Atomic single-consume WITH the account match inside the condition: a
// wrong-account POST can never destroy or consume the rightful account's
// binding, and exactly one in-flight request wins. The row remains as a
// tombstone so the same signed request can never be re-bound or re-decided.
export async function consumeConsentDisplay(q: URLSearchParams, userId: string): Promise<void> {
  const sig = q.get("sig");
  if (!sig) throw new StudioError(400, "invalid_request", "リクエストが無効です。連携画面を開き直してください。");
  const rows = await db
    .update(oauthConsentDisplay)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(oauthConsentDisplay.sig, sig),
        eq(oauthConsentDisplay.userId, userId),
        isNull(oauthConsentDisplay.consumedAt),
        gt(oauthConsentDisplay.expiresAt, new Date()),
      ),
    )
    .returning({ sig: oauthConsentDisplay.sig });
  if (rows.length) return;
  // Diagnostic read (no consumption) to report the real reason.
  const [existing] = await db.select().from(oauthConsentDisplay).where(eq(oauthConsentDisplay.sig, sig)).limit(1);
  if (existing && existing.expiresAt.getTime() > Date.now() && !existing.consumedAt && existing.userId !== userId) {
    throw new StudioError(409, "account_changed", "アカウントが変更されました。連携画面を開き直してください。");
  }

  throw new StudioError(400, "consent_display_required", "連携画面を開き直してください。");
}

// Restore an unconsumed binding after a DEFINITIVE pre-completion plugin
// rejection (upstream 4xx): the plugin answered without issuing a code, and
// its consent writes are upsert-idempotent (dist consentEndpoint:
// foundConsent?.id ? update : create), so a later retry is honest. Only the
// consuming account can restore; a concurrent decision already failed to
// consume, so no double-grant window exists. NEVER called on unknown
// outcomes (network error / 5xx): there the request may have completed and
// the tombstone must stand.
export async function restoreConsentDisplay(q: URLSearchParams, userId: string): Promise<void> {
  const sig = q.get("sig");
  if (!sig) return;
  await db
    .update(oauthConsentDisplay)
    .set({ consumedAt: null })
    .where(and(eq(oauthConsentDisplay.sig, sig), eq(oauthConsentDisplay.userId, userId)));
}
