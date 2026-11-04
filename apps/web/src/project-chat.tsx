import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { uiMessageChunkSchema, parseJsonEventStream, readUIMessageStream, type UIMessage } from "ai";
import { WorkflowChatTransport } from "@ai-sdk/workflow/client";
import { useChat } from "@ai-sdk/react";
import { ArrowLeft, Bug, ChevronLeft, ChevronRight, ExternalLink, FileText, Paperclip, Plus, RotateCcw, SendHorizontal, Sparkles, Trash2, X } from "lucide-react";
import { t } from "./i18n";

type Project = { id: string; name: string };
const ProjectIdContext = createContext("");
type SiblingInfo = Record<string, { index: number; count: number; siblingIds: string[] }>;
type PendingFile = { url: string; mediaType: string; filename: string };
type AssetFile = { id: string; filename: string; mimeType: string; byteSize: number; createdAt: string; kind: "uploaded" | "generated"; url: string };

const api = async (path: string, options: RequestInit = {}) => {
  const headers = new Headers(options.headers);
  const hasBody = options.body !== undefined && options.body !== null;
  if (options.body instanceof FormData) headers.delete("content-type");
  else if (hasBody && !headers.has("content-type")) headers.set("content-type", "application/json");
  const r = await fetch(`/api${path}`, { credentials: "include", cache: "no-store", ...options, headers });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e: any = new Error(data.error ?? t("chat.error")); Object.assign(e, data); throw e; }
  return data;
};

