import { searchStarterSounds } from "./starter-catalog.js";
import { useEffect } from "react";
import { useSoundsStore } from "./sounds-store.js";
import { soundSearchPath } from "./search-request.js";

export function useSoundSearch({
  query,
  commercialOnly,
  refreshToken = 0,
}: {
  query: string;
  commercialOnly: boolean;
  refreshToken?: number;
}) {
  const {
    searchResults,
    isSearching,
    searchError,
    currentPage,
    hasNextPage,
    isLoadingMore,
    totalCount,
    setSearchResults,
    setSearching,
    setSearchError,
    setLastSearchQuery,
    setCurrentPage,
    setHasNextPage,
    setTotalCount,
    setLoadingMore,
    appendSearchResults,
    appendTopSounds,
    resetPagination,
  } = useSoundsStore();

  const loadMore = async () => {
    if (isLoadingMore || !hasNextPage) return;

    try {
      setLoadingMore({ loading: true });
      setSearchError({ error: null });
      const nextPage = currentPage + 1;

      const response = await searchStarterSounds(
        soundSearchPath({
          query,
          commercialOnly,
          page: nextPage,
        }),
      );

      if (response.ok) {
        const data = await response.json();

        if (query.trim()) {
          appendSearchResults({ results: data.results });
        } else {
          appendTopSounds({ results: data.results });
        }

        setCurrentPage({ page: nextPage });
        setHasNextPage({ hasNext: !!data.next });
        setTotalCount({ count: data.count });
      } else {
        setSearchError({ error: `HTTP ${response.status}` });
      }
    } catch (err) {
      setSearchError({
        error: err instanceof Error ? err.message : "Load more failed",
      });
    } finally {
      setLoadingMore({ loading: false });
    }
  };

  useEffect(() => {
    if (!query.trim()) {
      setSearching({ searching: false });
      setSearchResults({ results: [] });
      setSearchError({ error: null });
      setLastSearchQuery({ query: "" });
      return;
    }

    let ignore = false;

    const timeoutId = setTimeout(async () => {
      try {
        setSearching({ searching: true });
        setSearchError({ error: null });
        resetPagination();

        const response = await searchStarterSounds(soundSearchPath({ query, commercialOnly }));

        if (!ignore) {
          if (response.ok) {
            const data = await response.json();
            setSearchResults({ results: data.results });
            setLastSearchQuery({ query: query });
            setHasNextPage({ hasNext: !!data.next });
            setTotalCount({ count: data.count });
            setCurrentPage({ page: 1 });
          } else {
            setSearchError({ error: `HTTP ${response.status}` });
          }
        }
      } catch (err) {
        if (!ignore) {
          setSearchError({
            error: err instanceof Error ? err.message : "Search failed",
          });
        }
      } finally {
        if (!ignore) {
          setSearching({ searching: false });
        }
      }
    }, 300);

    return () => {
      clearTimeout(timeoutId);
      ignore = true;
    };
  }, [
    query,
    commercialOnly,
    refreshToken,
    setSearchResults,
    setSearching,
    setSearchError,
    setLastSearchQuery,
    setCurrentPage,
    setHasNextPage,
    setTotalCount,
    resetPagination,
  ]);

  return {
    results: searchResults,
    isLoading: isSearching,
    error: searchError,
    loadMore,
    hasNextPage,
    isLoadingMore,
    totalCount,
  };
}
