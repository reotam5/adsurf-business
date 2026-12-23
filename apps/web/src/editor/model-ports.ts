import { registeredResultName } from "../../../api/src/node-studio/registered-result.js";
import { edgeOutputAsset, edgeOutputResult, parseOutputHandle } from "./named-output";
import type { CapabilityPreviewDescriptors } from "../api";
import { capabilityIssueLabel } from "./capability-messages";
import { capabilityPreviewContext, capabilityPreviewIssues, capabilitySocketView } from "./capability-preview";
import { hasExplicitCapabilityConfiguration } from "./capability-configuration";
import type { ModelInfo, ModelCapabilities, ModelInputRole, WireType, Run } from "../api";
import i18n from "../i18n";
import type { Node, Edge } from "@xyflow/react";
import { resolveSelectedAsset } from "./retained-output";
// VID: bound MEDIA roles (any wired input except text prompt_context). The old
// reference_images-only check missed Seedance first_frame / Wan speech_audio /
// avatar source_image bindings, so their endpoint-specific settings never gated.
export const boundMediaRoles = (data: { portBoundRoles?: unknown }): string[] =>
  Array.isArray(data.portBoundRoles)
    ? (data.portBoundRoles as string[]).filter((r) => !!r && r !== "prompt_context")
    : [];

export const hasMediaRefs = (data: { portBoundRoles?: unknown }): boolean => boundMediaRoles(data).length > 0;

// VID: resolve the active generation endpoint family from current bindings.
// EXACTLY the server pickEndpoint order (apps/api/src/video-models logic.ts):
// video roles -> [video,ref]; non-frames image roles -> [ref,edit]; frame roles
// -> [frames,edit]; primary reference_images -> [edit,ref]; none -> text (or
// the model's first media family when it declares no text endpoint). Role
// flags (frames/primary) and endpointModes come from server capabilities -
// never model-id branches.
export type VideoEndpoint = "text" | "edit" | "ref" | "video" | "frames";

export function resolveVideoEndpoint(
  caps: ModelCapabilities | null | undefined,
  boundRoles: string[],
): VideoEndpoint | null {
  const modes = caps?.endpointModes;
  if (!modes) return null;
  const bound = new Set(boundRoles);
  const inputs = caps?.inputs ?? [];
  const hits = (pred: (r: ModelInputRole) => boolean) => inputs.some((r) => bound.has(r.role) && pred(r));
  const video = hits((r) => r.accepts.includes("video"));
  const refImg = hits((r) => r.accepts.includes("image") && !r.frames && !r.primary);
  const frames = hits((r) => r.frames === true);
  const primary = hits((r) => r.primary === true);
  const classified: VideoEndpoint[] = video
    ? ["video", "ref"]
    : refImg
      ? ["ref", "edit"]
      : frames
        ? ["frames", "edit"]
        : primary
          ? ["edit", "ref"]
          : [];
  // A family qualifies only when every bound media role is wired on it
  // (endpointModes family -> wired roles, from server capabilities). The
  // classified order first, then the server's full fallback order (audio-only
  // bindings classify nothing and ride whichever endpoint wires the field).
  const order: VideoEndpoint[] = [...classified, "text", "edit", "ref", "video", "frames"];
  for (const k of order) {
    const wired = modes[k];
    if (wired && boundRoles.every((r) => r === "prompt_context" || wired.includes(r))) return k;
  }

  return null;
}

