import { EditorCore } from "opencut-core/core/index.js";
import type { EntityProjectsAdapter } from "opencut-core/platform/entity-projects-adapter.js";
import type { VedMediaAssetRef } from "opencut-core/platform/project-document.js";
import type { MediaAsset } from "opencut-core/media/types.js";
import type { MediaPersistenceOverride } from "opencut-core/services/storage/service.js";
import { toast } from "sonner";

// Fenced VED media persistence override (HIS v13 areas 3+4).
//
// Every mutation is fenced on the session token: a session close/dispose
// flips `alive`, the shell drains the in-flight queue during teardown, and
// any late success that lands after disposal binds NOTHING into the
// adapter - it can never dirty the next session. Upload + binding +
// markDirty happen only while alive.
//
// Save/delete for one media id are serialized through a per-id chain, so
// RemoveMediaAssetCommand's delete and AddMediaAssetCommand's undo can
// never race a still-running upload: the delete settles after the upload,
// and an undo re-save restores the EXISTING binding from the remembered
// map instead of re-uploading the bytes.

export interface VedMediaPersistenceHandle extends MediaPersistenceOverride {
  /** Wait for the queue to reach QUIESCENCE - every upload/delete settled
   *  and nothing newly enqueued mid-drain (HIS arch A: never one
   *  Promise.all over a mutable map). Rejects with the first RECORDED
   *  failure and KEEPS it recorded: a failed import blocks saves until the
   *  user deliberately dismisses it (or re-imports). */
  drain(): Promise<void>;
  /** Recorded import failures not yet dismissed. */
  hasFailures(): boolean;
  /** Deliberate dismiss (HIS arch A rev3): clears ONLY failure records
   *  whose rollback is VERIFIED complete (no bin asset, no timeline
   *  element, no document binding for the failed media id). A record
   *  without visible rollback stays and keeps blocking - bookkeeping is
   *  not evidence of rollback. Retry of an import means re-importing. */
  dismissFailures(): void;
  /** Admission freeze for close (HIS arch A): NEW imports/deletes reject
   *  immediately while in-flight work settles normally. */
  beginClose(): void;
  /** Lift the admission freeze when a close FAILED and the session is
   *  re-armed for retry (imports must work again in the still-live session). */
  cancelClose(): void;
  /** Merge more already-durable bindings into the undo-restore cache -
   *  called again after wired intake (HIS arch A: seed after hydration
   *  AND intake, not before intake only). */
  seed(entries: VedMediaAssetRef[]): void;
  /** Permanently fence the session: later saves reject, late results drop. */
  dispose(): void;
  isDisposed(): boolean;
}

