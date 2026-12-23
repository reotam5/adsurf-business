import { GROK_SOURCE_CONTRACT } from "./grok-source-contract.js";
import { withDocumentedInputLimits } from "./documented-input-limits.js";
// Model capability contract (contractVersion 1, 2026-11-04).
// ONE machine-readable contract consumed by: socket rendering, connection
// validation, contextual suggestions, persisted sourceHandle/targetHandle
// bindings, and execution field mapping. Exposed at studioCatalog() as
// model.capabilities. Only truly adapter-implemented ports are declared;
// unsupported provider modes are listed in unsupportedModes, never silently
// accepted or dropped. Provider sources cited per model (fetched 2026-11-04).

import { IMAGE_MODELS, type ImageModelDef } from "../image-models.js";
import { VIDEO_MODELS, type VideoModelDef } from "../video-models.js";

import type { CapabilityContract } from "./capability-contract.js";
import { DECLARATIVE_OPERATIONS, REGISTRATION_OPERATIONS } from "./declarative-operation-contracts.js";
import { AUDITED_MODEL_CONTRACTS } from "./audited-model-contracts.js";
export const CAPABILITY_CONTRACT_VERSION = 2;

export function withAuditedContract(modelId: string, capabilities: ModelCapabilities): ModelCapabilities {
  const contract =
    (modelId === "grok-imagine-video" ? GROK_SOURCE_CONTRACT : undefined) ??
    DECLARATIVE_OPERATIONS.find((m) => m.id === modelId)?.contract ??
    REGISTRATION_OPERATIONS.find((m) => m.id === modelId)?.contract ??
    AUDITED_MODEL_CONTRACTS[modelId];
  return contract ? { ...capabilities, contract: withDocumentedInputLimits(modelId, contract) } : capabilities;
}

export type WireType = "image" | "video" | "audio" | "text" | "document" | "midi" | "structured";

// The single canonical list of wire types. Every handle/type allowlist
// (graph save validation, connection checks, UI) derives from this so a new
// wire type never has to be hunted down in per-file duplicates.
export const WIRE_TYPES: readonly WireType[] = ["image", "video", "audio", "text", "document", "midi", "structured"];

// A named input role on a model. Persisted as StudioEdge.targetHandle.
export type ModelInputRole = {
  role: string;
  enabled?: boolean; // false = mapped but gated: UI shows unavailable, execution rejects
  disabledReason?: string;
  accepts: WireType[];
  min: number; // 0 = optional
  max: number | null; // assets bound to the role; null = unbounded
  required: boolean; // run-time badge + pre-run validation
  ordered?: boolean; // order is semantic (composition clipOrder)
  frames?: boolean; // VID: frame role (first/last frame) - drives endpoint resolution
  primary?: boolean; // VID: the def's primary reference_images role (edit family)
  // Machine-readable execution mapping: the provider/execution field(s) this
  // role feeds, by binding count where the mode depends on it.
  mapping:
    | { kind: "field"; field: string } // role assets -> one array/scalar field
    | { kind: "byCount"; one: { field: string }; many: { field: string } } // count-dependent field choice
    | { kind: "promptContext" } // concatenated upstream text -> prompt/text
    | { kind: "composeClips" }; // ordered composition tracks
  doc: string;
};

// A node has exactly ONE output. "media" kinds resolve per node state:
// upload resolves from the chosen asset's kind; preview resolves from its
// latest run's asset kind. Until resolved the UI must show the output as
// unknown/non-connectable - never assume video.
export type ModelOutput =
  | { type: WireType; doc: string }
  | { type: "resolvable"; resolvesFrom: "assetId" | "latestRunAsset"; candidates: WireType[]; doc: string };

