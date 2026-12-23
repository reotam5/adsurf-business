// ved-history.ts - server logical-history module (issue #5 logical-history
// contract). DB-facing half; the pure fragment/delta/replay core lives in
// ved-history-fragments.ts (no DB imports there).
//
// Lock order (unchanged from editVideoEdit): existing user advisory ->
// workflow -> project row -> history state row. The caller ALWAYS holds the
// project row's FOR UPDATE lock before calling into this module, so all
// state/action/hold mutations serialize on it; eviction and redo truncation
// release only their own holds in the same transaction.
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import {
  studioAssets,
  studioVedFontContents,
  studioVedHistoryActions,
  studioVedHistoryHolds,
  studioVedHistoryStates,
  type StudioVedHistoryAction,
  type StudioVedHistoryState,
} from "../db/node-studio-schema.js";
import { StudioError } from "./types.js";
import * as frag from "./ved-history-fragments.js";
import type { Fragment } from "./ved-history-fragments.js";

export {
  HISTORY_OPS,
  MAX_HISTORY_ENVELOPE_BYTES,
  requestDigest,
  normalizeFormatVersion,
  repairCurrentSceneId,
  unknownDocumentRootKeys,
} from "./ved-history-fragments.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SuppliedAction {
  actionId: string;
  label: string;
  kind: string;
  afterFragments: Fragment[];
}

// --- request envelope parsing (shape only; semantic checks run under lock) -----
function badAction(msg: string): never {
  throw new StudioError(400, "invalid_request", msg);
}

export function parseSuppliedAction(raw: unknown): SuppliedAction {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) badAction("action が不正です。");
  const a = raw as Record<string, unknown>;
  if (typeof a.actionId !== "string" || !UUID_RE.test(a.actionId)) badAction("actionId が不正です。");
  if (typeof a.label !== "string" || !a.label || Buffer.byteLength(a.label, "utf8") > frag.MAX_ACTION_LABEL_BYTES)
    badAction("label が不正です。");
  if (typeof a.kind !== "string" || !frag.actionGroupForKind(a.kind)) badAction("kind が不正です。");
  const issue = frag.validateFragmentSet(a.afterFragments);
  if (issue) badAction(`afterFragments: ${issue}`);
  return {
    actionId: a.actionId.toLowerCase(),
    label: a.label,
    kind: a.kind,
    afterFragments: a.afterFragments as Fragment[],
  };
}

// 0 = empty history (legacy node start). Absent is allowed only when no
// history fence is required (no action, no history op, no state row yet).
export function parseExpectedHistoryHead(raw: unknown, required: boolean): number | null {
  if (raw === undefined || raw === null) {
    if (required) badAction("expectedHistoryHead が必要です。");
    return null;
  }

  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0) badAction("expectedHistoryHead が不正です。");
  return raw;
}

export function historyConflict(currentHistoryHead: number): never {
  // studioErrorBody surfaces currentHistoryHead the same way it surfaces
  // VedVersionConflictError's currentVersion (types.ts hunk).
  const e = new StudioError(409, "history_head_conflict", "履歴が更新されました。再読み込みしてください。");
  (e as { currentHistoryHead?: number }).currentHistoryHead = currentHistoryHead;
  throw e;
}

export function historyUnavailable(msg: string): never {
  // Recoverable, zero mutation (issue #5: undo past the retained baseline
  // fails truthfully; a missing legacy reference is a diagnostic, not a
  // fake-successful restoration).
  throw new StudioError(409, "history_unavailable", msg);
}

// --- state row ------------------------------------------------------------------
export async function lockHistoryState(
  tx: any,
  project: { id: string; ownerId: string; workflowId: string; nodeId: string },
): Promise<StudioVedHistoryState> {
  const [existing] = await tx
    .select()
    .from(studioVedHistoryStates)
    .where(eq(studioVedHistoryStates.projectId, project.id))
    .for("update");
  if (existing) return existing;
  // The caller holds the project row FOR UPDATE, so no concurrent first
  // history write can race this insert.
  const [created] = await tx
    .insert(studioVedHistoryStates)
    .values({
      projectId: project.id,
      ownerId: project.ownerId,
      workflowId: project.workflowId,
      nodeId: project.nodeId,
    })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const [row] = await tx
    .select()
    .from(studioVedHistoryStates)
    .where(eq(studioVedHistoryStates.projectId, project.id))
    .for("update");
  return row;
}

