import i18n from "i18next";
import { create } from "zustand";
import type { SoundEffect, SavedSound } from "./types.js";
import { storageService } from "../services/storage/service.js";
import { toast } from "sonner";
import { importStarterSound, starterSoundById, starterSoundEffect } from "./starter-catalog.js";
import { planLocalSavedSoundsImport, runLocalSavedSoundsImport } from "../services/storage/saved-sounds-migration.js";

interface SoundsStore {
  topSoundEffects: SoundEffect[];
  isLoading: boolean;
  error: string | null;
  hasLoaded: boolean;
  showCommercialOnly: boolean;
  toggleCommercialFilter: () => void;
  searchQuery: string;
  searchResults: SoundEffect[];
  isSearching: boolean;
  searchError: string | null;
  lastSearchQuery: string;
  scrollPosition: number;
  currentPage: number;
  hasNextPage: boolean;
  totalCount: number;
  isLoadingMore: boolean;
  savedSounds: SavedSound[];
  isSavedSoundsLoaded: boolean;
  isLoadingSavedSounds: boolean;
  savedSoundsError: string | null;
  // Account-session fencing (issue #5 parity review): the store is a module
  // singleton, so saved-sounds state must never leak across account
  // sessions. begin/end bump savedSoundsSessionNonce; every async action
  // captures the nonce and applies results only while it is unchanged, so a
  // stale load/toggle from a previous account/session can never overwrite
  // the current one.
  savedSoundsBackend: "unknown" | "account" | "unavailable";
  savedSoundsAccountId: string | null;
  savedSoundsAccountLabel: string | null;
  savedSoundsSessionNonce: number;
  // Browser-local (IndexedDB) collection shown as the explicit "Saved on
  // this browser (account unknown)" review section. Never auto-imported and
  // never used as an implicit backend.
  browserSavedSounds: SavedSound[] | null;
  browserSavedDismissed: boolean;
  isImportingBrowserSaved: boolean;

  addSoundToTimeline: ({ sound }: { sound: SoundEffect }) => Promise<boolean>;
  setTopSoundEffects: ({ sounds }: { sounds: SoundEffect[] }) => void;
  setLoading: ({ loading }: { loading: boolean }) => void;
  setError: ({ error }: { error: string | null }) => void;
  setHasLoaded: ({ loaded }: { loaded: boolean }) => void;
  setSearchQuery: ({ query }: { query: string }) => void;
  setSearchResults: ({ results }: { results: SoundEffect[] }) => void;
  setSearching: ({ searching }: { searching: boolean }) => void;
  setSearchError: ({ error }: { error: string | null }) => void;
  setLastSearchQuery: ({ query }: { query: string }) => void;
  setScrollPosition: ({ position }: { position: number }) => void;
  setCurrentPage: ({ page }: { page: number }) => void;
  setHasNextPage: ({ hasNext }: { hasNext: boolean }) => void;
  setTotalCount: ({ count }: { count: number }) => void;
  setLoadingMore: ({ loading }: { loading: boolean }) => void;
  appendSearchResults: ({ results }: { results: SoundEffect[] }) => void;
  appendTopSounds: ({ results }: { results: SoundEffect[] }) => void;
  resetPagination: () => void;
  loadSavedSounds: () => Promise<void>;
  saveSoundEffect: ({ soundEffect }: { soundEffect: SoundEffect }) => Promise<void>;
  removeSavedSound: ({ soundId }: { soundId: number }) => Promise<void>;
  isSoundSaved: ({ soundId }: { soundId: number }) => boolean;
  toggleSavedSound: ({ soundEffect }: { soundEffect: SoundEffect }) => Promise<void>;
  clearSavedSounds: () => Promise<void>;
  beginSavedSoundsSession: ({ accountId, accountLabel }: { accountId: string; accountLabel: string }) => void;
  endSavedSoundsSession: () => void;
  loadBrowserSavedSounds: () => Promise<void>;
  dismissBrowserSavedSounds: () => void;
  importBrowserSavedSounds: () => Promise<void>;
}

