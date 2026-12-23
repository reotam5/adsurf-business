import { VISUAL_ELEMENT_TYPES } from "../timeline/types.js";
import type { ParamValues } from "../params/index.js";
import type { MediaTime } from "../wasm/index.js";
import { transitionsRegistry } from "./registry.js";
import { IDENTITY_BLEND, type TransitionBlend, type TransitionRenderRef, type TransitionRole } from "./types.js";

export * from "./types.js";

export { transitionsRegistry } from "./registry.js";

export { registerDefaultTransitions } from "./definitions/index.js";

export const DEFAULT_TRANSITION_TYPE = "crossfade";

export type TransitionWindowCheck =
  | {
      expired: false;
      /** Clip time clamped into the element's real window (holds the
       *  outgoing element's last frame through the transition). */
      effectiveClipTime: MediaTime;
      blend: { role: TransitionRole; progress: number } | null;
    }
  | { expired: true };

/**
 * Resolves an element's clip-time window including its transition role.
 * - role "incoming": window unchanged; blend progress runs over [0, duration].
 * - role "outgoing": window extended by the transition duration; clip time
 *   clamps to the final tick so the last frame holds; progress runs over
 *   [duration, duration + transition.duration].
 */
export function resolveTransitionWindow({
  clipTime,
  duration,
  transition,
  transitionOut,
}: {
  clipTime: MediaTime;
  duration: MediaTime;
  transition?: TransitionRenderRef;
  transitionOut?: TransitionRenderRef;
}): TransitionWindowCheck {
  // A clip can have both a head seam and a later tail seam. Choose by time.
  transition = clipTime >= duration ? (transitionOut ?? transition) : transition;
  if (!transition) {
    if (clipTime < 0 || clipTime >= duration) return { expired: true };
    return { expired: false, effectiveClipTime: clipTime, blend: null };
  }

  const tDuration = transition.duration;
  if (transition.role === "incoming") {
    if (clipTime < 0 || clipTime >= duration) return { expired: true };
    if (tDuration > 0 && clipTime < tDuration) {
      return {
        expired: false,
        effectiveClipTime: clipTime,
        blend: { role: "incoming", progress: clipTime / tDuration },
      };
    }

    return { expired: false, effectiveClipTime: clipTime, blend: null };
  }

  // outgoing: hold the tail frame across [duration, duration + tDuration]
  if (clipTime < 0 || clipTime >= duration + tDuration) {
    return { expired: true };
  }

  if (clipTime >= duration) {
    return {
      expired: false,
      effectiveClipTime: (duration - 1) as MediaTime,
      blend: {
        role: "outgoing",
        progress: tDuration > 0 ? (clipTime - duration) / tDuration : 1,
      },
    };
  }

  return { expired: false, effectiveClipTime: clipTime, blend: null };
}

/** Blend multipliers for one node at the given progress. */
export function transitionBlendAt({
  transition,
  role,
  progress,
}: {
  transition: TransitionRenderRef;
  role: TransitionRole;
  progress: number;
}): TransitionBlend {
  if (!transitionsRegistry.has(transition.type)) return IDENTITY_BLEND;
  const def = transitionsRegistry.get(transition.type);
  const t = Math.min(1, Math.max(0, progress));
  const pair = def.blend({ progress: t, params: transition.params });
  return pair[role] ?? IDENTITY_BLEND;
}

/** Applies blend multipliers to a resolved transform/opacity. Offsets are
 *  canvas fractions, converted with the render target size. */
export function applyTransitionBlend<
  T extends { opacity: number; transform: { scaleX: number; scaleY: number; position: { x: number; y: number } } },
>({
  state,
  blend,
  canvasWidth,
  canvasHeight,
}: {
  state: T;
  blend: TransitionBlend;
  canvasWidth: number;
  canvasHeight: number;
}): T {
  return {
    ...state,
    opacity: state.opacity * blend.opacityMul,
    transform: {
      ...state.transform,
      scaleX: state.transform.scaleX * blend.scaleMul,
      scaleY: state.transform.scaleY * blend.scaleMul,
      position: {
        x: state.transform.position.x + blend.offsetX * canvasWidth,
        y: state.transform.position.y + blend.offsetY * canvasHeight,
      },
    },
  };
}

export const TRANSITION_PREDECESSOR_ERROR_CODE = "transition_predecessor_invalid";