export async function readHistoryState(tx: any, projectId: string): Promise<StudioVedHistoryState | null> {
  const [row] = await tx.select().from(studioVedHistoryStates).where(eq(studioVedHistoryStates.projectId, projectId));
  return row ?? null;
}

export async function historyHeadOf(tx: any, projectId: string): Promise<number> {
  const [row] = await tx
    .select({ head: sql<string | null>`max(${studioVedHistoryActions.seq})` })
    .from(studioVedHistoryActions)
    .where(eq(studioVedHistoryActions.projectId, projectId));
  return row?.head == null ? 0 : Number(row.head);
}

// --- idempotent replay ------------------------------------------------------------
export async function findRetainedActionByActionId(
  tx: any,
  projectId: string,
  actionId: string,
): Promise<StudioVedHistoryAction | null> {
  const [row] = await tx
    .select()
    .from(studioVedHistoryActions)
    .where(and(eq(studioVedHistoryActions.projectId, projectId), eq(studioVedHistoryActions.actionId, actionId)));
  return row ?? null;
}

// --- window / summary (responses and reads) ------------------------------------------
export interface HistoryWindow {
  historyHead: number;
  historyCursor: number;
  retainedFromSeq: number;
  canUndo: boolean;
  canRedo: boolean;
}

export async function historyWindowOf(
  tx: any,
  projectId: string,
  state: StudioVedHistoryState | null,
): Promise<HistoryWindow> {
  if (!state) return { historyHead: 0, historyCursor: 0, retainedFromSeq: 0, canUndo: false, canRedo: false };
  const head = await historyHeadOf(tx, projectId);
  const [undoRow] = await tx
    .select({ seq: studioVedHistoryActions.seq })
    .from(studioVedHistoryActions)
    .where(and(eq(studioVedHistoryActions.projectId, projectId), eq(studioVedHistoryActions.seq, state.cursorSeq)))
    .limit(1);
  const [redoRow] = await tx
    .select({ seq: studioVedHistoryActions.seq })
    .from(studioVedHistoryActions)
    .where(
      and(eq(studioVedHistoryActions.projectId, projectId), eq(studioVedHistoryActions.parentSeq, state.cursorSeq)),
    )
    .limit(1);
  return {
    historyHead: head,
    historyCursor: state.cursorSeq,
    retainedFromSeq: head === 0 ? 0 : state.retainedFromSeq,
    canUndo: !!undoRow,
    canRedo: !!redoRow,
  };
}

export interface HistoryActionSummary {
  seq: number;
  actionId: string;
  label: string;
  kind: string;
  createdAt: Date;
}

// Bounded owner-facing read: labels/ids/revisions + cursor/window only,
// never fragment payloads or digests.
export async function historyActionsSummary(tx: any, projectId: string): Promise<HistoryActionSummary[]> {
  return tx
    .select({
      seq: studioVedHistoryActions.seq,
      actionId: studioVedHistoryActions.actionId,
      label: studioVedHistoryActions.label,
      kind: studioVedHistoryActions.kind,
      createdAt: studioVedHistoryActions.createdAt,
    })
    .from(studioVedHistoryActions)
    .where(eq(studioVedHistoryActions.projectId, projectId))
    .orderBy(asc(studioVedHistoryActions.seq))
    .limit(frag.RETAINED_ACTIONS_PER_NODE);
}

// --- hold reference collection ---------------------------------------------------------
// Walk the stored fragments and collect the VERIFIED ids an undo/redo can
// still need: media binding assetIds (direct), element mediaIds resolved
// through the corresponding document's mediaAssets map, font contentIds.
function elementMediaIds(value: unknown, out: Set<string>): void {
  if (!value || typeof value !== "object") return;
  const v = value as Record<string, unknown>;
  if (typeof v.mediaId === "string" && v.mediaId) out.add(v.mediaId);
  if (Array.isArray(v.elements)) for (const el of v.elements) elementMediaIds(el, out);
  const tracks = v.tracks as { main?: unknown; overlay?: unknown; audio?: unknown } | undefined;
  if (tracks) {
    if (tracks.main) elementMediaIds(tracks.main, out);
    for (const arr of [tracks.overlay, tracks.audio])
      if (Array.isArray(arr)) for (const t of arr) elementMediaIds(t, out);
  }
}

