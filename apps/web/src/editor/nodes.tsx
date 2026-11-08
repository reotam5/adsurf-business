import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { memo, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GenerationStatusOverlay } from "./generation-status-overlay";
import { OptionMenu } from "./option-menu";
import { ModelPicker } from "./model-picker";
import { AnchoredPanel } from "./anchored-panel";
import { Handle, Position, useUpdateNodeInternals, useViewport, type NodeProps, type Node } from "@xyflow/react";
import { MoreHorizontal, ChevronDown, Download, Trash2, Volume2, Type as TextIcon, CircleHelp, Image as ImageIcon, Video as VideoIcon, AudioLines, FolderPlus } from "lucide-react";
import { VideoPlayer } from "./video-player";
import { AudioPlayer } from "./audio-player";
import type { FlowNodeData, ModelInfo, ModelCapabilities, WireType, Run } from "../api";
import { requiredParamMissing, roleLabel } from "./model-ports";
import { nodeDefinition } from "./node-definition";
import i18n from "../i18n";
import { useTranslation } from "react-i18next";
import { dateLocale } from "../i18n";

/** Runtime-only node data the editor computes for rendering (never saved;
 *  stripRuntime drops it). Persisted fields live in FlowNodeData (api.ts). */
export type StudioNodeType = Node<FlowNodeData & {
  quoteDisplayContext?: string;
  modelPickerContext?: string;
  modelPickerDisabled?: boolean;
  displayLabel?: string;
  uploadBusy?: boolean;
  saveBusy?: boolean;
  uploadError?: string;
  uploadResolved?: boolean;
  portCaps?: ModelCapabilities | null;
  portOutput?: WireType | null;
  portCounts?: Record<string, number>;
  portBoundRoles?: (string | undefined)[];
  portErrors?: string[];
  connectedText?: { edgeId: string; label: string; text: string; available: boolean; sourceId: string }[];
  invalidTargetHandles?: (string | null)[];
  invalidSourceHandles?: (string | null)[];
  run?: Run | null;
  runReadError?: boolean;
  stale?: boolean;
  outputUrl?: string | null;
  outputDownloadUrl?: string | null;
  outputText?: string | null;
  composeNotice?: string | null;
}, "studio">;

// Human-facing label only; graph IDs stay internal.
export function nodeIdentity(_id: string, label: string): string { return label; }

export type DisplayQuote = { credits: number; until: number; usageBased?: boolean };
export type ScopeInfo = { credits: number; count: number; until: number; usageBased?: boolean } | null;
type ScopeDisplay = { status: "loading" } | { status: "unavailable" } | { status: "ready"; info: NonNullable<ScopeInfo> };

/** Editor-owned operations the base node calls. The node component holds no
 *  graph, save, or billing logic; everything flows through these callbacks. */
export type NodeCallbacks = {
  onChooseUpload: (id: string) => void;
  onRename: (id: string, label: string, context?: string) => void;
  onPromptChange: (id: string, prompt: string) => void;
  onModelChange: (id: string, modelId: string, context: string) => void;
  onParamChange: (id: string, key: string, value: unknown, context: string | undefined, modelId: string | undefined) => void;
  onDelete: (id: string) => void;
  onSaveOutput: (id: string) => void;
  onDeleteConnection: (edgeId: string, context?: string, expected?: { source: string; target: string; role: string }) => void;
  onRunAssetFrom: (id: string, context?: string) => void;
  onRun: (id: string, scope: "one" | "from" | "till") => void;
  quoteNode: (id: string, opts?: { fresh?: boolean }) => Promise<DisplayQuote | null>;
  quoteScope: (id: string, scope: "from" | "till") => Promise<ScopeInfo>;
  isExecutable: (kind: string) => boolean;
  models: ModelInfo[];
  busyNodes: Set<string>;
};

export const nodeCallbacks: NodeCallbacks = {
  onChooseUpload: () => {}, onRename: () => {}, onPromptChange: () => {}, onModelChange: () => {},
  onParamChange: () => {}, onDelete: () => {}, onDeleteConnection: () => {}, onRunAssetFrom: () => {}, onSaveOutput: () => {},
  onRun: () => {}, quoteNode: async () => null, quoteScope: async () => null,
  isExecutable: () => false, models: [], busyNodes: new Set(),
};

function statusOf(run?: Run | null): { cls: string; label: string } | null {
  if (!run) return null;
  if (run.composePaused) return { cls: "st-failed", label: i18n.t("停止中") };
  if (run.storageBlocked) return { cls: "st-failed", label: i18n.t("容量不足で未保存") }; // charged actual usage only; output could not be stored
  // Refund is claimed ONLY when the server reports billingStatus=refunded; never assumed from failure alone.
  if (run.status === "failed") return { cls: "st-failed", label: run.billingStatus === "refunded" ? i18n.t("失敗・返却済み") : i18n.t("失敗") };
  if (run.status === "succeeded" && run.usagePending) return { cls: "st-running", label: i18n.t("完了・料金確認中") };
  const map = { queued: { cls: "st-queued", label: i18n.t("待機中") }, running: { cls: "st-running", label: i18n.t("生成中") }, succeeded: { cls: "st-succeeded", label: i18n.t("完了") } } as const;
  return map[run.status as keyof typeof map] ?? null;
}

