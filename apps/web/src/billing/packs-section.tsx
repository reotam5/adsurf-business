import { useTranslation } from "react-i18next";
import type { BillingBalance, BillingCatalog } from "../api";
import { PackCard } from "../pack-card";

type PacksSectionProps = {
  packs: BillingCatalog["packs"];
  balance: BillingBalance | null;
  purchasesEnabled: boolean;
  showPackPrerequisite: boolean;
  busy: string;
  onPurchase: (packKey: string, opener: HTMLElement) => void;
};

/** The credit-pack section: packs, the plan prerequisite note, and each pack's buy button. */
export function PacksSection({
  packs,
  balance,
  purchasesEnabled,
  showPackPrerequisite,
  busy,
  onPurchase,
}: PacksSectionProps) {
  const { t } = useTranslation();
  const planActive =
    !!balance?.plan?.planKey && !!balance.plan.activeUntil && Date.parse(balance.plan.activeUntil) > Date.now();
  const baseline = packs.find((pack) => pack.key === "pack_small");

  return (
    <section className="billing-section">
      <h2 className="section-title">{t("クレジットを追加")}</h2>
      <p className="billing-section-desc">{t("必要な分だけ、クレジットを追加。")}</p>
      {packs.length === 0 ? (
        <p className="billing-note" role="status">
          {t("表示できるクレジットパックはありません。")}
        </p>
      ) : (
        <>
          {showPackPrerequisite && (
            <p style={{ color: "var(--ap-mute)" }}>
              {t("プランの登録後に購入できます。")} <a href="#billing-plans">{t("プランを見る")}</a>
            </p>
          )}
          <div className="pack-grid">
            {packs.map((pack) => (
              <PackCard
                key={pack.key}
                pack={pack}
                baseline={baseline}
                available={purchasesEnabled && pack.available !== false && planActive}
                busy={!!busy}
                processing={busy === pack.key}
                onSelect={(e) => onPurchase(pack.key, e.currentTarget)}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
