"use client";

import { useState, useMemo, useRef, useEffect, useCallback, type CSSProperties } from "react";
import { List, type RowComponentProps } from "react-window";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.js";
import { Input } from "./input.js";
import { Button } from "./button.js";
import { loadFullFont } from "../../fonts/google-fonts.js";
import { getDeclaredFontFaces } from "../../fonts/bundled-fonts.js";
import { toast } from "sonner";
import { SYSTEM_FONTS } from "../../fonts/system-fonts.js";
import type { FontAtlas, FontAtlasEntry } from "../../fonts/types.js";
import { useFontAtlas } from "../../fonts/use-font-atlas.js";
import { useIsMobile } from "../../hooks/use-mobile.js";
import { cn } from "../../utils/ui.js";
import { ChevronDown, Search } from "lucide-react";
import { HugeiconsIcon } from "@hugeicons/react";
import { TextIcon } from "@hugeicons/core-free-icons";
// VED host chrome localization (DSN visual pass): visible chrome labels run
// through the host's shared i18next instance (JA keys, EN values in
// apps/web i18n.ts).
import { useTranslation } from "react-i18next";

const FONT_TABS = [
  { key: "all", label: "すべてのフォント" },
  { key: "my-fonts", label: "マイフォント" },
  { key: "favorites", label: "お気に入り" },
] as const;

type FontTab = (typeof FONT_TABS)[number]["key"];

const ROW_HEIGHT = 40;
const PREVIEW_SCALE = 0.8;
const LIST_WIDTH = 288;
const MAX_LIST_HEIGHT = 288;
const OVERSCAN = 15;

interface FontPickerProps {
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  className?: string;
}