// Compose failure copy keyed on verified server error codes; unknown causes get
// the generic fallback - no invented reasons.
function composeUserMessage(run: Run): string {
  const code = run.error?.split(":")[0];
  if (code === "compose_capacity" || code === "compose_busy") return i18n.t("サーバーが混み合っているため、合成を開始できませんでした。時間をおいてお試しください。");
  if (code === "compose_duration_unsupported") return i18n.t("画像・テキストの表示時間は現在3秒のみ対応しています。合成の設定を確認してください。");
  if (code === "compose_too_large") return i18n.t("合成対象が現在の処理上限を超えています。クリップ数やサイズを減らしてください。");
  if (code === "compose_space_insufficient") return i18n.t("合成に必要な一時保存領域が不足しています。時間をおいてお試しください。");
  if (code === "compose_unavailable" || code === "contained_probe_required" || code === "workspace_unavailable") return i18n.t("合成機能は現在利用できません。時間をおいてお試しください。");
  return i18n.t("合成を完了できませんでした。時間をおいてお試しください。");
}

const PARAM_LABEL_JA: Record<string, string> = {
  generateAudio: "音声を生成", instrumental: "インスト", duration: "長さ（秒）",
  aspect: "アスペクト比", aspectRatio: "アスペクト比", size: "サイズ", resolution: "解像度",
  quality: "品質", voice: "ボイス", speed: "速度", format: "形式", seed: "シード",
  negativePrompt: "ネガティブプロンプト", style: "スタイル", lyrics: "歌詞", negativeTags: "除外タグ",
  webSearch: "ウェブ検索", draft: "下書き", outputFormat: "出力形式",
  durationSeconds: "長さ（秒）", promptInfluence: "プロンプト忠実度", loop: "ループ", language: "言語", guidance: "ガイダンス", steps: "ステップ数",
};

// Japanese labels for known catalog enum VALUES observed in real catalogs
// (e.g. Seedance aspect "adaptive"). Unknown values render raw, never invented.
const VALUE_LABEL_JA: Record<string, string> = {
  adaptive: "自動", auto: "自動", landscape: "横", portrait: "縦", square: "正方形",
};

// Parameters promoted from the 詳細設定 panel to the node strip.
const PRIMARY_PARAMETER_KEYS = ["aspectRatio", "aspect", "resolution", "size", "duration"];

function hasAdvancedControls(model?: ModelInfo) {
  return Object.entries(model?.parameters ?? {}).some(([k, spec]: [string, any]) => {
    if (!spec || [...PRIMARY_PARAMETER_KEYS, "referenceImages", "maxPromptChars"].includes(k)) return false;
    return Array.isArray(spec) || typeof spec === "object" && (Array.isArray(spec.values) || Array.isArray(spec.options) || "min" in spec || ["string", "boolean", "bool"].includes(spec.type) || typeof spec.default === "string" || typeof spec.default === "boolean" || typeof spec.maxChars === "number" && !["prompt", "text"].includes(k));
  });
}

/** Catalog-driven generation parameter controls. Arrays and {values}/{options}
 *  become selects, {min,max} become number inputs, strings and booleans get
 *  their matching input; anything else renders nothing. No model-id branches. */
