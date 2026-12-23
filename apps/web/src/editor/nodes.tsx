import { nodeDisplayLabel } from "./node-label";
import { modelCreatable } from "./model-discovery";
import { CompactSelectionButton } from "./compact-selection-button";
import { namedOutputPorts, outputLabel } from "./named-output";
import "./compact-selection-button.css";
import { capabilityIssueNeedsAttention } from "./capability-messages";
import { CapabilityResultSummary } from "./capability-result-summary";
import { CapabilityCompactControls } from "./capability-compact-controls";
import { capabilityControlInventory } from "./capability-control-inventory";
import type { CapabilityContext, CapabilityIssue } from "../lib/capability-contract";
import type { CapabilityChoice } from "./capability-preview";
import { hasExplicitCapabilityConfiguration } from "./capability-configuration";
import { usePortInputsPosition } from "./port-inputs-position";
import { MediaDownload } from "./media-download";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { historySeenKey, useVisibleHistoryReceipt } from "./history-seen";
import { PresentedResultImage, RejectedMediaNotice } from "./media-loading";
import { isPermanentlyRejectedMedia } from "./media-rejection";
import { GenerationStatusOverlay } from "./generation-status-overlay";
import { resolveSelectedAsset, runTypedResults } from "./retained-output";
import { OptionMenu, GroupedOptionMenu } from "./option-menu";
import { MenuVeil } from "./menu-veil";
import { Handle, Position, useUpdateNodeInternals, type NodeProps, type Node } from "@xyflow/react";
import {
  ChevronDown,
  ChevronUp,
  Download,
  Trash2,
  Volume2,
  Type as TextIcon,
  CircleHelp,
  Image as ImageIcon,
  Video as VideoIcon,
  FileText as FileTextIcon,
  AudioLines,
  Sparkles,
  Maximize2,
  MoreHorizontal,
  Unlink,
  GripVertical,
} from "lucide-react";
import { VideoPlayer } from "./video-player";
import { HistoryStrip } from "./history-strip";
import { AudioPlayer } from "./audio-player";
import { MediaPreviewModal, type MediaPreviewTarget } from "./media-preview-modal";
import { ImageDiffPanel } from "./image-diff";
import { VideoEditNodePanel } from "./video-edit-node";
import type { VedProjectRef } from "./video-edit-entity";
import * as ScrollArea from "@radix-ui/react-scroll-area";
import type { FlowNodeData, ModelInfo, ModelCapabilities, WireType, Run, Asset } from "../api";
import { studioUploadLimitLabel } from "../api";
import {
  paramUnavailableWithCurrentInputs,
  roleLabel,
  boundMediaRoles,
  resolveVideoEndpoint,
  normalizedAdvancedParameters,
} from "./model-ports";
import { nodeDefinition } from "./node-definition";
import i18n from "../i18n";
import { runFailureCopy } from "./run-failure-copy";
import { toast } from "../toasts";
import { useTranslation } from "react-i18next";

/** Runtime-only node data the editor computes for rendering (never saved;
 *  stripRuntime drops it). Persisted fields live in FlowNodeData (api.ts). */
export type StudioNodeType = Node<
  FlowNodeData & {
    quoteDisplayContext?: string;
    modelPickerContext?: string;
    modelPickerDisabled?: boolean;
    vedGraphSaved?: boolean;
    vedInputRevision?: string;
    displayLabel?: string;
    uploadBusy?: boolean;
    saveBusy?: boolean;
    uploadError?: string;
    // OPT: true while a run request for this node is in flight (clicked, server
    // run not yet created). Runtime-only; stripRuntime drops it. Lets the memoized
    // node re-render on click instead of waiting for the server run object.
    runBusy?: boolean;
    uploadResolved?: boolean;
    capabilityContext?: CapabilityContext;
    capabilityIssues?: CapabilityIssue[];
    capabilityChoices?: CapabilityChoice[];
    portCaps?: ModelCapabilities | null;
    portOutput?: WireType | null;
    legacySourceHandles?: string[];
    namedSourceHandles?: string[];
    portCounts?: Record<string, number>;
    portBoundRoles?: (string | undefined)[];
    portErrors?: string[];
    connectedText?: { edgeId: string; label: string; text: string; available: boolean; sourceId: string }[];
    // THM: per-role ordered inputs in exact edge (= model request) order; hover preview on media sockets.
    portInputs?: Record<
      string,
      {
        edgeId: string;
        sourceId: string;
        label: string;
        url: string | null;
        mediaUrl?: string | null;
        kind: string | null;
        expiresAt: string | null;
        available: boolean;
      }[]
    >;
    invalidTargetHandles?: (string | null)[];
    invalidSourceHandles?: (string | null)[];
    run?: Run | null;
    outputRun?: Run | null;
    runReadError?: boolean;
    stale?: boolean;
    outputUrl?: string | null;
    outputDownloadUrl?: string | null;
    outputText?: string | null;
    composeNotice?: string | null;
  },
  "studio"
>;

// Human-facing label only; graph IDs stay internal.
export function nodeIdentity(_id: string, label: string): string {
  return label;
}

export type DisplayQuote = {
  credits: number;
  until: number;
  usageBased?: boolean;
  allowance?: import("../api").ImageAllowanceQuote;
};

export type ScopeInfo = { credits: number; count: number; until: number; usageBased?: boolean } | null;

type ScopeDisplay =
  { status: "loading" } | { status: "unavailable" } | { status: "ready"; info: NonNullable<ScopeInfo> };

/** Editor-owned operations the base node calls. The node component holds no
 *  graph, save, or billing logic; everything flows through these callbacks. */
export type NodeCallbacks = {
  onResultAction: (nodeId: string, actionId: string, runId: string, assetId: string, context?: string) => void;
  onChooseUpload: (id: string) => void;
  onRename: (id: string, label: string, context?: string) => void;
  onPromptChange: (id: string, prompt: string) => void;
  onModelChange: (id: string, modelId: string, context: string) => void;
  onParamsChange: (
    id: string,
    changes: Record<string, unknown>,
    context: string | undefined,
    modelId: string | undefined,
    discrete?: boolean,
  ) => void;
  onParamChange: (
    id: string,
    key: string,
    value: unknown,
    context: string | undefined,
    modelId: string | undefined,
  ) => void;
  onDelete: (id: string) => void;
  onSaveOutput: (id: string) => void;
  // HIS: pin a history run as the node's displayed+bound output; null clears
  // the pin (back to latest). No stale cascade: produced outputs are kept.
  onSelectRun: (id: string, run: Run | null, context?: string, configRun?: Run | null) => void;
  onAnnotatedUpload: (id: string, asset: Asset, context?: string) => Promise<boolean>;
  onAnnotatedRun: (id: string, run: Run, context?: string) => Promise<boolean>;
  onSelectUploadVersion: (id: string, assetId: string, context?: string) => void;
  // IMG multi-output: pin which asset of the shown run the node displays and binds
  onSelectAsset: (id: string, assetId: string | null, context?: string) => void;
  onDeleteConnection: (
    edgeId: string,
    context?: string,
    expected?: { source: string; target: string; role: string },
  ) => void;
  // RFO: persist a new order for one role's connected inputs (edge permutation).
  onReorderPortInputs: (id: string, role: string, orderedEdgeIds: string[], context?: string) => void;
  onRunAssetFrom: (id: string, context?: string) => void;
  // VID playback recovery: re-read the node's shown run (fresh signed URLs,
  // SAME run/asset, pin honored), apply it to the node data and return the
  // fresh playable URL; null when no fresh playable URL exists.
  onRefreshOutputUrl: (id: string, nonce: number) => Promise<void>;
  onRun: (id: string, scope: "one" | "from" | "till") => void;
  quoteNode: (id: string, opts?: { fresh?: boolean }) => Promise<DisplayQuote | null>;
  quoteScope: (id: string, scope: "from" | "till") => Promise<ScopeInfo>;
  scopeCount: (id: string, scope: "one" | "from" | "till") => number;
  isExecutable: (kind: string) => boolean;
  models: ModelInfo[];
  busyNodes: Set<string>;
};

export const nodeCallbacks: NodeCallbacks = {
  onResultAction: () => {},
  onChooseUpload: () => {},
  onRename: () => {},
  onPromptChange: () => {},
  onModelChange: () => {},
  onParamsChange: () => {},
  onParamChange: () => {},
  onDelete: () => {},
  onDeleteConnection: () => {},
  onReorderPortInputs: () => {},
  onRunAssetFrom: () => {},
  onSaveOutput: () => {},
  onRefreshOutputUrl: async () => {},
  onRun: () => {},
  quoteNode: async () => null,
  quoteScope: async () => null,
  scopeCount: () => 0,
  onSelectRun: () => {},
  onAnnotatedUpload: async () => false,
  onAnnotatedRun: async () => false,
  onSelectUploadVersion: () => {},
  onSelectAsset: () => {},
  isExecutable: () => false,
  models: [],
  busyNodes: new Set(),
};

function statusOf(run?: Run | null): { cls: string; label: string } | null {
  if (!run) return null;
  if (run.composePaused) return { cls: "st-failed", label: i18n.t("停止中") };
  if (run.storageBlocked) return { cls: "st-failed", label: i18n.t("保存できませんでした") }; // charged actual usage only; output could not be stored (capacity or media probe)
  // Refund is claimed ONLY when the server reports billingStatus=refunded; never assumed from failure alone.
  if (run.status === "recovery_required") return { cls: "st-queued", label: i18n.t("結果確認が必要") };
  if (run.status === "failed")
    return { cls: "st-failed", label: run.billingStatus === "refunded" ? i18n.t("失敗・返却済み") : i18n.t("失敗") };
  if (run.status === "succeeded" && run.usagePending) return { cls: "st-running", label: i18n.t("完了・料金確認中") };
  const map = {
    queued: { cls: "st-queued", label: i18n.t("待機中") },
    running: { cls: "st-running", label: i18n.t("生成中") },
    succeeded: { cls: "st-succeeded", label: i18n.t("完了") },
  } as const;
  return map[run.status as keyof typeof map] ?? null;
}

// Compose failure copy keyed on verified server error codes; unknown causes get
// the generic fallback - no invented reasons.
function composeUserMessage(run: Run): string {
  const code = run.error?.split(":")[0];
  if (code === "compose_capacity" || code === "compose_busy")
    return i18n.t("サーバーが混み合っているため、合成を開始できませんでした。時間をおいてお試しください。");
  if (code === "compose_duration_unsupported")
    return i18n.t("画像・テキストの表示時間は現在3秒のみ対応しています。合成の設定を確認してください。");
  if (code === "compose_too_large")
    return i18n.t("合成対象が現在の処理上限を超えています。クリップ数やサイズを減らしてください。");
  if (code === "compose_space_insufficient")
    return i18n.t("合成に必要な一時保存領域が不足しています。時間をおいてお試しください。");
  if (code === "compose_unavailable" || code === "contained_probe_required" || code === "workspace_unavailable")
    return i18n.t("合成機能は現在利用できません。時間をおいてお試しください。");
  return i18n.t("合成を完了できませんでした。時間をおいてお試しください。");
}

const PARAM_LABEL_JA: Record<string, string> = {
  generateAudio: "音声を生成",
  instrumental: "インスト",
  duration: "長さ（秒）",
  aspect: "アスペクト比",
  aspectRatio: "アスペクト比",
  size: "サイズ",
  resolution: "解像度",
  numImages: "枚数",
  quality: "品質",
  voice: "ボイス",
  speed: "速度",
  format: "形式",
  seed: "シード",
  negativePrompt: "ネガティブプロンプト",
  style: "スタイル",
  lyrics: "歌詞",
  negativeTags: "除外タグ",
  webSearch: "ウェブ検索",
  draft: "下書き",
  outputFormat: "出力形式",
  reasoningEffort: "思考レベル",
  thinking: "思考",
  durationSeconds: "長さ（秒）",
  promptInfluence: "プロンプト忠実度",
  loop: "ループ",
  language: "言語",
  guidance: "ガイダンス",
  steps: "ステップ数",
};

// Japanese labels for known catalog enum VALUES observed in real catalogs
// (e.g. Seedance aspect "adaptive"). Unknown values render raw, never invented.
const VALUE_LABEL_JA: Record<string, string> = {
  adaptive: "自動",
  auto: "自動",
  landscape: "横",
  portrait: "縦",
  square: "正方形",
  // LLM reasoning-effort enum values (registry-declared; chat-models.ts).
  none: "なし",
  minimal: "最小",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "特高",
  max: "最大",
};

// UNT: Japanese display units for catalog parameter VALUES, keyed by parameter
// key (registry semantics: durations are seconds, image counts are images).
// Applied only to raw values with no VALUE_LABEL_JA translation (auto/none
// labels carry their own meaning); unknown keys render the bare value under
// the field label - units are never invented per model.
const PARAM_VALUE_UNIT_JA: Record<string, string> = {
  duration: "{{value}}秒",
  durationSeconds: "{{value}}秒",
  imageDurationSeconds: "{{value}}秒",
  textDurationSeconds: "{{value}}秒",
  numImages: "{{value}}枚",
};

// UNT: short field labels for unit-carrying parameters - the unit rides on the
// value (15秒), so repeating （秒） in the label would double it. Full labels
// stay in PARAM_LABEL_JA for tooltips/placeholders/free numeric inputs.
const PARAM_LABEL_SHORT_JA: Record<string, string> = {
  duration: "長さ",
  durationSeconds: "長さ",
  imageDurationSeconds: "画像の長さ",
  textDurationSeconds: "テキストの長さ",
};

// Inline parameter ordering: common shape/duration settings lead the node's
// configuration strip; every other catalog parameter follows in catalog order.
const LEAD_PARAMETER_KEYS = ["aspectRatio", "aspect", "duration", "resolution", "size"];

// VID: parse a concrete aspect setting into W:H for preview geometry. Only
// exact ratios qualify - "adaptive"/"auto"/"portrait"/"landscape" are not
// dimensions and return null (the actual output's verified dimensions or the
// 16:9 default cover those). Word mapping restricted to "square" (definitionally 1:1).
const ASPECT_RATIO_WORDS: Record<string, { w: number; h: number }> = { square: { w: 1, h: 1 } };

function parseAspectValue(v: unknown): { w: number; h: number } | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  const word = ASPECT_RATIO_WORDS[s];
  if (word) return word;
  const m = /^(\d+(?:\.\d+)?)\s*[:：\/x×]\s*(\d+(?:\.\d+)?)$/.exec(s);
  if (!m) return null;
  const w = Number(m[1]),
    h = Number(m[2]);
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { w, h } : null;
}

/** Catalog-driven generation parameter controls. Arrays and {values}/{options}
 *  become selects, {min,max} become number inputs, strings and booleans get
 *  their matching input; anything else renders nothing. No model-id branches. */
