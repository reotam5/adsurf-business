import { type RefObject } from "react";
interface UseTimelineDragDropProps {
    containerRef: RefObject<HTMLDivElement | null>;
    headerRef?: RefObject<HTMLElement | null>;
    tracksScrollRef?: RefObject<HTMLDivElement | null>;
    zoomLevel: number;
}
export declare function useTimelineDragDrop({ containerRef, headerRef, tracksScrollRef, zoomLevel, }: UseTimelineDragDropProps): {
    isDragOver: boolean;
    dropTarget: import("../types.js").DropTarget | null;
    dragElementType: "audio" | "video" | "text" | "graphic" | "effect" | "image" | "sticker" | null;
    dragProps: {
        onDragEnter: (event: import("react").DragEvent) => void;
        onDragOver: (event: import("react").DragEvent) => void;
        onDragLeave: (event: import("react").DragEvent) => void;
        onDrop: (event: import("react").DragEvent) => void;
    };
};
export {};
