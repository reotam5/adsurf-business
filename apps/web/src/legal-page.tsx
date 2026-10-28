import { t } from "./i18n";

type LegalPageKind = "terms" | "privacy";

const pages = {
  terms: {
    title: "legal.terms.title",
    lead: "legal.terms.lead",
    sections: [
      ["legal.terms.section1.title", "legal.terms.section1.body"],
      ["legal.terms.section2.title", "legal.terms.section2.body"],
      ["legal.terms.section3.title", "legal.terms.section3.body"],
      ["legal.terms.section4.title", "legal.terms.section4.body"],
      ["legal.terms.section5.title", "legal.terms.section5.body"],
      ["legal.terms.section6.title", "legal.terms.section6.body"],
      ["legal.terms.section7.title", "legal.terms.section7.body"],
      ["legal.terms.section8.title", "legal.terms.section8.body"],
    ],
  },
  privacy: {
    title: "legal.privacy.title",
    lead: "legal.privacy.lead",
    sections: [
      ["legal.privacy.section1.title", "legal.privacy.section1.body"],
      ["legal.privacy.section2.title", "legal.privacy.section2.body"],
      ["legal.privacy.section3.title", "legal.privacy.section3.body"],
      ["legal.privacy.section4.title", "legal.privacy.section4.body"],
      ["legal.privacy.section5.title", "legal.privacy.section5.body"],
      ["legal.privacy.section6.title", "legal.privacy.section6.body"],
      ["legal.privacy.section7.title", "legal.privacy.section7.body"],
    ],
  },
} as const;

export function LegalPage({ kind }: { kind: LegalPageKind }) {
  const page = pages[kind];

  return (
    <main className="legal-page">
      <header className="legal-header">
        <a className="legal-brand" href="/" aria-label="Adsurf">
          <span className="brand-wordmark-frame"><img className="brand-wordmark-light" src="/brand-wordmark.png" alt="adsurf studio" /></span>
          <span className="brand-lockup-dark" aria-hidden="true">
            <img className="brand-mark" src="/brand-mark.png" alt="" />
            <span>{t("app.37bc0102")}<span className="brand-muted">{t("app.9a12c50f")}</span></span>
          </span>
        </a>
        <a className="legal-back" href="/">{t("legal.back")}</a>
      </header>
      <article className="legal-document">
        <p className="page-eyebrow">{t("legal.updated")}</p>
        <h1>{t(page.title)}</h1>
        <p className="legal-lead">{t(page.lead)}</p>
        {page.sections.map(([heading, body]) => (
          <section key={heading}>
            <h2>{t(heading)}</h2>
            <p>{t(body)}</p>
          </section>
        ))}
        <section className="legal-operator">
          <h2>{t("legal.operator.title")}</h2>
          <p>{t("legal.operator.name")}</p>
          <p>
            {t("legal.operator.contact")}：
            <a href="mailto:adsurf.support@gmail.com">adsurf.support@gmail.com</a>
          </p>
        </section>
        <nav className="legal-switch" aria-label={t("legal.documents") }>
          <a href="/terms">{t("app.5978cbf7")}</a>
          <a href="/privacy">{t("app.69ddd5a7")}</a>
        </nav>
      </article>
    </main>
  );
}