function ParamControls({ id, model, data, advanced = false }: { id: string; model: ModelInfo; data: FlowNodeData & { modelPickerDisabled?: boolean; modelPickerContext?: string }; advanced?: boolean }) {
  const { t } = useTranslation();
  const change = (key: string, value: unknown) => { if (!data.modelPickerDisabled) nodeCallbacks.onParamChange(id, key, value, data.modelPickerContext, model.id); };
  const params = (model.parameters ?? {}) as Record<string, unknown>;
  const keys = Object.keys(params).filter((k) => {
    const spec: any = params[k];
    if (!spec || k === "referenceImages" || k === "maxPromptChars") return false;
    return advanced ? !PRIMARY_PARAMETER_KEYS.includes(k) : PRIMARY_PARAMETER_KEYS.includes(k);
  });
  if (keys.length === 0) return null;
  const labelJa = (k: string) => t(PARAM_LABEL_JA[k] ?? "追加設定");
  const render = (k: string) => {
    const spec = params[k] as any;
    const saved = (data.parameters as any)?.[k];
    const required = spec && typeof spec === "object" && spec.required === true;
    const title = required ? `${labelJa(k)}${t("（必須）")}` : labelJa(k);
    // enumerated: plain array, {values:[...]}, or {options:[...]}
    const opts: (string | number)[] | null = Array.isArray(spec) ? spec
      : (spec && typeof spec === "object" ? (Array.isArray(spec.values) ? spec.values : Array.isArray(spec.options) ? spec.options : null) : null);
    if (opts) {
      const def = !Array.isArray(spec) && spec ? spec.default : undefined;
      const hasValue = saved !== undefined || def !== undefined;
      // required enums never offer 自動: the user must make an explicit choice (run is blocked until then)
      const current = String(saved ?? def ?? "");
      return (
        <OptionMenu key={k} disabled={data.modelPickerDisabled} className="nodrag" title={title} value={current} onChange={(e) => change(k, e.target.value === "" ? undefined : e.target.value)}
          style={required && saved === undefined && def === undefined ? { outline: "2px solid var(--accent)" } : undefined}>
          {!hasValue && <option value="">{required ? t("未選択") : t("自動")}</option>}
          {opts.map((o) => <option key={String(o)} value={String(o)}>{t(VALUE_LABEL_JA[String(o)] ?? String(o))}</option>)}
        </OptionMenu>
      );
    }
    // numeric: {min, max, default?}; auto sentinel (e.g. duration -1) gets a 自動 toggle; no default = unset means provider decides
    if (spec && typeof spec === "object" && "min" in spec) {
      const hasAuto = typeof spec.auto === "number";
      const cur = saved ?? spec.default;
      const isAuto = hasAuto && Number(cur) === spec.auto;
      return (
        <span key={k} className="nodrag" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <span style={{ fontSize: 10, color: "var(--muted)" }}>{labelJa(k)}</span>
          {hasAuto && (
            <label title={t("{{label}}を自動にする", { label: labelJa(k) })} style={{ display: "inline-flex", alignItems: "center", gap: 2, fontSize: 10 }}>
              <input disabled={data.modelPickerDisabled} type="checkbox" checked={isAuto} onChange={(e) => change(k, e.target.checked ? spec.auto : (spec.default ?? spec.min))} />{t("自動")}
            </label>
          )}
          <input title={title} type="number" min={spec.min} max={spec.max} step={spec.step} disabled={isAuto || data.modelPickerDisabled}
            value={isAuto || cur === undefined ? "" : Number(cur)} placeholder={hasAuto ? String(spec.auto) : t("自動")}
            style={{ width: 56, border: "1px solid var(--line)", borderRadius: 7, fontSize: 11, padding: "3px 6px", background: "var(--paper)" }}
            onChange={(e) => change(k, e.target.value === "" ? undefined : Number(e.target.value))} />
        </span>
      );
    }
    // free-form string: {type:'string', required?}
    if (spec && typeof spec === "object" && (spec.type === "string" || typeof spec.default === "string" || (typeof spec.maxChars === "number" && k !== "prompt" && k !== "text"))) {
      return (
        <input disabled={data.modelPickerDisabled} key={k} className="nodrag" title={title} type="text" placeholder={labelJa(k) + (required ? t("（必須）") : "")}
          value={String(saved ?? "")}
          style={{ width: 110, border: "1px solid var(--line)", borderRadius: 7, fontSize: 11, padding: "3px 6px", background: "var(--paper)" }}
          onChange={(e) => change(k, e.target.value === "" ? undefined : e.target.value)} />
      );
    }
    // boolean toggle: {type:'boolean'} or boolean default
    if (spec && typeof spec === "object" && (spec.type === "boolean" || spec.type === "bool" || typeof spec.default === "boolean")) {
      const current = Boolean(saved ?? spec.default ?? false);
      return (
        <label key={k} className="nodrag" title={title} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11 }}>
          <input disabled={data.modelPickerDisabled} type="checkbox" checked={current} onChange={(e) => change(k, e.target.checked)} />{labelJa(k)}
        </label>
      );
    }
    return null;
  };
  return <span className="parameter-controls" style={advanced ? { display: "flex", flexDirection: "column", alignItems: "stretch", gap: 8 } : undefined}>{keys.map(render)}</span>;
}

function modelDisabled(model?: ModelInfo): string | null {
  if (!model) return null;
  if (model.executable === false) return model.disabledReason ?? i18n.t("このモデルは現在利用できません");
  return model.disabledReason ?? null;
}

const unavailableInput = (role: string) => role === "reference_videos" ? i18n.t("参照動画は現在利用できません。別の入力方法を選んでください。") : role === "reference_audios" ? i18n.t("参照音声は現在利用できません。別の入力方法を選んでください。") : i18n.t("この入力は現在利用できません。");

function ConnectedTextContext({ items }: { items: NonNullable<StudioNodeType["data"]["connectedText"]> }) {
  const { t } = useTranslation();
  const row = (item: typeof items[number]) => <div key={item.edgeId} role="listitem" className={`connected-text-value${item.available ? "" : " is-unavailable"}`} title={t("{{label}}からの入力（接続元で編集）", { label: item.label })}><TextIcon size={12} aria-hidden="true" /><span>{item.available ? (item.text || t("空のテキスト")) : t("テキスト出力を確認できません。接続元を更新してください。")}</span><small>{item.label} · {t("接続元で編集")}</small></div>;
  return <div className="connected-text-context nodrag nopan nowheel" role="list" aria-label={t("接続されたテキスト")}>{items.slice(0, 1).map(row)}{items.length > 1 && <div role="listitem"><details className="connected-text-more"><summary>{t("ほかの接続テキスト {{n}} 件", { n: items.length - 1 })}{items.slice(1).some(c => !c.available) && t("・要確認 {{n}} 件", { n: items.slice(1).filter(c => !c.available).length })}</summary><div role="list">{items.slice(1).map(row)}</div></details></div>}</div>;
}