function collectHoldRefs(
  beforeDoc: unknown,
  afterDoc: unknown,
  before: Fragment[],
  after: Fragment[],
): { assets: string[]; fonts: string[] } {
  const mediaMapOf = (doc: unknown): Map<string, string> => {
    const map = new Map<string, string>();
    const list = (doc as { mediaAssets?: unknown } | null)?.mediaAssets;
    if (Array.isArray(list))
      for (const m of list as Record<string, unknown>[]) {
        if (typeof m?.id === "string" && typeof m?.assetId === "string" && UUID_RE.test(m.assetId))
          map.set(m.id, m.assetId);
      }
    return map;
  };
  const beforeMedia = mediaMapOf(beforeDoc);
  const afterMedia = mediaMapOf(afterDoc);
  const assets = new Set<string>();
  const fonts = new Set<string>();
  const visit = (f: Fragment, media: Map<string, string>) => {
    if (f.scope === "mediaBinding") {
      const assetId = (f.value as { assetId?: unknown } | null)?.assetId;
      if (typeof assetId === "string" && UUID_RE.test(assetId)) assets.add(assetId);
      return;
    }

    if (f.scope === "fontDeclaration") {
      fonts.add(f.contentId);
      return;
    }

    if (f.scope === "scene" || f.scope === "track" || f.scope === "element") {
      const mediaIds = new Set<string>();
      elementMediaIds(f.value, mediaIds);
      for (const id of mediaIds) {
        const assetId = media.get(id);
        if (assetId) assets.add(assetId);
      }
    }
  };
  for (const f of before) visit(f, beforeMedia);
  for (const f of after) visit(f, afterMedia);
  return { assets: [...assets], fonts: [...fonts] };
}

// --- eviction -------------------------------------------------------------------------
// Sliding 100: action 101 evicts the oldest; returns the new retained-from
// seq. Holds go with their action rows (composite FK cascade).
async function evictToWindow(tx: any, projectId: string): Promise<number> {
  const rows = await tx
    .select({ seq: studioVedHistoryActions.seq })
    .from(studioVedHistoryActions)
    .where(eq(studioVedHistoryActions.projectId, projectId))
    .orderBy(asc(studioVedHistoryActions.seq));
  if (rows.length <= frag.RETAINED_ACTIONS_PER_NODE) return rows[0]?.seq ?? 1;
  const drop = rows.slice(0, rows.length - frag.RETAINED_ACTIONS_PER_NODE).map((r: { seq: number }) => r.seq);
  await tx
    .delete(studioVedHistoryActions)
    .where(and(eq(studioVedHistoryActions.projectId, projectId), inArray(studioVedHistoryActions.seq, drop)));
  return rows[rows.length - frag.RETAINED_ACTIONS_PER_NODE].seq;
}

// --- action admission ---------------------------------------------------------------------
export interface AdmitResult {
  noop: boolean;
  seq?: number;
  requestDigest?: string;
  label?: string;
  kind?: string;
}

