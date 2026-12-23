"use client";

import { useTranslation } from "react-i18next";

import { useCallback } from "react";
import { toast } from "sonner";
import { PanelView } from "../../components/editor/panels/assets/views/base-panel.js";
import { DraggableItem } from "../../components/editor/panels/assets/draggable-item.js";
import { resolveClipApplyTarget } from "../../components/editor/panels/assets/apply-target.js";
import {
  findTransitionPredecessor,
  transitionPredecessorMessageKey,
  unavailableTransitionMediaType,
  TRANSITION_MEDIA_UNAVAILABLE_MESSAGE,
  TRANSITION_PREDECESSOR_ERROR_CODE,
  transitionPredecessorTypeLabel,
  transitionPredecessorType,
  transitionsRegistry,
  type TransitionDefinition,
} from "../index.js";
import { AddTransitionCommand } from "../../commands/timeline/element/transitions/add-transition.js";
import { buildDefaultParamValues } from "../../params/registry.js";
import { mediaTimeFromSeconds, type MediaTime } from "../../wasm/index.js";
import { useEditor } from "../../editor/use-editor.js";

/** Default lead-in length for a freshly applied transition; clamped into the
 *  target clip by the reducer (and here for the common case). */
const DEFAULT_TRANSITION_SECONDS = 0.5;

export function TransitionsView() {
  const { t } = useTranslation();
  const transitions = transitionsRegistry.getAll();

  return (
    <PanelView title={t("トランジション")}>
      <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))" }}>
        {transitions.map((transition) => (
          <TransitionItem key={transition.type} transition={transition} />
        ))}
      </div>
    </PanelView>
  );
}

/** Static mid-blend frame computed from the definition's REAL blend
 *  function at progress 0.5 - never a canned screenshot. */
function TransitionPreview({ transition }: { transition: TransitionDefinition }) {
  const params = buildDefaultParamValues(transition.params);
  const blend = transition.blend({ progress: 0.5, params });
  const layerStyle = (b: {
    opacityMul: number;
    offsetX: number;
    offsetY: number;
    scaleMul: number;
  }): React.CSSProperties => ({
    opacity: b.opacityMul,
    transform: `translate(${b.offsetX * 100}%, ${b.offsetY * 100}%) scale(${b.scaleMul})`,
  });

  return (
    <div className="relative size-full overflow-hidden">
      <div
        className="absolute inset-0"
        style={{
          background: "linear-gradient(135deg, #3b82f6, #1e3a8a)",
          ...layerStyle(blend.outgoing),
        }}
      />
      <div
        className="absolute inset-0"
        style={{
          background: "linear-gradient(135deg, #f97316, #7c2d12)",
          ...layerStyle(blend.incoming),
        }}
      />
    </div>
  );
}

function TransitionItem({ transition }: { transition: TransitionDefinition }) {
  const { t } = useTranslation();
  const editor = useEditor();

  const handleApply = useCallback(() => {
    const { target, reason } = resolveClipApplyTarget({ editor });
    if (!target) {
      toast.error(reason ?? "Select a clip on the timeline first.");
      return;
    }

    // Handle-less model: the transition blends with the clip that ends
    // exactly at this clip's start, so validate adjacency up front and
    // say so instead of surfacing the reducer's raw error.
    const predecessor = findTransitionPredecessor({
      elements: target.track.elements as Array<{
        id: string;
        startTime: MediaTime;
        duration: MediaTime;
        hidden?: boolean;
        type: string;
        mediaId?: string;
      }>,
      elementId: target.elementId,
    });
    if (!predecessor) {
      toast.error(
        t(
          transitionPredecessorMessageKey(transitionPredecessorType(target.track.elements as any[], target.elementId)),
          {
            type: t(
              transitionPredecessorTypeLabel(
                transitionPredecessorType(
                  target.track.elements as Array<{ id: string; startTime: MediaTime; type?: string; hidden?: boolean }>,
                  target.elementId,
                ),
              ),
            ),
          },
        ),
      );
      return;
    }

    const unavailableType = unavailableTransitionMediaType([predecessor, target.element], editor.media.getAssets());
    if (unavailableType) {
      toast.error(
        t(TRANSITION_MEDIA_UNAVAILABLE_MESSAGE, { type: t(transitionPredecessorTypeLabel(unavailableType)) }),
      );
      return;
    }

    const duration = Math.min(
      mediaTimeFromSeconds({ seconds: DEFAULT_TRANSITION_SECONDS }),
      target.element.duration,
    ) as MediaTime;
    try {
      editor.command.execute({
        command: new AddTransitionCommand({
          trackId: target.trackId,
          elementId: target.elementId,
          type: transition.type,
          duration,
        }),
      });
    } catch (error) {
      toast.error(
        (error as { code?: string })?.code === TRANSITION_PREDECESSOR_ERROR_CODE
          ? t(
              transitionPredecessorMessageKey(
                transitionPredecessorType(target.track.elements as any[], target.elementId),
              ),
              {
                type: t(
                  transitionPredecessorTypeLabel(
                    transitionPredecessorType(
                      target.track.elements as Array<{
                        id: string;
                        startTime: MediaTime;
                        type?: string;
                        hidden?: boolean;
                      }>,
                      target.elementId,
                    ),
                  ),
                ),
              },
            )
          : error instanceof Error
            ? error.message
            : "Could not apply the transition.",
      );
    }
  }, [editor, transition.type]);

  return (
    <DraggableItem
      name={t(transition.name)}
      preview={<TransitionPreview transition={transition} />}
      isDraggable={false}
      onAddToTimeline={handleApply}
      aspectRatio={16 / 9}
      isRounded
      variant="card"
      containerClassName="w-full"
    />
  );
}
