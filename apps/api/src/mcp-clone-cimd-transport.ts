// MCP clone-only CIMD metadata transport. Selected ONLY inside the existing
// clone guard scope. With the gate off, selectMetadataTransport returns the
// production transport object untouched (identity), so the DNS-pinned,
// public-DNS-only, HTTPS-only node transport stays the only production path.
// Gate on: answers exactly ONE pinned synthetic https .invalid client_id with
// a pinned in-memory document. No DNS, no TLS, no network, no redirects.
// Every other URL gets a typed refusal. Missing/malformed pins fail closed at
// boot (throw), never fall back to the network transport.

type Awaitable<T> = T | Promise<T>;

export type MetadataFetch = (input: RequestInfo | URL, init?: RequestInit) => Awaitable<Response>;

export class CloneCimdConfigError extends Error {
  code = "clone_cimd_config_invalid";
}

type Env = Record<string, string | undefined>;

// Same scope as the existing clone guard in node-studio-server.ts
// (NODE_ENV development + clone flag + stripe mock). Loopback/token checks
// are per-request guards there and do not apply at boot.
export function cloneCimdGateOpen(env: Env): boolean {
  return env.NODE_ENV === "development" && env.STUDIO_MCP_CLONE === "1" && env.STUDIO_STRIPE_MOCK_LOCAL === "1";
}

function parsePinnedClientId(raw: string | undefined): URL {
  if (!raw) throw new CloneCimdConfigError("STUDIO_MCP_CLONE_CIMD_CLIENT_ID missing");
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new CloneCimdConfigError("STUDIO_MCP_CLONE_CIMD_CLIENT_ID unparsable");
  }

  if (u.protocol !== "https:") throw new CloneCimdConfigError("client_id pin must be https");
  if (u.port !== "" || u.username || u.password || u.hash || u.search)
    throw new CloneCimdConfigError("client_id pin must have no port, credentials, query or fragment");
  if (!u.hostname.endsWith(".invalid")) throw new CloneCimdConfigError("client_id pin host must end in .invalid");
  if (u.pathname === "/" || u.pathname === "" || /(^|\/)\.\.?(\/|$)/.test(u.pathname))
    throw new CloneCimdConfigError("client_id pin needs an explicit path without dot segments");
  if (u.href !== raw) throw new CloneCimdConfigError("client_id pin must be in canonical URL form");
  return u;
}

function parsePinnedRedirect(raw: string | undefined): string {
  if (!raw) throw new CloneCimdConfigError("STUDIO_MCP_CLONE_CIMD_REDIRECT_URI missing");
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new CloneCimdConfigError("STUDIO_MCP_CLONE_CIMD_REDIRECT_URI unparsable");
  }

  if (u.protocol !== "https:" || !u.hostname.endsWith(".invalid") || u.hash)
    throw new CloneCimdConfigError("redirect pin must be https, .invalid host, no fragment");
  return raw;
}

const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...extra } });

export function createCloneMetadataFetch(clientIdPin: string, redirectUri: string): MetadataFetch {
  const pin = parsePinnedClientId(clientIdPin);
  parsePinnedRedirect(redirectUri);
  const doc = {
    client_id: pin.href,
    client_name: "AdSurf Clone MCP Client",
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code"],
    response_types: ["code"],
    scope: "openid profile email offline_access",
  };
  return async (input, init) => {
    const method = (
      init?.method ?? (typeof input === "object" && "method" in input ? (input as Request).method : "GET")
    ).toUpperCase();
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    if (method !== "GET") return json(400, { error: "clone_cimd_refused", reason: "method" });
    if (target !== pin.href) return json(400, { error: "clone_cimd_refused", reason: "url_not_pinned" });
    return json(200, doc, { "cache-control": "max-age=300" });
  };
}

export function selectMetadataTransport(env: Env, productionTransport: MetadataFetch): MetadataFetch {
  if (!cloneCimdGateOpen(env)) return productionTransport;
  return createCloneMetadataFetch(
    env.STUDIO_MCP_CLONE_CIMD_CLIENT_ID ?? "",
    env.STUDIO_MCP_CLONE_CIMD_REDIRECT_URI ?? "",
  );
}
