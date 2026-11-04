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
  if (run.storageBlocked) return { cls: "st-failed", label: "容量不足で未保存" }; // charged actual usage only; output could not be stored
  // Refund is claimed ONLY when the server reports billingStatus=refunded; never assumed from failure alone.
  if (run.status === "failed") return { cls: "st-failed", label: run.billingStatus === "refunded" ? "失敗・返却済み" : "失敗" };
  if (run.status === "succeeded" && run.usagePending) return { cls: "st-running", label: "完了・料金確認中" };
  const map = { queued: { cls: "st-queued", label: "待機中" }, running: { cls: "st-running", label: "生成中" }, succeeded: { cls: "st-succeeded", label: "完了" } } as const;
  return map[run.status as keyof typeof map] ?? null;
}

// Render catalog-driven generation parameters (aspect/size/duration/resolution etc.).
// Defensive: arrays become selects, {min,max,default} become number inputs, anything else is skipped.
function ParamControls({ id, model, data }: { id: string; model: ModelInfo; data: FlowNodeData }) {
  const params = (model.parameters ?? {}) as Record<string, unknown>;
  // non-control metadata entries (referenceImages, maxPromptChars, null specs) render nothing
  const keys = Object.keys(params).filter((k) => {
    const spec: any = params[k];
    if (!spec) return false;
    if (k === "referenceImages" || k === "maxPromptChars") return false;
    return true;
  });
  if (keys.length === 0) return null;
  const render = (k: string) => {
    const spec = params[k] as any;
    const saved = (data.parameters as any)?.[k];
    const required = spec && typeof spec === "object" && spec.required === true;
    const title = required ? `${k}（必須）` : k;
    // enumerated: plain array, {values:[...]}, or {options:[...]}
    const opts: (string | number)[] | null = Array.isArray(spec) ? spec
      : (spec && typeof spec === "object" ? (Array.isArray(spec.values) ? spec.values : Array.isArray(spec.options) ? spec.options : null) : null);
    if (opts) {
      const def = !Array.isArray(spec) && spec ? spec.default : undefined;
      const hasValue = saved !== undefined || def !== undefined;
      // required enums never offer 自動: the user must make an explicit choice (run is blocked until then)
      const current = String(saved ?? def ?? (required ? "" : ""));
      return (
        <select key={k} className="nodrag" title={title} value={current} onChange={(e) => nodeCallbacks.onParamChange(id, k, e.target.value === "" ? undefined : e.target.value)}
          style={required && saved === undefined && def === undefined ? { outline: "2px solid var(--accent)" } : undefined}>
          {!hasValue && <option value="">{required ? "選択してください" : "自動"}</option>}
          {opts.map((o) => <option key={String(o)} value={String(o)}>{String(o)}</option>)}
        </select>
      );
    }
    // numeric: {min, max, default?}; auto sentinel (e.g. duration -1) gets a 自動 toggle; no default = unset means provider decides
    if (spec && typeof spec === "object" && "min" in spec) {
      const hasAuto = typeof spec.auto === "number";
      const cur = saved ?? spec.default;
      const isAuto = hasAuto && Number(cur) === spec.auto;
      return (
        <span key={k} className="nodrag" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          {hasAuto && (
            <label title={`${k}を自動にする`} style={{ display: "inline-flex", alignItems: "center", gap: 2, fontSize: 10 }}>
              <input type="checkbox" checked={isAuto} onChange={(e) => nodeCallbacks.onParamChange(id, k, e.target.checked ? spec.auto : (spec.default ?? spec.min))} />自動
            </label>
          )}
          <input title={spec.doc ? `${title}: ${spec.doc}` : title} type="number" min={spec.min} max={spec.max} step={spec.step} disabled={isAuto}
            value={isAuto || cur === undefined ? "" : Number(cur)} placeholder={hasAuto ? String(spec.auto) : "自動"}
            style={{ width: 56, border: "1px solid var(--line)", borderRadius: 7, fontSize: 11, padding: "3px 6px", background: "var(--paper)" }}
            onChange={(e) => nodeCallbacks.onParamChange(id, k, e.target.value === "" ? undefined : Number(e.target.value))} />
        </span>
      );
    }
    // free-form string: {type:'string', required?} (voice.voice, bgm style/lyrics/negativeTags)
    if (spec && typeof spec === "object" && (spec.type === "string" || typeof spec.default === "string")) {
      return (
        <input key={k} className="nodrag" title={title} type="text" placeholder={k + (required ? "（必須）" : "")}
          value={String(saved ?? "")}
          style={{ width: 110, border: "1px solid var(--line)", borderRadius: 7, fontSize: 11, padding: "3px 6px", background: "var(--paper)" }}
          onChange={(e) => nodeCallbacks.onParamChange(id, k, e.target.value === "" ? undefined : e.target.value)} />
      );
    }
    // boolean toggle: {type:'boolean'} or boolean default (generateAudio, loop, instrumental)
    if (spec && typeof spec === "object" && (spec.type === "boolean" || spec.type === "bool" || typeof spec.default === "boolean")) {
      const current = Boolean(saved ?? spec.default ?? false);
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

// Server normalizeParameters fills ONLY spec defaults before hash/estimate/payload, so the UI displays
// exactly those defaults and leaves everything else unset (= provider/model decides), never inventing values.
export function modelNeedsReference(model?: ModelInfo): boolean {
  const p = (model?.parameters ?? {}) as Record<string, any>;
  return p.referenceImages?.required === true;
}
export function modelDisabled(model?: ModelInfo): string | null {
  if (!model) return null;
  if (model.executable === false) return model.disabledReason ?? "このモデルは現在利用できません";
  return model.disabledReason ?? null;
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
      {modelNeedsReference(model) && !nodeCallbacks.hasInput(id) && <span className="stale-tag">参照入力が必要です（上流の画像を接続）</span>}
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
        ) : data.kind === "upload" ? (
          <span style={{ padding: 14 }}>{data.assetId ? "アップロード済み" : "ファイルを選択してください"}</span>
        ) : data.kind === "text" ? (
          <span style={{ padding: 14 }}>下のテキストがそのまま下流の入力になります</span>
        ) : data.kind === "preview" ? (
          <span style={{ padding: 14 }}>上流の結果がここに並びます</span>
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
            <button className="run-btn" disabled={busy || !!modelDisabled(model)} onClick={() => nodeCallbacks.onRun(id, "one")} onMouseEnter={showCost}
              title={modelDisabled(model) ?? (hoverCost !== null ? `この実行には ${hoverCost} クレジットかかります（見積もり）` : undefined)}>
              {busy ? "生成中…" : modelDisabled(model) ? "価格確認中" : hoverCost !== null ? `実行（${hoverCost} cr）` : "実行"}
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
