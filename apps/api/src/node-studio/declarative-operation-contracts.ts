import type { CapabilityTransport } from "./capability-transport.js";
import type {
  CapabilityContract,
  ContractInputRole,
  ContractRequestBinding,
  ContractSchema,
  ContractSetting,
} from "./capability-contract.js";

// Current operation declarations. No executable provider/model branches live
// here: the shared evaluator builds each entire v2 request from these bindings.
// Catalog integration must retain v1 unless an explicit complete v2 mode is
// selected. Source qualifications are not claims of paid/account testing.
export type DeclarativeOperation = {
  id: string;
  label: string;
  kind: "image" | "video" | "voice";
  maker: string;
  contract: CapabilityContract;
  billing: "common-task-actual-credits";
  availability: "documented-offering-account-untested";
  sourceUrls: readonly string[];
};

const COMMON = "https://docs.kie.ai/market/common/get-task-detail";

export const COMMON_TASK_TRANSPORT: CapabilityTransport = {
  id: "kie-common-task",
  create: {
    route: { path: "/api/v1/jobs/createTask", method: "POST", body: "model-input" },
    response: {
      root: "data",
      taskIdPath: "payload.taskId",
      states: [
        {
          state: "waiting",
          when: {
            type: "object",
            required: ["raw", "payload"],
            properties: {
              raw: { type: "object", required: ["code"], properties: { code: { const: 200 } } },
              payload: {
                type: "object",
                required: ["taskId"],
                properties: { taskId: { type: "string", minLength: 1 } },
              },
            },
          },
        },
      ],
    },
  },
  poll: {
    route: { path: "/api/v1/jobs/recordInfo", method: "GET" },
    taskIdField: "taskId",
    response: {
      root: "data",
      decodeJsonPaths: ["resultJson"],
      creditsPath: "payload.creditsConsumed",
      states: [
        {
          state: "success",
          when: {
            type: "object",
            required: ["payload"],
            properties: {
              payload: { type: "object", required: ["state"], properties: { state: { const: "success" } } },
            },
          },
        },
        {
          state: "fail",
          when: {
            type: "object",
            required: ["payload"],
            properties: { payload: { type: "object", required: ["state"], properties: { state: { const: "fail" } } } },
          },
        },
        {
          state: "waiting",
          when: {
            type: "object",
            required: ["payload"],
            properties: {
              payload: {
                type: "object",
                required: ["state"],
                properties: { state: { enum: ["waiting", "queuing", "generating"] } },
              },
            },
          },
        },
      ],
    },
  },
};

const IMG = ["image/jpeg", "image/png", "image/webp"];
const VIDEO = ["video/mp4", "video/quicktime"];

const string = (minLength = 0, maxLength?: number): ContractSchema => ({
  type: "string",
  minLength,
  ...(maxLength === undefined ? {} : { maxLength }),
});

const bind = (to: string, from: string, required = false, shape: "one" | "many" = "one"): ContractRequestBinding => ({
  to,
  from,
  shape,
  required,
});

const setting = (
  key: string,
  label: string,
  schema: ContractSchema,
  control: ContractSetting["control"],
  required = false,
  defaultValue?: unknown,
): ContractSetting => ({
  key,
  label,
  schema,
  control,
  ...(required ? { required } : {}),
  ...(defaultValue === undefined ? {} : { default: defaultValue }),
});

const enumSetting = (key: string, label: string, values: readonly string[], required = false, def?: string) =>
  setting(key, label, { type: "string", enum: values }, "select", required, def);

const numericSetting = (
  key: string,
  label: string,
  minimum: number,
  maximum?: number,
  integer = false,
  required = false,
  def?: number,
) =>
  setting(
    key,
    label,
    { type: integer ? "integer" : "number", minimum, ...(maximum === undefined ? {} : { maximum }) },
    "number",
    required,
    def,
  );

const boolSetting = (key: string, label: string, def?: boolean) =>
  setting(key, label, { type: "boolean" }, "boolean", false, def);

const watermark = setting("watermark", "追加する透かしの文字（空欄で追加なし）", string(), "text", false, "");
const nsfw = boolSetting("nsfwChecker", "追加のNSFWフィルター（プロバイダーの制限は引き続き適用）", false);

function metadata(properties: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "object",
    properties: { status: { const: "verified" }, ...properties },
    required: ["status", ...Object.keys(properties)],
  };
}

function media(
  role: string,
  label: string,
  kind: "image" | "video" | "audio",
  formats: readonly string[],
  maxBytes?: number,
  meta?: Record<string, unknown>,
  max = 1,
  required = true,
): ContractInputRole {
  return {
    role,
    label,
    kind,
    required,
    acceptedFormats: formats,
    conversionPolicy: "reject",
    presentation: { kind: "media", references: [{ path: "", kind: "asset", accepts: [kind] }] },
    schema: {
      type: "array",
      minItems: required ? 1 : 0,
      maxItems: max,
      items: {
        type: "object",
        required: ["assetId", "kind", "contentType", "sizeBytes", ...(meta ? ["metadata"] : [])],
        properties: {
          assetId: { type: "string", format: "uuid" },
          kind: { const: kind },
          contentType: { enum: formats },
          sizeBytes: { type: "integer", minimum: 1, ...(maxBytes === undefined ? {} : { maximum: maxBytes }) },
          ...(meta ? { metadata: metadata(meta) } : {}),
        },
      },
    },
  };
}

