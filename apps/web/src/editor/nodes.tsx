import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GenerationStatusOverlay } from "./generation-status-overlay";
import { OptionMenu } from "./option-menu";
import { Handle, Position, useUpdateNodeInternals, type NodeProps, type Node } from "@xyflow/react";
import { ChevronDown, ChevronUp, Download, Trash2, Volume2, Type as TextIcon, CircleHelp, Image as ImageIcon, Video as VideoIcon, AudioLines, FolderPlus, Sparkles, Maximize2, MoreHorizontal } from "lucide-react";
import { VideoPlayer } from "./video-player";
import { HistoryStrip } from "./history-strip";
import { AudioPlayer } from "./audio-player";
import { MediaPreviewModal, type MediaPreviewTarget } from "./media-preview-modal";
import * as ScrollArea from "@radix-ui/react-scroll-area";
import type { FlowNodeData, ModelInfo, ModelCapabilities, WireType, Run } from "../api";
import { requiredParamMissing, roleLabel } from "./model-ports";
import { nodeDefinition } from "./node-definition";
import i18n from "../i18n";
import { useTranslation } from "react-i18next";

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
  // HIS: pin a history run as the node's displayed+bound output; null clears
  // the pin (back to latest). No stale cascade: produced outputs are kept.
  onSelectRun: (id: string, run: Run | null, context?: string) => void;
  onDeleteConnection: (edgeId: string, context?: string, expected?: { source: string; target: string; role: string }) => void;
  onRunAssetFrom: (id: string, context?: string) => void;
  onRun: (id: string, scope: "one" | "from" | "till") => void;
  quoteNode: (id: string, opts?: { fresh?: boolean }) => Promise<DisplayQuote | null>;
  quoteScope: (id: string, scope: "from" | "till") => Promise<ScopeInfo>;
  scopeCount: (id: string, scope: "one" | "from" | "till") => number;
  isExecutable: (kind: string) => boolean;
  models: ModelInfo[];
  busyNodes: Set<string>;
};