// Required "prompt"/"text" params are authored in the node main prompt field or a
// connected text input; ParamControls never renders them (see nodes.tsx). Server
// compiledPromptFor resolves the same way, so the UI gates mirror it here.
export const requiredParamMissing = (
  key: string,
  spec: any,
  data: {
    parameters?: unknown;
    prompt?: unknown;
    connectedText?: { available: boolean }[];
    portBoundRoles?: unknown;
    portCaps?: unknown;
  },
): boolean => {
  // referenceImages is bound through graph edges (targetHandle reference_images), never via
  // data.parameters - ParamControls excludes it for the same reason. The separate edge-based
  // check ("参照画像を1件以上接続してください") and the server-side run validation still enforce refs.
  if (key === "referenceImages") return false;
  // IMG: registry-declared spec.requiredWithReferences makes a parameter required only
  // while reference_images edges are bound (e.g. edit-only aspect pickers); the plain
  // spec.required path is unchanged.
  const hasRefsMP = hasMediaRefs(data);
  // A text-only required control cannot also be required while it is unavailable.
  // Keep saved-value conflicts separate so the existing clear action can recover.
  if (hasRefsMP && spec && typeof spec === "object" && spec.availableWithReferences === false) return false;
  // VID: endpoint-resolved requiredness - a per-endpoint override narrows both
  // the offered values AND whether the parameter is required in the active
  // mode; an endpoint that offers NO values for the key hides it (not missing).
  const epSpec = resolveVideoEndpoint(
    (data as any).portCaps as ModelCapabilities | null | undefined,
    boundMediaRoles(data),
  );
  const epOv =
    epSpec && spec && typeof spec === "object" && !Array.isArray(spec)
      ? (spec as any).valuesByEndpoint?.[epSpec]
      : undefined;
  if (epOv && Array.isArray(epOv.values) && epOv.values.length === 0) return false;
  if (!(
    spec &&
    typeof spec === "object" &&
    (spec.required === true || (hasRefsMP && spec.requiredWithReferences === true) || epOv?.required === true)
  ))
    return false;
  if (key === "prompt" || key === "text") {
    if (String(data.prompt ?? "").trim()) return false;
    // satisfied only when a connected text source actually resolves content
    // (valid edge + non-empty static text / current succeeded LLM output)
    if ((data.connectedText ?? []).some((c) => c.available)) return false;
  }

  const v = (data.parameters as any)?.[key];
  if (spec.type === "string") return !String(v ?? "").trim();
  return v === undefined;
};

// IMG: context-gated parameters (registry-declared spec fields from the server
// catalog): a SAVED value that the current graph inputs make invalid (the provider
// drops or narrows the setting when reference images are bound) blocks the run
// visibly. The value is never silently dropped or switched by the UI.
export const paramUnavailableWithCurrentInputs = (
  key: string,
  spec: any,
  data: { parameters?: unknown; portBoundRoles?: unknown; portCaps?: unknown },
): boolean => {
  const v = (data.parameters as any)?.[key];
  if (v === undefined) return false;
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return false;
  // VID: endpoint-resolved availability - a saved value the ACTIVE endpoint
  // does not accept (narrowed values, narrowed range, or the key unsupported
  // in this mode) blocks the run visibly; never silently switched or dropped.
  const ep = resolveVideoEndpoint(
    (data as any).portCaps as ModelCapabilities | null | undefined,
    boundMediaRoles(data),
  );
  const epOv = ep ? (spec as any).valuesByEndpoint?.[ep] : undefined;
  if (epOv) {
    if (Array.isArray(epOv.values)) return !(epOv.values as any[]).map(String).includes(String(v));
    if (typeof epOv.min === "number" && Number(v) < epOv.min) return true;
    if (typeof epOv.max === "number" && Number(v) > epOv.max) return true;
    return false;
  }

  const hasRefs = hasMediaRefs(data);
  if (!hasRefs) return false;
  if (spec.availableWithReferences === false) return true;
  if (Array.isArray(spec.valuesWithReferences))
    return !(spec.valuesWithReferences as any[]).map(String).includes(String(v));
  return false;
};

// Stable sentinel reason (translated at display sites; editor.tsx maps it to a source-named variant).
export const SOURCE_OUTPUT_UNVERIFIED = "接続元の出力が未確認です。生成またはアップロードを完了してください";

export const roleLabel = (role: string) =>
  i18n.t(
    {
      first_frame: "最初のフレーム",
      last_frame: "最後のフレーム",
      reference_images: "参照画像",
      reference_videos: "参照動画",
      reference_audios: "参照音声",
      images: "参照画像",
      videos: "参照動画",
      audios: "参照音声",
      documents: "ドキュメント",
      prompt_context: "プロンプト",
      structured_context: "関数リクエスト (JSON入力)",
      clips: "クリップ",
      source_image: "元画像",
      source_video: "元動画",
      source_task: "完了済み動画",
      speech_audio: "音声",
      reference_image: "参照画像",
      mask: "マスク",
      registered_characters: "登録済みキャラクター",
      registered_voices: "登録済み音声",
      audio_ids: "登録済み音声",
      character_ids: "登録済みキャラクター",
      compare_images: "比較画像",
      source_media: "編集するメディア",
    }[role] ?? role,
  );

