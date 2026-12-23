import { modelCreatable } from "./model-discovery";
import type { ModelInfo, WireType } from "../api";
import i18n from "../i18n";
export type ConnectionChoice = {
  key: string;
  kind: string;
  modelId: string;
  role: string;
  wire: WireType;
  label: string;
};

// A menu selection resolves the model AND role. Never let catalog order choose a binding.
export function connectionChoices(wire: WireType, models: ModelInfo[]): ConnectionChoice[] {
  const kinds =
    wire === "text" ? ["video", "image", "voice", "sfx"] : wire === "image" ? ["image", "video"] : ["preview"];
  // DIF: utility (model-less) creation choice - drag any image output onto the
  // canvas to start a comparison node with that image wired as a compare input.
  const utility: ConnectionChoice[] =
    wire === "image"
      ? [
          {
            key: "image-diff:compare_images:image",
            kind: "image-diff",
            modelId: "",
            role: "compare_images",
            wire: "image",
            label: i18n.t("画像比較"),
          },
        ]
      : [];
  const modelChoices = kinds.flatMap((kind) =>
    models
      .filter((m) => m.kind === kind && modelCreatable(m) && m.executable !== false)
      .flatMap((m) => {
        const inputs = m.capabilities?.inputs ?? [];
        const matching = inputs.filter((r) => r.enabled !== false && r.accepts.includes(wire));
        const roles = wire === "image" && kind === "video" ? matching : matching.length === 1 ? matching : [];
        return roles.flatMap((role) => {
          // This new node has only the proposed incoming edge. Other required inputs
          // must not be hidden behind an apparently ready create-and-connect action.
          if (
            inputs.some((r) => r.enabled !== false && r.role !== role.role && (r.required || r.min > 0)) ||
            role.min > 1 ||
            role.max === 0
          )
            return [];
          if (wire === "image" && kind === "image" && role.role !== "reference_images") return [];
          if (role.role === "last_frame") return []; // A last-frame input pairs with a first frame; a new node has none.
          const title =
            kind === "preview"
              ? i18n.t("合成プレビュー")
              : wire === "image"
                ? kind === "image"
                  ? i18n.t("画像を編集")
                  : ((
                      {
                        first_frame: i18n.t("動画生成（開始画像）"),
                        reference_images: i18n.t("動画生成（参照画像）"),
                      } as Record<string, string>
                    )[role.role] ?? i18n.t("動画生成（{{role}}）", { role: role.role }))
                : ((
                    {
                      video: i18n.t("動画生成"),
                      image: i18n.t("画像生成"),
                      voice: i18n.t("音声生成"),
                      sfx: i18n.t("効果音"),
                    } as Record<string, string>
                  )[kind] ?? kind);
          return [
            {
              key: `${m.id}:${role.role}:${wire}`,
              kind,
              modelId: m.id,
              role: role.role,
              wire,
              label: `${title} · ${i18n.t(m.label)}`,
            },
          ];
        });
      }),
  );
  return [...modelChoices, ...utility];
}

export function connectionEndPoint(event: MouseEvent | TouchEvent): { x: number; y: number } | null {
  if (event.type === "touchcancel" || event.type === "pointercancel") return null;
  const touch = "changedTouches" in event ? event.changedTouches[0] : null;
  const x = touch?.clientX ?? ("clientX" in event ? event.clientX : NaN),
    y = touch?.clientY ?? ("clientY" in event ? event.clientY : NaN);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

// Reverse creation is driven by the exact input's accepted type, not its color.
export function inputConnectionChoices(wire: WireType, models: ModelInfo[]): ConnectionChoice[] {
  if (wire === "text")
    return [{ key: "input:plain-text", kind: "text", modelId: "", role: "", wire: "text", label: i18n.t("テキスト") }];
  const kinds = wire === "audio" ? ["voice", "sfx"] : wire === "image" ? ["image"] : wire === "video" ? ["video"] : [];
  return kinds.flatMap((kind) =>
    models
      .filter(
        (m) =>
          m.kind === kind &&
          modelCreatable(m) &&
          m.executable !== false &&
          m.capabilities?.output.type === wire &&
          !(m.capabilities.inputs ?? []).some((r) => r.enabled !== false && (r.required || r.min > 0)),
      )
      .map((m) => ({
        key: `input:${m.id}:${wire}`,
        kind,
        modelId: m.id,
        role: "",
        wire,
        label: `${({ image: i18n.t("画像生成"), video: i18n.t("動画生成"), voice: i18n.t("音声生成"), sfx: i18n.t("効果音") } as Record<string, string>)[kind] ?? kind} · ${i18n.t(m.label)}`,
      })),
  );
}
