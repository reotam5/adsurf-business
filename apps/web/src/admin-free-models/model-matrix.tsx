import { useTranslation } from "react-i18next";
import type { AdminModelRow } from "../api";
import { modelCellState, modelStatusLabel } from "./free-model-config";
import { FREE_MODEL_TIER_LABELS, FREE_MODEL_TIERS, type ModelIdsByPlan } from "./types";

type ModelMatrixProps = {
  models: AdminModelRow[];
  draft: ModelIdsByPlan;
  busy: string;
  onToggle: (planKey: string, modelId: string, checked: boolean) => void;
};

/** One row per image model, one checkbox column per tier. */
export function ModelMatrix({ models, draft, busy, onToggle }: ModelMatrixProps) {
  const { t } = useTranslation();
  return (
    <div className="val-model-matrix" role="region" aria-label={t("val.modelsByPlan")} tabIndex={0}>
      <table>
        <thead>
          <tr>
            <th>{t("モデル")}</th>
            {FREE_MODEL_TIERS.map((tier) => (
              <th key={tier}>{FREE_MODEL_TIER_LABELS[tier]}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {models.map((model) => (
            <tr key={model.id}>
              <td>
                <b>{model.label}</b>
                <small>{modelStatusLabel(model, t)}</small>
              </td>
              {FREE_MODEL_TIERS.map((tier) => {
                const { excluded, disabled } = modelCellState(model, tier);
                return (
                  <td key={tier}>
                    {excluded ? (
                      <span className="val-excluded" title={t("val.maxFlag")}>
                        {t("val.maxOnly")}
                      </span>
                    ) : (
                      <input
                        type="checkbox"
                        aria-label={`${model.label} ${FREE_MODEL_TIER_LABELS[tier]}`}
                        disabled={!!busy || disabled}
                        checked={(draft[tier] ?? []).includes(model.id)}
                        onChange={(e) => onToggle(tier, model.id, e.target.checked)}
                      />
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
