"use client";

import { usePropertiesStore } from "../../components/editor/panels/properties/stores/properties-store.js";

import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowRightDoubleIcon, Delete02Icon } from "@hugeicons/core-free-icons";
import { useEditor } from "../../editor/use-editor.js";
import type { VideoElement, ImageElement, TimelineElement } from "../../timeline/index.js";
import type { ParamValue, ParamValues } from "../../params/index.js";
import {
  mediaTimeFromSeconds,
  mediaTimeToSeconds,
  type MediaTime,
  TICKS_PER_SECOND,
} from "../../platform/time-core.js";
import {
  transitionDurationLimit,
  findTransitionPredecessor,
  transitionPredecessorMessageKey,
  unavailableTransitionMediaType,
  TRANSITION_MEDIA_UNAVAILABLE_MESSAGE,
  TRANSITION_MEDIA_UNAVAILABLE_ERROR_CODE,
  transitionPredecessorTypeLabel,
  TRANSITION_PREDECESSOR_ERROR_CODE,
  transitionPredecessorType,
  transitionsRegistry,
} from "../index.js";
import { UpdateTransitionCommand } from "../../commands/timeline/element/transitions/update-transition.js";
import { RemoveTransitionCommand } from "../../commands/timeline/element/transitions/remove-transition.js";
import { useElementPreview } from "../../timeline/hooks/use-element-preview.js";
import { Section, SectionContent, SectionFields, SectionTitle } from "../../components/section.js";
import { PropertyParamField } from "../../components/editor/panels/properties/components/property-param-field.js";
import { useAssetsPanelStore } from "../../components/editor/panels/assets/assets-panel-store.js";
import { Button } from "../../components/ui/button.js";
import { Separator } from "../../components/ui/separator.js";

type Clip = VideoElement | ImageElement;

type Patch = { type?: string; duration?: MediaTime; params?: ParamValues };