// One settled action per save request. beforeDoc is the LOCKED current
// document; candidateDoc is the client-predictable pre-normalization
// candidate; finalDoc is the exact document being persisted. mode selects
// the no-envelope rule: document-mode user saves REQUIRE an explicit action
// envelope once history is enabled (main ruling: no silent bypass);
// ops-mode callers without an envelope get canonical server-derived action
// metadata from the op list.
export async function admitSettledAction(
  tx: any,
  args: {
    project: { id: string; ownerId: string; workflowId: string; nodeId: string };
    state: StudioVedHistoryState;
    mode: "document" | "ops";
    beforeDoc: unknown;
    candidateDoc: unknown;
    finalDoc: unknown;
    supplied: SuppliedAction | null;
    ops: readonly { op: string }[] | null;
    // INTERNAL ONLY: a registered system-normalization reason code may
    // settle a changed document without a user action. Never sourced from
    // a client body; editVideoEdit leaves this unset for all client calls.
    systemNormalization?: string;
    payloadForDigest: unknown;
    resultVersion: number;
    resultEditRevision: string;
  },
): Promise<AdmitResult> {
  const { project, state } = args;
  const finalDelta = frag.computeDocumentDelta(args.beforeDoc, args.finalDoc);
  if (finalDelta.length === 0) return { noop: true }; // no-op semantic hashes create no actions

  let actionId: string;
  let kind: string;
  let label: string;
  let suppliedFragments: Fragment[];
  if (args.supplied) {
    // Coverage: supplied afterFragments must exactly cover the actual
    // canonical delta the client could predict (before -> candidate).
    const candidateDelta = frag.computeDocumentDelta(args.beforeDoc, args.candidateDoc);
    const issue = frag.verifyFragmentCoverage(args.supplied.afterFragments, args.candidateDoc, candidateDelta);
    if (issue)
      throw new StudioError(
        409,
        "history_fragment_mismatch",
        `history fragments do not match the actual change: ${issue}`,
      );
    ({ actionId, kind, label } = args.supplied);
    suppliedFragments = args.supplied.afterFragments;
  } else if (args.mode === "ops" && args.ops) {
    const derived = frag.deriveActionFromOps(args.ops);
    actionId = crypto.randomUUID();
    kind = derived.kind;
    label = derived.label;
    suppliedFragments = [];
  } else if (args.systemNormalization) {
    // Explicit registered system normalization: settle with no action row.
    return { noop: true };
  } else {
    // Document-mode user save without an action envelope after activation:
    // truthful rejection, never an unrecorded mutation (main ruling).
    throw new StudioError(
      400,
      "history_action_required",
      "この編集には履歴アクションが必要です。アプリを更新してから再試行してください。",
    );
  }

  const group = frag.actionGroupForKind(kind)!;

  // Stored record is fully server-derived: supplied addresses plus the
  // final delta's addresses (registered system normalization extras),
  // before projections from the locked document, after projections from
  // the exact persisted document.
  const stored = frag.deriveStoredFragments(args.beforeDoc, args.finalDoc, suppliedFragments, finalDelta);
  if (frag.fragmentsAllEqual(stored.before, stored.after)) return { noop: true };
  const requestDigest = frag.requestDigest({
    actionId,
    kind,
    afterFragments: suppliedFragments.length ? suppliedFragments : stored.after,
    payload: args.payloadForDigest,
  });
  const bytes = frag.recordBytes({
    before: stored.before,
    after: stored.after,
    label,
    kind,
    group,
    actionId,
    requestDigest,
  });
  if (bytes > frag.MAX_HISTORY_RECORD_BYTES) {
    // BEFORE durable mutation: reject the whole save, no partial history.
    throw new StudioError(
      400,
      "history_record_too_large",
      "履歴レコードが大きすぎます。変更を小分けにして保存してください。",
    );
  }

  // A new edit after undo truncates all active redo descendants and their
  // holds (FK cascade) before appending; sequences are never reused.
  await tx
    .delete(studioVedHistoryActions)
    .where(and(eq(studioVedHistoryActions.projectId, project.id), gt(studioVedHistoryActions.seq, state.cursorSeq)));

  const seq = state.nextSeq;
  await tx.insert(studioVedHistoryActions).values({
    projectId: project.id,
    seq,
    parentSeq: state.cursorSeq,
    actionId,
    requestDigest,
    kind,
    actionGroup: group,
    label,
    beforeFragments: stored.before,
    afterFragments: stored.after,
    beforeHash: frag.hashFragments(stored.before),
    afterHash: frag.hashFragments(stored.after),
    resultVersion: args.resultVersion,
    resultEditRevision: args.resultEditRevision,
  });

  // Reference holds BEFORE save-time cleanup could tombstone content, for
  // both undoable and redoable directions (before + after fragments).
  const refs = collectHoldRefs(args.beforeDoc, args.finalDoc, stored.before, stored.after);
  // Polymorphic refs have no resource FK. Reject legacy/forged foreign
  // before/after IDs before inserting a hold; caller holds owner DEL fence.
  if (refs.assets.length) {
    const owned = await tx
      .select({ id: studioAssets.id })
      .from(studioAssets)
      .where(and(eq(studioAssets.userId, project.ownerId), inArray(studioAssets.id, refs.assets)));
    if (owned.length !== refs.assets.length)
      throw new StudioError(409, "history_reference_owner", "履歴の参照元を確認できません。変更は保存されていません。");
  }

  if (refs.fonts.length) {
    const owned = await tx
      .select({ id: studioVedFontContents.id })
      .from(studioVedFontContents)
      .where(and(eq(studioVedFontContents.userId, project.ownerId), inArray(studioVedFontContents.id, refs.fonts)));
    if (owned.length !== refs.fonts.length)
      throw new StudioError(409, "history_reference_owner", "履歴の参照元を確認できません。変更は保存されていません。");
  }

  const holdRows = [
    ...refs.assets.map((refId) => ({ projectId: project.id, seq, kind: "asset", refId })),
    ...refs.fonts.map((refId) => ({ projectId: project.id, seq, kind: "font", refId })),
  ];
  for (let i = 0; i < holdRows.length; i += 500) {
    await tx
      .insert(studioVedHistoryHolds)
      .values(holdRows.slice(i, i + 500))
      .onConflictDoNothing();
  }

  const retainedFromSeq = await evictToWindow(tx, project.id);
  await tx
    .update(studioVedHistoryStates)
    .set({ nextSeq: seq + 1, cursorSeq: seq, retainedFromSeq, updatedAt: new Date() })
    .where(eq(studioVedHistoryStates.projectId, project.id));
  return { noop: false, seq, requestDigest, label, kind };
}

