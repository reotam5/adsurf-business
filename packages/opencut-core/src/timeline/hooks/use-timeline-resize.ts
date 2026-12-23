import { useEffect, useReducer, useState } from "react";
import { useEditor } from "../../editor/use-editor.js";
import { useCommittedRef } from "../../hooks/use-committed-ref.js";
import { useShiftKey } from "../../hooks/use-shift-key.js";
import { useElementSelection } from "./element/use-element-selection.js";
import { useTimelineStore } from "../timeline-store.js";
import { registerCanceller } from "../../editor/cancel-interaction.js";
import { ResizeController, type ResizeConfig } from "../controllers/resize-controller.js";
import type { ResizeSide } from "../group-resize/index.js";
import type { SnapPoint } from "../snapping/index.js";
import type { TimelineElement } from "../index.js";

export type { ResizeSide };

interface UseTimelineResizeProps {
  zoomLevel: number;
  onSnapPointChange?: (snapPoint: SnapPoint | null) => void;
}

export function useTimelineResize({ zoomLevel, onSnapPointChange }: UseTimelineResizeProps) {
  const editor = useEditor();
  const isShiftHeldRef = useShiftKey();
  const snappingEnabled = useTimelineStore((state) => state.snappingEnabled);
  const { selectedElements } = useElementSelection();

  const config: ResizeConfig = {
    zoomLevel,
    snappingEnabled,
    isShiftHeld: () => isShiftHeldRef.current,
    getSceneTracks: () => editor.scenes.getActiveScene().tracks,
    getCurrentPlayheadTime: () => editor.playback.getCurrentTime(),
    getActiveProjectFps: () => editor.project.getActive()?.settings.fps ?? null,
    selectedElements,
    discardPreview: () => editor.timeline.discardPreview(),
    previewElements: (updates) =>
      editor.timeline.previewElements({
        updates: updates.map(({ trackId, elementId, patch }) => ({
          trackId,
          elementId,
          updates: patch as Partial<TimelineElement>,
        })),
      }),
    commitElements: (updates) =>
      editor.timeline.updateElements({
        updates: updates.map(({ trackId, elementId, patch }) => ({
          trackId,
          elementId,
          patch: patch as Partial<TimelineElement>,
        })),
      }),
    onSnapPointChange,
  };
  const configRef = useCommittedRef(config);
  const [controller] = useState(() => new ResizeController({ configRef }));

  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => controller.subscribe(rerender), [controller]);

  useEffect(() => {
    if (!controller.isResizing) return;
    return registerCanceller({ fn: () => controller.cancel() });
  }, [controller.isResizing, controller]);

  useEffect(() => () => controller.destroy(), [controller]);

  return {
    isResizing: controller.isResizing,
    handleResizeStart: controller.onResizeStart,
  };
}
