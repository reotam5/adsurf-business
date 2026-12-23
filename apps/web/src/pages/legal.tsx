import { useParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import { billing, type PublicBillingOffers } from "../api";
import { LEGAL_CONTENT } from "../legal-content";
import "../public-offers.css";

// Legal copy lives in ../legal-content. It is proposed copy for owner review, not legal advice or certification.
const TITLES = {
  terms: { ja: "利用規約", en: "Terms of Service" },
  tokusho: { ja: "特定商取引法に基づく表記", en: "Specified Commercial Transactions Act Notice" },
  privacy: { ja: "プライバシーポリシー", en: "Privacy Policy" },
} as const;

type PageKey = keyof typeof TITLES;

const formatUsd = (minor: number) => `US$${(minor / 100).toFixed(2).replace(/\.00$/, "")}`;

function tokushoPriceLines(offers: PublicBillingOffers | null, lang: "ja" | "en") {
  if (!offers) return null;
  const plans = offers.plans.filter(
    (plan) =>
      plan.published &&
      plan.monthlyChargeMinor !== null &&
      plan.annualChargeMinor !== null &&
      plan.annualMonthlyEquivalentMinor !== null,
  );
  return {
    plans: plans.map((plan) =>
      lang === "ja"
        ? `${plan.name}: 月額 ${formatUsd(plan.monthlyChargeMinor!)}、年額 ${formatUsd(plan.annualChargeMinor!)} を一括請求（月換算 ${formatUsd(plan.annualMonthlyEquivalentMinor!)}）`
        : `${plan.name}: ${formatUsd(plan.monthlyChargeMinor!)}/month; ${formatUsd(plan.annualChargeMinor!)}/year billed upfront (${formatUsd(plan.annualMonthlyEquivalentMinor!)}/month)`,
    ),
    packs: offers.packs.map((pack) =>
      lang === "ja"
        ? `追加 ${pack.credits}クレジット: ${formatUsd(pack.priceMinor)}`
        : `${pack.credits} credit pack: ${formatUsd(pack.priceMinor)}`,
    ),
    tax:
      lang === "ja"
        ? "表示価格は米ドル・税別で、税は購入時に加算されます。"
        : "Prices are in USD before tax; applicable tax is added at purchase.",
  };
}

export function LegalPage({ pageOverride }: { pageOverride?: string } = {}) {
  const { t, i18n } = useTranslation();
  const { page } = useParams({ strict: false }) as { page: string };
  const requested = pageOverride ?? page;
  const key: PageKey = requested === "tokusho" || requested === "privacy" ? requested : "terms";
  const lang: "ja" | "en" = i18n.language?.toLowerCase().startsWith("ja") ? "ja" : "en";
  const [offers, setOffers] = useState<PublicBillingOffers | null>(null);
  const [offersState, setOffersState] = useState<"loading" | "ready" | "error">("loading");
  const [offerAttempt, setOfferAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setOffers(null);
    setOffersState("loading");
    if (key !== "tokusho")
      return () => {
        alive = false;
      };
    void billing
      .publicOffers()
      .then((result) => {
        if (alive) {
          setOffers(result);
          setOffersState("ready");
        }
      })
      .catch(() => {
        if (alive) {
          setOffers(null);
          setOffersState("error");
        }
      });
    return () => {
      alive = false;
    };
  }, [key, offerAttempt]);
  const publicPrices = tokushoPriceLines(offers, lang);
  const unavailablePrices =
    offersState === "loading"
      ? lang === "ja"
        ? "公開料金を読み込み中です。"
        : "Loading current published prices…"
      : offersState === "error"
        ? lang === "ja"
          ? "料金を確認できません。"
          : "Current prices could not be verified."
        : lang === "ja"
          ? "現在、公開中のプランはありません。"
          : "No plans are currently published.";
  return (
    <main className="legal-body" style={{ maxWidth: 800, margin: "40px auto", padding: "0 24px", lineHeight: 1.8 }}>
      <a href="/">AdSurf</a>
      <p>
        Reo Tamai, operating as AdSurf
        <br />
        <a href="mailto:adsurf.support@gmail.com">adsurf.support@gmail.com</a>
      </p>
      <h1 className="page-title">{TITLES[key][lang]}</h1>
      {key === "tokusho" ? (
        <table className="legal-table" style={{ width: "100%", borderCollapse: "collapse" }}>
          <tbody>
            {LEGAL_CONTENT.tokusho[lang].map(([label, value]) => (
              <tr key={label}>
                <th
                  scope="row"
                  style={{ textAlign: "left", verticalAlign: "top", padding: "8px 12px 8px 0", whiteSpace: "nowrap" }}
                >
                  {label}
                </th>
                <td style={{ padding: "8px 0" }}>
                  {label === "販売価格" || label === "Prices" ? (
                    <div className="legal-public-prices" aria-busy={offersState === "loading"}>
                      {[0, 1, 2].map((index) => (
                        <div className="legal-public-plan" key={index}>
                          {publicPrices?.plans[index] ??
                            (index === 0 ? (
                              <>
                                <p role="status">{unavailablePrices}</p>
                                {offersState !== "loading" && (
                                  <button
                                    type="button"
                                    className="btn"
                                    onClick={() => setOfferAttempt((value) => value + 1)}
                                  >
                                    {lang === "ja" ? "もう一度読み込む" : "Try again"}
                                  </button>
                                )}
                              </>
                            ) : offersState === "loading" ? (
                              <i className="public-price-placeholder" aria-hidden="true" />
                            ) : null)}
                        </div>
                      ))}
                      {[0, 1, 2].map((index) => (
                        <div className="legal-public-pack" key={index}>
                          {publicPrices?.packs[index] ??
                            (offersState === "loading" ? (
                              <i className="public-price-placeholder" aria-hidden="true" />
                            ) : null)}
                        </div>
                      ))}
                      <div className="legal-public-tax">
                        {publicPrices?.tax ??
                          (offersState === "loading" ? (
                            <i className="public-price-placeholder" aria-hidden="true" />
                          ) : null)}
                      </div>
                    </div>
                  ) : (
                    value
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        LEGAL_CONTENT[key][lang].map((s) => (
          <section key={s.h}>
            <h2 style={{ fontSize: 18, marginTop: 28 }}>{s.h}</h2>
            {s.p.map((line, i) => (
              <p key={i} style={{ margin: "6px 0" }}>
                {line.replace(/^- /, "・")}
              </p>
            ))}
          </section>
        ))
      )}
      <nav style={{ marginTop: 32 }}>
        <a href="/terms">{t("利用規約")}</a>
        {" / "}
        <a href="/privacy">{t("プライバシーポリシー")}</a>
        {" / "}
        <a href="/tokusho">{t("特定商取引法に基づく表記")}</a>
      </nav>
    </main>
  );
}
