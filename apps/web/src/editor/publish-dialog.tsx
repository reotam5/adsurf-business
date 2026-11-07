import { useState } from "react";
import { studio, type Workflow } from "../api";
import { toast } from "../toasts";
import { useTranslation } from "react-i18next";

// 公開・共有 dialog (DCA cash-marketplace). Extracted from editor.tsx with the sale-price
// UI added: the seller explicitly chooses 無料 or a cash JPY price (user 2026-11-04: real
// money replaces credit purchases). A legacy credit-only price is NEVER converted and never
// silently cleared: it is shown honestly and only an explicit choice changes pricing.
// Behavior contract is unchanged otherwise: flush pending edits, publish inside the same
// serialized chain, adopt the bumped server version on save.
export function PublishDialog({ workflow, onClose, onFlush, runSerialized, onSaved }: { workflow: Workflow; onClose: () => void; onFlush: () => Promise<boolean>; runSerialized: <T>(fn: () => Promise<T>) => Promise<T>; onSaved: (w: Workflow) => void }) {
  const { t } = useTranslation();
  const [visibility, setVisibility] = useState<"private" | "public">(workflow.visibility);
  const sale = workflow.sale;
  const legacyCreditPrice = workflow.priceCredits > 0 ? workflow.priceCredits : 0;
  // "keep" = no explicit pricing choice yet (only possible on a legacy credit-priced
  // workflow): saving then preserves the stored price exactly as before.
  const [saleChoice, setSaleChoice] = useState<"free" | "paid" | "keep">(
    sale?.mode === "cash" ? "paid" : sale?.mode === "free" ? "free" : legacyCreditPrice ? "keep" : "free",
  );
  const [priceText, setPriceText] = useState(sale?.mode === "cash" && sale.amountJpy ? String(sale.amountJpy) : "");
  // explicit public creator name; blank stays null (server must never fall back to the private account name)
  // API output key is creatorDisplayName (request key is displayName - verified in API v6 routes.ts)
  const [displayName, setDisplayName] = useState((workflow as Workflow & { creatorDisplayName?: string | null }).creatorDisplayName ?? "");
  const [busy, setBusy] = useState(false);
  const shareUrl = `${window.location.origin}/w/${workflow.id}`;

  const parsedPrice = /^\d+$/.test(priceText.trim()) ? Number(priceText.trim()) : null;
  const priceValid = saleChoice !== "paid" || (parsedPrice !== null && parsedPrice >= 1 && parsedPrice <= 1_000_000);

  const save = async () => {
    if (!priceValid) return;
    setBusy(true);
    try {
      // flush pending edits, then publish INSIDE the same serialized chain: an edit made while the
      // publish request is in flight queues behind it instead of racing it on a stale version
      if (!(await onFlush())) {
        toast(t("保存を完了できないため公開設定を変更できません。保存状態を確認してください。"), true);
        setBusy(false);
        return;
      }
      // priceJpy is sent ONLY on an explicit free/paid choice while publishing public;
      // "keep" (legacy credit price) and hiding (private) omit it so the server preserves
      // the stored price untouched - hiding must never silently make a workflow free.
      const priceJpy = visibility === "public" ? (saleChoice === "paid" ? parsedPrice! : saleChoice === "free" ? 0 : undefined) : undefined;
      const { workflow: w } = await runSerialized(() => studio.publishWorkflow(workflow.id, { visibility, ...(priceJpy !== undefined ? { priceJpy } : {}), displayName: displayName.trim() }));
      toast(visibility === "public" ? t("公開しました。") : t("非公開にしました。"));
      onSaved(w);
    } catch (e: any) {
      toast(e.message ?? t("公開設定を保存できませんでした"), true);
      setBusy(false);
    }
  };

  return (
    <div className="dialog-veil" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h2>{t("公開・共有")}</h2>
        {workflow.marketplace?.listingId&&workflow.marketplace.hasUnpublishedChanges&&<p role="status">{t("現在の編集内容はマーケットプレイスの公開版と異なります。更新を公開するまで公開版は変わりません。")}</p>}
        <div className="seg">
          <button className={visibility === "private" ? "active" : ""} onClick={() => setVisibility("private")}>{t("非公開")}</button>
          <button className={visibility === "public" ? "active" : ""} onClick={() => setVisibility("public")}>{t("リンクで公開")}</button>
        </div>
        {visibility === "public" && (
          <>
            <label style={{ fontSize: 12, fontWeight: 600 }}>
              {t("販売設定")}
              <div className="seg" style={{ marginTop: 6 }}>
                <button className={saleChoice === "free" ? "active" : ""} onClick={() => setSaleChoice("free")}>{t("無料")}</button>
                <button className={saleChoice === "paid" ? "active" : ""} onClick={() => setSaleChoice("paid")}>{t("有料（現金）")}</button>
                {saleChoice === "keep" && <button className="active" disabled>{t("現状を保持")}</button>}
              </div>
            </label>
            {saleChoice === "paid" && (
              <label style={{ fontSize: 12, fontWeight: 600 }}>
                {t("価格（円）")}
                <input
                  className="input"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={priceText}
                  onChange={(e) => setPriceText(e.target.value)}
                  placeholder={t("例: 980")}
                  style={{ marginTop: 6 }}
                />
              </label>
            )}
            {saleChoice === "paid" && !priceValid && (
              <p className="muted" style={{ fontSize: 11, margin: 0, color: "var(--danger, #e06060)" }}>{t("1〜1,000,000の整数（円）で入力してください。")}</p>
            )}
            <div role="status" className="muted" style={{ fontSize: 12 }}>
              {saleChoice === "paid" && priceValid && parsedPrice !== null && (
                <p>{t("購入者は{{price}}を現金で支払います。生成用クレジットでは購入できません。", { price: `¥${parsedPrice.toLocaleString("ja-JP")}` })}</p>
              )}
              {saleChoice === "free" && <p>{t("誰でもログイン後に閲覧・コピーできます。")}</p>}
              {saleChoice === "keep" && (
                <p>{t("旧クレジット価格（{{credits}}クレジット）が設定されています。現金販売には使えず、このままでは購入できません。無料または現金価格を選ぶと、旧価格はクリアされます。", { credits: legacyCreditPrice })}</p>
              )}
              {saleChoice !== "keep" && legacyCreditPrice > 0 && (
                <p>{t("保存すると旧クレジット価格（{{credits}}クレジット）はクリアされ、現金販売のみになります。", { credits: legacyCreditPrice })}</p>
              )}
            </div>
            <label style={{ fontSize: 12, fontWeight: 600 }}>
              {t("公開する作者名（任意）")}
              <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={t("未入力なら名前は公開されません")} style={{ marginTop: 6 }} maxLength={60} />
            </label>
            <div>
              <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>{t("共有リンク（未ログインにはぼかし表示{{extra}}）", { extra: saleChoice === "paid" ? t("・購入前は内容を非表示") : "" })}</div>
              <input className="input" readOnly value={shareUrl} onFocus={(e) => e.target.select()} />
            </div>
          </>
        )}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button className="btn btn-sm" onClick={onClose}>{t("閉じる")}</button>
          <button className="btn btn-sm btn-primary" onClick={save} disabled={busy || !priceValid}>{busy ? t("保存中…") : workflow.marketplace?.listingId && workflow.marketplace.hasUnpublishedChanges && visibility==="public" ? t("更新を公開") : t("保存")}</button>
        </div>
      </div>
    </div>
  );
}