export function ClipTransitionTab({ element, trackId }: { element: Clip; trackId: string }) {
  const { t } = useTranslation();
  const editor = useEditor();
  const setAssetsTab = useAssetsPanelStore((s) => s.setActiveTab);
  const requestAssets = usePropertiesStore((s) => s.requestAssets);
  const { renderElement, previewUpdates } = useElementPreview({ trackId, elementId: element.id, fallback: element });
  // A ref carries the final scrub value through same-event preview+commit.
  // Commit discards the temporary overlay and calls the canonical reducer command,
  // rather than saving a TracksSnapshotCommand that bypasses transition.update.
  const pending = useRef<Patch | null>(null);
  useEffect(
    () => () => {
      if (pending.current) {
        editor.timeline.discardPreview();
        pending.current = null;
      }
    },
    [editor, element.id, trackId],
  );
  const transition = renderElement.transitionIn;
  const run = (command: UpdateTransitionCommand | RemoveTransitionCommand) => {
    try {
      editor.command.execute({ command });
    } catch (error) {
      toast.error(
        (error as { code?: string })?.code === TRANSITION_PREDECESSOR_ERROR_CODE
          ? invalidMessage
          : error instanceof Error
            ? error.message
            : t("トランジションを更新できませんでした。"),
      );
    }
  };
  const commit = () => {
    const patch = pending.current;
    if (!patch) return;
    pending.current = null;
    editor.timeline.discardPreview();
    run(new UpdateTransitionCommand({ trackId, elementId: element.id, patch }));
  };
  const track = useEditor(
    (e) => e.timeline.getElementsWithTracks({ elements: [{ trackId, elementId: element.id }] })[0]?.track,
  );
  const predecessor = track
    ? findTransitionPredecessor({ elements: track.elements as TimelineElement[], elementId: element.id })
    : null;
  const mediaAssets = useEditor((e) => e.media.getAssets());
  const unavailableType = predecessor ? unavailableTransitionMediaType([predecessor, element], mediaAssets) : null;
  const predecessorValid = !!predecessor && !unavailableType;
  const previousType = track ? transitionPredecessorType(track.elements as TimelineElement[], element.id) : "none";
  const invalidCode = unavailableType ? TRANSITION_MEDIA_UNAVAILABLE_ERROR_CODE : TRANSITION_PREDECESSOR_ERROR_CODE;
  const invalidMessage = unavailableType
    ? t(TRANSITION_MEDIA_UNAVAILABLE_MESSAGE, { type: t(transitionPredecessorTypeLabel(unavailableType)) })
    : t(transitionPredecessorMessageKey(previousType), { type: t(transitionPredecessorTypeLabel(previousType)) });

  const maxDuration = transitionDurationLimit(element.duration);
  const previewParam = (key: string) => (value: ParamValue) => {
    if (!transition) return;
    const params = { ...transition.params, [key]: value };
    pending.current = { params };
    previewUpdates({ transitionIn: { ...transition, params } });
  };
  const definition = transition ? transitionsRegistry.get(transition.type) : null;
  return (
    <div className="flex flex-col h-full min-w-0">
      <div className="border-b px-3.5 min-h-11 shrink-0 flex items-center justify-between gap-2">
        <SectionTitle>{t("トランジション")}</SectionTitle>
        {transition && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("トランジションを削除")}
            onClick={() => {
              pending.current = null;
              editor.timeline.discardPreview();
              run(new RemoveTransitionCommand({ trackId, elementId: element.id }));
            }}
          >
            <HugeiconsIcon icon={Delete02Icon} />
          </Button>
        )}
      </div>
      {transition && !predecessorValid && (
        <p role="alert" data-error-code={invalidCode} className="p-4 text-sm text-destructive">
          {invalidMessage}
        </p>
      )}
      {transition && !predecessorValid ? null : !transition || !definition ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 p-4 text-center">
          <HugeiconsIcon icon={ArrowRightDoubleIcon} className="size-10 text-muted-foreground" />
          <h3 className="font-medium">{t("トランジションなし")}</h3>
          <p className="text-muted-foreground text-sm text-balance">
            {t("アセットパネルからこのクリップにトランジションを追加します。")}
          </p>
          <Button
            size="sm"
            onClick={() => {
              setAssetsTab("transitions");
              requestAssets();
            }}
          >
            {t("トランジションを開く")}
          </Button>
        </div>
      ) : (
        <Section showTopBorder={false}>
          <SectionContent className="p-0">
            <SectionFields>
              <div className="px-4 py-3">
                <PropertyParamField
                  param={{
                    key: "type",
                    label: "種類",
                    type: "select",
                    default: transition.type,
                    options: transitionsRegistry.getAll().map((d) => ({ value: d.type, label: d.name })),
                  }}
                  value={transition.type}
                  onPreview={(value) => {
                    pending.current = { type: String(value) };
                  }}
                  onCommit={commit}
                />
              </div>
              <Separator />
              <div className="px-4 py-3">
                <PropertyParamField
                  param={{
                    key: "duration",
                    label: "長さ（秒）",
                    type: "number",
                    min: 1 / TICKS_PER_SECOND,
                    max: mediaTimeToSeconds({ time: maxDuration as MediaTime }),
                    step: 0.01,
                    default: 0.5,
                  }}
                  value={mediaTimeToSeconds({ time: transition.duration })}
                  onPreview={(value) => {
                    const ticks = Math.min(
                      maxDuration,
                      Math.max(1, mediaTimeFromSeconds({ seconds: Number(value) })),
                    ) as MediaTime;
                    pending.current = { duration: ticks };
                    previewUpdates({ transitionIn: { ...transition, duration: ticks } });
                  }}
                  onCommit={commit}
                />
              </div>
              {definition.params.map((param) => (
                <div key={param.key} className="flex flex-col gap-3.5">
                  <Separator />
                  <div className="px-4 py-3">
                    <PropertyParamField
                      param={param}
                      value={transition.params[param.key] ?? param.default}
                      onPreview={previewParam(param.key)}
                      onCommit={commit}
                    />
                  </div>
                </div>
              ))}
            </SectionFields>
          </SectionContent>
        </Section>
      )}
    </div>
  );
}
