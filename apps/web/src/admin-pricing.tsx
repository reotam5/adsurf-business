// VAL pricing lane: admin plan-pricing component CANDIDATE (apps/web).
// Insertion note for HIS: mount inside the admin page's プラン特典 section (per the VAL
// design admin mock). API client additions (studio.adminPlanOffers / adminPutPlanDraft /
// adminPublishPlanOffer) are HIS's wiring against the HUNK 6 endpoints.
// Design rules from the VAL design package: published price is READ-ONLY; the draft is
// the only editable value and carries a 下書き tag; publish is an explicit button.
// The illustrative 3480 from the design mock is NOT a default anywhere - the draft input
// starts EMPTY (or shows the existing draft), never a pre-filled new price.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

type Offer = { planKey: string; priceJpy: number; version: number; stripePriceId: string | null };
type PlanOffers = { planKey: string; published: Offer | null; draft: { id:string; priceJpy: number } | null };

const PLAN_LABELS: Record<string, string> = { plan_intro: "STARTER", plan_mid: "PRO", plan_pro: "MAX" };

export function AdminPlanPricing({
  load, saveDraft, publish,
}: {
  load: () => Promise<{ plans: PlanOffers[] }>;
  saveDraft: (planKey: string, priceJpy: number) => Promise<unknown>;
  publish: (planKey: string,offerId:string) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [plans, setPlans] = useState<PlanOffers[]>([]);
  const [draftInputs, setDraftInputs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const refresh = () => load().then((r) => {
    setPlans(r.plans);
    const inputs: Record<string, string> = {};
    for (const p of r.plans) if (p.draft) inputs[p.planKey] = String(p.draft.priceJpy);
    setDraftInputs(inputs);
  }).catch(() => setError(true));
  useEffect(() => { void refresh(); }, []);
  if (error) return <p role="alert">{t("価格情報を取得できません")}</p>;
  return (
    <div className="admin-plan-pricing">
      {plans.map((p) => {
        const input = draftInputs[p.planKey] ?? "";
        const parsed = Number(input);
        const valid = input === "" || (Number.isInteger(parsed) && parsed > 0);
        return (
          <div key={p.planKey} className="card" style={{ marginBottom: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
              <b>{PLAN_LABELS[p.planKey] ?? p.planKey}</b>
              <span>
                {t("公開中")}: ¥{(p.published?.priceJpy ?? 0).toLocaleString()}
                <small style={{ color: "var(--ap-mute)", marginLeft: 8 }}>v{p.published?.version ?? 1}</small>
              </span>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8 }}>
              <label>
                {t("下書き")} ¥
                <input
                  className="input" style={{ width: 120, marginLeft: 6 }}
                  inputMode="numeric" value={input} aria-label={`${PLAN_LABELS[p.planKey] ?? p.planKey} ${t("下書き価格")}`}
                  onChange={(e) => setDraftInputs((s) => ({ ...s, [p.planKey]: e.target.value }))}
                />
              </label>
              {p.draft && <span className="badge">{t("下書き")}</span>}
              <button type="button" className="btn" disabled={!valid || input === "" || busy !== null}
                onClick={async () => { setBusy(p.planKey); try { await saveDraft(p.planKey, parsed); await refresh(); } catch { setError(true); } finally { setBusy(null); } }}>
                {t("下書き保存")}
              </button>
              <button type="button" className="btn" disabled={!p.draft || busy !== null}
                onClick={async () => {
                  if (!window.confirm(t("公開すると新しい購入にのみ適用されます。既存の加入者の更新価格は変わりません。公開しますか?"))) return;
                  setBusy(p.planKey); try { await publish(p.planKey,p.draft!.id); await refresh(); } catch { setError(true); } finally { setBusy(null); }
                }}>
                {t("公開")}
              </button>
            </div>
            <p style={{ fontSize: 12, color: "var(--ap-mute)", marginTop: 8 }}>
              {t("公開は新しい購入にのみ適用されます。既存の加入者は購入時の価格のまま更新されます。")}
            </p>
          </div>
        );
      })}
    </div>
  );
}
