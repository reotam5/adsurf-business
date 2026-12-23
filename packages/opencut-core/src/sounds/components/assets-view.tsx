import { starterSoundById, searchStarterSounds } from "../starter-catalog.js";
("use client");

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog.js";
import { Input } from "../../components/ui/input.js";
import { ScrollArea } from "../../components/ui/scroll-area.js";
import { Separator } from "../../components/ui/separator.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/ui/tabs.js";
import { useInfiniteScroll } from "../../hooks/use-infinite-scroll.js";
import { useSoundSearch } from "../use-sound-search.js";
import { soundSearchPath } from "../search-request.js";
import { useSoundsStore } from "../sounds-store.js";
import { BrowserSavedSoundsSection } from "./browser-saved-section.js";
import type { SavedSound, SoundEffect } from "../types.js";
import { FavouriteIcon, PauseIcon, PlayIcon, PlusSignIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

export function SoundsView() {
  const { t } = useTranslation();
  return (
    <div className="flex h-full flex-col">
      <Tabs defaultValue="sound-effects" className="flex h-full flex-col">
        <div className="px-3 pt-4 pb-0">
          <TabsList>
            <TabsTrigger value="sound-effects">{t("音声", { context: "catalogTab" })}</TabsTrigger>
            <TabsTrigger value="saved">{t("保存済み")}</TabsTrigger>
          </TabsList>
        </div>
        <Separator className="my-4" />
        <TabsContent
          value="sound-effects"
          className="mt-0 flex min-h-0 flex-1 flex-col p-5 pt-0 data-[state=inactive]:hidden"
        >
          <SoundEffectsView />
        </TabsContent>
        <TabsContent value="saved" className="mt-0 flex min-h-0 flex-1 flex-col p-5 pt-0 data-[state=inactive]:hidden">
          <SavedSoundsView />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function SoundEffectsView() {
  const { t } = useTranslation();
  const [retryToken, setRetryToken] = useState(0);
  const {
    topSoundEffects,
    isLoading,
    error: catalogError,
    searchQuery,
    setSearchQuery,
    scrollPosition,
    setScrollPosition,
    loadSavedSounds,
    showCommercialOnly,
    setTopSoundEffects,
    setLoading,
    setError,
    setSearchError,
    setHasLoaded,
    setCurrentPage,
    setHasNextPage,
    setTotalCount,
  } = useSoundsStore();
  const {
    results: searchResults,
    isLoading: isSearching,
    error: searchError,
    loadMore,
    hasNextPage,
    isLoadingMore,
  } = useSoundSearch({
    query: searchQuery,
    commercialOnly: showCommercialOnly,
    refreshToken: retryToken,
  });

  const [playingId, setPlayingId] = useState<number | null>(null);
  const [audioElement, setAudioElement] = useState<HTMLAudioElement | null>(null);
  useEffect(
    () => () => {
      audioElement?.pause();
    },
    [audioElement],
  );

  const { scrollAreaRef, handleScroll } = useInfiniteScroll({
    onLoadMore: loadMore,
    hasMore: hasNextPage,
    isLoading: isLoadingMore || isSearching,
  });

  useEffect(() => {
    loadSavedSounds();
  }, [loadSavedSounds]);

  useEffect(() => {
    let shouldIgnore = false;

    const fetchTopSounds = async () => {
      try {
        if (!shouldIgnore) {
          setLoading({ loading: true });
          setError({ error: null });
          setSearchError({ error: null });
        }

        const response = await searchStarterSounds(soundSearchPath({ commercialOnly: showCommercialOnly }));

        if (!shouldIgnore) {
          if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
          }

          const data = await response.json();
          setTopSoundEffects({ sounds: data.results });
          setHasLoaded({ loaded: true });

          setCurrentPage({ page: 1 });
          setHasNextPage({ hasNext: !!data.next });
          setTotalCount({ count: data.count });
        }
      } catch (error) {
        if (!shouldIgnore) {
          console.error("Failed to fetch top sounds:", error);
          setError({
            error: error instanceof Error ? error.message : "Failed to load sounds",
          });
        }
      } finally {
        if (!shouldIgnore) {
          setLoading({ loading: false });
        }
      }
    };

    const timeoutId = setTimeout(fetchTopSounds, 100, {});

    return () => {
      shouldIgnore = true;
      clearTimeout(timeoutId);
    };
  }, [
    retryToken,
    showCommercialOnly,
    setTopSoundEffects,
    setLoading,
    setError,
    setSearchError,
    setHasLoaded,
    setCurrentPage,
    setHasNextPage,
    setTotalCount,
  ]);

  useEffect(() => {
    if (!scrollAreaRef.current || scrollPosition <= 0) {
      return;
    }

    const restoreScrollPosition = () => {
      scrollAreaRef.current?.scrollTo({ top: scrollPosition });
    };

    const timeoutId = setTimeout(restoreScrollPosition, 100, {});

    return () => clearTimeout(timeoutId);
  }, [scrollPosition, scrollAreaRef]);

  const handleScrollWithPosition = ({ currentTarget }: React.UIEvent<HTMLDivElement>) => {
    const { scrollTop } = currentTarget;
    setScrollPosition({ position: scrollTop });
    handleScroll({ currentTarget } as React.UIEvent<HTMLDivElement>);
  };

  const displayedSounds = searchQuery ? searchResults : topSoundEffects;
  const loadError = searchQuery.trim() ? searchError : (catalogError ?? searchError);

  const playSound = ({ sound }: { sound: SoundEffect }) => {
    if (playingId === sound.id) {
      audioElement?.pause();
      setPlayingId(null);
      return;
    }

    audioElement?.pause();

    const verified = starterSoundById(sound.id);
    if (verified) {
      const audio = new Audio(verified.assetPath);
      audio.addEventListener("ended", () => {
        setPlayingId(null);
      });
      audio.addEventListener("error", () => {
        setPlayingId(null);
      });
      audio.play().catch((error) => {
        console.error("Failed to play sound preview:", error);
        setPlayingId(null);
      });

      setAudioElement(audio);
      setPlayingId(sound.id);
    }
  };

  return (
    <div className="mt-1 flex min-h-0 flex-1 flex-col gap-5">
      <p className="text-xs text-muted-foreground">
        {t("CC0 音声スターター · 効果音・ジングル315点、レトロ音楽5曲、環境音3点")}
        <br />
        {t("幅広いジャンルの音楽・環境音ライブラリではありません。")}
      </p>
      <div className="flex items-center gap-3">
        <Input
          placeholder={t("スターター音声を検索")}
          className="w-full"
          containerClassName="w-full"
          value={searchQuery}
          onChange={({ currentTarget }) => setSearchQuery({ query: currentTarget.value })}
          showClearIcon
          onClear={() => setSearchQuery({ query: "" })}
        />
      </div>

      {loadError && (
        <div role="alert" className="shrink-0 rounded border border-destructive/40 p-3 text-sm break-words">
          <p>{t("サウンドカタログを読み込めません。")}</p>
          <p className="mt-1 text-muted-foreground">
            {t("アセットのインポートでは、お持ちの音声・動画を引き続き取り込めます。")}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{loadError}</p>
          <Button
            variant="text"
            onClick={() => setRetryToken((n) => n + 1)}
            disabled={isLoading || isSearching || isLoadingMore}
          >
            {t("再試行")}
          </Button>
        </div>
      )}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <ScrollArea className="h-full flex-1" ref={scrollAreaRef} onScrollCapture={handleScrollWithPosition}>
          <div className="flex flex-col gap-4">
            {isLoading && !searchQuery && <div className="text-muted-foreground text-sm">Loading sounds...</div>}
            {isSearching && searchQuery && <div className="text-muted-foreground text-sm">Searching...</div>}
            {displayedSounds.map((sound) => (
              <AudioItem key={sound.id} sound={sound} isPlaying={playingId === sound.id} onPlay={playSound} />
            ))}
            {!loadError && !isLoading && !isSearching && displayedSounds.length === 0 && (
              <div className="text-muted-foreground text-sm">
                {searchQuery ? "No sounds found" : "No sounds available"}
              </div>
            )}
            {isLoadingMore && (
              <div className="text-muted-foreground py-4 text-center text-sm">Loading more sounds...</div>
            )}
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}

function SavedSoundsView() {
  const { t } = useTranslation();
  const { savedSounds, isLoadingSavedSounds, savedSoundsError, loadSavedSounds, clearSavedSounds } = useSoundsStore();

  const [playingId, setPlayingId] = useState<number | null>(null);
  const [audioElement, setAudioElement] = useState<HTMLAudioElement | null>(null);
  useEffect(
    () => () => {
      audioElement?.pause();
    },
    [audioElement],
  );

  const [showClearDialog, setShowClearDialog] = useState(false);

  useEffect(() => {
    loadSavedSounds();
  }, [loadSavedSounds]);

  const playSound = ({ sound }: { sound: SoundEffect }) => {
    if (playingId === sound.id) {
      audioElement?.pause();
      setPlayingId(null);
      return;
    }

    audioElement?.pause();

    const verified = starterSoundById(sound.id);
    if (verified) {
      const audio = new Audio(verified.assetPath);
      audio.addEventListener("ended", () => {
        setPlayingId(null);
      });
      audio.addEventListener("error", () => {
        setPlayingId(null);
      });
      audio.play().catch((error) => {
        console.error("Failed to play sound preview:", error);
        setPlayingId(null);
      });

      setAudioElement(audio);
      setPlayingId(sound.id);
    }
  };

  const convertToSoundEffect = ({ savedSound }: { savedSound: SavedSound }): SoundEffect => ({
    id: savedSound.id,
    name: savedSound.name,
    description: "",
    url: "",
    previewUrl: savedSound.previewUrl,
    downloadUrl: savedSound.downloadUrl,
    duration: savedSound.duration,
    filesize: 0,
    type: "audio",
    channels: 0,
    bitrate: 0,
    bitdepth: 0,
    samplerate: 0,
    username: savedSound.username,
    tags: savedSound.tags,
    license: savedSound.license,
    created: savedSound.savedAt,
    downloads: 0,
    rating: 0,
    ratingCount: 0,
  });

  if (isLoadingSavedSounds) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-muted-foreground text-sm">{t("保存済みサウンドを読み込み中…")}</div>
      </div>
    );
  }

  if (savedSoundsError) {
    return (
      <div className="flex h-full min-w-0 flex-col gap-3 overflow-y-auto p-4">
        <div className="text-destructive break-words text-sm">
          {t("エラー: {{message}}", { message: savedSoundsError })}
        </div>
        <BrowserSavedSoundsSection />
      </div>
    );
  }

  if (savedSounds.length === 0) {
    return (
      <div className="bg-background flex h-full min-w-0 flex-col items-center gap-3 overflow-y-auto p-4">
        <HugeiconsIcon icon={FavouriteIcon} className="text-muted-foreground size-10" />
        <div className="flex flex-col gap-2 text-center">
          <p className="text-lg font-medium">{t("保存済みサウンドはありません")}</p>
          <p className="text-muted-foreground text-sm text-balance">
            {t("サウンドのハートをクリックすると、ここに保存できます")}
          </p>
        </div>
        <BrowserSavedSoundsSection />
      </div>
    );
  }

  return (
    <div className="mt-1 flex min-h-0 flex-1 flex-col gap-5">
      <div className="flex items-center justify-between">
        <p className="text-muted-foreground text-sm">
          {t("{{count}}件の保存済みサウンド", { count: savedSounds.length })}
        </p>
        <Dialog open={showClearDialog} onOpenChange={setShowClearDialog}>
          <DialogTrigger asChild>
            <Button
              variant="text"
              size="sm"
              className="text-muted-foreground hover:text-destructive h-auto !opacity-100"
            >
              {t("すべてクリア")}
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("保存済みサウンドをすべてクリアしますか？")}</DialogTitle>
              <DialogDescription>
                {t("保存済みの{{count}}件のサウンドをコレクションから完全に削除します。この操作は取り消せません。", {
                  count: savedSounds.length,
                })}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="text" onClick={() => setShowClearDialog(false)}>
                {t("キャンセル")}
              </Button>
              <Button
                variant="destructive"
                onClick={async (event: React.MouseEvent<HTMLButtonElement>) => {
                  event.stopPropagation();
                  await clearSavedSounds();
                  setShowClearDialog(false);
                }}
              >
                {t("すべてのサウンドをクリア")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      <BrowserSavedSoundsSection />

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <ScrollArea className="h-full flex-1">
          <div className="flex flex-col gap-4">
            {savedSounds.map((sound) => (
              <AudioItem
                key={sound.id}
                sound={convertToSoundEffect({ savedSound: sound })}
                isPlaying={playingId === sound.id}
                onPlay={playSound}
              />
            ))}
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}

interface AudioItemProps {
  sound: SoundEffect;
  isPlaying: boolean;
  onPlay: ({ sound }: { sound: SoundEffect }) => void;
}

function AudioItem({ sound, isPlaying, onPlay }: AudioItemProps) {
  const { t } = useTranslation();
  const [importing, setImporting] = useState(false);
  const available = !!starterSoundById(sound.id);
  const { addSoundToTimeline, isSoundSaved, toggleSavedSound } = useSoundsStore();
  const isSaved = isSoundSaved({ soundId: sound.id });

  const handleClick = () => {
    onPlay({ sound });
  };

  const handleSaveClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    toggleSavedSound({ soundEffect: sound });
  };

  const handleAddToTimeline = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (importing) return;
    setImporting(true);
    try {
      await addSoundToTimeline({ sound });
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="group flex items-center gap-3 opacity-100 hover:opacity-75">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
        onClick={handleClick}
        disabled={!available}
      >
        <div className="bg-accent relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md">
          <div className="from-primary/20 absolute inset-0 bg-gradient-to-br to-transparent" />
          {isPlaying ? (
            <HugeiconsIcon icon={PauseIcon} className="size-5" />
          ) : (
            <HugeiconsIcon icon={PlayIcon} className="size-5" />
          )}
        </div>

        <div className="min-w-0 flex-1 overflow-hidden">
          <p className="line-clamp-2 break-words text-sm font-medium">{sound.name}</p>
          <span className="text-muted-foreground block truncate text-xs">{sound.username}</span>
        </div>
      </button>

      <div className="flex items-center gap-3 pr-2">
        <Button
          variant="text"
          size="icon"
          className="text-muted-foreground hover:text-foreground w-auto !opacity-100"
          onClick={handleAddToTimeline}
          disabled={importing || !available}
          title={t("取り込んでタイムラインに追加")}
          aria-label={t("取り込んでタイムラインに追加")}
        >
          <HugeiconsIcon icon={PlusSignIcon} />
        </Button>
        <Button
          variant="text"
          size="icon"
          className={`hover:text-foreground w-auto !opacity-100 ${
            isSaved ? "text-red-500 hover:text-red-600" : "text-muted-foreground"
          }`}
          onClick={handleSaveClick}
          title={isSaved ? t("保存を解除") : t("音声を保存")}
          aria-label={isSaved ? t("保存を解除") : t("音声を保存")}
        >
          <HugeiconsIcon icon={FavouriteIcon} className={`${isSaved ? "fill-current" : ""}`} />
        </Button>
      </div>
    </div>
  );
}
