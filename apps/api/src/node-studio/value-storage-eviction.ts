import { db } from "../db/index.js";
import { sql } from "drizzle-orm";
import { deleteObject } from "./storage.js";
import { planValueEnabled } from "../node-billing/plan-value.js";
// VAL storage eviction - fixture-only candidate v2 (SCF storage-author lane).
// HIS integrates and activates; he owns init SQL, the activation gate, the
// outbox retry pass, the missing-media UI and DB fixtures. This module owns
// only the eviction decision and its in-transaction row/object-key recording.
//
// Caller gates local rollout; fixtures precede activation.
import { and, eq, inArray } from "drizzle-orm";
import {
  studioAssets,
  studioNodeRuns,
  studioValueStorageDeletions,
  studioWorkflows,
} from "../db/node-studio-schema.js";
import { inspectStoredCapabilityInputs } from "./capability-inputs.js";
import { graphAssetIds, vedOwnerAssetIdsByWorkflow } from "./graph-asset-references.js";
import { StudioError, type StudioGraph, type StudioNode } from "./types.js";

// ==== VALUE-EVICTION PURE CORE BEGIN ====
// No imports below this line: the selection core is fixture-tested detached.
// Structured-input parsing is injected so this section stays import-free.

export type EvictionAssetRow = {
  id: string;
  userId: string;
  objectKey: string;
  sizeBytes: number;
  createdAt: Date;
  runId: string | null;
  normalizedFromAssetId: string | null;
};

export type EvictionUnit = {
  id: string; // lineage root id (deterministic smallest id when malformed)
  memberIds: string[]; // root first, then remaining members by id
  objectKeys: string[]; // parallel to memberIds
  bytes: number; // whole lineage, derivatives included
  tier: 0 | 1; // 0 unused, 1 used
  createdAt: Date; // root row's; ordering is oldest-first within a tier
};