export const TRANSITION_PREDECESSOR_MESSAGE =
  "直前の{{type}}要素にはトランジションを接続できません。動画・画像・テキスト・ステッカー・図形のいずれかを、選択したクリップの開始位置で終わるように移動またはトリムするか、このトランジションを削除してください。";

export function transitionDurationLimit(duration: number): number {
  return Math.max(1, duration);
}

export function transitionPredecessorType<
  E extends { id: string; startTime: MediaTime; hidden?: boolean; type?: string },
>(elements: E[], elementId: string): string {
  const sorted = elements
    .filter((e) => !e.hidden)
    .slice()
    .sort((a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id));
  const i = sorted.findIndex((e) => e.id === elementId);
  return i > 0 ? (sorted[i - 1].type ?? "unknown") : "none";
}

export const TRANSITION_ADJACENCY_MESSAGE =
  "直前の{{type}}要素の終了位置が、このクリップの開始位置と一致していません。移動またはトリムして位置を合わせるか、このトランジションを削除してください。";

export const TRANSITION_MISSING_PREDECESSOR_MESSAGE =
  "このクリップの直前に表示可能な要素がありません。同じトラックに動画・画像・テキスト・ステッカー・図形を配置してこのクリップの開始位置で終わるようにするか、このトランジションを削除してください。";

export const TRANSITION_MEDIA_UNAVAILABLE_ERROR_CODE = "transition_media_unavailable";

export const TRANSITION_MEDIA_UNAVAILABLE_MESSAGE =
  "トランジションの{{type}}素材を利用できません。前後の素材を復元するか、このトランジションを削除してください。素材が利用可能になるまで、このトランジションは描画・書き出しできません。";

export function transitionPredecessorTypeLabel(type: string): string {
  return (
    (
      {
        video: "動画",
        image: "画像",
        text: "テキスト",
        sticker: "ステッカー",
        graphic: "図形",
        effect: "エフェクトレイヤー",
        audio: "音声",
        none: "なし",
        unknown: "不明",
      } as Record<string, string>
    )[type] ?? "不明"
  );
}

export function transitionPredecessorMessageKey(type: string): string {
  return type === "none"
    ? TRANSITION_MISSING_PREDECESSOR_MESSAGE
    : (VISUAL_ELEMENT_TYPES as readonly string[]).includes(type)
      ? TRANSITION_ADJACENCY_MESSAGE
      : TRANSITION_PREDECESSOR_MESSAGE;
}

export function transitionPredecessorMessage(type: string): string {
  return transitionPredecessorMessageKey(type).replace("{{type}}", transitionPredecessorTypeLabel(type));
}

/** Resource availability is separate from persisted document validity. The pure
 * reducer has no live media registry and must not delete data while offline. */
export function unavailableTransitionMediaType(
  elements: Array<{ type: string; mediaId?: string }>,
  assets: readonly { id: string; type: string; file?: unknown; url?: string }[],
): string | null {
  for (const element of elements) {
    if (element.type !== "video" && element.type !== "image") continue;
    const media = assets.find((a) => a.id === element.mediaId);
    if (!media?.file || !media.url || media.type !== element.type) return element.type;
  }

  return null;
}

export class TransitionMediaUnavailableError extends Error {
  readonly code = TRANSITION_MEDIA_UNAVAILABLE_ERROR_CODE;

  constructor(
    readonly trackId: string,
    readonly elementId: string,
    type: string,
  ) {
    super(TRANSITION_MEDIA_UNAVAILABLE_MESSAGE.replace("{{type}}", transitionPredecessorTypeLabel(type)));
    this.name = "TransitionMediaUnavailableError";
  }
}

/** Validates that a transition can sit at the head of `element`: the
 *  previous visible element on the same track must end exactly at its start. */
export function findTransitionPredecessor<
  E extends { id: string; startTime: MediaTime; duration: MediaTime; hidden?: boolean; type?: string },
>({ elements, elementId }: { elements: E[]; elementId: string }): E | null {
  const sorted = elements
    .filter((e) => !e.hidden)
    .slice()
    .sort((a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id));
  const index = sorted.findIndex((e) => e.id === elementId);
  if (index <= 0) return null;
  const prev = sorted[index - 1];
  const current = sorted[index];
  const drawable = (VISUAL_ELEMENT_TYPES as readonly string[]).includes(prev.type ?? "");
  return drawable && prev.startTime + prev.duration === current.startTime ? prev : null;
}
