import { useTranslation } from "react-i18next";
import { billingFaqEntries } from "./billing-faq-copy";

/** The questions at the bottom of the billing page. */
export function BillingFaq() {
  const { t } = useTranslation();
  return (
    <section className="billing-section">
      <h2 id="billing-faq" className="section-title">
        {t("よくある質問")}
      </h2>
      <div className="faq">
        {billingFaqEntries(t).map((entry, index) => (
          <details key={index}>
            <summary>{entry.q}</summary>
            <p>{entry.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
