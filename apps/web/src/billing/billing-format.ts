import type { BillingCatalog } from "../api";

/** Billing dates are UTC-anchored server truth, so the label names the zone. */
export function formatBillingDate(unixSeconds: number, ja: boolean): string {
  const date = new Intl.DateTimeFormat(ja ? "ja-JP" : "en-US", { dateStyle: "medium", timeZone: "UTC" }).format(
    unixSeconds * 1000,
  );
  return `${date} UTC`;
}

/** The effective date of a pending change; null when the server sent no usable date. */
export function pendingChangeDate(pending: BillingCatalog["planChangePending"], ja: boolean): string | null {
  const effectiveAt = pending?.effectiveAt;
  if (typeof effectiveAt !== "number" || !Number.isSafeInteger(effectiveAt) || effectiveAt <= 0) return null;
  return formatBillingDate(effectiveAt, ja);
}