function ParamControls({
  id,
  model,
  data,
  expanded: expandedProp,
  onExpandedChange,
  hideToggle,
  onOverflowChange,
  onAttentionChange,
}: {
  id: string;
  model: ModelInfo;
  data: FlowNodeData & { modelPickerDisabled?: boolean; modelPickerContext?: string };
  expanded?: boolean;
  onExpandedChange?: (v: boolean) => void;
  hideToggle?: boolean;
  onOverflowChange?: (overflows: boolean) => void;
  onAttentionChange?: (attention: boolean) => void;
}) {
  const { t } = useTranslation();
  const change = (key: string, value: unknown) => {
    if (!data.modelPickerDisabled) nodeCallbacks.onParamChange(id, key, value, data.modelPickerContext, model.id);
  };
  const params = (model.parameters ?? {}) as Record<string, unknown>;
  // Context gating (IMG): reference_images edges bound into this node narrow what the
  // provider accepts. Read from the registry-declared spec fields below - never
  // model-id branches.
  // VID: any bound MEDIA role narrows provider-accepted settings (was
  // reference_images-only, which missed first_frame / speech_audio /
  // source_image bindings). Endpoint family resolves with the same order the
  // server validator uses, so offered values never include what the resolved
  // endpoint rejects.
  const boundRoles = boundMediaRoles(data as { portBoundRoles?: unknown });
  const hasRefs = boundRoles.length > 0;
  const videoEndpoint = resolveVideoEndpoint((data as any).portCaps, boundRoles);
  const epSpecFor = (spec: any) =>
    videoEndpoint && spec && typeof spec === "object" && !Array.isArray(spec)
      ? (spec.valuesByEndpoint as any)?.[videoEndpoint]
      : undefined;
  const hiddenInMode = (spec: any) => {
    const e = epSpecFor(spec);
    return !!e && Array.isArray(e.values) && e.values.length === 0;
  };
  // IMG advanced (registry-declared): params.advanced is an ARRAY of spec objects
  // (never a control itself). Values live under data.parameters.advanced.<key>; each
  // advanced key joins the strip after the curated controls, so the existing params
  // collapse is the advanced section.
  const advSpecs: any[] = Array.isArray((params as any).advanced) ? (params as any).advanced : [];
  const advSavedMap = (normalizedAdvancedParameters(model, data.parameters).advanced ?? {}) as Record<string, unknown>;
  // VID: registry-declared advanced endpoint scoping (spec.endpoints) filters
  // against the resolved mode, not just refs/no-refs. VID v4.1: a scoped-out
  // control that still carries a SAVED value stays visible - hiding it would
  // leave its run-blocking conflict with no reset path (recovery row below).
  const advVisible = advSpecs.filter(
    (s) =>
      s &&
      typeof s === "object" &&
      typeof s.key === "string" &&
      (!(hasRefs && s.textOnly) || advSavedMap[s.key] !== undefined) &&
      (!(!hasRefs && s.editOnly) || advSavedMap[s.key] !== undefined) &&
      (!(videoEndpoint && Array.isArray(s.endpoints) && !s.endpoints.includes(videoEndpoint)) ||
        advSavedMap[s.key] !== undefined),
  );
  const keys = Object.keys(params)
    .filter((k) => {
      const spec: any = params[k];
      return (
        !!spec &&
        k !== "advanced" &&
        k !== "referenceImages" &&
        k !== "maxPromptChars" &&
        k !== "prompt" &&
        k !== "text" &&
        (Array.isArray(spec) ||
          (typeof spec === "object" &&
            (spec.values ||
              spec.options ||
              "min" in spec ||
              spec.type === "number" ||
              spec.type === "string" ||
              typeof spec.default === "string" ||
              spec.maxChars ||
              spec.type === "boolean" ||
              spec.type === "bool" ||
              typeof spec.default === "boolean"))) &&
        (!(hasRefs && !Array.isArray(spec) && typeof spec === "object" && spec.availableWithReferences === false) ||
          (data.parameters as any)?.[k] !== undefined) &&
        !(hiddenInMode(spec) && (data.parameters as any)?.[k] === undefined)
      );
    })
    .sort((a, b) => {
      const ia = LEAD_PARAMETER_KEYS.indexOf(a),
        ib = LEAD_PARAMETER_KEYS.indexOf(b);
      return (ia === -1 ? LEAD_PARAMETER_KEYS.length : ia) - (ib === -1 ? LEAD_PARAMETER_KEYS.length : ib);
    })
    .concat(advVisible.map((s) => "adv:" + s.key));
  // VID v4.1: endpoint/mode conflict recovery. A saved value the resolved mode
  // cannot use blocks the run (the model-ports predicates); the value itself is
  // PRESERVED - unbinding inputs to return to the prior endpoint makes it valid
  // again - the control stays visible, and every conflict gets an explicit,
  // usable clear action. Nothing is silently dropped or switched.
  const paramConflicts: { k: string; label: string; value: unknown; clear: () => void }[] = [
    ...Object.keys(params)
      .filter((k) => k !== "advanced" && paramUnavailableWithCurrentInputs(k, params[k], data))
      .map((k) => ({
        k,
        label: t(PARAM_LABEL_JA[k] ?? "追加設定"),
        value: (data.parameters as any)?.[k],
        clear: () => change(k, undefined),
      })),
    ...advSpecs
      .filter(
        (s: any) =>
          s &&
          advSavedMap[s.key] !== undefined &&
          ((hasRefs && s.textOnly) ||
            (!hasRefs && s.editOnly) ||
            (videoEndpoint && Array.isArray(s.endpoints) && !s.endpoints.includes(videoEndpoint))),
      )
      .map((s: any) => ({
        k: "adv:" + String(s.key),
        label: t(String(s.label ?? s.key)),
        value: advSavedMap[s.key],
        clear: () => {
          const next: Record<string, unknown> = { ...advSavedMap };
          delete next[s.key];
          change("advanced", next);
        },
      })),
  ];
  // CFG: optionally controlled by the strip so the overflow toggle can live in
  // the "..." menu instead of inline; uncontrolled behavior is unchanged.
  const [paramsExpandedInner, setParamsExpandedInner] = useState(false);
  const paramsExpanded = expandedProp ?? paramsExpandedInner;
  const setParamsExpanded = (v: boolean | ((p: boolean) => boolean)) => {
    const next = typeof v === "function" ? v(paramsExpanded) : v;
    if (expandedProp === undefined) setParamsExpandedInner(next);
    else onExpandedChange?.(next);
  };
  // BAR: compactness is presentation priority, not provider requiredness.
  // Keep one leading shape/size/duration control beside the model. Every
  // secondary setting remains unchanged and reachable in expanded details.
  const primaryKey = keys.find((k) => LEAD_PARAMETER_KEYS.includes(k));
  const compactKeys = primaryKey ? [primaryKey] : [];
  const overflows = compactKeys.length < keys.length;
  useEffect(() => {
    onOverflowChange?.(overflows);
  }, [overflows, onOverflowChange]);
  const invalidKeys: string[] = [];
  useEffect(() => {
    onAttentionChange?.(invalidKeys.length > 0);
  }, [invalidKeys.join("|"), onAttentionChange]);
  const shown = paramsExpanded ? keys : compactKeys;
  if (keys.length === 0) return null;
  const labelJa = (k: string) => t(PARAM_LABEL_JA[k] ?? PARAM_LABEL_SHORT_JA[k] ?? "追加設定");
  const shortLabelJa = (k: string) => (PARAM_LABEL_SHORT_JA[k] ? t(PARAM_LABEL_SHORT_JA[k]) : labelJa(k));
  // UNT: value text with its declared unit (e.g. 15秒) so a bare number is never
  // ambiguous in the strip or its dropdown; labeled values (自動/なし...) and
  // keys without a declared unit render as-is.
  const formatValue = (k: string, v: string | number) => {
    const labeled = VALUE_LABEL_JA[String(v)];
    if (labeled) return t(labeled);
    const unit = PARAM_VALUE_UNIT_JA[k];
    return unit ? t(unit, { value: v }) : t(String(v));
  };
  const render = (k: string) => {
    const spec = params[k] as any;
    const saved = (data.parameters as any)?.[k];
    const epSpec = epSpecFor(spec);
    const unavailableWithRefs = hasRefs && spec?.availableWithReferences === false;
    const required =
      !unavailableWithRefs &&
      spec &&
      typeof spec === "object" &&
      (spec.required === true || (hasRefs && spec.requiredWithReferences === true) || epSpec?.required === true);
    const parameterLabel = spec?.label ? t(String(spec.label)) : labelJa(k);
    const title = required ? `${parameterLabel}${t("（必須）")}` : parameterLabel;
    // UNT: strip labels appear only for unit-less parameters (aspect ratio,
    // resolution, ...); unit-carrying values already say what they are (15秒),
    // so a label would duplicate the unit. Themed strip CSS hides labels unless
    // the trigger carries has-field-label (set by OptionMenu when fieldLabel
    // is passed). The required state stays on the full title/outline - the
    // short strip label omits （必須） to keep the strip compact.
    const fieldLabel = PARAM_VALUE_UNIT_JA[k] ? undefined : spec?.label ? parameterLabel : shortLabelJa(k);
    // enumerated: plain array, {values:[...]}, or {options:[...]}
    const allOpts: (string | number)[] | null = Array.isArray(spec)
      ? spec
      : spec && typeof spec === "object"
        ? Array.isArray(spec.values)
          ? spec.values
          : Array.isArray(spec.options)
            ? spec.options
            : null
        : null;
    // Context-gated values (registry-declared valuesWithReferences): with reference
    // images bound the provider accepts only the narrower set - offer exactly those.
    const refGated =
      hasRefs && !!spec && typeof spec === "object" && !Array.isArray(spec) && Array.isArray(spec.valuesWithReferences);
    // VID: per-endpoint values win over refs-gated values when the active mode
    // declares them (e.g. Wan 2.6 video mode offers 5/10s, never 15s). VID v4.1:
    // a DECLARED empty set owns the control too - the key is unsupported in this
    // mode, so offer no values (never fall back to the full list); the clear
    // option / conflict row below is the reset path.
    const epDeclared = !!epSpec && Array.isArray(epSpec.values);
    const opts: (string | number)[] | null = unavailableWithRefs
      ? []
      : epDeclared
        ? (epSpec.values as (string | number)[])
        : refGated
          ? (spec.valuesWithReferences as (string | number)[])
          : allOpts;
    // Inactive aspect is retained for switching back, and projected out by
    // the shared server endpoint builder. Do not show a false conflict/reset.
    if (k === "aspectRatio" && epDeclared && opts?.length === 0) return null;
    if (opts) {
      const def = !Array.isArray(spec) && spec ? spec.default : undefined;
      const hasValue = saved !== undefined || def !== undefined;
      // required enums never offer 自動: the user must make an explicit choice (run is blocked until then)
      const current = String(saved ?? def ?? "");
      // A saved value that is no longer offered (refs bound after choosing it, or a
      // stale value from another model) stays visible as a disabled marker - it is
      // never silently switched to a different value.
      const currentUnavailable = current !== "" && !opts.some((o) => String(o) === current);
      return (
        <OptionMenu
          key={k}
          disabled={data.modelPickerDisabled}
          className="nodrag"
          title={title}
          fieldLabel={fieldLabel}
          value={current}
          onChange={(e) => change(k, e.target.value === "" ? undefined : e.target.value)}
          triggerLabel={
            unavailableWithRefs && currentUnavailable ? `${formatValue(k, current)} · ${t("利用不可")}` : undefined
          }
          menuNote={
            unavailableWithRefs && currentUnavailable ? (
              <>
                <div>
                  {t("このモデルでは参照画像がある場合、{{label}}を設定できません。", { label: parameterLabel })}
                </div>
                <div style={{ marginTop: 6 }}>{t("保存値：{{value}}", { value: formatValue(k, current) })}</div>
              </>
            ) : undefined
          }
          style={undefined}
        >
          {!hasValue && <option value="">{required ? t("未選択") : t("自動")}</option>}
          {opts.map((o) => (
            <option key={String(o)} value={String(o)}>
              {formatValue(k, o)}
            </option>
          ))}
          {currentUnavailable && (
            <option value={current} disabled>
              {unavailableWithRefs
                ? `${t("保存値：{{value}}", { value: formatValue(k, current) })} · ${t("利用不可")}`
                : formatValue(k, current)}
              {unavailableWithRefs
                ? null
                : epDeclared
                  ? t("（現在のモードでは選択不可）")
                  : refGated
                    ? t("（参照画像接続時は選択不可）")
                    : t("（このモデルでは選択不可）")}
            </option>
          )}
          {currentUnavailable && (
            <option value="">
              {unavailableWithRefs
                ? t("{{label}}をクリア", { label: parameterLabel.toLocaleLowerCase() })
                : t("設定を外す（保存値：{{value}}）", { value: formatValue(k, current) })}
            </option>
          )}
        </OptionMenu>
      );
    }

    // numeric: {min, max, default?}; auto sentinel (e.g. duration -1) folds into the control
    // itself - discrete ranges become the shared dropdown with a 自動 option, wide/fine ranges
    // keep a spinnerless number field where empty means 自動 (user DUR follow-up).
    if (spec && typeof spec === "object" && ("min" in spec || (epSpec && "min" in epSpec))) {
      // VID: per-endpoint numeric ranges (e.g. video-mode duration bounds).
      const numSpec = epSpec && "min" in epSpec ? { ...spec, ...epSpec } : spec;
      const hasAuto = typeof numSpec.auto === "number";
      const cur = saved ?? numSpec.default;
      const isAuto = hasAuto && Number(cur) === numSpec.auto;
      const step = typeof numSpec.step === "number" ? numSpec.step : 1;
      const steps = (numSpec.max - numSpec.min) / step;
      if (Number.isInteger(steps) && steps <= 32) {
        const vals: number[] = [];
        for (let v = numSpec.min; v <= numSpec.max + step / 2; v += step) vals.push(Math.round(v * 1000) / 1000);
        return (
          <OptionMenu
            key={k}
            disabled={data.modelPickerDisabled}
            className="nodrag"
            title={title}
            fieldLabel={fieldLabel}
            value={isAuto ? String(numSpec.auto) : cur === undefined ? "" : String(Number(cur))}
            onChange={(e) => change(k, e.target.value === "" ? undefined : Number(e.target.value))}
          >
            {hasAuto && <option value={String(numSpec.auto)}>{t("自動")}</option>}
            {!hasAuto && cur === undefined && <option value="">{t("自動")}</option>}
            {vals.map((v) => (
              <option key={String(v)} value={String(v)}>
                {formatValue(k, v)}
              </option>
            ))}
          </OptionMenu>
        );
      }

      return (
        <span key={k} className="nodrag" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <span style={{ fontSize: 10, color: "var(--muted)" }}>{labelJa(k)}</span>
          <input
            title={title}
            type="number"
            step={numSpec.step}
            disabled={data.modelPickerDisabled}
            className="param-num"
            value={isAuto || cur === undefined ? "" : Number(cur)}
            placeholder={t("自動")}
            onChange={(e) =>
              change(k, e.target.value === "" ? (hasAuto ? numSpec.auto : undefined) : Number(e.target.value))
            }
          />
        </span>
      );
    }

    if (spec?.json)
      return (
        <label
          key={k}
          className="nodrag"
          style={{ display: "inline-flex", flexDirection: "column", gap: 3, fontSize: 10, maxWidth: "100%" }}
        >
          <span>{title}</span>
          <textarea
            className="nodrag"
            aria-label={title}
            title={title}
            disabled={data.modelPickerDisabled}
            value={typeof saved === "string" ? saved : saved === undefined ? "" : JSON.stringify(saved)}
            placeholder="{}"
            onChange={(e) => change(k, e.target.value === "" ? undefined : e.target.value)}
            style={{ width: 220, maxWidth: "100%", minHeight: 56, resize: "vertical", fontSize: 11 }}
          />
        </label>
      );
    if (spec?.type === "number" && !("min" in spec))
      return (
        <label
          key={k}
          className="nodrag"
          style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10 }}
        >
          <span>{title}</span>
          <input
            className="param-num"
            aria-label={title}
            title={title}
            type="number"
            disabled={data.modelPickerDisabled}
            value={saved === undefined ? "" : Number(saved)}
            placeholder={t("自動")}
            onChange={(e) => change(k, e.target.value === "" ? undefined : Number(e.target.value))}
          />
        </label>
      );
    // free-form string: {type:'string', required?}
    if (
      spec &&
      typeof spec === "object" &&
      (spec.type === "string" ||
        typeof spec.default === "string" ||
        (typeof spec.maxChars === "number" && k !== "prompt" && k !== "text"))
    ) {
      return (
        <label
          key={k}
          className="nodrag"
          style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10, maxWidth: "100%" }}
        >
          <span>{title}</span>
          <input
            disabled={data.modelPickerDisabled}
            className="nodrag"
            aria-label={title}
            title={title}
            type="text"
            placeholder={title}
            value={String(saved ?? "")}
            style={{
              width: 110,
              minWidth: 0,
              border: "1px solid var(--line)",
              borderRadius: 7,
              fontSize: 11,
              padding: "3px 6px",
              background: "var(--paper)",
            }}
            onChange={(e) => change(k, e.target.value === "" ? undefined : e.target.value)}
          />
        </label>
      );
    }

    // boolean toggle: {type:'boolean'} or boolean default
    if (
      spec &&
      typeof spec === "object" &&
      (spec.type === "boolean" || spec.type === "bool" || typeof spec.default === "boolean")
    ) {
      const current = Boolean(saved ?? spec.default ?? false);
      return (
        <label
          key={k}
          className="nodrag"
          title={title}
          style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11 }}
        >
          <input
            disabled={data.modelPickerDisabled}
            type="checkbox"
            checked={current}
            onChange={(e) => change(k, e.target.checked)}
          />
          {parameterLabel}
        </label>
      );
    }

    return null;
  };
  // Advanced renderer: enum -> shared dropdown (auto = unset/provider default when
  // the docs declare no default), number -> empty-is-unset input, boolean -> checkbox
  // (defaults-true booleans always send an explicit value; defaults-false send only
  // when checked so unset stays provider-default), string -> text input.
  const renderAdvanced = (s: any) => {
    if (!s) return null;
    const k = s.key as string;
    const advSaved = (normalizedAdvancedParameters(model, data.parameters).advanced ?? {}) as Record<string, unknown>;
    const saved = advSaved[k];
    const advChange = (value: unknown) => {
      if (data.modelPickerDisabled) return;
      const next: Record<string, unknown> = { ...advSaved };
      if (value === undefined || value === "") delete next[k];
      else next[k] = value;
      change("advanced", next);
    };
    const title = t(String(s.label ?? k));
    if (Array.isArray(s.values)) {
      const def = s.default;
      const hasValue = saved !== undefined || def !== undefined;
      const current = saved === undefined ? (def === undefined ? "" : String(def)) : String(saved);
      const currentUnavailable = current !== "" && !s.values.some((o: any) => String(o) === current);
      // VID v4.1: a saved value the resolved mode excludes (endpoint scope or
      // textOnly/editOnly) keeps a working reset right in the control.
      const advModeConflict =
        (hasRefs && !!s.textOnly) ||
        (!hasRefs && !!s.editOnly) ||
        (!!videoEndpoint && Array.isArray(s.endpoints) && !s.endpoints.includes(videoEndpoint));
      return (
        <OptionMenu
          key={`adv:${k}`}
          disabled={data.modelPickerDisabled}
          className="nodrag"
          title={title}
          value={current}
          onChange={(e) => advChange(e.target.value === "" ? undefined : e.target.value)}
        >
          {!hasValue && <option value="">{t("自動")}</option>}
          {s.values.map((o: any) => (
            <option key={String(o)} value={String(o)}>
              {formatValue(String(s.key), o)}
            </option>
          ))}
          {currentUnavailable && (
            <option value={current} disabled>
              {formatValue(String(s.key), current)}
              {t("（このモデルでは選択不可）")}
            </option>
          )}
          {(currentUnavailable || (advModeConflict && current !== "")) && (
            <option value="">
              {t("設定を外す（保存値：{{value}}）", { value: formatValue(String(s.key), current) })}
            </option>
          )}
        </OptionMenu>
      );
    }

    if (s.type === "number") {
      return (
        <span key={`adv:${k}`} className="nodrag" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <span style={{ fontSize: 10, color: "var(--muted)" }}>{title}</span>
          <input
            title={title}
            type="number"
            step={s.step}
            disabled={data.modelPickerDisabled}
            className="param-num"
            value={saved === undefined ? "" : Number(saved)}
            placeholder={t("自動")}
            onChange={(e) => advChange(e.target.value === "" ? undefined : Number(e.target.value))}
          />
        </span>
      );
    }

    if (s.type === "boolean") {
      const current = Boolean(saved ?? s.default ?? false);
      return (
        <label
          key={`adv:${k}`}
          className="nodrag"
          title={title}
          style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11 }}
        >
          <input
            disabled={data.modelPickerDisabled}
            type="checkbox"
            checked={current}
            onChange={(e) =>
              advChange(
                model.kind === "video" || s.default === true ? e.target.checked : e.target.checked ? true : undefined,
              )
            }
          />
          {title}
        </label>
      );
    }

    return (
      <label
        key={`adv:${k}`}
        className="nodrag"
        title={title}
        style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11, maxWidth: "100%" }}
      >
        <span>{title}</span>
        <input
          disabled={data.modelPickerDisabled}
          className="nodrag"
          aria-label={title}
          title={title}
          type="text"
          placeholder={title}
          value={String(saved ?? "")}
          style={{
            width: 110,
            minWidth: 0,
            border: "1px solid var(--line)",
            borderRadius: 7,
            fontSize: 11,
            padding: "3px 6px",
            background: "var(--paper)",
          }}
          onChange={(e) => advChange(e.target.value === "" ? undefined : e.target.value)}
        />
      </label>
    );
  };
  return (
    <>
      <span className="parameter-controls">
        {shown.map((k) => (
          <span
            className="param-control"
            data-param-key={k}
            data-param-invalid={invalidKeys.includes(k) || undefined}
            key={k}
          >
            {k.startsWith("adv:") ? renderAdvanced(advVisible.find((s) => "adv:" + s.key === k)) : render(k)}
          </span>
        ))}
      </span>
      {false && paramsExpanded && paramConflicts.length > 0 && (
        <span className="param-conflicts" style={{ display: "flex", flexDirection: "column", gap: 3, marginTop: 3 }}>
          {paramConflicts.map((c) => (
            <span
              key={c.k}
              className="param-conflict"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontSize: 10,
                color: "var(--warn, #b3261e)",
              }}
            >
              <span>
                {t("{{label}}の保存値「{{value}}」は現在のモードでは使用できません。", {
                  label: c.label,
                  value: String(c.value),
                })}
              </span>
              <button
                type="button"
                disabled={data.modelPickerDisabled}
                className="nodrag param-conflict-clear"
                style={{
                  fontSize: 10,
                  padding: "1px 6px",
                  border: "1px solid var(--line)",
                  borderRadius: 6,
                  background: "var(--paper)",
                  cursor: "pointer",
                }}
                onClick={c.clear}
              >
                {t("設定を外す")}
              </button>
            </span>
          ))}
        </span>
      )}
      {overflows && !hideToggle && (
        <button
          data-param-toggle="true"
          type="button"
          className="nodrag param-toggle"
          aria-expanded={paramsExpanded}
          onClick={() => setParamsExpanded((v) => !v)}
        >
          {paramsExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
          {paramsExpanded ? t("設定を折りたたむ") : t("設定を表示")}
        </button>
      )}
    </>
  );
}

