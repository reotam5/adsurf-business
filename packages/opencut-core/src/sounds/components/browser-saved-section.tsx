// browser-saved-section.tsx - the explicit review section for sounds saved
// in this browser's IndexedDB BEFORE account-scoped favorites existed
// (issue #5 parity review direction: retain local data unchanged, never
// auto-import, never guess the owning account). Shown only while an account
// session is attached; the section names the current account and imports
// only on the user's explicit action, valid catalog items only, through the
// idempotent account add. Local rows are never mutated or deleted here.
import { useTranslation } from "react-i18next";
import { useEffect } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { FavouriteIcon } from "@hugeicons/core-free-icons";
import { Button } from "../../components/ui/button.js";
import { useSoundsStore } from "../sounds-store.js";
import { starterSoundById } from "../starter-catalog.js";
import { planLocalSavedSoundsImport } from "../../services/storage/saved-sounds-migration.js";

export function BrowserSavedSoundsSection() {
  const { t } = useTranslation();
  const {
    savedSoundsBackend,
    savedSoundsAccountLabel,
    savedSounds,
    browserSavedSounds,
    browserSavedDismissed,
    isImportingBrowserSaved,
    loadBrowserSavedSounds,
    dismissBrowserSavedSounds,
    importBrowserSavedSounds,
  } = useSoundsStore();

  useEffect(() => {
    loadBrowserSavedSounds();
  }, [loadBrowserSavedSounds]);

  if (savedSoundsBackend !== "account") return null;
  if (!browserSavedSounds || browserSavedSounds.length === 0) return null;
  if (browserSavedDismissed) return null;

  const plan = planLocalSavedSoundsImport({
    localSounds: browserSavedSounds,
    accountSounds: savedSounds,
    isCatalogId: (soundId) => starterSoundById(soundId) !== undefined,
  });
  if (plan.candidates.length === 0 && plan.invalid.length === 0) return null;

  return (
    <div className="border-border flex w-full min-w-0 max-w-full flex-col gap-2 rounded-md border p-3">
      <p className="break-words text-sm font-medium">{t("このブラウザーに保存済み（アカウント不明）")}</p>
      <p className="text-muted-foreground break-words text-xs">
        {t(
          "これらはアカウント保存に対応する前に、このブラウザーに保存されたサウンドです。インポートするまで、どのアカウントにも関連付けられません。",
        )}
      </p>
      <div className="flex flex-col gap-1">
        {[...plan.candidates, ...plan.alreadyImported, ...plan.invalid].map((sound) => (
          <div key={sound.id} className="flex min-w-0 flex-col items-start gap-1 text-sm">
            <span className="min-w-0 break-words">{sound.name}</span>
            <span className="text-muted-foreground break-words text-xs">
              {plan.invalid.includes(sound)
                ? t("カタログにありません")
                : plan.alreadyImported.includes(sound)
                  ? t("このアカウントに保存済み")
                  : t("インポートできます")}
            </span>
          </div>
        ))}
      </div>
      <div className="flex min-w-0 flex-col items-stretch gap-2">
        {plan.candidates.length > 0 && (
          <Button
            variant="outline"
            size="sm"
            className="h-auto min-w-0 justify-start whitespace-normal py-2 text-left"
            disabled={isImportingBrowserSaved}
            onClick={() => void importBrowserSavedSounds()}
          >
            <HugeiconsIcon icon={FavouriteIcon} className="size-4 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {t("{{count}}件のサウンドをこのアカウントにインポート", { count: plan.candidates.length })}
              {savedSoundsAccountLabel ? ` (${savedSoundsAccountLabel})` : ""}
            </span>
          </Button>
        )}
        <Button variant="text" size="sm" onClick={dismissBrowserSavedSounds}>
          {t("後で")}
        </Button>
      </div>
    </div>
  );
}