export type ModelCapabilities = {
  contract?: CapabilityContract;
  inputs: ModelInputRole[];
  output: ModelOutput;
  // Mutually exclusive role GROUPS: at most one group may be bound per run
  // (e.g. Seedance first/last-frame scenario vs each reference scenario).
  exclusiveGroups?: string[][];
  unsupportedModes?: string[]; // documented provider modes this adapter does NOT implement
  // VID: which generation endpoint families the model declares (registry
  // textModel/editModel/refModel/videoModel/framesModel presence). With
  // endpointRequirements this lets consumers resolve the active mode from
  // current bindings - same order as the server validator.
  // Each family lists the media roles WIRED on it (provider field exists
  // there): a bound role missing from a family's list rules that family out,
  // exactly like the server pickEndpoint per-endpoint field check.
  endpointModes?: Partial<Record<"text" | "edit" | "ref" | "video" | "frames", string[]>>;
  // Endpoint-resolved readiness (video registry): for each declared media
  // endpoint family, the roles that family requires. Consumers resolve the
  // active endpoint from current bindings (same order as the server
  // validator - endpointForRoles in video-models) and report THESE as
  // missing; roles on inactive endpoints stay optional. This is readiness by
  // resolved mode, not globally relaxed or tightened role flags.
  endpointRequirements?: Partial<
    Record<"edit" | "ref" | "video" | "frames", { role: string; wire: WireType; min: number; max: number }[]>
  >;
};

import { chatModel } from "../chat-models.js";

const promptContext = (doc: string, fieldNote?: string): ModelInputRole => ({
  role: "prompt_context",
  accepts: ["text"],
  min: 0,
  max: null,
  required: false,
  mapping: { kind: "promptContext" },
  doc: fieldNote ? `${doc} (${fieldNote})` : doc,
});

const textOnlyOut = (type: WireType, doc: string): ModelOutput => ({ type, doc });

const TEXT_ONLY_AUDIO = (doc: string): ModelCapabilities => ({
  inputs: [promptContext(doc)],
  output: textOnlyOut("audio", "Generated audio asset."),
});

const LLM_CAPABILITIES: ModelCapabilities = {
  inputs: [promptContext("Upstream text/LLM context (replaces the node's own prompt while connected)")],
  output: textOnlyOut("text", "Generated text (feeds prompt_context and preview text cards)."),
};

// Per-media-kind LLM input roles, generated from the registry's verified
// mediaInputs (chat-models.ts, docs fetched 2026-11-09): one socket per
// documented media kind, none for kinds the exact endpoint does not document
// (claude-messages documents no media input, so claude stays text-only).
// Role caps are APP policy (same 10-per-role precedent as images), never a
// provider claim - the docs state no per-kind count limits.
const LLM_MEDIA_ROLES: Record<"image" | "video" | "audio" | "document", ModelInputRole> = {
  image: {
    role: "images",
    accepts: ["image"],
    min: 0,
    max: 10,
    required: false,
    mapping: { kind: "field", field: "images" },
    doc: "Reference images the model can see (jpeg/png/webp/gif, <=32MiB each; app cap 10).",
  },
  video: {
    role: "videos",
    accepts: ["video"],
    min: 0,
    max: 10,
    required: false,
    mapping: { kind: "field", field: "videos" },
    doc: "Reference videos the model can see (app cap 10; upload pipeline caps apply).",
  },
  audio: {
    role: "audios",
    accepts: ["audio"],
    min: 0,
    max: 10,
    required: false,
    mapping: { kind: "field", field: "audios" },
    doc: "Reference audio the model can hear (app cap 10; upload pipeline caps apply).",
  },
  document: {
    role: "documents",
    accepts: ["document"],
    min: 0,
    max: 10,
    required: false,
    mapping: { kind: "field", field: "documents" },
    doc: "Reference documents the model can read (PDF, <=32MiB each; app cap 10).",
  },
};

// Role order is stable and matches the dispatch order: images, videos,
// audios, documents (registry mediaInputs order), then prompt context last.
const LLM_MEDIA_ROLE_ORDER = ["image", "video", "audio", "document"] as const;

// Per-model LLM contract from the registry: a socket per verified media
// input kind; anything else (including unqualified/hidden models) keeps the
// text-only contract (never a guessed port).
export function llmCapabilitiesFor(modelId: string): ModelCapabilities {
  const def = chatModel(modelId);
  const mediaInputs = def?.mediaInputs ?? [];
  return withAuditedContract(modelId, {
    inputs: [
      ...LLM_MEDIA_ROLE_ORDER.filter((kind) => mediaInputs.includes(kind)).map((kind) => LLM_MEDIA_ROLES[kind]),
      promptContext("Upstream text/LLM context (replaces the node's own prompt while connected)"),
      {
        role: "structured_context",
        accepts: ["structured"],
        min: 0,
        max: null,
        required: false,
        mapping: { kind: "promptContext" },
        doc: "Explicit returned function requests as JSON input data. Never executes a function.",
      },
    ],
    output: textOnlyOut("text", "Generated text (feeds prompt_context and preview text cards)."),
  });
}

