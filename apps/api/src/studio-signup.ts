import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { domainToASCII } from "node:url";
import { APIError } from "better-auth/api";
import { sql } from "./db/index.js";

export const studioSignupEnabled = () => process.env.STUDIO_STAGING === "1";

const blocked = new Set(
  readFileSync(new URL("../data/disposable_email_blocklist.conf", import.meta.url), "utf8")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("#")),
);

export function disposableEmail(email: string): boolean {
  const domain = domainToASCII(email.split("@").pop()?.toLowerCase() ?? "");
  const parts = domain.split(".");
  return parts.some((_, i) => blocked.has(parts.slice(i).join(".")));
}

const cloudflare = new BlockList();

// Cloudflare public CIDRs, snapshot 2026-11-04. Refresh against official source.
for (const cidr of [
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22",
  "2400:cb00::/32",
  "2606:4700::/32",
  "2803:f800::/32",
  "2405:b500::/32",
  "2405:8100::/32",
  "2a06:98c0::/29",
  "2c0f:f248::/32",
]) {
  const [ip, bits] = cidr.split("/");
  cloudflare.addSubnet(ip, Number(bits), ip.includes(":") ? "ipv6" : "ipv4");
}

function normalizedIp(ip: string) {
  return ip.replace(/^::ffff:/, "");
}

export function signupClientIp(req: { ip: string; headers: Record<string, unknown> }): string | null {
  const nearest = normalizedIp(req.ip);
  const cf = typeof req.headers["cf-connecting-ip"] === "string" ? normalizedIp(req.headers["cf-connecting-ip"]) : "";
  // req.ip is resolved only through the explicitly pinned reverse proxy. Do not
  // trust a client-supplied CF header unless that resolved peer is Cloudflare.
  if (isIP(nearest) && cloudflare.check(nearest, nearest.includes(":") ? "ipv6" : "ipv4") && isIP(cf)) return cf;
  return isIP(nearest) ? nearest : null;
}

export async function checkStudioSignup(user: { email: string }, headers?: Headers | null) {
  if (!studioSignupEnabled()) return;
  if (disposableEmail(user.email))
    throw new APIError("BAD_REQUEST", {
      code: "disposable_email",
      message: "使い捨てメールアドレスは利用できません。",
    });
  // This header is unconditionally removed/replaced by the HTTP entrypoint.
  const ip = headers?.get("x-studio-client-ip");
  if (!ip || !isIP(ip))
    throw new APIError("FORBIDDEN", {
      code: "signup_ip_unavailable",
      message: "登録元を確認できません。時間をおいてお試しください。",
    });
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("Signup abuse guard requires the existing auth secret");
  const ipHash = createHmac("sha256", secret).update(`studio-signup:${ip}`).digest("hex");
  const limit = Number(process.env.STUDIO_SIGNUPS_PER_IP_DAY ?? 5);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid signup limit");
  const allowed = await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${ipHash}, 0))`;
    const [row] =
      await tx`SELECT count(*)::int AS count FROM studio_signup_attempts WHERE ip_hash=${ipHash} AND created_at > now() - interval '24 hours'`;
    if (row.count >= limit) return false;
    await tx`INSERT INTO studio_signup_attempts (ip_hash) VALUES (${ipHash})`;
    return true;
  });
  // Failed creates count too. No raw IP or email is stored in this quota table.
  if (!allowed)
    throw new APIError("TOO_MANY_REQUESTS", {
      code: "signup_rate_limited",
      message: "この接続元からの登録上限に達しました。時間をおいてお試しください。",
    });
}