export function capabilities(
  n: Node,
  models: ModelInfo[],
  nodes: Node[] = [n],
  edges: Edge[] = [],
  descriptors: CapabilityPreviewDescriptors = {},
): ModelCapabilities | null {
  const d = n.data;
  if (d.kind === "text") return { inputs: [], output: { type: "text", doc: i18n.t("テキスト") } };
  if (d.kind === "upload")
    return {
      inputs: [],
      output: {
        type: "resolvable",
        resolvesFrom: "assetId",
        candidates: ["image", "video", "audio", "document", "midi"],
        doc: i18n.t("選択したファイル"),
      },
    };
  // DIF: the comparison viewer takes any number of image inputs on one socket
  // and has no bindable output (the empty candidate list resolves to null, so
  // the port contract itself says "nothing to connect downstream").
  if (d.kind === "image-diff")
    return {
      inputs: [
        {
          role: "compare_images",
          accepts: ["image"] as WireType[],
          min: 0,
          max: null,
          required: false,
          mapping: { kind: "field", field: "images" },
          doc: i18n.t("比較する画像"),
        },
      ],
      output: {
        type: "resolvable",
        resolvesFrom: "latestRunAsset",
        candidates: [],
        doc: i18n.t("比較表示のみ（出力なし）"),
      },
    };
  // VED (HIS v11 area 1): the video_edit utility node's actual port contract -
  // wired video/image/audio become editor intake sources; the output wire is
  // the rendered edit (resolves from the latest render run's retained asset).
  if (d.kind === "video_edit")
    return {
      inputs: [
        {
          role: "source_media",
          accepts: ["video", "image", "audio"] as WireType[],
          min: 0,
          max: null,
          required: false,
          mapping: { kind: "field", field: "media" },
          doc: i18n.t("編集するメディア"),
        },
      ],
      output: { type: "video", doc: i18n.t("レンダリングされた編集") },
    };
  return (
    capabilitySocketView(n, models, capabilityPreviewContext(n, nodes, edges, descriptors, models)) ??
    models.find((m) => d.kind === "preview" && m.kind === "preview")?.capabilities ??
    null
  );
}

// IMG multi-output: the run asset a node presents downstream. Strict shared
// resolver (retained-output.ts): a broken pin yields NOTHING here - wire typing
// and bindability fail closed exactly like the server's 400, never a silent
// first-output substitute. No pin = first usable output (server index order).
export function pickedRunAsset(d: any): any {
  const run = (d.outputRun === undefined ? d.run : d.outputRun) as any;
  const r = resolveSelectedAsset(run, d.selectedAssetId, d.kind);
  return r.status === "ok" ? r.asset : undefined;
}

export function outputType(
  n: Node,
  models: ModelInfo[],
  descriptors: CapabilityPreviewDescriptors = {},
  handle?: string | null,
): WireType | null {
  if (edgeOutputResult(n, handle)) return "structured";
  if (parseOutputHandle(handle)) {
    const a = edgeOutputAsset(n, handle);
    return a &&
      ["image", "video", "audio", "document", "midi"].includes(a.kind) &&
      (!a.expiresAt || Date.parse(a.expiresAt) > Date.now())
      ? (a.kind as WireType)
      : null;
  }

  const shown = (n.data.outputRun === undefined ? n.data.run : n.data.outputRun) as Run | undefined;
  if (shown?.output?.capabilityVersion === 2) {
    const selected = pickedRunAsset(n.data);
    if (
      n.data.runReadError ||
      !selected ||
      (selected.expiresAt &&
        (!Number.isFinite(Date.parse(selected.expiresAt)) || Date.parse(selected.expiresAt) <= Date.now()))
    )
      return null;
    return ["image", "video", "audio", "document", "midi"].includes(selected.kind) ? (selected.kind as WireType) : null;
  }

  const o = capabilities(n, models, [n], [], descriptors)?.output;
  if (!o) return null;
  const actual = pickedRunAsset(n.data)?.kind ?? n.data.outputKind;
  if (o.type !== "resolvable") return actual && actual !== o.type ? null : o.type;
  const run = (n.data.outputRun === undefined ? n.data.run : n.data.outputRun) as any;
  const asset = run?.status === "succeeded" ? pickedRunAsset(n.data) : undefined;
  if (
    n.data.runReadError ||
    (asset?.expiresAt && (!Number.isFinite(Date.parse(asset.expiresAt)) || Date.parse(asset.expiresAt) <= Date.now()))
  )
    return null;
  const type = n.data.kind === "upload" ? n.data.outputKind : asset?.kind;
  return o.candidates.includes(type as WireType) ? (type as WireType) : null;
}

