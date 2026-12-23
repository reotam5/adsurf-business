import type { Translate } from "./types";

/**
 * Server fail-closed notes this page can localize; each needs an EN bundle entry
 * (onboarding-copy.ts) or English shows the raw Japanese. Unknown notes render verbatim.
 */
export const KNOWN_PREP_NOTES = [
  "プラン購入は準備中です。",
  "購入手続きは準備中です。",
  "追加クレジットの購入は準備中です。",
];

/** A server note in the reader's language when it is a known one, otherwise as sent. */
export function localizeBillingNote(note: string, t: Translate): string {
  return KNOWN_PREP_NOTES.includes(note) ? t(note) : note;
}

/** Locale-aware plan parentheses: full-width for JA, ASCII with a leading space for EN. */
export function planParen(label: string, language: string | undefined): string {
  return language?.startsWith("ja") ? `（${label}）` : ` (${label})`;
}
