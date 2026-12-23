import type { SelectedKeyframeRef } from "../animation/types.js";
import type { ElementRef } from "../timeline/types.js";

export interface SelectedMaskPointSelection {
  trackId: string;
  elementId: string;
  maskId: string;
  pointIds: string[];
}

export interface EditorSelectionSnapshot {
  selectedElements: ElementRef[];
  selectedKeyframes: SelectedKeyframeRef[];
  keyframeSelectionAnchor: SelectedKeyframeRef | null;
  selectedMaskPoints: SelectedMaskPointSelection | null;
}

export interface EditorSelectionPatch {
  selectedElements?: ElementRef[];
  selectedKeyframes?: SelectedKeyframeRef[];
  keyframeSelectionAnchor?: SelectedKeyframeRef | null;
  selectedMaskPoints?: SelectedMaskPointSelection | null;
}

export type EditorSelectionKind = "mask-points" | "keyframes" | "elements";
