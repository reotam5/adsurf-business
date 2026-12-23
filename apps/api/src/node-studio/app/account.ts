// Shared account identity read. Source: node-studio-server.ts GET /api/me
// (regular-1558, lines 129-134) - moved verbatim. The /api/me route
// intentionally has neither the emailVerified nor the suspension gate
// (the preHandler hook covers only /api/studio/*) - preserved.
// The shared function receives the already-authenticated principal; the
// 401 path stays in the adapters. Signature matches the shared layer.
import type { SessionUser } from "../access.js";

const admins = () =>
  new Set(
    (process.env.ADMIN_EMAILS ?? "reotamai5@gmail.com")
      .split(",")
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean),
  );

export async function getMe(user: SessionUser) {
  const email = (user.email ?? "").toLowerCase();
  return { user, isAdmin: admins().has(email) };
}
