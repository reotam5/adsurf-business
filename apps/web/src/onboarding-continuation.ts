// Navigation only. Never use this value to infer survey completion or paid access.
const PREFIX = "adsurf:onboarding-next:";

export function safeCanvasDestination(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 300) return null;
  return /^\/(?:studio(?:\/[A-Za-z0-9_-]+)?|explore|w\/[A-Za-z0-9_-]+)$/.test(value) ? value : null;
}

function key(userId: string) {
  return PREFIX + encodeURIComponent(userId);
}

export function rememberCanvasDestination(userId: string, value: unknown, storage?: Storage): void {
  const path = safeCanvasDestination(value);
  if (!userId || !path) return;
  try {
    (storage ?? window.sessionStorage).setItem(key(userId), path);
  } catch {
    /* Storage denied: URL continuation still works. */
  }
}

export function readCanvasDestination(userId: string, storage?: Storage): string | null {
  if (!userId) return null;
  try {
    return safeCanvasDestination((storage ?? window.sessionStorage).getItem(key(userId)));
  } catch {
    return null;
  }
}

export function clearCanvasDestination(userId: string, storage?: Storage): void {
  if (!userId) return;
  try {
    (storage ?? window.sessionStorage).removeItem(key(userId));
  } catch {
    /* Best effort; never grant access. */
  }
}
