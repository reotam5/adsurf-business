import { useParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

// STAGING DRAFTS ONLY. Not legal clearance; the 文書 agent and Reo finalize before production.
// Deliberately contains no claims about tax treatment, grant timing, transferability, or contact
// methods that have not been decided yet.
const PAGES: Record<string, { title: string; body: string[] }> = {
  terms: {
    title: "利用規約（草案）",
    body: [
      "本規約は、AdSurf（以下「本サービス」）の利用条件を定めるものです。",
      "禁止事項: 著作権・肖像権を侵害するコンテンツ、有名人に似せた画像の生成、公序良俗に反する不適切な内容の生成・公開を禁止します。",
      "違反が確認された場合、運営はワークフローの非公開化、アカウントの停止を行うことがあります。",
      "生成の課金は実際の使用量に基づき確定します。失敗がサーバーで確定した生成は返却対象です。最終的な課金・返却は履歴と残高で確認できます。",
    ],
  },
  tokusho: {
    title: "特定商取引法に基づく表記（草案）",
    body: [
      "販売事業者: Reo Tamai, operating as AdSurf",
      "連絡先: adsurf.support@gmail.com",
      "販売価格: 各クレジットパック・月額プランの表示価格。",
      "支払方法: クレジットカード（Stripe）。",
      "表示価格の通貨は米ドル（USD）です。税は購入手続きで加算されます。",
    ],
  },
  privacy: {
    title: "プライバシーポリシー（草案）",
    body: [
      "本サービスは、アカウント情報（氏名・メールアドレス）、決済に必要な情報、アップロードされた素材、生成物を、サービス提供の目的で取得・利用します。",
      "決済処理はStripeに委託します。",
    ],
  },
};

export function LegalPage({pageOverride}: {pageOverride?: string} = {}) {
  const { t } = useTranslation();
  const { page } = useParams({ strict: false }) as { page: string };
  const doc = PAGES[pageOverride ?? page] ?? PAGES.terms;
  return (
    <main className="legal-body" style={{maxWidth:800,margin:"40px auto",padding:"0 24px",lineHeight:1.8}}>
      <a href="/">AdSurf</a>
      <p>Reo Tamai, operating as AdSurf<br/><a href="mailto:adsurf.support@gmail.com">adsurf.support@gmail.com</a></p>
      <h1 className="page-title">{t(doc.title)}</h1>
      {doc.body.map((p, i) => <p key={i}>{t(p)}</p>)}
      {doc === PAGES.terms && <p>{t("pack.refundPolicy")}</p>}
      <nav><a href="/terms">{t("利用規約")}</a>{" / "}<a href="/privacy">{t("プライバシーポリシー")}</a>{" / "}<a href="/tokusho">{t("特定商取引法に基づく表記")}</a></nav>
      <p className="muted" style={{ fontSize: 11 }}>{t("※ ステージング用の草案です。公開前に内容を確定します。")}</p>
    </main>
  );
}
