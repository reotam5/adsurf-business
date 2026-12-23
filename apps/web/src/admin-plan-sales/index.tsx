import { useEffect, useState } from "react";
import { api } from "../api";
import { EMPTY_PLAN_SALE_INPUTS, inputsFromRows, termsFromInputs, type PlanSaleInputs } from "./plan-sale-fields";
import { PlanSaleCard } from "./plan-sale-card";
import type { PlanSale, PlanSaleFieldKey, PlanSaleRow } from "./types";

/**
 * Admin screen for plan prices and monthly credits: shows each tier's published and draft
 * terms, saves edited values as a draft, and publishes a reviewed draft.
 */
export function AdminPlanSales() {
  const [rows, setRows] = useState<PlanSaleRow[]>([]);
  const [inputs, setInputs] = useState<Record<string, PlanSaleInputs>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const load = async () => {
    const response = await api<{ plans: PlanSaleRow[] }>("/api/studio/admin/plan-sales");
    setRows(response.plans);
    setInputs(inputsFromRows(response.plans));
  };

  const reload = () => void load().catch((e) => setError(e.message));

  useEffect(() => {
    reload();
  }, []);

  /** Runs one write, then reloads; validation errors and API errors land in `error`. */
  const runAction = async (planKey: string, action: () => Promise<unknown>) => {
    setBusy(planKey);
    setError("");
    try {
      await action();
      await load();
    } catch (e: any) {
      setError(e.message ?? "保存できませんでした。");
    } finally {
      setBusy("");
    }
  };

  const changeField = (planKey: string, key: PlanSaleFieldKey, value: string) =>
    setInputs((prev) => ({ ...prev, [planKey]: { ...prev[planKey], [key]: value } }));

  const saveDraft = (planKey: string) =>
    runAction(planKey, () =>
      api(`/api/studio/admin/plan-sales/${planKey}/draft`, {
        method: "PUT",
        body: JSON.stringify(termsFromInputs(inputs[planKey] ?? EMPTY_PLAN_SALE_INPUTS)),
      }),
    );

  const publish = (planKey: string, sale: PlanSale) =>
    runAction(planKey, () =>
      api(`/api/studio/admin/plan-sales/${planKey}/publish`, {
        method: "POST",
        body: JSON.stringify({ saleId: sale.id }),
      }),
    );

  return (
    <div className="admin-plan-sales">
      {error && (
        <p role="alert">
          {error}
          <button className="btn" onClick={reload}>
            再試行
          </button>
        </p>
      )}
      {rows.map((row) => (
        <PlanSaleCard
          key={row.planKey}
          row={row}
          inputs={inputs[row.planKey] ?? EMPTY_PLAN_SALE_INPUTS}
          busy={!!busy}
          onChangeField={(key, value) => changeField(row.planKey, key, value)}
          onSaveDraft={() => void saveDraft(row.planKey)}
          onPublish={(sale) => void publish(row.planKey, sale)}
        />
      ))}
    </div>
  );
}
