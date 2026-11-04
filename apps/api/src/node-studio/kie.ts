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
// Result URLs come from the provider payload. Validate every hop: https only,
// public DNS only, redirects re-validated (max 3), and a hard byte cap.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const MAX_OUTPUT_BYTES = 512 * 1024 * 1024; // hard cap; typical outputs are MBs

function isPublicIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const p = ip.split(".").map(Number);
    if (p[0] === 10 || p[0] === 127 || p[0] === 0) return false;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false;
    if (p[0] === 192 && p[1] === 168) return false;
    if (p[0] === 169 && p[1] === 254) return false; // link-local / metadata
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return false; // CGNAT
    return true;
  }
  if (isIP(ip) === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return false;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return false; // ULA
    if (lower.startsWith("fe80")) return false; // link-local
    if (lower.startsWith("::ffff:")) return isPublicIp(lower.slice(7)); // v4-mapped
    return true;
  }
  return false;
}

async function assertPublicHttpsUrl(raw: string): Promise<URL> {
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("provider output URL is not https");
  if (url.username || url.password) throw new Error("provider output URL carries credentials");
  const host = url.hostname;
  if (isIP(host)) {
    if (!isPublicIp(host)) throw new Error("provider output host is not public");
  } else {
    const { address } = await lookup(host); // DNS rebind note: re-resolved by fetch; pinned-IP fetch is not available here, so hosts must be provider-CDN shaped
    if (!isPublicIp(address)) throw new Error("provider output host resolves to a private address");
  }
  return url;
}

// Downloads a provider result URL into a Buffer with redirect + size guards.
export async function downloadProviderFile(rawUrl: string): Promise<{ bytes: Buffer; contentType: string }> {
  let url = await assertPublicHttpsUrl(rawUrl);
  for (let redirects = 0; ; redirects++) {
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(120000) });
    if (response.status >= 300 && response.status < 400) {
      if (redirects >= 3) throw new Error("provider output redirect limit exceeded");
      const location = response.headers.get("location");
      if (!location) throw new Error("provider output redirect without location");
      url = await assertPublicHttpsUrl(new URL(location, url).toString());
      continue;
    }
    if (!response.ok) throw new Error(`生成結果の取得に失敗しました (${response.status})`);
    const length = Number(response.headers.get("content-length") ?? 0);
    if (length > MAX_OUTPUT_BYTES) throw new Error("生成結果が大きすぎます");
    if (!response.body) throw new Error("生成結果の本文がありません");
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_OUTPUT_BYTES) { await reader.cancel().catch(() => {}); throw new Error("生成結果が大きすぎます"); }
      chunks.push(Buffer.from(value));
    }
    const contentType = (response.headers.get("content-type") ?? "application/octet-stream").split(";")[0];
    return { bytes: Buffer.concat(chunks), contentType };
  }
}
