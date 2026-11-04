import { memo, useState } from "react";
import { Handle, Position, type NodeProps, type Node } from "@xyflow/react";
import { ChevronDown, Download, Trash2 } from "lucide-react";
import type { FlowNodeData, ModelInfo, Run } from "../api";
import { kindIcon, kindLabel, mediaOfKind } from "./node-defs";

export type StudioNodeType = Node<FlowNodeData & {
  run?: Run | null;
  stale?: boolean;
  outputUrl?: string | null;
  outputText?: string | null;
}, "studio">;

export type ScopeInfo = { credits: number; count: number } | null;
export type NodeCallbacks = {
  onPromptChange: (id: string, prompt: string) => void;
  onModelChange: (id: string, modelId: string) => void;
  onParamChange: (id: string, key: string, value: unknown) => void;
  onDelete: (id: string) => void;
  onRun: (id: string, scope: "one" | "from" | "till") => void;
  quoteNode: (id: string) => Promise<number | null>;
  quoteScope: (id: string, scope: "from" | "till") => Promise<ScopeInfo>;
  models: ModelInfo[];
  busyNodes: Set<string>;
};

export const nodeCallbacks: NodeCallbacks = {
  onPromptChange: () => {}, onModelChange: () => {}, onParamChange: () => {}, onDelete: () => {}, onRun: () => {},
  quoteNode: async () => null, quoteScope: async () => null,
  models: [], busyNodes: new Set(),
};

function statusOf(run?: Run | null): { cls: string; label: string } | null {
  if (!run) return null;
  const map = { queued: { cls: "st-queued", label: "待機中" }, running: { cls: "st-running", label: "生成中" }, succeeded: { cls: "st-succeeded", label: "完了" }, failed: { cls: "st-failed", label: "失敗・返却済み" } } as const;
  return map[run.status] ?? null;
}

// Render catalog-driven generation parameters (aspect/size/duration/resolution etc.).
// Defensive: arrays become selects, {min,max,default} become number inputs, anything else is skipped.
function ParamControls({ id, model, data }: { id: string; model: ModelInfo; data: FlowNodeData }) {
  const params = (model.parameters ?? {}) as Record<string, unknown>;
  const keys = Object.keys(params).filter((k) => {
    const v = params[k];
    return Array.isArray(v) || (v && typeof v === "object" && ("min" in (v as any) || "options" in (v as any)));
  });
  if (keys.length === 0) return null;
  return (
    <>
      {keys.map((k) => {
        const spec: any = params[k];
        const current = (data.parameters as any)?.[k] ?? spec.default ?? (Array.isArray(spec) ? spec[0] : spec.options?.[0] ?? spec.min);
        if (Array.isArray(spec) || spec.options) {
          const opts: (string | number)[] = Array.isArray(spec) ? spec : spec.options;
          return (
            <select key={k} className="nodrag" title={k} value={String(current)} onChange={(e) => nodeCallbacks.onParamChange(id, k, e.target.value)}>
              {opts.map((o) => <option key={String(o)} value={String(o)}>{String(o)}</option>)}
            </select>
          );
        }
        return (
          <input key={k} className="nodrag" title={k} type="number" min={spec.min} max={spec.max} value={Number(current)}
            style={{ width: 56, border: "1px solid var(--line)", borderRadius: 7, fontSize: 11, padding: "3px 6px", background: "var(--paper)" }}
            onChange={(e) => nodeCallbacks.onParamChange(id, k, Number(e.target.value))} />
        );
      })}
    </>
  );
}

