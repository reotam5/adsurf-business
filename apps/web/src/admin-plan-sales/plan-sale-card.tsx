import { formatUsd, PLAN_SALE_FIELDS, PLAN_TIER_LABELS, type PlanSaleInputs } from "./plan-sale-fields";
import { publishConfirmationText } from "./publish-prompt";
import type { PlanSale, PlanSaleFieldKey, PlanSaleRow } from "./types";

type PlanSaleCardProps = {
  row: PlanSaleRow;
  inputs: PlanSaleInputs;
  busy: boolean;
  onChangeField: (key: PlanSaleFieldKey, value: string) => void;
  onSaveDraft: () => void;
  onPublish: (sale: PlanSale) => void;
};

/** What customers currently buy, above the editable fields. */
function PublishedSummary({ published }: { published: PlanSale | null }) {
  if (!published) return <span>新しいUSDプランは未公開</span>;
  const terms = published.terms;
  return (
    <span>
      公開中: 月 {formatUsd(terms.monthlyPriceCents)} ・ 年 {formatUsd(terms.annualMonthlyPriceCents)}/月{" "}
      <small>v{published.version}</small>
    </span>
  );
}

/** The editable fields for one plan, and the buttons that save or publish them. */
export function PlanSaleCard({ row, inputs, busy, onChangeField, onSaveDraft, onPublish }: PlanSaleCardProps) {
  const tierLabel = PLAN_TIER_LABELS[row.planKey];
  const reviewed = row.publishing ?? row.draft;
  const confirmPublish = () => {
    if (!reviewed) return;
    if (window.confirm(publishConfirmationText(row.planKey, reviewed))) onPublish(reviewed);
  };

  return (
    <section className="card">
      <header className="sale-admin-header">
        <b>{tierLabel}</b>
        <PublishedSummary published={row.published} />
      </header>
      <div className="sale-admin-grid">
        {PLAN_SALE_FIELDS.map((field) => (
          <label key={field.key}>
            {field.label}
            <input
              className="input"
              inputMode="decimal"
              aria-label={`${tierLabel} ${field.label}`}
              value={inputs[field.key] ?? ""}
              onChange={(e) => onChangeField(field.key, e.target.value)}
            />
          </label>
        ))}
      </div>
      <div className="sale-admin-actions">
        <button className="btn" disabled={busy} onClick={onSaveDraft}>
          下書き保存
        </button>
        <button className="btn" disabled={busy || (!row.draft && !row.publishing)} onClick={confirmPublish}>
          {row.publishing ? "公開を再試行" : "公開"}
        </button>
        {row.draft && <span>下書き v{row.draft.version}</span>}
      </div>
      <p className="sale-admin-note">
        公開は新しい購入にのみ適用されます。既存の加入者の価格とクレジットは購入時の条件を保ちます。
      </p>
    </section>
  );
}