function modelDisabled(model?: ModelInfo): string | null {
  if (!model) return null;
  if (model.accessRestriction === "max_required") return i18n.t("このモデルにはMaxプランが必要です。");
  if (model.executable === false || model.disabledReason) return i18n.t("このモデルは現在利用できません");
  return null;
}

// THM: one ordered input row. A thumbnail that fails to load (expired or
// revoked while the page is open) flips the whole row to the explicit
// unavailable state; the request-order index label is always kept.
type PortInputReorder = {
  dragging: boolean;
  dy: number;
  hint: string;
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
  onLostPointerCapture: (e: ReactPointerEvent<HTMLElement>) => void;
  onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => void;
};

function PortInputItem({
  it,
  index,
  kindFallback,
  openStamp,
  reorder,
  onDisconnect,
  disconnectDisabled,
}: {
  it: {
    edgeId: string;
    label: string;
    url: string | null;
    kind: string | null;
    expiresAt: string | null;
    available: boolean;
  };
  index: number;
  kindFallback: string;
  openStamp: number;
  reorder?: PortInputReorder;
  onDisconnect?: () => void;
  disconnectDisabled?: boolean;
}) {
  const { t } = useTranslation();
  const [broken, setBroken] = useState(false);
  const [expiredNow, setExpiredNow] = useState(false);
  useEffect(() => setBroken(false), [it.url]);
  // One-shot expiry revalidation: a known expiry flips the row unavailable the
  // moment it passes (including while the preview is open) - event-driven, no
  // polling; the key on this component resets the state on identity change.
  // setTimeout overflows past 2^31-1ms (~24.9 days) and normal retention is
  // longer, so a far-future expiry arms in bounded steps and the row only
  // flips once Date.now() has actually reached the expiry.
  useEffect(() => {
    setExpiredNow(false);
    if (!it.expiresAt) return;
    const ts = Date.parse(it.expiresAt);
    if (!Number.isFinite(ts) || ts <= Date.now()) {
      setExpiredNow(true);
      return;
    }

    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      timer = setTimeout(
        () => {
          if (Date.now() >= ts) setExpiredNow(true);
          else arm();
        },
        Math.min(ts - Date.now() + 50, 2147483000),
      );
    };
    arm();
    return () => clearTimeout(timer);
  }, [it.expiresAt, it.edgeId]);
  // Open recheck: the strip is only CSS-hidden while closed and stays mounted,
  // so an expiry that passed while the one-shot timer was throttled (e.g. a
  // background tab) is caught on the actual port open - the port's
  // mouseenter/focus bumps openStamp; still no polling.
  useEffect(() => {
    if (!openStamp || !it.expiresAt) return;
    const ts = Date.parse(it.expiresAt);
    if (Number.isFinite(ts) && Date.now() >= ts) setExpiredNow(true);
  }, [openStamp, it.expiresAt]);
  const unavailable = !it.available || broken || expiredNow || (!it.url && it.kind !== "structured");
  const kind = it.kind ?? kindFallback;
  return (
    <span
      data-port-edge-id={it.edgeId}
      className={`port-inputs-item${unavailable ? " is-unavailable" : ""}${reorder?.dragging ? " is-dragging" : ""}`}
      style={reorder && reorder.dy !== 0 ? { transform: `translateY(${reorder.dy}px)` } : undefined}
      aria-label={
        unavailable ? t("{{label}}の出力を確認できません。接続元を確認してください。", { label: it.label }) : it.label
      }
      title={reorder?.hint}
      tabIndex={reorder ? 0 : undefined}
      onPointerDown={reorder?.onPointerDown}
      onPointerMove={reorder?.onPointerMove}
      onPointerUp={reorder?.onPointerUp}
      onPointerCancel={reorder?.onPointerCancel}
      onLostPointerCapture={reorder?.onLostPointerCapture}
      onKeyDown={reorder?.onKeyDown}
    >
      {reorder && <GripVertical className="port-inputs-grip" size={10} aria-hidden="true" />}
      {unavailable ? (
        <span className="port-inputs-thumb">
          <CircleHelp size={12} />
        </span>
      ) : kind === "image" ? (
        <img className="port-inputs-thumb" src={it.url!} alt="" onError={() => setBroken(true)} />
      ) : (
        <span className="port-inputs-thumb">
          {kind === "audio" ? (
            <Volume2 size={12} />
          ) : kind === "document" || kind === "midi" || kind === "structured" ? (
            <FileTextIcon size={12} />
          ) : (
            <VideoIcon size={12} />
          )}
        </span>
      )}
      <span className="port-inputs-name">{kind === "structured" ? it.label : `${kind}${index + 1}`}</span>
      {onDisconnect && (
        <button
          type="button"
          className="port-inputs-unlink nodrag nopan"
          disabled={disconnectDisabled}
          title={t("この接続を解除")}
          aria-label={t("{{label}}からのこの接続を解除", { label: it.label })}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onDisconnect();
          }}
        >
          <Unlink size={13} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

/** RFO: a port's connected-input preview with drag-to-reorder. The list order
 *  is the persisted incoming-edge order for the role - the exact order the run
 *  payload, prompt @image(n) numbering and composition previews all follow - so
 *  reordering commits a real edge-order graph edit through the editor callback
 *  (undo history + debounced persistence included), never a cosmetic shuffle.
 *  Hover/focus opens as before; a tap on the port pins the list open (touch). */
function PortInputsList({
  nodeId,
  role,
  socketInfo,
  items,
  kindFallback,
  openStamp,
  context,
  disabled,
  pinned,
  onKeepOpen,
}: {
  nodeId: string;
  role: string;
  socketInfo: string;
  items: NonNullable<StudioNodeType["data"]["portInputs"]>[string];
  kindFallback: string;
  openStamp: number;
  context?: string;
  disabled: boolean;
  pinned: boolean;
  onKeepOpen: () => void;
}) {
  const { t } = useTranslation();
  const [liveOrder, setLiveOrder] = useState<string[] | null>(null);
  const [dragDy, setDragDy] = useState(0);
  const dragRef = useRef<{
    pointerId: number;
    edgeId: string;
    from: number;
    over: number;
    startY: number;
    pitch: number;
    screenPitch: number;
    top: number;
    height: number;
    ids: string[];
    order: string[];
  } | null>(null);
  const listRef = useRef<HTMLSpanElement>(null);
  const bridgeRef = useRef<HTMLSpanElement>(null);
  const pendingFocus = useRef<{ removed: string; next?: string } | null>(null);
  const pendingKeyboardView = useRef<{ edgeId: string; order: string[] } | null>(null);
  const baseIds = items.map((i) => i.edgeId);
  const signature = JSON.stringify([context, disabled, baseIds]);
  const basePos = new Map(baseIds.map((id, p) => [id, p]));
  const livePos = new Map((liveOrder ?? baseIds).map((id, p) => [id, p]));
  const reorderable = !disabled && items.length > 1;
  const finishDrag = (commitIt: boolean) => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    setLiveOrder(null);
    setDragDy(0);
    if (commitIt && d.over !== d.from) nodeCallbacks.onReorderPortInputs(nodeId, role, d.order, context);
  };
  usePortInputsPosition(
    listRef,
    bridgeRef,
    () => !!dragRef.current,
    () => finishDrag(false),
  );
  // A graph/context change invalidates the drag snapshot, never rebase a live
  // gesture onto another workflow or a newly added/removed connection.
  useEffect(() => {
    finishDrag(false);
  }, [signature]);
  useEffect(
    () => () => {
      dragRef.current = null;
    },
    [],
  );
  useEffect(() => {
    if (!liveOrder) return;
    const cancel = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finishDrag(false);
      }
    };
    document.addEventListener("keydown", cancel, true);
    return () => document.removeEventListener("keydown", cancel, true);
  }, [!!liveOrder]);
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending || baseIds.includes(pending.removed)) return;
    pendingFocus.current = null;
    const row = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-port-edge-id]") ?? []).find(
      (e) => e.dataset.portEdgeId === pending.next,
    );
    (row?.querySelector<HTMLElement>(".port-inputs-unlink") ?? row ?? listRef.current)?.focus({ preventScroll: true });
  }, [signature]);
  // Keyboard moves preserve row identity, but DOM reordering does not make
  // browsers reveal a focused row. Scroll only this list, never its ancestors.
  useLayoutEffect(() => {
    const pending = pendingKeyboardView.current;
    if (!pending) return;
    pendingKeyboardView.current = null;
    if (disabled || JSON.stringify(baseIds) !== JSON.stringify(pending.order)) return;
    const list = listRef.current;
    const row = Array.from(list?.querySelectorAll<HTMLElement>("[data-port-edge-id]") ?? []).find(
      (e) => e.dataset.portEdgeId === pending.edgeId,
    );
    if (!list || !row || document.activeElement !== row) return;
    const bounds = list.getBoundingClientRect(),
      r = row.getBoundingClientRect();
    const sx = bounds.width / list.offsetWidth,
      sy = bounds.height / list.offsetHeight;
    if (!(sx > 0 && sy > 0)) return;
    const left = bounds.left + list.clientLeft * sx,
      top = bounds.top + list.clientTop * sy;
    const right = left + list.clientWidth * sx,
      bottom = top + list.clientHeight * sy;
    const gutter = 3; // local px for the focused row's outline
    if (r.top - gutter * sy < top) list.scrollTop += (r.top - top) / sy - gutter;
    else if (r.bottom + gutter * sy > bottom) list.scrollTop += (r.bottom - bottom) / sy + gutter;
    if (r.left - gutter * sx < left) list.scrollLeft += (r.left - left) / sx - gutter;
    else if (r.right + gutter * sx > right) list.scrollLeft += (r.right - right) / sx + gutter;
  }, [signature]);
  const moveBy = (edgeId: string, delta: number) => {
    const p = baseIds.indexOf(edgeId),
      q = p + delta;
    if (p < 0 || q < 0 || q >= baseIds.length) return;
    const next = [...baseIds];
    next.splice(q, 0, next.splice(p, 1)[0]);
    pendingKeyboardView.current = { edgeId, order: next };
    nodeCallbacks.onReorderPortInputs(nodeId, role, next, context);
  };
  return (
    <>
      <span
        ref={bridgeRef}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        aria-hidden="true"
        className={`port-inputs-bridge${pinned ? " is-pinned" : ""}${liveOrder ? " is-reordering" : ""}`}
      />
      <span
        ref={listRef}
        tabIndex={-1}
        className={`port-inputs-preview nodrag nopan nowheel${pinned ? " is-pinned" : ""}${liveOrder ? " is-reordering" : ""}`}
        role="group"
        aria-label={socketInfo}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <span className="port-inputs-heading">{socketInfo}</span>
        {liveOrder && dragRef.current && (
          <span
            className="port-inputs-insertion"
            aria-hidden="true"
            style={{
              top: dragRef.current.top + dragRef.current.over * dragRef.current.pitch,
              height: dragRef.current.height,
            }}
          />
        )}
        {!items.length && <span className="port-inputs-empty">{t("接続はありません")}</span>}
        {items.map((it) => {
          const id = it.edgeId,
            d = dragRef.current;
          const dragging = !!liveOrder && d?.edgeId === id;
          const dy =
            liveOrder && d ? (dragging ? dragDy : ((livePos.get(id) ?? 0) - (basePos.get(id) ?? 0)) * d.pitch) : 0;
          return (
            <PortInputItem
              key={id}
              it={it}
              index={basePos.get(id) ?? 0}
              kindFallback={kindFallback}
              openStamp={openStamp}
              disconnectDisabled={disabled || !!liveOrder}
              onDisconnect={() => {
                if (disabled || dragRef.current) return;
                onKeepOpen();
                const index = baseIds.indexOf(id);
                pendingFocus.current = { removed: id, next: baseIds[index + 1] ?? baseIds[index - 1] };
                nodeCallbacks.onDeleteConnection(id, context, { source: it.sourceId, target: nodeId, role });
              }}
              reorder={
                reorderable
                  ? {
                      dragging,
                      dy,
                      hint: t("ドラッグまたは上下キーで並び替え（この順序で生成に使われます）"),
                      onPointerDown: (e) => {
                        if (dragRef.current || (e.pointerType === "mouse" && e.button !== 0)) return;
                        e.stopPropagation();
                        e.preventDefault();
                        const rows = Array.from(
                          listRef.current?.querySelectorAll<HTMLElement>(".port-inputs-item") ?? [],
                        );
                        const row = rows[basePos.get(id) ?? 0];
                        if (!row) return;
                        const pitch = rows.length > 1 ? rows[1].offsetTop - rows[0].offsetTop : row.offsetHeight + 5;
                        const screenPitch =
                          rows.length > 1
                            ? rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top
                            : row.getBoundingClientRect().height + 5;
                        if (pitch <= 0 || screenPitch <= 0) return;
                        onKeepOpen();
                        e.currentTarget.setPointerCapture(e.pointerId);
                        dragRef.current = {
                          pointerId: e.pointerId,
                          edgeId: id,
                          from: basePos.get(id) ?? 0,
                          over: basePos.get(id) ?? 0,
                          startY: e.clientY,
                          pitch,
                          screenPitch,
                          top: rows[0].offsetTop,
                          height: row.offsetHeight,
                          ids: [...baseIds],
                          order: [...baseIds],
                        };
                        setLiveOrder([...baseIds]);
                        setDragDy(0);
                      },
                      onPointerMove: (e) => {
                        const d = dragRef.current;
                        if (!d || e.pointerId !== d.pointerId) return;
                        e.stopPropagation();
                        const dy = e.clientY - d.startY;
                        const over = Math.max(0, Math.min(d.ids.length - 1, d.from + Math.round(dy / d.screenPitch)));
                        d.over = over;
                        d.order = [...d.ids];
                        d.order.splice(over, 0, d.order.splice(d.from, 1)[0]);
                        setLiveOrder(d.order);
                        setDragDy((dy * d.pitch) / d.screenPitch);
                      },
                      onPointerUp: (e) => {
                        if (dragRef.current?.pointerId !== e.pointerId) return;
                        e.stopPropagation();
                        const bounds = listRef.current?.getBoundingClientRect();
                        finishDrag(
                          !!bounds &&
                            e.clientX >= bounds.left &&
                            e.clientX <= bounds.right &&
                            e.clientY >= bounds.top &&
                            e.clientY <= bounds.bottom,
                        );
                      },
                      onPointerCancel: () => finishDrag(false),
                      onLostPointerCapture: () => finishDrag(false),
                      onKeyDown: (e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          finishDrag(false);
                          return;
                        }

                        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (!dragRef.current) moveBy(id, e.key === "ArrowDown" ? 1 : -1);
                      },
                    }
                  : undefined
              }
            />
          );
        })}
      </span>
    </>
  );
}

