import { fenceVedAccountMutation } from "../ved-account-deletion-fence.js";
// app/ved-sound-favorites.ts - VED account-scoped sound favorites (issue #5
// additional parity scope: "Add owner-scoped sound favorite/unfavorite/list
// capability. If UI Clear all remains, expose its same account-scoped clear
// operation too. Favorites are separate from document history.").
//
// Before this module the fork kept saved sounds in browser IndexedDB
// (storageService savedSoundsAdapter), so favorites vanished off-device and
// MCP had no parity. Favorites are ACCOUNT-level rows keyed by the pinned
// server-side STARTER_CATALOG numericId - the same catalog source
// ved-sound-provenance.ts trusts. Catalog metadata (name, creator, license,
// URLs) is NEVER stored from client payloads; list responses derive it from
// the catalog at read time, so a favorite cannot smuggle license/source
// claims. No workflow binding and no asset bytes: a favorite is a bookmark
// into the verified catalog, not an owned upload, so it does not consume
// the per-user storage entitlement.
import { and, asc, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { studioSoundFavorites } from "../../db/node-studio-schema.js";
import type { SessionUser } from "../access.js";
import { StudioError } from "../types.js";
import { STARTER_CATALOG } from "opencut-core/sounds/starter-catalog-data.js";

const catalogByNumericId = new Map<number, (typeof STARTER_CATALOG.items)[number]>(
  STARTER_CATALOG.items.map((item) => [item.numericId, item]),
);

// DTO mirrors the fork's SavedSound shape (opencut-core/sounds/types.ts) so
// the UI storage seam round-trips without translation. Field mapping matches
// starterSoundEffect(): license carries the license URL, preview/download
// point at the same-origin verified-bytes assetPath.
export type SoundFavoriteDto = {
  id: number;
  name: string;
  username: string;
  previewUrl: string;
  downloadUrl: string;
  duration: number;
  tags: string[];
  license: string;
  savedAt: string; // iso date string
};

function toDto(item: (typeof STARTER_CATALOG.items)[number], savedAt: Date): SoundFavoriteDto {
  return {
    id: item.numericId,
    name: item.name,
    username: item.creator,
    previewUrl: item.assetPath,
    downloadUrl: item.assetPath,
    duration: item.durationSeconds,
    tags: [...item.tags],
    license: item.licenseUrl,
    savedAt: savedAt.toISOString(),
  };
}

// Catalog discovery (parity support): the web UI searches this same pinned
// catalog locally (starter-catalog.ts searchStarterSounds); MCP clients have
// no bundle, so the server exposes the identical filter over the identical
// source. Read-only - no persistence, no client-supplied metadata.
export type SoundCatalogEntryDto = {
  id: number;
  name: string;
  category: string;
  creator: string;
  tags: string[];
  durationSeconds: number;
  previewUrl: string;
  downloadUrl: string;
  license: string;
  licenseUrl: string;
};

const CATALOG_RESULT_LIMIT = 50;

export function searchSoundCatalog(body: unknown) {
  const query =
    typeof (body as { query?: unknown } | null)?.query === "string"
      ? (body as { query: string }).query.trim().toLocaleLowerCase()
      : "";
  const words = query.split(/\s+/).filter(Boolean);
  const matches = STARTER_CATALOG.items
    .filter((item) =>
      words.every((word) => `${item.name} ${item.category} ${item.tags.join(" ")}`.toLocaleLowerCase().includes(word)),
    )
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
  const results: SoundCatalogEntryDto[] = matches.slice(0, CATALOG_RESULT_LIMIT).map((item) => ({
    id: item.numericId,
    name: item.name,
    category: item.category,
    creator: item.creator,
    tags: [...item.tags],
    durationSeconds: item.durationSeconds,
    previewUrl: item.assetPath,
    downloadUrl: item.assetPath,
    license: item.license,
    licenseUrl: item.licenseUrl,
  }));
  return { count: matches.length, results };
}

function parseSoundId(raw: unknown): number {
  const soundId = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof soundId !== "number" || !Number.isInteger(soundId) || !Number.isFinite(soundId)) {
    throw new StudioError(400, "invalid_sound_id", "サウンドIDが不正です。");
  }

  return soundId;
}

