import { useCallback, useEffect, useRef, useState } from "react";
import i18n from "../i18n";
import type { FileLibraryAsset, FileLibraryLoader } from "./files-library-contract";

// Auth/workflow operation identity is supplied by canonical editor. Changing
// context immediately hides old assets and aborts/ignores the previous request.
export function useFilesLibrary({
  contextKey,
  loadPage,
  source,
  active,
}: {
  contextKey: string;
  loadPage: FileLibraryLoader;
  source?: "upload" | "generated";
  active: boolean;
}) {
  const [state, setState] = useState<{
    key: string;
    assets: FileLibraryAsset[];
    cursor: string | null;
    loading: boolean;
    error: string | null;
  }>({ key: "", assets: [], cursor: null, loading: false, error: null });
  const generation = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const currentKey = `${contextKey}:${source ?? "all"}`;
  const stateRef = useRef(state);
  stateRef.current = state;
  const request = useCallback(
    async (append: boolean) => {
      if (!active || !contextKey) return;
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      const token = ++generation.current;
      const prior = stateRef.current;
      const cursor = append && prior.key === currentKey ? prior.cursor : null;
      if (append && !cursor) return;
      setState((s) => ({
        key: currentKey,
        assets: append && s.key === currentKey ? s.assets : [],
        cursor: append && s.key === currentKey ? s.cursor : null,
        loading: true,
        error: null,
      }));
      try {
        const result = await loadPage(
          { ...(source ? { source } : {}), ...(cursor ? { cursor } : {}) },
          controller.signal,
        );
        if (controller.signal.aborted || generation.current !== token) return;
        setState((s) => {
          const existing = append && s.key === currentKey ? s.assets : [];
          const seen = new Set(existing.map((a) => a.id));
          return {
            key: currentKey,
            assets: [...existing, ...result.assets.filter((a) => !seen.has(a.id))],
            cursor: result.nextCursor,
            loading: false,
            error: null,
          };
        });
      } catch (error) {
        if (controller.signal.aborted || generation.current !== token) return;
        setState((s) => ({
          ...s,
          key: currentKey,
          loading: false,
          error: error instanceof Error ? error.message : i18n.t("ファイル一覧を取得できません。"),
        }));
      }
    },
    [active, contextKey, currentKey, loadPage, source],
  );
  useEffect(() => {
    void request(false);
    return () => {
      generation.current++;
      abort.current?.abort();
    };
  }, [request]);
  const visible = active && contextKey && state.key === currentKey;
  return {
    assets: visible ? state.assets : [],
    loading: visible ? state.loading : active,
    error: visible ? state.error : null,
    nextCursor: visible ? state.cursor : null,
    reload: () => request(false),
    loadMore: () => request(true),
  };
}