function AssetsPanel({ projectId, onUse }: { projectId: string; onUse: (f: AssetFile) => void }) {
  const [files, setFiles] = useState<AssetFile[] | null>(null);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const remove = async (f: AssetFile) => {
    if (!window.confirm(t("assets.deleteConfirm", { name: f.filename }))) return;
    setDeleting(f.id); setError("");
    try {
      const res = await api(`/projects/${projectId}/chat/files/${f.id}`, { method: "DELETE" });
      // Truthful state: object deletion may still be retrying in the background.
      if (res?.pending) setError(t("assets.deletePending"));
      await load();
    } catch (e: any) { setError(e.message); }
    finally { setDeleting(null); }
  };
  const load = useCallback(async () => {
    try { setFiles((await api(`/projects/${projectId}/chat/files`)).files); setError(""); }
    catch (e: any) { setError(e.message || t("assets.loadError")); }
  }, [projectId]);
  useEffect(() => { void load(); }, [load]);
  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    setUploading(true); setError("");
    for (const f of Array.from(list)) {
      const fd = new FormData(); fd.append("file", f);
      try { await api(`/projects/${projectId}/chat/files`, { method: "POST", body: fd }); } catch (e: any) { setError(e.message); }
    }
    setUploading(false); await load();
  };
  return (
    <div className="chat-assets">
      <div className="assets-toolbar">
        <button className="secondary-button" disabled={uploading} onClick={() => input.current?.click()}><Plus size={14} /> {t("assets.upload")}</button>
        <input ref={input} type="file" hidden multiple onChange={(e) => { void upload(e.target.files); e.target.value = ""; }} />
      </div>
      {error && <div className="notice chat-error" role="alert">{error}</div>}
      {files && files.length === 0 && <p className="assets-empty">{t("assets.empty")}</p>}
      <div className="assets-grid">
        {(files ?? []).map((f) => (
          <div className="asset-card" key={f.id}>
            <div className="asset-thumb">
              {f.mimeType.startsWith("image/") ? <img src={f.url} alt={f.filename} loading="lazy" /> : <FileText size={32} />}
            </div>
            <div className="asset-meta">
              <span className="asset-name" title={f.filename}>{f.filename}</span>
              <span className="asset-kind">{f.kind === "generated" ? t("assets.generated") : t("assets.uploaded")}</span>
            </div>
            <div className="asset-actions">
              <a className="secondary-button" href={f.url} target="_blank" rel="noreferrer"><ExternalLink size={13} /> {t("assets.open")}</a>
              <button className="primary-button" onClick={() => onUse(f)}>{t("assets.useInChat")}</button>
              <button className="secondary-button" disabled={deleting === f.id} onClick={() => void remove(f)}><Trash2 size={13} /> {t("assets.delete")}</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function ProjectChat({ projectId, project, onBack }: { projectId: string; project?: Project; onBack: () => void }) {
  const [tab, setTab] = useState<"chat" | "assets">("chat");
  const [models, setModels] = useState<{ id: string; label: string }[]>([]);
  const [model, setModel] = useState("deepseek-v4-1-flash");
  const [siblings, setSiblings] = useState<SiblingInfo>({});
  const [pendingFiles, setPendingFiles] = useState<PendingFile[]>([]);
  const [input, setInput] = useState("");
  const [regenerating, setRegenerating] = useState(false);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const transport = useMemo(() => new WorkflowChatTransport({
    api: `/api/projects/${projectId}/chat/messages`,
    prepareSendMessagesRequest: ({ body, messages }) => ({ body: { ...body, messages, model }, headers: { "content-type": "application/json" } }),
  }), [projectId, model]);

  const { messages, setMessages, sendMessage, status, addToolApprovalResponse } = useChat({ transport, onError: (e) => setError(e.message) });

  const loadTree = useCallback(async () => {
    const data = await api(`/projects/${projectId}/chat`);
    setMessages(data.messages as UIMessage[]);
    setSiblings(data.siblings ?? {});
    setModels(data.models ?? []);
  }, [projectId, setMessages]);

  useEffect(() => { void loadTree().catch((e: any) => setError(e.message)); }, [loadTree]);
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight }); }, [messages, status]);

  const busy = status === "streaming" || status === "submitted" || regenerating;

  const [debug, setDebug] = useState<{ enabled: boolean; requests: any[]; imageGenerations?: any[] }>({ enabled: false, requests: [] });
  const [debugOpen, setDebugOpen] = useState(false);
  const loadDebug = useCallback(async () => {
    try { setDebug(await api(`/projects/${projectId}/chat/debug`)); } catch { /* debug only */ }
  }, [projectId]);
  useEffect(() => { void loadDebug(); }, [loadDebug, status]);
  useEffect(() => {
    if (!debug.enabled || !busy) return;
    const timer = setInterval(() => void loadDebug(), 1000);
    return () => clearInterval(timer);
  }, [debug.enabled, busy, loadDebug]);

  const send = async () => {
    const text = input.trim();
    if ((!text && !pendingFiles.length) || busy) return;
    if (messages.some(m => m.parts.some((p: any) => p.type?.startsWith("tool-") && !["output-available", "output-error", "output-denied"].includes(p.state)))) {
      setError("先のツール承認を完了してから次のメッセージを送ってください。"); return;
    }
    setInput(""); setError("");
    try {
      await sendMessage({ text, files: pendingFiles.map((f) => ({ type: "file" as const, url: f.url, mediaType: f.mediaType, filename: f.filename })) });
      setPendingFiles([]);
      await loadTree();
    } catch (e: any) { setError(e.message); }
  };

  const regenerate = async (index: number) => {
    if (busy) return;
    setRegenerating(true); setError("");
    const context = messages.slice(0, index);
    const parentId = index > 0 ? String((messages[index - 1] as any).id) : null;
    try {
      const res = await fetch(`/api/projects/${projectId}/chat/regenerate`, {
        method: "POST", credentials: "include", headers: { "content-type": "application/json" },
        body: JSON.stringify({ parentId, model }),
      });
      if (!res.ok || !res.body) { const e = await res.json().catch(() => ({})); throw new Error(e.error ?? t("chat.error")); }
      const chunkStream = parseJsonEventStream({ stream: res.body, schema: uiMessageChunkSchema }).pipeThrough(
        new TransformStream<any, any>({ transform(chunk, controller) { if (!chunk.success) throw chunk.error; controller.enqueue(chunk.value); } }),
      );
      for await (const partial of readUIMessageStream({ stream: chunkStream as any })) {
        setMessages([...context, partial as UIMessage]);
      }
      await loadTree();
    } catch (e: any) { setError(e.message); await loadTree().catch(() => {}); }
    finally { setRegenerating(false); }
  };

  const selectSibling = async (message: UIMessage, index: number, direction: number) => {
    const info = siblings[message.id];
    if (!info) return;
    const next = info.siblingIds[info.index + direction];
    if (!next) return;
    const parentId = index > 0 ? String((messages[index - 1] as any).id) : null;
    try { await api(`/projects/${projectId}/chat/select`, { method: "POST", body: JSON.stringify({ parentId, childId: next }) }); await loadTree(); }
    catch (e: any) { setError(e.message); }
  };

  const attach = async (files: FileList | null) => {
    if (!files?.length) return;
    for (const f of Array.from(files)) {
      const fd = new FormData();
      fd.append("file", f);
      try {
        const data = await api(`/projects/${projectId}/chat/files`, { method: "POST", body: fd });
        setPendingFiles((cur) => [...cur, { url: data.url, mediaType: data.mimeType, filename: data.filename }]);
      } catch (e: any) { setError(e.message); }
    }
  };

  const composer = (
    <div className="chat-composer">
      {pendingFiles.length > 0 && (
        <div className="chat-chips">
          {pendingFiles.map((f, i) => (
            <span className="chat-chip" key={`${f.url}-${i}`}>
              {f.filename}
              <button aria-label={t("chat.removeFile")} onClick={() => setPendingFiles((cur) => cur.filter((_, j) => j !== i))}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}
      <div className="chat-input-row">
        <button className="chat-icon-button" aria-label={t("chat.attach")} title={t("chat.attach")} onClick={() => fileInput.current?.click()}><Paperclip size={18} /></button>
        <input ref={fileInput} type="file" hidden multiple onChange={(e) => { void attach(e.target.files); e.target.value = ""; }} />
        <textarea
          value={input}
          placeholder={t("chat.input.placeholder")}
          rows={1}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
        />
        <button className="chat-send" aria-label={t("chat.send")} title={t("chat.send")} disabled={busy || (!input.trim() && !pendingFiles.length)} onClick={() => void send()}><SendHorizontal size={18} /></button>
      </div>
    </div>
  );

  const empty = messages.length === 0;

  return (
    <ProjectIdContext.Provider value={projectId}>
    <div className="chat-page" data-clarity-mask="true">
      <header className="chat-header">
        <button className="chat-icon-button" aria-label={t("chat.back")} title={t("chat.back")} onClick={onBack}><ArrowLeft size={18} /></button>
        <span className="chat-title">{project?.name}</span>
        <div className="chat-tabs" role="tablist">
          <button role="tab" aria-selected={tab === "chat"} className={tab === "chat" ? "active" : ""} onClick={() => setTab("chat")}>{t("chat.tab.chat")}</button>
          <button role="tab" aria-selected={tab === "assets"} className={tab === "assets" ? "active" : ""} onClick={() => setTab("assets")}>{t("chat.tab.assets")}</button>
        </div>
        <select className="chat-model-select" value={model} onChange={(e) => setModel(e.target.value)} aria-label={t("chat.model")}>
          {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
      </header>
      {tab === "assets" ? (
        <AssetsPanel projectId={projectId} onUse={(f) => { setPendingFiles((cur) => cur.some((c) => c.url.split("?")[0] === f.url.split("?")[0]) ? cur : [...cur, { url: f.url, mediaType: f.mimeType, filename: f.filename }]); setTab("chat"); }} />
      ) : empty ? (
        <div className="chat-empty">
          <div className="chat-empty-inner">
            <div className="chat-empty-logo"><Sparkles size={26} /><span>AdSurf Studio</span></div>
            {composer}
          </div>
        </div>
      ) : (
        <>
          <div className="chat-scroll" ref={scroller}>
            {messages.map((m, i) => (
              <MessageRow
                key={m.id}
                message={m}
                index={i}
                siblings={siblings}
                busy={busy}
                onRegenerate={() => void regenerate(i)}
                onSelect={(d: number) => void selectSibling(m, i, d)}
                onApprove={(id: string, approved: boolean) => { void (async () => {
                  try { await addToolApprovalResponse({ id, approved }); await sendMessage(); await loadTree(); }
                  catch (e: any) { setError(e.message); }
                })(); }}
              />
            ))}
            {busy && status !== "streaming" && <div className="chat-status">{t("chat.thinking")}</div>}
            {error && <div className="notice chat-error" role="alert">{error}<button onClick={() => setError("")}><X size={14} /></button></div>}
          </div>
          {composer}
        </>
      )}
      {debug.enabled && (
        <>
          <button className="llm-debug-toggle" onClick={() => setDebugOpen((v) => !v)} aria-label="LLM debug"><Bug size={16} />{debug.requests.length}</button>
          {debugOpen && <LlmDebugPanel requests={debug.requests} imageGenerations={debug.imageGenerations ?? []} pendingDeletions={(debug as any).pendingDeletions ?? []} skillLoads={(debug as any).skillLoads ?? []} delegateCalls={(debug as any).delegateCalls ?? []} onClose={() => setDebugOpen(false)} />}
        </>
      )}
    </div>
    </ProjectIdContext.Provider>
  );
}

function LlmDebugPanel({ requests, imageGenerations, pendingDeletions, skillLoads, delegateCalls, onClose }: { requests: any[]; imageGenerations: any[]; pendingDeletions: any[]; skillLoads: any[]; delegateCalls: any[]; onClose: () => void }) {
  const json = (v: unknown) => JSON.stringify(v, null, 2);
  // Turn = one workflow run (one user message). Steps are the provider calls
  // inside it, oldest first; turns newest first.
  const turns = useMemo(() => {
    const byRun = new Map<string, any[]>();
    for (const r of requests) {
      const k = String(r.runId ?? "unknown");
      const arr = byRun.get(k) ?? [];
      arr.push(r);
      byRun.set(k, arr);
    }
    return [...byRun.values()]
      .map((rs) => [...rs].sort((a, b) => a.at - b.at))
      .sort((a, b) => b[b.length - 1].at - a[a.length - 1].at);
  }, [requests]);
  return (
    <aside className="llm-debug" aria-label="LLM request debug">
      <header>
        <strong>LLMデバッグ (DEV)</strong>
        <button onClick={onClose} aria-label="close"><X size={14} /></button>
      </header>
      {imageGenerations.length > 0 && (
        <details className="llm-block">
          <summary>画像生成リクエスト {imageGenerations.length}件 (Kie, 参照URL伏字)</summary>
          <pre>{json(imageGenerations)}</pre>
        </details>
      )}
      {pendingDeletions.length > 0 && (
        <details className="llm-block">
          <summary>削除待ちファイル {pendingDeletions.length}件</summary>
          <pre>{json(pendingDeletions)}</pre>
        </details>
      )}
      {skillLoads.length > 0 && (
        <details className="llm-block" open>
          <summary>
            読み込まれたスキル: {[...new Set(skillLoads.flatMap((s: any) => s.names ?? []))].join("、")}
            （{skillLoads.length}回 / {[...new Set(skillLoads.flatMap((s: any) => s.names ?? []))].length}種）
          </summary>
          <ul>
            {skillLoads.map((s: any, i: number) => (
              <li key={s.runId ?? i}>
                {(s.names ?? []).join("、")} - {s.at ? new Date(s.at).toLocaleString("ja-JP") : "?"}
                <details>
                  <summary>run id</summary>
                  <code>{s.runId}</code>
                </details>
              </li>
            ))}
          </ul>
        </details>
      )}
      {delegateCalls.length > 0 && (
        <details className="llm-block" open>
          <summary>サブエージェント呼出 {delegateCalls.length}件</summary>
          <ul>
            {delegateCalls.map((d: any, i: number) => (
              <li key={i}>
                <div>タスク: {d.task ?? "?"}</div>
                <div>状態: {d.state ?? "?"} · {d.at ? new Date(d.at).toLocaleString("ja-JP") : "?"}</div>
                {d.result != null && (
                  <details>
                    <summary>結果</summary>
                    <div className="llm-msg-text">{String(d.result)}</div>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {turns.length === 0 ? <p>まだ送信されたリクエストはありません。</p> : turns.map((steps, i) => (
        <TurnView key={String(steps[0]?.runId ?? i)} steps={steps} turnNo={turns.length - i} defaultOpen={i === 0} />
      ))}
    </aside>
  );
}

// Small shared helpers for the debug panel.
const clip = (s: string, n = 3000) => (s.length > n ? s.slice(0, n) + `\n… (残り${s.length - n}文字)` : s);
const pretty = (raw: unknown): string => {
  if (raw == null) return "(none)";
  if (typeof raw !== "string") return clip(JSON.stringify(raw, null, 2));
  try { return clip(JSON.stringify(JSON.parse(raw), null, 2)); } catch { return clip(raw); }
};

// Extracts a readable preview of THIS turn's trigger: the last user text in
// the first request's input (earlier user texts are prior-turn history).
function firstUserText(body: any): string {
  try {
    let found = "";
    for (const item of body?.input ?? []) {
      const role = item?.role ?? (item?.type === "message" ? item?.role : null);
      if (role !== "user") continue;
      const c = item?.content;
      if (typeof c === "string") { found = c; continue; }
      if (Array.isArray(c)) {
        const t = c.find((p: any) => (p?.type === "input_text" || p?.type === "text") && p?.text);
        if (t) found = String(t.text);
      }
    }
    return found;
  } catch { /* preview only */ }
  return "";
}

function TurnView({ steps, turnNo, defaultOpen }: { steps: any[]; turnNo: number; defaultOpen: boolean }) {
  // Tool names by call_id, gathered from function_call items sent in any step.
  const toolNames = useMemo(() => {
    const m = new Map<string, string>();
    for (const st of steps) {
      const input = Array.isArray(st?.body?.input) ? st.body.input : [];
      for (const item of input) {
        if (item?.type === "function_call" && (item.call_id ?? item.id)) m.set(String(item.call_id ?? item.id), String(item.name ?? "?"));
      }
    }
    return m;
  }, [steps]);
  // Dedup timeline: every request resends the whole conversation, so the LAST
  // call's input already contains each item exactly once. An item's "+呼出N"
  // tag means call N's request was the first to include it - untagged items
  // were part of the first call's context. Replayed history is never rendered
  // as a fresh execution; the full per-call requests stay inspectable below.
  const flow = useMemo(() => {
    const lastWithBody = [...steps].reverse().find((s) => Array.isArray(s?.body?.input));
    if (!lastWithBody) return null;
    const firstSeen = new Map<string, number>();
    steps.forEach((st, idx) => {
      const input = Array.isArray(st?.body?.input) ? st.body.input : [];
      for (const item of input) {
        const sig = sigOf(item);
        if (!firstSeen.has(sig)) firstSeen.set(sig, idx);
      }
    });
    return (lastWithBody.body.input as any[]).map((item: any) => ({ item, first: firstSeen.get(sigOf(item)) ?? 0 }));
  }, [steps]);
  // Captures whose request body is not a Responses conversation (e.g. image
  // generation createTask, where input is an object) are real work in this
  // turn too - show them as their own cards instead of crashing on them.
  const extraCalls = useMemo(
    () => steps.filter((s) => s?.body && typeof s.body === "object" && !Array.isArray(s.body.input)),
    [steps],
  );
  // Prior turns ride inside this turn's first request. Everything in call 1's
  // input except its last item (this turn's trigger message) is replayed
  // history - collapse it so prior-turn calls never read as current work.
  const { historyItems, currentItems } = useMemo(() => {
    if (!flow) return { historyItems: [] as any[], currentItems: [] as any[] };
    const firstInput: any[] = Array.isArray(steps[0]?.body?.input) ? steps[0].body.input : [];
    const triggerSig = firstInput.length ? sigOf(firstInput[firstInput.length - 1]) : null;
    const historyItems = flow.filter((f) => f.first === 0 && sigOf(f.item) !== triggerSig);
    const currentItems = flow.filter((f) => f.first > 0 || sigOf(f.item) === triggerSig);
    return { historyItems, currentItems };
  }, [flow, steps]);
  const preview = firstUserText(steps[0]?.body);
  // Turn status and the final-answer section come from the last MODEL call
  // (Responses API, array input) - never from an auxiliary capture such as an
  // image-gen createTask that may have completed after the model's answer.
  const lastModel = [...steps].reverse().find((s) => Array.isArray(s?.body?.input));
  const last = lastModel ?? steps[steps.length - 1];
  const state = last?.error ? "error" : last?.status == null ? "送信中" : `HTTP ${last.status}`;
  return (
    <details className="llm-turn" open={defaultOpen}>
      <summary>
        <span className="llm-turn-title">ターン{turnNo} · 呼出{steps.length}回</span>
        <span className="llm-turn-sub">{preview ? `「${clip(preview, 40)}」 · ` : ""}{new Date(steps[0].at).toLocaleTimeString()} · {state}</span>
      </summary>
      {flow ? (
        <section className="llm-step">
          <div className="llm-sec-title">このターンの流れ (重複する再送信は1回だけ表示)</div>
          <div className="llm-flow-legend">+呼出N = そのリクエストで初めて送られた内容 (呼出N-1の応答が要求・生成したもの)。</div>
          {historyItems.length > 0 && (
            <details className="llm-block llm-history">
              <summary>前の会話履歴 {historyItems.length}件 (最初の呼出に含まれる文脈・今回の実行ではありません)</summary>
              {historyItems.map((f, i) => <SentItem key={i} item={f.item} toolNames={toolNames} />)}
            </details>
          )}
          {currentItems.map((f, i) => <SentItem key={i} item={f.item} toolNames={toolNames} prov={f.first > 0 ? f.first + 1 : null} />)}
        </section>
      ) : (
        <section className="llm-step"><pre>まだ送信内容を取得していません。</pre></section>
      )}
      {extraCalls.map((req, i) => (
        <section className="llm-step" key={req.id ?? i}>
          <div className="llm-msg llm-call">
            <span className="llm-chip call">Kieリクエスト {(() => { try { return new URL(req.url).pathname; } catch { return String(req.url); } })()}{req.status != null ? ` · HTTP ${req.status}` : ""}{req.responseState ? ` · ${req.responseState}` : ""}{req.error ? ` · error: ${req.error}` : ""}</span>
            <pre>{pretty(req.body)}</pre>
          </div>
        </section>
      ))}
      <section className="llm-step">
        <div className="llm-sec-title">最終応答 ({last?.responseState ?? "none"}{last?.responseError ? `: ${last.responseError}` : ""})</div>
        <ResponseView raw={last?.rawResponse ?? ""} status={last?.status ?? null} />
      </section>
      <details className="llm-step llm-calls">
        <summary className="llm-sec-title">呼出ごとの詳細 ({steps.length}件 · 送信全文・応答・Raw)</summary>
        {steps.map((req, i) => (
          <details key={req.id ?? i} className="llm-call-detail">
            <summary>呼出{i + 1} · {new Date(req.at).toLocaleTimeString()} · {req.error ? `error: ${req.error}` : req.status == null ? "送信中…" : `HTTP ${req.status}${req.ms != null ? ` · ${req.ms}ms` : ""}`}</summary>
            <StepView req={req} stepNo={i + 1} toolNames={toolNames} />
          </details>
        ))}
      </details>
    </details>
  );
}

// Stable signature for dedup: long strings (image data URLs etc.) are hashed
// by prefix+length so base64 payloads never blow up the comparison.
const sigOf = (item: any): string => {
  try {
    return JSON.stringify(item, (_k, v) => (typeof v === "string" && v.length > 120 ? v.slice(0, 64) + "#" + v.length : v));
  } catch { return String(item); }
};

function StepView({ req, stepNo, toolNames }: { req: any; stepNo: number; toolNames: Map<string, string> }) {
  const body: any = req?.body && typeof req.body === "object" ? req.body : null;
  const { input, instructions, tools, ...rest } = body ?? {};
  const inputItems: any[] = Array.isArray(input) ? input : [];
  return (
    <section className="llm-step">
      <h4 className="llm-step-head">
        呼出{stepNo}の送信内容
        <span className="llm-step-meta">{new Date(req.at).toLocaleTimeString()} · {req.error ? `error: ${req.error}` : req.status == null ? "送信中…" : `HTTP ${req.status} · ${req.ms}ms`}</span>
      </h4>
      <div className="llm-sec-title">送信 ({req.method} {(() => { try { return new URL(req.url).pathname; } catch { return req.url; } })()})</div>
      {instructions != null && (
        <details className="llm-block">
          <summary>Instructions (system)</summary>
          <pre>{typeof instructions === "string" ? instructions : pretty(instructions)}</pre>
        </details>
      )}
      {inputItems.length > 0 ? inputItems.map((item, i) => <SentItem key={i} item={item} toolNames={toolNames} />) : (
        body ? <pre>{pretty(rest && Object.keys(rest).length ? { input, ...rest } : input)}</pre> : <pre>{String(req.body)}</pre>
      )}
      {tools != null && (
        <details className="llm-block">
          <summary>ツール定義 {Array.isArray(tools) ? tools.length : 0}件</summary>
          {Array.isArray(tools) ? tools.map((definition: any, i: number) => (
            <details className="llm-block" key={i}>
              <summary>{String(definition?.name ?? definition?.function?.name ?? `tool ${i + 1}`)}</summary>
              <pre>{JSON.stringify(definition, null, 2)}</pre>
            </details>
          )) : <pre>{JSON.stringify(tools, null, 2)}</pre>}
        </details>
      )}
      {body && Object.keys(rest).length > 0 && (
        <details className="llm-block">
          <summary>その他のパラメータ</summary>
          <pre>{pretty(rest)}</pre>
        </details>
      )}
      <div className="llm-sec-title">応答 ({req.responseState ?? "none"}{req.responseError ? `: ${req.responseError}` : ""})</div>
      <ResponseView raw={req.rawResponse ?? ""} status={req.status} />
      <details className="llm-block">
        <summary>Raw (送信body / 応答bytes / headers)</summary>
        <h5>Raw request body (全文)</h5>
        {req.rawBody == null && <p>送信本文は保存されていません。4MBを超える本文は取得対象外です。</p>}
        <pre>{req.rawBody ?? "(not stored)"}</pre>
        <h5>Raw response</h5><pre>{clip(req.rawResponse || "(empty)", 6000)}</pre>
        <h5>Headers (credentials hidden)</h5><pre>{pretty(req.headers)}</pre>
      </details>
    </section>
  );
}

// One item from the request's input array, rendered for reading.
function SentItem({ item, toolNames, prov }: { item: any; toolNames: Map<string, string>; prov?: number | null }) {
  if (!item || typeof item !== "object") return <pre>{pretty(item)}</pre>;
  if (item.type === "function_call") {
    return (
      <div className="llm-msg llm-call">
        <span className="llm-chip call">ツール呼出 {String(item.name ?? "?")}</span>{prov ? <span className="llm-prov">+呼出{prov}</span> : null}
        <pre>{pretty(item.arguments ?? item.args)}</pre>
      </div>
    );
  }
  if (item.type === "function_call_output") {
    const id = String(item.call_id ?? "");
    const name = toolNames.get(id) ?? id.slice(0, 12) ?? "?";
    return (
      <div className="llm-msg llm-result">
        <span className="llm-chip result">ツール結果 {name}</span>{prov ? <span className="llm-prov">+呼出{prov}</span> : null}
        <ToolResultBody output={item.output} />
      </div>
    );
  }
  const role = item.role ?? (item.type === "message" ? "unknown" : item.type);
  const c = item.content;
  let parts: { text?: string; image?: boolean; other?: string }[] = [];
  if (typeof c === "string") parts = [{ text: c }];
  else if (Array.isArray(c)) {
    parts = c.map((p: any) => {
      if (p?.type === "input_text" || p?.type === "text" || p?.type === "output_text") return { text: String(p.text ?? "") };
      if (p?.type === "input_image" || p?.type === "image_url" || p?.type === "input_file" || p?.type === "file") return { image: true };
      return { other: JSON.stringify(p?.type ?? p) };
    });
  } else if (c != null) parts = [{ other: JSON.stringify(c).slice(0, 200) }];
  return (
    <div className={`llm-msg role-${String(role)}`}>
      <span className={`llm-chip ${String(role)}`}>{String(role)}</span>{prov ? <span className="llm-prov">+呼出{prov}</span> : null}
      {parts.map((p, i) => p.text != null
        ? <div key={i} className="llm-msg-text">{clip(p.text, 2000)}</div>
        : p.image
          ? <div key={i} className="llm-msg-media">[画像データ]</div>
          : <pre key={i}>{p.other}</pre>)}
    </div>
  );
}

// Tool results can be plain text, JSON, or content arrays with text/file parts.
// Media never renders inline; it shows as a labeled placeholder.
function ToolResultBody({ output }: { output: unknown }) {
  let v: any = output;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { return <pre>{clip(v)}</pre>; } }
  if (Array.isArray(v)) {
    return (
      <>
        {v.map((p: any, i: number) => p?.type === "text" || p?.type === "input_text" || p?.type === "output_text"
          ? <div key={i} className="llm-msg-text">{clip(String(p.text ?? ""), 2000)}</div>
          : p?.type === "file" || p?.type === "image" || p?.type === "input_image" || p?.type === "input_file" || p?.mediaType
            ? <div key={i} className="llm-msg-media">[画像データ {String(p.mediaType ?? "")}]</div>
            : <pre key={i}>{pretty(p)}</pre>)}
      </>
    );
  }
  return <pre>{pretty(v)}</pre>;
}

// Summarises a Responses-API event stream (or a plain JSON/error body) for reading only.
// The raw response is always shown below; this never replaces it.
function summarizeResponse(raw: string) {
  const text: string[] = [];
  const reasoning: string[] = [];
  const calls = new Map<string, { name?: string; args: string }>();
  let usage: unknown = null;
  let status: string | null = null;
  const errors: string[] = [];
  const handle = (ev: any) => {
    switch (ev?.type) {
      case "response.output_text.delta": text.push(ev.delta ?? ""); break;
      case "response.reasoning_summary_text.delta": case "response.reasoning_text.delta": reasoning.push(ev.delta ?? ""); break;
      case "response.output_item.added": case "response.output_item.done":
        if (ev.item?.type === "function_call") { const c = calls.get(ev.item.id ?? ev.item.call_id) ?? { args: "" }; c.name = ev.item.name ?? c.name; if (ev.item.arguments) c.args = ev.item.arguments; calls.set(ev.item.id ?? ev.item.call_id, c); }
        break;
      case "response.function_call_arguments.delta": { const c = calls.get(ev.item_id) ?? { args: "" }; c.args += ev.delta ?? ""; calls.set(ev.item_id, c); break; }
      case "response.completed": case "response.incomplete": case "response.failed": usage = ev.response?.usage ?? usage; status = ev.response?.status ?? ev.type; if (ev.response?.error) errors.push(JSON.stringify(ev.response.error)); break;
      case "error": errors.push(JSON.stringify(ev)); break;
    }
  };
  let parsedAny = false;
  for (const line of raw.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    try { handle(JSON.parse(data)); parsedAny = true; } catch { /* partial line */ }
  }
  if (!parsedAny && raw.trim().startsWith("{")) { try { const j = JSON.parse(raw); if (j.error) errors.push(JSON.stringify(j.error)); else { usage = j.usage ?? null; } } catch { /* not json */ } }
  return { text: text.join(""), reasoning: reasoning.join(""), calls: [...calls.values()], usage, status, errors };
}

function ResponseView({ raw, status }: { raw: string; status: number | null }) {
  if (!raw) return <pre>{status == null ? "待機中…" : "(empty)"}</pre>;
  const r = summarizeResponse(raw);
  return (
    <>
      {r.errors.length > 0 && <pre>{"error: " + r.errors.join("\n")}</pre>}
      <pre>{"text:\n" + (r.text || "(none)")}</pre>
      {r.reasoning && <pre>{"reasoning summary:\n" + r.reasoning}</pre>}
      {r.calls.length > 0 && (
        <div className="llm-msg llm-call">
          <span className="llm-chip call">ツール呼出</span>
          {r.calls.map((c, i) => <div key={i}><div className="llm-msg-text">{c.name ?? "?"}</div><pre>{pretty(c.args)}</pre></div>)}
        </div>
      )}
      <pre>{"status: " + (r.status ?? "(none yet)") + "\nusage: " + JSON.stringify(r.usage)}</pre>
    </>
  );
}

function MessageRow({ message, siblings, busy, onRegenerate, onSelect, onApprove }: {
  message: UIMessage;
  index: number;
  siblings: SiblingInfo;
  busy: boolean;
  onRegenerate: () => void;
  onSelect: (direction: number) => void;
  onApprove: (id: string, approved: boolean) => void;
}) {
  const isUser = message.role === "user";
  const info = siblings[message.id];
  return (
    <div className={`chat-row ${isUser ? "user" : "assistant"}`}>
      {!isUser && <div className="chat-avatar"><Sparkles size={15} /></div>}
      <div className="chat-bubble-wrap">
        <div className="chat-bubble">
          {(message.parts as any[]).map((part, pi) => <Part key={pi} part={part} onApprove={onApprove} busy={busy} />)}
        </div>
        {!isUser && (
          <div className="chat-actions">
            {info && info.count > 1 && (
              <span className="chat-siblings">
                <button aria-label={t("chat.prev")} title={t("chat.prev")} disabled={busy || info.index <= 0} onClick={() => onSelect(-1)}><ChevronLeft size={14} /></button>
                <span>{info.index + 1}/{info.count}</span>
                <button aria-label={t("chat.next")} title={t("chat.next")} disabled={busy || info.index >= info.count - 1} onClick={() => onSelect(1)}><ChevronRight size={14} /></button>
              </span>
            )}
            <button className="chat-icon-button" aria-label={t("chat.regenerate")} title={t("chat.regenerate")} disabled={busy} onClick={onRegenerate}><RotateCcw size={14} /></button>
          </div>
        )}
      </div>
    </div>
  );
}

function ImageGenStatus({ generationId }: { generationId: string }) {
  const projectId = useContext(ProjectIdContext);
  const [st, setSt] = useState<any>(null);
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const s = await api(`/projects/${projectId}/chat/images/${generationId}`);
        if (stop) return;
        setSt(s);
        if (s.state === "generating") timer = setTimeout(tick, 3000);
      } catch { if (!stop) timer = setTimeout(tick, 6000); }
    };
    void tick();
    return () => { stop = true; clearTimeout(timer); };
  }, [projectId, generationId]);
  if (!st || st.state === "generating") return <div className="chat-imagegen"><span>画像を生成中です…{st?.progress ? ` ${st.progress}%` : ""}</span></div>;
  if (st.state === "complete" && st.url) return <><img className="chat-image" src={st.url} alt={st.prompt ?? ""} />{st.usagePending && <div className="chat-imagegen"><span>画像は生成されました。利用料金の精算は確認中です。</span></div>}</>;
  if (st.state === "needs_reconciliation") return <div className="chat-imagegen chat-imagegen-error"><span>{st.error}</span></div>;
  return <div className="chat-imagegen chat-imagegen-error"><span>画像を生成できませんでした{st.error ? `: ${st.error}` : ""}</span></div>;
}

function Part({ part, onApprove, busy }: { part: any; onApprove: (id: string, approved: boolean) => void; busy: boolean }) {
  if (part.type === "text") return <p className="chat-text">{part.text}</p>;
  if (part.type === "file" && typeof part.mediaType === "string" && part.mediaType.startsWith("image/")) {
    return <img className="chat-image" src={part.url} alt={part.filename ?? ""} />;
  }
  if (part.type === "file") return <a className="chat-file" href={part.url} target="_blank" rel="noreferrer">{part.filename ?? t("chat.file")}</a>;
  if (part.type === "tool-generate_image") {
    if (part.state === "output-available") {
      if (part.output?.status === "submitted" && part.output.generationId) return <ImageGenStatus generationId={part.output.generationId} />;
      return <div className="chat-imagegen chat-imagegen-error"><span>{part.output?.message ?? "画像を生成できませんでした"}</span></div>;
    }
    if (part.state === "output-denied") return <div className="chat-imagegen"><span>画像生成は実行されませんでした。</span></div>;
    if (part.state === "output-error") return <div className="chat-imagegen chat-imagegen-error"><span>画像生成でエラーが発生しました。</span></div>;
    return <div className="chat-imagegen"><span>画像生成を準備中です…</span></div>;
  }
  if (part.state === "approval-requested" && part.approval) {
    return (
      <div className="chat-approval">
        <span>{t("chat.approval.title")}</span>
        <button className="primary-button" disabled={busy} onClick={() => onApprove(part.approval.id, true)}>{t("chat.approve")}</button>
        <button className="secondary-button" disabled={busy} onClick={() => onApprove(part.approval.id, false)}>{t("chat.deny")}</button>
      </div>
    );
  }
  return null;
}