// ---- Local composition ----------------------------------------------------
// Supervisor admission contract: clips 1..32 (compose-supervisor MAX_INPUTS).
export const COMPOSE_CAPABILITIES: ModelCapabilities = {
  inputs: [
    {
      role: "clips",
      accepts: ["image", "video", "audio", "text"],
      min: 1,
      max: 32,
      required: true,
      ordered: true,
      mapping: { kind: "composeClips" },
      doc: "Ordered composition inputs: image/video nodes, voice/sfx/bgm audio, text cards, uploads, nested previews. Order = parameters.clipOrder, then stable incoming edge order.",
    },
  ],
  output: {
    type: "resolvable",
    resolvesFrom: "latestRunAsset",
    candidates: ["video", "audio"],
    doc: "Composed asset: video mp4, or audio when no visual track. Resolves from the latest run's asset kind; unknown/non-connectable before that.",
  },
};

// ---- Image models (ALL derived from the image-models registry) ------------
// One generic capability contract per registry def: reference_images role from
// maxRefs/refsRequired/refField, prompt context from the prompt limits, single
// image output. No per-model capability branches: a new registry row gets its
// contract here automatically. Docs provenance lives on the registry def.
export function imageCapabilitiesFor(def: ImageModelDef): ModelCapabilities {
  const inputs: ModelInputRole[] = [];
  if (def.maxRefs > 0 && def.refField) {
    inputs.push({
      role: "reference_images",
      accepts: ["image"],
      min: def.refsRequired ? 1 : 0,
      max: def.maxRefs,
      required: !!def.refsRequired,
      mapping: { kind: "field", field: def.refField },
      doc: def.refsRequired
        ? `1-${def.maxRefs} input/reference images (required; provider field ${def.refField}${def.refSingle ? ", single URL" : ""}).`
        : `0-${def.maxRefs} reference/input images (provider field ${def.refField}); run requires a prompt.`,
    });
  }

  // Extra reference roles (mask / dual base-image): same generic derivation,
  // one capabilities entry per registry-declared role - no per-model branches.
  for (const er of def.extraRefRoles ?? []) {
    inputs.push({
      role: er.role,
      accepts: ["image"],
      min: er.min,
      max: er.max,
      required: er.required,
      mapping: { kind: "field", field: er.field },
      doc: `${er.label}: ${er.required ? "required" : "optional"}, max ${er.max} (provider field ${er.field}).`,
    });
  }

  inputs.push(
    promptContext(
      "Text context feeding the prompt",
      `prompt required at run${def.maxPrompt ? `, <=${def.maxPrompt} chars` : ""}${def.minPrompt ? `, >=${def.minPrompt} chars` : ""}`,
    ),
  );
  return {
    inputs,
    output: textOnlyOut("image", def.refsRequired ? "Edited image asset." : "Generated image asset."),
    ...(def.unsupportedModes?.length ? { unsupportedModes: [...def.unsupportedModes] } : {}),
  };
}

