import { memo, useEffect, useState } from "react";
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
  hasInput: (id: string) => boolean;
};

export const nodeCallbacks: NodeCallbacks = {
  onPromptChange: () => {}, onModelChange: () => {}, onParamChange: () => {}, onDelete: () => {}, onRun: () => {},
  quoteNode: async () => null, quoteScope: async () => null,
  models: [], busyNodes: new Set(), hasInput: () => false,
};

function statusOf(run?: Run | null): { cls: string; label: string } | null {
  if (!run) return null;
  // Never claim a refund here: refund state is only knowable from billing records, not the run row.
  if (run.status === "succeeded" && run.usagePending) return { cls: "st-running", label: "完了・料金確認中" };
  const map = { queued: { cls: "st-queued", label: "待機中" }, running: { cls: "st-running", label: "生成中" }, succeeded: { cls: "st-succeeded", label: "完了" }, failed: { cls: "st-failed", label: "失敗" } } as const;
  return map[run.status] ?? null;
}

// Render catalog-driven generation parameters (aspect/size/duration/resolution etc.).
// Defensive: arrays become selects, {min,max,default} become number inputs, anything else is skipped.
function ParamControls({ id, model, data }: { id: string; model: ModelInfo; data: FlowNodeData }) {
  const params = (model.parameters ?? {}) as Record<string, unknown>;
  const keys = Object.keys(params);
  if (keys.length === 0) return null;
  const render = (k: string) => {
    const spec = params[k] as any;
    const saved = (data.parameters as any)?.[k];
    const required = spec && typeof spec === "object" && spec.required === true;
    const title = required ? `${k}（必須）` : k;
    // enumerated: plain array, {values:[...]}, or {options:[...]}
    const opts: (string | number)[] | null = Array.isArray(spec) ? spec
      : (spec && typeof spec === "object" && (Array.isArray(spec.values) ? spec.values : Array.isArray(spec.options) ? spec.options : null));
    if (opts) {
      const current = String(saved ?? (spec?.default ?? opts[0]));
      return (
        <select key={k} className="nodrag" title={title} value={current} onChange={(e) => nodeCallbacks.onParamChange(id, k, e.target.value)}>
          {opts.map((o) => <option key={String(o)} value={String(o)}>{String(o)}</option>)}
        </select>
      );
    }
    // numeric range: {min, max, default?}; an auto sentinel (e.g. duration -1) gets a 自動 toggle
    if (spec && typeof spec === "object" && "min" in spec) {
      const hasAuto = typeof spec.auto === "number";
      const isAuto = hasAuto && Number(saved ?? spec.default) === spec.auto;
      return (
        <span key={k} className="nodrag" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          {hasAuto && (
            <label title={`${k}を自動にする`} style={{ display: "inline-flex", alignItems: "center", gap: 2, fontSize: 10 }}>
              <input type="checkbox" checked={isAuto} onChange={(e) => nodeCallbacks.onParamChange(id, k, e.target.checked ? spec.auto : (spec.default ?? spec.min))} />自動
            </label>
          )}
          <input title={title} type="number" min={spec.min} max={spec.max} disabled={isAuto}
            value={isAuto ? spec.min : Number(saved ?? spec.default ?? spec.min)}
            style={{ width: 56, border: "1px solid var(--line)", borderRadius: 7, fontSize: 11, padding: "3px 6px", background: "var(--paper)" }}
            onChange={(e) => nodeCallbacks.onParamChange(id, k, Number(e.target.value))} />
        </span>
      );
    }
    // free-form string: {type:'string', required?} or a string default
    if ((spec && typeof spec === "object" && spec.type === "string") || typeof spec === "string") {
      return (
        <input key={k} className="nodrag" title={title} type="text" placeholder={k + (required ? "（必須）" : "")}
          value={String(saved ?? (typeof spec === "string" ? spec : spec.default ?? ""))}
          style={{ width: 110, border: "1px solid var(--line)", borderRadius: 7, fontSize: 11, padding: "3px 6px", background: "var(--paper)" }}
          onChange={(e) => nodeCallbacks.onParamChange(id, k, e.target.value)} />
      );
    }
    // boolean toggle: {type:'boolean'|'bool'} or boolean default (e.g. {default:true})
    if ((spec && typeof spec === "object" && (spec.type === "boolean" || spec.type === "bool" || typeof spec.default === "boolean")) || typeof spec === "boolean") {
      const current = Boolean(saved ?? (typeof spec === "boolean" ? spec : spec.default ?? false));
      return (
        <label key={k} className="nodrag" title={title} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11 }}>
          <input type="checkbox" checked={current} onChange={(e) => nodeCallbacks.onParamChange(id, k, e.target.checked)} />{k}
        </label>
      );
    }
    return null;
  };
  return <>{keys.map(render)}</>;
}

