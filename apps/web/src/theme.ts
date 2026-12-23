// THM: shared theme controller (single source for light/dark/system).
// Mirrors the no-flash startup script in index.html - same storage key
// ("adsurf-theme-preference"), same html attributes - and adds reactive
// updates: a change applies instantly with no reload, and "system" follows
// the OS setting live while the app is open.
//
// The current preference is held in memory for the session (initialized
// once from storage). An explicit light/dark choice therefore keeps working
// even when localStorage writes are blocked (private mode, quota, policy):
// the OS-change listener applies the in-memory choice, not a re-read that
// would silently fall back to "system".

export type ThemePreference = "light" | "dark" | "system";

export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "adsurf-theme-preference";
const THEME_COLOR_LIGHT = "#f7f8fa";
const THEME_COLOR_DARK = "#151413";
const DARK_QUERY = "(prefers-color-scheme: dark)";

function osTheme(): ResolvedTheme {
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

function readStoredPreference(): ThemePreference {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "light" || saved === "dark" || saved === "system") return saved;
  } catch {}

  return "system";
}

// In-memory source of truth for the session.
let currentPreference: ThemePreference = readStoredPreference();

export function getThemePreference(): ThemePreference {
  return currentPreference;
}

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  return preference === "system" ? osTheme() : preference;
}

export function applyTheme(preference: ThemePreference): void {
  const mode = resolveTheme(preference);
  const root = document.documentElement;
  root.dataset.theme = mode;
  root.dataset.themePreference = preference;
  root.style.colorScheme = mode;
  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) themeColor.setAttribute("content", mode === "dark" ? THEME_COLOR_DARK : THEME_COLOR_LIGHT);
}

const listeners = new Set<(preference: ThemePreference) => void>();

export function setThemePreference(preference: ThemePreference): void {
  currentPreference = preference;
  try {
    localStorage.setItem(STORAGE_KEY, preference);
  } catch {}

  applyTheme(preference);
  listeners.forEach((cb) => cb(preference));
}

export function onThemePreferenceChange(cb: (preference: ThemePreference) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

// Module side effect, imported once from main.tsx: follow the OS live while
// the preference is "system". Explicit light/dark choices are unaffected.
window.matchMedia(DARK_QUERY).addEventListener("change", () => {
  if (currentPreference === "system") applyTheme("system");
});