// Cross-account in-flight guard. Browser auth is ambient (cookies), so a
// request INITIATED under account A can RESOLVE to account B server-side if
// the underlying session changed mid-flight; the client-side session nonce
// only fences which RESULTS the UI applies, not which account the server
// mutates. Every favorites operation therefore carries expectedAccountId
// captured when the editor session resolved its account, and the server
// fails closed when it does not match the authenticated principal. The MCP
// adapter binds expectedAccountId to the API-key principal itself, since key
// auth is per-request and cannot swap mid-flight.
function requireExpectedAccount(user: SessionUser, source: unknown) {
  const expected = (source as { expectedAccountId?: unknown } | null)?.expectedAccountId;
  if (typeof expected !== "string" || expected.length === 0 || expected !== user.id) {
    throw new StudioError(409, "account_mismatch", "アカウントが切り替わりました。再読み込みしてください。");
  }
}

export async function listSoundFavorites(user: SessionUser, query: unknown) {
  requireExpectedAccount(user, query);
  // Append order (oldest first) matches the IndexedDB behavior the UI was
  // built against. Rows whose catalog entry no longer resolves (a future
  // catalog version removed the item) are skipped in the LIST, but the row
  // is kept so unfavorite/clear still target it by id.
  const rows = await db
    .select()
    .from(studioSoundFavorites)
    .where(eq(studioSoundFavorites.ownerId, user.id))
    .orderBy(asc(studioSoundFavorites.createdAt), asc(studioSoundFavorites.id));
  const sounds: SoundFavoriteDto[] = [];
  let lastModified: Date | null = null;
  for (const row of rows) {
    const item = catalogByNumericId.get(row.soundId);
    if (!item) continue;
    sounds.push(toDto(item, row.createdAt));
    if (!lastModified || row.createdAt > lastModified) lastModified = row.createdAt;
  }

  return { sounds, lastModified: lastModified ? lastModified.toISOString() : null };
}

export async function addSoundFavorite(user: SessionUser, body: unknown) {
  requireExpectedAccount(user, body);
  const soundId = parseSoundId((body as { soundId?: unknown } | null)?.soundId);
  const item = catalogByNumericId.get(soundId);
  // Never persist a favorite for an id outside the pinned catalog: the
  // favorite must always resolve to verified CC0 bytes/provenance.
  if (!item) throw new StudioError(404, "sound_not_found", "そのサウンドはカタログにありません。");
  // Idempotent add (retry/duplicate toggle safe): the (owner, sound) unique
  // index is the guard; a conflict returns the existing row unchanged.
  return db.transaction(async (tx: any) => {
    await fenceVedAccountMutation(tx, user.id);
    await tx
      .insert(studioSoundFavorites)
      .values({ ownerId: user.id, soundId })
      .onConflictDoNothing({ target: [studioSoundFavorites.ownerId, studioSoundFavorites.soundId] });
    const [row] = await tx
      .select()
      .from(studioSoundFavorites)
      .where(and(eq(studioSoundFavorites.ownerId, user.id), eq(studioSoundFavorites.soundId, soundId)))
      .limit(1);
    if (!row) throw new StudioError(500, "favorite_write_failed", "保存に失敗しました。もう一度お試しください。");
    return { favorite: toDto(item, row.createdAt) };
  });
}

export async function removeSoundFavorite(user: SessionUser, body: unknown) {
  requireExpectedAccount(user, body);
  const soundId = parseSoundId((body as { soundId?: unknown } | null)?.soundId);
  // Idempotent remove: deleting an absent favorite succeeds so a retry or a
  // stale UI never errors on an already-correct state. Works even when the
  // id no longer resolves in the catalog.
  return db.transaction(async (tx: any) => {
    await fenceVedAccountMutation(tx, user.id);
    const deleted = await tx
      .delete(studioSoundFavorites)
      .where(and(eq(studioSoundFavorites.ownerId, user.id), eq(studioSoundFavorites.soundId, soundId)))
      .returning({ id: studioSoundFavorites.id });
    return { removed: deleted.length > 0 };
  });
}

export async function clearSoundFavorites(user: SessionUser, body: unknown) {
  requireExpectedAccount(user, body);
  // Same account-scoped clear as the UI "Clear all" dialog and the MCP
  // clear_sound_favorites tool: the explicit confirm flag is REQUIRED by the
  // server, so a bare REST call can never wipe the account collection.
  if ((body as { confirm?: unknown } | null)?.confirm !== true) {
    throw new StudioError(400, "confirm_required", "消去するには確認が必要です。");
  }

  return db.transaction(async (tx: any) => {
    await fenceVedAccountMutation(tx, user.id);
    const deleted = await tx
      .delete(studioSoundFavorites)
      .where(eq(studioSoundFavorites.ownerId, user.id))
      .returning({ id: studioSoundFavorites.id });
    return { removed: deleted.length };
  });
}
