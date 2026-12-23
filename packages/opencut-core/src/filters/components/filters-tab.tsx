"use client";

import { usePropertiesStore } from "../../components/editor/panels/properties/stores/properties-store.js";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  ArrowUp01Icon,
  ArrowDown01Icon,
  Delete02Icon,
  ViewIcon,
  ViewOffSlashIcon,
  SlidersHorizontalIcon,
  DragDropVerticalIcon,
} from "@hugeicons/core-free-icons";
import { useEditor } from "../../editor/use-editor.js";
import { useIsMobile } from "../../hooks/use-mobile.js";
import type { VideoElement, ImageElement } from "../../timeline/index.js";
import type { ParamValue, ParamValues } from "../../params/index.js";
import { filtersRegistry } from "../registry.js";
import { UpdateClipFilterParamsCommand } from "../../commands/timeline/element/filters/update-filter-params.js";
import { RemoveClipFilterCommand } from "../../commands/timeline/element/filters/remove-filter.js";
import { ReorderClipFiltersCommand } from "../../commands/timeline/element/filters/reorder-filters.js";
import { ToggleClipFilterCommand } from "../../commands/timeline/element/filters/toggle-filter.js";
import type { Command } from "../../commands/base-command.js";
import { useElementPreview } from "../../timeline/hooks/use-element-preview.js";
import { Section, SectionHeader, SectionContent, SectionFields, SectionTitle } from "../../components/section.js";
import { PropertyParamField } from "../../components/editor/panels/properties/components/property-param-field.js";
import { useAssetsPanelStore } from "../../components/editor/panels/assets/assets-panel-store.js";
import { Button } from "../../components/ui/button.js";
import { Separator } from "../../components/ui/separator.js";
import { cn } from "../../utils/ui.js";

type Clip = VideoElement | ImageElement;

