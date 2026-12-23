import { useState } from "react";
import { useTranslation } from "react-i18next";
import { imageModelsMatching } from "./free-model-config";
import { ModelMatrix } from "./model-matrix";
import { TierSaveBar } from "./tier-save-bar";
import { FREE_MODEL_TIERS } from "./types";
import { useFreeModels } from "./use-free-models";

/** Admin screen for which image models each plan gets for free. */
export function AdminFreeModels() {
  const { t } = useTranslation();
  const { models, draft, status, busy, error, loaded, toggleModel, saveTier, discardTier, tierHasUnsavedChanges } =
    useFreeModels(t);
  const [query, setQuery] = useState("");
  const visibleModels = imageModelsMatching(models, query);

  return (
    <section className="val-model-admin">
      <header>
        <h2>{t("val.modelsByPlan")}</h2>
        <p>{t("val.adminModelHelp")}</p>
      </header>
      {error ? (
        <p role="alert">{error}</p>
      ) : !loaded ? (
        <p role="status">{t("読み込み中…")}</p>
      ) : (
        <>
          <input
            className="input"
            aria-label={t("val.findModel")}
            placeholder={t("val.findModel")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <ModelMatrix
            models={visibleModels}
            draft={draft}
            busy={busy}
            onToggle={(planKey, modelId, checked) => toggleModel(planKey, modelId, checked)}
          />
          <p className="val-model-admin-note">{t("val.adminSaveHelp")}</p>
          <div className="val-tier-saves">
            {FREE_MODEL_TIERS.map((tier) => (
              <TierSaveBar
                key={tier}
                tier={tier}
                status={status[tier] ?? ""}
                unsaved={tierHasUnsavedChanges(tier)}
                busy={busy}
                onSave={() => void saveTier(tier)}
                onDiscard={() => discardTier(tier)}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