const EVICTION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Recursive lineage components over the owner's rows, cycle-safe. A unit is
// deleted and credited together, matching the owner delete route's original +
// normalization-derivatives behavior, extended to nested lineage.
export function buildEvictionUnits(
  ownerId: string,
  rows: readonly EvictionAssetRow[],
  usedIds: ReadonlySet<string>,
  protectedIds: ReadonlySet<string>,
): { candidates: EvictionUnit[]; protectedCount: number } {
  // Cross-owner safety: fail closed rather than group or delete another
  // owner's row (same contract as the library page's scope guard).
  if (rows.some((r) => r.userId !== ownerId))
    throw new StudioError(500, "eviction_scope", "削除対象を特定できません。");
  const byId = new Map(rows.map((r) => [r.id, r]));
  const parentOf = (r: EvictionAssetRow): string | null =>
    r.normalizedFromAssetId && byId.has(r.normalizedFromAssetId) ? r.normalizedFromAssetId : null;
  const childrenOf = new Map<string, EvictionAssetRow[]>();
  for (const r of rows) {
    const p = parentOf(r);
    if (p) childrenOf.set(p, [...(childrenOf.get(p) ?? []), r]);
  }

  const visited = new Set<string>();
  const candidates: EvictionUnit[] = [];
  let protectedCount = 0;
  for (const start of rows) {
    if (visited.has(start.id)) continue;
    // Connected component via both link directions; the visited set bounds
    // traversal so a parent cycle terminates.
    const members: EvictionAssetRow[] = [];
    const queue: EvictionAssetRow[] = [start];
    visited.add(start.id);
    while (queue.length) {
      const cur = queue.pop()!;
      members.push(cur);
      const p = parentOf(cur);
      if (p && !visited.has(p)) {
        visited.add(p);
        queue.push(byId.get(p)!);
      }

      for (const c of childrenOf.get(cur.id) ?? [])
        if (!visited.has(c.id)) {
          visited.add(c.id);
          queue.push(c);
        }
    }

    const memberIds = members.map((m) => m.id);
    if (memberIds.some((id) => protectedIds.has(id))) {
      protectedCount++;
      continue;
    }

    // Root: the member with no parent inside the rows; ties or pure cycles
    // resolve to the smallest id so output is deterministic.
    const roots = members
      .filter((m) => parentOf(m) === null)
      .map((m) => m.id)
      .sort();
    const rootId = roots[0] ?? memberIds.slice().sort()[0];
    const root = byId.get(rootId)!;
    const rest = memberIds.filter((id) => id !== rootId).sort();
    const orderedIds = [rootId, ...rest];
    candidates.push({
      id: rootId,
      memberIds: orderedIds,
      objectKeys: orderedIds.map((id) => byId.get(id)!.objectKey),
      bytes: members.reduce((n, m) => n + m.sizeBytes, 0),
      tier: memberIds.some((id) => usedIds.has(id)) ? 1 : 0,
      createdAt: root.createdAt,
    });
  }

  candidates.sort(
    (a, b) =>
      a.tier - b.tier || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return { candidates, protectedCount };
}

// Strict oldest-first within tiers; no repacking. The final unit may overshoot
// bytesToFree - discrete files cannot land exactly, and order is the policy.
export function selectEvictionUnits(
  candidates: readonly EvictionUnit[],
  bytesToFree: number,
): { selected: EvictionUnit[]; freedBytes: number; shortfallBytes: number } {
  const selected: EvictionUnit[] = [];
  let freedBytes = 0;
  for (const unit of candidates) {
    if (freedBytes >= bytesToFree) break;
    selected.push(unit);
    freedBytes += unit.bytes;
  }

  return { selected, freedBytes, shortfallBytes: Math.max(0, bytesToFree - freedBytes) };
}

// Bounded deep-walk of a persisted requestSnapshot collecting asset://<uuid>
// bindings (the durable replay refs the queued dispatcher re-signs from:
// media: ordered {kind, asset://id}, legacy images: asset://..., and any
// capability envelope placement). Redacted modes contain none - harmless.
export function extractSnapshotAssetIds(snapshot: unknown): string[] {
  const ids = new Set<string>();
  let nodes = 0;
  const visit = (value: unknown, depth: number): void => {
    if (++nodes > 5000 || depth > 16 || value === null || value === undefined) return;
    if (typeof value === "string") {
      if (value.startsWith("asset://")) {
        const id = value.slice(8);
        if (EVICTION_UUID.test(id)) ids.add(id);
      }

      return;
    }

    if (typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }

    for (const item of Object.values(value as Record<string, unknown>)) visit(item, depth + 1);
  };
  visit(snapshot, 0);
  return [...ids].sort();
}

export type CapabilityInputInspection = {
  assetIds: string[];
  resultRefs: { runId: string; name: string; index: number }[];
};

export type CapabilityInputInspector = (input: unknown) => CapabilityInputInspection;

// One node's own persisted refs (upload assetId, version strip, capability
// inputs) - used ONLY as the narrow fallback for runs whose pinned bindings
// are unrecoverable. Never widened to the whole graph.
export function nodeInputAssetIds(node: StudioNode | undefined, inspect: CapabilityInputInspector): string[] {
  if (!node) return [];
  const ids = new Set<string>();
  if (typeof node.data.assetId === "string" && node.data.assetId) ids.add(node.data.assetId);
  const vs = (node.data as { assetVersionIds?: unknown }).assetVersionIds;
  if (Array.isArray(vs)) for (const v of vs) if (typeof v === "string" && v) ids.add(v);
  try {
    for (const id of inspect((node.data.parameters ?? {}).capabilityInputs).assetIds) ids.add(id);
  } catch {
    return [];
  } // corrupt stored inputs: the graph guards fail closed too

  return [...ids].sort();
}

// Exact inputs pinned for one run at creation: durable snapshot refs plus
// configSnapshot capabilityInputs ($asset ids and $result source runs).
// recoverable=false means a piece of the pinned record is missing/corrupt
// (legacy NULL configSnapshot or unparseable stored inputs) and the caller
// adds the narrow node-level fallback.
export function runPinnedInputs(
  run: { requestSnapshot: unknown; configSnapshot: unknown },
  inspect: CapabilityInputInspector,
): { assetIds: string[]; resultRunIds: string[]; recoverable: boolean } {
  const assetIds = new Set<string>(extractSnapshotAssetIds(run.requestSnapshot));
  const resultRunIds = new Set<string>();
  let recoverable = true;
  const snap = run.configSnapshot as { parameters?: { capabilityInputs?: unknown } } | null;
  if (!snap || typeof snap !== "object") {
    recoverable = false; // legacy row pinned before the column existed
  } else {
    try {
      const inspected = inspect(snap.parameters?.capabilityInputs);
      for (const id of inspected.assetIds) assetIds.add(id);
      for (const ref of inspected.resultRefs) resultRunIds.add(ref.runId);
    } catch {
      recoverable = false; // corrupt stored inputs: do not guess from them
    }
  }

  return { assetIds: [...assetIds].sort(), resultRunIds: [...resultRunIds].sort(), recoverable };
}

// ==== VALUE-EVICTION PURE CORE END ====

const IN_FLIGHT_RUN_STATUSES = ["queued", "running"] as const;
const RESULT_REF_RUN_CAP = 200; // defensive bound on $result source runs per pass

// Referenced-by-an-active-owned-graph ids, the existing delete route's rule.
async function ownerUsedAssetIds(tx: any, userId: string): Promise<Set<string>> {
  const workflows = await tx
    .select({ graph: studioWorkflows.graph })
    .from(studioWorkflows)
    .where(and(eq(studioWorkflows.ownerId, userId), eq(studioWorkflows.status, "active")));
  const ids = new Set<string>();
  for (const w of workflows) for (const id of graphAssetIds(w.graph as StudioGraph)) ids.add(id);
  // VED: video-edit documents reference real assets; never evict them.
  const vedRefs = await vedOwnerAssetIdsByWorkflow(tx, userId);
  for (const set of vedRefs.values()) for (const id of set) ids.add(id);
  return ids;
}

// In-flight protection from PERSISTED bindings only:
// - rows already stored against queued/running runs (in-flight outputs);
// - each in-flight run's requestSnapshot asset:// refs + configSnapshot
//   capabilityInputs $asset ids (exact pins, immune to later graph edits);
// - output rows of runs referenced by those pins through $result (a queued
//   dispatcher resolves them at execution);
// - narrow fallback: only when a run's pinned record is unrecoverable, its
//   OWN node's current graph refs. Whole-graph protection is never taken.
async function ownerProtectedAssetIds(
  tx: any,
  userId: string,
  rows: readonly EvictionAssetRow[],
): Promise<Set<string>> {
  const protectedIds = new Set<string>();
  const runs = await tx
    .select({ id: studioNodeRuns.id, configSnapshot: studioNodeRuns.configSnapshot })
    .from(studioNodeRuns)
    .where(
      and(
        eq(studioNodeRuns.userId, userId),
        inArray(studioNodeRuns.status, ["queued", "running", "recovery_required"]),
      ),
    );
  const runIds = new Set(runs.map((r: any) => r.id));
  for (const r of rows) if (r.runId && runIds.has(r.runId)) protectedIds.add(r.id);
  for (const run of runs) {
    const ids = (run.configSnapshot as any)?.inputAssetIds;
    // Old runs without exact pins cannot prove safety. Hold eviction until resolved.
    if (!Array.isArray(ids) || ids.some((id: unknown) => typeof id !== "string"))
      throw new StudioError(
        409,
        "storage_inputs_unverifiable",
        "実行中の入力を確認できないため、自動削除を保留しています。",
      );
    for (const id of ids) protectedIds.add(id);
  }

  return protectedIds;
}

export type EvictionOutcome = { units: number; freedBytes: number; assetIds: string[] };

// Called from withStorageQuota's over-limit branch, INSIDE its transaction and
// under its per-user advisory lock. Throws the unchanged 402 on shortfall
// before deleting anything. Never called for uncapped (no-plan) users.
export async function evictStorageForQuota(
  tx: any,
  userId: string,
  usedBytes: number,
  additionalBytes: number,
  quotaBytes: number,
): Promise<EvictionOutcome> {
  const bytesToFree = usedBytes + additionalBytes - quotaBytes;
  if (bytesToFree <= 0) return { units: 0, freedBytes: 0, assetIds: [] };
  const rows: EvictionAssetRow[] = await tx
    .select({
      id: studioAssets.id,
      userId: studioAssets.userId,
      objectKey: studioAssets.objectKey,
      sizeBytes: studioAssets.sizeBytes,
      createdAt: studioAssets.createdAt,
      runId: studioAssets.runId,
      normalizedFromAssetId: studioAssets.normalizedFromAssetId,
    })
    .from(studioAssets)
    .where(eq(studioAssets.userId, userId));
  const usedIds = await ownerUsedAssetIds(tx, userId);
  const protectedIds = await ownerProtectedAssetIds(tx, userId, rows);
  const { candidates } = buildEvictionUnits(userId, rows, usedIds, protectedIds);
  const { selected, freedBytes, shortfallBytes } = selectEvictionUnits(candidates, bytesToFree);
  if (shortfallBytes > 0) {
    // All-or-nothing: identical error to the pre-eviction behavior.
    throw new StudioError(
      402,
      "storage_quota_exceeded",
      "ストレージ容量が不足しています。不要なファイルを削除するかプランを確認してください。",
    );
  }

  for (const unit of selected) {
    for (let i = 0; i < unit.memberIds.length; i++) {
      await tx
        .insert(studioValueStorageDeletions)
        .values({ userId, assetId: unit.memberIds[i], objectKey: unit.objectKeys[i] });
    }
  }

  await tx.delete(studioAssets).where(
    inArray(
      studioAssets.id,
      selected.flatMap((u) => u.memberIds),
    ),
  );
  return { units: selected.length, freedBytes, assetIds: selected.flatMap((u) => u.memberIds) };
}

let deletionPassRunning = false;

export async function retryValueStorageDeletions(remove: (key: string) => Promise<void> = deleteObject) {
  if (deletionPassRunning || process.env.STUDIO_PLAN_VALUE_ENABLED !== "1") return;
  deletionPassRunning = true;
  try {
    const qaUser = process.env.STUDIO_PLAN_VALUE_QA_USER_ID ?? null;
    const pending = await db.execute(
      sql`SELECT id,user_id,object_key FROM studio_value_storage_deletions WHERE done_at IS NULL AND source='val_quota' AND (${qaUser}::text IS NULL OR user_id=${qaUser}) ORDER BY attempts,created_at,id LIMIT 100`,
    ); // source filter : the account-deletion lane owns its own rows; never drain another source's outbox
    for (const row of pending) {
      if (!planValueEnabled(String(row.user_id))) continue;
      // Deleting an object is idempotent. No transaction remains open across storage IO.
      try {
        await remove(String(row.object_key));
        await db.execute(
          sql`UPDATE studio_value_storage_deletions SET done_at=now(),attempts=attempts+1,last_error=NULL WHERE id=${String(row.id)}::uuid AND done_at IS NULL`,
        );
      } catch (error) {
        await db.execute(
          sql`UPDATE studio_value_storage_deletions SET attempts=attempts+1,last_error=${String((error as Error).message).slice(0, 500)} WHERE id=${String(row.id)}::uuid AND done_at IS NULL`,
        );
      }
    }
  } finally {
    deletionPassRunning = false;
  }
}