// Node-local controls remain inline on desktop; narrow screens get a viewport-sized dialog.
// Desktop uses the shared AnchoredPanel (FOC2): the panel portals to <body> so it
// escapes React Flow's transformed stacking context and stays sharp above the veil -
// no z-index inside the canvas can do that.
function NodePanel({ open, title, anchor, onClose, returnFocus, children }: { open: boolean; title: string; anchor: React.RefObject<HTMLButtonElement | null>; onClose: () => void; returnFocus: () => void; children: React.ReactNode }) {
  const { t } = useTranslation();
  const { zoom } = useViewport();
  const nestedEscape = useRef(false);
  useEffect(() => {
    if (!open) return;
    const capture = (e: KeyboardEvent) => { if (e.key === "Escape") { nestedEscape.current = !!(e.target as Element)?.closest?.('[role="listbox"],[role="menu"]'); setTimeout(() => { nestedEscape.current = false }, 0); } };
    document.addEventListener("keydown", capture, true);
    return () => { document.removeEventListener("keydown", capture, true); };
  }, [open]);
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 699px), (pointer: coarse)").matches);
  useEffect(() => { const q = window.matchMedia("(max-width: 699px), (pointer: coarse)"), changed = () => setNarrow(q.matches); q.addEventListener("change", changed); return () => q.removeEventListener("change", changed); }, []);
  if (!open) return null;
  if (!narrow && zoom < 1.5) return <AnchoredPanel open={open} anchor={anchor} onClose={(restore) => { onClose(); if (restore) returnFocus(); }} label={title} className="anchored-node-panel" width={360} maxHeightCap={Math.max(320, window.innerHeight - 24)}>{children}</AnchoredPanel>;
  return <Dialog.Root open onOpenChange={v => { if (!v) onClose(); }}><Dialog.Portal><Dialog.Overlay className="popup-veil" style={{ zIndex: 10010 }} /><Dialog.Content onEscapeKeyDown={e => { if (nestedEscape.current) e.preventDefault(); }} className="mobile-node-panel nodrag nopan nowheel" aria-describedby={undefined} onCloseAutoFocus={e => { e.preventDefault(); returnFocus(); }} style={{ position: "fixed", top: 116, maxHeight: "calc(100dvh - 128px)", left: 12, right: 12, zIndex: 10011, maxWidth: 520, margin: "0 auto", display: "flex", flexDirection: "column", overflow: "hidden", overscrollBehavior: "contain", touchAction: "pan-y", background: "var(--paper)", color: "var(--ink)", border: "1px solid var(--line)", borderRadius: 12, padding: 12, boxShadow: "var(--shadow)" }}>
    <Dialog.Title style={{ fontSize: 14, margin: "0 44px 12px 0", flexShrink: 0 }}>{title}</Dialog.Title><Dialog.Close aria-label={t("パネルを閉じる")} style={{ position: "absolute", right: 8, top: 6, width: 44, height: 44, border: 0, background: "none", color: "var(--ink)", fontSize: 20 }}>×</Dialog.Close>
    <style>{`.option-menu{z-index:10020}.mobile-node-panel .node-detail-panel{position:static;min-width:0;max-width:none;max-height:none!important;overflow:visible;padding:0;border:0;box-shadow:none}.mobile-node-panel button,.mobile-node-panel input,.mobile-node-panel select{min-height:44px;font-size:13px}.mobile-node-panel .node-detail-heading{display:none}.mobile-node-panel .node-detail-panel{display:flex;flex-direction:column;align-items:stretch}.mobile-node-panel .node-detail-panel input{max-width:100%}`}</style><div className="mobile-node-panel-scroll" style={{ overflowY: "auto", minHeight: 0, overscrollBehavior: "contain", touchAction: "pan-y" }}>{children}</div>
  </Dialog.Content></Dialog.Portal></Dialog.Root>;
}

/** The base node: one generic component renders every node kind from its
 *  NodeDefinition (label/icon/media) and the selected model's capabilities
 *  (ports/parameters/output). Model-specific behavior does not belong here;
 *  extend by adding a NodeDefinition or a catalog model instead. */