// ---- Video models (ALL derived from the video-models registry) ------------
// One generic capability contract per registry def: primary reference_images
// role from maxRefs/refsRequired/refField, every extraRefRoles entry (frames,
// reference videos/audios) with its docs-verified wire type and caps,
// exclusiveGroups and unsupportedModes straight from the def. No per-model
// capability branches: a new registry row gets its contract here
// automatically. Docs provenance lives on the registry def.
export function videoCapabilitiesFor(def: VideoModelDef): ModelCapabilities {
  const inputs: ModelInputRole[] = [];
  if (def.maxRefs > 0 && def.refField) {
    inputs.push({
      role: "reference_images",
      accepts: ["image"],
      min: def.refsRequired ? 1 : 0,
      max: def.maxRefs,
      required: !!def.refsRequired,
      primary: true,
      mapping: { kind: "field", field: def.refField },
      doc: def.refsRequired
        ? `1-${def.maxRefs} input/reference images (required; provider field ${def.refField}${def.refSingle ? ", single URL" : ""}).`
        : `0-${def.maxRefs} reference/input images (provider field ${def.refField}).`,
    });
  }

  // Endpoint-relative requiredness: a role is capability-required only when
  // the model has exactly ONE RESOLVED media endpoint (no text endpoint and
  // every declared endpoint kind resolves to the same provider endpoint id -
  // e.g. Kling 2.1 declares editModel and framesModel on the same endpoint),
  // so every valid run must satisfy it. On multi-mode models (wan-2.6/flash,
  // seedance) the run-time validator enforces requiredness per resolved
  // endpoint; marking alternative-mode roles required here would block every
  // valid single-mode binding (HIS review 2026-11-09).
  const resolvedEndpoints = new Set([def.editModel, def.refModel, def.videoModel, def.framesModel].filter(Boolean));
  const singleMode = !def.textModel && resolvedEndpoints.size === 1;
  for (const er of def.extraRefRoles ?? []) {
    const required = er.required && singleMode;
    inputs.push({
      role: er.role,
      accepts: [er.wire],
      min: required ? er.min : 0,
      max: er.max,
      required,
      ...(er.ordered ? { ordered: true } : {}),
      ...(er.frames ? { frames: true } : {}),
      mapping: { kind: "field", field: er.field },
      doc: `${er.label}: ${er.required ? "required" : "optional"}, max ${er.max} (provider field ${er.field}${er.media ? `; ${er.media.types.join("/")}${er.media.maxBytes ? `, <=${Math.round(er.media.maxBytes / 1_000_000)}MB` : ""}` : ""}).`,
    });
  }

  inputs.push(
    promptContext(
      "Text context feeding the prompt",
      `prompt ${def.promptRequired === false ? "optional" : "required"} at run${def.maxPrompt ? `, <=${def.maxPrompt} chars` : ""}${def.minPrompt ? `, >=${def.minPrompt} chars` : ""}`,
    ),
  );
  // Per-endpoint-family required roles for resolved-mode readiness. The
  // primary reference_images role rides the edit family; extra roles ride
  // whichever families their wire field exists on (frames falls back to the
  // edit field, same as the server builder).
  const endpointRequirements: NonNullable<ModelCapabilities["endpointRequirements"]> = {};
  const families: ["edit" | "ref" | "video" | "frames", string | undefined][] = [
    ["edit", def.editModel],
    ["ref", def.refModel],
    ["video", def.videoModel],
    ["frames", def.framesModel],
  ];
  for (const [ek, endpointId] of families) {
    if (!endpointId) continue;
    const reqs: { role: string; wire: WireType; min: number; max: number }[] = [];
    if (ek === "edit" && def.maxRefs > 0 && def.refField && def.refsRequired)
      reqs.push({ role: "reference_images", wire: "image", min: 1, max: def.maxRefs });
    for (const er of def.extraRefRoles ?? []) {
      const field = er.fields?.[ek] ?? (ek === "frames" ? er.fields?.edit : undefined) ?? (er.fields ? null : er.field);
      if (field && er.required) reqs.push({ role: er.role, wire: er.wire, min: er.min, max: er.max });
    }

    if (reqs.length) endpointRequirements[ek] = reqs;
  }

  return {
    inputs,
    output: textOnlyOut("video", "Generated video asset (mp4)."),
    ...(def.exclusiveGroups?.length ? { exclusiveGroups: def.exclusiveGroups.map((g) => [...g]) } : {}),
    ...(def.unsupportedModes?.length ? { unsupportedModes: [...def.unsupportedModes] } : {}),
    ...(Object.keys(endpointRequirements).length ? { endpointRequirements } : {}),
    endpointModes: (() => {
      // Mirrors the server roleField rule exactly: an explicit fields map
      // wires the role only on the listed families (frames inherits edit); no
      // fields map wires it on EVERY family (including text). The primary
      // reference_images role is sent as refField unconditionally, so it
      // rides every family too.
      const wired = (ek: "text" | "edit" | "ref" | "video" | "frames"): string[] => {
        const out: string[] = [];
        if (def.maxRefs > 0 && def.refField) out.push("reference_images");
        for (const er of def.extraRefRoles ?? []) {
          const f = er.fields?.[ek] ?? (ek === "frames" ? er.fields?.edit : undefined) ?? (er.fields ? null : er.field);
          if (f) out.push(er.role);
        }

        return out;
      };
      return {
        ...(def.textModel ? { text: wired("text") } : {}),
        ...(def.editModel ? { edit: wired("edit") } : {}),
        ...(def.refModel ? { ref: wired("ref") } : {}),
        ...(def.videoModel ? { video: wired("video") } : {}),
        ...(def.framesModel ? { frames: wired("frames") } : {}),
      };
    })(),
  };
}

