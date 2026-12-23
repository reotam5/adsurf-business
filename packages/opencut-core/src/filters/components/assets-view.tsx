"use client";

import { useTranslation } from "react-i18next";

import { useCallback } from "react";
import { toast } from "sonner";
import { PanelView } from "../../components/editor/panels/assets/views/base-panel.js";
import { DraggableItem } from "../../components/editor/panels/assets/draggable-item.js";
import { resolveClipApplyTarget } from "../../components/editor/panels/assets/apply-target.js";
import { filtersRegistry } from "../registry.js";
import type { FilterDefinition } from "../types.js";
import { AddClipFilterCommand } from "../../commands/timeline/element/filters/add-filter.js";
import { buildDefaultParamValues } from "../../params/registry.js";
import { useEditor } from "../../editor/use-editor.js";

export function AdjustmentsView() {
  const { t } = useTranslation();
  const filters = filtersRegistry.getAll();

  return (
    <PanelView title={t("調整")}>
      <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))" }}>
        {filters.map((filter) => (
          <FilterItem key={filter.type} filter={filter} />
        ))}
      </div>
    </PanelView>
  );
}

/** Live CSS-filter swatch: the definition's REAL toCssFilter chain over a
 *  fixed gradient, matching what the canvas rasterizer applies. */
function FilterPreview({ filter }: { filter: FilterDefinition }) {
  const params = buildDefaultParamValues(filter.params);
  return (
    <div
      className="size-full"
      style={{
        background: "linear-gradient(135deg, #3b82f6 0%, #22c55e 50%, #f97316 100%)",
        filter: filter.toCssFilter({ params }),
      }}
    />
  );
}

function FilterItem({ filter }: { filter: FilterDefinition }) {
  const { t } = useTranslation();
  const editor = useEditor();

  const handleApply = useCallback(() => {
    const { target, reason } = resolveClipApplyTarget({ editor });
    if (!target) {
      toast.error(reason ?? "Select a clip on the timeline first.");
      return;
    }

    try {
      editor.command.execute({
        command: new AddClipFilterCommand({
          trackId: target.trackId,
          elementId: target.elementId,
          filterType: filter.type,
        }),
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not apply the adjustment.");
    }
  }, [editor, filter.type]);

  return (
    <DraggableItem
      name={t(filter.name)}
      preview={<FilterPreview filter={filter} />}
      isDraggable={false}
      onAddToTimeline={handleApply}
      aspectRatio={1}
      isRounded
      variant="card"
      containerClassName="w-full"
    />
  );
}
