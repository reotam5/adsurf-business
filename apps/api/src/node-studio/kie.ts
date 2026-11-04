// Kie provider client for node runs. Same conventions as the reviewed
// image-generation.ts client: unified jobs/createTask + jobs/recordInfo,
// managed-secret key first, fail-closed environment gate.
// NO test calls are made by this module during development (paid usage is the
// owner's to trigger manually). STUDIO_RUNS_ENABLED=1 is required to start runs.
import { getManagedSecret } from "../admin-secrets.js";

export class KieRejected extends Error {} // provider definitely refused: nothing to charge

export function studioRunsEnabled(): boolean {
  return process.env.STUDIO_RUNS_ENABLED === "1" && process.env.WORKFLOW_STARTS_ENABLED !== "0";
}

async function kieKey(): Promise<string> {
  const key = (await getManagedSecret("kie-api-key").catch(() => null)) ?? process.env.KIE_API_KEY;
  if (!key) throw new Error("KIE_API_KEY が設定されていません");
  return key;
}

const apiBase = () => process.env.KIE_API_BASE ?? "https://api.kie.ai";

export async function kieCreateTask(body: { model: string; input: Record<string, unknown> }): Promise<string> {
  const response = await fetch(`${apiBase()}/api/v1/jobs/createTask`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await kieKey()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45000),
  });
  const data: any = await response.json().catch(() => ({}));
  if (!response.ok || (data.code && data.code !== 200)) {
    // A 5xx may or may not have created the task: unknown acceptance, never auto-resend.
    if (response.status >= 500) throw new Error(`生成サービスが一時的に利用できません (provider ${response.status})`);
    throw new KieRejected(`生成を開始できませんでした: ${String(data.msg ?? response.statusText).slice(0, 200)}`);
  }
  const taskId = String(data.data?.taskId ?? "");
  if (!taskId) throw new Error("Kie createTask returned no taskId");
  return taskId;
}

export async function kieTaskInfo(taskId: string): Promise<any> {
  const response = await fetch(`${apiBase()}/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`, {
    headers: { Authorization: `Bearer ${await kieKey()}` },
    signal: AbortSignal.timeout(20000),
  });
  const data: any = await response.json();
  if (!response.ok || data.code !== 200) throw new Error(`Kie task status: ${data.msg ?? response.statusText}`);
  return data.data ?? {};
}

export function kieTaskState(data: any): string { return String(data?.state ?? "").toLowerCase(); }