export function usableMedia(source: Node, handle?: string | null): boolean {
  if (edgeOutputResult(source, handle)) return true;
  if (parseOutputHandle(handle)) {
    const a = edgeOutputAsset(source, handle);
    return !!a && (!a.expiresAt || Date.parse(a.expiresAt) > Date.now());
  }

  const d = source.data;
  // Same user ruling: output-currency staleness (d.stale / run.stale) is a
  // display badge only, never a run blocker. Genuine unavailability stays
  // blocked: read failure, missing output, revoked/expired asset (asset.stale).
  if (d.runReadError) return false;
  if (d.kind === "upload")
    return (
      !!d.assetId &&
      d.uploadResolved === true &&
      !!d.outputUrl &&
      ["image", "video", "audio", "document", "midi"].includes(String(d.outputKind))
    );
  const run = (d.outputRun === undefined ? d.run : d.outputRun) as any,
    asset = run?.status === "succeeded" ? pickedRunAsset(d) : null;
  // runDto marks output assets stale when the RUN lost currency (display
  // badge); that is not unavailability. Genuine revocation pairs the row's
  // stale flag with expiresAt=now, so expiry is the client-visible blocker;
  // the server re-checks the row's stale flag and expiry at bind time.
  const expired = !!asset?.expiresAt && new Date(asset.expiresAt).getTime() <= Date.now();
  return !!asset && !expired && ["image", "video", "audio", "document", "midi"].includes(asset.kind);
}

/** The input role a connection targets, resolved only from the target model's
 *  capabilities. Unknown or disabled handles have no intent. */
export function inputIntent(
  target: Node,
  handle: string,
  models: ModelInfo[],
  nodes: Node[] = [target],
  edges: Edge[] = [],
  descriptors: CapabilityPreviewDescriptors = {},
): { role: string; accepts: WireType[] } | null {
  const role = capabilities(target, models, nodes, edges, descriptors)?.inputs.find((r) => r.role === handle);
  return role && role.enabled !== false ? { role: role.role, accepts: role.accepts } : null;
}

export type EdgeCheck = { edge: Edge; valid: boolean; reason?: string };

export function checkEdges(
  nodes: Node[],
  edges: Edge[],
  models: ModelInfo[],
  plannedSources: Set<string> = new Set(),
  descriptors: CapabilityPreviewDescriptors = {},
): EdgeCheck[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const resolved: EdgeCheck[] = edges.map((e) => {
    const src = byId.get(e.source),
      tgt = byId.get(e.target);
    if (!src || !tgt) return { edge: e, valid: false, reason: i18n.t("ノードがありません") };
    let type = outputType(src, models, descriptors, e.sourceHandle);
    const sourceOutput = capabilities(src, models, nodes, edges, descriptors)?.output;
    // For planning only, a resolvable source may repair a current-output
    // deficit. Preserve the user's explicit wire type; never invent one.
    if (
      !type &&
      plannedSources.has(src.id) &&
      e.sourceHandle &&
      sourceOutput?.type === "resolvable" &&
      sourceOutput.candidates.includes(e.sourceHandle as WireType)
    )
      type = e.sourceHandle as WireType;
    const caps = capabilities(tgt, models, nodes, edges, descriptors);
    if (!type || !caps) return { edge: e, valid: false, reason: i18n.t("入出力またはファイルの種類が未確認です") };
    if (e.sourceHandle && !parseOutputHandle(e.sourceHandle) && e.sourceHandle !== type)
      return { edge: e, valid: false, reason: i18n.t("出力の種類が変わりました。接続し直してください") };
    let role = e.targetHandle;
    if (!role) {
      // Legacy edges carry no input role. A role is inferred only when the
      // target's capabilities offer exactly one matching input; anything
      // ambiguous must be re-picked explicitly, never guessed.
      const matches = caps.inputs.filter((r) => r.accepts.includes(type));
      if (matches.length !== 1)
        return { edge: e, valid: false, reason: i18n.t("入力の用途を選んで接続し直してください") };
      role = matches[0].role;
    }

    const r = caps.inputs.find((x) => x.role === role);
    if (r?.enabled === false)
      return { edge: e, valid: false, reason: r.disabledReason ?? i18n.t("この入力は現在利用できません") };
    if (
      type === "structured" &&
      !(
        role === "structured_context" &&
        tgt.data.kind === "llm" &&
        src.data.kind === "llm" &&
        parseOutputHandle(e.sourceHandle)?.name === "function_calls"
      )
    ) {
      const named = parseOutputHandle(e.sourceHandle),
        expected = registeredResultName(caps.contract, role);
      if (
        !named ||
        named.name !== expected ||
        !models
          .find((m) => m.id === src.data.modelId)
          ?.capabilities?.contract?.outputs?.some((o) => o.name === named.name && o.kind === "structured")
      )
        return { edge: e, valid: false, reason: i18n.t("登録済み結果の種類が入力と合いません") };
    }

    if (!r || !r.accepts.includes(type))
      return { edge: e, valid: false, reason: i18n.t("選択モデルの入力と種類が合いません") };
    return { edge: { ...e, sourceHandle: e.sourceHandle ?? type, targetHandle: role }, valid: true };
  });
  return resolved;
}

