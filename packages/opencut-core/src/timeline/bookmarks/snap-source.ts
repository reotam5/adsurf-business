import type { Bookmark } from "../index.js";
import type { SnapPoint } from "../snapping/index.js";
import type { MediaTime } from "../../wasm/index.js";

export function getBookmarkSnapPoints({
  bookmarks,
  excludeBookmarkTime,
}: {
  bookmarks: Bookmark[];
  excludeBookmarkTime?: MediaTime;
}): SnapPoint[] {
  return bookmarks.flatMap((bookmark) => {
    if (excludeBookmarkTime != null && bookmark.time === excludeBookmarkTime) {
      return [];
    }

    return [{ time: bookmark.time, type: "bookmark" satisfies SnapPoint["type"] }];
  });
}
