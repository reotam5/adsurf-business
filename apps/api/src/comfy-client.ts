// ComfyUI API client for staging workflow execution.
// No agent-paid calls: submit() is only invoked from user-initiated routes.
export interface ComfyUploadResult { name: string; subfolder: string; type: string }
export interface ComfyCreditReceipt { nodeId: string; spent: number; remaining: number; estimated: boolean }
export interface ComfyHistoryEntry {
  status: { completed: boolean; status_str?: string; messages?: any[] };
  outputs: Record<string, any>;
}

const BASE = () => (process.env.COMFY_BASE_URL || "http://adsurf-dev-comfyui:8188").replace(/\/$/, "");

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE()}${path}`, init);
  if (!res.ok) throw new Error(`ComfyUI ${path} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

export async function comfyUploadImage(buf: Buffer, filename: string): Promise<ComfyUploadResult> {
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(buf)]), filename);
  form.append("overwrite", "true");
  return req<ComfyUploadResult>("/upload/image", { method: "POST", body: form as any });
}

// Validates AND enqueues server-side. Call only for user-authorized runs.
export async function comfySubmit(graph: Record<string, any>): Promise<string> {
  const out = await req<{ prompt_id: string; error?: any; node_errors?: any }>("/prompt", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: graph }),
  });
  if ((out as any).error) throw new Error(`ComfyUI prompt rejected: ${JSON.stringify((out as any).error).slice(0, 300)}`);
  return out.prompt_id;
}

export async function comfyHistory(promptId: string): Promise<ComfyHistoryEntry | null> {
  const h = await req<Record<string, ComfyHistoryEntry>>(`/history/${encodeURIComponent(promptId)}`);
  return h[promptId] ?? null;
}

// Provider-reported credit receipts persisted by the KIE pack's ui output.
// estimated=true means balance-delta fallback: NEVER settle those automatically.
export function comfyCreditReceipts(entry: ComfyHistoryEntry): ComfyCreditReceipt[] {
  const out: ComfyCreditReceipt[] = [];
  for (const [nodeId, o] of Object.entries(entry.outputs ?? {})) {
    const msgs: string[] = o?.kie_credit_receipt ?? [];
    for (const m of msgs) {
      const estimated = m.startsWith("Estimated spent");
      const sm = m.match(/(?:Credits spent|Estimated spent \(balance change\)): ([\d.]+)/);
      const rm = m.match(/Credits left: ([\d.]+)/);
      if (sm) out.push({ nodeId, spent: Number(sm[1]), remaining: rm ? Number(rm[1]) : -1, estimated });
    }
  }
  return out;
}

// Collect generated file references (images/videos) from history outputs.
export function comfyOutputFiles(entry: ComfyHistoryEntry): { filename: string; subfolder: string; type: string }[] {
  const files: { filename: string; subfolder: string; type: string }[] = [];
  for (const o of Object.values(entry.outputs ?? {})) {
    for (const key of ["images", "gifs", "videos", "files"]) {
      for (const f of o?.[key] ?? []) {
        if (f?.filename) files.push({ filename: f.filename, subfolder: f.subfolder ?? "", type: f.type ?? "output" });
      }
    }
  }
  return files;
}

export async function comfyDownloadFile(f: { filename: string; subfolder: string; type: string }): Promise<Buffer> {
  const q = new URLSearchParams({ filename: f.filename, subfolder: f.subfolder, type: f.type });
  const res = await fetch(`${BASE()}/view?${q}`);
  if (!res.ok) throw new Error(`ComfyUI /view ${f.filename} -> ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

export async function comfyWaitDone(promptId: string, timeoutMs: number, pollMs = 2500): Promise<ComfyHistoryEntry> {
  const t0 = Date.now();
  for (;;) {
    const h = await comfyHistory(promptId);
    if (h?.status?.completed) return h;
    if (h?.status?.status_str === "error") throw new Error(`ComfyUI execution failed: ${JSON.stringify(h.status.messages ?? []).slice(0, 400)}`);
    if (Date.now() - t0 > timeoutMs) throw new Error(`ComfyUI prompt ${promptId} timed out`);
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