export const StudioNode = memo(function StudioNode({ id, data, selected }: NodeProps<StudioNodeType>) {
  const { t } = useTranslation();
  const def = nodeDefinition(data.kind);
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rename, setRename] = useState<{ value: string; context?: string } | null>(null);
  const detailTriggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { setRename(null); setSettingsOpen(false); }, [data.modelPickerContext, data.modelPickerDisabled]);
  const startRename = () => { if (!data.modelPickerDisabled) setRename({ value: data.label ?? def.label, context: data.modelPickerContext }); };
  const finishRename = () => { if (rename && rename.context === data.modelPickerContext && !data.modelPickerDisabled) { const value = rename.value.trim(); if (value && value !== data.label) nodeCallbacks.onRename(id, value, rename.context); } setRename(null); };

  const [scopeInfo, setScopeInfo] = useState<{ from: ScopeDisplay; till: ScopeDisplay }>({ from: { status: "loading" }, till: { status: "loading" } });
  const [hoverCost, setHoverCost] = useState<DisplayQuote | null>(null);
  const [quoteClock, setQuoteClock] = useState(Date.now);
  useEffect(() => { const times = [hoverCost?.until, ...Object.values(scopeInfo).flatMap(s => s.status === "ready" ? [s.info.until] : [])].filter((n): n is number => typeof n === "number" && n > Date.now()); if (!times.length) return; const timer = setTimeout(() => setQuoteClock(Date.now()), Math.max(1, Math.min(...times) - Date.now() + 1)); return () => clearTimeout(timer); }, [hoverCost, scopeInfo, quoteClock]);
  // any edit invalidates the displayed estimate; the next hover re-quotes
  const editSig = `${data.modelId}|${data.prompt}|${JSON.stringify(data.parameters ?? {})}|${data.quoteDisplayContext ?? ""}`;
  const costEpoch = useRef(0);
  useEffect(() => { costEpoch.current++; setHoverCost(null); return () => { costEpoch.current++; }; }, [editSig]);

  const updateInternals = useUpdateNodeInternals();
  const portSig = JSON.stringify([data.portCaps, data.portOutput, data.invalidTargetHandles, data.invalidSourceHandles, data.portBoundRoles]);
  useEffect(() => { updateInternals(id); }, [id, portSig, updateInternals]);

  const models = nodeCallbacks.models.filter((m) => m.kind === data.kind);
  const model = models.find((m) => m.id === data.modelId);
  const missingSettings = Object.entries(model?.parameters ?? {})
    .filter(([key, spec]: [string, any]) => requiredParamMissing(key, spec, data))
    .map(([key]) => t(PARAM_LABEL_JA[key] ?? "追加設定"));
  const status = statusOf(data.run);
  const busy = nodeCallbacks.busyNodes.has(id) || data.run?.status === "queued" || data.run?.status === "running";
  const runnable = nodeCallbacks.isExecutable(data.kind);
  const generationStatus = data.run?.status === "queued" ? "queued" : data.run?.status === "running" ? "running" : !data.run && busy ? "running" : null;
  // Aspect-ratio-driven preview shape: any model whose catalog schema declares an
  // aspectRatio enum (shared parameter key, values like "16:9") shapes the media
  // area to the chosen ratio so the node shows the output's real proportions.
  const aspectParam = String((data.parameters as Record<string, unknown> | undefined)?.aspectRatio ?? (((model?.parameters as Record<string, unknown> | undefined)?.aspectRatio) as { default?: unknown } | undefined)?.default ?? "");
  const aspectMatch = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(aspectParam);
  const previewAspect = aspectMatch && Number(aspectMatch[1]) > 0 && Number(aspectMatch[2]) > 0 ? aspectMatch[1] + " / " + aspectMatch[2] : null;

  const showCost = () => { if (busy) return; const epoch = costEpoch.current; nodeCallbacks.quoteNode(id).then(c => { if (epoch === costEpoch.current) setHoverCost(c); }); };
  const openMenu = (next: boolean) => { costEpoch.current++; setHoverCost(null); setMenuOpen(next); };
  useEffect(() => {
    if (!menuOpen) return;
    let live = true;
    setScopeInfo({ from: { status: "loading" }, till: { status: "loading" } });
    for (const scope of ["from", "till"] as const) nodeCallbacks.quoteScope(id, scope).then(info => { if (live) setScopeInfo(s => ({ ...s, [scope]: info ? { status: "ready", info } : { status: "unavailable" } })); }, () => { if (live) setScopeInfo(s => ({ ...s, [scope]: { status: "unavailable" } })); });
    return () => { live = false; };
  }, [menuOpen, id, data.quoteDisplayContext]);
  const scopeDetail = (scope: "from" | "till") => { const result = scopeInfo[scope]; return result.status === "ready" && result.info.until > Date.now() ? t("{{credits}} クレジット{{usage}}・{{count}} ノード", { credits: result.info.credits, usage: result.info.usageBased ? t("＋LLM実費") : "", count: result.info.count }) : result.status === "loading" ? t("見積もりを確認中…") : t("見積もりを確認できません。実行前に再確認します。"); };

  const Icon = def.icon;
  const PortIcon = (type: string | null | undefined) => ({ image: ImageIcon, video: VideoIcon, audio: AudioLines, text: TextIcon }[type ?? ""] ?? CircleHelp);
  const OutIcon = PortIcon(data.portOutput);
  const roles = data.portCaps?.inputs ?? [];

  const renderRun = () => runnable ? (
    <DropdownMenu.Root open={menuOpen} onOpenChange={openMenu}><div className={`anode-run nodrag${busy ? " is-busy" : ""}`}>
      {data.composeNotice && (
        // separate ENABLED recheck next to the disabled Run: retries a FRESH quote;
        // a successful quote clears the notice and Run returns without reload. No ETA promises.
        <button className="run-recheck" onClick={() => nodeCallbacks.quoteNode(id, { fresh: true })}>{t("再確認")}</button>
      )}
      <button className="run-btn" aria-label={busy ? data.run?.status === "queued" ? t("実行（待機中）") : t("実行（生成中）") : undefined} disabled={!!missingSettings.length || !!data.run?.composePaused || busy || !!data.portErrors?.length || !!modelDisabled(model) || !!data.composeNotice} onClick={() => nodeCallbacks.onRun(id, "one")} onMouseEnter={showCost}
        title={data.composeNotice ?? modelDisabled(model) ?? (hoverCost !== null && hoverCost.until > Date.now() ? (hoverCost?.usageBased ? t("この実行は従量課金です（実測使用量で確定・請求）") : t("この実行には {{credits}} クレジットかかります（見積もり）", { credits: hoverCost?.credits })) : undefined)}>
        {data.run?.composePaused ? t("停止中") : busy ? t("実行") : modelDisabled(model) ? t("価格確認中") : hoverCost !== null && hoverCost.until > Date.now() ? (hoverCost?.usageBased ? t("実行（実費）") : t("実行（{{credits}} cr）", { credits: hoverCost?.credits })) : t("実行")}
      </button>
      <DropdownMenu.Trigger asChild><button className="run-caret" aria-label={t("{{label}}の実行方法", { label: data.label || def.label })} disabled={busy || !!data.run?.composePaused}><ChevronDown size={12} /></button></DropdownMenu.Trigger>
    </div>{menuOpen && createPortal(<div className="popup-veil popup-veil--menu" aria-hidden="true" />, document.body)}<DropdownMenu.Portal><DropdownMenu.Content className="option-menu nodrag nopan nowheel" side="bottom" align="end" sideOffset={6} collisionPadding={12} onKeyDown={e => e.stopPropagation()} style={{ minWidth: 260, maxWidth: "calc(100vw - 24px)", fontSize: 12, maxHeight: "calc(100vh - 24px)", overflowY: "auto" }}>
        {([["one", t("このノードだけ実行"), hoverCost !== null && hoverCost.until > Date.now() ? (hoverCost?.usageBased ? t("実費（従量課金）") : t("{{credits}} クレジット", { credits: hoverCost?.credits })) : t("このノードのみ再生成します")], ["from", t("ここから実行"), scopeDetail("from")], ["till", t("ここまで実行"), scopeDetail("till")]] as const).map(([scope, label, detail]) => <DropdownMenu.Item className="option-item" key={scope} onSelect={() => { setMenuOpen(false); nodeCallbacks.onRun(id, scope); }} style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", textAlign: "left", gap: 3, minHeight: 52, padding: "10px 12px", borderRadius: 5, cursor: "pointer", outlineOffset: -2 }}><span style={{ fontWeight: 600 }}>{label}</span><small className="run-scope-quote" style={{ fontSize: 11, color: "var(--muted)" }}>{detail}</small></DropdownMenu.Item>)}
      </DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root>
  ) : null;

  return (
    <div className={`anode${selected ? " selected" : ""}${def.wide ? " wide" : ""} kind-${def.kind}`}>
      <div className="anode-label">
        <Icon size={12} />
        {rename
          ? <input className="node-rename nodrag nopan" autoFocus maxLength={200} aria-label={t("{{label}}の名前", { label: def.label })} value={rename.value} onFocus={e => e.currentTarget.select()} onChange={e => setRename({ ...rename, value: e.target.value })} onBlur={finishRename} onKeyDown={e => { e.stopPropagation(); if (e.key === "Enter") { e.preventDefault(); finishRename(); } if (e.key === "Escape") { e.preventDefault(); setRename(null); } }} />
          : <span className="renameable-node-title nodrag nopan" data-rename-hint={t("ダブルクリックで名前を変更")} tabIndex={0} role="button" aria-label={t("{{label}} の名前を変更", { label: data.displayLabel ?? data.label ?? def.label })} onDoubleClick={e => { e.stopPropagation(); startRename(); }} onKeyDown={e => { if (e.key === "Enter" || e.key === "F2") { e.preventDefault(); e.stopPropagation(); startRename(); } }}>{data.displayLabel ?? data.label ?? def.label}</span>}
        {model && <span className="model">{model.label}</span>}
        {data.kind === "upload" && data.uploadResolved && <button aria-label={t("ファイルを変更")} title={t("ファイルを変更")} className="asset-replace nodrag" disabled={!!data.uploadBusy || data.modelPickerDisabled} onClick={() => nodeCallbacks.onChooseUpload(id)}>{t("ファイルを変更")}</button>}
        {status && (data.run?.status === "failed" || data.run?.composePaused) && <span role="status">{status.label}</span>}
        {data.stale
          ? <span className="status-dot" role="status" aria-label={t("前の生成結果・現在の入力には使えません")} title={t("前の生成結果・現在の入力には使えません")} style={{ background: "#b47e20" }} />
          : status && !busy && <span className={`status-dot ${status.cls}`} title={status.label} />}
      </div>
      <div className="anode-media">
        <div className="anode-badges" role="status" style={{ pointerEvents: "none" }}>
          {data.runReadError && <span className="stale-tag" style={{ background: "#7c5a00" }} title={t("状態を確認できません。再読み込みして確認してください")}>{t("状態不明・要確認: 再読み込みしてください")}</span>}
        </div>
        {data.portCaps ? roles.map((r) => {
          const P = PortIcon(r.accepts.length === 1 ? r.accepts[0] : null);
          const count = data.portCounts?.[r.role] ?? 0;
          const unavailable = r.enabled === false;
          return <Handle isConnectable={!unavailable} key={r.role} id={r.role} type="target" position={Position.Left}
            className={`port role-port t-${r.accepts.length === 1 ? r.accepts[0] : "any"}`}
            aria-label={`${roleLabel(r.role)}: ${r.accepts.join("/")} (${count}/${r.max ?? t("制限なし")})`}
            style={r.accepts.includes("text") ? { top: "auto", bottom: 26 } : { top: "auto", bottom: 72 + (roles.filter(x => !x.accepts.includes("text")).length - 1 - roles.filter(x => !x.accepts.includes("text")).indexOf(r)) * 28 }}
            title={`${roleLabel(r.role)}: ${r.accepts.join("/")} (${count}/${r.max ?? t("制限なし")})${r.required ? t("・必須") : ""}${unavailable ? `・${unavailableInput(r.role)}` : ""}`}>
            <P size={11} /><span className="port-role-label">{roleLabel(r.role)} {count}/{r.max ?? "∞"}{r.required ? " *" : ""}{unavailable ? t("・利用不可") : ""}</span>
          </Handle>;
        }) : data.portCaps === undefined && def.executable ? <Handle type="target" position={Position.Left} className="port t-any" isConnectable={false}><CircleHelp size={12} /></Handle> : null}
        {data.invalidTargetHandles?.map((h, i) => <Handle key={`invalid-target-${h}`} id={h ?? undefined} type="target" position={Position.Left} isConnectable={false} className="port invalid-port" style={{ top: 34 + i * 28 }} title={t("旧接続: 入力の用途を確認して接続し直してください")}><CircleHelp size={12} /></Handle>)}
        {data.invalidSourceHandles?.map(h => <Handle key={`invalid-source-${h}`} id={h ?? undefined} type="source" position={Position.Right} isConnectable={false} className="port invalid-port" title={t("旧接続: 出力の種類が変わりました")}><CircleHelp size={12} /></Handle>)}
        <Handle id={data.portCaps === undefined ? undefined : data.portOutput ?? "unknown"} type="source" position={Position.Right}
          isConnectable={!!data.portOutput} style={{ top: 18 }} className={`port t-${data.portOutput ?? "any"}`}
          title={data.portOutput ? t("出力: {{type}}", { type: data.portOutput }) : t("出力の種類は未確認です")}><OutIcon size={12} /></Handle>
        <div className="anode-card">
        {data.kind === "upload" ? (
          <div className="anode-preview">
            {data.uploadResolved && data.outputUrl ? <div className={`asset-preview asset-preview-${data.outputKind ?? "unknown"}`}>
              {data.outputKind === "image" ? <img key={data.outputUrl} src={data.outputUrl} alt={String(data.prompt ?? data.label ?? "")} /> : data.outputKind === "video" ? <VideoPlayer url={data.outputUrl} downloadUrl={data.outputDownloadUrl} /> : data.outputKind === "audio" ? <AudioPlayer url={data.outputUrl} downloadUrl={data.outputDownloadUrl} /> : null}
              {data.uploadError && <p role="alert" className="err-line">{String(data.uploadError)}</p>}
              <button className="asset-run-from nodrag" disabled={data.modelPickerDisabled || !!data.uploadBusy || !!data.stale} onClick={() => nodeCallbacks.onRunAssetFrom(id, data.modelPickerContext)}>{t("ここから実行")}</button>
            </div> : <div style={{ padding: 14 }} aria-busy={!!data.uploadBusy}>
              <p role="status">{data.uploadBusy ? t("アップロード中…") : data.assetId ? t("アップロード済み") : t("ファイルを選択してください")}</p>
              <p className="muted" style={{ fontSize: 11 }}>{t("画像・動画・音声 / 1ファイル12 MiBまで")}</p>
              {data.uploadError ? <p className="err-line" role="alert">{String(data.uploadError)}</p> : null}
              <button className="btn btn-sm nodrag" disabled={!!data.uploadBusy} onClick={() => nodeCallbacks.onChooseUpload(id)}>{data.uploadBusy ? t("アップロード中…") : data.assetId ? t("ファイルを変更") : t("ファイルを選択")}</button>
            </div>}
          </div>
        ) : def.media === "image" || def.media === "video" ? (
          <div className={`anode-preview${previewAspect ? " ratio-locked" : ""}`} style={{ position: "relative", ...(previewAspect ? { aspectRatio: previewAspect, minHeight: 0 } : {}) }}>
            {generationStatus ? <GenerationStatusOverlay status={generationStatus} kind={def.media as "image" | "video"} hasPreviousOutput={!!data.outputUrl} outputURL={data.outputUrl ?? undefined} /> : data.outputUrl ? (
              def.media === "image" ? <img src={data.outputUrl} alt="" /> : <VideoPlayer url={data.outputUrl} downloadUrl={data.outputDownloadUrl} />
            ) : (
              <span className="generation-placeholder"><Icon size={17} /><span>{t("生成結果がここに表示されます")}</span></span>
            )}
          </div>
        ) : def.media === "audio" ? (
          <div className="anode-preview compact">
            {data.outputUrl ? <AudioPlayer url={data.outputUrl} downloadUrl={data.outputDownloadUrl} /> :
              <span className="sound-effect-placeholder"><Volume2 size={14} aria-hidden="true" /><span>{t("生成結果がここに表示されます")}</span></span>}
          </div>
        ) : data.outputText ? (
          <div className="anode-preview compact"><span style={{ padding: 14, display: "block", textAlign: "left", whiteSpace: "pre-wrap" }}>{data.outputText}</span></div>
        ) : null}
        <div className="anode-body">
          {data.stale && <p className="stale-tag" role="status" style={{ position: "static", whiteSpace: "normal", fontSize: 11, lineHeight: 1.5, margin: "0 0 8px", padding: "6px 8px", display: "block" }}>{t("前の生成結果・現在の入力には使えません")} {(data.run as (Run & { modelId?: string }) | undefined)?.modelId ?? t("モデル情報なし")} {data.run?.createdAt ? new Date(data.run.createdAt).toLocaleString(dateLocale()) : ""}</p>}

          {data.portCaps === null ? <p className="muted" style={{ fontSize: 10, margin: 0 }}>{t("入力仕様を確認できません。接続は利用できません。")}</p> : null}
          {!!data.connectedText?.length && <ConnectedTextContext items={data.connectedText} />}
          {def.promptPlaceholder !== null && data.kind !== "upload" && <textarea className="anode-prompt nodrag" ref={el => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }} placeholder={def.promptPlaceholder} value={data.prompt ?? ""} onChange={e => { e.target.style.height = "auto"; e.target.style.height = `${e.target.scrollHeight}px`; nodeCallbacks.onPromptChange(id, e.target.value); }} />}

          {data.run?.status === "failed" && data.run.error ? <p className="err-line" role="status">{data.kind === "preview" ? composeUserMessage(data.run) : data.run.error}</p> : null}
          {data.composeNotice ? <p className="muted" style={{ fontSize: 11, margin: 0 }}>{data.composeNotice}</p> : null}
          {!busy && !!missingSettings.length && <p className="run-block-reason" role="status">{t("実行前に{{settings}}を選択してください。", { settings: missingSettings.join(t("・")) })}</p>}
          {!busy && !!data.portErrors?.length && <p className="run-block-reason" role="status">{t("実行できません: {{errors}}", { errors: [...new Set(data.portErrors)].join(" / ") })}</p>}
          {data.kind === "text" ? <button className="run-btn text-run-from nodrag" disabled={!!data.modelPickerDisabled || busy} onClick={() => nodeCallbacks.onRun(id, "from")}>{t("ここから実行")}</button> : renderRun()}
        </div>
      </div>
      </div>
      {data.kind !== "text" && !(data.kind === "upload" && data.uploadResolved) && <div className="anode-strip nodrag">
        {models.length > 0 && (
          <ModelPicker key={data.modelPickerContext} models={models} value={data.modelId ?? ""} disabled={data.modelPickerDisabled} onValueChange={modelId => nodeCallbacks.onModelChange(id, modelId, data.modelPickerContext ?? "")} />
        )}
        {model && <ParamControls key={`${data.modelPickerContext}:${data.modelPickerDisabled}:${data.modelId}`} id={id} model={model} data={data} />}
        <span style={{ flex: 1 }} />
        {data.outputUrl && (
          <a className="icon-btn nodrag" href={data.outputDownloadUrl ?? data.outputUrl} download target="_blank" rel="noreferrer" title={t("ダウンロード")} aria-label={def.media === "video" ? t("動画をダウンロード") : t("出力をダウンロード")}><Download size={14} /></a>
        )}
        {data.stale && (data.run?.output?.assets ?? []).some(a => a.stale) ? <button className="icon-btn nodrag" title={t("ファイルに保存")} aria-label={t("出力をファイルに保存")} disabled={!!data.saveBusy} onClick={() => nodeCallbacks.onSaveOutput(id)}><FolderPlus size={14} /></button> : null}
        {hasAdvancedControls(model) && <button ref={detailTriggerRef} className="icon-btn nodrag" title={t("詳細設定")} onClick={() => setSettingsOpen(v => !v)} aria-expanded={settingsOpen}><MoreHorizontal size={14} /></button>}
        <button className="icon-btn nodrag anode-del" title={t("削除")} disabled={!!data.uploadBusy} onClick={() => nodeCallbacks.onDelete(id)}><Trash2 size={14} /></button>
      </div>}
      <NodePanel open={settingsOpen && hasAdvancedControls(model)} anchor={detailTriggerRef} title={t("{{label}} 詳細設定", { label: data.displayLabel ?? data.label ?? def.label })} onClose={() => setSettingsOpen(false)} returnFocus={() => detailTriggerRef.current?.focus()}><div className="node-detail-panel nodrag" onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); setSettingsOpen(false); detailTriggerRef.current?.focus(); } }}><div className="node-detail-heading">{t("詳細設定")}<button className="icon-btn" onClick={() => setSettingsOpen(false)} aria-label={t("閉じる")}>×</button></div>{model ? <ParamControls key={`${data.modelPickerContext}:${data.modelPickerDisabled}:${data.modelId}`} id={id} model={model} data={data} advanced /> : <p role="status" className="muted">{t("モデルを選択すると詳細設定を確認できます。")}</p>}<div className="sfx-detail-actions"><button className="btn btn-sm nodrag" disabled={!!data.uploadBusy || data.modelPickerDisabled} onClick={() => { if (data.uploadBusy || data.modelPickerDisabled) return; setSettingsOpen(false); nodeCallbacks.onDelete(id); }}>{t("ノードを削除")}</button></div></div></NodePanel>
    </div>
  );
});

export const nodeTypes = { studio: StudioNode };
