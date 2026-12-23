import i18n from "../i18n";

/** Translate only catalog/default names. Authored names are not locale keys.
 * Duplicate-node suffixes belong to the display layer, not the saved name. */
export function nodeDisplayLabel(value: string | undefined, modelLabel: string | undefined, fallback: string): string {
  if (value === undefined) return i18n.t(fallback);
  for (const source of [modelLabel, fallback]) {
    if (!source) continue;
    if (value === source) return i18n.t(source);
    if (value.startsWith(source + " · ") && /^\d+$/.test(value.slice(source.length + 3))) {
      return i18n.t(source) + value.slice(source.length);
    }
  }

  return value;
}
