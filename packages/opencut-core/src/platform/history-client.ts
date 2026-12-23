// Browser-side shared-history wire contract. No server imports or hidden
// fallback to unrecorded document saves after shared history activation.
export type VedHistoryActionKind =
  | "edit"
  | "import"
  | "delete"
  | "batch"
  | "settings"
  | "scene"
  | "media"
  | "text"
  | "audio"
  | "effect"
  | "mask"
  | "subtitle";

export type { Fragment as VedHistoryAfterFragment } from "./history-fragments.js";
import type { Fragment as VedHistoryAfterFragment } from "./history-fragments.js";
export type VedHistoryAction = {
  actionId: string;
  label: string;
  kind: VedHistoryActionKind;
  afterFragments: VedHistoryAfterFragment[];
};

export type VedHistoryState = {
  historyHead: number; // retained current-branch tip, NOT cursor; 0 = empty
  historyCursor: number;
  retainedFromSeq: number;
  canUndo: boolean;
  canRedo: boolean;
};

export const VED_PENDING_ACTION_LIMIT = 8;
export const VED_PENDING_ACTION_BYTES = 32 * 1024 * 1024;

export class VedHistoryBackpressureError extends Error {
  constructor() {
    super("Pending edits are full. Wait for saving or retry the failed save. Existing edits are kept.");
  }
}

export type VedPendingAction = { action: VedHistoryAction; document: unknown; bytes: number };

/** Own immutable snapshots, admitted BEFORE a new mutation. Acknowledgements
 * are FIFO by id; failed requests retain the same entry/id for explicit retry.
 * This class never drops edits, guesses a server version or invokes undo. */
export class VedPendingActions {
  private entries: VedPendingAction[] = [];

  private size = 0;

  get count() {
    return this.entries.length;
  }

  get byteSize() {
    return this.size;
  }

  canAdmit(bytes: number) {
    return (
      Number.isSafeInteger(bytes) &&
      bytes >= 0 &&
      this.entries.length < VED_PENDING_ACTION_LIMIT &&
      this.size + bytes <= VED_PENDING_ACTION_BYTES
    );
  }

  enqueue(action: VedHistoryAction, document: unknown): void {
    const owned = structuredClone({ action, document });
    const bytes = new TextEncoder().encode(JSON.stringify(owned)).byteLength;
    if (!this.canAdmit(bytes)) throw new VedHistoryBackpressureError();
    if (this.entries.some((entry) => entry.action.actionId === action.actionId))
      throw new Error("Duplicate pending action id");
    this.entries.push({ ...owned, bytes });
    this.size += bytes;
  }

  peek(): VedPendingAction | null {
    return this.entries.length ? structuredClone(this.entries[0]) : null;
  }

  acknowledge(actionId: string): void {
    const entry = this.entries[0];
    if (!entry || entry.action.actionId !== actionId) throw new Error("Out-of-order history acknowledgement");
    this.entries.shift();
    this.size -= entry.bytes;
  }

  // Discard is deliberately explicit and belongs to the host's reviewed UX.
  discardAll(): void {
    this.entries = [];
    this.size = 0;
  }
}
