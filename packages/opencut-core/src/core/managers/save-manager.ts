import type { EditorCore } from "../index.js";

type SaveManagerOptions = {
  debounceMs?: number;
};

export class SaveManager {
  private debounceMs: number;

  private isPaused = false;

  private isSaving = false;

  private hasPendingSave = false;

  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  private inflight: Promise<void> | null = null;

  private lastSaveError: unknown = null;

  private stopped = true;

  private unsubscribeHandlers: Array<() => void> = [];

  constructor({
    editor,
    debounceMs = 800,
  }: {
    editor: EditorCore;
  } & SaveManagerOptions) {
    this.editor = editor;
    this.debounceMs = debounceMs;
  }

  private editor: EditorCore;

  start(): void {
    this.stopped = false;
    if (this.unsubscribeHandlers.length > 0) return;

    this.unsubscribeHandlers = [
      this.editor.scenes.subscribe(() => {
        this.markDirty();
      }),
      this.editor.timeline.subscribe(() => {
        this.markDirty();
      }),
    ];
  }

  stop(): void {
    // Fence (HIS v5 review point 5): after stop, no late requeue or timer
    // from a torn-down session may schedule another save.
    this.stopped = true;
    for (const unsubscribe of this.unsubscribeHandlers) {
      unsubscribe();
    }

    this.unsubscribeHandlers = [];
    this.clearTimer();
  }

  pause(): void {
    this.isPaused = true;
  }

  resume(): void {
    this.isPaused = false;
    if (this.hasPendingSave) {
      this.queueSave();
    }
  }

  markDirty({ force = false }: { force?: boolean } = {}): void {
    if (this.isPaused && !force) return;
    this.hasPendingSave = true;
    this.queueSave();
  }

  // REJECTING flush (HIS v10 point 4): saveNow deliberately captures
  // failures into lastSaveError and resolves (so the timer loop never
  // crashes), but an EXPLICIT flush is a user-facing retry/drain boundary -
  // it must reject with the real failure so the caller can keep the error
  // state instead of clearing it and looking successful.
  async flush(): Promise<void> {
    this.clearTimer();
    const generation = this.generation;
    if (this.inflight) await this.inflight;
    if (generation !== this.generation) throw new Error("save session superseded");
    // Explicit flush retries the latest dirty state, including an earlier
    // failed attempt. It must await that new attempt, not an old promise.
    this.hasPendingSave = true;
    await this.saveNow();
    if (generation !== this.generation) throw new Error("save session superseded");
    if (this.lastSaveError) throw this.lastSaveError;
    await this.drain();
  }

  // Per-session reset (HIS v6 blocker 6): dirty/error state is SESSION
  // state, not global - a fresh session must not inherit a torn-down
  // session's pending flag or captured failure. ASYNC (HIS v10 point 4):
  // an in-flight save is AWAITED to settle before bookkeeping is cleared;
  // nulling inflight without waiting let the old save's completion mutate
  // the NEW session's dirty/error state. The generation guard makes the
  // same guarantee even if a caller forgets to await.
  private generation = 0;

  async reset(): Promise<void> {
    this.clearTimer();
    this.generation += 1;
    const settling = this.inflight;
    if (settling) {
      try {
        await settling;
      } catch {
        // saveNow captures failures itself; settling must not throw here
      }
    }

    this.hasPendingSave = false;
    this.isSaving = false;
    this.inflight = null;
    this.lastSaveError = null;
  }

  // Awaited FULL drain for session close/reload (HIS v5 review): flush()
  // alone can return while an earlier save is still in flight and a pending
  // edit sits behind the debounce. drain() clears the debounce, awaits the
  // in-flight save, and loops until nothing is pending - and REJECTS with
  // the first save failure or when the project cannot be saved right now
  // (loading/migrating/no active project), so callers never close on a
  // silently lost edit.
  async drain(): Promise<void> {
    this.clearTimer();
    for (;;) {
      if (this.inflight) {
        try {
          await this.inflight;
        } catch {
          // captured in lastSaveError by saveNow
        }
      }

      if (this.lastSaveError) {
        const error = this.lastSaveError;
        this.lastSaveError = null;
        throw error;
      }

      if (!this.hasPendingSave && !this.isSaving) return;
      const activeProject = this.editor.project.getActive();
      if (!activeProject || this.editor.project.getIsLoading() || this.editor.project.getMigrationState().isMigrating) {
        throw new Error("save drain blocked: project not saveable right now");
      }

      await this.saveNow();
    }
  }

  getIsDirty(): boolean {
    return this.hasPendingSave || this.isSaving;
  }

  // Serialize barriers (HIS arch A): pending import transactions (media
  // uploads, including imports inside a paste BatchCommand - they share
  // the same override queue) must SETTLE before the document is
  // serialized. A save that snapshots mid-import would persist timeline
  // references to media the document's asset map cannot resolve yet.
  // A barrier REJECTS on a failed import: the failure is captured exactly
  // like a save failure, so flush()/drain() reject and close is blocked
  // with the explicit retry/discard path instead of persisting over it.
  private serializeBarriers = new Set<() => Promise<void>>();

  /** Register a pre-serialize barrier. Returns the unregister function;
   *  session teardown MUST call it so a disposed session's barrier never
   *  runs inside a later session's save. */
  registerSerializeBarrier(barrier: () => Promise<void>): () => void {
    this.serializeBarriers.add(barrier);
    return () => {
      this.serializeBarriers.delete(barrier);
    };
  }

  private async awaitSerializeBarriers(): Promise<void> {
    // Each registered barrier drains its own queue to quiescence; one
    // pass here is sufficient because an import STARTED after this await
    // marks the document dirty again and is serialized by the next cycle.
    await Promise.all([...this.serializeBarriers].map((barrier) => barrier()));
  }

  private queueSave(): void {
    if (this.stopped) return;
    if (this.isSaving) return;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }

    this.saveTimer = setTimeout(() => {
      void this.saveNow();
    }, this.debounceMs);
  }

  private async saveNow(): Promise<void> {
    if (this.isSaving) return;
    if (!this.hasPendingSave) return;

    const activeProject = this.editor.project.getActive();
    if (!activeProject) return;
    if (this.editor.project.getIsLoading()) return;
    if (this.editor.project.getMigrationState().isMigrating) return;

    this.lastSaveError = null;
    this.isSaving = true;
    this.hasPendingSave = false;
    this.clearTimer();

    const generationAtStart = this.generation;
    const run = (async () => {
      try {
        // Import barrier BEFORE serialize (HIS arch A): a rejected
        // barrier is captured below exactly like a save failure -
        // drain()/flush() surface it and close stays blocked.
        await this.awaitSerializeBarriers();
        await this.editor.project.saveCurrentProject();
      } catch (error) {
        // Failure keeps the edit dirty and stops the requeue loop -
        // drain() (or the next explicit flush) surfaces it instead of
        // the editor closing on a lost save (HIS v5 review point 2).
        if (generationAtStart !== this.generation) return; // stale session
        this.lastSaveError = error;
        this.hasPendingSave = true;
      } finally {
        if (generationAtStart !== this.generation) return; // stale session
        this.isSaving = false;
        if (this.hasPendingSave && !this.lastSaveError) {
          this.queueSave();
        }
      }
    })();
    this.inflight = run;
    await run;
  }

  private clearTimer(): void {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
  }
}
