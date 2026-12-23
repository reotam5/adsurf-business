import i18n from "../i18n";
// video-edit-sound-favorites.ts - host client for the account-scoped VED
// sound-favorites API (issue #5 parity scope). Installed into the fork's
// StorageService as an owned SavedSoundsSession while a VED editor session
// is open, so the Saved sounds tab, heart toggles and Clear all persist per
// account on the server - reachable from any device and through the MCP
// tools. The account identity is resolved from the host's own GET /api/me
// so the store can fence state per account (no cross-account cache) and the
// browser-local import review can name the exact target account. Every
// request carries that resolved account id as expectedAccountId; the server
// fails closed (409 account_mismatch) when ambient auth has swapped accounts
// mid-session, so a stale tab can never read or mutate another account's
// favorites. Catalog metadata and provenance are server-derived; the client
// sends only the catalog sound id, the account binding, and the explicit
// confirm on collection clear.
import type { SavedSound, SavedSoundsData, SoundEffect } from "opencut-core/sounds/types.js";
import type { SavedSoundsPersistenceOverride } from "opencut-core/services/storage/service.js";

type ClientConfig = { apiBase: string; fetchFn: typeof fetch };

async function request<T>({ apiBase, fetchFn }: ClientConfig, path: string, init: RequestInit): Promise<T> {
  const res = await fetchFn(`${apiBase}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    throw new Error(
      (body?.error?.code === "account_mismatch"
        ? i18n.t("アカウントが切り替わりました。再読み込みしてください。")
        : body?.error?.message) ?? `Sound favorites request failed (${res.status})`,
    );
  }

  return (await res.json()) as T;
}

// The signed-in account identity, from the host's own /api/me (shared
// account.getMe). Resolved once per editor session; used to fence store
// state per account, to label the explicit browser-local import review,
// and to bind every request to this account.
export async function resolveVedAccount(cfg: ClientConfig): Promise<{ accountId: string; accountLabel: string }> {
  const me = await request<{ user: { id: string; email?: string | null; name?: string | null } }>(cfg, "/api/me", {
    method: "GET",
  });
  return {
    accountId: me.user.id,
    accountLabel: me.user.email ?? me.user.name ?? me.user.id,
  };
}

export function createVedSoundFavoritesOverride({ apiBase, fetchFn, accountId }: ClientConfig & { accountId: string }) {
  const cfg = { apiBase, fetchFn };
  const collection = "/api/studio/sound-favorites";
  const item = (soundId: number) => `${collection}/${encodeURIComponent(String(soundId))}`;
  // Captured at session creation: if ambient auth resolves a different
  // account server-side, every call fails closed with 409 account_mismatch
  // instead of reading or mutating the wrong account's collection.
  const bind = JSON.stringify({ expectedAccountId: accountId });
  const override: SavedSoundsPersistenceOverride = {
    loadSavedSounds: () =>
      request<SavedSoundsData>(cfg, `${collection}?expectedAccountId=${encodeURIComponent(accountId)}`, {
        method: "GET",
      }),
    // Idempotent server add; only the catalog id crosses the wire (plus the
    // account binding). The store refetches the list after save, so no
    // local merge here.
    saveSoundEffect: async ({ soundEffect }: { soundEffect: SoundEffect }) => {
      await request<{ favorite: SavedSound }>(cfg, item(soundEffect.id), { method: "PUT", body: bind });
    },
    removeSavedSound: async ({ soundId }: { soundId: number }) => {
      await request<{ removed: boolean }>(cfg, item(soundId), { method: "DELETE", body: bind });
    },
    // Server-enforced confirm (same rule as the MCP tool): the UI dialog
    // is the human confirmation; the explicit flag keeps a bare REST call
    // from wiping the account collection.
    clearSavedSounds: async () => {
      await request<{ removed: number }>(cfg, collection, {
        method: "DELETE",
        body: JSON.stringify({ confirm: true, expectedAccountId: accountId }),
      });
    },
  };
  return override;
}
