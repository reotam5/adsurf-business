import type { ParamValues } from "../params/index.js";
import type { TimelineTrack } from "../timeline/types.js";
import type { SerializedProject } from "../services/storage/types.js";
import { canonicalStringify } from "../platform/history-fragments.js";

/** Session-only view projection. Loading/thumbnail autosaves must not turn
 * font-aware caption layout into an edit. A real caption-param action owns
 * resolution; unrelated actions keep the durable pending form unchanged. */
export class PendingLayoutProjection {
  private records = new Map<string, { original: ParamValues; derived: string; canvas: string }>();

  private resolveToken = 0;

  private elements(project: SerializedProject): TimelineTrack["elements"][number][] {
    const result: TimelineTrack["elements"][number][] = [];
    for (const scene of project.scenes)
      for (const track of [scene.tracks.main, ...scene.tracks.overlay, ...scene.tracks.audio])
        result.push(...track.elements);
    return result;
  }

  async resolve(project: SerializedProject, layout: () => Promise<unknown>): Promise<void> {
    const token = ++this.resolveToken;
    const originals = new Map<string, ParamValues>();
    const elements = this.elements(project);
    for (const element of elements) {
      if (element.type === "text" && element.params["layout.pending"] === true) {
        if (elements.filter((candidate) => candidate.type === "text" && candidate.id === element.id).length !== 1)
          throw new Error("Ambiguous pending text ID in caption projection");
        originals.set(element.id, structuredClone(element.params));
      }
    }

    const canvas = canonicalStringify(project.settings.canvasSize);
    await layout(); // failure never publishes partial projection records
    const records = new Map<string, { original: ParamValues; derived: string; canvas: string }>();
    for (const element of this.elements(project)) {
      const original = originals.get(element.id);
      if (original && element.type === "text")
        records.set(element.id, {
          original,
          derived: canonicalStringify(element.params),
          canvas,
        });
    }

    // A failed/stale load must not remove or replace the readable session's
    // projection. ProjectManager separately fences stale scene publication.
    if (token === this.resolveToken) this.records = records;
  }

  serialize(project: SerializedProject, captureAction = false): SerializedProject {
    const result = structuredClone(project);
    for (const element of this.elements(result)) {
      const record = this.records.get(element.id);
      if (!record || element.type !== "text") continue;
      // Resizing canvas changes layout context while absolute visible params
      // stay fixed. That real settings action owns resolution too; otherwise
      // a headless reopen would reflow pending params to a different position.
      if (
        canonicalStringify(element.params) === record.derived &&
        canonicalStringify(project.settings.canvasSize) === record.canvas
      )
        element.params = structuredClone(record.original);
      else if (captureAction) {
        // Retire on real logical capture, not wire success: a second admitted
        // action may change params back while the first immutable action saves.
        // Failed saves retain that immutable action and block new admission.
        this.records.delete(element.id);
      }
    }

    return result;
  }
}