// The value the UI shows for a parameter; the same value is what gets submitted (defaults are explicit, never display-only).
export function effectiveParamValue(spec: any, saved: unknown): unknown {
  if (saved !== undefined) return saved;
  if (spec && typeof spec === "object" && !Array.isArray(spec)) {
    if (spec.default !== undefined) return spec.default;
    const enumVals = Array.isArray(spec.values) ? spec.values : Array.isArray(spec.options) ? spec.options : null;
    if (enumVals && enumVals.length) return enumVals[0];
    if ("min" in spec) return spec.min;
    if (spec.type === "boolean" || spec.type === "bool") return false;
    if (spec.type === "string") return "";
    return undefined;
  }
  if (Array.isArray(spec)) return spec[0];
  if (typeof spec === "boolean") return spec;
  if (typeof spec === "string") return spec;
  return undefined;
}
// Full default parameter set for a model (used when a model is chosen and when the graph is saved).
export function defaultParameters(model?: ModelInfo): Record<string, unknown> | undefined {
  const specs = (model?.parameters ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(specs)) {
    const v = effectiveParamValue(specs[k], undefined);
    if (v !== undefined && v !== "") out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

export const StudioNode = memo(function StudioNode({ id, data, selected }: NodeProps<StudioNodeType>) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [hoverCost, setHoverCost] = useState<number | null>(null);
  // any edit invalidates the displayed estimate; the next hover re-quotes
  const editSig = `${data.modelId}|${data.prompt}|${JSON.stringify(data.parameters ?? {})}`;
  useEffect(() => { setHoverCost(null); }, [editSig]);
  const [scopeInfo, setScopeInfo] = useState<{ from: ScopeInfo; till: ScopeInfo }>({ from: null, till: null });
  const Icon = kindIcon(data.kind);
  const media = mediaOfKind(data.kind);
  const models = nodeCallbacks.models.filter((m) => m.kind === data.kind);
  const model = models.find((m) => m.id === data.modelId);
  const status = statusOf(data.run);
  const busy = nodeCallbacks.busyNodes.has(id);
  const runnable = data.kind !== "text" && data.kind !== "upload";

  const showCost = () => {
    if (busy) return;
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
      {data.runReadError && <span className="stale-tag" style={{ background: "#7c5a00" }} title={data.runReadError}>状態不明・要確認</span>}
      {model?.requiresReference && !nodeCallbacks.hasInput(id) && <span className="stale-tag">参照入力が必要です（上流の画像を接続）</span>}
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
            <button className="run-btn" disabled={busy || !!model?.disabled} onClick={() => nodeCallbacks.onRun(id, "one")} onMouseEnter={showCost}
              title={model?.disabled ? (model.disabledReason ?? "このモデルは価格確認中のため実行できません") : hoverCost !== null ? `この実行には ${hoverCost} クレジットかかります（見積もり）` : undefined}>
              {busy ? "生成中…" : model?.disabled ? "価格確認中" : hoverCost !== null ? `実行（${hoverCost} cr）` : "実行"}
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