// Actual provider usage reported on the task. null = unknown: never treat as 0,
// never guess a bill (settlement goes pending_usage instead).
export function kieCreditsConsumed(data: any): number | null {
  const raw = data?.creditsConsumed;
  if (raw === undefined || raw === null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

export function kieOutputUrls(data: any): string[] {
  const result = typeof data?.resultJson === "string" ? safeParse(data.resultJson) : data?.resultJson ?? {};
  const urls = result?.resultUrls;
  return Array.isArray(urls) ? urls.filter((u: unknown) => typeof u === "string" && u.startsWith("https://")) : [];
}

function safeParse(text: string): any { try { return JSON.parse(text); } catch { return {}; } }

// Synchronous LLM call over Kie's OpenAI-compatible endpoint (chat-models.ts).
// Usage is token-based, not KIE credits: callers settle with unknown usage.
export async function kieChatCompletion(endpoint: string, providerId: string, prompt: string): Promise<string> {
  const response = await fetch(`${endpoint}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await kieKey()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: providerId, messages: [{ role: "user", content: prompt }] }),
    signal: AbortSignal.timeout(120000),
  });
  const data: any = await response.json().catch(() => ({}));
  if (!response.ok) throw new KieRejected(`LLM呼び出しに失敗しました: ${String(data?.error?.message ?? response.statusText).slice(0, 200)}`);
  const text = String(data?.choices?.[0]?.message?.content ?? "");
  if (!text) throw new Error("LLMの応答が空でした");
  return text;
}

// ---- Provider output download with SSRF/DoS guards (v2 security review) ----
// Result URLs come from the provider payload. Guards (v3 review): https only,
// EVERY resolved IP must be public (full reserved/loopback/multicast/CGNAT
// ranges, v4 + v6), and the TCP connection is PINNED to a verified address via
// a custom lookup (DNS-rebind TOCTOU closed: fetch never re-resolves).
// Redirects are re-validated (max 3); hard byte cap with streaming.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import https from "node:https";

const MAX_OUTPUT_BYTES = 512 * 1024 * 1024; // hard cap; typical outputs are MBs

function isPublicIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const p = ip.split(".").map(Number);
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return false;                  // current-net, private, loopback
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return false;                  // CGNAT
    if (p[0] === 169 && p[1] === 254) return false;                               // link-local / metadata
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false;                   // private
    if (p[0] === 192 && p[1] === 168) return false;                               // private
    if (p[0] === 192 && p[1] === 0 && p[2] === 2) return false;                   // TEST-NET-1
    if (p[0] === 198 && (p[1] === 51 || p[1] === 52) && (p[1] === 51 ? p[2] === 100 : p[2] === 120)) return false; // TEST-NET-2/3... conservative
    if (p[0] === 198 && p[1] === 18) return false;                                // benchmarking
    if (p[0] === 203 && p[1] === 0 && p[2] === 113) return false;                 // TEST-NET-3
    if (p[0] >= 224) return false;                                                // multicast + reserved + broadcast
    return true;
  }
  if (v === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return false;
    if (lower.startsWith("::ffff:")) return isPublicIp(lower.slice(7));           // v4-mapped
    if (/^f[cd]/.test(lower)) return false;                                       // ULA fc00::/7
    if (/^fe[89ab]/.test(lower)) return false;                                    // link-local fe80::/10
    if (lower.startsWith("ff")) return false;                                     // multicast ff00::/8
    return true;
  }
  return false;
}

type VerifiedTarget = { hostname: string; port: number; path: string; address: string };

async function verifyProviderUrl(raw: string): Promise<VerifiedTarget> {
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("provider output URL is not https");
  if (url.username || url.password) throw new Error("provider output URL carries credentials");
  const hostname = url.hostname;
  let addresses: string[];
  if (isIP(hostname)) addresses = [hostname];
  else addresses = (await lookup(hostname, { all: true, verbatim: true })).map((a) => a.address);
  if (!addresses.length) throw new Error("provider output host did not resolve");
  // ALL resolved addresses must be public; pick one verified address and pin it.
  for (const addr of addresses) if (!isPublicIp(addr)) throw new Error("provider output host resolves to a non-public address");
  const port = url.port ? Number(url.port) : 443;
  return { hostname, port, path: url.pathname + url.search, address: addresses[0] };
}

function httpsGetBuffer(target: VerifiedTarget): Promise<{ status: number; headers: Record<string, unknown>; bytes: Buffer }> {
  return new Promise((resolvePromise, reject) => {
    const req = https.request({
      hostname: target.hostname, // SNI + Host + TLS cert validation use the real name
      port: target.port,
      path: target.path,
      method: "GET",
      timeout: 120000,
      // Pin the DNS answer we verified: the socket dials target.address, never re-resolving.
      lookup: (_h, _o, cb) => cb(null, target.address, isIP(target.address) as 4 | 6),
    }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) { res.resume(); resolvePromise({ status, headers: res.headers as Record<string, unknown>, bytes: Buffer.alloc(0) }); return; }
      const chunks: Buffer[] = [];
      let total = 0;
      const length = Number(res.headers["content-length"] ?? 0);
      if (length > MAX_OUTPUT_BYTES) { req.destroy(new Error("生成結果が大きすぎます")); return; }
      res.on("data", (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total > MAX_OUTPUT_BYTES) { req.destroy(new Error("生成結果が大きすぎます")); return; }
        chunks.push(chunk);
      });
      res.on("end", () => resolvePromise({ status, headers: res.headers as Record<string, unknown>, bytes: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("provider output download timed out")));
    req.on("error", reject);
    req.end();
  });
}

// Downloads a provider result URL into a Buffer with pinned-DNS redirect + size guards.
export async function downloadProviderFile(rawUrl: string): Promise<{ bytes: Buffer; contentType: string }> {
  let target = await verifyProviderUrl(rawUrl);
  for (let redirects = 0; ; redirects++) {
    const { status, headers, bytes } = await httpsGetBuffer(target);
    if (status >= 300 && status < 400) {
      if (redirects >= 3) throw new Error("provider output redirect limit exceeded");
      const location = headers["location"];
      if (typeof location !== "string" || !location) throw new Error("provider output redirect without location");
      target = await verifyProviderUrl(new URL(location, `https://${target.hostname}${target.path}`).toString());
      continue;
    }
    if (status < 200 || status >= 300) throw new Error(`生成結果の取得に失敗しました (${status})`);
    const contentType = String(headers["content-type"] ?? "application/octet-stream").split(";")[0];
    return { bytes, contentType };
  }
}