export const StudioNode = memo(function StudioNode({ id, data, selected }: NodeProps<StudioNodeType>) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [hoverCost, setHoverCost] = useState<number | null>(null);
  const [scopeInfo, setScopeInfo] = useState<{ from: ScopeInfo; till: ScopeInfo }>({ from: null, till: null });
  const Icon = kindIcon(data.kind);
  const media = mediaOfKind(data.kind);
  const models = nodeCallbacks.models.filter((m) => m.kind === data.kind);
  const model = models.find((m) => m.id === data.modelId);
  const status = statusOf(data.run);
  const busy = nodeCallbacks.busyNodes.has(id);
  const runnable = data.kind !== "text" && data.kind !== "upload";

  const showCost = () => {
    if (hoverCost !== null || busy) return;
    nodeCallbacks.quoteNode(id).then((c) => setHoverCost(c));
  };
  const openMenu = () => {
    const next = !menuOpen;
    setMenuOpen(next);
    if (next) {
      nodeCallbacks.quoteScope(id, "from").then((info) => setScopeInfo((s) => ({ ...s, from: info })));
      nodeCallbacks.quoteScope(id, "till").then((info) => setScopeInfo((s) => ({ ...s, till: info })));
    }
  };

  return (
    <div className={`anode ${selected ? "selected" : ""}`}>
      {data.stale && <span className="stale-tag">要再生成</span>}
      <Handle type="target" position={Position.Left} className={`port t-${acceptsClass(data.kind)}`} style={{ width: 22, height: 22 }} />
      <Handle type="source" position={Position.Right} className={`port t-${media}`} style={{ width: 22, height: 22 }} />
      <div className="anode-head">
        <Icon size={13} />
        <span>{kindLabel(data.kind)}</span>
        <span className="model">{model?.label ?? ""}</span>
        {status && <span className={`status-dot ${status.cls}`} title={status.label} />}
      </div>
      <div className="anode-preview">
        {data.outputUrl ? (
          media === "image" ? <img src={data.outputUrl} alt="" />
          : media === "audio" ? <audio src={data.outputUrl} controls />
          : <video src={data.outputUrl} controls />
        ) : data.outputText ? (
          <span style={{ padding: 14, display: "block", textAlign: "left", whiteSpace: "pre-wrap" }}>{data.outputText}</span>
        ) : data.kind === "upload" && data.assetId ? (
          <span style={{ padding: 14 }}>アップロード済み</span>
        ) : (
          <span style={{ padding: 18 }}>生成結果がここに表示されます</span>
        )}
      </div>
      <div className="anode-body">
        <textarea
          className="anode-prompt nodrag"
          placeholder={placeholder(data.kind)}
          value={data.prompt ?? ""}
          onChange={(e) => nodeCallbacks.onPromptChange(id, e.target.value)}
        />
      </div>
      {data.run?.status === "failed" && data.run.error && <p className="err-line">{data.run.error}</p>}
      <div className="anode-foot">
        {models.length > 0 && (
          <select className="nodrag" value={data.modelId ?? ""} onChange={(e) => nodeCallbacks.onModelChange(id, e.target.value)}>
            <option value="" disabled>モデルを選択</option>
            {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        )}
        {model && <ParamControls id={id} model={model} data={data} />}
        {data.outputUrl && (
          <a className="icon-btn nodrag" href={data.outputUrl} download target="_blank" rel="noreferrer" title="ダウンロード"><Download size={14} /></a>
        )}
        <button className="icon-btn nodrag" title="削除" onClick={() => nodeCallbacks.onDelete(id)}><Trash2 size={14} /></button>
        {runnable && (
          <div className="anode-run nodrag">
            <button className="run-btn" disabled={busy} onClick={() => nodeCallbacks.onRun(id, "one")} onMouseEnter={showCost} title={hoverCost !== null ? `この実行には ${hoverCost} クレジットかかります` : undefined}>
              {busy ? "生成中…" : hoverCost !== null ? `実行（${hoverCost} cr）` : "実行"}
            </button>
            <button className="run-caret" onClick={openMenu}><ChevronDown size={12} /></button>
            {menuOpen && (
              <>
                <button style={{ position: "fixed", inset: 0, zIndex: 29, background: "none", border: "none", cursor: "default" }} onClick={() => setMenuOpen(false)} aria-hidden />
                <div className="run-menu">
                  <button onClick={() => { setMenuOpen(false); nodeCallbacks.onRun(id, "one"); }}>このノードだけ実行<small>{hoverCost !== null ? `${hoverCost} クレジット` : "このノードのみ再生成します"}</small></button>
                  <button onClick={() => { setMenuOpen(false); nodeCallbacks.onRun(id, "from"); }}>ここから実行<small>{scopeInfo.from ? `${scopeInfo.from.credits} クレジット・${scopeInfo.from.count} ノード` : "このノードと下流をまとめて実行"}</small></button>
                  <button onClick={() => { setMenuOpen(false); nodeCallbacks.onRun(id, "till"); }}>ここまで実行<small>{scopeInfo.till ? `${scopeInfo.till.credits} クレジット・${scopeInfo.till.count} ノード` : "上流とこのノードをまとめて実行"}</small></button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

function acceptsClass(kind: string): string {
  if (kind === "preview") return "video";
  if (kind === "image" || kind === "video") return "image";
  if (kind === "llm" || kind === "voice" || kind === "sfx" || kind === "bgm") return "text";
  return "any";
}

function placeholder(kind: string): string {
  switch (kind) {
    case "image": return "画像を説明してください…（編集モデルもここ）";
    case "video": return "動画を説明してください…";
    case "voice": return "読み上げる文章を入力…";
    case "sfx": return "効果音を説明してください…";
    case "bgm": return "曲の雰囲気を説明してください…";
    case "llm": return "指示を入力…";
    case "text": return "テキストを入力…";
    case "preview": return "合成の指示（任意）…";
    default: return "";
  }
}

export const nodeTypes = { studio: StudioNode };