// Per-model map. LLM models are enumerated explicitly in catalog.ts from
// CHAT_MODELS (no frontend name-pattern guessing).
export const MODEL_CAPABILITIES: Record<string, ModelCapabilities> = {
  // Image models: derived from the registry (imageCapabilitiesFor).
  ...Object.fromEntries(IMAGE_MODELS.map((m) => [m.id, imageCapabilitiesFor(m)])),
  // Video models: derived from the registry (videoCapabilitiesFor). The
  // Seedance contract this replaces is reproduced by the registry def
  // (same roles, caps, exclusive groups and docs-verified media notes).
  ...Object.fromEntries(VIDEO_MODELS.map((m) => [m.id, videoCapabilitiesFor(m)])),
  "elevenlabs/text-to-speech-turbo-2-5": TEXT_ONLY_AUDIO("Text to speak (<=5000 chars)"),
  "elevenlabs/sound-effect-v2": TEXT_ONLY_AUDIO("Effect description (<=5000 chars)"),
  "ai-music-api/generate": TEXT_ONLY_AUDIO("Text context (title fallback, style, lyrics)"),
  // ---- Flows-parity operation models (docs fetched live 2026-11-05) ----
  "topaz/image-upscale": {
    inputs: [
      {
        role: "source_image",
        accepts: ["image"],
        min: 1,
        max: 1,
        required: true,
        mapping: { kind: "field", field: "image_url" },
        doc: "Image to upscale (jpeg/png/webp, <=10MB). https://docs.kie.ai/market/topaz/image-upscale",
      },
    ],
    output: { type: "image", doc: "Upscaled image; documented factors 1, 2 or 4." },
  },
  "topaz/video-upscale": {
    inputs: [
      {
        role: "source_video",
        accepts: ["video"],
        min: 1,
        max: 1,
        required: true,
        mapping: { kind: "field", field: "video_url" },
        doc: "Video to upscale (mp4/mov/mkv, <=50MB). https://docs.kie.ai/market/topaz/video-upscale",
      },
    ],
    output: { type: "video", doc: "Upscaled video; factor 1, 2 or 4." },
  },
  "volcengine/video-to-video-lip-sync": {
    inputs: [
      {
        role: "source_video",
        accepts: ["video"],
        min: 1,
        max: 1,
        required: true,
        mapping: { kind: "field", field: "video_url" },
        doc: "Source video (mp4/mov/mkv <=500MB, 360p-1080p, 24-60fps, 1-30Mbps). https://docs.kie.ai/market/volcengine/video-to-video-lip-sync",
      },
      {
        role: "speech_audio",
        accepts: ["audio"],
        min: 1,
        max: 1,
        required: true,
        mapping: { kind: "field", field: "audio_url" },
        doc: "Speech audio (mp3/wav/aac/m4a/ogg <=10MB, >1s, <=240s lite / <=210s basic).",
      },
    ],
    output: { type: "video", doc: "Lip-synced video (mode lite|basic)." },
  },
  "infinitalk/from-audio": {
    inputs: [
      {
        role: "source_image",
        accepts: ["image"],
        min: 1,
        max: 1,
        required: true,
        mapping: { kind: "field", field: "image_url" },
        doc: "Portrait image (jpeg/png/webp <=10MB). https://docs.kie.ai/market/infinitalk/from-audio",
      },
      {
        role: "speech_audio",
        accepts: ["audio"],
        min: 1,
        max: 1,
        required: true,
        mapping: { kind: "field", field: "audio_url" },
        doc: "Speech audio (mp3/wav/aac/m4a/ogg <=10MB, <=15s).",
      },
      promptContext("Prompt text (REQUIRED, <=5000 chars)"),
    ],
    output: { type: "video", doc: "Talking-photo video (480p|720p)." },
  },
  // nsfw_checker is never sent: provider default false (no additional filtering)
  // matches the owner's approved posture (user phonemsg-01M6HV7FFKCG0JAYV9BQY89CTA,
  // 2026-11-03: "We can turn off nsfw"), and the WAN API schema ignore-lists the
  // property anyway. reference_image stays gated: alpha is not verifiable from
  // probed metadata and the provider rejects alpha PNGs.
  "wan/2-7-videoedit": {
    inputs: [
      {
        role: "source_video",
        accepts: ["video"],
        min: 1,
        max: 1,
        required: true,
        mapping: { kind: "field", field: "video_url" },
        doc: "Source video (mp4/mov <=100MB, 2-10s, 240-4096px, aspect 1:8-8:1). https://docs.kie.ai/market/wan/2-7-videoedit",
      },
      {
        role: "reference_image",
        enabled: false,
        disabledReason: "参照画像はアルファチャンネルを検証できないため現在利用できません。",
        accepts: ["image"],
        min: 0,
        max: 1,
        required: false,
        mapping: { kind: "field", field: "reference_image" },
        doc: "Optional reference image (jpeg/jpg/png no-alpha/webp, 240-8000px). Gated: alpha not verifiable from probed metadata.",
      },
      promptContext("Edit instruction text (optional, <=5000 chars)"),
    ],
    output: { type: "video", doc: "Edited video (720p|1080p)." },
  },
  "local/ffmpeg-compose": COMPOSE_CAPABILITIES,
};