export function nodePortErrors(
  node: Node,
  checks: EdgeCheck[],
  models: ModelInfo[],
  nodes: Node[] = [],
  repairedSources: Set<string> = new Set(),
  descriptors: CapabilityPreviewDescriptors = {},
): string[] {
  const caps = capabilities(
    node,
    models,
    nodes,
    checks.map((c) => c.edge),
    descriptors,
  );
  const incoming = checks.filter((c) => c.edge.target === node.id);
  const errors = incoming.filter((c) => !c.valid).map((c) => c.reason ?? i18n.t("接続が無効です"));
  for (const c of incoming.filter((c) => c.valid && c.edge.targetHandle)) {
    const source = nodes.find((n) => n.id === c.edge.source);
    if (!source || repairedSources.has(source.id)) continue;
    if (
      source.data.kind === "llm" &&
      ((source.data.outputRun === undefined ? source.data.run : source.data.outputRun) as Run | undefined)?.output
        ?.capabilityVersion !== 2
    ) {
      // User-ruled (2026-11-08): config-edit currency (data.stale / run.stale)
      // must NOT block downstream runs - the saved output stays bindable and
      // the server enforces genuinely unavailable/expired/revoked inputs.
      // Block only when there is nothing to bind: read failure or no output.
      if (source.data.runReadError || (!source.data.outputText && !(source.data.run as any)))
        errors.push(i18n.t("接続元のテキストは更新が必要です。先に再生成してください"));
      continue;
    }

    if (source.data.kind === "text") continue;
    const ready = usableMedia(source, c.edge.sourceHandle);
    if (!ready) errors.push(SOURCE_OUTPUT_UNVERIFIED);
  }

  if (!caps) errors.push(i18n.t("このモデルの入力を確認できません。モデルを選び直してください。"));
  if (hasExplicitCapabilityConfiguration(node.data.parameters) && !caps?.contract) {
    errors.push(
      ...capabilityPreviewIssues(
        node,
        nodes,
        checks.map((c) => c.edge),
        models,
        descriptors,
      ).map(capabilityIssueLabel),
    );
    return [...new Set(errors)];
  }

  if (caps?.contract && hasExplicitCapabilityConfiguration(node.data.parameters)) {
    errors.push(
      ...capabilityPreviewIssues(
        node,
        nodes,
        checks.map((c) => c.edge),
        models,
        descriptors,
      )
        .filter((i) => i.severity !== "unverified")
        .map((i) => `${i.path ? i.path + ": " : ""}${capabilityIssueLabel(i)}`),
    );
    return [...new Set(errors)];
  }

  return errors;
}

// VID legacy settings share the server's alias fold and explicit-advanced
// precedence. Reading is pure. Editors persist this shape on parameter edits
// so clearing an advanced key cannot resurrect its former top-level alias.
export function normalizedAdvancedParameters(
  model: ModelInfo | undefined,
  parameters: unknown,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...((parameters ?? {}) as Record<string, unknown>) };
  if (model?.kind !== "video") return next;
  const specs = (model.parameters as any)?.advanced;
  const keys = new Set((Array.isArray(specs) ? specs : []).map((s: any) => s.key));
  const curated = new Set(["aspectRatio", "resolution", "duration", "generateAudio", "outputFormat", "advanced"]);
  for (const k of Object.keys(next)) {
    if (curated.has(k)) continue;
    const wire = k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
    if (!keys.has(wire)) continue;
    const advanced = { ...((next.advanced ?? {}) as Record<string, unknown>) };
    if (advanced[wire] === undefined) advanced[wire] = next[k];
    next.advanced = advanced;
    delete next[k];
  }

  return next;
}
