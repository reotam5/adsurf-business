import { withGenerationOrigin } from "./node-billing/generation-origin.js";
import { GenerationLimitError, initializeGenerationLimits } from "./node-billing/generation-limits.js";
import { registerOnboardingRoutes } from "./node-studio/onboarding.js";
import { initializeOnboarding, requireSurvey } from "./node-studio/onboarding-state.js";
import { initializeAdminState, refreshAdminState, currentAdmin } from "./node-studio/admin-state.js";
import { registerAdminControlRoutes } from "./node-studio/admin-routes.js";
import { registerIntegrationRoutes } from "./node-studio/integration-routes.js";
import { requireAppSubscription, subscriptionGateExempt } from "./node-studio/subscription-access.js";
import { CapabilityValidationError, capabilityValidationErrorBody } from "./node-studio/capability-evaluator.js";
import { getMarketplaceListing, publishedWorkflow, revokeBuyerCopies } from "./node-studio/marketplace-publications.js";
import "./env.js";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import rawBody from "fastify-raw-body";
import { auth } from "./auth.js";
import { devOriginForHost } from "./auth-dev-origin.js";
import { makeSignature } from "better-auth/crypto";
import { signupClientIp } from "./studio-signup.js";
import { registerNodeStudioRoutes } from "./node-studio/routes.js";
import { registerAnnotationRoutes } from "./node-studio/annotation-routes.js";
import { containedMediaProbeClient } from "./node-studio/contained-media-probe-client.js";
import { containedMediaConverterClient } from "./node-studio/media-convert-client.js";
import { registerNodeBillingRoutes } from "./node-billing/routes.js";
import { registerPayoutFeeReadinessRoutes } from "./node-billing/creator-payout-fee-readiness-routes.js";
import { registerBillingHistoryRoutes } from "./node-billing/history.js";
import { workflowCheckoutCapability } from "./node-billing/money-stripe.js";
import { getStripe, getBoundStripeCredential } from "./node-billing/stripe.js";
import { makeTransferClient } from "./node-billing/stripe-transfers.js";
import { createCreatorPayoutAccountGate, fetchV2AccountWithKey } from "./node-billing/creator-payout-account-gate.js";
import { createConfigSendingFeeGate } from "./node-billing/payout-policy-config.js";
import * as billing from "./node-billing/helpers.js";
import { BillingError } from "./node-billing/errors.js";
import { StudioError } from "./node-studio/types.js";
import { isSuspended, loadWorkflow } from "./node-studio/access.js";
import type { NodeBillingDeps } from "./node-billing/routes.js"; // MCP: hoisted deps type
import { createAdsurfMcpHandler, MCP_REQUEST_MAX_BYTES, mcpInflightStats } from "./node-studio/mcp/endpoint.js"; // MCP
// Bounded drain after a bound-stage error (413): cap the bytes/time the
// server drains an oversized body while the error response is delivered.
import { resolveBearerUser } from "./node-studio/mcp/bearer.js"; // MCP
import { registerOAuthConsentRoutes } from "./node-studio/oauth-consent-routes.js"; // MCP
import { registerOAuthFormParser, authForwardBody } from "./auth-form-body.js"; // MCP: OAuth form-urlencoded token requests
import { Transform } from "node:stream"; // MCP

// The same app factory is used by the normal entry and HTTP-only consumers.
// Lifecycle hooks must be installed before auth, resource and route plugins.
// Import does not call the factory; invocation retains existing runner behavior.
export type StudioAppHooks = {
  beforeRoutes?: (app: FastifyInstance) => void | Promise<void>;
};