// --- undo/redo (exclusive single-op history requests) ---------------------------------
export interface HistoryStep {
  action: StudioVedHistoryAction;
  nextDocument: unknown;
  nextCursor: number;
}

// Selects the authoritative record under the caller's locks; applying its
// fragments to the CURRENT document yields the candidate that then runs the
// identical full-save admission in editVideoEdit. No action row is created.
export function selectHistoryStep(
  state: StudioVedHistoryState,
  actions: StudioVedHistoryAction[],
  direction: "undo" | "redo",
  currentDocument: unknown,
): HistoryStep {
  if (direction === "undo") {
    const action = actions.find((a) => a.seq === state.cursorSeq);
    if (!action) historyUnavailable("これ以上取り消せません。");
    return {
      action,
      nextDocument: frag.applyFragments(currentDocument, action.beforeFragments as Fragment[]),
      nextCursor: action.parentSeq,
    };
  }

  const action = actions.find((a) => a.parentSeq === state.cursorSeq && a.seq >= state.retainedFromSeq);
  if (!action) historyUnavailable("これ以上やり直せません。");
  return {
    action,
    nextDocument: frag.applyFragments(currentDocument, action.afterFragments as Fragment[]),
    nextCursor: action.seq,
  };
}

export async function loadCursorNeighborhood(
  tx: any,
  projectId: string,
  state: StudioVedHistoryState,
): Promise<StudioVedHistoryAction[]> {
  return tx
    .select()
    .from(studioVedHistoryActions)
    .where(
      and(
        eq(studioVedHistoryActions.projectId, projectId),
        sql`(${studioVedHistoryActions.seq} = ${state.cursorSeq} OR ${studioVedHistoryActions.parentSeq} = ${state.cursorSeq})`,
      ),
    );
}

// --- retention guards (other modules call these under their existing locks) ---------
// Font GC (deleteVedFontRef / syncSavedVedFontRefs): never tombstone content
// a retained history action still names.
export async function vedHistoryFontContentHeld(tx: any, contentId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: studioVedHistoryHolds.id })
    .from(studioVedHistoryHolds)
    .where(and(eq(studioVedHistoryHolds.kind, "font"), eq(studioVedHistoryHolds.refId, contentId)))
    .limit(1);
  return !!row;
}
