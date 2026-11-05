/** Runtime-only descriptor. Caller preserves append order and authoritative metadata. */
export type ReferenceInput = {
  edgeId: string;
  sourceId: string;
  role: string;
  label: string;
  mediaType: "image" | "video" | "audio" | "text" | null;
  url: string | null;
  stale: boolean;
  filename?: string;
  valid: boolean;
  reason?: string;
};
/** Selection is not permission to rewrite a plain prompt or assign a provider token. */
export type ReferenceSelection = Pick<ReferenceInput, "edgeId" | "sourceId" | "role">;
/** Explicit bindings only. A filename-looking substring is never enough. */
export type ReferenceMention = ReferenceSelection & {
  start: number;
  end: number;
  text: string;
};