export async function createNodeStudioApp(hooks: StudioAppHooks = {}) {
  // The revamp has its own HTTP entrypoint. Legacy routes remain in source, but
  // cannot be reached through this server. No account or old data is reset.
  const app = Fastify({
    logger: true,
    bodyLimit: 12 * 1024 * 1024,
    trustProxy: (process.env.STUDIO_TRUSTED_PROXIES ?? "").split(",").filter(Boolean),
  });
  try {
    await initializeAdminState();
    await initializeOnboarding();
    await hooks.beforeRoutes?.(app);
    // USD annual plans issue monthly credits even while the account is idle. The lazy
    // balance/admission check covers a timer interruption; ledger keys serialize both.
    if (process.env.STUDIO_PLAN_SALES_ENABLED === "1" && process.env.STUDIO_BACKGROUND_ENABLED === "1") {
      let pending: Promise<unknown> | null = null;
      const issue = () => {
        if (!pending)
          pending = import("./node-billing/plan-sale-credits.js")
            .then((m) => m.issueDuePlanSaleCredits())
            .catch((e) => app.log.error(e, "USD monthly credit issuer failed"))
            .finally(() => {
              pending = null;
            });
      };
      const monthlyCreditsTimer = setInterval(issue, 60000);
      monthlyCreditsTimer.unref();
      app.addHook("onClose", async () => {
        clearInterval(monthlyCreditsTimer);
        await pending;
      });
      issue();
    }

    // Approved VAL quota eviction has its own durable byte-deletion outbox.
    // Service only that outbox while general cleanup remains independently off.
    if (process.env.STUDIO_PLAN_VALUE_ENABLED === "1" && process.env.STUDIO_BACKGROUND_ENABLED === "1") {
      let pending: Promise<unknown> | null = null;
      const remove = () => {
        if (!pending)
          pending = import("./node-studio/value-storage-eviction.js")
            .then((m) => m.retryValueStorageDeletions())
            .catch((e) => app.log.error(e, "VAL storage deletion outbox failed"))
            .finally(() => {
              pending = null;
            });
      };
      const valueStorageTimer = setInterval(remove, 60000);
      valueStorageTimer.unref();
      app.addHook("onClose", async () => {
        clearInterval(valueStorageTimer);
        await pending;
      });
      remove();
    }

    await initializeGenerationLimits();
    const webOrigin = process.env.WEB_URL ?? "http://localhost:5173";
    // MCP: same base-URL formula as auth.ts; MUST stay in sync (mcpResource below
    // must equal mcp({ resource }) there).
    const authBaseURL =
      process.env.NODE_ENV === "development"
        ? (process.env.API_URL ?? `http://localhost:${process.env.API_PORT ?? 3100}`)
        : process.env.API_URL;
    if (!authBaseURL) throw new Error("BETTER_AUTH_URL is required for the MCP block");
    const authBase: string = authBaseURL;
    const mcpResource = `${authBase}/mcp`; // MCP: token audience + /mcp bridge target
    const MCP_DRAIN_MAX_BYTES = 8 * 1024 * 1024;
    const MCP_DRAIN_TIMEOUT_MS = 10_000;
    const trustedOrigins = new Set(
      [
        webOrigin,
        process.env.PUBLIC_URL,
        ...(process.env.STUDIO_AUTH_TRUSTED_ORIGINS ?? "")
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
        "http://localhost:5173",
        "http://127.0.0.1:5173",
      ].filter(Boolean),
    );
    await app.register(cors, { origin: [...trustedOrigins] as string[], credentials: true });
    // Generous transport bound; per-kind caps are enforced in the upload route (video 200MB needs headroom).
    await app.register(multipart, { limits: { fileSize: 210 * 1024 * 1024, files: 1 } });
    await app.register(rawBody, { field: "rawBody", global: false, runFirst: true });
    app.addHook("onRoute", (route) => {
      if (!String(route.url).startsWith("/api/studio/")) return;
      const handler = route.handler;
      route.handler = async function (request, reply) {
        // Browser session is verified by auth, not a client-provided origin assertion.
        if (request.headers.authorization) return handler.call(this, request, reply);
        const session = await auth.api.getSession({ headers: request.headers as Record<string, string> });
        return session?.user?.id
          ? withGenerationOrigin("app", session.user.id, () => handler.call(this, request, reply))
          : handler.call(this, request, reply);
      };
    });
    app.addHook("onRequest", async (request, reply) => {
      if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
      // Auth performs its own origin validation. Signed Stripe webhooks do not
      // carry a browser origin and are validated in the billing handler.
      if (request.url.startsWith("/api/auth/") || request.url.includes("/webhook")) return;
      const origin = request.headers.origin;
      if (origin && !trustedOrigins.has(origin)) {
        return reply
          .code(403)
          .send({ error: { code: "origin_not_allowed", message: "この送信元からの操作は許可されていません。" } });
      }
    });
    registerOAuthFormParser(app); // form-urlencoded token requests: /api/auth/oauth2/ only, raw body (auth-form-body.ts)
    app.all("/api/auth/*", async (request, reply) => {
      // Development resolves the browser's own origin (localhost or the tailnet
      // preview) so better-auth signs cookies and builds redirect_uri for that
      // origin; production keeps the PUBLIC_URL pin. See auth-dev-origin.ts.
      const url = new URL(
        request.url,
        devOriginForHost(request.headers.host, request.headers["x-forwarded-host"]) ?? webOrigin,
      );
      // MCP consent boundary: the oauth-provider consent endpoint is reachable
      // ONLY as the wrapper's in-process continuation (oauth-consent-routes.ts,
      // which enforces session + durable per-account binding + strict origin
      // first). Reject every direct hit here, before auth.handler: any method,
      // with the path normalized (URL parsing strips the query; percent-encoding
      // fully decoded; trailing slashes removed) so /consent/, /consent?x,
      // /%63onsent, /%2563onsent etc. cannot slip past. 404 matches
      // auth.handler's own answer for unknown paths.
      {
        // Decode to a FIXPOINT (each pass strictly changes the string or the loop
        // stops), capped at 10 passes; a path still shifting after that, or one
        // with malformed encoding, fails closed. Trailing slashes stripped.
        // Exact-case match: the installed plugin router is case-sensitive, so
        // case variants already 404 downstream. Router-level parity probes
        // (slash/encoding/method variants against the ACTUAL installed
        // oauth-provider 1.7.11 + this Fastify version) are F5 execution work.
        let p = url.pathname;
        let malformed = false;
        for (let i = 0; ; i++) {
          let d: string;
          try {
            d = decodeURIComponent(p);
          } catch {
            malformed = true;
            break;
          }

          if (d === p) break;
          if (i >= 9) {
            malformed = true;
            break;
          }

          p = d;
        }

        p = p.replace(/\/+$/, "");
        if (malformed || p === "/api/auth/oauth2/consent") {
          return reply.code(404).send({ error: "Not Found" });
        }
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) {
        if (Array.isArray(value)) value.forEach((v) => headers.append(key, v));
        else if (value !== undefined) headers.set(key, value);
      }

      headers.delete("x-studio-client-ip");
      const clientIp = signupClientIp(request);
      if (clientIp) headers.set("x-studio-client-ip", clientIp);
      const response = await auth.handler(
        new Request(url, {
          method: request.method,
          headers,
          body: authForwardBody(request),
        }),
      );
      reply.status(response.status);
      response.headers.forEach((value, name) => {
        if (name.toLowerCase() !== "set-cookie") reply.header(name, value);
      });
      const cookies = response.headers.getSetCookie();
      if (cookies.length) reply.header("set-cookie", cookies);
      return reply.send(response.body ? await response.text() : null);
    });
    // Dev-only review fixture (mirrors server.ts /api/dev/open-project): loopback +
    // NODE_ENV=development ONLY. Creates a session for the given workflow's owner and sets
    // the signed session cookie, so UI verification can use the app's own auth instead of
    // hand-built cookies. Unavailable (404) in any other environment.
    app.get("/api/studio/dev/open-workflow/:id", async (request: any, reply) => {
      const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.ip);
      if (process.env.NODE_ENV !== "development" || !loopback) return reply.code(404).send({ error: "Not Found" });
      const workflow = await loadWorkflow(request.params.id);
      if (!workflow) return reply.code(404).send({ error: "Not Found" });
      const context = await auth.$context;
      const session = await context.internalAdapter.createSession(workflow.ownerId);
      const cookie = context.authCookies.sessionToken;
      const signedToken = `${session.token}.${await makeSignature(session.token, context.secret)}`;
      const attributes = [
        "Path=/",
        "HttpOnly",
        `SameSite=${cookie.attributes.sameSite ?? "Lax"}`,
        `Max-Age=${Math.max(0, Math.floor((session.expiresAt.getTime() - Date.now()) / 1000))}`,
        ...(cookie.attributes.secure ? ["Secure"] : []),
      ];
      reply.header("Set-Cookie", `${cookie.name}=${encodeURIComponent(signedToken)}; ${attributes.join("; ")}`);
      return reply.redirect(`${webOrigin}/studio/${workflow.id}`);
    });
    // MCP bearer shim - MUST register BEFORE the studio preHandler gate below so
    // a verified bearer principal is established before that gate runs. Scoped to
    // the byte-fetch GET routes (media proxy) and the dedicated multipart upload
    // transport; money/writes never use this. Contract: a present Bearer header
    // makes the TOKEN the request's single principal - the shim verifies it
    // (strict: invalid token -> 401 invalid_token, no silent fallback to cookie),
    // then requireStudioPrincipal applies the SAME DB gates (verified email + not
    // suspended) to the token user; those StudioErrors propagate unchanged. A
    // non-Bearer Authorization value or no header leaves the cookie path alone.
    app.addHook("preHandler", async (request, reply) => {
      const url = request.raw.url ?? "";
      const upload = request.method === "POST" && url.split("?")[0] === "/api/studio/uploads";
      const bytes = request.method === "GET" && url.startsWith("/api/studio/media/");
      if (!upload && !bytes) return;
      const authz = String(request.headers.authorization ?? "");
      if (!authz || !/^Bearer\s+/i.test(authz.trim())) return;
      try {
        const user = await resolveBearerUser(authz, authBaseURL, mcpResource);
        (request as any).mcpBearerUser = user ?? undefined;
      } catch (e) {
        if (e instanceof StudioError) throw e;
        return reply.code(401).send({ error: { code: "invalid_token", message: "トークンが無効です。" } });
      }
    });
    app.addHook("preHandler", async (request, reply) => {
      // Upload storage remains disabled. Copy checks actual graph references after ACL in its route.
      if (
        request.method === "POST" &&
        request.url.split("?")[0] === "/api/studio/uploads" &&
        process.env.STUDIO_ASSET_WRITES_ENABLED !== "1"
      ) {
        return reply
          .code(503)
          .send({ error: { code: "asset_writes_disabled", message: "素材の保存・コピーは現在確認中です。" } });
      }

      if (
        request.url.split("?")[0] === "/api/studio/billing/webhook" &&
        process.env.STUDIO_BILLING_WEBHOOK_ENABLED !== "true"
      ) {
        return reply
          .code(503)
          .send({ error: { code: "webhook_disabled", message: "決済の受付はまだ有効になっていません。" } });
      }

      if (request.url.startsWith("/api/studio/") || request.url.split("?")[0] === "/api/me") await refreshAdminState();
      if (!request.url.startsWith("/api/studio/") || request.url === "/api/studio/billing/webhook") return;
      // Catalog and restricted share metadata remain public. Private endpoints all
      // use this common verified-email and suspension gate, in addition to their
      // resource-specific authorization. Never let billing bypass studio moderation.
      // MCP: when the bearer shim established a verified token principal (media
      // GETs / upload transport only), that principal is the request's sole
      // identity and was already gated at resolution - the ambient cookie session
      // is not checked and never served on this request.
      if ((request as any).mcpBearerUser) return;
      const session = await auth.api.getSession({ headers: request.headers as Record<string, string> });
      if (session?.user) {
        if (!session.user.emailVerified)
          return reply
            .code(403)
            .send({ error: { code: "email_verification_required", message: "メールアドレスを確認してください。" } });
        if (await isSuspended(session.user.id))
          return reply
            .code(403)
            .send({ error: { code: "account_suspended", message: "このアカウントは停止されています。" } });
      }

      const pathname = new URL(request.url, webOrigin).pathname;
      if (request.method === "POST" && pathname === "/api/studio/billing/checkout" && session?.user)
        await requireSurvey(session.user.id);
      if (!subscriptionGateExempt(request.method, pathname)) {
        if (!session?.user)
          return reply.code(401).send({ error: { code: "unauthorized", message: "ログインが必要です。" } });
        await requireSurvey(session.user.id);
        await requireAppSubscription(billing, session.user.id);
      }
    });
    app.setErrorHandler((error, request, reply) => {
      if (error instanceof GenerationLimitError)
        return reply
          .code(429)
          .header("Retry-After", error.retryAfterSeconds)
          .send({
            error: {
              code: error.code,
              message: error.message,
              retryAfterSeconds: error.retryAfterSeconds,
              dimension: error.dimension,
            },
          });
      if (error instanceof CapabilityValidationError) return reply.code(400).send(capabilityValidationErrorBody(error));
      if (error instanceof StudioError)
        return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
      if (error instanceof BillingError)
        return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
      const err = error as { statusCode?: number; message?: string };
      const status = typeof err.statusCode === "number" ? err.statusCode : 500;
      if (status >= 500) request.log.error(error);
      return reply.code(status).send({
        error: {
          code: status === 413 ? "upload_too_large" : "request_failed",
          message:
            status >= 500
              ? "処理に失敗しました。時間をおいてお試しください。"
              : (err.message ?? "処理に失敗しました。"),
        },
      });
    });
    // MCP: hoisted verbatim from the registerNodeBillingRoutes argument below so
    // the MCP endpoint shares the SAME deps object.
    // Shared HTTP/MCP/month-end composition: configured platform-price fee gate.
    // Policy/schema/route/account/effects checks still fail closed independently.
    const nodeBillingDeps: NodeBillingDeps = {
      isUserSuspended: isSuspended,
      getMarketplaceListing,
      revokeBuyerCopies,
      payoutAccountGate: createCreatorPayoutAccountGate({ getCredential: getBoundStripeCredential }),
      payoutSendingFeeGate: createConfigSendingFeeGate(),
      // R3 v2: ONE credential resolution per bound lane - the platform-identity
      // read, the account-gate's v1/v2 evidence and the executing create/retrieve
      // all derive from the SAME managed-secret read (getBoundStripeCredential),
      // so the route fingerprint binds the transport that actually moves money
      // and the country/mode evidence shares its credential.
      payoutTransferClient: makeTransferClient(async () => {
        const { client: c, key } = await getBoundStripeCredential();
        return {
          transfers: {
            create: (params: Record<string, unknown>, opts: { idempotencyKey: string }) =>
              c.transfers.create(params as any, opts as any),
            retrieve: (id: string) => c.transfers.retrieve(id),
          },
          accounts: { retrieve: (id?: string) => (id === undefined ? c.accounts.retrieve() : c.accounts.retrieve(id)) },
          fetchV2: (accountId: string) => fetchV2AccountWithKey(accountId, key),
        };
      }),
      lookupWorkflow: async (id) => {
        const draft = await loadWorkflow(id);
        const row = draft ? await publishedWorkflow(draft) : null;
        return row
          ? {
              id: row.id,
              ownerId: row.ownerId,
              name: row.name,
              version: row.version,
              priceCredits: row.priceCredits,
              visibility: row.visibility,
              status: row.status === "active" ? "active" : "suspended",
              sellerSuspended: await isSuspended(row.ownerId),
            }
          : null;
      },
    };
    registerNodeBillingRoutes(app, nodeBillingDeps);
    // Read-only admin fee diagnostics; reports existing capability without changing it.
    registerPayoutFeeReadinessRoutes(app, {
      feeExecutionCapability: () => ({ sendingFeeGate: nodeBillingDeps.payoutSendingFeeGate ? "wired" : "not_wired" }),
    });
    registerAdminControlRoutes(app);
    registerIntegrationRoutes(app); // TRK #58: analytics-config (public) + admin integration keys
    registerOnboardingRoutes(app);
    registerBillingHistoryRoutes(app); // CRH: read-only credit usage history
    const probeSocket = process.env.STUDIO_CONTAINED_PROBE_SOCKET;
    // MCP: hoisted verbatim from the register*Routes arguments below so the MCP
    // endpoint shares the SAME probe/converter instances and sale capability.
    const mediaProbe = probeSocket ? containedMediaProbeClient(probeSocket) : undefined;
    const mediaConverter = probeSocket ? containedMediaConverterClient(probeSocket) : undefined;
    const saleCapability = () => {
      const c = workflowCheckoutCapability();
      return { enabled: c.workflowPurchasesEnabled, note: c.workflowPurchaseNote ?? null };
    };
    registerNodeStudioRoutes(app, { billing, saleCapability, ...(mediaProbe ? { mediaProbe, mediaConverter } : {}) });
    // VED: video-edit entity + render routes register inside registerNodeStudioRoutes
    // (node-studio/routes.ts -> video-edit-routes.ts, calling app/video-edit.ts);
    // the headless render worker runs as the separate studio-ved-render compose
    // service (deploy/studio-ved-render.compose.yml), never in this process.
    registerAnnotationRoutes(app, {
      billing,
      ...(probeSocket ? { mediaProbe: containedMediaProbeClient(probeSocket) } : {}),
    });
    // ==== MCP block (all additions; shim hook + gate exemption live further up) ====
    // The MCP endpoint gets the SAME instances the route registrations use. The
    // /mcp bridge forwards only the allowlisted headers - ambient cookies never
    // reach the endpoint (pure bearer principal).
    const mcpDeps = { billing, saleCapability, mediaProbe, mediaConverter, nodeBilling: nodeBillingDeps };
    const mcpHandler = createAdsurfMcpHandler(mcpDeps, mcpResource);

    // POST /mcp bridge (Fastify <-> fetch). Base64 upload traffic needs a larger
    // body limit than the 12MB global. Both MCP eras use stateless serving: no
    // protocol-level session; GET/DELETE are 405.
    const mcpHeaders = (request: any) => {
      const headers = new Headers();
      for (const name of [
        "content-type",
        "content-length",
        "authorization",
        "accept",
        "mcp-protocol-version",
        "mcp-session-id",
        "mcp-method",
        "mcp-name",
        "dpop",
      ]) {
        const value = request.headers[name];
        if (typeof value === "string") headers.set(name, value);
      }

      return headers;
    };

    await app.register(async (mcpApp) => {
      mcpApp.removeContentTypeParser("application/json");
      mcpApp.addContentTypeParser(
        "application/json",
        { parseAs: "buffer", bodyLimit: MCP_REQUEST_MAX_BYTES },
        (_req, body, done) => done(null, body),
      );
      // Request-owned release BARRIER for the prepare()-stage transport budget.
      // A reservation is released EXACTLY ONCE, and only when ALL hold:
      //   (a) callback quiescence: the dispatch callback never started (errors
      //       and aborts in onRequest/preParsing, before the route handler) or
      //       has fully settled (the handler's finally ran after dispatch +
      //       materialization), and
      //   (b) a terminal state: onResponse (response fully sent), onError
      //       (hook/handler failure), onRequestAbort (no response will be sent),
      //       or an observed premature request/response stream close (client
      //       disconnect at ANY point, including mid-response), and
      //   (c) stream quiescence: no parsing-stage pipe owns body buffers -
      //       streamActive clears only after BOTH ends of the pipe have actually
      //       CLOSED (destroy() only schedules close, and an IncomingMessage
      //       'close' can fire when the body is fully read while the Transform
      //       still holds undelivered chunks).
      // The release fn is idempotent, so overlapping terminal paths are safe.
      const mcpState = (request: any) =>
        (request.mcpState ??= {
          prepared: undefined,
          callbackStarted: false,
          callbackSettled: false,
          terminal: false,
          aborted: false,
          streamActive: false,
          released: false,
          detach: undefined,
        });
      const mcpMaybeRelease = (request: any) => {
        const st = mcpState(request);
        if (!st.prepared || st.released || !st.terminal) return;
        if (st.callbackStarted && !st.callbackSettled) return; // callback still allocates
        if (st.streamActive) return; // parser/pipe still holds body buffers
        // Exactly-once enforced HERE: terminal paths overlap (onError then
        // onResponse on the error path, abort + socket close, ...), so the
        // barrier does not rely on the release fn being idempotent.
        st.released = true;
        st.prepared.release();
      };
      mcpApp.addHook("onRequest", async (request, reply) => {
        // Request-lifetime disconnect observers, registered BEFORE the first
        // await so a close during prepare is observed. They attach to the
        // request/response objects (per-request lifetimes), NOT the socket, and
        // detach when the response closes - keep-alive connections outlive
        // requests, so per-request listeners on connection-lifetime objects
        // would accumulate (MaxListeners + retained state).
        const st = mcpState(request as any);
        const onReqClose = () => {
          // Node >= 18 fires 'close' on a fully-read request too; only a close
          // BEFORE completion is a premature disconnect.
          if (!request.raw.complete) {
            st.aborted = true;
            st.terminal = true;
            mcpMaybeRelease(request as any);
          }
        };
        const onResClose = () => {
          // 'close' before the response finished flushing = connection died
          // mid-response (or before any response). Mark ABORTED as well as
          // terminal: the post-prepare short-circuit checks aborted, and a
          // full-body close during prepare must not continue the lifecycle.
          if (!reply.raw.writableEnded || !reply.raw.writableFinished) {
            st.aborted = true;
            st.terminal = true;
            mcpMaybeRelease(request as any);
          }

          st.detach?.();
        };
        st.detach = () => {
          request.raw.removeListener("close", onReqClose);
          reply.raw.removeListener("close", onResClose);
        };
        request.raw.once("close", onReqClose);
        reply.raw.once("close", onResClose);

        const prepared = await mcpHandler.prepare(
          new Request(mcpResource, { method: "POST", headers: mcpHeaders(request) }),
          request.ip,
        );
        if (prepared instanceof Response) {
          st.detach();
          reply.code(prepared.status);
          prepared.headers.forEach((value, key) => reply.header(key, value));
          return reply.send(Buffer.from(await prepared.arrayBuffer()));
        }

        // Merge, never overwrite: an abort during `await prepare` lands on the
        // lazily-created state (the observers/hooks run even mid-onRequest), and
        // wiping it would strand the just-taken reservation.
        st.prepared = prepared;
        mcpMaybeRelease(request as any);
        // Aborted mid-prepare: do NOT continue the lifecycle into preParsing.
        // Reply (goes nowhere - the socket is gone) to short-circuit the hooks.
        if (st.aborted) return reply.code(408).send({ error: { code: "request_aborted" } });
      });
      mcpApp.addHook("onResponse", async (request) => {
        const st = mcpState(request);
        st.detach?.();
        st.terminal = true;
        mcpMaybeRelease(request);
      });
      mcpApp.addHook("onError", async (request) => {
        const st = mcpState(request);
        st.terminal = true;
        mcpMaybeRelease(request);
      });
      mcpApp.addHook("onRequestAbort", async (request) => {
        const st = mcpState(request);
        st.aborted = true;
        st.terminal = true;
        mcpMaybeRelease(request);
      });
      mcpApp.addHook("preParsing", async (request, _reply, payload) => {
        // Declared async so the hook runner advances on the returned promise:
        // pinned fastify 5.12.7 hooks.js preParsingHookRunner advances ONLY via
        // the 4th-callback or a returned thenable - a bare Transform is NOT
        // thenable, so a non-async 3-arg hook returning the stream hangs every
        // authorized POST (verified against the installed source). There is NO
        // await in this body: stage activation is fully synchronous, so no
        // abort can slip into a gap where the barrier thinks no stage is
        // running.
        const st = mcpState(request as any);
        // Refuse to START a new allocation stage on an already-terminal request
        // (abort landed during onRequest's await prepare). Destroy the incoming
        // body stream so its buffers drain; the reservation was already released
        // by the abort path.
        if (st.terminal || st.aborted) {
          payload.destroy();
          return payload;
        }

        st.streamActive = true;
        let total = 0;
        // Reserved bound from the onRequest-stage prepare(); the early-Response
        // path replies inside onRequest, so preParsing only runs with mcpState
        // set. Defensive fallback is the class cap.
        const max = st.prepared?.maxBodyBytes ?? MCP_REQUEST_MAX_BYTES;
        const bound = new Transform({
          transform(chunk, _encoding, callback) {
            total += chunk.length;
            if (total > max) callback(Object.assign(new Error("request body too large"), { statusCode: 413 }));
            else callback(null, chunk);
          },
        });
        // Quiescence barrier: the stream stage owns body buffers until BOTH ends
        // have actually CLOSED - destroy() only schedules close, it does not
        // prove quiescence. Source teardown destroys the DESTINATION only:
        // destroying the IncomingMessage kills the socket, which prevents the
        // framework's error response (e.g. the 413) from ever being sent
        // (verified against pinned fastify 5.12.7: destroying the source on a
        // parser-bound error produced a connection reset with NO response).
        let payloadClosed = false;
        let boundClosed = false;
        let abnormal = false;
        let torn = false;
        const teardownDest = () => {
          if (torn) return;
          torn = true;
          payload.unpipe(bound);
          if (!bound.destroyed) bound.destroy();
        };
        const settled = () => {
          if (payloadClosed && boundClosed) {
            st.streamActive = false;
            mcpMaybeRelease(request as any);
          }
        };
        payload.once("error", () => {
          abnormal = true;
          teardownDest();
        });
        payload.once("close", () => {
          cleanupDrain?.();
          payloadClosed = true;
          // Premature source close (abort/socket): drop the destination. A
          // NORMAL close (body fully read, complete) leaves the pipe to drain -
          // bound closes on its own after delivering its buffered tail.
          // IncomingMessage.complete: true once the body was fully read.
          if (abnormal || !(payload as any).complete) teardownDest();
          settled();
        });
        // Drain lifecycle: the timer/listeners of a bound-stage error are
        // released by cleanupDrain on payload close, on response finish/close,
        // on the byte cap, or at the deadline - no oversized request retains
        // them past its own lifetime.
        let cleanupDrain: (() => void) | undefined;
        bound.once("error", () => {
          abnormal = true;
          // 413 path: do NOT destroy the source immediately - unpipe and DRAIN
          // it so the connection stays alive for Fastify's error response (the
          // parser's own listener on bound receives the error and drives the
          // 413).
          const src = payload as any;
          const res = (_reply as any).raw;
          let drained = 0;
          let capHit = false;
          const destroySrc = () => {
            cleanupDrain?.();
            if (!src.destroyed) src.destroy();
          };
          const onDrain = (chunk: Buffer) => {
            drained += chunk.length;
            if (drained > MCP_DRAIN_MAX_BYTES && !capHit) {
              capHit = true;
              // Byte cap: stop reading NOW (bounded memory), but do NOT destroy
              // the source before the framework's 413 has actually FLUSHED -
              // the cap can be reached in the same event turn as the error,
              // before any response bytes left. Destroy on response finish (or
              // close); the drain deadline below is the bounded fallback.
              src.removeListener("data", onDrain);
              src.pause?.();
              if (res.writableFinished) destroySrc();
              else {
                res.once("finish", destroySrc);
                res.once("close", destroySrc);
              }
            }
          };
          // Bounded fallback: an endless/slow body may not hold the reservation
          // past the deadline even if the response never flushes.
          const drainTimer = setTimeout(destroySrc, MCP_DRAIN_TIMEOUT_MS);
          let drainCleaned = false;
          cleanupDrain = () => {
            if (drainCleaned) return;
            drainCleaned = true;
            clearTimeout(drainTimer);
            src.removeListener("data", onDrain);
            res.removeListener("finish", destroySrc);
            res.removeListener("close", destroySrc);
          };
          src.on("data", onDrain);
          src.resume?.();
        });
        bound.once("close", () => {
          boundClosed = true;
          settled();
        });
        // Defer the pipe one tick: the content parser attaches its error/data
        // listeners on the returned stream in THIS turn. An immediate pipe can
        // emit the 413 error before any parser listener exists - the error is
        // lost and the request hangs with NO response (observed against the
        // pinned install; the deferred pipe yields HTTP/1.1 413 + clean close).
        setImmediate(() => {
          if (!bound.destroyed && !(payload as any).destroyed) payload.pipe(bound);
          else if (!bound.destroyed) bound.destroy();
        });
        return bound;
      });
      mcpApp.post("/mcp", { bodyLimit: MCP_REQUEST_MAX_BYTES }, async (request, reply) => {
        const st = mcpState(request as any);
        st.callbackStarted = true;
        try {
          const req = new Request(mcpResource, {
            method: "POST",
            headers: mcpHeaders(request),
            body: request.body as unknown as BodyInit,
          });
          const res = await mcpHandler.dispatch(req, st.prepared);
          reply.code(res.status);
          res.headers.forEach((value, key) => {
            if (key.toLowerCase() !== "content-length") reply.header(key, value);
          });
          return reply.send(Buffer.from(await res.arrayBuffer()));
        } finally {
          // Callback + materialization settled. Success path: release waits for
          // onResponse (bytes fully sent). Abort path: onResponse never fires and
          // the abort hook may have arrived while the callback was still running,
          // so re-run the barrier HERE - terminal is set, settlement is now true.
          st.callbackSettled = true;
          mcpMaybeRelease(request as any);
        }
      });
    });
    // Clone-only MCP reservation gauge for the acceptance harness (proves
    // exactly-once release on success/abort/error). HARD gates, all required:
    // STUDIO_MCP_CLONE=1 (set only in the disposable acceptance clone env), the
    // RAW socket peer must be loopback (request.raw.socket.remoteAddress - never
    // proxy-derived request.ip), and an exact fixture-token header match. 404 on
    // any mismatch so the route is indistinguishable from absent.
    app.get("/api/studio/dev/mcp-inflight", async (request: any, reply) => {
      const peer = request.raw?.socket?.remoteAddress ?? "";
      const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer);
      const token = process.env.STUDIO_MCP_CLONE_TOKEN ?? "";
      const authed = token.length > 0 && request.headers["x-clone-fixture"] === token;
      if (process.env.STUDIO_MCP_CLONE !== "1" || !loopback || !authed)
        return reply.code(404).send({ error: "Not Found" });
      return mcpInflightStats();
    });
    // Clone-only Stripe mock capture/control (same HARD gates as the gauge
    // above: STUDIO_MCP_CLONE=1 + loopback RAW peer + exact fixture token, 404
    // on any mismatch). Capture lets the acceptance driver bind returned
    // session/refund/customer ids to actual mock receipts; control actions
    // (complete a session, seed a payment intent) are capture-logged themselves.
    const mockGate = (request: any): boolean => {
      const peer = request.raw?.socket?.remoteAddress ?? "";
      const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer);
      const token = process.env.STUDIO_MCP_CLONE_TOKEN ?? "";
      const authed = token.length > 0 && request.headers["x-clone-fixture"] === token;
      // NODE_ENV=development is part of the same gate set as the client factory
      // (stripe.ts): the capture/control surface cannot exist where the mock
      // client itself cannot.
      return (
        process.env.NODE_ENV === "development" &&
        process.env.STUDIO_MCP_CLONE === "1" &&
        process.env.STUDIO_STRIPE_MOCK_LOCAL === "1" &&
        loopback &&
        authed
      );
    };
    app.get("/api/studio/dev/mock-capture", async (request: any, reply) => {
      if (!mockGate(request)) return reply.code(404).send({ error: "Not Found" });
      const { getStripeMockCapture } = await import("./node-billing/stripe-mock.js");
      return { capture: getStripeMockCapture() };
    });
    app.post("/api/studio/dev/mock-control", async (request: any, reply) => {
      if (!mockGate(request)) return reply.code(404).send({ error: "Not Found" });
      const { stripeMockControl } = await import("./node-billing/stripe-mock.js");
      const body = (request.body ?? {}) as { action?: string };
      if (typeof body.action !== "string" || !body.action) return reply.code(400).send({ error: "action required" });
      try {
        return { result: stripeMockControl(body as never) };
      } catch (e: any) {
        return reply.code(400).send({ error: String(e?.message ?? e).slice(0, 200) });
      }
    });
    app.get("/mcp", async (_req, reply) => reply.code(405).send({ error: { code: "method_not_allowed" } }));
    app.delete("/mcp", async (_req, reply) => reply.code(405).send({ error: { code: "method_not_allowed" } }));

    // Discovery forwarding. better-auth serves OAuth/OIDC metadata under the auth
    // base path (issuer-inserted). MCP clients also probe the ORIGIN root and the
    // resource-path-inserted alias (RFC 9728); forward both to the auth handler.
    const forwardToAuth = (path: string) => async (request: any, reply: any) => {
      const res = await auth.handler(
        new Request(`${authBaseURL}/api/auth${path}`, { headers: { accept: "application/json" } }),
      );
      reply.code(res.status);
      res.headers.forEach((v: string, k: string) => {
        if (k.toLowerCase() !== "content-length") reply.header(k, v);
      });
      return reply.send(Buffer.from(await res.arrayBuffer()));
    };
    app.get("/.well-known/oauth-authorization-server", forwardToAuth("/.well-known/oauth-authorization-server"));
    app.get("/.well-known/openid-configuration", forwardToAuth("/.well-known/openid-configuration"));
    // RFC 9728 protected-resource metadata. The mcp() plugin matches ONLY the
    // origin-root path, so the forward keeps the path unchanged. Both the
    // resource-path-inserted alias and the plain root variant must answer 200.
    // Public discovery document: answer any browser origin so cross-origin MCP
    // clients can fetch it.
    const forwardProtectedResource = (path: string) => async (request: any, reply: any) => {
      const res = await auth.handler(new Request(`${authBaseURL}${path}`, { headers: { accept: "application/json" } }));
      reply.code(res.status);
      res.headers.forEach((v: string, k: string) => {
        if (k.toLowerCase() !== "content-length") reply.header(k, v);
      });
      reply.header("access-control-allow-origin", "*");
      return reply.send(Buffer.from(await res.arrayBuffer()));
    };
    app.get("/.well-known/oauth-protected-resource", forwardProtectedResource("/.well-known/oauth-protected-resource"));
    app.get(
      "/.well-known/oauth-protected-resource/mcp",
      forwardProtectedResource("/.well-known/oauth-protected-resource/mcp"),
    );

    // OAuth consent UI routes.
    registerOAuthConsentRoutes(app, {
      authBaseURL,
      betterAuthSecret: process.env.BETTER_AUTH_SECRET ?? "",
      authHandler: (req) => auth.handler(req),
      trustedOrigins: [...trustedOrigins] as string[],
    });
    // ==== end MCP block ====
    app.get("/api/health", async () => ({ ok: true, app: "adsurf-node-studio", version: "revamp" }));
    app.get("/api/me", async (request, reply) => {
      const session = await auth.api.getSession({ headers: request.headers as Record<string, string> });
      if (!session?.user)
        return reply.code(401).send({ error: { code: "unauthenticated", message: "ログインが必要です。" } });
      return { user: session.user, isAdmin: currentAdmin(session.user) };
    });
    return app;
  } catch (error) {
    await app.close().catch(() => {});
    throw error;
  }
}
