import { useEffect, useRef, useState } from "react";
import { useEditor } from "../../editor/use-editor.js";
import { useElementSelection } from "../hooks/element/use-element-selection.js";
import { TooltipProvider, Tooltip, TooltipTrigger, TooltipContent } from "../../components/ui/tooltip.js";
import { Button } from "../../components/ui/button.js";
import {
  SplitButton,
  SplitButtonLeft,
  SplitButtonRight,
  SplitButtonSeparator,
} from "../../components/ui/split-button.js";
import { Slider } from "../../components/ui/slider.js";
import { TIMELINE_ZOOM_BUTTON_FACTOR } from "./interaction.js";
import { TIMELINE_ZOOM_MAX } from "../scale.js";
import { sliderToZoom, zoomToSlider } from "../zoom-utils.js";
import { ScenesView } from "../../components/editor/scenes-view.js";
import { type TActionWithOptionalArgs, invokeAction } from "../../actions/index.js";
import { canToggleSourceAudio, getSourceAudioActionLabel, isSourceAudioSeparated } from "../audio-separation/index.js";
import { hasMediaId } from "../index.js";
import { cn } from "../../utils/ui.js";
import { useTimelineStore } from "../timeline-store.js";
import { ScrollArea } from "../../components/ui/scroll-area.js";
import {
  Bookmark02Icon,
  Delete02Icon,
  ScissorIcon,
  MagnetIcon,
  SearchAddIcon,
  SearchMinusIcon,
  Copy01Icon,
  AlignLeftIcon,
  AlignRightIcon,
  Link02Icon,
  Layers01Icon,
  Chart03Icon,
  Unlink02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { OcRippleIcon } from "../../components/icons/index.js";
import { GraphEditorPopover } from "./graph-editor/popover.js";
import { PopoverTrigger } from "../../components/ui/popover.js";
import { useGraphEditorController } from "./graph-editor/use-controller.js";

export function TimelineToolbar({
  zoomLevel,
  minZoom,
  setZoomLevel,
}: {
  zoomLevel: number;
  minZoom: number;
  setZoomLevel: ({ zoom }: { zoom: number }) => void;
}) {
  // DSN visual pass (minor): drive the toolbar edge fades from the actual
  // scroll position - right fade only while more actions sit to the right,
  // mirrored left fade once scrolled (CSS in ved-tailwind.css, mobile only).
  const toolbarScrollRef = useRef<HTMLDivElement>(null);
  const [toolbarScroll, setToolbarScroll] = useState<"start" | "middle" | "end" | "none">("start");
  useEffect(() => {
    const el = toolbarScrollRef.current;
    if (!el) return;
    const update = () => {
      const max = el.scrollWidth - el.clientWidth;
      setToolbarScroll(max <= 0 ? "none" : el.scrollLeft <= 1 ? "start" : el.scrollLeft >= max - 1 ? "end" : "middle");
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      el.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  const handleZoom = ({ direction }: { direction: "in" | "out" }) => {
    const newZoomLevel =
      direction === "in"
        ? Math.min(TIMELINE_ZOOM_MAX, zoomLevel * TIMELINE_ZOOM_BUTTON_FACTOR)
        : Math.max(minZoom, zoomLevel / TIMELINE_ZOOM_BUTTON_FACTOR);
    setZoomLevel({ zoom: newZoomLevel });
  };

  return (
    <ScrollArea ref={toolbarScrollRef} data-scroll={toolbarScroll} className="scrollbar-hidden ved-timeline-toolbar">
      {/* w-full min-w-max: content width drives horizontal scroll inside
			    the existing ScrollArea on narrow viewports (DSN mobile finding:
			    toolbar actions were clipped at the right edge). All actions
			    preserved; nothing condenses or hides. */}
      <div className="flex h-10 w-full min-w-max items-center justify-between border-b px-2 py-1">
        <ToolbarLeftSection />

        <SceneSelector />

        <ToolbarRightSection
          zoomLevel={zoomLevel}
          minZoom={minZoom}
          onZoomChange={(zoom) => setZoomLevel({ zoom })}
          onZoom={handleZoom}
        />
      </div>
    </ScrollArea>
  );
}

function ToolbarLeftSection() {
  const editor = useEditor();
  const mediaAssets = useEditor((currentEditor) => currentEditor.media.getAssets());
  const { selectedElements } = useElementSelection();
  const graphEditor = useGraphEditorController();
  const isCurrentlyBookmarked = useEditor((e) => e.scenes.isBookmarked({ time: e.playback.getCurrentTime() }));
  const selectedElement =
    selectedElements.length === 1
      ? (editor.timeline.getElementsWithTracks({
          elements: selectedElements,
        })[0] ?? null)
      : null;
  const selectedMediaAsset = (() => {
    if (!selectedElement) {
      return null;
    }

    const { element } = selectedElement;
    if (!hasMediaId(element)) {
      return null;
    }

    return mediaAssets.find((asset) => asset.id === element.mediaId) ?? null;
  })();
  const canToggleSelectedSourceAudio =
    !!selectedElement && canToggleSourceAudio(selectedElement.element, selectedMediaAsset);
  const sourceAudioLabel =
    selectedElement?.element.type === "video"
      ? getSourceAudioActionLabel({
          element: selectedElement.element,
        })
      : "Extract audio";
  const isSelectedSourceAudioSeparated =
    selectedElement?.element.type === "video" &&
    isSourceAudioSeparated({
      element: selectedElement.element,
    });

  const handleAction = ({ action, event }: { action: TActionWithOptionalArgs; event: React.MouseEvent }) => {
    event.stopPropagation();
    invokeAction(action);
  };

  return (
    <div className="flex items-center gap-1">
      <TooltipProvider delayDuration={500}>
        <ToolbarButton
          icon={<HugeiconsIcon icon={ScissorIcon} />}
          tooltip="Split element"
          onClick={({ event }) => handleAction({ action: "split", event })}
        />

        <ToolbarButton
          icon={<HugeiconsIcon icon={AlignLeftIcon} />}
          tooltip="Split left"
          onClick={({ event }) => handleAction({ action: "split-left", event })}
        />

        <ToolbarButton
          icon={<HugeiconsIcon icon={AlignRightIcon} />}
          tooltip="Split right"
          onClick={({ event }) => handleAction({ action: "split-right", event })}
        />

        <ToolbarButton
          icon={<HugeiconsIcon icon={isSelectedSourceAudioSeparated ? Unlink02Icon : Link02Icon} />}
          tooltip={sourceAudioLabel}
          disabled={!canToggleSelectedSourceAudio}
          onClick={({ event }) => handleAction({ action: "toggle-source-audio", event })}
        />

        <ToolbarButton
          icon={<HugeiconsIcon icon={Copy01Icon} />}
          tooltip="Duplicate element"
          onClick={({ event }) => handleAction({ action: "duplicate-selected", event })}
        />

        <ToolbarButton
          icon={<HugeiconsIcon icon={Delete02Icon} />}
          tooltip="Delete element"
          onClick={({ event }) => handleAction({ action: "delete-selected", event })}
        />

        <div className="bg-border mx-1 h-6 w-px" />

        <Tooltip>
          <ToolbarButton
            icon={<HugeiconsIcon icon={Bookmark02Icon} />}
            isActive={isCurrentlyBookmarked}
            tooltip={isCurrentlyBookmarked ? "Remove bookmark" : "Add bookmark"}
            onClick={({ event }) => handleAction({ action: "toggle-bookmark", event })}
          />
        </Tooltip>

        <GraphEditorPopover
          open={graphEditor.open}
          onOpenChange={graphEditor.onOpenChange}
          value={graphEditor.state.status === "ready" ? graphEditor.state.cubicBezier : null}
          message={graphEditor.state.message}
          componentOptions={graphEditor.state.componentOptions}
          activeComponentKey={graphEditor.state.activeComponentKey}
          onActiveComponentKeyChange={graphEditor.onActiveComponentKeyChange}
          onPreviewValue={graphEditor.onPreviewValue}
          onCommitValue={graphEditor.onCommitValue}
          onCancelPreview={graphEditor.onCancelPreview}
        >
          <ToolbarButton
            icon={<HugeiconsIcon icon={Chart03Icon} />}
            tooltip={graphEditor.tooltip}
            disabled={!graphEditor.canOpen}
            buttonWrapper={(button) =>
              graphEditor.canOpen ? <PopoverTrigger asChild>{button}</PopoverTrigger> : button
            }
          />
        </GraphEditorPopover>
      </TooltipProvider>
    </div>
  );
}

function SceneSelector() {
  const editor = useEditor();
  const currentScene = editor.scenes.getActiveScene();

  return (
    <div>
      <SplitButton className="border-foreground/10 border">
        <SplitButtonLeft>{currentScene?.name || "No Scene"}</SplitButtonLeft>
        <SplitButtonSeparator />
        <ScenesView>
          <SplitButtonRight onClick={() => {}}>
            <HugeiconsIcon icon={Layers01Icon} className="size-4" />
          </SplitButtonRight>
        </ScenesView>
      </SplitButton>
    </div>
  );
}

function ToolbarRightSection({
  zoomLevel,
  minZoom,
  onZoomChange,
  onZoom,
}: {
  zoomLevel: number;
  minZoom: number;
  onZoomChange: (zoom: number) => void;
  onZoom: (options: { direction: "in" | "out" }) => void;
}) {
  const snappingEnabled = useTimelineStore((s) => s.snappingEnabled);
  const rippleEditingEnabled = useTimelineStore((s) => s.rippleEditingEnabled);
  const toggleSnapping = useTimelineStore((s) => s.toggleSnapping);
  const toggleRippleEditing = useTimelineStore((s) => s.toggleRippleEditing);

  return (
    <div className="flex items-center gap-1">
      <TooltipProvider delayDuration={500}>
        <ToolbarButton
          icon={<HugeiconsIcon icon={MagnetIcon} />}
          isActive={snappingEnabled}
          tooltip="Auto snapping"
          onClick={() => toggleSnapping()}
        />

        <ToolbarButton
          icon={<OcRippleIcon size={24} className="scale-110" />}
          isActive={rippleEditingEnabled}
          tooltip="Ripple editing"
          onClick={() => toggleRippleEditing()}
        />
      </TooltipProvider>

      <div className="bg-border mx-1 h-6 w-px" />

      <div className="flex items-center gap-1">
        <Button variant="text" size="icon" onClick={() => onZoom({ direction: "out" })}>
          <HugeiconsIcon icon={SearchMinusIcon} />
        </Button>
        <Slider
          className="w-28"
          value={[zoomToSlider({ zoomLevel, minZoom })]}
          onValueChange={(values) => onZoomChange(sliderToZoom({ sliderPosition: values[0], minZoom }))}
          min={0}
          max={1}
          step={0.005}
        />
        <Button variant="text" size="icon" onClick={() => onZoom({ direction: "in" })}>
          <HugeiconsIcon icon={SearchAddIcon} />
        </Button>
      </div>
    </div>
  );
}

function ToolbarButton({
  icon,
  tooltip,
  onClick,
  disabled,
  isActive,
  buttonWrapper,
}: {
  icon: React.ReactNode;
  tooltip: string;
  onClick?: ({ event }: { event: React.MouseEvent }) => void;
  disabled?: boolean;
  isActive?: boolean;
  buttonWrapper?: (button: React.ReactElement) => React.ReactElement;
}) {
  const button = (
    <Button
      variant={isActive ? "secondary" : "text"}
      size="icon"
      disabled={disabled}
      onClick={onClick ? (event) => onClick({ event }) : undefined}
      className={cn("rounded-sm", disabled ? "cursor-not-allowed opacity-50" : "")}
    >
      {icon}
    </Button>
  );
  const trigger = disabled ? (
    <span className="inline-flex">{button}</span>
  ) : buttonWrapper ? (
    buttonWrapper(button)
  ) : (
    button
  );

  return (
    <Tooltip delayDuration={200}>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}