export function FontPicker({ defaultValue, onValueChange, className }: FontPickerProps) {
  const { t } = useTranslation();
  // DSN visual pass: on narrow viewports the properties drawer sits at the
  // viewport edge, so a left-anchored popover lands mostly offscreen; open
  // below the trigger instead (desktop keeps the upstream left placement).
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [activeTab, setActiveTab] = useState<FontTab>("all");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const { atlas, status, fontNames, retry: handleRetry } = useFontAtlas({ open });

  const filteredFonts = useMemo(() => {
    if (!search) return fontNames;
    const query = search.toLowerCase();
    return fontNames.filter((name) => name.toLowerCase().includes(query));
  }, [fontNames, search]);

  const listHeight = Math.min(MAX_LIST_HEIGHT, filteredFonts.length * ROW_HEIGHT);

  const handleSelect = useCallback(
    async ({ family }: { family: string }) => {
      if (!SYSTEM_FONTS.has(family)) {
        try {
          await loadFullFont({ family });
        } catch {
          // Truthful failure (HIS v12 area 3): never apply a family the
          // document cannot actually render - the text would save a
          // face the export cannot produce.
          toast.error(t("フォント {{family}} を読み込めませんでした", { family }));
          return;
        }
      }

      onValueChange?.(family);
      setOpen(false);
    },
    [onValueChange],
  );

  useEffect(() => {
    if (!open) {
      setSearch("");
      setActiveTab("all");
    }
  }, [open]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(
          "border-border bg-accent flex h-7 w-full cursor-pointer items-center justify-between gap-1 rounded-md border px-2.5 text-sm whitespace-nowrap focus-visible:border-primary focus-visible:ring-0 focus:outline-hidden",
          className,
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="text-muted-foreground [&_svg]:size-3.5 shrink-0">
            <HugeiconsIcon icon={TextIcon} />
          </span>
          <span className="truncate" style={{ fontFamily: defaultValue }}>
            {defaultValue ?? t("フォントを選択")}
          </span>
        </div>
        <ChevronDown className="size-3 shrink-0 opacity-50" />
      </PopoverTrigger>
      <PopoverContent
        className="w-72 p-0 overflow-hidden"
        align="start"
        side={isMobile ? "bottom" : "left"}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          searchInputRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <div className="relative px-3 py-1.5">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-3.5 shrink-0 opacity-50" />
          <Input
            ref={searchInputRef}
            placeholder={t("フォントを検索")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            size="xs"
            className="w-full pl-5 bg-transparent border-none! shadow-none!"
          />
        </div>
        <div className="flex border-b px-3">
          {FONT_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={cn(
                "px-3 py-1.5 text-xs border-b-2 -mb-px",
                activeTab === tab.key
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
              onClick={() => setActiveTab(tab.key)}
            >
              {t(tab.label)}
            </button>
          ))}
        </div>
        {status === "loading" && (
          <div className="py-8 text-center text-sm text-muted-foreground">{t("フォントを読み込み中...")}</div>
        )}
        {status === "error" && (
          <div className="flex flex-col items-center gap-3 py-8 px-4">
            <p className="text-sm text-muted-foreground text-center">
              {t("フォントのプレビューを読み込めませんでした。")}
            </p>
            <Button variant="outline" size="sm" onClick={handleRetry}>
              {t("再試行")}
            </Button>
          </div>
        )}
        {status === "idle" && fontNames.length > 0 && filteredFonts.length === 0 && (
          <div className="py-6 text-center text-sm text-muted-foreground">{t("フォントが見つかりません。")}</div>
        )}
        {status === "idle" && atlas && filteredFonts.length > 0 && (
          <List
            rowCount={filteredFonts.length}
            rowHeight={ROW_HEIGHT}
            overscanCount={OVERSCAN}
            rowComponent={FontRow}
            rowProps={{
              atlas,
              filteredFonts,
              selectedFont: defaultValue,
              onFontSelect: handleSelect,
            }}
            style={{ height: listHeight, width: LIST_WIDTH }}
          />
        )}
        <FontNoticeFooter selectedFont={defaultValue} />
      </PopoverContent>
    </Popover>
  );
}

/** Notice affordance (LIC integration): the actual applicable terms one
 *  click from the font choice. A declared (server-owned) family links to
 *  its content's immutable readable notice artifact, served under the
 *  same authorization as the font bytes; the bundled set's combined
 *  notices ship with the app. Rendered video pixels contain no font
 *  software - this covers the editable/font-bearing surfaces. */
function FontNoticeFooter({ selectedFont }: { selectedFont?: string }) {
  const { t } = useTranslation();
  const declaredNoticeUrl = useMemo(() => {
    if (!selectedFont) return null;
    const face = getDeclaredFontFaces().find((f) => f.family === selectedFont);
    const contentId = face?.assets.find((a) => a.contentId)?.contentId;
    return contentId ? `/api/studio/ved-fonts/${contentId}/notices` : null;
  }, [selectedFont]);
  // ved-font-notice: scoped color rules in ved-tailwind.css - the host's
  // global `a { color: var(--accent) }` resolves inside the editor veil
  // to the near-white surface tint (DSN visual pass).
  return (
    <div className="ved-font-notice border-t px-3 py-1.5 flex items-center gap-3 text-xs text-muted-foreground">
      {declaredNoticeUrl && (
        <a
          href={declaredNoticeUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:text-foreground"
        >
          {t("フォントのライセンスと通知")}
        </a>
      )}
      <a
        href="/fonts/bundled/FONT-NOTICES.txt"
        target="_blank"
        rel="noopener noreferrer"
        className="underline hover:text-foreground"
      >
        {t("同梱フォントの通知")}
      </a>
    </div>
  );
}

function FontSpritePreview({ entry }: { entry: FontAtlasEntry }) {
  return (
    <div
      className="shrink-0"
      style={{
        width: entry.w,
        height: ROW_HEIGHT,
        backgroundColor: "currentColor",
        WebkitMaskImage: `url(/fonts/font-chunk-${entry.ch}.avif)`,
        WebkitMaskPosition: `-${entry.x}px -${entry.y}px`,
        WebkitMaskRepeat: "no-repeat",
        maskImage: `url(/fonts/font-chunk-${entry.ch}.avif)`,
        maskPosition: `-${entry.x}px -${entry.y}px`,
        maskRepeat: "no-repeat",
        transform: `scale(${PREVIEW_SCALE})`,
        transformOrigin: "left center",
      }}
    />
  );
}

type FontRowProps = {
  atlas: FontAtlas;
  filteredFonts: string[];
  selectedFont: string | undefined;
  onFontSelect: (params: { family: string }) => void;
};

function FontRow({ index, style, atlas, filteredFonts, selectedFont, onFontSelect }: RowComponentProps<FontRowProps>) {
  const fontName = filteredFonts[index];
  const entry = atlas.fonts[fontName];
  const isSelected = fontName === selectedFont;
  const isSystemFont = SYSTEM_FONTS.has(fontName);

  return (
    <button
      type="button"
      style={style as CSSProperties}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 px-3 outline-hidden hover:bg-popover-hover",
        isSelected && "bg-popover-hover",
      )}
      onClick={() => onFontSelect({ family: fontName })}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onFontSelect({ family: fontName });
        }
      }}
      aria-label={fontName}
    >
      <div className="min-w-0 overflow-hidden">
        {isSystemFont ? (
          <span className="text-xl text-foreground/85" style={{ fontFamily: fontName }}>
            {fontName}
          </span>
        ) : (
          <FontSpritePreview entry={entry} />
        )}
      </div>
    </button>
  );
}