function produced(
  role: string,
  label: string,
  models: readonly string[],
  maxTaskId = 1000,
  meta?: Record<string, unknown>,
): ContractInputRole {
  const result = media(role, label, "video", VIDEO, undefined, meta);
  const schema = result.schema as Record<string, any>;
  schema.items.required.push("lineage");
  schema.items.properties.lineage = {
    type: "object",
    required: ["provider", "providerModel", "taskId", "status"],
    properties: {
      provider: { const: "kie" },
      providerModel: { enum: models },
      taskId: { type: "string", minLength: 1, maxLength: maxTaskId },
      status: { const: "succeeded" },
    },
  };
  return result;
}

function contract(
  model: string,
  roles: ContractInputRole[],
  settings: ContractSetting[],
  bindings: ContractRequestBinding[],
  prompt?: { min?: number; max?: number; required: boolean },
): CapabilityContract {
  return {
    version: 2,
    transport: COMMON_TASK_TRANSPORT,
    modes: [{ id: "default", label: "標準" }],
    defaultMode: "default",
    roles,
    settings,
    ...(prompt
      ? {
          schema: {
            type: "object",
            ...(prompt.required ? { required: ["prompt"] } : {}),
            properties: {
              prompt: {
                type: "string",
                minLength: prompt.min ?? (prompt.required ? 1 : 0),
                ...(prompt.max === undefined ? {} : { maxLength: prompt.max }),
                ...(prompt.required ? { pattern: "\\S" } : {}),
              },
            },
          },
        }
      : {}),
    request: { model, bindings },
    outputs: [
      {
        name: "video",
        kind: "video",
        path: "payload.resultJson.resultUrls.*",
        primary: true,
        required: true,
        transport: "url",
      },
    ],
    qualifications: [
      {
        feature: "account-and-paid-execution",
        state: "unresolved",
        sources: [COMMON],
        note: "Documented offering and actual-credit task contract; no paid/account eligibility probe performed.",
      },
    ],
  };
}

function operation(
  id: string,
  label: string,
  maker: string,
  source: string,
  c: CapabilityContract,
): DeclarativeOperation {
  return {
    id,
    label,
    maker,
    kind: "video",
    billing: "common-task-actual-credits",
    availability: "documented-offering-account-untested",
    sourceUrls: [source, COMMON],
    contract: {
      ...c,
      qualifications: [
        {
          feature: "operation-wire-contract",
          state: "verified",
          sources: [source],
          note: "Exact current official createTask model and fields. Serialization and mock flow still require qualification.",
        },
        ...(c.qualifications ?? []),
      ],
    },
  };
}

const GROK = ["grok-imagine/text-to-video", "grok-imagine/image-to-video"];

const grokUpscale = contract(
  "grok-imagine/upscale",
  [produced("source_video", "完了済みGrok動画", GROK, 100)],
  [enumSetting("resolution", "解像度", ["720p", "1080p"], false, "720p")],
  [bind("task_id", "roles.source_video.*.lineage.taskId", true), bind("resolution", "settings.resolution")],
);

const grokExtend = contract(
  "grok-imagine/extend",
  [produced("source_video", "完了済みGrok動画", GROK, 100, { durationSeconds: { type: "number", minimum: 2 } })],
  [
    numericSetting("extendAt", "延長開始位置（秒）", 2, undefined, false, true, 2),
    enumSetting("extendSeconds", "延長する長さ（秒）", ["6", "10"], true),
  ],
  [
    bind("task_id", "roles.source_video.*.lineage.taskId", true),
    bind("prompt", "prompt", true),
    bind("extend_at", "settings.extendAt", true),
    bind("extend_times", "settings.extendSeconds", true),
  ],
  { required: true },
);

grokExtend.rules = [
  {
    kind: "range",
    id: "source_time",
    path: "settings.extendAt",
    min: 2,
    maxPath: "roles.source_video.0.metadata.durationSeconds",
    message: "延長開始位置は元の動画の範囲内で指定してください。",
  },
];

const veoExtend = contract(
  "veo/extend",
  [produced("source_video", "完了済みVeo3.1動画", ["veo-3-1"])],
  [
    enumSetting("tier", "延長モデル", ["fast", "quality", "lite"], false, "fast"),
    numericSetting("seed", "シード", 10000, 99999, true),
    watermark,
  ],
  [
    bind("task_id", "roles.source_video.*.lineage.taskId", true),
    bind("prompt", "prompt", true),
    bind("model", "settings.tier"),
    bind("seeds", "settings.seed"),
    bind("watermark", "settings.watermark"),
  ],
  { required: true },
);

veoExtend.outputs = [
  { name: "continuation", kind: "video", path: "payload.resultJson.resultUrls.*", primary: true, required: true },
  { name: "full_video", kind: "video", path: "payload.resultJson.fullResultUrls.*", primary: false },
];

veoExtend.qualifications = [
  ...veoExtend.qualifications!,
  {
    feature: "stitched-full-video",
    state: "unresolved",
    sources: ["https://docs.kie.ai/veo3-api/extend-video"],
    note: "Primary result is continuation only. Prose documents callback info.fullResultUrls, but inline callback omits that field; retain raw and named full_video only when explicitly returned. Never substitute continuation for full video.",
  },
];

const pixverseSettings = [
  enumSetting("quality", "解像度", ["360p", "540p", "720p", "1080p"], true),
  numericSetting("duration", "長さ（秒）", 1, 15, true, true),
  boolSetting("generateAudio", "音声を生成", false),
  numericSetting("seed", "シード", 0, 2147483647, true, true),
];