export function ClipFiltersTab({ element, trackId }: { element: Clip; trackId: string }) {
  const { t } = useTranslation();
  const editor = useEditor();
  const isMobile = useIsMobile();
  const setAssetsTab = useAssetsPanelStore((s) => s.setActiveTab);
  const requestAssets = usePropertiesStore((s) => s.requestAssets);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const { renderElement, previewUpdates } = useElementPreview({ trackId, elementId: element.id, fallback: element });
  const pending = useRef<{ filterId: string; params: ParamValues } | null>(null);
  useEffect(
    () => () => {
      if (pending.current) {
        editor.timeline.discardPreview();
        pending.current = null;
      }
    },
    [editor, element.id, trackId],
  );
  const filters = renderElement.filters ?? [];
  const run = (command: Command) => {
    try {
      editor.command.execute({ command });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("調整を更新できませんでした。"));
    }
  };
  const clearPreview = () => {
    if (pending.current) {
      pending.current = null;
      editor.timeline.discardPreview();
    }
  };
  const commit = () => {
    const next = pending.current;
    if (!next) return;
    clearPreview();
    run(new UpdateClipFilterParamsCommand({ trackId, elementId: element.id, ...next }));
  };
  const previewParam = (filterId: string, key: string) => (value: ParamValue) => {
    const current = filters.find((f) => f.id === filterId);
    if (!current) return;
    const params = { ...current.params, [key]: value };
    pending.current = { filterId, params };
    previewUpdates({ filters: filters.map((f) => (f.id === filterId ? { ...f, params } : f)) });
  };
  const reorder = (filterId: string, newIndex: number) => {
    clearPreview();
    run(new ReorderClipFiltersCommand({ trackId, elementId: element.id, filterId, newIndex }));
  };
  const dragIndex = filters.findIndex((f) => f.id === dragId);
  return (
    <div className="flex flex-col h-full min-w-0">
      <div className="border-b px-3.5 min-h-11 shrink-0 flex items-center">
        <SectionTitle>{t("調整")}</SectionTitle>
      </div>
      {filters.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 p-4 text-center">
          <HugeiconsIcon icon={SlidersHorizontalIcon} className="size-10 text-muted-foreground" />
          <h3 className="font-medium">{t("調整なし")}</h3>
          <p className="text-muted-foreground text-sm text-balance">
            {t("アセットパネルからこのクリップに調整を追加します。")}
          </p>
          <Button
            size="sm"
            onClick={() => {
              setAssetsTab("adjustment");
              requestAssets();
            }}
          >
            {t("調整を開く")}
          </Button>
        </div>
      ) : (
        <ul className="flex flex-col min-w-0">
          {filters.map((filter, index) => {
            const definition = filtersRegistry.get(filter.type);
            const ref = { trackId, elementId: element.id, filterId: filter.id };
            return (
              <li
                key={filter.id}
                className={cn(
                  "list-none min-w-0",
                  dragId === filter.id && "opacity-40",
                  dropIndex === index && dragIndex >= 0 && index < dragIndex && "border-t-2 border-primary",
                  dropIndex === index && dragIndex >= 0 && index > dragIndex && "border-b-2 border-primary",
                )}
                onDragOver={(event) => {
                  if (dragId) {
                    event.preventDefault();
                    setDropIndex(index);
                  }
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (dragId && dragIndex !== index) reorder(dragId, index);
                  setDragId(null);
                  setDropIndex(null);
                }}
              >
                <Section sectionKey={`clip-filter:${element.id}:${filter.id}`} collapsible showTopBorder={false}>
                  <div
                    draggable={!isMobile}
                    onDragStart={(event) => {
                      event.dataTransfer.setData("text/plain", filter.id);
                      event.dataTransfer.effectAllowed = "move";
                      setDragId(filter.id);
                    }}
                    onDragEnd={() => {
                      setDragId(null);
                      setDropIndex(null);
                    }}
                  >
                    <SectionHeader
                      className="min-h-11 cursor-move max-md:h-auto max-md:flex-col max-md:items-stretch max-md:gap-0 max-md:py-2 max-md:[&>button]:min-h-9 max-md:[&>div]:justify-end"
                      trailing={
                        <div
                          className="flex shrink-0 items-center gap-0.5"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <Button
                            variant="ghost"
                            size="icon"
                            className="md:hidden h-8 w-7"
                            aria-label={t("調整を上へ移動")}
                            disabled={index === 0}
                            onClick={() => reorder(filter.id, index - 1)}
                          >
                            <HugeiconsIcon icon={ArrowUp01Icon} size={14} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="md:hidden h-8 w-7"
                            aria-label={t("調整を下へ移動")}
                            disabled={index === filters.length - 1}
                            onClick={() => reorder(filter.id, index + 1)}
                          >
                            <HugeiconsIcon icon={ArrowDown01Icon} size={14} />
                          </Button>
                          <Button
                            variant={filter.enabled ? "secondary" : "ghost"}
                            size="icon"
                            className="h-8 w-7"
                            aria-label={t("{{name}} を切り替え", { name: t(definition.name) })}
                            aria-pressed={filter.enabled}
                            onClick={() => {
                              clearPreview();
                              run(new ToggleClipFilterCommand(ref));
                            }}
                          >
                            <HugeiconsIcon icon={filter.enabled ? ViewIcon : ViewOffSlashIcon} size={14} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-7"
                            aria-label={t("{{name}} を削除", { name: t(definition.name) })}
                            onClick={() => {
                              clearPreview();
                              run(new RemoveClipFilterCommand(ref));
                            }}
                          >
                            <HugeiconsIcon icon={Delete02Icon} size={14} />
                          </Button>
                        </div>
                      }
                    >
                      <span className="hidden md:inline-flex shrink-0 text-muted-foreground">
                        <HugeiconsIcon icon={DragDropVerticalIcon} size={14} />
                      </span>
                      <SectionTitle
                        className={cn(
                          "min-w-0 truncate max-md:whitespace-normal max-md:overflow-visible max-md:text-clip",
                          !filter.enabled && "text-muted-foreground",
                        )}
                      >
                        {t(definition.name)}
                      </SectionTitle>
                    </SectionHeader>
                  </div>
                  <SectionContent className={cn("p-0", !filter.enabled && "opacity-50")}>
                    <SectionFields>
                      {definition.params.map((param) => (
                        <div key={param.key} className="flex flex-col gap-3.5">
                          <div className="px-4 py-3">
                            <PropertyParamField
                              param={param}
                              value={filter.params[param.key] ?? param.default}
                              onPreview={previewParam(filter.id, param.key)}
                              onCommit={commit}
                            />
                          </div>
                          <Separator />
                        </div>
                      ))}
                    </SectionFields>
                  </SectionContent>
                </Section>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
