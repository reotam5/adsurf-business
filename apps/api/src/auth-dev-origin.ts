// Development-only resolution of the browser origin auth is serving.
//
// Development is reachable from more than one browser origin: the Vite dev server
// at http://localhost:5173 and the tailnet preview at
// https://mac-mini.hair-basking.ts.net (Tailscale serve -> Vite -> this API).
// better-auth writes the OAuth state cookie on the origin the browser used but
// built redirect_uri from a base URL pinned to API_URL (the tailnet host), so a
// sign-in started on localhost came back to the tailnet and failed with
// state_mismatch. Both call sites - the auth base URL in auth.ts and the request
// URL handed to auth.handler in node-studio-app.ts - take their origin from the
// incoming Host header instead, restricted to the known dev hosts below.
//
// Production never uses this: isDevelopment() is false there, so the auth base
// URL stays the single static API_URL and the request URL stays pinned to
// PUBLIC_URL exactly as before.

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isDevelopment(): boolean {
  return process.env.NODE_ENV === "development";
}

function hostnameOf(host: string): string {
  return host.replace(/:\d+$/, "").toLowerCase();
}

function hostFromUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).host.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** Hosts (host[:port]) allowed to decide the development auth base URL. */
export function devAuthHosts(): string[] {
  const apiPort = process.env.API_PORT ?? "3100";
  const hosts = new Set<string>([
    "localhost:5173",
    "127.0.0.1:5173",
    "localhost:5174",
    "127.0.0.1:5174",
    `localhost:${apiPort}`,
    `127.0.0.1:${apiPort}`,
  ]);
  for (const value of [process.env.API_URL, process.env.PUBLIC_URL, process.env.WEB_URL]) {
    const host = hostFromUrl(value);
    if (host) hosts.add(host);
  }

  for (const value of (process.env.STUDIO_AUTH_TRUSTED_ORIGINS ?? "").split(",")) {
    const host = hostFromUrl(value.trim());
    if (host) hosts.add(host);
  }

  return [...hosts];
}

function allowedDevHost(value: string | string[] | undefined | null): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return null;
  const candidate = raw.split(",")[0].trim().toLowerCase();
  if (!candidate) return null;
  // Host shape only: letters, digits, dots, dashes, colons, IPv6 brackets.
  if (!/^[a-z0-9.:[\]-]+$/.test(candidate)) return null;
  return devAuthHosts().includes(candidate) ? candidate : null;
}

/**
 * The origin the browser is using, or null when this is not development or the
 * host is not a known dev host. The dev proxy forwards the browser's host in
 * x-forwarded-host and keeps it in Host; either one, once allowlisted, decides.
 * Loopback hosts are http (the Vite dev server); anything else is the https
 * tailnet preview, because Tailscale serve terminates TLS in front of Vite.
 */
export function devOriginForHost(
  host: string | string[] | undefined | null,
  forwardedHost?: string | string[] | undefined | null,
): string | null {
  if (!isDevelopment()) return null;
  const candidate = allowedDevHost(forwardedHost) ?? allowedDevHost(host);
  if (!candidate) return null;
  return `${LOOPBACK_HOSTNAMES.has(hostnameOf(candidate)) ? "http" : "https"}://${candidate}`;
}
