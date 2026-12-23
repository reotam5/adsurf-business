import type { CapabilityContract, ContractInputRole } from "./capability-contract.js";
import { COMMON_TASK_TRANSPORT } from "./declarative-operation-contracts.js";
const source = "https://docs.kie.ai/market/grok-imagine/image-to-video.md";
const when = (mode: string) => ({ type: "object", required: ["mode"], properties: { mode: { const: mode } } });

const imageRole = (role: string, label: string, mode: string, task = false): ContractInputRole => ({
  role,
  label,
  kind: "image",
  when: when(mode),
  ...(task
    ? { sourceIdentity: { provider: "kie", providerModels: ["grok-imagine/text-to-image"], outputIndices: [0, 1] } }
    : {}),
  presentation: { kind: "media", references: [{ path: "", kind: "asset", accepts: ["image"] }] },
  schema: {
    type: "array",
    items: {
      type: "object",
      ...(task
        ? {
            required: ["lineage"],
            properties: {
              lineage: {
                type: "object",
                required: ["provider", "providerModel", "taskId", "outputIndex", "status"],
                properties: {
                  provider: { const: "kie" },
                  providerModel: { const: "grok-imagine/text-to-image" },
                  taskId: { type: "string", minLength: 1 },
                  outputIndex: { type: "integer", minimum: 0 },
                  status: { const: "succeeded" },
                },
              },
            },
          }
        : {}),
    },
  },
});

// Explicit adoption only. Saved ordinary Grok video nodes retain their original
// image-URL behavior; task identity/index always come from the connected result.
export const GROK_SOURCE_CONTRACT: CapabilityContract = {
  version: 2,
  transport: COMMON_TASK_TRANSPORT,
  modes: [
    { id: "text", label: "テキストから動画" },
    { id: "images", label: "画像から動画" },
    { id: "grok_task", label: "Grok生成画像から動画" },
  ],
  defaultMode: "text",
  roles: [
    imageRole("reference_images", "参照画像", "images"),
    imageRole("grok_image", "Grok生成画像", "grok_task", true),
  ],
  settings: [
    {
      key: "aspectRatio",
      label: "アスペクト比",
      schema: { type: "string", enum: ["2:3", "3:2", "1:1", "16:9", "9:16"] },
      control: "select",
      default: "16:9",
    },
    { key: "duration", label: "長さ（秒）", schema: { type: "string" }, control: "text", default: "6" },
    {
      key: "resolution",
      label: "解像度",
      schema: { type: "string", enum: ["480p", "720p", "1080p"] },
      control: "select",
      default: "480p",
    },
    {
      key: "mode",
      label: "モード",
      schema: { type: "string", enum: ["fun", "normal", "spicy"] },
      control: "select",
      default: "normal",
    },
    {
      key: "nsfwChecker",
      label: "追加のNSFWフィルター",
      schema: { type: "boolean" },
      control: "boolean",
      default: false,
    },
  ],
  requestsByMode: Object.fromEntries(
    ["text", "images", "grok_task"].map((mode) => [
      mode,
      {
        model: mode === "text" ? "grok-imagine/text-to-video" : "grok-imagine/image-to-video",
        bindings: [
          { to: "prompt", from: "prompt", shape: "one" as const },
          { to: "aspect_ratio", from: "settings.aspectRatio", shape: "one" as const },
          {
            to: "duration",
            from: "settings.duration",
            shape: "one" as const,
            ...(mode === "text" ? { encode: "number" as const } : {}),
          },
          { to: "resolution", from: "settings.resolution", shape: "one" as const },
          { to: "mode", from: "settings.mode", shape: "one" as const },
          { to: "nsfw_checker", from: "settings.nsfwChecker", shape: "one" as const },
          ...(mode === "images"
            ? [{ to: "image_urls", from: "roles.reference_images.*.url", shape: "many" as const }]
            : mode === "grok_task"
              ? [
                  { to: "task_id", required: true, from: "roles.grok_image.*.lineage.taskId", shape: "one" as const },
                  {
                    to: "index",
                    required: true,
                    from: "roles.grok_image.*.lineage.outputIndex",
                    shape: "one" as const,
                  },
                ]
              : []),
        ],
      },
    ]),
  ),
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
      feature: "request-source",
      state: "verified",
      sources: [source, "https://docs.kie.ai/market/grok-imagine/text-to-video.md"],
      note: "Explicit text/imageURL/priorGrokimageTask modes; task/index bound from trusted generated result lineage, never pasted IDs. No paid/account eligibility probe.",
    },
  ],
};