for (const [id, caps] of Object.entries(MODEL_CAPABILITIES)) MODEL_CAPABILITIES[id] = withAuditedContract(id, caps);

export const LLM_MODEL_CAPABILITIES = LLM_CAPABILITIES;

// Static nodes (no model id): text -> output "text", no inputs; upload ->
// output { type:"resolvable", resolvesFrom:"assetId", candidates:["image","video","audio","document"] },
// unknown/non-connectable until an asset is chosen.
export const UPLOAD_OUTPUT: ModelOutput = {
  type: "resolvable",
  resolvesFrom: "assetId",
  candidates: ["image", "video", "audio", "document", "midi"],
  doc: "The chosen asset's kind.",
};

export const TEXT_OUTPUT: ModelOutput = { type: "text", doc: "Static text." };

// ---------------------------------------------------------------------------
// Role-keyed input resolution: binds DIRECT incoming edges to roles.
// An edge binds to edge.targetHandle when that role exists on the target
// model; otherwise legacy resolution applies (below). Each bound edge
// contributes at most one asset (current execution: one asset per generation
// node run; uploads reference one asset), so role asset count == bound
// media edge count today. If multi-asset runs ever ship, count ASSETS here.
// ---------------------------------------------------------------------------
export type RoleBinding = { role: string; edgeId: string; sourceNodeId: string };

// Deterministic LEGACY (handleless edge) resolution. Behavior-preserving for
// Seedance image edges (the pre-contract adapter sent 1 image -> first_frame,
// 2+ -> reference_image_urls): the graph-level rule is applied by the caller,
// which passes the legacy image-edge count.
export function legacyRoleFor(modelId: string, sourceType: WireType, legacyImageEdgeCount: number): string | null {
  const caps = MODEL_CAPABILITIES[modelId];
  if (!caps) return null;
  if (modelId === "bytedance/seedance-2-5") {
    // Only image references and text context were supported by the
    // pre-contract adapter. Handleless video/audio edges previously had NO
    // effect - they must NOT gain new meaning: null -> visibly invalid.
    if (sourceType === "image") return legacyImageEdgeCount === 1 ? "first_frame" : "reference_images";
    if (sourceType === "text") return "prompt_context";
    return null;
  }

  // Every other model has at most one role per accepted wire type.
  const matches = caps.inputs.filter((r) => r.accepts.includes(sourceType));
  return matches.length === 1 ? matches[0].role : null; // ambiguous -> null -> visibly invalid, never a guess
}