const pixBindings = [
  bind("prompt", "prompt", true),
  bind("quality", "settings.quality", true),
  bind("duration", "settings.duration", true),
  bind("generate_audio_switch", "settings.generateAudio"),
  bind("seed", "settings.seed", true),
];

const transition = contract(
  "pixverse-v6/transition",
  [
    media("first_frame", "開始画像", "image", IMG, 20_000_000),
    media("last_frame", "終了画像", "image", IMG, 20_000_000),
  ],
  pixverseSettings.map((s) => (s.key === "seed" ? { ...s, required: false } : s)),
  [
    ...pixBindings.map((b) => (b.to === "seed" ? { ...b, required: false } : b)),
    bind("first_frame_image_url", "roles.first_frame.*.url", true),
    bind("last_frame_image_url", "roles.last_frame.*.url", true),
  ],
  { required: true, min: 3, max: 5000 },
);

const pixExtend = contract("pixverse-v6/extend", [], pixverseSettings, pixBindings, {
  required: true,
  min: 3,
  max: 5000,
});

pixExtend.modes = [
  { id: "task", label: "完了済みPixVerse V6動画" },
  { id: "video", label: "動画ファイル" },
];

pixExtend.defaultMode = "task";

const taskRole = produced("source_task", "完了済みPixVerse V6動画", [
  "pixverse-v6/text-to-video",
  "pixverse-v6/image-to-video",
  "pixverse-v6/transition",
  "pixverse-v6/extend",
]);

taskRole.when = { type: "object", properties: { mode: { const: "task" } }, required: ["mode"] };

const urlRole = media("source_video", "元動画", "video", VIDEO);

urlRole.when = { type: "object", properties: { mode: { const: "video" } }, required: ["mode"] };

pixExtend.roles = [taskRole, urlRole];

delete pixExtend.request;

pixExtend.requestsByMode = {
  task: {
    model: "pixverse-v6/extend",
    bindings: [...pixBindings, bind("taskId", "roles.source_task.*.lineage.taskId", true)],
  },
  video: {
    model: "pixverse-v6/extend",
    bindings: [...pixBindings, bind("video_url", "roles.source_video.*.url", true)],
  },
};

function wanAnimate(model: string, replace: boolean) {
  return contract(
    model,
    [
      media(
        "source_video",
        "モーション動画",
        "video",
        [...VIDEO, "video/x-matroska"],
        replace ? 10_000_000 : 100_000_000,
      ),
      media("source_image", "人物画像", "image", IMG, replace ? 10_000_000 : 5_000_000),
    ],
    [
      enumSetting(
        "resolution",
        "解像度",
        replace ? ["480p", "580p", "720p"] : ["720p"],
        false,
        replace ? "480p" : "720p",
      ),
      nsfw,
    ],
    [
      bind("video_url", "roles.source_video.*.url", true),
      bind("image_url", "roles.source_image.*.url", true),
      bind("resolution", "settings.resolution"),
      bind("nsfw_checker", "settings.nsfwChecker"),
    ],
  );
}

const motion26 = contract(
  "kling-2.6/motion-control",
  [
    media("source_image", "人物画像", "image", ["image/jpeg", "image/png"], 10_000_000, {
      width: { type: "integer", exclusiveMinimum: 300 },
      height: { type: "integer", exclusiveMinimum: 300 },
      aspectRatio: { type: "number", minimum: 0.4, maximum: 2.5 },
    }),
    media("source_video", "モーション動画", "video", VIDEO, 100_000_000, {
      durationSeconds: { type: "number", minimum: 3, maximum: 30 },
    }),
  ],
  [
    enumSetting("orientation", "人物の向きの基準", ["image", "video"], true),
    enumSetting("resolution", "解像度", ["720p", "1080p"], true),
  ],
  [
    bind("input_urls", "roles.source_image.*.url", true, "many"),
    bind("video_urls", "roles.source_video.*.url", true, "many"),
    bind("prompt", "prompt"),
    bind("character_orientation", "settings.orientation", true),
    bind("mode", "settings.resolution", true),
  ],
  { required: false, max: 2500 },
);

motion26.rules = [
  {
    kind: "range",
    id: "image_orientation_duration",
    when: {
      type: "object",
      properties: {
        settings: { type: "object", properties: { orientation: { const: "image" } }, required: ["orientation"] },
      },
      required: ["settings"],
    },
    path: "roles.source_video.*.metadata.durationSeconds",
    max: 10,
    message: "画像の向きを使う場合、元動画は10秒以内です。",
  },
];

const motion30 = contract(
  "kling-3.0/motion-control",
  [
    media("source_image", "人物画像", "image", ["image/jpeg", "image/png"], 10_000_000, {
      width: { type: "integer", exclusiveMinimum: 340 },
      height: { type: "integer", exclusiveMinimum: 340 },
      aspectRatio: { type: "number", minimum: 0.4, maximum: 2.5 },
    }),
    media("source_video", "モーション動画", "video", VIDEO, 100_000_000, {
      width: { type: "integer", exclusiveMinimum: 340 },
      height: { type: "integer", exclusiveMinimum: 340 },
      aspectRatio: { type: "number", minimum: 0.4, maximum: 2.5 },
      durationSeconds: { type: "number", minimum: 3, maximum: 30 },
    }),
  ],
  [
    enumSetting("resolution", "解像度", ["720p", "1080p"], false, "720p"),
    enumSetting("orientation", "人物の向きの基準", ["video", "image"], false, "video"),
  ],
  [
    bind("input_urls", "roles.source_image.*.url", true, "many"),
    bind("video_urls", "roles.source_video.*.url", true, "many"),
    bind("prompt", "prompt"),
    bind("mode", "settings.resolution"),
    bind("character_orientation", "settings.orientation"),
  ],
  { required: false, max: 2500 },
);