function ConnectedTextContext({ items }: { items: NonNullable<StudioNodeType["data"]["connectedText"]> }) {
  const { t } = useTranslation();
  // One uniform notice regardless of how many text sources are connected;
  // per-source problems surface as validation on run attempt only.
  return (
    <div
      className="connected-text-context nodrag nopan nowheel"
      role="status"
      title={t("{{label}}からの入力（接続元で編集）", { label: items.map((i) => i.label).join("\u3001") })}
    >
      <div className="connected-text-value">
        <span>{t("プロンプトは接続されたノードから入力されます")}</span>
      </div>
    </div>
  );
}

function LegacyCapabilityRecovery({ id, data, model }: { id: string; data: StudioNodeType["data"]; model: ModelInfo }) {
  const [reviewing, setReviewing] = useState(false);
  return (
    <div className="capability-recovery" data-capability-missing-contract="true">
      <p>
        選択したモデルには対応する新しい設定定義がありません。保存値は保持しています。対応するモデルを選び直すことができます。
      </p>
      <button type="button" disabled={data.modelPickerDisabled} onClick={() => setReviewing(!reviewing)}>
        従来設定への切り替えを確認
      </button>
      {reviewing && (
        <>
          <p>
            このノードの設定を空にして、従来設定へ戻します。プロンプト・接続・出力は消しません。操作は編集履歴から元に戻せます。
          </p>
          <button
            type="button"
            data-capability-reset-legacy="true"
            disabled={data.modelPickerDisabled}
            onClick={() =>
              nodeCallbacks.onParamsChange(
                id,
                Object.fromEntries(Object.keys(data.parameters ?? {}).map((key) => [key, undefined])),
                data.modelPickerContext,
                model.id,
                true,
              )
            }
          >
            設定を空にして従来設定へ戻す
          </button>
          <button type="button" onClick={() => setReviewing(false)}>
            キャンセル
          </button>
        </>
      )}
    </div>
  );
}

/** CFG: the node's configuration strip - model picker, leading parameters and
 *  download stay inline; secondary actions (overflow parameters, save output
 *  to files) collapse into a "..." menu so the bar stays one clean row. */
