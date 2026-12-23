import { requireMcpAuth } from "@better-auth/mcp";
import { auth } from "../../auth.js";
import { requireStudioPrincipal } from "../app/context.js";
import type { SessionUser } from "../access.js";

// The media contract accepts Bearer only. The same pinned verifier as /mcp
// rejects a sender-bound token used without its DPoP scheme/proof.
export async function resolveBearerUser(
  authHeader: string | undefined,
  _authBaseURL: string,
  resource: string,
): Promise<SessionUser | null> {
  if (!authHeader || !/^Bearer\s+/i.test(authHeader.trim())) return null;
  let subject: string | null = null;
  const verify = requireMcpAuth(
    auth,
    async (_request, claims) => {
      if (typeof claims.sub !== "string" || !claims.sub) throw new Error("access token has no subject");
      subject = claims.sub;
      return new Response(null, { status: 204 });
    },
    { resource },
  );
  const response = await verify(new Request(resource, { headers: { authorization: authHeader } }));
  if (response.status !== 204 || !subject) throw new Error("invalid_token");
  return requireStudioPrincipal(subject);
}