export const useSoundsStore = create<SoundsStore>((set, get) => ({
  topSoundEffects: [],
  isLoading: false,
  error: null,
  hasLoaded: false,
  showCommercialOnly: true,

  toggleCommercialFilter: () => {
    set((state) => ({ showCommercialOnly: !state.showCommercialOnly }));
  },

  searchQuery: "",
  searchResults: [],
  isSearching: false,
  searchError: null,
  lastSearchQuery: "",
  scrollPosition: 0,
  currentPage: 1,
  hasNextPage: false,
  totalCount: 0,
  isLoadingMore: false,
  savedSounds: [],
  isSavedSoundsLoaded: false,
  isLoadingSavedSounds: false,
  savedSoundsError: null,
  savedSoundsBackend: "unknown",
  savedSoundsAccountId: null,
  savedSoundsAccountLabel: null,
  savedSoundsSessionNonce: 0,
  browserSavedSounds: null,
  browserSavedDismissed: false,
  isImportingBrowserSaved: false,

  setTopSoundEffects: ({ sounds }) => set({ topSoundEffects: sounds }),
  setLoading: ({ loading }) => set({ isLoading: loading }),
  setError: ({ error }) => set({ error }),
  setHasLoaded: ({ loaded }) => set({ hasLoaded: loaded }),
  setSearchQuery: ({ query }) => set({ searchQuery: query }),
  setSearchResults: ({ results }) => set({ searchResults: results, currentPage: 1 }),
  setSearching: ({ searching }) => set({ isSearching: searching }),
  setSearchError: ({ error }) => set({ searchError: error }),
  setLastSearchQuery: ({ query }) => set({ lastSearchQuery: query }),
  setScrollPosition: ({ position }) => set({ scrollPosition: position }),
  setCurrentPage: ({ page }) => set({ currentPage: page }),
  setHasNextPage: ({ hasNext }) => set({ hasNextPage: hasNext }),
  setTotalCount: ({ count }) => set({ totalCount: count }),
  setLoadingMore: ({ loading }) => set({ isLoadingMore: loading }),

  appendSearchResults: ({ results }) =>
    set((state) => ({
      searchResults: [...state.searchResults, ...results],
    })),

  appendTopSounds: ({ results }) =>
    set((state) => ({
      topSoundEffects: [...state.topSoundEffects, ...results],
    })),

  resetPagination: () =>
    set({
      currentPage: 1,
      hasNextPage: false,
      totalCount: 0,
      isLoadingMore: false,
    }),

  loadSavedSounds: async () => {
    if (get().isSavedSoundsLoaded) return;
    const nonce = get().savedSoundsSessionNonce;

    try {
      set({ isLoadingSavedSounds: true, savedSoundsError: null });
      const savedSoundsData = await storageService.loadSavedSounds();
      if (get().savedSoundsSessionNonce !== nonce) return; // stale: a newer session owns the store
      set({
        savedSounds: savedSoundsData.sounds,
        isSavedSoundsLoaded: true,
        isLoadingSavedSounds: false,
      });
    } catch (error) {
      if (get().savedSoundsSessionNonce !== nonce) return; // never write a stale error into a newer session
      const errorMessage = error instanceof Error ? error.message : "Failed to load saved sounds";
      set({
        savedSoundsError: errorMessage,
        isLoadingSavedSounds: false,
      });
      console.error("Failed to load saved sounds:", error);
    }
  },

  beginSavedSoundsSession: ({ accountId, accountLabel }) => {
    const accountChanged = get().savedSoundsAccountId !== accountId;
    set({
      savedSoundsSessionNonce: get().savedSoundsSessionNonce + 1,
      savedSoundsBackend: "account",
      savedSoundsAccountId: accountId,
      savedSoundsAccountLabel: accountLabel,
      // A different account never inherits the previous account's cache.
      ...(accountChanged ? { savedSounds: [], isSavedSoundsLoaded: false, savedSoundsError: null } : {}),
      browserSavedSounds: null,
      browserSavedDismissed: false,
      isImportingBrowserSaved: false,
    });
    void get().loadSavedSounds();
    void get().loadBrowserSavedSounds();
  },

  endSavedSoundsSession: () => {
    set({
      savedSoundsSessionNonce: get().savedSoundsSessionNonce + 1,
      savedSoundsBackend: "unavailable",
      savedSoundsAccountId: null,
      savedSoundsAccountLabel: null,
      savedSounds: [],
      isSavedSoundsLoaded: false,
      savedSoundsError: null,
      browserSavedSounds: null,
      browserSavedDismissed: false,
      isImportingBrowserSaved: false,
    });
  },

  loadBrowserSavedSounds: async () => {
    const { savedSoundsBackend, savedSoundsAccountId } = get();
    if (savedSoundsBackend !== "account" || !savedSoundsAccountId) {
      set({ browserSavedSounds: null });
      return;
    }

    const nonce = get().savedSoundsSessionNonce;
    let dismissed = false;
    try {
      dismissed =
        typeof localStorage !== "undefined" &&
        localStorage.getItem(`ved-browser-saved-dismissed:${savedSoundsAccountId}`) === "1";
    } catch {
      dismissed = false;
    }

    const data = await storageService.loadLocalSavedSounds();
    if (get().savedSoundsSessionNonce !== nonce) return;
    set({ browserSavedSounds: data.sounds, browserSavedDismissed: dismissed });
  },

  dismissBrowserSavedSounds: () => {
    const { savedSoundsAccountId } = get();
    if (savedSoundsAccountId) {
      try {
        localStorage.setItem(`ved-browser-saved-dismissed:${savedSoundsAccountId}`, "1");
      } catch {
        // dismissal persistence is best-effort; the section simply returns
      }
    }

    set({ browserSavedDismissed: true });
  },

  importBrowserSavedSounds: async () => {
    const { browserSavedSounds, savedSounds } = get();
    if (!browserSavedSounds || browserSavedSounds.length === 0) return;
    const nonce = get().savedSoundsSessionNonce;
    const plan = planLocalSavedSoundsImport({
      localSounds: browserSavedSounds,
      accountSounds: savedSounds,
      isCatalogId: (soundId) => starterSoundById(soundId) !== undefined,
    });
    if (plan.candidates.length === 0) return;
    set({ isImportingBrowserSaved: true });
    const result = await runLocalSavedSoundsImport({
      plan,
      importOne: async (soundId) => {
        const item = starterSoundById(soundId);
        if (!item) throw new Error("Sound is no longer in the catalog");
        await storageService.saveSoundEffect({
          soundEffect: starterSoundEffect(item),
        });
      },
    });
    if (get().savedSoundsSessionNonce !== nonce) return; // stale session
    set({ isImportingBrowserSaved: false, isSavedSoundsLoaded: false });
    await get().loadSavedSounds();
    if (get().savedSoundsSessionNonce !== nonce) return;
    await get().loadBrowserSavedSounds();
    if (result.failed.length > 0) {
      toast.error(
        i18n.t("{{imported}}件をインポートし、{{failed}}件に失敗しました。再試行してください", {
          imported: result.importedIds.length,
          failed: result.failed.length,
        }),
      );
    } else {
      toast.success(
        i18n.t("{{count}}件のサウンドをこのアカウントにインポートしました", { count: result.importedIds.length }),
      );
    }
  },

  saveSoundEffect: async ({ soundEffect }) => {
    const nonce = get().savedSoundsSessionNonce;
    try {
      await storageService.saveSoundEffect({ soundEffect });

      const savedSoundsData = await storageService.loadSavedSounds();
      if (get().savedSoundsSessionNonce !== nonce) return;
      set({ savedSounds: savedSoundsData.sounds });
    } catch (error) {
      if (get().savedSoundsSessionNonce !== nonce) return;
      const errorMessage = error instanceof Error ? error.message : "Failed to save sound";
      set({ savedSoundsError: errorMessage });
      toast.error("Failed to save sound");
      console.error("Failed to save sound:", error);
    }
  },

  removeSavedSound: async ({ soundId }) => {
    const nonce = get().savedSoundsSessionNonce;
    try {
      await storageService.removeSavedSound({ soundId });

      if (get().savedSoundsSessionNonce !== nonce) return;
      set((state) => ({
        savedSounds: state.savedSounds.filter((sound) => sound.id !== soundId),
      }));
    } catch (error) {
      if (get().savedSoundsSessionNonce !== nonce) return;
      const errorMessage = error instanceof Error ? error.message : "Failed to remove sound";
      set({ savedSoundsError: errorMessage });
      toast.error(i18n.t("サウンドを保存から削除できませんでした"));
      console.error("Failed to remove sound:", error);
    }
  },

  isSoundSaved: ({ soundId }) => {
    const { savedSounds } = get();
    return savedSounds.some((sound) => sound.id === soundId);
  },

  toggleSavedSound: async ({ soundEffect }) => {
    const { isSoundSaved, saveSoundEffect, removeSavedSound } = get();

    if (isSoundSaved({ soundId: soundEffect.id })) {
      await removeSavedSound({ soundId: soundEffect.id });
    } else {
      await saveSoundEffect({ soundEffect });
    }
  },

  clearSavedSounds: async () => {
    const nonce = get().savedSoundsSessionNonce;
    try {
      await storageService.clearSavedSounds();
      if (get().savedSoundsSessionNonce !== nonce) return;
      set({
        savedSounds: [],
        savedSoundsError: null,
      });
    } catch (error) {
      if (get().savedSoundsSessionNonce !== nonce) return;
      const errorMessage = error instanceof Error ? error.message : "Failed to clear saved sounds";
      set({ savedSoundsError: errorMessage });
      toast.error("Failed to clear saved sounds");
      console.error("Failed to clear saved sounds:", error);
    }
  },

  addSoundToTimeline: async ({ sound }) => {
    try {
      return await importStarterSound(sound.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Sound import failed");
      return false;
    }
  },
}));
