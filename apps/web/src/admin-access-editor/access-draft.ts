import type { AdminUserRow } from "../api";

export const MAX_CREDITS = 100000000;
export const MIN_REASON_LENGTH = 3;

/** What the admin has typed so far, before it is turned into an access request. */
export type AccessDraft = {
  planKey: string;
  activeUntilInput: string;
  credits: string;
  reason: string;
};

/** An ISO instant as a `datetime-local` value in the admin's own timezone. */
export function localDateTimeInput(iso: string | null): string {
  if (!iso) return "";
  const local = new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

/**
 * The expiry to send: unchanged when the admin did not edit it (the server keeps the exact
 * stored instant), otherwise the typed local time as an ISO instant.
 */
export function activeUntilForRequest(draft: AccessDraft, originalInput: string, originalIso: string | null) {
  if (draft.planKey === "none") return null;
  if (draft.activeUntilInput === originalInput) return originalIso;
  return new Date(draft.activeUntilInput).toISOString();
}

/** Whether the draft can be saved: a reason, a sane balance, and a future expiry when granting. */
export function draftIsValid(draft: AccessDraft): boolean {
  if (draft.reason.trim().length < MIN_REASON_LENGTH) return false;
  const credits = Number(draft.credits);
  if (!Number.isSafeInteger(credits) || credits < 0 || credits > MAX_CREDITS) return false;
  if (draft.planKey === "none") return true;
  if (!draft.activeUntilInput) return false;
  const until = Date.parse(draft.activeUntilInput);
  return Number.isFinite(until) && until > Date.now();
}

/** The body of the access request, including the expected values it is checked against. */
export function buildAccessPayload(
  draft: AccessDraft,
  user: AdminUserRow,
  adjustmentId: string,
  originalUntilInput: string,
) {
  return {
    adjustmentId,
    planKey: draft.planKey,
    activeUntil: activeUntilForRequest(draft, originalUntilInput, user.activeUntil),
    credits: Number(draft.credits),
    expectedCredits: user.credits,
    expectedPlanKey: user.planKey,
    expectedActiveUntil: user.activeUntil,
    reason: draft.reason,
  };
}
