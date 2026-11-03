// DEV-only debugging aid (CHAT_DEBUG_CAPTURE=1). Records the exact HTTP request
// the AI SDK sends to the model provider, taken at the fetch boundary, so the
// overlay shows the real outgoing payload and not a reconstruction.
//
// Ownership is exact: the workflow step runtime keeps the current run id in a
// process-wide AsyncLocalStorage, which the fetch wrapper reads at dispatch time.
// A request made outside a workflow step has no run id and is never returned.
export type LlmCapture = {
  id: string; runId: string | null; at: number; method: string; url: string;
  headers: Record<string, string>; rawBody: string | null; body: unknown; status: number | null; ms: number | null; error?: string;
};

const KEY = Symbol.for("adsurf.llm-capture");
const STATS = Symbol.for("adsurf.llm-capture.stats");
const STEP_CONTEXT = Symbol.for("WORKFLOW_STEP_CONTEXT_STORAGE");
const MAX = 60;
const MAX_BODY = 4_000_000;
const SECRET_HEADER = /^(authorization|proxy-authorization|x-api-key|api-key|cookie)$/i;

export const llmCaptureEnabled = () => process.env.CHAT_DEBUG_CAPTURE === "1";
const store = (): LlmCapture[] => ((globalThis as any)[KEY] ??= []);
const stats = (): { kieRequests: number; unbound: number } => ((globalThis as any)[STATS] ??= { kieRequests: 0, unbound: 0 });

const currentRunId = (): string | null => {
  try {
    const run = (globalThis as any)[STEP_CONTEXT]?.getStore?.()?.workflowMetadata?.workflowRunId;
    return typeof run === "string" && run ? run : null;
  } catch { return null; }
};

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
    stats().kieRequests++;
    const runId = currentRunId();
    if (!runId) stats().unbound++;
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? (typeof input === "object" ? input.headers : undefined)).forEach((v, k) => { headers[k] = SECRET_HEADER.test(k) ? "[hidden]" : v; });
    const raw = typeof init?.body === "string" ? init.body : null;
    let rawBody: string | null = null;
    let body: unknown = "[non-text body]";
    if (raw !== null) {
      if (raw.length > MAX_BODY) body = "[body larger than 4MB not stored]";
      else { rawBody = raw; try { body = JSON.parse(raw); } catch { body = raw; } }
    }
    // Only bound requests are kept; an unbound one is counted but its content is dropped.
    const entry: LlmCapture = { id: crypto.randomUUID(), runId, at: Date.now(), method: init?.method ?? "GET", url, headers, rawBody, body, status: null, ms: null };
    if (runId) {
      store().push(entry);
      if (store().length > MAX) store().shift();
    }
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

// Captures that belong to the given runs, newest first. Nothing else is returned.
export const llmCapturesForRuns = (runIds: Set<string>, limit = 10) =>
  store().filter((c) => c.runId !== null && runIds.has(c.runId)).slice(-limit).reverse();
export const llmCaptureStats = () => ({ ...stats() });