export const nodeCallbacks: NodeCallbacks = {
  onChooseUpload: () => {}, onRename: () => {}, onPromptChange: () => {}, onModelChange: () => {},
  onParamChange: () => {}, onDelete: () => {}, onDeleteConnection: () => {}, onRunAssetFrom: () => {}, onSaveOutput: () => {},
  onRun: () => {}, quoteNode: async () => null, quoteScope: async () => null, scopeCount: () => 0,
  onSelectRun: () => {},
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

// Inline parameter ordering: common shape/duration settings lead the node's
// configuration strip; every other catalog parameter follows in catalog order.
const LEAD_PARAMETER_KEYS = ["aspectRatio", "aspect", "resolution", "size", "duration"];

/** Catalog-driven generation parameter controls. Arrays and {values}/{options}
 *  become selects, {min,max} become number inputs, strings and booleans get
 *  their matching input; anything else renders nothing. No model-id branches. */
function ParamControls({ id, model, data, expanded: expandedProp, onExpandedChange, hideToggle, onOverflowChange }: { id: string; model: ModelInfo; data: FlowNodeData & { modelPickerDisabled?: boolean; modelPickerContext?: string }; expanded?: boolean; onExpandedChange?: (v: boolean) => void; hideToggle?: boolean; onOverflowChange?: (overflows: boolean) => void }) {
  const { t } = useTranslation();
  const change = (key: string, value: unknown) => { if (!data.modelPickerDisabled) nodeCallbacks.onParamChange(id, key, value, data.modelPickerContext, model.id); };
  const params = (model.parameters ?? {}) as Record<string, unknown>;
  const keys = Object.keys(params)
    .filter((k) => { const spec: any = params[k]; return !!spec && k !== "referenceImages" && k !== "maxPromptChars" && k !== "prompt" && k !== "text" && (Array.isArray(spec) || (typeof spec === "object" && (spec.values || spec.options || "min" in spec || spec.type === "string" || typeof spec.default === "string" || spec.maxChars || spec.type === "boolean" || spec.type === "bool" || typeof spec.default === "boolean"))); })
    .sort((a, b) => {
      const ia = LEAD_PARAMETER_KEYS.indexOf(a), ib = LEAD_PARAMETER_KEYS.indexOf(b);
      return (ia === -1 ? LEAD_PARAMETER_KEYS.length : ia) - (ib === -1 ? LEAD_PARAMETER_KEYS.length : ib);
    });
  // CFG: optionally controlled by the strip so the overflow toggle can live in
  // the "..." menu instead of inline; uncontrolled behavior is unchanged.
  const [paramsExpandedInner, setParamsExpandedInner] = useState(false);
  const paramsExpanded = expandedProp ?? paramsExpandedInner;
  const setParamsExpanded = (v: boolean | ((p: boolean) => boolean)) => {
    const next = typeof v === "function" ? v(paramsExpanded) : v;
    if (expandedProp === undefined) setParamsExpandedInner(next); else onExpandedChange?.(next);
  };
  const wrapRef = useRef<HTMLSpanElement>(null);
  // Measure all controls at their natural width before hiding any. Counting wrapped
  // rows after hiding controls made the old fit result stale on resize/model changes.
  const [fitCount, setFitCount] = useState<number | null>(null);
  const measureKey = `${model.id}:${JSON.stringify(data.parameters)}:${i18n.language}`;
  useLayoutEffect(() => { setFitCount(null); }, [measureKey]);
  useEffect(() => {
    const changed = () => setFitCount(null);
    document.fonts.addEventListener("loadingdone", changed);
    return () => document.fonts.removeEventListener("loadingdone", changed);
  }, []);
  useLayoutEffect(() => {
    const strip = wrapRef.current?.parentElement;
    if (!strip) return;
    let width = strip.clientWidth;
    const ro = new ResizeObserver(() => {
      if (strip.clientWidth !== width) { width = strip.clientWidth; setFitCount(null); }
    });
    ro.observe(strip);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (fitCount !== null) return;
    const strip = wrapRef.current?.parentElement;
    if (!strip) return;
    const style = getComputedStyle(strip);
    const gap = parseFloat(style.columnGap) || 0;
    const width = strip.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const controls = Array.from(wrapRef.current!.children) as HTMLElement[];
    const others = Array.from(strip.children).filter(el => el !== wrapRef.current && !(el as HTMLElement).dataset.paramToggle) as HTMLElement[];
    let used = others.reduce((n, el) => n + el.offsetWidth, 0) + Math.max(0, others.length - 1) * gap;
    let count = 0;
    for (const control of controls) {
      const next = control.offsetWidth + (used ? gap : 0);
      if (used + next > width + 1) break;
      used += next;
      count++;
    }
    setFitCount(count);
  });
  const overflows = fitCount !== null && fitCount < keys.length;
  useEffect(() => { onOverflowChange?.(overflows); }, [overflows, onOverflowChange]);
  if (keys.length === 0) return null;
  const shown = overflows && !paramsExpanded ? keys.slice(0, fitCount!) : keys;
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
    // numeric: {min, max, default?}; auto sentinel (e.g. duration -1) folds into the control
    // itself - discrete ranges become the shared dropdown with a 自動 option, wide/fine ranges
    // keep a spinnerless number field where empty means 自動 (user DUR follow-up).
    if (spec && typeof spec === "object" && "min" in spec) {
      const hasAuto = typeof spec.auto === "number";
      const cur = saved ?? spec.default;
      const isAuto = hasAuto && Number(cur) === spec.auto;
      const step = typeof spec.step === "number" ? spec.step : 1;
      const steps = (spec.max - spec.min) / step;
      if (Number.isInteger(steps) && steps <= 32) {
        const vals: number[] = [];
        for (let v = spec.min; v <= spec.max + step / 2; v += step) vals.push(Math.round(v * 1000) / 1000);
        return (
          <OptionMenu key={k} disabled={data.modelPickerDisabled} className="nodrag" title={title}
            value={isAuto ? String(spec.auto) : cur === undefined ? "" : String(Number(cur))}
            onChange={(e) => change(k, e.target.value === "" ? undefined : Number(e.target.value))}>
            {hasAuto && <option value={String(spec.auto)}>{t("自動")}</option>}
            {!hasAuto && cur === undefined && <option value="">{t("自動")}</option>}
            {vals.map((v) => <option key={String(v)} value={String(v)}>{v}</option>)}
          </OptionMenu>
        );
      }
      return (
        <span key={k} className="nodrag" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <span style={{ fontSize: 10, color: "var(--muted)" }}>{labelJa(k)}</span>
          <input title={title} type="number" min={spec.min} max={spec.max} step={spec.step} disabled={data.modelPickerDisabled}
            className="param-num"
            value={isAuto || cur === undefined ? "" : Number(cur)} placeholder={t("自動")}
            onChange={(e) => change(k, e.target.value === "" ? (hasAuto ? spec.auto : undefined) : Number(e.target.value))} />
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
  return <><span className="parameter-controls" ref={wrapRef}>
    {shown.map(k => <span className="param-control" key={k}>{render(k)}</span>)}
  </span>
    {overflows && !hideToggle && <button data-param-toggle="true" type="button" className="nodrag param-toggle" aria-expanded={paramsExpanded} onClick={() => setParamsExpanded(v => !v)}>{paramsExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}{paramsExpanded ? t("設定を折りたたむ") : t("その他の設定を表示")}</button>}
  </>;
}

function modelDisabled(model?: ModelInfo): string | null {
  if (!model) return null;
  if (model.executable === false) return model.disabledReason ?? i18n.t("このモデルは現在利用できません");
  return model.disabledReason ?? null;
}

const unavailableInput = (role: string) => role === "reference_videos" ? i18n.t("参照動画は現在利用できません。別の入力方法を選んでください。") : role === "reference_audios" ? i18n.t("参照音声は現在利用できません。別の入力方法を選んでください。") : i18n.t("この入力は現在利用できません。");

function ConnectedTextContext({ items }: { items: NonNullable<StudioNodeType["data"]["connectedText"]> }) {
  const { t } = useTranslation();
  // One uniform notice regardless of how many text sources are connected;
  // per-source problems surface as validation on run attempt only.
  return <div className="connected-text-context nodrag nopan nowheel" role="status" title={t("{{label}}からの入力（接続元で編集）", { label: items.map(i => i.label).join("\u3001") })}><div className="connected-text-value"><span>{t("プロンプトは接続されたノードから入力されます")}</span></div></div>;
}

/** CFG: the node's configuration strip - model picker, leading parameters and
 *  download stay inline; secondary actions (overflow parameters, save output
 *  to files) collapse into a "..." menu so the bar stays one clean row. */
function NodeConfigStrip({ id, data, model, models }: { id: string; data: StudioNodeType["data"]; model: ModelInfo | undefined; models: ModelInfo[] }) {
  const { t } = useTranslation();
  const [paramsExpanded, setParamsExpanded] = useState(false);
  const [paramsOverflow, setParamsOverflow] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const canSaveOutput = !!data.stale && (data.run?.output?.assets ?? []).some((a) => a.stale);
  return (
    <div className="anode-strip">
      {models.length > 0 && (
        <OptionMenu key={data.modelPickerContext} title={t("モデル")} className="node-model-select" value={data.modelId ?? ""} disabled={data.modelPickerDisabled} onChange={e => nodeCallbacks.onModelChange(id, e.target.value, data.modelPickerContext ?? "")}>
          {models.map(m => <option key={m.id} value={m.id} disabled={!!modelDisabled(m)}>{m.label}</option>)}
        </OptionMenu>
      )}
      {model && <ParamControls key={`${data.modelPickerContext}:${data.modelPickerDisabled}:${data.modelId}`} id={id} model={model} data={data}
        expanded={paramsExpanded} onExpandedChange={setParamsExpanded} hideToggle onOverflowChange={setParamsOverflow} />}
      {data.outputUrl && (
        <a className="icon-btn nodrag" href={data.outputDownloadUrl ?? data.outputUrl} download target="_blank" rel="noreferrer" title={t("ダウンロード")} aria-label={t("出力をダウンロード")}><Download size={14} /></a>
      )}
      {(paramsOverflow || canSaveOutput) && (
        <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenu.Trigger asChild><button className="icon-btn nodrag anode-strip-more" title={t("その他の操作")} aria-label={t("その他の操作")}><MoreHorizontal size={14} /></button></DropdownMenu.Trigger>
          {menuOpen && createPortal(<div className="popup-veil popup-veil--menu" aria-hidden="true" />, document.body)}
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="option-menu nodrag nopan nowheel" side="top" align="end" sideOffset={6} collisionPadding={12} style={{ minWidth: 200, fontSize: 12 }}>
              {paramsOverflow && <DropdownMenu.Item className="option-item" onSelect={() => { setMenuOpen(false); setParamsExpanded(v => !v); }}>{paramsExpanded ? t("設定を折りたたむ") : t("その他の設定を表示")}</DropdownMenu.Item>}
              {canSaveOutput && <DropdownMenu.Item className="option-item" disabled={!!data.saveBusy} onSelect={() => { setMenuOpen(false); nodeCallbacks.onSaveOutput(id); }}><span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><FolderPlus size={12} aria-hidden="true" />{t("ファイルに保存")}</span></DropdownMenu.Item>}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
    </div>
  );
}

/** The base node: one generic component renders every node kind from its
 *  NodeDefinition (label/icon/media) and the selected model's capabilities
 *  (ports/parameters/output). Model-specific behavior does not belong here;
 *  extend by adding a NodeDefinition or a catalog model instead. */
export const StudioNode = memo(function StudioNode({ id, data, selected }: NodeProps<StudioNodeType>) {
  const { t } = useTranslation();
  const def = nodeDefinition(data.kind);
  const [menuOpen, setMenuOpen] = useState(false);
  const [rename, setRename] = useState<{ value: string; context?: string } | null>(null);
  // PRV (todo-01M6Z02PXE3XT97GHTWBBCF86A): large media preview. Opens only from a
  // press that never moved past the drag threshold, so grabbing the media to drag
  // the node never pops the modal; every opener sits off the drag-exempt classes
  // where the media itself is the drag surface.
  const [mediaPreview, setMediaPreview] = useState<MediaPreviewTarget | null>(null);
  const pressAt = useRef<{ x: number; y: number } | null>(null);
  const notePress = (e: { clientX: number; clientY: number }) => { pressAt.current = { x: e.clientX, y: e.clientY }; };
  const plainClick = (e: { clientX: number; clientY: number }) => { const p = pressAt.current; pressAt.current = null; return !p || Math.hypot(e.clientX - p.x, e.clientY - p.y) <= 6; };
  const openMediaPreview = (kind: "image" | "video" | "audio") => { if (data.outputUrl) setMediaPreview({ kind, url: data.outputUrl, downloadUrl: data.outputDownloadUrl, label: data.displayLabel ?? data.label ?? def.label }); };
  const mediaExpandBtn = (kind: "image" | "video" | "audio", inline = false) => (
    <button type="button" className={`media-expand nodrag${inline ? " media-expand-inline" : ""}`} aria-label={t("大きなプレビュー")} title={t("大きなプレビュー")}
      onPointerDown={notePress} onClick={(e) => { e.stopPropagation(); if (plainClick(e)) openMediaPreview(kind); }}>
      <Maximize2 size={12} />
    </button>
  );
  const imgPreviewProps = {
    "data-preview-open": "", role: "button", tabIndex: 0, "aria-label": t("大きなプレビュー"),
    onPointerDown: notePress,
    onClick: (e: { clientX: number; clientY: number }) => { if (plainClick(e)) openMediaPreview("image"); },
    onKeyDown: (e: { key: string; preventDefault: () => void; stopPropagation: () => void }) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); openMediaPreview("image"); } },
  } as const;
  useEffect(() => { setRename(null); }, [data.modelPickerContext, data.modelPickerDisabled]);
  const startRename = () => { if (!data.modelPickerDisabled) setRename({ value: data.label ?? def.label, context: data.modelPickerContext }); };
  const finishRename = () => { if (rename && rename.context === data.modelPickerContext && !data.modelPickerDisabled) { const value = rename.value.trim(); if (value && value !== data.label) nodeCallbacks.onRename(id, value, rename.context); } setRename(null); };

  const [scopeInfo, setScopeInfo] = useState<{ from: ScopeDisplay; till: ScopeDisplay }>({ from: { status: "loading" }, till: { status: "loading" } });
  const [hoverCost, setHoverCost] = useState<DisplayQuote | null>(null);
  const [quoteClock, setQuoteClock] = useState(Date.now);
  // Run-block reasons (missing settings / unconnected required inputs) appear
  // only after the user actually tries to run; a fresh node is not an error.
  const [runAttempted, setRunAttempted] = useState(false);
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

  const showCost = () => { if (busy) return; const epoch = costEpoch.current; nodeCallbacks.quoteNode(id).then(c => { if (epoch === costEpoch.current) setHoverCost(c); }); };
  const openMenu = (next: boolean) => { costEpoch.current++; setHoverCost(null); setMenuOpen(next); };
  useEffect(() => {
    if (!menuOpen) return;
    let live = true;
    setScopeInfo({ from: { status: "loading" }, till: { status: "loading" } });
    for (const scope of ["from", "till"] as const) nodeCallbacks.quoteScope(id, scope).then(info => { if (live) setScopeInfo(s => ({ ...s, [scope]: info ? { status: "ready", info } : { status: "unavailable" } })); }, () => { if (live) setScopeInfo(s => ({ ...s, [scope]: { status: "unavailable" } })); });
    return () => { live = false; };
  }, [menuOpen, id, data.quoteDisplayContext]);
  // scope count is graph-derived and always shown; only the credit total waits on quotes.
  const scopeDetail = (scope: "from" | "till") => { const count = nodeCallbacks.scopeCount(id, scope); const result = scopeInfo[scope]; return result.status === "ready" && result.info.until > Date.now() ? t("{{count}} ノード", { count: result.info.count }) : t("{{count}} ノード", { count }); };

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
      <button className="run-btn" aria-label={busy ? data.run?.status === "queued" ? t("実行（待機中）") : t("実行（生成中）") : undefined} disabled={!!data.run?.composePaused || busy || !!modelDisabled(model) || !!data.composeNotice} onClick={() => { if (missingSettings.length || data.portErrors?.length) { setRunAttempted(true); return; } nodeCallbacks.onRun(id, "one"); }} onMouseEnter={showCost}
        title={data.composeNotice ?? modelDisabled(model) ?? (hoverCost !== null && hoverCost.until > Date.now() ? (hoverCost?.usageBased ? t("この実行は従量課金です（実測使用量で確定・請求）") : t("この実行には {{credits}} クレジットかかります（見積もり）", { credits: hoverCost?.credits })) : undefined)}>
        {data.run?.composePaused ? t("停止中") : busy ? <span className="run-loading"><span className="run-spinner" aria-hidden="true" />{data.run?.status === "queued" ? t("待機中") : t("生成中")}</span> : modelDisabled(model) ? t("価格確認中") : hoverCost !== null && hoverCost.until > Date.now() ? (hoverCost?.usageBased ? t("実行") : <span className="run-cost-label">{t("実行")}<span className="run-cost"><Sparkles size={11} strokeWidth={2.25} aria-hidden="true" />{hoverCost?.credits}</span></span>) : t("実行")}
      </button>
      <DropdownMenu.Trigger asChild><button className="run-caret" aria-label={t("{{label}}の実行方法", { label: data.label || def.label })} disabled={busy || !!data.run?.composePaused}><ChevronDown size={12} /></button></DropdownMenu.Trigger>
    </div>{menuOpen && createPortal(<div className="popup-veil popup-veil--menu" aria-hidden="true" />, document.body)}<DropdownMenu.Portal><DropdownMenu.Content className="option-menu nodrag nopan nowheel" side="bottom" align="end" sideOffset={6} collisionPadding={12} onKeyDown={e => e.stopPropagation()} style={{ minWidth: 260, maxWidth: "calc(100vw - 24px)", fontSize: 12, maxHeight: "calc(100vh - 24px)", overflowY: "auto" }}>
        {([["one", t("このノードだけ実行"), t("{{count}} ノード", { count: 1 })], ["from", t("ここから実行"), scopeDetail("from")], ["till", t("ここまで実行"), scopeDetail("till")]] as const).map(([scope, label, detail]) => <DropdownMenu.Item className="option-item" key={scope} onSelect={() => { setMenuOpen(false); nodeCallbacks.onRun(id, scope); }} style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", textAlign: "left", gap: 3, minHeight: 52, padding: "10px 12px", borderRadius: 5, cursor: "pointer", outlineOffset: -2 }}><span style={{ fontWeight: 600 }}>{label}</span><small className="run-scope-quote" style={{ fontSize: 11, color: "var(--muted)" }}>{detail}</small></DropdownMenu.Item>)}
      </DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root>
  ) : null;

  return (
    <div className={`anode${selected ? " selected" : ""}${def.wide ? " wide" : ""} kind-${def.kind}${busy ? " is-generating" : ""}`}>
      <div className="anode-label">
        <Icon size={12} />
        {rename
          ? <input className="node-rename nodrag nopan" autoFocus maxLength={200} aria-label={t("{{label}}の名前", { label: def.label })} value={rename.value} onFocus={e => e.currentTarget.select()} onChange={e => setRename({ ...rename, value: e.target.value })} onBlur={finishRename} onKeyDown={e => { e.stopPropagation(); if (e.key === "Enter") { e.preventDefault(); finishRename(); } if (e.key === "Escape") { e.preventDefault(); setRename(null); } }} />
          : <span className="renameable-node-title nopan" data-rename-hint={t("ダブルクリックで名前を変更")} tabIndex={0} role="button" aria-label={t("{{label}} の名前を変更", { label: data.displayLabel ?? data.label ?? def.label })} onDoubleClick={e => { e.stopPropagation(); startRename(); }} onKeyDown={e => { if (e.key === "Enter" || e.key === "F2") { e.preventDefault(); e.stopPropagation(); startRename(); } }}>{data.displayLabel ?? data.label ?? def.label}</span>}
        {data.kind === "upload" && data.uploadResolved && <button aria-label={t("ファイルを変更")} title={t("ファイルを変更")} className="asset-replace nodrag" disabled={!!data.uploadBusy || data.modelPickerDisabled} onClick={() => nodeCallbacks.onChooseUpload(id)}>{t("ファイルを変更")}</button>}
        {status && (data.run?.status === "failed" || data.run?.composePaused) && <span role="status">{status.label}</span>}
        {status && !busy && <span className={`status-dot ${status.cls}`} title={status.label} />}
        <button className="icon-btn nodrag anode-del" title={t("削除")} onClick={() => nodeCallbacks.onDelete(id)}><Trash2 size={12} /></button>
      </div>
      {(def.executable && data.kind !== "upload" && data.kind !== "text") && (
        <HistoryStrip nodeId={id} context={data.modelPickerContext} selectedRunId={data.selectedRunId}
          latestRunId={(data.run as Run | null | undefined)?.id ?? null} disabled={!!data.modelPickerDisabled}
          onSelect={(run) => nodeCallbacks.onSelectRun(id, run, data.modelPickerContext)} />
      )}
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
              {data.outputKind === "image" ? <img key={data.outputUrl} src={data.outputUrl} alt={String(data.prompt ?? data.label ?? "")} {...imgPreviewProps} /> : data.outputKind === "video" ? <><VideoPlayer url={data.outputUrl} downloadUrl={data.outputDownloadUrl} onSurfaceClick={() => openMediaPreview("video")} />{mediaExpandBtn("video")}</> : data.outputKind === "audio" ? <div className="media-openable"><AudioPlayer url={data.outputUrl} downloadUrl={data.outputDownloadUrl} />{mediaExpandBtn("audio", true)}</div> : null}
              {data.uploadError && <p role="alert" className="err-line">{String(data.uploadError)}</p>}
              <button className="asset-run-from nodrag" disabled={data.modelPickerDisabled || !!data.uploadBusy || !!data.stale} onClick={() => nodeCallbacks.onRunAssetFrom(id, data.modelPickerContext)}>{t("ここから実行")}</button>
            </div> : <div style={{ padding: 14 }} aria-busy={!!data.uploadBusy}>
              <p role="status">{data.uploadBusy ? t("アップロード中…") : data.assetId ? t("アップロード済み") : t("ファイルを選択してください")}</p>
              <p className="muted" style={{ fontSize: 11 }}>{t("画像30MB・音声15MB・動画200MBまで")}</p>
              {data.uploadError ? <p className="err-line" role="alert">{String(data.uploadError)}</p> : null}
              <button className="btn btn-sm nodrag" disabled={!!data.uploadBusy} onClick={() => nodeCallbacks.onChooseUpload(id)}>{data.uploadBusy ? t("アップロード中…") : data.assetId ? t("ファイルを変更") : t("ファイルを選択")}</button>
            </div>}
          </div>
        ) : def.media === "image" || def.media === "video" ? (
          <div className="anode-preview" style={{ position: "relative" }}>
            {generationStatus ? <GenerationStatusOverlay status={generationStatus} kind={def.media as "image" | "video"} hasPreviousOutput={!!data.outputUrl} outputURL={data.outputUrl ?? undefined} /> : data.outputUrl ? (
              def.media === "image" ? <img src={data.outputUrl} alt="" {...imgPreviewProps} /> : <><VideoPlayer url={data.outputUrl} downloadUrl={data.outputDownloadUrl} onSurfaceClick={() => openMediaPreview("video")} />{mediaExpandBtn("video")}</>
            ) : (
              <span className="generation-placeholder"><Icon size={17} /><span>{t("生成結果がここに表示されます")}</span></span>
            )}
          </div>
        ) : def.media === "audio" ? (
          <div className="anode-preview compact">
            {data.outputUrl ? <div className="media-openable"><AudioPlayer url={data.outputUrl} downloadUrl={data.outputDownloadUrl} />{mediaExpandBtn("audio", true)}</div> :
              <span className="sound-effect-placeholder"><Volume2 size={14} aria-hidden="true" /><span>{t("生成結果がここに表示されます")}</span></span>}
          </div>
        ) : data.outputText ? (
          <div className="anode-preview compact"><div className="anode-output-text nodrag nowheel nopan">{data.outputText}</div></div>
        ) : null}
        {mediaPreview && <MediaPreviewModal target={mediaPreview} onClose={() => setMediaPreview(null)} />}
        <div className="anode-body">

          {data.portCaps === null ? <p className="muted" style={{ fontSize: 10, margin: 0 }}>{t("入力仕様を確認できません。接続は利用できません。")}</p> : null}
          {!!data.connectedText?.length && <ConnectedTextContext items={data.connectedText} />}
          {def.promptPlaceholder !== null && data.kind !== "upload" && !data.connectedText?.length && <ScrollArea.Root type="always" className="anode-prompt-scroll nodrag nowheel nopan"><ScrollArea.Viewport className="anode-prompt-viewport"><textarea className="anode-prompt nodrag" ref={el => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }} placeholder={def.promptPlaceholder} value={data.prompt ?? ""} onChange={e => { e.target.style.height = "auto"; e.target.style.height = `${e.target.scrollHeight}px`; nodeCallbacks.onPromptChange(id, e.target.value); }} /></ScrollArea.Viewport><ScrollArea.Scrollbar className="anode-scrollbar" orientation="vertical"><ScrollArea.Thumb className="anode-scrollbar-thumb" /></ScrollArea.Scrollbar></ScrollArea.Root>}

          {data.run?.status === "failed" && data.run.error ? <p className="err-line" role="status">{data.kind === "preview" ? composeUserMessage(data.run) : data.run.error}</p> : null}
          {data.composeNotice ? <p className="muted" style={{ fontSize: 11, margin: 0 }}>{data.composeNotice}</p> : null}
          {runAttempted && !busy && !!missingSettings.length && <p className="run-block-reason" role="status">{t("実行前に{{settings}}を選択してください。", { settings: missingSettings.join(t("・")) })}</p>}
          {runAttempted && !busy && !!data.portErrors?.length && <p className="run-block-reason" role="status">{t("実行できません: {{errors}}", { errors: [...new Set(data.portErrors)].join(" / ") })}</p>}
          {data.kind === "text" ? <button className="run-btn text-run-from nodrag" disabled={!!data.modelPickerDisabled || busy} onClick={() => nodeCallbacks.onRun(id, "from")}>{t("ここから実行")}</button> : renderRun()}
        </div>
      </div>
      </div>
      {data.kind !== "text" && data.kind !== "upload" && <NodeConfigStrip id={id} data={data} model={model} models={models} />}

    </div>
  );
});

export const nodeTypes = { studio: StudioNode };
