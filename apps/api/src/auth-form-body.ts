// OAuth 2.1 token-style requests (RFC 6749 s4.1.3 token, RFC 7009 revoke,
// RFC 7662 introspect) are application/x-www-form-urlencoded, and the
// oauth-provider endpoints allow ONLY that media type. Fastify has no parser
// for it, so such requests were answered 415 before the /api/auth/* handler
// ran, and the handler re-serialized every body with JSON.stringify.
//
// Narrow by design:
//  - the parser accepts form bodies ONLY under /api/auth/oauth2/; anywhere
//    else it answers the same 415 Fastify gave before (no new accepted
//    surface on other routes, incl. webhooks and the /mcp bridge);
//  - the body stays the raw string and is forwarded verbatim; the provider
//    still enforces media type, PKCE, DPoP, origin and client policy;
//  - non-form bodies keep the exact previous JSON.stringify forwarding.
import type { FastifyInstance, FastifyRequest } from "fastify";

export const FORM_MEDIA_TYPE = "application/x-www-form-urlencoded";
const OAUTH_FORM_PREFIX = "/api/auth/oauth2/";
const FORM_BODY_LIMIT = 64 * 1024; // token requests are tiny; far below the global 12MB

const mediaTypeOf = (value: unknown): string =>
  typeof value === "string" ? value.split(";")[0].trim().toLowerCase() : "";

export const isFormRequest = (request: Pick<FastifyRequest, "headers">): boolean =>
  mediaTypeOf(request.headers["content-type"]) === FORM_MEDIA_TYPE;

// Path of the request as the route sees it (query stripped). No decoding: a
// percent-encoded or otherwise odd prefix simply fails the startsWith check
// and gets the 415 it always got.
const pathOf = (url: string): string => {
  const q = url.indexOf("?");
  return q === -1 ? url : url.slice(0, q);
};

export function registerOAuthFormParser(app: FastifyInstance): void {
  app.addContentTypeParser(
    FORM_MEDIA_TYPE,
    { parseAs: "string", bodyLimit: FORM_BODY_LIMIT },
    (request, body, done) => {
      if (!pathOf(request.url).startsWith(OAUTH_FORM_PREFIX)) {
        const err: Error & { statusCode?: number } = new Error(`Unsupported Media Type: ${FORM_MEDIA_TYPE}`);
        err.statusCode = 415;
        done(err);
        return;
      }

      done(null, body);
    },
  );
}

// Body to hand to auth.handler: form requests forward the raw string
// verbatim; everything else keeps the previous JSON.stringify behavior.
export const authForwardBody = (request: Pick<FastifyRequest, "headers" | "body" | "method">): string | undefined => {
  if (["GET", "HEAD"].includes(request.method)) return undefined;
  if (isFormRequest(request) && typeof request.body === "string") return request.body;
  return JSON.stringify(request.body);
};