function NodeConfigStrip({
  id,
  data,
  model,
  models: allModels,
  revealRequest = 0,
  onAttentionChange,
}: {
  id: string;
  data: StudioNodeType["data"];
  model: ModelInfo | undefined;
  models: ModelInfo[];
  revealRequest?: number;
  onAttentionChange?: (attention: boolean) => void;
}) {
  const { t } = useTranslation();
  const models = allModels.filter(
    (m) => modelCreatable(m) && (!modelDisabled(m) || m.accessRestriction === "max_required"),
  );
  // Metadata refresh invalidates action receipts, not the user's open editors.
  const controlScope = (() => {
    try {
      const x = JSON.parse(data.modelPickerContext ?? "");
      return Array.isArray(x) ? JSON.stringify(x.slice(0, 2)) : data.modelPickerContext;
    } catch {
      return data.modelPickerContext;
    }
  })();
  const [paramsExpanded, setParamsExpanded] = useState(false);
  const [paramsOverflow, setParamsOverflow] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const [attention, setAttention] = useState(false);
  useEffect(() => {
    onAttentionChange?.(attention);
  }, [attention, onAttentionChange]);
  useLayoutEffect(() => {
    if (revealRequest) setParamsExpanded(true);
  }, [revealRequest]);
  useLayoutEffect(() => {
    if (!revealRequest || !paramsExpanded) return;
    const first = controlsRef.current?.querySelector<HTMLElement>(
      '[data-param-invalid="true"] button:not(:disabled), [data-param-invalid="true"] input:not(:disabled), .param-conflict-clear:not(:disabled)',
    );
    first?.focus();
  }, [revealRequest, paramsExpanded]);
  // Reserve the actual first control before flex line packing. A model may
  // shorten with an ellipsis; a genuinely narrow track still wraps naturally.
  useLayoutEffect(() => {
    const track = controlsRef.current;
    if (!track) return;
    let live = true;
    let labelWidth = 0;
    const pack = () => {
      if (!live) return;
      const model = track.querySelector<HTMLElement>(":scope>.node-model-select");
      if (!model) return;
      // CFR: the first control beside the model comes from either render path
      // (capability basic grid or legacy parameter controls). The action zone
      // lives outside this wrapping track, so it never joins the line packing.
      // Collapsed capability strips flex the whole basic grid beside the
      // model, so the budget reserves the grid itself; expanded rows reserve
      // only their first control, which shares the model's row.
      const collapsed = track.closest(".anode-strip")?.getAttribute("data-params-expanded") === "false";
      // Collapsed capability strips place the first basic control beside the
      // model (the rest demote into the overflow menu), so the budget reserves
      // that one cell; expanded rows reserve their first control, which shares
      // the model's row.
      const cfgPrimary = collapsed
        ? track.querySelector<HTMLElement>(".capability-compact-controls .cfg-basic-grid>.param-control")
        : null;
      const primary =
        cfgPrimary ??
        track.querySelector<HTMLElement>(
          ".capability-compact-controls .cfg-basic-grid>.param-control,:scope>.parameter-controls>.param-control",
        );
      if (!primary) {
        if (track.style.getPropertyValue("--cfg-model-pack-max")) track.style.removeProperty("--cfg-model-pack-max");
        return;
      }

      const css = getComputedStyle(track),
        gap = parseFloat(css.columnGap) || 0;
      // Capability strips overlay an absolutely positioned download action on
      // the model row; the track's right padding only reserves the "..." menu,
      // so the download's box joins the budget here to keep the model and the
      // primary setting clear of it.
      const dl = track.closest(".anode-strip")?.querySelector<HTMLElement>(":scope>a[download]");
      const dlReserve = dl && getComputedStyle(dl).position === "absolute" ? dl.offsetWidth + 2 : 0;
      const available =
        track.clientWidth - (parseFloat(css.paddingLeft) || 0) - (parseFloat(css.paddingRight) || 0) - dlReserve;
      // The collapsed cell flex-shrinks under pressure, so its rendered width
      // cannot size the budget (circular). Measure its natural max-content
      // width instead: the setting keeps its full label and value text and
      // the model takes the rest.
      let primaryW: number, label: HTMLElement | null;
      if (cfgPrimary) {
        const prevFlex = cfgPrimary.style.flex,
          prevWidth = cfgPrimary.style.width;
        cfgPrimary.style.flex = "none";
        cfgPrimary.style.width = "max-content";
        primaryW = cfgPrimary.offsetWidth;
        cfgPrimary.style.flex = prevFlex;
        cfgPrimary.style.width = prevWidth;
        // The collapsed grid label drops under tight pressure (same designed
        // degradation as the legacy bar), so it joins the hysteresis.
        label = cfgPrimary.querySelector<HTMLElement>(".option-field-label");
      } else {
        primaryW = primary.offsetWidth;
        label = primary.querySelector<HTMLElement>(".option-field-label");
      }

      // The label width joins the budget only while the label is rendered;
      // once tight mode has dropped it, the measured control width is already
      // label-free and subtracting again would over-widen the model and
      // strand the control on a wrapped row.
      const labelVisible = !!(label && label.offsetWidth > 0);
      if (labelVisible && label) labelWidth = label.offsetWidth;
      let budget = Math.floor(available - primaryW - gap - 1);
      // Degradation as the bar narrows: the model name truncates first (a
      // ~48px floor), then the setting label drops - its value, unit and
      // chevron always stay. Hysteresis keeps the label from flickering. A
      // trailing re-measure lets the budget converge on the post-toggle
      // layout instead of sticking on the pre-toggle one.
      if (track.dataset.barTight !== "true" && budget < 120) {
        track.dataset.barTight = "true";
        budget = Math.floor(available - (primaryW - (labelVisible ? labelWidth : 0)) - gap - 1);
        requestAnimationFrame(() => {
          if (live) pack();
        });
      } else if (track.dataset.barTight === "true") {
        const restored = Math.floor(available - (primaryW + (labelVisible ? 0 : labelWidth)) - gap - 1);
        if (restored >= 160) {
          track.dataset.barTight = "false";
          budget = restored;
          requestAnimationFrame(() => {
            if (live) pack();
          });
        }
      }

      const next = `${Math.max(budget, 48)}px`;
      if (track.style.getPropertyValue("--cfg-model-pack-max") !== next)
        track.style.setProperty("--cfg-model-pack-max", next);
    };
    pack();
    const resize = new ResizeObserver(pack);
    resize.observe(track);
    const mutation = new MutationObserver(pack);
    mutation.observe(track, { childList: true, subtree: true, characterData: true });
    document.fonts.addEventListener("loadingdone", pack);
    void document.fonts.ready.then(pack);
    return () => {
      live = false;
      resize.disconnect();
      mutation.disconnect();
      document.fonts.removeEventListener("loadingdone", pack);
    };
  });
  // Separators belong only between segments on the same rendered flex row.
  // Measure actual rows, not viewport breakpoints: nodes can be resized and
  // transformed independently of the viewport, including at canvas zoom < 1.
  useLayoutEffect(() => {
    const track = controlsRef.current;
    if (!track) return;
    const getSegments = () =>
      Array.from(
        track.querySelectorAll<HTMLElement>(
          ":scope > .option-trigger, :scope > .parameter-controls > .param-control, :scope > .capability-compact-controls .cfg-basic-grid > .param-control, :scope > .capability-compact-controls > .cfg-advanced-section",
        ),
      );
    const markRows = () => {
      let rowTop: number | undefined;
      let rowIndex = -1;
      for (const segment of getSegments()) {
        const top = segment.getBoundingClientRect().top;
        const offrow = !paramsExpanded && top - track.getBoundingClientRect().top > 30;
        segment.inert = offrow;
        segment.style.visibility = offrow ? "hidden" : "";
        const startsRow = rowTop === undefined || Math.abs(top - rowTop) > 0.5;
        if (startsRow) {
          rowIndex += 1;
          rowTop = top;
        }

        segment.dataset.barRowStart = String(startsRow);
        segment.dataset.barRow = String(rowIndex);
      }
    };
    const modelTrigger = track.querySelector<HTMLElement>(".node-model-select");
    if (modelTrigger && model) {
      modelTrigger.setAttribute("aria-label", `${t("モデル")}: ${t(model.label)}`);
      modelTrigger.title = t(model.label);
    }

    markRows();
    const ro = new ResizeObserver(markRows);
    ro.observe(track);
    getSegments().forEach((segment) => ro.observe(segment));
    const mo = new MutationObserver(() => {
      getSegments().forEach((segment) => ro.observe(segment));
      markRows();
    });
    mo.observe(track, { childList: true, subtree: true });
    document.fonts.addEventListener("loadingdone", markRows);
    return () => {
      ro.disconnect();
      mo.disconnect();
      document.fonts.removeEventListener("loadingdone", markRows);
    };
  });
  // Download is a secondary action in compact mode.
  const contract = model?.capabilities?.contract;
  const replacement = contract && !("execution" in contract && contract.execution === "constraints");
  const inventory = replacement
    ? capabilityControlInventory(model?.parameters ?? {}, contract, data.parameters)
    : undefined;
  const extraSettings = inventory?.hasAdditionalControls ?? false;
  const explicit = hasExplicitCapabilityConfiguration(data.parameters);
  const overflow =
    paramsOverflow ||
    extraSettings ||
    !!(
      explicit &&
      inventory &&
      inventory.controls.length >
        (inventory.controls.some((c) =>
          ["aspectRatio", "aspect", "resolution", "size", "duration"].includes(c.legacyKey),
        )
          ? 1
          : 0)
    );
  const secondaryDemoted = !!data.outputUrl && !paramsExpanded;
  return (
    <div className={`anode-strip ${replacement ? "cfg-capability-config" : ""}`} data-params-expanded={paramsExpanded}>
      <div className="anode-strip-controls" ref={controlsRef}>
        {models.length === 0 && model && (
          <span
            className="node-model-select"
            title={t(model.label)}
            style={{ display: "flex", alignItems: "center", minWidth: 0, overflow: "hidden", whiteSpace: "nowrap" }}
          >
            <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {t(model.label)}
            </span>
          </span>
        )}
        {models.length > 0 &&
          (() => {
            // IMG: registry-declared maker/makerGroup drives a two-level picker (company
            // -> models; Alibaba splits into Wan/Qwen/Tongyi subfamily groups). Models
            // without maker metadata keep the original flat menu. Unavailable models
            // are omitted, with no internal qualification notes exposed.
            const groupedAll = models.every((m) => typeof (m as any).maker === "string" && (m as any).maker);
            if (!groupedAll) {
              return (
                <OptionMenu
                  key={data.modelPickerContext}
                  title={t("モデル")}
                  className="node-model-select"
                  value={data.modelId ?? ""}
                  selectedLabel={model?.label ? t(model.label) : undefined}
                  disabled={data.modelPickerDisabled}
                  onChange={(e) => nodeCallbacks.onModelChange(id, e.target.value, data.modelPickerContext ?? "")}
                >
                  {models.map((m) => (
                    <option key={m.id} value={m.id} disabled={!!modelDisabled(m)}>
                      {t(m.label)}
                      {m.accessRestriction === "max_required" ? " (Max)" : ""}
                    </option>
                  ))}
                </OptionMenu>
              );
            }

            const groups: {
              label: string;
              items: { value: string; label: string; disabled: boolean; note?: string; locked?: boolean }[];
            }[] = [];
            for (const m of models) {
              const gLabel = (m as any).makerGroup
                ? `${(m as any).maker}・${(m as any).makerGroup}`
                : String((m as any).maker);
              let g = groups.find((x) => x.label === gLabel);
              if (!g) {
                g = { label: gLabel, items: [] };
                groups.push(g);
              }

              g.items.push({
                value: m.id,
                label: t(m.label),
                disabled: !!modelDisabled(m),
                ...(m.accessRestriction === "max_required" ? { note: t("Maxプラン限定"), locked: true } : {}),
              });
            }

            return (
              <GroupedOptionMenu
                key={data.modelPickerContext}
                title={t("モデル")}
                className="node-model-select"
                value={data.modelId ?? ""}
                selectedLabel={model?.label ? t(model.label) : undefined}
                disabled={data.modelPickerDisabled}
                onChange={(e) => nodeCallbacks.onModelChange(id, e.target.value, data.modelPickerContext ?? "")}
                groups={groups}
              />
            );
          })()}
        {model && !replacement && explicit ? (
          <LegacyCapabilityRecovery id={id} data={data} model={model} />
        ) : (
          model &&
          !replacement &&
          !explicit && (
            <ParamControls
              key={`${controlScope}:${data.modelId}`}
              id={id}
              model={model}
              data={data}
              expanded={paramsExpanded}
              onExpandedChange={setParamsExpanded}
              hideToggle
              onAttentionChange={setAttention}
              onOverflowChange={setParamsOverflow}
            />
          )
        )}
        {model && replacement && contract && data.capabilityContext && (
          <CapabilityCompactControls
            connectedInputs={data.portInputs}
            onDisconnect={(edgeId, sourceId, role) =>
              nodeCallbacks.onDeleteConnection(edgeId, data.modelPickerContext, { source: sourceId, target: id, role })
            }
            key={`${controlScope}:${data.modelId}`}
            contract={contract}
            legacyParameters={model.parameters ?? {}}
            parameters={data.parameters ?? {}}
            context={data.capabilityContext}
            issues={data.capabilityIssues ?? []}
            choices={data.capabilityChoices ?? []}
            disabled={data.modelPickerDisabled}
            expanded={paramsExpanded}
            reveal={revealRequest}
            onAttentionChange={setAttention}
            onChange={(next) => nodeCallbacks.onParamsChange(id, next, data.modelPickerContext, model.id, true)}
          />
        )}
      </div>
      {/* VIS: secondary actions are subordinate to required settings - when
          the download is what crowds a required control out of the row, it
          leaves the row for the "..." menu instead.
          CFR: the action zone sits outside the wrapping controls track as a
          strip-level sibling, pinned to the right of the first row, so it can
          never wrap onto a second row at any width. */}
      {data.outputUrl && !secondaryDemoted && (
        <MediaDownload
          className="icon-btn nodrag"
          url={data.outputUrl}
          downloadUrl={data.outputDownloadUrl}
          title={t("ダウンロード")}
          aria-label={t("出力をダウンロード")}
        >
          <Download size={14} />
        </MediaDownload>
      )}
      {(overflow || secondaryDemoted) && (
        <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenu.Trigger asChild>
            <button
              ref={moreRef}
              className="icon-btn nodrag anode-strip-more"
              title={attention ? `${t("その他の操作")} - ${t("要確認")}` : t("その他の操作")}
              aria-label={attention ? `${t("その他の操作")} - ${t("要確認")}` : t("その他の操作")}
              data-attention={attention || undefined}
              aria-expanded={paramsExpanded}
            >
              <MoreHorizontal size={14} />
            </button>
          </DropdownMenu.Trigger>
          {menuOpen && <MenuVeil anchor={moreRef} />}
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              className="option-menu nodrag nopan nowheel"
              side="top"
              align="end"
              sideOffset={6}
              collisionPadding={12}
              style={{ minWidth: 200, fontSize: 12 }}
            >
              {data.outputUrl && secondaryDemoted && (
                <DropdownMenu.Item asChild>
                  <MediaDownload className="option-item" url={data.outputUrl} downloadUrl={data.outputDownloadUrl}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <Download size={13} />
                      {t("出力をダウンロード")}
                    </span>
                  </MediaDownload>
                </DropdownMenu.Item>
              )}
              {overflow && (
                <DropdownMenu.Item
                  className="option-item"
                  onSelect={() => {
                    setMenuOpen(false);
                    setParamsExpanded((v) => !v);
                  }}
                >
                  {paramsExpanded ? t("設定を折りたたむ") : t("設定を表示")}
                </DropdownMenu.Item>
              )}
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
  const selectedMediaRun = (data.outputRun === undefined ? data.run : data.outputRun) as Run | undefined;
  const selectedMedia =
    selectedMediaRun?.output?.capabilityVersion === 2
      ? resolveSelectedAsset(selectedMediaRun, data.selectedAssetId, data.kind)
      : undefined;
  const displayMedia = selectedMedia?.status === "ok" ? selectedMedia.asset.kind : def.media;
  // Canonical permanent rejection of the shown output (any run version, v2 or not). Recoverable unverified/unavailable is not this.
  const rejectedSelection =
    data.kind !== "upload" ? resolveSelectedAsset(selectedMediaRun, data.selectedAssetId, data.kind) : undefined;
  const selectedRejected = rejectedSelection?.status === "ok" && isPermanentlyRejectedMedia(rejectedSelection.asset);
  const [menuOpen, setMenuOpen] = useState(false);
  const [rename, setRename] = useState<{ value: string; context?: string } | null>(null);
  // PRV (todo-01M6Z02PXE3XT97GHTWBBCF86A): large media preview. Opens only from a
  // press that never moved past the drag threshold, so grabbing the media to drag
  // the node never pops the modal; every opener sits off the drag-exempt classes
  // where the media itself is the drag surface.
  const [mediaPreview, setMediaPreview] = useState<MediaPreviewTarget | null>(null);
  const pressAt = useRef<{ x: number; y: number } | null>(null);
  const notePress = (e: { clientX: number; clientY: number }) => {
    pressAt.current = { x: e.clientX, y: e.clientY };
  };
  const plainClick = (e: { clientX: number; clientY: number }) => {
    const p = pressAt.current;
    pressAt.current = null;
    return !p || Math.hypot(e.clientX - p.x, e.clientY - p.y) <= 6;
  };
  const mediaIdentity = JSON.stringify([
    data.modelPickerContext,
    id,
    data.outputRun?.id ?? data.run?.id,
    (data as any).selectedAssetId ?? null,
    data.outputUrl,
  ]);
  const [readyMediaIdentity, setReadyMediaIdentity] = useState<string | null>(null);
  const previewNeedsReadiness =
    data.kind !== "upload" && !selectedRejected && (displayMedia === "image" || displayMedia === "video");
  const mediaIsReady = !previewNeedsReadiness || readyMediaIdentity === mediaIdentity;
  const presentedRef = useVisibleHistoryReceipt(
    historySeenKey(data.modelPickerContext, id),
    data.outputRun?.id ?? data.run?.id ?? null,
    previewNeedsReadiness &&
      mediaIsReady &&
      !data.runBusy &&
      data.run?.status !== "queued" &&
      data.run?.status !== "running",
  );
  const openMediaPreview = (kind: "image" | "video" | "audio") => {
    if (!data.outputUrl || !mediaIsReady || selectedRejected) return;
    const target: MediaPreviewTarget = {
      kind,
      url: data.outputUrl,
      downloadUrl: data.outputDownloadUrl,
      label: nodeDisplayLabel(data.displayLabel ?? data.label, model?.label, def.label),
    };
    // ANN (ADS-91): image clicks open the annotation editor directly; it needs
    // the owning workflow/node and the currently displayed source asset.
    if (kind === "image") {
      const wfId = (() => {
        try {
          const v = JSON.parse(data.modelPickerContext ?? "");
          return Array.isArray(v) && typeof v[1] === "string" ? (v[1] as string) : null;
        } catch {
          return null;
        }
      })();
      const shownRun = (data.outputRun ?? data.run) as Run | null | undefined;
      const selAssetId =
        typeof (data as { selectedAssetId?: unknown }).selectedAssetId === "string"
          ? (data as { selectedAssetId?: string }).selectedAssetId
          : null;
      const srcAsset = data.kind === "upload" ? data.assetId : (selAssetId ?? shownRun?.output?.assets?.[0]?.id);
      const shownRunId = data.kind === "upload" ? null : (shownRun?.id ?? null);
      if (wfId && typeof srcAsset === "string" && (data.kind === "upload" || shownRunId))
        target.annotate = {
          workflowId: wfId,
          nodeId: id,
          sourceAssetId: srcAsset,
          expectedRunId: shownRunId ?? undefined,
          isUpload: data.kind === "upload",
          context: data.modelPickerContext,
        };
    }

    setMediaPreview(target);
  };
  const mediaExpandBtn = (kind: "image" | "video" | "audio", inline = false) => (
    <button
      type="button"
      className={`media-expand nodrag${inline ? " media-expand-inline" : ""}`}
      aria-label={t("大きなプレビュー")}
      title={t("大きなプレビュー")}
      disabled={!mediaIsReady || selectedRejected}
      onPointerDown={notePress}
      onClick={(e) => {
        e.stopPropagation();
        if (plainClick(e)) openMediaPreview(kind);
      }}
    >
      <Maximize2 size={12} />
    </button>
  );
  const imgPreviewProps = {
    "data-preview-open": "",
    role: "button",
    tabIndex: 0,
    "aria-label": t("大きなプレビュー"),
    onPointerDown: notePress,
    onClick: (e: { clientX: number; clientY: number }) => {
      if (plainClick(e)) openMediaPreview("image");
    },
    onKeyDown: (e: { key: string; preventDefault: () => void; stopPropagation: () => void }) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        openMediaPreview("image");
      }
    },
  } as const;
  useEffect(() => {
    setRename(null);
  }, [data.modelPickerContext, data.modelPickerDisabled]);
  const startRename = () => {
    if (!data.modelPickerDisabled) setRename({ value: data.label ?? def.label, context: data.modelPickerContext });
  };
  const finishRename = () => {
    if (rename && rename.context === data.modelPickerContext && !data.modelPickerDisabled) {
      const value = rename.value.trim();
      if (value && value !== data.label) nodeCallbacks.onRename(id, value, rename.context);
    }

    setRename(null);
  };

  const [scopeInfo, setScopeInfo] = useState<{ from: ScopeDisplay; till: ScopeDisplay }>({
    from: { status: "loading" },
    till: { status: "loading" },
  });
  const [hoverCost, setHoverCost] = useState<DisplayQuote | null>(null);
  const [quoteClock, setQuoteClock] = useState(Date.now);
  // Run-block reasons (missing settings / unconnected required inputs) appear
  // only after the user actually tries to run; a fresh node is not an error.
  const [runAttempted, setRunAttempted] = useState(false);
  const [settingsRevealRequest, setSettingsRevealRequest] = useState(0);
  const [, setConfigNeedsAttention] = useState(false);
  // THM: bumped when any role port is actually opened (mouseenter/focus) so
  // mounted-but-hidden preview rows re-check expiry without polling.
  const [portOpenStamp, setPortOpenStamp] = useState(0);
  // RFO: a tap on a port pins its input list open (touch has no hover); an
  // outside tap or Escape closes it again.
  const [pinnedPort, setPinnedPort] = useState<string | null>(null);
  const portTapRef = useRef<{ x: number; y: number; t: number } | null>(null);
  useEffect(() => {
    if (!pinnedPort) return;
    const onDocDown = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el?.closest?.(".port-inputs-preview") && !el?.closest?.(".role-port")) setPinnedPort(null);
    };
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPinnedPort(null);
    };
    document.addEventListener("pointerdown", onDocDown, true);
    document.addEventListener("keydown", onDocKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDocDown, true);
      document.removeEventListener("keydown", onDocKey, true);
    };
  }, [pinnedPort]);
  useEffect(() => {
    const times = [
      hoverCost?.until,
      ...Object.values(scopeInfo).flatMap((s) => (s.status === "ready" ? [s.info.until] : [])),
    ].filter((n): n is number => typeof n === "number" && n > Date.now());
    if (!times.length) return;
    const timer = setTimeout(() => setQuoteClock(Date.now()), Math.max(1, Math.min(...times) - Date.now() + 1));
    return () => clearTimeout(timer);
  }, [hoverCost, scopeInfo, quoteClock]);
  // any edit invalidates the displayed estimate; the next hover re-quotes
  const editSig = `${data.modelId}|${data.prompt}|${JSON.stringify(data.parameters ?? {})}|${data.quoteDisplayContext ?? ""}|${(data as any).selectedAssetId ?? ""}`;
  const shownOutputRun = ((data as any).outputRun === undefined ? data.run : (data as any).outputRun) as
    Run | null | undefined;
  const typedOnlyTerminal =
    shownOutputRun?.status === "succeeded" &&
    runTypedResults(shownOutputRun).length > 0 &&
    !shownOutputRun.output?.assets?.length &&
    !data.outputUrl;
  const outputAssets: any[] =
    shownOutputRun?.status === "succeeded" && Array.isArray(shownOutputRun.output?.assets)
      ? shownOutputRun.output!.assets!
      : [];
  const selectedAssetPin =
    typeof (data as any).selectedAssetId === "string" ? ((data as any).selectedAssetId as string) : undefined;
  // VID: reserve identical preview geometry for the empty/generating states so
  // the node stops changing height between states. Aspect priority: the
  // selected output's verified actual dimensions when one is retained (the
  // with-video state shows exactly that output, so the reserve matches what
  // is actually displayed - changing parameters never discards it), then the
  // configured aspect-ratio setting (concrete W:H only) for a first run, else
  // 16:9 - the historical empty geometry. Non-numeric values
  // ("adaptive"/"auto") and missing metadata fall through; no ratio is
  // invented per model.
  const configuredAspect = parseAspectValue((data.parameters as any)?.aspectRatio ?? (data.parameters as any)?.aspect);
  // VID recovery: stable identity of the shown output (asset id, else the
  // run id) so the player can tell a re-sign of the SAME output (heal
  // landing / re-signed URL) from a different output taking the node.
  const selectedOutputAssetId = (() => {
    const r = resolveSelectedAsset(shownOutputRun, selectedAssetPin, data.kind);
    if (r.status === "ok" && r.asset) return String((r.asset as any).id ?? "");
    return shownOutputRun?.id ? `run:${shownOutputRun.id}` : null;
  })();
  const selectedOutputAspect = (() => {
    const r = resolveSelectedAsset(shownOutputRun, selectedAssetPin, data.kind);
    const meta = r.status === "ok" ? (r.asset as any)?.mediaMetadata : null;
    return meta &&
      meta.status === "verified" &&
      Number.isFinite(meta.width) &&
      Number.isFinite(meta.height) &&
      meta.width > 0 &&
      meta.height > 0
      ? { w: meta.width as number, h: meta.height as number }
      : null;
  })();
  const previewAspectVars =
    displayMedia === "video"
      ? ({
          "--vid-pv-w": String((selectedOutputAspect ?? configuredAspect ?? { w: 16, h: 9 }).w),
          "--vid-pv-h": String((selectedOutputAspect ?? configuredAspect ?? { w: 16, h: 9 }).h),
        } as CSSProperties)
      : undefined;
  const costEpoch = useRef(0);
  useEffect(() => {
    costEpoch.current++;
    setHoverCost(null);
    return () => {
      costEpoch.current++;
    };
  }, [editSig]);

  const nodeElement = useRef<HTMLDivElement>(null);
  const updateInternals = useUpdateNodeInternals();
  // History and media arrive after run data. Measure actual layout changes,
  // not only port props, so connected edges follow sockets when a strip opens.
  useLayoutEffect(() => {
    const element = nodeElement.current;
    if (!element) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => updateInternals(id));
    };
    const resize = new ResizeObserver(measure);
    const observe = () => {
      resize.observe(element);
      for (const child of Array.from(element.children)) resize.observe(child);
      measure();
    };
    const mutation = new MutationObserver(observe);
    mutation.observe(element, { childList: true, subtree: true });
    observe();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
    };
  }, [id, updateInternals]);
  const portSig = JSON.stringify([
    data.portCaps,
    data.portOutput,
    data.invalidTargetHandles,
    data.invalidSourceHandles,
    data.portBoundRoles,
    data.parameters,
    data.outputRun,
    data.run,
    data.namedSourceHandles,
  ]);
  useEffect(() => {
    updateInternals(id);
  }, [id, portSig, updateInternals]);

  const models = nodeCallbacks.models.filter((m) => m.kind === data.kind);
  const model = models.find((m) => m.id === data.modelId);
  const v2Active = hasExplicitCapabilityConfiguration(data.parameters);
  const firstCapabilityError = data.capabilityIssues?.find(capabilityIssueNeedsAttention);
  const firstCapabilityPath = /^\/?(roles|settings)[./]([^./]+)/.exec(
    firstCapabilityError?.path || firstCapabilityError?.paths?.[0] || "",
  );
  const capabilityAttentionLabel =
    firstCapabilityPath?.[1] === "roles"
      ? model?.capabilities?.contract?.roles.find((r) => r.role === firstCapabilityPath[2])?.label
      : firstCapabilityPath?.[1] === "settings"
        ? model?.capabilities?.contract?.settings.find((s) => s.key === firstCapabilityPath[2])?.label
        : undefined;
  const status = statusOf(data.run);
  const busy =
    data.runBusy === true ||
    nodeCallbacks.busyNodes.has(id) ||
    data.run?.status === "queued" ||
    data.run?.status === "running";
  const runnable = nodeCallbacks.isExecutable(data.kind);
  // OPT: while busy, show the running overlay even over a previous terminal
  // run - the overlay keeps that output visible (blurred, labelled 前の結果).
  const generationStatus =
    data.run?.status === "queued" ? "queued" : data.run?.status === "running" ? "running" : busy ? "running" : null;

  const showCost = () => {
    if (busy) return;
    const epoch = costEpoch.current;
    nodeCallbacks.quoteNode(id).then((c) => {
      if (epoch === costEpoch.current) setHoverCost(c);
    });
  };
  const openMenu = (next: boolean) => {
    costEpoch.current++;
    setHoverCost(null);
    setMenuOpen(next);
  };
  useEffect(() => {
    if (!menuOpen) return;
    let live = true;
    setScopeInfo({ from: { status: "loading" }, till: { status: "loading" } });
    for (const scope of ["from", "till"] as const)
      nodeCallbacks.quoteScope(id, scope).then(
        (info) => {
          if (live)
            setScopeInfo((s) => ({ ...s, [scope]: info ? { status: "ready", info } : { status: "unavailable" } }));
        },
        () => {
          if (live) setScopeInfo((s) => ({ ...s, [scope]: { status: "unavailable" } }));
        },
      );
    return () => {
      live = false;
    };
  }, [menuOpen, id, data.quoteDisplayContext]);
  // scope count is graph-derived and always shown; only the credit total waits on quotes.
  const scopeDetail = (scope: "from" | "till") => {
    const count = nodeCallbacks.scopeCount(id, scope);
    const result = scopeInfo[scope];
    return result.status === "ready" && result.info.until > Date.now()
      ? t("{{count}} ノード", { count: result.info.count })
      : t("{{count}} ノード", { count });
  };

  const Icon = def.icon;
  const PortIcon = (type: string | null | undefined) =>
    ({
      image: ImageIcon,
      video: VideoIcon,
      audio: AudioLines,
      text: TextIcon,
      document: FileTextIcon,
      midi: FileTextIcon,
      structured: FileTextIcon,
    })[type ?? ""] ?? CircleHelp;
  const OutIcon = PortIcon(data.portOutput);
  const namedPorts = namedOutputPorts({ id, data } as any, nodeCallbacks.models);
  const roles = (data.portCaps?.inputs ?? []).filter(
    (r) => !v2Active || r.enabled !== false || (data.portCounts?.[r.role] ?? 0) > 0,
  );

  const renderRun = () =>
    runnable ? (
      <DropdownMenu.Root open={menuOpen} onOpenChange={openMenu}>
        <div className={`anode-run nodrag${busy ? " is-busy" : ""}`}>
          {data.composeNotice && (
            // separate ENABLED recheck next to the disabled Run: retries a FRESH quote;
            // a successful quote clears the notice and Run returns without reload. No ETA promises.
            <button className="run-recheck" onClick={() => nodeCallbacks.quoteNode(id, { fresh: true })}>
              {t("再確認")}
            </button>
          )}
          {!!shownOutputRun?.resultActions?.length && !generationStatus && (
            <span className="nodrag nopan" style={{ display: "inline-flex", gap: 4, marginRight: 6 }}>
              {shownOutputRun.resultActions.map((action) => {
                const asset = outputAssets.find((a) => a.kind === "video");
                return (
                  <button
                    type="button"
                    className="btn btn-sm"
                    key={action.id}
                    disabled={!asset || !!data.modelPickerDisabled}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (asset)
                        nodeCallbacks.onResultAction(
                          id,
                          action.id,
                          shownOutputRun.id,
                          asset.id,
                          data.modelPickerContext,
                        );
                    }}
                  >
                    {t(action.label)}
                  </button>
                );
              })}
            </span>
          )}
          <button
            className="run-btn"
            aria-label={busy ? (data.run?.status === "queued" ? t("実行（待機中）") : t("実行（生成中）")) : undefined}
            disabled={!!data.run?.composePaused || busy || !!modelDisabled(model) || !!data.composeNotice}
            onClick={() => {
              if (
                data.capabilityIssues?.some(
                  (issue) => issue.severity === "unverified" && capabilityIssueNeedsAttention(issue),
                )
              ) {
                setSettingsRevealRequest((v) => v + 1);
              }

              if (data.portErrors?.length) {
                setRunAttempted(true);
                setSettingsRevealRequest((v) => v + 1);
                return;
              }

              nodeCallbacks.onRun(id, "one");
            }}
            onMouseEnter={showCost}
            title={
              data.composeNotice ??
              modelDisabled(model) ??
              (hoverCost !== null && hoverCost.until > Date.now()
                ? hoverCost.allowance
                  ? hoverCost.allowance.positiveBalanceRequired
                    ? t("無料画像生成にはプラスのクレジット残高が必要です。")
                    : t("無料枠 {{free}} 枚 / 通常 {{paid}} 枚（開始時に確定）", {
                        free: hoverCost.allowance.freeImages,
                        paid: hoverCost.allowance.paidImages,
                      })
                  : hoverCost?.usageBased
                    ? t("この実行は従量課金です（実測使用量で確定・請求）")
                    : t("この実行には {{credits}} クレジットかかります（見積もり）", { credits: hoverCost?.credits })
                : undefined)
            }
          >
            {data.run?.composePaused ? (
              t("停止中")
            ) : busy ? (
              <span className="run-loading">
                <span className="run-spinner" aria-hidden="true" />
                {data.run?.status === "queued" ? t("待機中") : t("生成中")}
              </span>
            ) : modelDisabled(model) ? (
              model?.accessRestriction === "max_required" ? (
                t("Maxプラン限定")
              ) : (
                t("このモデルは現在利用できません")
              )
            ) : hoverCost !== null && hoverCost.until > Date.now() ? (
              hoverCost.allowance?.freeImages ? (
                <span className="run-cost-label">
                  {t("実行")}
                  <span className="run-cost">
                    {t("無料枠 {{count}} 枚", { count: hoverCost.allowance.freeImages })}
                    {hoverCost.allowance.paidImages > 0 ? ` + ${t("通常")} ${hoverCost.allowance.paidImages}` : ""}
                  </span>
                </span>
              ) : hoverCost?.usageBased ? (
                t("実行")
              ) : (
                <span className="run-cost-label">
                  {t("実行")}
                  <span className="run-cost">
                    <Sparkles size={11} strokeWidth={2.25} aria-hidden="true" />
                    {hoverCost?.credits}
                  </span>
                </span>
              )
            ) : (
              t("実行")
            )}
          </button>
          <DropdownMenu.Trigger asChild>
            <button
              className="run-caret"
              aria-label={t("{{label}}の実行方法", { label: nodeDisplayLabel(data.label, model?.label, def.label) })}
              disabled={busy || !!data.run?.composePaused}
            >
              <ChevronDown size={12} />
            </button>
          </DropdownMenu.Trigger>
        </div>
        {menuOpen && createPortal(<div className="popup-veil popup-veil--menu" aria-hidden="true" />, document.body)}
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className="option-menu nodrag nopan nowheel"
            side="bottom"
            align="end"
            sideOffset={6}
            collisionPadding={12}
            onKeyDown={(e) => e.stopPropagation()}
            style={{
              minWidth: 260,
              maxWidth: "calc(100vw - 24px)",
              fontSize: 12,
              maxHeight: "calc(100vh - 24px)",
              overflowY: "auto",
            }}
          >
            {(
              [
                ["one", t("このノードだけ実行"), t("{{count}} ノード", { count: 1 })],
                ["from", t("ここから実行"), scopeDetail("from")],
                ["till", t("ここまで実行"), scopeDetail("till")],
              ] as const
            ).map(([scope, label, detail]) => (
              <DropdownMenu.Item
                className="option-item"
                key={scope}
                onSelect={() => {
                  setMenuOpen(false);
                  nodeCallbacks.onRun(id, scope);
                }}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-start",
                  textAlign: "left",
                  gap: 3,
                  minHeight: 52,
                  padding: "10px 12px",
                  borderRadius: 5,
                  cursor: "pointer",
                  outlineOffset: -2,
                }}
              >
                <span style={{ fontWeight: 600 }}>{label}</span>
                <small className="run-scope-quote" style={{ fontSize: 11, color: "var(--muted)" }}>
                  {detail}
                </small>
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    ) : null;

  return (
    <div
      ref={nodeElement}
      className={`anode${selected ? " selected" : ""}${def.wide ? " wide" : ""} kind-${def.kind}${busy ? " is-generating" : ""}`}
    >
      <div className="anode-label">
        <Icon size={12} />
        {rename ? (
          <input
            className="node-rename nodrag nopan"
            autoFocus
            maxLength={200}
            aria-label={t("{{label}}の名前", { label: def.label })}
            value={rename.value}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setRename({ ...rename, value: e.target.value })}
            onBlur={finishRename}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                finishRename();
              }

              if (e.key === "Escape") {
                e.preventDefault();
                setRename(null);
              }
            }}
          />
        ) : (
          <span
            className="renameable-node-title nopan"
            data-rename-hint={t("ダブルクリックで名前を変更")}
            tabIndex={0}
            role="button"
            aria-label={t("{{label}} の名前を変更", {
              label: nodeDisplayLabel(data.displayLabel ?? data.label, model?.label, def.label),
            })}
            onDoubleClick={(e) => {
              e.stopPropagation();
              startRename();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "F2") {
                e.preventDefault();
                e.stopPropagation();
                startRename();
              }
            }}
          >
            {nodeDisplayLabel(data.displayLabel ?? data.label, model?.label, def.label)}
          </span>
        )}
        {data.kind === "upload" && data.uploadResolved && (
          <button
            aria-label={t("ファイルを変更")}
            title={t("ファイルを変更")}
            className="asset-replace nodrag"
            disabled={!!data.uploadBusy || data.modelPickerDisabled}
            onClick={() => nodeCallbacks.onChooseUpload(id)}
          >
            {t("ファイルを変更")}
          </button>
        )}
        {status &&
          (data.run?.status === "failed" || data.run?.status === "recovery_required" || data.run?.composePaused) && (
            <span role="status">{status.label}</span>
          )}
        {status && !busy && <span className={`status-dot ${status.cls}`} title={status.label} />}
        <button className="icon-btn nodrag anode-del" title={t("削除")} onClick={() => nodeCallbacks.onDelete(id)}>
          <Trash2 size={12} />
        </button>
      </div>
      {def.executable && data.kind !== "upload" && data.kind !== "text" && (
        <HistoryStrip
          thumbnailsReady={mediaIsReady || !data.outputUrl}
          nodeId={id}
          context={data.modelPickerContext}
          selectedRunId={data.selectedRunId}
          latestRunId={(data.run as Run | null | undefined)?.id ?? null}
          latestRunStatus={data.run?.status ?? null}
          selectedOutputRun={data.outputRun}
          latestRun={data.run}
          disabled={!!data.modelPickerDisabled}
          onSelect={(run, configRun) => nodeCallbacks.onSelectRun(id, run, data.modelPickerContext, configRun)}
        />
      )}
      {data.kind === "upload" &&
        (() => {
          // ANN: original upload + annotation versions, oldest first (v1 = oldest),
          // same strip style as the generation history; click re-binds assetId.
          const vers = (Array.isArray(data.assetVersions) ? data.assetVersions : []).filter(
            (m) => m && m.kind === "image" && m.url,
          );
          if (vers.length < 2) return null;
          return (
            <div className="anode-history nodrag nopan nowheel" role="listbox" aria-label={t("画像バージョン")}>
              {vers.map((m, i) => {
                const sel = m.id === data.assetId;
                return (
                  <button
                    type="button"
                    role="option"
                    aria-selected={sel}
                    key={m.id}
                    disabled={!!data.modelPickerDisabled}
                    className={`anode-history-item${sel ? " selected" : ""}`}
                    title={`v${i + 1} · ${m.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!sel) nodeCallbacks.onSelectUploadVersion(id, m.id, data.modelPickerContext);
                    }}
                  >
                    <img src={m.url} alt="" loading="lazy" />
                  </button>
                );
              })}
            </div>
          );
        })()}
      <div className="anode-media">
        <div className="anode-badges" role="status" style={{ pointerEvents: "none" }}>
          {data.runReadError && (
            <span
              className="stale-tag"
              style={{ background: "#7c5a00" }}
              title={t("状態を確認できません。再読み込みして確認してください")}
            >
              {typeof data.runReadError === "string"
                ? data.runReadError
                : t("状態不明・要確認: 再読み込みしてください")}
            </span>
          )}
        </div>
        {data.portCaps ? (
          roles.map((r) => {
            const P = PortIcon(r.accepts.length === 1 ? r.accepts[0] : null);
            const unavailable = r.enabled === false;
            const hasInputPreview = !r.accepts.includes("text") && (data.portInputs?.[r.role]?.length ?? 0) > 0;
            const showInputPreview = hasInputPreview;
            const roleContract = model?.capabilities?.contract?.roles.find((role) => role.role === r.role);
            const cap = roleContract?.documentedInputLimit?.maxCount;
            const count = r.accepts.includes("structured")
              ? (data.capabilityContext?.roles[r.role]?.length ?? 0)
              : (data.portInputs?.[r.role]?.length ?? 0) +
                (v2Active && Array.isArray((data.parameters as any)?.capabilityInputs?.[r.role])
                  ? (data.parameters as any).capabilityInputs[r.role].length
                  : 0);
            const conditional = roleContract?.documentedInputLimit?.conditional;
            const socketInfo = `${roleLabel(r.role)}${r.accepts.includes("text") ? "" : conditional && cap !== undefined ? ` (${count} / ${t("最大{{cap}}・条件あり", { cap })})` : ` (${count}/${cap ?? t("上限不明")})`}`;
            return (
              <Handle
                data-capability-role={v2Active ? r.role : undefined}
                isConnectable={!unavailable}
                key={r.role}
                id={r.role}
                type="target"
                position={Position.Left}
                tabIndex={v2Active ? 0 : undefined}
                className={`port role-port t-${r.accepts.length === 1 ? r.accepts[0] : "any"}${pinnedPort === r.role ? " is-tip-pinned" : ""}`}
                onMouseEnter={() => setPortOpenStamp(Date.now())}
                onFocus={() => setPortOpenStamp(Date.now())}
                onPointerDown={(e) => {
                  portTapRef.current = { x: e.clientX, y: e.clientY, t: Date.now() };
                }}
                onPointerUp={(e) => {
                  const st = portTapRef.current;
                  portTapRef.current = null;
                  if (!st) return;
                  if (Math.hypot(e.clientX - st.x, e.clientY - st.y) <= 8 && Date.now() - st.t < 600) {
                    setPinnedPort((cur) => (cur === r.role ? null : r.role));
                    setPortOpenStamp(Date.now());
                  }
                }}
                aria-label={socketInfo}
                title={roleContract?.documentedInputLimit?.condition}
                style={(() => {
                  const ordinaryRoles = roles.filter((x) => !x.accepts.includes("structured"));
                  const nonText = [
                    ...ordinaryRoles.filter((x) => !x.accepts.includes("text")),
                    ...roles.filter((x) => x.accepts.includes("structured")),
                  ];
                  if (r.accepts.includes("text"))
                    return { top: "auto", bottom: `min(26px, calc(100% - ${34 + nonText.length * 28}px))` };
                  const i = nonText.indexOf(r);
                  const off = 72 + (nonText.length - 1 - i) * 28;
                  return { top: "auto", bottom: `min(${off}px, calc(100% - ${34 + i * 28}px))` };
                })()}
              >
                <P size={11} />
                {!showInputPreview && (
                  <span className="port-role-label">
                    {socketInfo}
                    {roleContract?.documentedInputLimit?.condition && (
                      <small style={{ display: "block", maxWidth: 280, whiteSpace: "normal", lineHeight: 1.4 }}>
                        {roleContract.documentedInputLimit.condition}
                      </small>
                    )}
                  </span>
                )}
                {showInputPreview && (
                  <PortInputsList
                    nodeId={id}
                    role={r.role}
                    socketInfo={socketInfo}
                    items={data.portInputs?.[r.role] ?? []}
                    kindFallback={r.accepts[0] ?? "image"}
                    openStamp={portOpenStamp}
                    context={data.modelPickerContext}
                    disabled={!!data.modelPickerDisabled}
                    pinned={pinnedPort === r.role}
                    onKeepOpen={() => setPinnedPort(r.role)}
                  />
                )}
              </Handle>
            );
          })
        ) : data.portCaps === undefined && def.executable ? (
          <Handle type="target" position={Position.Left} className="port t-any" isConnectable={false}>
            <CircleHelp size={12} />
          </Handle>
        ) : null}
        {data.invalidTargetHandles?.map((h, i) => (
          <Handle
            key={`invalid-target-${h}`}
            id={h ?? undefined}
            type="target"
            position={Position.Left}
            isConnectable={false}
            className="port invalid-port"
            style={{ top: 34 + i * 28 }}
            title={t("旧接続: 入力の用途を確認して接続し直してください")}
          >
            <CircleHelp size={12} />
          </Handle>
        ))}
        {data.invalidSourceHandles?.map((h) => (
          <Handle
            key={`invalid-source-${h}`}
            id={h ?? undefined}
            type="source"
            position={Position.Right}
            isConnectable={false}
            className="port invalid-port"
            title={t("旧接続: 出力の種類が変わりました")}
          >
            <CircleHelp size={12} />
          </Handle>
        ))}
        {def.hasOutput &&
          (namedPorts.length ? (
            namedPorts.map((port, index) => {
              const Icon = PortIcon(port.kind);
              return (
                <Handle
                  key={port.handle}
                  id={port.handle}
                  type="source"
                  position={Position.Right}
                  isConnectable={true}
                  style={{ top: 18 + index * 28 }}
                  className={`port t-${port.kind}`}
                  title={outputLabel(port.name, port.kind)}
                  aria-label={outputLabel(port.name, port.kind)}
                >
                  <Icon size={12} />
                </Handle>
              );
            })
          ) : (
            <Handle
              id={data.portCaps === undefined ? undefined : (data.portOutput ?? "unknown")}
              type="source"
              position={Position.Right}
              isConnectable={!!data.portOutput}
              style={{ top: 18 }}
              className={`port t-${data.portOutput ?? "any"}`}
              title={data.portOutput ? t("出力: {{type}}", { type: data.portOutput }) : t("出力の種類は未確認です")}
            >
              <OutIcon size={12} />
            </Handle>
          ))}
        {namedPorts.length === 0 &&
          data.namedSourceHandles?.map((handle) => (
            <Handle
              key={`unavailable-named-${handle}`}
              id={handle}
              type="source"
              position={Position.Right}
              isConnectable={false}
              style={{ top: 18, width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
            />
          ))}
        {namedPorts.length > 0 &&
          data.legacySourceHandles?.map((handle) => (
            <Handle
              key={`legacy-${handle}`}
              id={handle}
              type="source"
              position={Position.Right}
              isConnectable={false}
              style={{ top: 18, width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
            />
          ))}
        <div className="anode-card">
          {data.kind === "video_edit" ? (
            <div className="anode-preview">
              {(() => {
                // VED (HIS v10 point 9): the compact timeline panel. The project
                // reference derives from the modelPickerContext workflow binding
                // (same parse idiom as openMediaPreview); the edit content lives
                // in the studio_video_edit_projects entity, never in the graph.
                let reference: VedProjectRef | null = null;
                try {
                  const v = JSON.parse(data.modelPickerContext ?? "");
                  const wfId = Array.isArray(v) && typeof v[1] === "string" ? (v[1] as string) : null;
                  reference = wfId ? { workflowId: wfId, nodeId: id } : null;
                } catch {
                  reference = null;
                }

                return reference ? (
                  <VideoEditNodePanel
                    reference={reference}
                    disabled={!!data.modelPickerDisabled}
                    graphSaved={data.vedGraphSaved === true}
                    inputRevision={JSON.stringify([data.vedInputRevision, data.portInputs?.source_media])}
                    onPublishRun={(run, ctxOverride) =>
                      nodeCallbacks.onAnnotatedRun(id, run as Run, ctxOverride ?? data.modelPickerContext)
                    }
                    context={data.modelPickerContext}
                  />
                ) : (
                  <p className="err-line" role="status">
                    {t("ワークフローとの関連付けを解決できません")}
                  </p>
                );
              })()}
            </div>
          ) : data.kind === "image-diff" ? (
            <div className="anode-preview">
              <ImageDiffPanel
                inputs={data.portInputs?.["compare_images"] ?? []}
                parameters={data.parameters as Record<string, unknown> | undefined}
                disabled={!!data.modelPickerDisabled}
                onPersist={(changes) =>
                  nodeCallbacks.onParamsChange(id, changes, data.modelPickerContext, data.modelId, true)
                }
              />
            </div>
          ) : data.kind === "upload" ? (
            <div className="anode-preview">
              {data.uploadResolved && data.outputUrl ? (
                <div className={`asset-preview asset-preview-${data.outputKind ?? "unknown"}`}>
                  {data.outputKind === "image" ? (
                    <img
                      key={data.outputUrl}
                      src={data.outputUrl}
                      alt={String(data.prompt ?? data.label ?? "")}
                      {...imgPreviewProps}
                    />
                  ) : data.outputKind === "video" ? (
                    <>
                      <VideoPlayer
                        url={data.outputUrl}
                        downloadUrl={data.outputDownloadUrl}
                        onSurfaceClick={() => openMediaPreview("video")}
                      />
                    </>
                  ) : data.outputKind === "audio" ? (
                    <div className="media-openable">
                      <AudioPlayer url={data.outputUrl} downloadUrl={data.outputDownloadUrl} />
                      {mediaExpandBtn("audio", true)}
                    </div>
                  ) : data.outputKind === "midi" ? (
                    <div className="asset-preview-midi" data-midi-attachment="true">
                      <FileTextIcon size={22} aria-hidden="true" />
                      <span>{String(data.label ?? "MIDI")} · MIDI</span>
                      <a className="btn btn-sm nodrag" href={data.outputDownloadUrl ?? data.outputUrl} download>
                        {t("ダウンロード")}
                      </a>
                    </div>
                  ) : data.outputKind === "document" ? (
                    <div className="asset-preview-document">
                      <FileTextIcon size={22} aria-hidden="true" />
                      <span className="asset-preview-document-name">{String(data.label ?? "document")}</span>
                      <a className="btn btn-sm nodrag" href={data.outputDownloadUrl ?? data.outputUrl} download>
                        {t("ダウンロード")}
                      </a>
                    </div>
                  ) : null}
                  {data.uploadError && (
                    <p role="alert" className="err-line">
                      {String(data.uploadError)}
                    </p>
                  )}
                  <button
                    className="asset-run-from nodrag"
                    disabled={data.modelPickerDisabled || !!data.uploadBusy || !!data.stale || !!data.runFromBusy}
                    onClick={() => nodeCallbacks.onRunAssetFrom(id, data.modelPickerContext)}
                  >
                    {data.runFromBusy ? (
                      <span className="run-loading">
                        <span className="run-spinner" aria-hidden="true" />
                        {data.runFromStatus === "queued" ? t("待機中") : t("生成中")}
                      </span>
                    ) : (
                      t("ここから実行")
                    )}
                  </button>
                </div>
              ) : (
                <div style={{ padding: 14 }} aria-busy={!!data.uploadBusy}>
                  <p role="status">
                    {data.uploadBusy
                      ? t("アップロード中…")
                      : data.assetId
                        ? t("アップロード済み")
                        : t("ファイルを選択してください")}
                  </p>
                  <p className="muted" style={{ fontSize: 11 }}>
                    {studioUploadLimitLabel()}
                  </p>
                  {data.uploadError ? (
                    <p className="err-line" role="alert">
                      {String(data.uploadError)}
                    </p>
                  ) : null}
                  <button
                    className="btn btn-sm nodrag"
                    disabled={!!data.uploadBusy}
                    onClick={() => nodeCallbacks.onChooseUpload(id)}
                  >
                    {data.uploadBusy ? t("アップロード中…") : data.assetId ? t("ファイルを変更") : t("ファイルを選択")}
                  </button>
                </div>
              )}
            </div>
          ) : typedOnlyTerminal && !data.outputText && !generationStatus ? (
            <div className="anode-preview compact">
              <p style={{ padding: 14, fontSize: 12, lineHeight: 1.6 }}>
                {t("メディアのプレビューはありません。保存された結果を下に表示しています。")}
              </p>
            </div>
          ) : displayMedia === "image" || displayMedia === "video" ? (
            <div ref={presentedRef} className="anode-preview" style={{ position: "relative" }}>
              {generationStatus ? (
                <>
                  {previewAspectVars ? (
                    <div className="vid-reserve" style={previewAspectVars} aria-hidden="true" />
                  ) : null}
                  <GenerationStatusOverlay
                    status={generationStatus}
                    kind={displayMedia as "image" | "video"}
                    hasPreviousOutput={!!data.outputUrl}
                    outputURL={data.outputUrl ?? undefined}
                  />
                </>
              ) : data.outputUrl ? (
                displayMedia === "image" && selectedRejected ? (
                  <RejectedMediaNotice url={data.outputUrl} downloadUrl={data.outputDownloadUrl} />
                ) : displayMedia === "image" ? (
                  <PresentedResultImage
                    key={mediaIdentity}
                    url={data.outputUrl}
                    previewProps={imgPreviewProps}
                    onLoading={() => {
                      setReadyMediaIdentity(null);
                    }}
                    onReady={() => {
                      setReadyMediaIdentity(mediaIdentity);
                    }}
                    onFailure={() => {
                      setReadyMediaIdentity(null);
                    }}
                  />
                ) : (
                  <>
                    <VideoPlayer
                      url={data.outputUrl}
                      downloadUrl={data.outputDownloadUrl}
                      onSurfaceClick={() => openMediaPreview("video")}
                      onRefreshUrl={(nonce) => nodeCallbacks.onRefreshOutputUrl(id, nonce)}
                      refreshNonce={(data as any).outputRefreshNonce ?? null}
                      sourceId={selectedOutputAssetId}
                      presentationIdentity={mediaIdentity}
                      loadingPresentation
                      onPresentationState={(state) => {
                        setReadyMediaIdentity(state === "ready" ? mediaIdentity : null);
                      }}
                    />
                  </>
                )
              ) : previewAspectVars ? (
                <div className="vid-reserve" style={previewAspectVars}>
                  <span className="generation-placeholder">
                    <Icon size={17} />
                    <span>{t("生成結果がここに表示されます")}</span>
                  </span>
                </div>
              ) : (
                <span className="generation-placeholder">
                  <Icon size={17} />
                  <span>{t("生成結果がここに表示されます")}</span>
                </span>
              )}
              {shownOutputRun?.output?.capabilityVersion !== 2 &&
              (outputAssets.length > 1 ||
                (outputAssets.length > 0 &&
                  resolveSelectedAsset(shownOutputRun, selectedAssetPin, data.kind).status === "pin_broken")) &&
              !generationStatus
                ? (() => {
                    // Strict shared resolver (retained-output.ts): the marked square
                    // is exactly the resolved asset; a broken pin marks nothing -
                    // honest state, never a silent first-output substitute.
                    const pickedR = resolveSelectedAsset(shownOutputRun, selectedAssetPin, data.kind);
                    const defaultR = resolveSelectedAsset(shownOutputRun, undefined, data.kind);
                    const pickedId = pickedR.status === "ok" ? (pickedR.asset as any)?.id : undefined;
                    const defaultId = defaultR.status === "ok" ? (defaultR.asset as any)?.id : undefined;
                    return (
                      <span
                        className="output-asset-picker compact-selection-group nodrag"
                        style={{ position: "absolute", right: 4, bottom: 4, display: "inline-flex", gap: 3 }}
                      >
                        {outputAssets.map((a, i) => {
                          const sel = a.id === pickedId;
                          return (
                            <CompactSelectionButton
                              key={a.id}
                              selected={sel}
                              disabled={!!data.modelPickerDisabled}
                              title={t("出力 {{n}}枚目を表示（接続にも使われます）", { n: String((a.index ?? i) + 1) })}
                              onClick={(e) => {
                                e.stopPropagation();
                                nodeCallbacks.onSelectAsset(
                                  id,
                                  a.id === defaultId ? null : a.id,
                                  data.modelPickerContext,
                                );
                              }}
                            >
                              {(a.index ?? i) + 1}
                            </CompactSelectionButton>
                          );
                        })}
                      </span>
                    );
                  })()
                : null}
            </div>
          ) : displayMedia === "audio" ? (
            <div className="anode-preview compact">
              {data.outputUrl ? (
                <div className="media-openable">
                  <AudioPlayer url={data.outputUrl} downloadUrl={data.outputDownloadUrl} />
                  {mediaExpandBtn("audio", true)}
                </div>
              ) : (
                <span className="sound-effect-placeholder">
                  <Volume2 size={14} aria-hidden="true" />
                  <span>{t("生成結果がここに表示されます")}</span>
                </span>
              )}
            </div>
          ) : (displayMedia === "document" || displayMedia === "midi") && data.outputUrl ? (
            <div className="anode-preview compact">
              <FileTextIcon size={22} />
              <a className="btn btn-sm nodrag" href={data.outputDownloadUrl ?? data.outputUrl} download>
                {t("ダウンロード")}
              </a>
            </div>
          ) : data.outputText ? (
            <div className="anode-preview compact">
              <div className="anode-output-text nodrag nowheel nopan">{data.outputText}</div>
              {shownOutputRun?.output?.thoughtSummary ? (
                <details
                  className="nodrag nowheel nopan"
                  style={{ padding: "6px 8px", fontSize: 11, maxWidth: "100%" }}
                >
                  <summary>{t("思考要約")}</summary>
                  <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 160, overflowY: "auto" }}>
                    {shownOutputRun.output.thoughtSummary}
                  </div>
                </details>
              ) : null}
            </div>
          ) : null}

          {shownOutputRun?.output?.capabilityVersion === 2 &&
          (outputAssets.length > 1 ||
            (outputAssets.length > 0 &&
              resolveSelectedAsset(shownOutputRun, selectedAssetPin, data.kind).status === "pin_broken")) &&
          !generationStatus
            ? (() => {
                // Strict shared resolver (retained-output.ts): the marked square
                // is exactly the resolved asset; a broken pin marks nothing -
                // honest state, never a silent first-output substitute.
                const pickedR = resolveSelectedAsset(shownOutputRun, selectedAssetPin, data.kind);
                const defaultR = resolveSelectedAsset(shownOutputRun, undefined, data.kind);
                const pickedId = pickedR.status === "ok" ? (pickedR.asset as any)?.id : undefined;
                const defaultId = defaultR.status === "ok" ? (defaultR.asset as any)?.id : undefined;
                return (
                  <span className="output-asset-picker compact-selection-group nodrag" style={{ padding: "6px" }}>
                    {outputAssets.map((a, i) => {
                      const sel = a.id === pickedId;
                      return (
                        <CompactSelectionButton
                          key={a.id}
                          selected={sel}
                          disabled={!!data.modelPickerDisabled}
                          title={`${outputLabel(a.outputName ?? a.kind, a.kind)} · ${String(typeof a.outputName === "string" && typeof a.outputIndex === "number" ? a.outputIndex + 1 : (a.index ?? i) + 1)} · ${t("プレビューを表示")}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            nodeCallbacks.onSelectAsset(id, a.id === defaultId ? null : a.id, data.modelPickerContext);
                          }}
                        >
                          {typeof a.outputName === "string"
                            ? `${outputLabel(a.outputName, a.kind)} · ${typeof a.outputIndex === "number" ? a.outputIndex + 1 : (a.index ?? i) + 1}`
                            : (a.index ?? i) + 1}
                        </CompactSelectionButton>
                      );
                    })}
                  </span>
                );
              })()
            : null}
          <CapabilityResultSummary run={shownOutputRun} />
          {mediaPreview && (
            <MediaPreviewModal
              target={mediaPreview}
              onClose={() => setMediaPreview(null)}
              onAnnotationSaved={(res) => {
                const session = mediaPreview;
                void (async () => {
                  const ok = res.run
                    ? await nodeCallbacks.onAnnotatedRun(id, res.run as Run, data.modelPickerContext)
                    : await nodeCallbacks.onAnnotatedUpload(id, res.asset, data.modelPickerContext);
                  if (!ok)
                    toast(
                      t(
                        "注釈は保存されましたが、切り替えの保存に失敗しました。再読み込みして履歴から選択してください。",
                      ),
                      true,
                    ); // Identity-guarded close: a save that lands after this modal was closed (or a new preview session was opened) still runs the graph update above, but must not dismiss the newer session.
                  setMediaPreview((cur) => (cur === session ? null : cur));
                })();
              }}
            />
          )}
          <div className="anode-body">
            {data.portCaps === null ? (
              <p className="muted" style={{ fontSize: 10, margin: 0 }}>
                {t("このモデルの入力を確認できません。接続は利用できません。")}
              </p>
            ) : null}
            {!!data.connectedText?.length && <ConnectedTextContext items={data.connectedText} />}
            {def.promptPlaceholder !== null && data.kind !== "upload" && !data.connectedText?.length && (
              <ScrollArea.Root type="always" className="anode-prompt-scroll nodrag nowheel nopan">
                <ScrollArea.Viewport className="anode-prompt-viewport">
                  <textarea
                    className="anode-prompt nodrag"
                    ref={(el) => {
                      if (el) {
                        el.style.height = "auto";
                        el.style.height = `${el.scrollHeight}px`;
                      }
                    }}
                    placeholder={def.promptPlaceholder}
                    value={data.prompt ?? ""}
                    onChange={(e) => {
                      e.target.style.height = "auto";
                      e.target.style.height = `${e.target.scrollHeight}px`;
                      nodeCallbacks.onPromptChange(id, e.target.value);
                    }}
                  />
                </ScrollArea.Viewport>
                <ScrollArea.Scrollbar className="anode-scrollbar" orientation="vertical">
                  <ScrollArea.Thumb className="anode-scrollbar-thumb" />
                </ScrollArea.Scrollbar>
              </ScrollArea.Root>
            )}

            {(data.run?.status === "failed" || data.run?.status === "recovery_required") && data.run.error ? (
              <p className="err-line" role="status">
                {data.kind === "preview" ? composeUserMessage(data.run) : runFailureCopy(data.run.error)}
              </p>
            ) : null}
            {data.composeNotice ? (
              <p className="muted" style={{ fontSize: 11, margin: 0 }}>
                {data.composeNotice}
              </p>
            ) : null}
            {runAttempted && !busy && !!data.portErrors?.length && (!v2Active || !capabilityAttentionLabel) && (
              <p className="run-block-reason" role="status">
                {t("実行できません: {{errors}}", { errors: [...new Set(data.portErrors)].join(" / ") })}
              </p>
            )}
            {data.kind === "text" ? (
              <button
                className="run-btn text-run-from nodrag"
                disabled={!!data.modelPickerDisabled || busy}
                onClick={() => nodeCallbacks.onRun(id, "from")}
              >
                {t("ここから実行")}
              </button>
            ) : (
              renderRun()
            )}
          </div>
        </div>
      </div>
      {data.kind !== "text" && data.kind !== "upload" && data.kind !== "image-diff" && data.kind !== "video_edit" && (
        <NodeConfigStrip
          id={id}
          data={data}
          model={model}
          models={models}
          revealRequest={settingsRevealRequest}
          onAttentionChange={setConfigNeedsAttention}
        />
      )}
    </div>
  );
});

export const nodeTypes = { studio: StudioNode };
