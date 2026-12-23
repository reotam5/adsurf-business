import { useTranslation } from "react-i18next";
import { type BillingCatalog } from "./api";
type Pack = BillingCatalog["packs"][number];

const PACK_LABELS: Record<string, string> = { pack_small: "SMALL", pack_medium: "MEDIUM", pack_large: "LARGE" };

export function PackCard({
  pack: p,
  baseline,
  available,
  busy,
  processing,
  onSelect,
}: {
  pack: Pack;
  baseline?: Pack;
  available: boolean;
  busy: boolean;
  processing: boolean;
  onSelect: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const { t, i18n } = useTranslation();
  const ja = i18n.language.startsWith("ja");
  const usd = p.currency === "usd" && typeof p.priceUsdCents === "number";
  const unit = usd && p.credits > 0 ? p.priceUsdCents! / 100 / p.credits : null;
  const base =
    baseline?.currency === "usd" && typeof baseline.priceUsdCents === "number" && baseline.credits > 0
      ? baseline.priceUsdCents / 100 / baseline.credits
      : null;
  const saving =
    unit !== null && base !== null && p.key !== baseline?.key ? Math.max(0, Math.floor((1 - unit / base) * 100)) : 0;
  return (
    <div className="card pack-card">
      <span className="pack-name">{PACK_LABELS[p.key] ?? t(p.nameJa)}</span>
      {saving > 0 && (
        <span
          className="val-percent pack-value-tag"
          title={ja ? "SMALLの1クレジット単価との比較" : "Per-credit saving compared with SMALL"}
        >
          {ja ? `${saving}%お得` : `${saving}% savings`}
        </span>
      )}
      <span className="pack-price">
        {usd ? `US$${(p.priceUsdCents! / 100).toFixed(2)}` : t("USD価格を取得できません")}
      </span>
      {unit !== null && (
        <span className="pack-unit-price">
          {ja ? `1クレジットあたり US$${unit.toFixed(4)}` : `US$${unit.toFixed(4)} per credit`}
        </span>
      )}
      <span className="pack-credits">{t("{{n}} クレジット", { n: p.credits.toLocaleString("ja-JP") })}</span>
      <span className="pack-kind">{t("買い切り")}</span>
      {usd && <span className="pack-kind">{t("税抜 - 適用される税は購入手続きで加算されます")}</span>}
      <button className="btn btn-primary btn-sm pack-cta" disabled={busy || !available} onClick={onSelect}>
        {processing ? t("処理中…") : available ? t("クレジットを購入") : t("購入できません")}
      </button>
      {!available && p.purchaseNote && (
        <span className="pack-kind" role="status">
          {t(p.purchaseNote)}
        </span>
      )}
    </div>
  );
}
