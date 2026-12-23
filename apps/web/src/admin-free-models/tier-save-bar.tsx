import { useTranslation } from "react-i18next";
import { FREE_MODEL_TIER_LABELS, type FreeModelTier } from "./types";

type TierSaveBarProps = {
  tier: FreeModelTier;
  status: string;
  unsaved: boolean;
  busy: string;
  onSave: () => void;
  onDiscard: () => void;
};

/** Save and discard for one tier, with that tier's own status line. */
export function TierSaveBar({ tier, status, unsaved, busy, onSave, onDiscard }: TierSaveBarProps) {
  const { t } = useTranslation();
  return (
    <div>
      <b>{FREE_MODEL_TIER_LABELS[tier]}</b>
      <span role="status">{status || (unsaved ? t("val.unsaved") : t("val.noChanges"))}</span>
      <button className="btn btn-primary" disabled={!!busy || !unsaved} onClick={onSave}>
        {busy === tier ? t("処理中…") : t("val.saveModels")}
      </button>
      <button className="btn" disabled={!!busy || !unsaved} onClick={onDiscard}>
        {t("val.discard")}
      </button>
    </div>
  );
}