const runwayExtend = contract(
  "runway/extend-ai-video",
  [produced("source_video", "完了済みRunway動画", ["runway"])],
  [enumSetting("quality", "解像度", ["720p", "1080p"], true), watermark],
  [
    bind("task_id", "roles.source_video.*.lineage.taskId", true),
    bind("prompt", "prompt", true),
    bind("quality", "settings.quality", true),
    bind("watermark", "settings.watermark"),
  ],
  { required: true },
);

const happyEdit = contract(
  "happyhorse/video-edit",
  [
    media("source_video", "編集する動画", "video", VIDEO, 100_000_000, {
      durationSeconds: { type: "number", minimum: 3, maximum: 60 },
      width: { type: "integer", minimum: 320, maximum: 2160 },
      height: { type: "integer", minimum: 320, maximum: 2160 },
      aspectRatio: { type: "number", minimum: 0.4, maximum: 2.5 },
      fpsValue: { type: "number", exclusiveMinimum: 8 },
    }),
    media(
      "reference_images",
      "参照画像（最大5枚）",
      "image",
      IMG,
      10_000_000,
      {
        width: { type: "integer", minimum: 300 },
        height: { type: "integer", minimum: 300 },
        aspectRatio: { type: "number", minimum: 0.4, maximum: 2.5 },
      },
      5,
      false,
    ),
  ],
  [
    enumSetting("resolution", "解像度", ["720p", "1080p"], false, "1080p"),
    enumSetting("audioSetting", "音声", ["auto", "origin"], false, "auto"),
    numericSetting("seed", "シード", 0, 2147483647, true, false, 0),
  ],
  [
    bind("prompt", "prompt", true),
    bind("video_url", "roles.source_video.*.url", true),
    bind("reference_image", "roles.reference_images.*.url", false, "many"),
    bind("resolution", "settings.resolution"),
    bind("audio_setting", "settings.audioSetting"),
    bind("seed", "settings.seed"),
  ],
  { required: true, max: 5000 },
);

const wanEdit = contract(
  "wan/2-7-videoedit",
  [
    media("source_video", "編集する動画", "video", VIDEO, 100_000_000, {
      durationSeconds: { type: "number", minimum: 2, maximum: 10 },
      width: { type: "integer", minimum: 240, maximum: 4096 },
      height: { type: "integer", minimum: 240, maximum: 4096 },
      aspectRatio: { type: "number", minimum: 0.125, maximum: 8 },
    }),
    media(
      "reference_image",
      "参照画像（アルファチャンネルなし）",
      "image",
      IMG,
      undefined,
      {
        width: { type: "integer", minimum: 240, maximum: 8000 },
        height: { type: "integer", minimum: 240, maximum: 8000 },
        aspectRatio: { type: "number", minimum: 0.125, maximum: 8 },
        hasAlpha: { const: false },
      },
      1,
      false,
    ),
  ],
  [
    setting("negativePrompt", "ネガティブプロンプト", string(0, 500), "text"),
    enumSetting("resolution", "解像度", ["720p", "1080p"], false, "1080p"),
    enumSetting("aspectRatio", "アスペクト比", ["16:9", "9:16", "1:1", "4:3", "3:4"]),
    setting(
      "duration",
      "長さ（0は元動画と同じ）",
      { type: "integer", anyOf: [{ const: 0 }, { minimum: 2, maximum: 10 }] },
      "number",
      false,
      0,
    ),
    enumSetting("audioSetting", "音声", ["auto", "origin"], false, "auto"),
    boolSetting("promptExtend", "プロンプトを拡張", true),
    boolSetting("addWatermark", "AI generatedの透かしを追加", false),
    numericSetting("seed", "シード", 0, 2147483647, true),
    nsfw,
  ],
  [
    bind("video_url", "roles.source_video.*.url", true),
    bind("reference_image", "roles.reference_image.*.url"),
    bind("prompt", "prompt"),
    bind("negative_prompt", "settings.negativePrompt"),
    bind("resolution", "settings.resolution"),
    bind("aspect_ratio", "settings.aspectRatio"),
    bind("duration", "settings.duration"),
    bind("audio_setting", "settings.audioSetting"),
    bind("prompt_extend", "settings.promptExtend"),
    bind("watermark", "settings.addWatermark"),
    bind("seed", "settings.seed"),
    bind("nsfw_checker", "settings.nsfwChecker"),
  ],
  { required: false, max: 5000 },
);

