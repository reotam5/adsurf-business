// DEV-only debugging aid (CHAT_DEBUG_CAPTURE=1). Records the exact HTTP request
// the AI SDK sends to the model provider, taken at the fetch boundary, so the
// overlay shows the real outgoing payload and not a reconstruction.
export type LlmCapture = {
  id: string; at: number; method: string; url: string;
  headers: Record<string, string>; body: unknown; status: number | null; ms: number | null; error?: string;
};

const KEY = Symbol.for("adsurf.llm-capture");
const MAX = 40;
const MAX_BODY = 2_000_000;
const SECRET_HEADER = /^(authorization|proxy-authorization|x-api-key|api-key|cookie)$/i;

export const llmCaptureEnabled = () => process.env.CHAT_DEBUG_CAPTURE === "1";
const store = (): LlmCapture[] => ((globalThis as any)[KEY] ??= []);

export function installLlmCapture() {
  if (!llmCaptureEnabled()) return;
  const g = globalThis as any;
  if (g[Symbol.for("adsurf.llm-capture.installed")]) return;
  g[Symbol.for("adsurf.llm-capture.installed")] = true;
  const original = g.fetch.bind(g);
  g.fetch = async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url ?? "";
    let host = "";
    try { host = new URL(url).host; } catch { /* not absolute */ }
    if (host !== "api.kie.ai") return original(input, init);
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? (typeof input === "object" ? input.headers : undefined)).forEach((v, k) => { headers[k] = SECRET_HEADER.test(k) ? "[hidden]" : v; });
    let body: unknown = "[non-text body]";
    const raw = init?.body;
    if (typeof raw === "string") {
      if (raw.length > MAX_BODY) body = "[body larger than 2MB not stored]";
      else { try { body = JSON.parse(raw); } catch { body = raw; } }
    }
    const entry: LlmCapture = { id: crypto.randomUUID(), at: Date.now(), method: init?.method ?? "GET", url, headers, body, status: null, ms: null };
    store().push(entry);
    if (store().length > MAX) store().shift();
    const t0 = Date.now();
    try {
      const res = await original(input, init);
      entry.status = res.status; entry.ms = Date.now() - t0;
      return res;
    } catch (e: any) {
      entry.error = String(e?.message ?? e); entry.ms = Date.now() - t0;
      throw e;
    }
  };
}

export const llmCaptures = () => store().slice();
