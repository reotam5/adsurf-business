import { useParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { LEGAL_CONTENT } from "../legal-content";

// Legal copy lives in ../legal-content. It is proposed copy for owner review, not legal advice or certification.
const TITLES = {
  terms: { ja: "利用規約", en: "Terms of Service" },
  tokusho: { ja: "特定商取引法に基づく表記", en: "Specified Commercial Transactions Act Notice" },
  privacy: { ja: "プライバシーポリシー", en: "Privacy Policy" },
} as const;

type PageKey = keyof typeof TITLES;

export function LegalPage({pageOverride}: {pageOverride?: string} = {}) {
  const { t, i18n } = useTranslation();
  const { page } = useParams({ strict: false }) as { page: string };
  const requested = pageOverride ?? page;
  const key: PageKey = requested === "tokusho" || requested === "privacy" ? requested : "terms";
  const lang: "ja" | "en" = i18n.language?.toLowerCase().startsWith("ja") ? "ja" : "en";
  return (
    <main className="legal-body" style={{maxWidth:800,margin:"40px auto",padding:"0 24px",lineHeight:1.8}}>
      <a href="/">AdSurf</a>
      <p>Reo Tamai, operating as AdSurf<br/><a href="mailto:adsurf.support@gmail.com">adsurf.support@gmail.com</a></p>
      <h1 className="page-title">{TITLES[key][lang]}</h1>
      {key === "tokusho" ? (
        <table className="legal-table" style={{width:"100%",borderCollapse:"collapse"}}>
          <tbody>
            {LEGAL_CONTENT.tokusho[lang].map(([label, value]) => (
              <tr key={label}>
                <th scope="row" style={{textAlign:"left",verticalAlign:"top",padding:"8px 12px 8px 0",whiteSpace:"nowrap"}}>{label}</th>
                <td style={{padding:"8px 0"}}>{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        LEGAL_CONTENT[key][lang].map((s) => (
          <section key={s.h}>
            <h2 style={{fontSize:18,marginTop:28}}>{s.h}</h2>
            {s.p.map((line, i) => <p key={i} style={{margin:"6px 0"}}>{line.replace(/^- /, "・")}</p>)}
          </section>
        ))
      )}
      <nav style={{marginTop:32}}><a href="/terms">{t("利用規約")}</a>{" / "}<a href="/privacy">{t("プライバシーポリシー")}</a>{" / "}<a href="/tokusho">{t("特定商取引法に基づく表記")}</a></nav>
    </main>
  );
}