// SOC owns the shared element schema/projection. Inject its exported constants
// at catalog assembly, avoiding a circular audited-model-contracts import.
export function klingOmniTransformation(
  elementSchema: ContractSchema,
  elementBindings: readonly ContractRequestBinding[],
  elementRules: readonly import("./capability-contract.js").ContractRule[] = [],
): DeclarativeOperation {
  const imageWhen = { type: "object", required: ["mode"], properties: { mode: { const: "video_images" } } };
  const videoWhen = { type: "object", required: ["mode"], properties: { mode: { const: "video_only" } } };
  const images = media(
    "reference_images",
    "参照画像（最大4枚）",
    "image",
    ["image/jpeg", "image/png"],
    50_000_000,
    {
      width: { type: "integer", minimum: 300 },
      height: { type: "integer", minimum: 300 },
      aspectRatio: { type: "number", minimum: 0.4, maximum: 2.5 },
    },
    4,
  );
  images.when = imageWhen;
  const c = contract(
    "kling-3.0-omni/transformation",
    [
      media("source_video", "編集する動画", "video", VIDEO, 200_000_000, {
        durationSeconds: { type: "number", minimum: 3, maximum: 15.5 },
        width: { type: "integer", minimum: 700, maximum: 4553 },
        height: { type: "integer", minimum: 700, maximum: 4553 },
        pixelCount: { type: "number", maximum: 8294400 },
        aspectRatio: { type: "number", minimum: 0.4, maximum: 2 },
        fpsValue: { type: "number", minimum: 24, maximum: 60 },
      }),
      images,
      {
        role: "elements",
        label: "名前付きの被写体",
        kind: "structured",
        schema: elementSchema,
        presentation: {
          kind: "structured",
          references: [
            { path: "element_input_urls.*", kind: "asset", accepts: ["image", "video"] },
            { path: "element_input_audio_urls.*", kind: "asset", accepts: ["audio"] },
          ],
        },
      },
    ],
    [
      enumSetting("resolution", "解像度", ["720p", "1080p", "4k"], false, "720p"),
      { ...enumSetting("videoAspectRatio", "アスペクト比", ["auto"], false, "auto"), when: videoWhen },
      { ...enumSetting("imageAspectRatio", "アスペクト比", ["16:9", "9:16", "1:1"], false, "16:9"), when: imageWhen },
      { ...setting("duration", "長さ（秒）", { type: "string" }, "text"), when: imageWhen },
      // Prose explicitly requires false with a source video even though the
      // generated enum includes true. Do not offer a misleading audio toggle.
      setting("audio", "音声生成（元動画入力では無効）", { type: "boolean", const: false }, "boolean", false, false),
    ],
    [],
    { required: true, max: 3072 },
  );
  c.modes = [
    { id: "video_only", label: "動画のみ" },
    { id: "video_images", label: "動画と参照画像" },
  ];
  c.defaultMode = "video_only";
  const shared = [
    bind("prompt", "prompt", true),
    bind("video_urls", "roles.source_video.*.url", true, "many"),
    bind("resolution", "settings.resolution"),
    bind("audio", "settings.audio"),
    { to: "elements", from: "roles.elements.*", shape: "many" as const, map: elementBindings },
  ];
  delete c.request;
  c.requestsByMode = {
    video_only: {
      model: "kling-3.0-omni/transformation",
      bindings: [...shared, bind("aspect_ratio", "settings.videoAspectRatio")],
    },
    video_images: {
      model: "kling-3.0-omni/transformation",
      bindings: [
        ...shared,
        bind("image_urls", "roles.reference_images.*.url", true, "many"),
        bind("duration", "settings.duration"),
        bind("aspect_ratio", "settings.imageAspectRatio"),
      ],
    },
  };
  c.rules = [
    ...elementRules,
    {
      kind: "forEach",
      id: "transform_subject_media_shape",
      path: "roles.elements.*",
      message: "Each subject needs2-4 images or exactly1 video, never mixed.",
      rules: [
        {
          kind: "assert",
          id: "transform_subject_media_shape_item",
          message: "Each subject needs2-4 images or exactly1 video, never mixed.",
          schema: {
            type: "object",
            required: ["item"],
            properties: {
              item: {
                type: "object",
                required: ["element_input_urls"],
                properties: {
                  element_input_urls: {
                    anyOf: [
                      {
                        type: "array",
                        minItems: 2,
                        maxItems: 4,
                        items: { type: "object", required: ["kind"], properties: { kind: { const: "image" } } },
                      },
                      {
                        type: "array",
                        minItems: 1,
                        maxItems: 1,
                        items: { type: "object", required: ["kind"], properties: { kind: { const: "video" } } },
                      },
                    ],
                  },
                },
              },
            },
          },
        },
      ],
    },
    {
      kind: "unique",
      id: "element_names",
      paths: ["roles.elements.*.name"],
      message: "被写体の名前は重複できません。",
    },
  ];
  // The owning page's Video Input Only branch allows3video+4image subjects,
  // but its root image_urls prose forbids video subjects with image subjects.
  // Preserve the uncontested single-kind branches; do not silently choose one.
  c.qualifications = [
    ...(c.qualifications ?? []),
    {
      feature: "transformation-mixed-subject-policy",
      state: "unresolved",
      sources: ["https://docs.kie.ai/market/kling/v3-omni-transformation"],
      note: "The owning schema branch and root prose disagree on mixed video/image subjects. Use one subject kind until clarified.",
      when: {
        type: "object",
        required: ["roles"],
        properties: {
          roles: {
            type: "object",
            required: ["elements"],
            properties: {
              elements: {
                type: "array",
                allOf: [
                  {
                    contains: {
                      type: "object",
                      required: ["element_input_urls"],
                      properties: {
                        element_input_urls: {
                          type: "array",
                          contains: { type: "object", required: ["kind"], properties: { kind: { const: "image" } } },
                        },
                      },
                    },
                  },
                  {
                    contains: {
                      type: "object",
                      required: ["element_input_urls"],
                      properties: {
                        element_input_urls: {
                          type: "array",
                          contains: { type: "object", required: ["kind"], properties: { kind: { const: "video" } } },
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    },
  ];
  return operation(
    "kling-3.0-omni/transformation",
    "Kling 3.0 Omni 動画変換",
    "Kuaishou",
    "https://docs.kie.ai/market/kling/v3-omni-transformation",
    c,
  );
}

const draftRole = produced("source_video", "Seedance 2.5ドラフト", ["bytedance/seedance-2-5"]);

{
  const item = (draftRole.schema as Record<string, any>).items;
  item.properties.lineage.required.push("ageSeconds", "request");
  item.properties.lineage.properties.ageSeconds = { type: "number", minimum: 0, exclusiveMaximum: 604800 };
  item.properties.lineage.properties.request = {
    type: "object",
    required: ["draft"],
    properties: { draft: { const: true } },
  };
}

// Provider 422 reported 2026-11-23 requires output_format despite the official
// schema omitting it from required. MP4 is an explicit action default, not an
// evaluator-wide provider-default injection; a source MOV choice is preserved.
const draftUpgrade = contract(
  "bytedance/seedance-2-5-draft",
  [draftRole],
  [
    enumSetting("resolution", "解像度", ["1080p"], true, "1080p"),
    enumSetting("outputFormat", "ファイル形式", ["mp4", "mov"], true, "mp4"),
    boolSetting("returnLastFrame", "最終フレームも保存", false),
    nsfw,
  ],
  [
    bind("draft_task_id", "roles.source_video.*.lineage.taskId", true),
    bind("resolution", "settings.resolution", true),
    bind("output_format", "settings.outputFormat", true),
    bind("return_last_frame", "settings.returnLastFrame"),
    bind("nsfw_checker", "settings.nsfwChecker"),
  ],
);

draftUpgrade.outputs = [
  ...draftUpgrade.outputs!,
  { name: "last_frame", kind: "image", path: "payload.resultJson.lastFrameUrl.*", primary: false },
];

// High-resolution source pages retain conflicting callback variants. Keep each
// documented selector explicit; none is relabeled as another output's meaning.
function veoRetrieval(fourK: boolean): CapabilityContract {
  const model = fourK ? "veo/get-4k-video" : "veo/get-1080p-video";
  const source = produced("source_video", "完了済みVeo3.1動画", ["veo-3-1"]);
  // Conservative local subset. No assertion that a secondary named family maps
  // to the vendor's index. Independent manual index cannot override selection.
  source.sourceIdentity = { provider: "kie", providerModels: ["veo-3-1"], outputName: "video", outputIndex: 0 };
  const items = (source.schema as any).items;
  items.properties.lineage.required.push("outputName", "outputIndex");
  items.properties.lineage.properties.outputName = { const: "video" };
  items.properties.lineage.properties.outputIndex = { const: 0 };
  const c = contract(
    model,
    [source],
    [],
    [
      bind(fourK ? "task_id" : "taskId", "roles.source_video.*.lineage.taskId", true),
      {
        ...bind("index", "roles.source_video.*.lineage.outputIndex", true),
        ...(!fourK ? { encode: "string" as const } : {}),
      },
    ],
  );
  const task = { type: "string", minLength: 1, maxLength: 1000 };
  const urls = { type: "array", minItems: 1, items: { type: "string", minLength: 1 } };
  const state = (
    properties: Record<string, unknown>,
    required: string[],
    code: readonly number[] = [200],
    not?: unknown,
  ): ContractSchema => ({
    type: "object",
    required: ["raw", "payload"],
    properties: {
      raw: { type: "object", required: ["code"], properties: { code: { enum: code } } },
      payload: { type: "object", required, properties, ...(not ? { not } : {}) },
    },
  });
  const cached = state({ resultUrl: { type: "string", minLength: 1 } }, ["resultUrl"], [200], {
    type: "object",
    required: ["taskId"],
    properties: { taskId: {} },
  });
  const async1080 = state({ taskId: task }, ["taskId"], [200], {
    type: "object",
    required: ["resultUrl"],
    properties: { resultUrl: {} },
  });
  const pending4k = state(
    { taskId: task, resultUrls: { type: "null" }, imageUrls: { type: "null" } },
    ["taskId", "resultUrls", "imageUrls"],
    [200, 422],
  );
  const success4k = state(
    {
      taskId: task,
      resultUrls: urls,
      imageUrls: { anyOf: [{ type: "null" }, { type: "array", items: { type: "string", minLength: 1 } }] },
    },
    ["taskId", "resultUrls"],
    [200, 422],
  );
  c.transport = {
    ...COMMON_TASK_TRANSPORT,
    poll: {
      ...COMMON_TASK_TRANSPORT.poll!,
      response: { ...COMMON_TASK_TRANSPORT.poll!.response, taskIdPath: "payload.taskId" },
    },
    id: fourK ? "kie-4k-retrieval" : "kie-1080-retrieval",
    create: {
      ...COMMON_TASK_TRANSPORT.create,
      response: {
        root: "data",
        taskIdPath: "payload.taskId",
        creditsPath: "payload.creditsConsumed",
        states: fourK
          ? [
              { state: "waiting", when: pending4k },
              { state: "success", when: success4k },
            ]
          : [
              { state: "success", when: cached },
              { state: "waiting", when: async1080 },
            ],
      },
    },
  };
  const resultJsonWhen = {
    type: "object",
    required: ["payload"],
    properties: { payload: { type: "object", required: ["resultJson"], properties: { resultJson: {} } } },
  };
  if (fourK) {
    c.outputs = [
      { name: "video", kind: "video", path: "payload.resultUrls.*", required: true, primary: true, when: success4k },
      {
        name: "preview",
        kind: "image",
        path: "payload.imageUrls.*",
        when: {
          type: "object",
          required: ["payload"],
          properties: {
            payload: { type: "object", required: ["imageUrls"], properties: { imageUrls: { type: "array" } } },
          },
        },
      },
      {
        name: "video",
        kind: "video",
        path: "payload.resultJson.resultUrls.*",
        required: true,
        primary: true,
        when: resultJsonWhen,
      },
    ];
  } else {
    c.outputs = [
      { name: "video", kind: "video", path: "payload.resultUrl", required: true, primary: true, when: cached },
      {
        name: "video",
        kind: "video",
        path: "payload.resultJson.resultUrls.*",
        required: true,
        primary: true,
        when: resultJsonWhen,
      },
    ];
  }

  const owner = fourK
    ? "https://docs.kie.ai/veo3-api/get-veo-3-4k-video"
    : "https://docs.kie.ai/veo3-api/get-veo-3-1080-p-video";
  c.qualifications = [
    ...c.qualifications!,
    {
      feature: "retrieval-result-contract",
      state: "verified",
      sources: [owner],
      note: "Exact primary video/index0 selection and explicit direct/asynchronous response variants. Endpoint-specific documented4K422 processing and success envelopes are schema-qualified by code-owned policy; unrelated422 is rejected. Local mocked pipeline only, not provider/account certification. Unknown usage remains pending.",
    },
  ];
  return c;
}

export const VEO_RETRIEVAL_OPERATIONS: readonly DeclarativeOperation[] = [
  operation(
    "veo/get-1080p-video",
    "Veo3.1 1080p出力",
    "Google",
    "https://docs.kie.ai/veo3-api/get-veo-3-1080-p-video",
    veoRetrieval(false),
  ),
  operation(
    "veo/get-4k-video",
    "Veo3.1 4K出力",
    "Google",
    "https://docs.kie.ai/veo3-api/get-veo-3-4k-video",
    veoRetrieval(true),
  ),
];

export const PENDING_OPERATION_CONTRACTS: readonly DeclarativeOperation[] = [];

export type FreeRegistrationOperation = Omit<DeclarativeOperation, "billing"> & { billing: "documented-free" };

const VOICES = [
  "achernar",
  "achird",
  "algenib",
  "algieba",
  "alnilam",
  "aoede",
  "autonoe",
  "callirrhoe",
  "charon",
  "despina",
  "enceladus",
  "erinome",
  "fenrir",
  "gacrux",
  "iapetus",
  "kore",
  "laomedeia",
  "leda",
  "orus",
  "puck",
  "pulcherrima",
  "rasalgethi",
  "sadachbia",
  "sadaltager",
  "schedar",
  "sulafat",
  "umbriel",
  "vindemiatrix",
  "zephyr",
  "zubenelgenubi",
];

function registration(
  model: string,
  path: string,
  outputName: string,
  roles: ContractInputRole[],
  settings: ContractSetting[],
  bindings: ContractRequestBinding[],
): FreeRegistrationOperation {
  const c = contract(model, roles, settings, bindings);
  c.transport = {
    id: model,
    create: {
      route: { path, method: "POST", body: "input" },
      response: {
        root: "data",
        states: [
          {
            state: "success",
            when: {
              type: "object",
              required: ["raw"],
              properties: { raw: { type: "object", required: ["code"], properties: { code: { const: 200 } } } },
            },
          },
        ],
      },
    },
  };
  c.outputs = [
    {
      name: outputName,
      kind: "structured",
      path: `payload.${outputName}`,
      transport: "value",
      publicProjection: "scalar",
      required: true,
      primary: true,
      schema: { type: "string", minLength: 1 },
    },
    ...(outputName === "audioId"
      ? [
          {
            name: "audioName",
            kind: "text" as const,
            path: "payload.name",
            transport: "value" as const,
            publicProjection: "scalar" as const,
          },
        ]
      : [
          {
            name: "characterName",
            kind: "text" as const,
            path: "payload.characterName",
            transport: "value" as const,
            publicProjection: "scalar" as const,
          },
          { name: "portrait", kind: "image" as const, path: "payload.imageUrl", transport: "url" as const },
          { name: "body", kind: "image" as const, path: "payload.bodyImageUrl", transport: "url" as const },
        ]),
  ];
  c.qualifications = [
    {
      feature: "registration",
      state: "verified",
      sources: [`https://docs.kie.ai/market/${model}.md`],
      note: "Official endpoint is free and returns an immediate registered ID, not a generated file. No account dispatch was performed.",
    },
  ];
  return {
    id: model,
    kind: outputName === "audioId" ? "voice" : "image",
    label: outputName === "audioId" ? "Gemini Omni 音声を登録" : "Gemini Omni キャラクターを登録",
    maker: "Google",
    contract: c,
    billing: "documented-free",
    availability: "documented-offering-account-untested",
    sourceUrls: [`https://docs.kie.ai/market/${model}.md`],
  };
}

export const REGISTRATION_OPERATIONS: readonly FreeRegistrationOperation[] = [
  registration(
    "gemini-omni-audio",
    "/api/v1/omni/audio/create",
    "audioId",
    [],
    [
      enumSetting("voice", "プリセット音声", VOICES, true),
      setting("name", "名前", string(1, 210), "text", true),
      setting("description", "音声の特徴", string(0, 20000), "text"),
      setting("exampleDialogue", "例文", string(0, 120), "text"),
    ],
    [
      bind("audio_id", "settings.voice", true),
      bind("name", "settings.name", true),
      bind("voice_description", "settings.description"),
      bind("example_dialogue", "settings.exampleDialogue"),
    ],
  ),
  registration(
    "gemini-omni-character",
    "/api/v1/omni/character/create",
    "characterId",
    [
      media("images", "人物画像（1枚目は顔、2枚目は任意の全身）", "image", IMG, 20_000_000, undefined, 2),
      {
        role: "audio_ids",
        label: "登録済み音声",
        kind: "structured",
        schema: {
          type: "array",
          items: {
            type: "object",
            required: ["value", "lineage"],
            properties: {
              value: { type: "string", minLength: 1 },
              lineage: {
                type: "object",
                required: ["provider", "providerModel", "status"],
                properties: {
                  provider: { const: "kie" },
                  providerModel: { const: "gemini-omni-audio" },
                  status: { const: "succeeded" },
                },
              },
            },
          },
        },
        presentation: { kind: "registered", references: [{ path: "", kind: "result", resultName: "audioId" }] },
      },
    ],
    [setting("descriptions", "キャラクターの説明", string(1), "text", true), setting("name", "名前", string(), "text")],
    [
      bind("descriptions", "settings.descriptions", true),
      bind("image_urls", "roles.images.*.url", true, "many"),
      bind("audio_ids", "roles.audio_ids.*.value", false, "many"),
      bind("character_name", "settings.name"),
    ],
  ),
];

export const DECLARATIVE_OPERATIONS: readonly DeclarativeOperation[] = [
  operation(
    "bytedance/seedance-2-5-draft",
    "Seedance 2.5 ドラフトを1080p化",
    "ByteDance",
    "https://docs.kie.ai/market/bytedance/seedance-2-5-draft.md",
    draftUpgrade,
  ),
  operation(
    "wan/2-7-videoedit",
    "Wan 2.7 動画編集",
    "Alibaba",
    "https://docs.kie.ai/market/wan/2-7-videoedit",
    wanEdit,
  ),
  operation(
    "grok-imagine/upscale",
    "Grok 動画アップスケール",
    "xAI",
    "https://docs.kie.ai/market/grok-imagine/upscale",
    grokUpscale,
  ),
  operation(
    "grok-imagine/extend",
    "Grok 動画延長",
    "xAI",
    "https://docs.kie.ai/market/grok-imagine/extend",
    grokExtend,
  ),
  operation(
    "veo/extend",
    "Veo3.1 動画延長（続きのクリップ）",
    "Google",
    "https://docs.kie.ai/veo3-api/extend-video",
    veoExtend,
  ),
  operation(
    "pixverse-v6/transition",
    "PixVerse V6 開始・終了画像",
    "PixVerse",
    "https://docs.kie.ai/market/pixverse/transition.md",
    transition,
  ),
  operation(
    "pixverse-v6/extend",
    "PixVerse V6 動画延長",
    "PixVerse",
    "https://docs.kie.ai/market/pixverse/extend.md",
    pixExtend,
  ),
  operation(
    "wan/2-2-animate-move",
    "Wan 2.2 モーション転送",
    "Alibaba",
    "https://docs.kie.ai/market/wan/2-2-animate-move",
    wanAnimate("wan/2-2-animate-move", false),
  ),
  operation(
    "wan/2-2-animate-replace",
    "Wan 2.2 人物置換",
    "Alibaba",
    "https://docs.kie.ai/market/wan/2-2-animate-replace",
    wanAnimate("wan/2-2-animate-replace", true),
  ),
  operation(
    "kling-2.6/motion-control",
    "Kling 2.6 モーション転送",
    "Kuaishou",
    "https://docs.kie.ai/market/kling/motion-control",
    motion26,
  ),
  operation(
    "kling-3.0/motion-control",
    "Kling 3.0 モーション転送",
    "Kuaishou",
    "https://docs.kie.ai/market/kling/motion-control-v3",
    motion30,
  ),
  operation(
    "runway/extend-ai-video",
    "Runway 動画延長",
    "Runway",
    "https://docs.kie.ai/runway-api/extend-ai-video",
    runwayExtend,
  ),
  operation(
    "happyhorse/video-edit",
    "HappyHorse 動画編集",
    "Alibaba",
    "https://docs.kie.ai/market/happyhorse/video-edit",
    happyEdit,
  ),
];

// Callback-only declarations, evaluated AFTER authenticated callback task/run
// binding. They do not replace common poll mapping, and never promote stitched
// output to the continuation's primary slot.
export const VEO_EXTENSION_CALLBACK_MAPPING = {
  root: "data",
  decodeJsonPaths: ["info.resultUrls", "info.fullResultUrls"],
  states: [
    {
      state: "success" as const,
      when: {
        type: "object",
        required: ["raw"],
        properties: { raw: { type: "object", required: ["code"], properties: { code: { const: 200 } } } },
      },
    },
  ],
};

export const VEO_EXTENSION_CALLBACK_OUTPUTS = [
  { name: "continuation", kind: "video" as const, path: "payload.info.resultUrls.*", primary: true, required: true },
  { name: "full_video", kind: "video" as const, path: "payload.info.fullResultUrls.*", primary: false },
];
