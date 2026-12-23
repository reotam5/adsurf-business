import type { AdminModelRow } from "../api";
import type { FreeModelTier, FreeModelsConfig, ModelIdsByPlan } from "./types";

type Translate = (key: string) => string;

/** The endpoint's plan list as a lookup by plan key. */
export function modelIdsByPlan(config: FreeModelsConfig): ModelIdsByPlan {
  return Object.fromEntries(config.plans.map((plan) => [plan.planKey, plan.modelIds]));
}

/** Order-independent identity of a model list, for change detection. */
const listSignature = (ids: string[] | undefined) => JSON.stringify([...(ids ?? [])].sort());

export function hasUnsavedChanges(draft: ModelIdsByPlan, saved: ModelIdsByPlan, planKey: string): boolean {
  return listSignature(draft[planKey]) !== listSignature(saved[planKey]);
}

/** A model list with one model added or removed. */
export function withModelToggled(ids: string[] | undefined, modelId: string, checked: boolean): string[] {
  const current = ids ?? [];
  return checked ? [...current, modelId] : current.filter((id) => id !== modelId);
}

/** Image models whose label or id matches the search box; an empty search keeps every image model. */
export function imageModelsMatching(models: AdminModelRow[], query: string): AdminModelRow[] {
  const needle = query.toLowerCase();
  return models.filter(
    (model) => model.kind === "image" && (!needle || `${model.label} ${model.id}`.toLowerCase().includes(needle)),
  );
}

/** The small status line under a model's name. */
export function modelStatusLabel(model: AdminModelRow, t: Translate): string {
  if (!model.configured) return t("val.notConfigured");
  if (!model.enabled) return t("val.disabledModel");
  if (model.maxPreview) return t("val.maxFlag");
  return t("画像");
}

/** Whether a model can be included in a tier, and whether it is reserved for Max. */
export function modelCellState(model: AdminModelRow, tier: FreeModelTier): { excluded: boolean; disabled: boolean } {
  const excluded = !!model.maxPreview && tier !== "plan_pro";
  return { excluded, disabled: !model.configured || !model.enabled || excluded };
}
