"use client";

import { ScrollArea } from "../../../ui/scroll-area.js";
import { Button } from "../../../ui/button.js";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../ui/tooltip.js";
import { useEditor } from "../../../../editor/use-editor.js";
import { useElementSelection } from "../../../../timeline/hooks/element/use-element-selection.js";
import { usePropertiesStore } from "./stores/properties-store.js";
import { getPropertiesConfig } from "./registry.js";
import { cn } from "../../../../utils/ui.js";
import { EmptyView } from "./empty-view.js";
// VED host chrome localization (DSN visual pass): visible chrome labels run
// through the host's shared i18next instance (JA keys, EN values in
// apps/web i18n.ts).
import { useTranslation } from "react-i18next";

export function PropertiesPanel() {
  const { t } = useTranslation();
  const editor = useEditor();
  useEditor((e) => e.scenes.getActiveSceneOrNull());
  useEditor((e) => e.media.getAssets());
  const { selectedElements } = useElementSelection();
  const { activeTabPerType, setActiveTab } = usePropertiesStore();

  if (selectedElements.length === 0) {
    return (
      <div className="panel bg-background flex h-full flex-col items-center justify-center overflow-hidden rounded-sm border">
        <EmptyView />
      </div>
    );
  }

  if (selectedElements.length > 1) {
    return (
      <div className="panel bg-background flex h-full flex-col items-center justify-center overflow-hidden rounded-sm border">
        <p className="text-muted-foreground text-sm">
          {t("{{count}} 個の要素を選択中", { count: selectedElements.length })}
        </p>
      </div>
    );
  }

  const mediaAssets = editor.media.getAssets();

  const elementsWithTracks = editor.timeline.getElementsWithTracks({
    elements: selectedElements,
  });
  const elementWithTrack = elementsWithTracks[0];

  if (!elementWithTrack) return null;

  const { element, track } = elementWithTrack;
  const config = getPropertiesConfig({ element, mediaAssets });
  const visibleTabs = config.tabs;

  const storedTabId = activeTabPerType[element.type];
  const isStoredTabVisible = visibleTabs.some((t) => t.id === storedTabId);
  const activeTabId = isStoredTabVisible ? storedTabId : config.defaultTab;
  const activeTab = visibleTabs.find((t) => t.id === activeTabId) ?? visibleTabs[0];

  if (!activeTab) return null;

  return (
    <div className="panel bg-background flex h-full overflow-hidden rounded-sm border">
      <TooltipProvider delayDuration={0}>
        <div className="flex shrink-0 flex-col gap-0.5 border-r p-1 scrollbar-hidden overflow-y-auto">
          {visibleTabs.map((tab) => (
            <Tooltip key={tab.id}>
              <TooltipTrigger asChild>
                <Button
                  variant={tab.id === activeTab.id ? "secondary" : "ghost"}
                  size="icon"
                  onClick={() =>
                    setActiveTab({
                      elementType: element.type,
                      tabId: tab.id,
                    })
                  }
                  aria-label={t(tab.label)}
                  className={cn("shrink-0", "h-8 w-8", tab.id !== activeTab.id && "text-muted-foreground")}
                >
                  {tab.icon}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">{t(tab.label)}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      </TooltipProvider>
      <ScrollArea className="flex-1 scrollbar-hidden">{activeTab.content({ trackId: track.id })}</ScrollArea>
    </div>
  );
}
