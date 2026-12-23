import { useEffect, useState } from "react";
import { api, type AdminModelRow } from "../api";
import { hasUnsavedChanges, modelIdsByPlan, withModelToggled } from "./free-model-config";
import type { FreeModelsConfig, ModelIdsByPlan, SaveStatusByPlan } from "./types";

type Translate = (key: string) => string;

/** Loads the free-image-model config, and owns the draft, the save status and the writes. */
export function useFreeModels(t: Translate) {
  const [models, setModels] = useState<AdminModelRow[]>([]);
  const [saved, setSaved] = useState<ModelIdsByPlan>({});
  const [draft, setDraft] = useState<ModelIdsByPlan>({});
  const [status, setStatus] = useState<SaveStatusByPlan>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([
      api<{ models: AdminModelRow[] }>("/api/studio/admin/models"),
      api<FreeModelsConfig>("/api/studio/admin/free-image-models"),
    ])
      .then(([modelsResponse, config]) => {
        if (!alive) return;
        const values = modelIdsByPlan(config);
        setModels(modelsResponse.models);
        setSaved(values);
        setDraft(values);
        setLoaded(true);
      })
      .catch(() => {
        if (alive) setError(t("val.modelsLoadError"));
      });
    return () => {
      alive = false;
    };
  }, [t]);

  const setTierStatus = (planKey: string, value: string) => setStatus((s) => ({ ...s, [planKey]: value }));

  const toggleModel = (planKey: string, modelId: string, checked: boolean) => {
    setDraft((s) => ({ ...s, [planKey]: withModelToggled(s[planKey], modelId, checked) }));
    setTierStatus(planKey, "");
  };

  const saveTier = async (planKey: string) => {
    setBusy(planKey);
    setTierStatus(planKey, "");
    try {
      const result = await api<{ planKey: string; modelIds: string[] }>(
        `/api/studio/admin/free-image-models/${planKey}`,
        { method: "PUT", body: JSON.stringify({ modelIds: draft[planKey] ?? [] }) },
      );
      setSaved((s) => ({ ...s, [planKey]: result.modelIds }));
      setDraft((s) => ({ ...s, [planKey]: result.modelIds }));
      setTierStatus(planKey, t("val.savedLive"));
    } catch {
      setTierStatus(planKey, t("val.saveError"));
    } finally {
      setBusy("");
    }
  };

  const discardTier = (planKey: string) => {
    setDraft((s) => ({ ...s, [planKey]: saved[planKey] ?? [] }));
    setTierStatus(planKey, "");
  };

  const tierHasUnsavedChanges = (planKey: string) => hasUnsavedChanges(draft, saved, planKey);

  return {
    models,
    draft,
    status,
    busy,
    error,
    loaded,
    toggleModel,
    saveTier,
    discardTier,
    tierHasUnsavedChanges,
  };
}
