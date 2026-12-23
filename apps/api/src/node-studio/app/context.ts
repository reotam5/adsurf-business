// Shared application context for BOTH interfaces (browser HTTP routes and the
// MCP endpoint). The identity + gate rules that used to live only in the
// node-studio-server preHandler hook resolve here, once, so no interface can
// bypass them and neither interface re-implements them.
//
// Gate matrix preserved exactly from the composed tree (node-studio-server.ts
// preHandler + per-route checks):
//   "studio": every AUTHENTICATED principal calling a studio/billing function
//     must have a verified email and must not be suspended. (preHandler hook
//     applied this to all /api/studio/* except the billing webhook.)
//   "me":     /api/me has no verified-email/suspension gate today; any
//     authenticated session is served. account.me mirrors that rule.
// Per-route requireNotSuspended re-checks stay inside the individual app
// functions, exactly where the routes had them (fresh read, cheap, and the
// rules differ per action).
import { eq } from "drizzle-orm";
import { auth } from "../../auth.js";
import { db } from "../../db/index.js";
import { users } from "../../db/schema.js";
import {
  accessError,
  accessFor,
  canRun,
  isAdminUser,
  isSuspended,
  type SessionUser,
  type WorkflowRow,
} from "../access.js";
import type { BillingService } from "../billing-service.js";
import { StudioError } from "../types.js";

// Single identity type for BOTH interfaces: endpoint.ts and the adapters
// import SessionUser from here, never a second definition.
export type { SessionUser } from "../access.js";

export type AppLogger = { warn(obj: unknown, msg: string): void; error(obj: unknown, msg: string): void };

export type AppContext = {
  user: SessionUser; // authenticated principal; id is authoritative
  ip?: string; // for IP-keyed rate limits (report); absent -> "unknown"
  log?: AppLogger;
};

// The database user row is the ONLY identity source of truth for both
// interfaces. HTTP session cookies and MCP access-token claims both resolve to
// it; MCP claims are never trusted beyond the verified subject id.
export async function loadUserRow(userId: string) {
  const [row] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  return row ?? null;
}

// Explicit identity DTO allowlist - exactly the fields better-auth's
// session.user carries today (users table columns, verified against the
// current schema 2026-11-11: id/name/email/emailVerified/image/createdAt/
// updatedAt). Never spread the DB row: a future users-table column must not
// silently leak through get_me, which must stay field-equal to HTTP /api/me
// (session.user shape).
function toSessionUser(row: {
  id: string;
  email?: string | null;
  name?: string | null;
  emailVerified?: boolean | null;
  image?: string | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}): SessionUser {
  return {
    id: row.id,
    email: row.email ?? null,
    name: row.name ?? null,
    emailVerified: row.emailVerified ?? false,
    image: row.image ?? null,
    createdAt: row.createdAt ?? null,
    updatedAt: row.updatedAt ?? null,
  } as unknown as SessionUser;
}

// The preHandler "studio" rule, moved into the shared layer unchanged.
export async function requireStudioPrincipal(userId: string): Promise<SessionUser> {
  const row = await loadUserRow(userId);
  if (!row) throw new StudioError(401, "unauthorized", "ログインが必要です。");
  if (!(row as { emailVerified?: boolean }).emailVerified) {
    throw new StudioError(403, "email_verification_required", "メールアドレスを確認してください。");
  }

  if (await isSuspended(row.id)) throw new StudioError(403, "account_suspended", "このアカウントは停止されています。");
  return toSessionUser(row);
}

// ---- HTTP interface resolution (Fastify request -> AppContext) ----
// Cookie session via the existing better-auth instance; the adapter then
// applies the SAME shared gate. requireUser()'s 401 wording is preserved.

export async function resolveHttpUser(req: any): Promise<SessionUser> {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user?.id) throw new StudioError(401, "unauthorized", "ログインが必要です。");
  return requireStudioPrincipal(session.user.id);
}

// Public surfaces (marketplace browse, shared view, report, catalog) accept an
// optional session. Parity with the hook: when a session IS present its
// principal must still pass the studio gate; anonymous callers pass through.
export async function resolveOptionalHttpUser(req: any): Promise<SessionUser | null> {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user?.id) return null;
  return requireStudioPrincipal(session.user.id);
}

// /api/me rule: authenticated, no verified-email/suspension gate (unchanged).
export async function resolveMeHttpUser(req: any): Promise<SessionUser> {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user?.id) throw new StudioError(401, "unauthenticated", "ログインが必要です。");
  const u = session.user as SessionUser;
  return { id: u.id, email: u.email ?? null, name: u.name ?? null };
}

// ---- MCP interface resolution (verified OAuth claims -> AppContext) ----
// requireMcpAuth (better-auth) has already verified the bearer token against
// the JWKS before this runs. claims.sub is the user id.

export async function resolveMcpUser(claims: { sub?: unknown }): Promise<SessionUser> {
  const sub = typeof claims?.sub === "string" ? claims.sub : "";
  if (!sub) throw new StudioError(401, "unauthorized", "ログインが必要です。");
  return requireStudioPrincipal(sub);
}

// account.me over MCP mirrors the HTTP rule: authenticated, no studio gate.
export async function resolveMeMcpUser(claims: { sub?: unknown }): Promise<SessionUser> {
  const sub = typeof claims?.sub === "string" ? claims.sub : "";
  if (!sub) throw new StudioError(401, "unauthenticated", "ログインが必要です。");
  const row = await loadUserRow(sub);
  if (!row) throw new StudioError(401, "unauthenticated", "ログインが必要です。");
  return toSessionUser(row);
}

// Shared run-access rule (was a routes.ts private helper; used by quote, run,
// workflow runs and node history). Verbatim semantics.
export async function requireRunAccess(user: SessionUser, workflow: WorkflowRow, billing: BillingService) {
  if (workflow.ownerId !== user.id && !isAdminUser(user)) {
    throw new StudioError(403, "import_required", "公開版をコピーしてから実行してください。");
  }

  const access = await accessFor(user, workflow, billing);
  if (!canRun(access)) throw accessError(access);
  return access;
}
