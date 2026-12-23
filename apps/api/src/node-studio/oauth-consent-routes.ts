// Server-side consent context + decision routes. Complete executable
// replacement for patches/consent-context-route.md. The provider's own
// /api/auth/oauth2/consent path is NOT directly reachable: the /api/auth/*
// catch-all in node-studio-server.ts rejects normalized direct hits (any
// method, query/trailing-slash/percent-encoding variants), so this wrapper
// is the only consent entry point. Register once in
// node-studio-server.ts (see patches/server-wiring.md). Design and dist
// evidence: patches/consent-account-binding.md. All plugin contract claims
// below were verified against the exact oauth-provider@1.7.11 npm dist
// (authorize-CtCi8mAs.mjs) and better-auth@1.7.11 dist
// (api/middlewares/origin-check.mjs).
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireUser } from "./access.js";
import { StudioError, studioErrorBody } from "./types.js";
import {
  consumeConsentDisplay,
  recordConsentDisplay,
  restoreConsentDisplay,
  signedQueryString,
  verifySignedOAuthQuery,
} from "./oauth-consent-binding.js";

const PUBLIC_CLIENT_PATH = "/api/auth/oauth2/public-client";
const CONSENT_PATH = "/api/auth/oauth2/consent";

const handleError = (reply: FastifyReply, e: unknown) => {
  if (e instanceof StudioError) return reply.code(e.statusCode).send(studioErrorBody(e));
  throw e;
};

// better-auth's CSRF origin check (dist origin-check.mjs validateOrigin)
// REJECTS a cookie-bearing POST whose Origin/Referer is missing or untrusted,
// so the decision forward must carry the browser's Origin/Referer + Cookie.
// The public-client GET is sessionMiddleware-protected (dist: getOAuthClientPublic
// `use: [sessionMiddleware]`), so it must carry the Cookie too (GETs skip the
// origin requirement, but forwarding Origin costs nothing).
function forwardedHeaders(req: FastifyRequest): Record<string, string> {
  const h: Record<string, string> = {};
  for (const name of ["cookie", "origin", "referer"]) {
    const v = req.headers[name];
    if (typeof v === "string" && v) h[name] = v;
  }

  return h;
}

// Relay every response Set-Cookie back to the browser (the provider may
// rotate cookies during the continuation).
// Proven pre-grant rejection set. An entry is allowed here only when it is
// CAUSALLY proven to fire before the plugin's oauthConsent write (dist
// authorize-CtCi8mAs.mjs consentEndpoint :26-103; write = the upsert at
// :86-103), traced in patches/consent-account-binding.md.
//
// CURRENT STATE (0214, HIS 0213-review): the set is EMPTY. Every non-2xx/3xx
// upstream outcome is UNKNOWN and terminal: the tombstone stands and the flow
// restarts with 502 consent_restart_required. Reason: dispatchAuthEndpoint
// (ba dispatch.mjs:186+) runs the CONFIGURED hook pipeline (user
// options.hooks before/after with matcher () => true, plus every plugin's
// hooks) around the endpoint continuation and propagates a thrown APIError
// when asResponse:false. After-hooks run post-write, so any configured hook
// can throw ANY status after the consent row exists - including one shaped
// like a pre-write rejection. Proving a restore set requires enumerating the
// full configured hook chain of the auth instance serving /oauth2/*, which
// is NOT in the provided source (the provided apps/api/src/auth.ts
// configures only emailOTP with no hooks; the oauthProvider wiring lives
// elsewhere). The oauth-provider plugin's own hooks are dist-verified safe
// for this route (before matcher requires body.oauth_query, absent on the
// consent POST; after matcher requires a session-token Set-Cookie, which the
// consent response does not set), but that covers only the plugin, not the
// deployment's configured hooks. Fail closed until that source is traced.
//
// Post-write failures are NOT thrown by the endpoint body itself: every
// authorizeEndpoint failure path returns handleRedirect/formatErrorURL (dist
// :5654-5853), surfacing as 2xx { redirect: true, url: "...?error=..." } -
// relayed verbatim below with the tombstone standing, exactly like a success
// redirect.
//
// The restore mechanism is kept (dormant) so a future proof can re-enable
// exact shapes without reworking the route; do not add entries without a
// full configured-hook causality trace.
function isProvenPregrantRejection(
  _status: number,
  _parsed: { code?: string; error?: string; error_description?: string } | null,
): boolean {
  return false; // EMPTY: no configured-hook causality trace available (0214)
}

