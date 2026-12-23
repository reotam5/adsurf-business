// saved-sounds-migration.ts - pure planning/execution for the explicit
// "Saved on this browser (account unknown)" import (issue #5 parity review
// direction: retain the IndexedDB collection unchanged, never auto-import,
// never guess which account created local rows).
//
// A browser-local favorite has NO ownership marker, so this module only
// ever produces a PLAN for the signed-in user to review, and imports only
// after that explicit action, into the clearly displayed current account.
// Every import goes through the idempotent account add (server upsert), so
// re-running after a partial failure is safe. Local data is never mutated
// or deleted here.
import type { SavedSound } from "../../sounds/types.js";

export type LocalSavedSoundsImportPlan = {
  // Valid pinned-catalog ids not already in the account collection.
  candidates: SavedSound[];
  // Already in the account collection (idempotent skip, shown for honesty).
  alreadyImported: SavedSound[];
  // Ids the pinned catalog no longer contains: never imported, reported.
  invalid: SavedSound[];
};

export function planLocalSavedSoundsImport({
  localSounds,
  accountSounds,
  isCatalogId,
}: {
  localSounds: SavedSound[];
  accountSounds: SavedSound[];
  isCatalogId: (soundId: number) => boolean;
}): LocalSavedSoundsImportPlan {
  const accountIds = new Set(accountSounds.map((sound) => sound.id));
  const plan: LocalSavedSoundsImportPlan = {
    candidates: [],
    alreadyImported: [],
    invalid: [],
  };
  for (const sound of localSounds) {
    if (!isCatalogId(sound.id)) {
      plan.invalid.push(sound);
    } else if (accountIds.has(sound.id)) {
      plan.alreadyImported.push(sound);
    } else {
      plan.candidates.push(sound);
    }
  }

  return plan;
}

export type LocalSavedSoundsImportResult = {
  importedIds: number[];
  failed: { id: number; error: string }[];
  skippedInvalidIds: number[];
};

/** Execute a reviewed plan: sequential idempotent account adds, one failure
 *  never stops the rest, local data untouched. Callers re-plan (the account
 *  collection changed) before any repeat run. */
export async function runLocalSavedSoundsImport({
  plan,
  importOne,
}: {
  plan: LocalSavedSoundsImportPlan;
  importOne: (soundId: number) => Promise<void>;
}): Promise<LocalSavedSoundsImportResult> {
  const result: LocalSavedSoundsImportResult = {
    importedIds: [],
    failed: [],
    skippedInvalidIds: plan.invalid.map((sound) => sound.id),
  };
  for (const sound of plan.candidates) {
    try {
      await importOne(sound.id);
      result.importedIds.push(sound.id);
    } catch (error) {
      result.failed.push({
        id: sound.id,
        error: error instanceof Error ? error.message : "Import failed",
      });
    }
  }

  return result;
}
