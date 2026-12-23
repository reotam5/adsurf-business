import { BaseNode } from "./base-node.js";
import type { TransitionRenderRef } from "../../../transitions/types.js";
import type { TextElement } from "../../../timeline/index.js";
import type { EffectPass } from "../../../effects/types.js";
import type { BlendMode, Transform } from "../../../rendering/index.js";
import { drawMeasuredTextLayout } from "../../../text/primitives.js";
import type { MeasuredTextElement } from "../../../text/measure-element.js";

export type TextNodeParams = TextElement & {
  transform: Transform;
  opacity: number;
  blendMode?: BlendMode;
  canvasCenter: { x: number; y: number };
  canvasHeight: number;
  textBaseline?: CanvasTextBaseline;
  transitionOut?: TransitionRenderRef;
};

export interface ResolvedTextNodeState {
  transform: Transform;
  opacity: number;
  textColor: string;
  backgroundColor: string;
  effectPasses: EffectPass[][];
  measuredText: MeasuredTextElement;
  dissolve?: { pairId: string; role: "outgoing" | "incoming"; progress: number };
}

export class TextNode extends BaseNode<TextNodeParams, ResolvedTextNodeState> {}

export function renderTextToContext({
  node,
  ctx,
}: {
  node: TextNode;
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
}): void {
  const resolved = node.resolved;
  if (!resolved) {
    return;
  }

  const x = resolved.transform.position.x + node.params.canvasCenter.x;
  const y = resolved.transform.position.y + node.params.canvasCenter.y;
  const baseline = node.params.textBaseline ?? "middle";

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(resolved.transform.scaleX, resolved.transform.scaleY);
  if (resolved.transform.rotate) {
    ctx.rotate((resolved.transform.rotate * Math.PI) / 180);
  }

  drawMeasuredTextLayout({
    ctx,
    layout: resolved.measuredText,
    textColor: resolved.textColor,
    background: resolved.measuredText.resolvedBackground,
    backgroundColor: resolved.backgroundColor,
    textBaseline: baseline,
  });

  ctx.restore();
}