function relaySetCookies(upstream: Response, reply: FastifyReply) {
  const getAll = (upstream.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const cookies = typeof getAll === "function" ? getAll.call(upstream.headers) : [];
  if (cookies.length) reply.header("set-cookie", cookies);
}

export function registerOAuthConsentRoutes(
  app: FastifyInstance,
  opts: {
    authBaseURL: string;
    betterAuthSecret: string;
    // In-process continuation into the SAME auth instance the /api/auth/*
    // catch-all mounts (node-studio-server.ts): no HTTP hop, no listener or
    // routing assumption, identical dispatch/plugin pipeline.
    authHandler: (req: Request) => Promise<Response>;
    // Browser origins trusted to drive a consent decision (the deployment's
    // CORS/origin set). Checked BEFORE the binding is consumed.
    trustedOrigins: string[];
  },
) {
  const trusted = new Set(opts.trustedOrigins);
  // Strict pre-consume CSRF gate. The plugin's own origin check runs inside
  // the continuation - AFTER our binding would already be consumed - so a
  // cross-site or origin-less POST could otherwise burn the one-shot
  // tombstone without completing a grant. Require an Origin (or Referer
  // origin) in the deployment's trusted set before touching the binding.
  const assertTrustedOrigin = (req: FastifyRequest) => {
    const h = req.headers;
    let origin: string | null = null;
    if (typeof h.origin === "string" && h.origin) {
      origin = h.origin;
    } else if (typeof h.referer === "string" && h.referer) {
      try {
        origin = new URL(h.referer).origin;
      } catch {
        origin = null;
      }
    }

    if (!origin || !trusted.has(origin)) {
      throw new StudioError(403, "forbidden_origin", "リクエストが無効です。連携画面を開き直してください。");
    }
  };
  // Read-only display metadata for the consent page. DTO contract with
  // web/src/pages/oauth-consent.tsx (checked by test/oauth-consent-contract.mjs):
  //   { clientName: string | null, redirectUri: string, scopes: string[] }
  app.get("/api/oauth/consent-context", async (req: any, reply: FastifyReply) => {
    try {
      const user = await requireUser(req);
      const url = new URL(req.raw.url ?? "", "http://internal");
      const q = await verifySignedOAuthQuery(signedQueryString(url.searchParams), opts.betterAuthSecret);
      const clientId = q?.get("client_id");
      if (!q || !clientId) {
        throw new StudioError(400, "invalid_request", "リクエストが無効です。連携画面を開き直してください。");
      }

      // The destination identity: the EXACT redirect_uri bound to THIS signed
      // request. Registered-set enforcement is plugin-owned and verified in
      // dist: authorize validates query.redirect_uri against
      // client.redirectUris (findRegisteredRedirectUri) on every run - at
      // sign time AND again on the post-consent continuation - so a signed
      // value is always a registered one.
      const redirectUri = q.get("redirect_uri") ?? "";
      try {
        if (!new URL(redirectUri).host) throw new Error("empty host");
      } catch {
        throw new StudioError(400, "invalid_request", "リクエストが無効です。連携画面を開き直してください。");
      }

      // MUST be awaited before answering: the binding row is the
      // decision-time guard, so a raced/best-effort insert would fail
      // decisions closed.
      await recordConsentDisplay(q, user.id);
      // sessionMiddleware-protected: forward the session cookie. The caller
      // only ever sees its OWN client's metadata. Public DTO fields are
      // OAuth-style (dist getClientPublicEndpoint -> schemaToOAuth):
      // client_name, NOT name.
      const upstream = await opts.authHandler(
        new Request(`${opts.authBaseURL}${PUBLIC_CLIENT_PATH}?client_id=${encodeURIComponent(clientId)}`, {
          headers: forwardedHeaders(req),
        }),
      );
      if (!upstream.ok) {
        throw new StudioError(400, "unknown_client", "アプリ情報を取得できませんでした。");
      }

      const meta = (await upstream.json()) as { client_name?: string };
      const clientName =
        typeof meta.client_name === "string" && meta.client_name.trim() ? meta.client_name.trim() : null;
      return {
        clientName,
        redirectUri,
        scopes: (q.get("scope") ?? "").split(" ").filter(Boolean),
      };
    } catch (e) {
      return handleError(reply, e);
    }
  });

  // The consent decision. Session + durable binding verified BEFORE the
  // provider call; the provider is only invoked through this route.
  //
  // Outcome classification (explicit fail-closed recovery, truthful UI):
  //   * consume FIRST (atomic, account inside the condition) - the grant path
  //     can never run twice: the plugin issues a NEW code per accept call.
  //   * definitive completion: upstream 2xx (plugin answers JSON
  //     { redirect: true, url } for BOTH accept and deny) or 3xx (Location
  //     relayed) -> relay verbatim; the tombstone stands.
  //   * PROVEN pre-grant rejection only (NOT "any 4xx", and NOT status+label
  //     heuristics): the exact causally-traced set in
  //     isProvenPregrantRejection above -> restore the binding and answer 400
  //     consent_rejected_retryable; the page's retry is honest. As of 0214
  //     that set is EMPTY (no configured-hook causality trace available),
  //     so every 4xx currently lands in the unknown branch below.
  //   * every other 4xx is UNPROVEN -> treated as unknown below. In
  //     particular, plugin-side invalid_client/invalid_scope labels now land
  //     here: the authorize continuation runs AFTER the consent write, so
  //     those labels cannot prove a pre-grant origin.
  //   * UNKNOWN outcome: the in-process call threw or upstream 5xx - the request may have
  //     completed. NO retry: the tombstone stands and the route answers 502
  //     consent_restart_required; the page shows the terminal restart state.
  app.post("/api/oauth/consent-decision", async (req: any, reply: FastifyReply) => {
    try {
      const user = await requireUser(req);
      const body = (req.body ?? {}) as { oauth_query?: unknown; accept?: unknown };
      const oauthQuery = typeof body.oauth_query === "string" ? body.oauth_query : "";
      // Strict boolean: anything that is not exactly true/false is a
      // malformed request, not a denial.
      if (typeof body.accept !== "boolean" || !oauthQuery) {
        throw new StudioError(400, "invalid_request", "リクエストが無効です。連携画面を開き直してください。");
      }

      const q = await verifySignedOAuthQuery(signedQueryString(new URLSearchParams(oauthQuery)), opts.betterAuthSecret);
      if (!q) {
        throw new StudioError(400, "invalid_request", "リクエストが無効です。連携画面を開き直してください。");
      }

      // Strict CSRF BEFORE consume: no trusted browser origin -> rejected
      // without touching the binding (the tombstone survives for the real
      // retry).
      assertTrustedOrigin(req);
      // Fail closed on missing / expired / consumed / cross-account bindings.
      await consumeConsentDisplay(q, user.id);

      let upstream: Response;
      try {
        upstream = await opts.authHandler(
          new Request(`${opts.authBaseURL}${CONSENT_PATH}`, {
            method: "POST",
            headers: { ...forwardedHeaders(req), "content-type": "application/json" },
            body: JSON.stringify({ accept: body.accept, oauth_query: oauthQuery }), // NEVER scope/claims: keeps the endpoint's other pre-write 400s unreachable (see isProvenPregrantRejection)
            redirect: "manual", // never follow: relay the plugin's own response
          }),
        );
      } catch {
        // Unknown outcome: the request may have completed plugin-side.
        throw new StudioError(
          502,
          "consent_restart_required",
          "連携の結果を確認できませんでした。アプリからもう一度連携を始めてください。",
        );
      }

      const text = await upstream.text();
      if (upstream.status >= 400) {
        let parsed: { code?: string; error?: string; error_description?: string } | null = null;
        try {
          parsed = JSON.parse(text);
        } catch {
          /* not JSON */
        }

        if (upstream.status < 500 && isProvenPregrantRejection(upstream.status, parsed)) {
          // Proven pre-grant: restore the binding; retry is honest. The page
          // shows its own failure copy; the plugin body is not user-facing.
          await restoreConsentDisplay(q, user.id);
          throw new StudioError(
            400,
            "consent_rejected_retryable",
            "連携を完了できませんでした。もう一度お試しください。",
          );
        }

        // Unknown or unproven outcome: no cookie relay, no retry.
        throw new StudioError(
          502,
          "consent_restart_required",
          "連携の結果を確認できませんでした。アプリからもう一度連携を始めてください。",
        );
      }

      relaySetCookies(upstream, reply);
      reply.code(upstream.status);
      const location = upstream.headers.get("location");
      if (location) reply.header("location", location);
      const type = upstream.headers.get("content-type");
      if (type) reply.header("content-type", type);
      return reply.send(text);
    } catch (e) {
      return handleError(reply, e);
    }
  });
}
