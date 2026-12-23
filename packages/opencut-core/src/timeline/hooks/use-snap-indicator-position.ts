import { useContainerSize } from "../../hooks/use-container-size.js";
import { timelineTimeToSnappedPixels } from "../index.js";
import { TIMELINE_TRACK_LABELS_COLUMN_WIDTH_PX } from "../components/layout.js";
import { useScrollPosition } from "./use-scroll-position.js";
interface UseSnapIndicatorPositionParams {
  snapPoint: { time: number } | null;
  zoomLevel: number;
  timelineRef: React.RefObject<HTMLDivElement | null>;
  tracksScrollRef: React.RefObject<HTMLDivElement | null>;
}

interface SnapIndicatorPosition {
  leftPosition: number;
  topPosition: number;
  height: number;
}

export function useSnapIndicatorPosition({
  snapPoint,
  zoomLevel,
  timelineRef,
  tracksScrollRef,
}: UseSnapIndicatorPositionParams): SnapIndicatorPosition {
  const { height: timelineHeight } = useContainerSize({ containerRef: timelineRef });
  const { scrollLeft } = useScrollPosition({ scrollRef: tracksScrollRef });
  const timelineContainerHeight = timelineHeight || 400;
  const totalHeight = timelineContainerHeight - 8; // 8px padding from edges

  const timelinePosition = timelineTimeToSnappedPixels({
    time: snapPoint?.time ?? 0,
    zoomLevel,
  });
  const leftPosition = TIMELINE_TRACK_LABELS_COLUMN_WIDTH_PX + timelinePosition - scrollLeft;

  return {
    leftPosition,
    topPosition: 0,
    height: totalHeight,
  };
}