export function createVedMediaPersistenceOverride({
  apiBase,
  fetchFn,
  workflowId,
  adapter,
  seedBindings = [],
}: {
  apiBase: string;
  fetchFn: typeof fetch;
  workflowId: string;
  adapter: EntityProjectsAdapter;
  /** Bindings already durable in the reopened document: remove+undo of a
   *  wired/reopened server asset restores THESE, never re-uploads (HIS v14
   *  area 4). Seeded from the primed adapter at session setup. */
  seedBindings?: VedMediaAssetRef[];
}): VedMediaPersistenceHandle {
  let alive = true;
  // Admission freeze (HIS arch A): set by beginClose() at the START of a
  // close drain. New imports/deletes reject from that instant; in-flight
  // per-id chains settle normally and drain() still awaits them.
  let closing = false;
  const chains = new Map<string, Promise<unknown>>();
  // Every unsettled chain link, so drain() can loop to QUIESCENCE: work
  // enqueued while a drain is in progress is still awaited (HIS arch A).
  const pending = new Set<Promise<unknown>>();
  // First failure per chain, surfaced by drain() (HIS v14 area 4): close /
  // render can never report success over a failed import.
  // Recorded failures WITH their media id (HIS v14 area 4 + arch A rev3):
  // RETAINED until dismissFailures() VERIFIES the rollback removed every
  // live reference - never silently forgotten by an observing drain.
  const failures: Array<{ id: string; error: unknown }> = [];
  // id -> binding already durable for this document (seeded) or uploaded
  // this session (kept after delete so an undo restores the same binding).
  const bindings = new Map<string, VedMediaAssetRef>(seedBindings.map((b) => [b.id, b]));

  function assertAlive(): void {
    if (!alive) throw new Error("VED media session is disposed");
    if (adapter.isDisposed()) throw new Error("VED adapter session is disposed");
  }

  function assertAdmission(): void {
    assertAlive();
    if (closing) throw new Error("VED media session is closing - new imports are no longer admitted");
  }

  function enqueue(id: string, op: () => Promise<void>): Promise<void> {
    const run = (chains.get(id) ?? Promise.resolve()).then(op);
    pending.add(run);
    // The chain LINK swallows (so one failure does not jam later ops for
    // the same id) but RECORDS (with the media id, for verified
    // dismissal); the returned run itself rejects.
    chains.set(
      id,
      run
        .catch((error) => {
          failures.push({ id, error });
        })
        .finally(() => {
          pending.delete(run);
        }),
    );
    return run;
  }

  async function uploadAsset(mediaAsset: MediaAsset): Promise<VedMediaAssetRef> {
    assertAlive();
    // Canonical owned-asset upload (grounded in apps/api/src/node-studio/
    // app/assets.ts receiveUploadedAsset + apps/web/src/api.ts upload()):
    // POST /api/studio/uploads, multipart with `workflowId` field FIRST
    // (fields parse in order), then ONE `file` part.
    const form = new FormData();
    form.append("workflowId", workflowId);
    form.append("file", mediaAsset.file, mediaAsset.name);
    const response = await fetchFn(`${apiBase}/api/studio/uploads`, {
      method: "POST",
      body: form,
      credentials: "include",
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`Asset upload failed (${response.status}): ${text}`);
    }

    // Validate the FULL owned-asset DTO, not any truthy id (HIS v14 area 1).
    const json = (await response.json()) as {
      asset?: { id?: unknown; name?: unknown; mimeType?: unknown; sizeBytes?: unknown; kind?: unknown };
    };
    const asset = json?.asset;
    if (
      !asset ||
      typeof asset.id !== "string" ||
      !asset.id ||
      typeof asset.mimeType !== "string" ||
      (asset.kind !== "video" && asset.kind !== "image" && asset.kind !== "audio")
    ) {
      throw new Error("Asset upload returned an invalid owned-asset DTO");
    }

    return {
      id: mediaAsset.id,
      assetId: asset.id,
      kind: asset.kind,
      name: typeof asset.name === "string" ? asset.name : mediaAsset.name,
      ...(typeof mediaAsset.duration === "number" && Number.isFinite(mediaAsset.duration)
        ? { sourceDuration: mediaAsset.duration }
        : {}),
      // hasAudio is probed by the intake/playback path; never fabricated here.
    };
  }

  const handle: VedMediaPersistenceHandle = {
    // Server-backed VED media lives in the document's mediaAssets map;
    // loadAll is a no-op for the same reason the previous override had it.
    loadAllMediaAssets: async () => [],
    saveMediaAsset({ mediaAsset }) {
      // ASYNC rejection contract (HIS v15): the command layer calls
      // persistence(...).catch(...) WITHOUT a surrounding try, so a
      // synchronous admission throw bypasses its rollback and failure
      // recording. Admission failures REJECT instead - undo/redo and
      // batch paths all take the recorded rollback path.
      try {
        assertAdmission();
      } catch (error) {
        return Promise.reject(error);
      }

      return enqueue(mediaAsset.id, async () => {
        // Undo-restore cache with a lazy fall-through to the document's
        // CURRENT binding (HIS arch A): intake-added or hydrated
        // bindings resolve even when the seed ran before they landed.
        const existing = bindings.get(mediaAsset.id) ?? adapter.getMediaAsset(mediaAsset.id);
        if (existing && !bindings.has(mediaAsset.id)) bindings.set(mediaAsset.id, existing);
        if (existing) {
          // Undo path: restore the previously uploaded binding without
          // re-uploading (HIS v13 area 3). Bytes stay in the library.
          assertAlive();
          adapter.mergeMediaAssets([existing]);
          EditorCore.getInstance().save.markDirty({ force: true });
          return;
        }

        const binding = await uploadAsset(mediaAsset);
        try {
          assertAlive();
          adapter.mergeMediaAssets([binding]);
          bindings.set(mediaAsset.id, binding);
          EditorCore.getInstance().save.markDirty({ force: true });
        } catch (bindingError) {
          // Upload succeeded but the session/adapter is gone: the bytes
          // are DELIBERATELY retained in the user's owned library, and the
          // user hears about it - and the caller REJECTS (HIS v14 area 4):
          // no path may observe a successful import that is not bound.
          console.error(`VED upload ${binding.assetId} retained in library; binding failed:`, bindingError);
          toast.error("Uploaded to your library, but it couldn't be attached to this edit", {
            description: "The file stays in your video-edit library.",
          });
          throw bindingError;
        }
      });
    },
    deleteMediaAsset({ id }) {
      try {
        assertAdmission();
      } catch (error) {
        return Promise.reject(error);
      }

      return enqueue(id, async () => {
        // Settles after any in-flight upload for this id (undo can't race
        // a late binding into view - HIS v13 area 3).
        assertAlive();
        // Capture the CURRENT binding before removal (HIS arch A): wired
        // intake or seeded bindings make a later undo a restore, never a
        // re-upload - regardless of whether this session uploaded it.
        const current = adapter.getMediaAsset(id);
        if (current && !bindings.has(id)) bindings.set(id, current);
        adapter.removeMediaAssets([id]);
        EditorCore.getInstance().save.markDirty({ force: true });
        // Bytes stay in the owned library; only this session's binding
        // drops. The remembered binding entry stays for a later undo.
      });
    },
    async drain() {
      // Drain to QUIESCENCE (HIS arch A): loop until no chain link is
      // unsettled, so work enqueued mid-drain is still awaited instead
      // of escaping a one-shot Promise.all over a mutable map.
      for (;;) {
        const round = [...pending];
        if (round.length === 0) break;
        await Promise.allSettled(round);
      }

      if (failures.length > 0) throw failures[0].error;
    },
    hasFailures() {
      return failures.length > 0;
    },
    dismissFailures() {
      // Verified dismissal (HIS arch A rev3): the failure RECORD is not
      // evidence the command-layer rollback completed. Only clear a
      // record when the failed media id has no live references - no
      // bin asset, no timeline element, no document binding. A record
      // whose rollback has NOT visibly landed stays recorded (drain
      // keeps rejecting; the user still has retry/discard).
      const editor = EditorCore.getInstance();
      const liveAssetIds = new Set(editor.media.getAssets().map((a) => a.id));
      const elementMediaIds = new Set<string>();
      for (const track of [
        ...editor.scenes.getActiveScene().tracks.overlay,
        editor.scenes.getActiveScene().tracks.main,
        ...editor.scenes.getActiveScene().tracks.audio,
      ]) {
        for (const element of track.elements) {
          const mediaId = (element as { mediaId?: unknown }).mediaId;
          if (typeof mediaId === "string") elementMediaIds.add(mediaId);
        }
      }

      for (let i = failures.length - 1; i >= 0; i--) {
        const id = failures[i].id;
        if (!liveAssetIds.has(id) && !elementMediaIds.has(id) && !adapter.getMediaAsset(id)) {
          failures.splice(i, 1);
        }
      }
    },
    beginClose() {
      closing = true;
    },
    cancelClose() {
      if (alive) closing = false;
    },
    seed(entries) {
      for (const entry of entries) {
        if (!bindings.has(entry.id)) bindings.set(entry.id, { ...entry });
      }
    },
    dispose() {
      alive = false;
    },
    isDisposed() {
      return !alive;
    },
  };
  return handle;
}
