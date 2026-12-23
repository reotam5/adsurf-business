import { useEffect, useState } from "react";
import { billing, studio, type CreatorEarnings, type Workflow } from "../api";
import { toast } from "../toasts";
import { useTranslation } from "react-i18next";
import { VeilDialog } from "./veil-dialog";

// 公開・共有 dialog (2026-11-07 rework, user phonemsg-01M6VXN3SADCKPF2GR6HDZXHG5):
// - no author-name field: public attribution is always the account name, server-side
// - share link is read-only + copyable; plain 共有リンク label; 非公開/公開 labels
// - optional usage rewards use the existing Stripe Connect readiness flow
//   (user-approved policy lives server-side in node-billing/creator-rewards.ts)
// Behavior contract preserved: flush pending edits, publish inside the serialized
// chain, adopt the bumped server version on save.
type Reward = "none" | "get";

type EarningsState = "loading" | "unknown" | "unregistered" | "incomplete" | "registered";

// Same derivation as the account page: stored flags never stand in for live status.
const deriveEarningsState = (c: CreatorEarnings["creator"]): Exclude<EarningsState, "loading"> => {
  if (!c.connectAccountExists) return "unregistered";
  if (c.connectStatusLive === false) return "unknown";
  return c.connectDetailsSubmitted && !c.connectRequirementsDue && !c.connectRestricted && c.connectPayoutsEnabled
    ? "registered"
    : "incomplete";
};

export function PublishDialog({
  workflow,
  onClose,
  onFlush,
  runSerialized,
  onSaved,
}: {
  workflow: Workflow;
  onClose: () => void;
  onFlush: () => Promise<boolean>;
  runSerialized: <T>(fn: () => Promise<T>) => Promise<T>;
  onSaved: (w: Workflow) => void;
}) {
  const { t } = useTranslation();
  const [visibility, setVisibility] = useState<"private" | "public">(workflow.visibility);
  const [reward, setReward] = useState<Reward>(workflow.usageReward === true ? "get" : "none");
  const [busy, setBusy] = useState(false);
  const [connectBusy, setConnectBusy] = useState(false);
  const [earningsState, setEarningsState] = useState<EarningsState | null>(null);
  const shareUrl = `${window.location.origin}/w/${workflow.shareId ?? workflow.id}`;

  const loadEarnings = async () => {
    setEarningsState("loading");
    try {
      const { creator } = await billing.creatorEarnings();
      setEarningsState(deriveEarningsState(creator));
    } catch {
      setEarningsState("unknown");
    }
  };
  useEffect(() => {
    if (visibility === "public" && reward === "get" && earningsState === null) void loadEarnings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibility, reward]);

  const startConnect = async () => {
    if (connectBusy) return;
    setConnectBusy(true);
    try {
      const { connect } = await billing.creatorConnectLink();
      if (connect?.onboardingUrl) {
        window.location.href = connect.onboardingUrl;
        return;
      }

      toast(t("口座登録を開始できませんでした。"), true);
    } catch (e: any) {
      toast(e.message ?? t("Stripe Connectの開始に失敗しました"), true);
    } finally {
      setConnectBusy(false);
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast(t("コピーしました"));
    } catch {
      toast(t("リンクをコピーできませんでした。アドレスを直接選択してコピーしてください。"), true);
    }
  };

  const canSave = visibility === "private" || reward === "none" || (reward === "get" && earningsState === "registered");

  const save = async () => {
    if (!canSave || busy) return;
    setBusy(true);
    try {
      // flush pending edits, then publish INSIDE the same serialized chain (unchanged contract)
      if (!(await onFlush())) {
        toast(t("保存を完了できないため公開設定を変更できません。保存状態を確認してください。"), true);
        setBusy(false);
        return;
      }

      const usageReward = visibility === "public" ? reward === "get" : undefined;
      const { workflow: w } = await runSerialized(() =>
        studio.publishWorkflow(workflow.id, { visibility, ...(usageReward !== undefined ? { usageReward } : {}) }),
      );
      toast(visibility === "public" ? t("公開しました。") : t("非公開にしました。"));
      onSaved(w);
    } catch (e: any) {
      toast(e.message ?? t("公開設定を保存できませんでした"), true);
      setBusy(false);
    }
  };

  return (
    <VeilDialog label={t("公開・共有")} onClose={onClose}>
      <h2>{t("公開・共有")}</h2>
      {workflow.marketplace?.listingId && workflow.marketplace.hasUnpublishedChanges && (
        <p role="status">
          {t("現在の編集内容はマーケットプレイスの公開版と異なります。更新を公開するまで公開版は変わりません。")}
        </p>
      )}
      <div className="seg">
        <button className={visibility === "private" ? "active" : ""} onClick={() => setVisibility("private")}>
          {t("非公開")}
        </button>
        <button className={visibility === "public" ? "active" : ""} onClick={() => setVisibility("public")}>
          {t("公開")}
        </button>
      </div>
      {visibility === "public" && (
        <>
          <div>
            <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>
              {t("共有リンク")}
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <input className="input" readOnly value={shareUrl} onFocus={(e) => e.target.select()} />
              <button
                type="button"
                className="btn btn-sm"
                style={{ flex: "none", whiteSpace: "nowrap" }}
                onClick={() => void copyLink()}
                disabled={busy}
              >
                {t("コピー")}
              </button>
            </div>
          </div>
          <label style={{ fontSize: 12, fontWeight: 600 }}>
            {t("報酬")}
            <div className="seg" style={{ marginTop: 6 }}>
              <button className={reward === "none" ? "active" : ""} onClick={() => setReward("none")}>
                {t("報酬なし")}
              </button>
              <button className={reward === "get" ? "active" : ""} onClick={() => setReward("get")}>
                {t("報酬を貰う")}
              </button>
            </div>
          </label>
          {reward === "get" && earningsState !== "registered" && (
            <div role="status" className="muted" style={{ fontSize: 12 }}>
              {earningsState === "loading" || earningsState === null ? (
                <p>{t("報酬の受け取り状態を確認しています。")}</p>
              ) : earningsState === "unknown" ? (
                <p>
                  {t("報酬の受け取り状態を確認できませんでした。")}{" "}
                  <button type="button" className="btn btn-sm" onClick={() => void loadEarnings()}>
                    {t("再読み込み")}
                  </button>
                </p>
              ) : (
                <p>
                  {earningsState === "unregistered"
                    ? t("報酬を受け取るにはStripeとの連携が必要です。")
                    : t("Stripeとの連携が完了していません。連携を完了すると報酬を受け取れます。")}{" "}
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void startConnect()}
                    disabled={connectBusy}
                  >
                    {connectBusy ? t("保存中…") : t("Stripeと連携する")}
                  </button>
                </p>
              )}
            </div>
          )}
          {reward === "get" && earningsState === "registered" && (
            <p className="muted">
              {t("他のユーザーがこのワークフローを利用すると、消費された分の一部があなたの報酬になります。")}
            </p>
          )}
        </>
      )}
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <button className="btn btn-sm" onClick={onClose}>
          {t("閉じる")}
        </button>
        <button className="btn btn-sm btn-primary" onClick={save} disabled={busy || !canSave}>
          {busy
            ? t("保存中…")
            : workflow.marketplace?.listingId && workflow.marketplace.hasUnpublishedChanges && visibility === "public"
              ? t("更新を公開")
              : t("保存")}
        </button>
      </div>
    </VeilDialog>
  );
}
