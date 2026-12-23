import { kindLabel as nodeKindLabel, PALETTE_ORDER } from "../editor/node-definition";
import { AdminAccessEditor } from "../admin-access-editor";
import { AdminFreeModels } from "../admin-free-models";
import { AdminPlanSales } from "../admin-plan-sales";
import {
  api,
  StudioError,
  type AdminPayoutRow,
  type PackRefundEligibility,
  type PayoutFeeReadiness,
  type PayoutPolicyConfig,
  type PayoutStatus,
} from "../api";
import { useEffect, useState } from "react";
import {
  studio,
  type AdminIntegrationStatus,
  type AdminModelRow,
  type AdminNodeTypeRow,
  type AdminReport,
  type AdminSettingsResponse,
  type AdminUsersResponse,
} from "../api";
import { toast } from "../toasts";
import { useTranslation } from "react-i18next";
import { dateLocale } from "../i18n";
import { PLAN_LABELS } from "./billing";

type AdminTab = "plans" | "users" | "models" | "settings" | "moderation";

type UserSort =
  | "email"
  | "name"
  | "credits"
  | "creditsUsed"
  | "plan"
  | "incentiveUsdMicros"
  | "workflowCount"
  | "generationCount"
  | "storageBytes"
  | "createdAt";

const bytesLabel = (n: number, locale: string) =>
  n >= 1_000_000_000
    ? `${(n / 1_000_000_000).toFixed(1)} GB`
    : `${Math.round(n / 1_000_000).toLocaleString(locale)} MB`;

export function AdminPage() {
  const { t } = useTranslation();

  const [tab, setTab] = useState<AdminTab>("users");
  const tabs: [AdminTab, string][] = [
    ["plans", t("プラン特典")],
    ["users", t("ユーザー")],
    ["models", t("モデル")],
    ["settings", t("設定")],
    ["moderation", t("モデレーション")],
  ];
  return (
    <>
      <h1 className="page-title">{t("管理者")}</h1>
      <div className="seg" style={{ maxWidth: 520, marginBottom: 24, overflowX: "auto" }}>
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            style={{ whiteSpace: "nowrap", flexShrink: 0 }}
            className={tab === key ? "active" : ""}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "plans" && (
        <>
          <AdminFreeModels />
          <AdminPlanSales />
          <AdminPackRefunds />
          <AdminPackRefundReview />
          <AdminPayoutPanel />
        </>
      )}
      {tab === "users" && <AdminUsersTab />}
      {tab === "models" && <AdminModelsTab />}
      {tab === "settings" && <AdminSettingsTab />}
      {tab === "moderation" && <AdminModerationTab />}
    </>
  );
}

// PACK REFUNDS: owner-visible surfacing of the durable pack refund records (API: adminRefunds
// packRefunds). Record-only - no clawback while the refund policy decision is pending.
function AdminPackRefunds() {
  const { t } = useTranslation();
  const [rows, setRows] = useState<import("../api").AdminPackRefund[] | null>(null);
  useEffect(() => {
    void api("/api/studio/billing/admin/refunds")
      .then((d: any) => setRows(d?.packRefunds ?? []))
      .catch(() => setRows([]));
  }, []);
  if (!rows || rows.length === 0) return null;
  return (
    <div className="card" style={{ marginTop: 16, padding: 16 }}>
      <h2 style={{ fontSize: 16 }}>{t("クレジットパックの返金記録")}</h2>
      <p className="muted" style={{ fontSize: 13 }}>
        {t("pack.refundAdmin")}
      </p>
      {rows.map((r) => (
        <div key={r.eventId} style={{ fontSize: 13 }} className="muted">
          {new Date(r.createdAt).toLocaleString("ja-JP")} - {r.kind} - {r.currency} {(r.amountMinor / 100).toFixed(2)} -{" "}
          {t("状態")}: {r.status} - {t("ユーザー")}: {r.userId}
        </div>
      ))}
    </div>
  );
}

// BIL #10 pack refund review (3070 contract). The GET list is an ADVISORY pre-screen:
// autoRefundable means execution may ATTEMPT the audit, never that a refund is approved.
// Execution (POST) re-audits everything under the user lock against provider facts and
// runs only on an explicit admin click on one row. credits_used_unproven is a MANUAL
// REVIEW state, not a denial of the customer's rights.
const packReasonLabel = (reason: string, t: (s: string) => string): string => {
  switch (reason) {
    case "provably_unused":
      return t("未使用を確認済み");
    case "not_completed":
      return t("購入未完了");
    case "grant_not_found":
      return t("付与記録なし");
    case "grant_mismatch":
      return t("付与内容が一致しません");
    case "window_expired":
      return t("返金期間の個別確認が必要です");
    case "credits_used_unproven":
      return t("使用状況を確認できません（手動確認）");
    case "already_processing":
      return t("返金処理中");
    case "already_refunded":
      return t("返金済み");
    case "ledger_inconsistent":
      return t("台帳が一致しません（手動確認）");
    default:
      return reason;
  }
};

const attemptStatusLabel = (status: string, t: (s: string) => string): string => {
  switch (status) {
    case "applied":
      return t("返金を適用しました");
    case "merchant_pending":
      return t("決済事業者で処理中");
    case "merchant_succeeded":
      return t("決済事業者で完了・反映待ち");
    case "created":
      return t("試行を作成しました");
    case "failed":
      return t("失敗");
    default:
      return status;
  }
};

function AdminPackRefundReview() {
  const { t } = useTranslation();
  const [packs, setPacks] = useState<PackRefundEligibility[] | null>(null);
  const [err, setErr] = useState("");
  const [busyId, setBusyId] = useState("");
  const [note, setNote] = useState("");
  const load = () => {
    setErr("");
    studio
      .adminPackRefundReview()
      .then((r) => setPacks(r.packs))
      .catch((e: any) => {
        setErr(e.message);
        setPacks([]);
      });
  };
  useEffect(() => {
    load();
  }, []);
  const execute = async (sessionId: string) => {
    if (busyId || !window.confirm(t("選択した購入の全額返金を実行します。よろしいですか？"))) return;
    setBusyId(sessionId);
    setNote("");
    try {
      const r = await studio.adminExecutePackRefund(sessionId);
      setNote(`${sessionId}: ${attemptStatusLabel(r.attempt.status, t)}`);
      await load();
    } catch (e: any) {
      if (e instanceof StudioError && e.code === "pack_refund_schema_not_ready")
        setNote(t("パック返金テーブルが未適用です。"));
      else setNote(e.message ?? t("返金を実行できませんでした。"));
      await load();
    } finally {
      setBusyId("");
    }
  };
  if (err)
    return (
      <div className="empty-note">
        {t("返金レビューを開けません:")} {err}
      </div>
    );
  if (!packs || packs.length === 0) return null;
  return (
    <div className="card" style={{ marginTop: 16, padding: 16 }}>
      <h2 style={{ fontSize: 16 }}>{t("クレジットパック返金のレビュー")}</h2>
      <p className="muted" style={{ fontSize: 13 }}>
        {t("この一覧は事前の参考確認です。実行時に購入・使用状況を再監査します。購入日時は概算の場合があります。")}
      </p>
      {note && (
        <p role="status" style={{ fontSize: 13 }}>
          {note}
        </p>
      )}
      <div style={{ overflowX: "auto" }}>
        <table className="table">
          <thead>
            <tr>
              <th>{t("購入")}</th>
              <th>{t("クレジット")}</th>
              <th>{t("判定")}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {packs.map((p) => (
              <tr key={p.sessionId}>
                <td style={{ fontSize: 12 }}>
                  {p.purchasedAt ? new Date(p.purchasedAt).toLocaleString(dateLocale()) : "-"}
                  {!p.windowExact && (
                    <div className="muted" style={{ fontSize: 11 }}>
                      {t("日時は概算")}
                    </div>
                  )}
                  <div className="muted" style={{ fontSize: 11 }}>
                    {p.itemKey} / {p.sessionId.slice(0, 18)}…
                  </div>
                </td>
                <td>{p.credits.toLocaleString(dateLocale())}</td>
                <td>
                  <span className={"badge" + (p.autoRefundable ? "" : " muted")}>{packReasonLabel(p.reason, t)}</span>
                </td>
                <td>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={(!p.autoRefundable && p.reason !== "already_processing") || busyId !== ""}
                    onClick={() => execute(p.sessionId)}
                  >
                    {busyId === p.sessionId
                      ? t("処理中…")
                      : p.reason === "already_processing"
                        ? t("状態を確認")
                        : t("返金を実行")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// BIL #12 owner payout management (3070 contract). Every money-moving control is an
// explicit admin click. Honesty rules from the contract: fee null = 未確定 (never
// "free", never an estimate); ok:false from commit = outcome UNKNOWN (money may have
// moved) and is rendered as unconfirmed, never as failure or success; no bank-arrival
// claims anywhere; policy fields left unset stay unset (payout_policy_unset).
const payoutStatusLabel = (status: PayoutStatus, t: (s: string) => string): string => {
  switch (status) {
    case "pending_commit":
      return t("コミット待ち");
    case "processing":
      return t("送金処理中");
    case "unknown":
      return t("結果未確認");
    case "succeeded":
      return t("送金済み");
    case "failed":
      return t("失敗");
    case "reversed":
      return t("取消済み");
    default:
      return status;
  }
};

const usdMicros = (v: number | null, t: (s: string) => string) =>
  v === null
    ? t("未確定")
    : new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 4 }).format(
        v / 1000000,
      );

// Exact decimal-string -> integer conversion (no float math on money).
const parseUsdToMicros = (s: string): number | null => {
  const m = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(s.trim());
  if (!m) return null;
  return Number(m[1]) * 1000000 + Number((m[2] ?? "").padEnd(6, "0"));
};

const parseUsdToMinor = (s: string): number | null => {
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
};

function AdminPayoutPanel() {
  const { t } = useTranslation();
  const [policy, setPolicy] = useState<PayoutPolicyConfig | null | undefined>(undefined);
  const [rows, setRows] = useState<AdminPayoutRow[] | null>(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [busyId, setBusyId] = useState("");
  const [minUsd, setMinUsd] = useState("");
  const [feeFlatUsd, setFeeFlatUsd] = useState("");
  const [feeBps, setFeeBps] = useState("");
  const [feeCollection, setFeeCollection] = useState<"" | "platform_withheld" | "provider_deducted">("");
  const [feeMonthlyUsd, setFeeMonthlyUsd] = useState("");
  const [schedule, setSchedule] = useState<"" | "on_request" | "month_end">("");
  const [payoutTimezone, setPayoutTimezone] = useState("");
  const [policyNote, setPolicyNote] = useState("");
  const [policyBusy, setPolicyBusy] = useState(false);
  const [amountByPayout, setAmountByPayout] = useState<Record<string, string>>({});
  const [reconcileId, setReconcileId] = useState("");
  // BIL #12 fee readiness (DSN design 2026-11-15): read-only per-row HELD-state
  // itemization. Never success styling, never a payable/ready implication,
  // never derived fee amounts.
  type FeeRowState =
    { kind: "loading" } | { kind: "error"; code?: string } | { kind: "data"; data: PayoutFeeReadiness };
  const [feeRows, setFeeRows] = useState<Record<string, FeeRowState | undefined>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const load = () => {
    setErr("");
    studio
      .adminPayoutPolicy()
      .then((r) => {
        setPolicy(r.policy);
        if (r.policy) {
          setMinUsd(r.policy.minimumUsdMicros === null ? "" : String(r.policy.minimumUsdMicros / 1000000));
          setFeeFlatUsd(r.policy.feeFlatUsdMicros === null ? "" : String(r.policy.feeFlatUsdMicros / 1000000));
          setFeeBps(r.policy.feeBps === null ? "" : String(r.policy.feeBps));
          setFeeCollection(r.policy.feeCollection ?? "");
          setFeeMonthlyUsd(
            r.policy.feeMonthlyActiveUsdMicros === null || r.policy.feeMonthlyActiveUsdMicros === undefined
              ? ""
              : String(r.policy.feeMonthlyActiveUsdMicros / 1000000),
          );
          setSchedule(r.policy.schedule ?? "");
          setPayoutTimezone(r.policy.payoutTimezone ?? "");
          setPolicyNote(r.policy.note ?? "");
        }
      })
      .catch((e: any) => setErr(e.message));
    studio
      .adminPayouts()
      .then((r) => setRows(r.payouts as AdminPayoutRow[]))
      .catch(() => setRows([]));
  };
  useEffect(() => {
    load();
  }, []);
  const savePolicy = async () => {
    if (policyBusy) return;
    const minimumUsdMicros = minUsd.trim() === "" ? null : parseUsdToMicros(minUsd);
    const feeFlatUsdMicros = feeFlatUsd.trim() === "" ? null : parseUsdToMicros(feeFlatUsd);
    const bps = feeBps.trim() === "" ? null : Number(feeBps);
    const feeMonthlyActiveUsdMicros = feeMonthlyUsd.trim() === "" ? null : parseUsdToMicros(feeMonthlyUsd);
    if (minUsd.trim() !== "" && minimumUsdMicros === null) {
      setNote(t("最低出金額の形式が不正です。"));
      return;
    }

    if (feeFlatUsd.trim() !== "" && feeFlatUsdMicros === null) {
      setNote(t("手数料（定額）の形式が不正です。"));
      return;
    }

    if (bps !== null && (!Number.isSafeInteger(bps) || bps < 0 || bps > 10000)) {
      setNote(t("手数料（bps）が不正です。"));
      return;
    }

    if (feeMonthlyUsd.trim() !== "" && feeMonthlyActiveUsdMicros === null) {
      setNote(t("月額手数料の形式が不正です。"));
      return;
    }

    setPolicyBusy(true);
    setNote("");
    try {
      const r = await studio.adminSetPayoutPolicy({
        minimumUsdMicros,
        schedule: (schedule || null) as PayoutPolicyConfig["schedule"],
        feeFlatUsdMicros,
        feeBps: bps,
        feeCollection: (feeCollection || null) as PayoutPolicyConfig["feeCollection"],
        feeMonthlyActiveUsdMicros,
        payoutTimezone: payoutTimezone.trim() || null,
        note: policyNote.trim() || null,
      });
      setPolicy(r.policy);
      setNote(t("保存しました。"));
    } catch (e: any) {
      setNote(e.message ?? t("保存できませんでした。"));
    } finally {
      setPolicyBusy(false);
    }
  };
  const commit = async (p: AdminPayoutRow) => {
    if (busyId) return;
    const amountMinor = parseUsdToMinor(amountByPayout[p.id] ?? "");
    if (amountMinor === null || amountMinor <= 0) {
      setNote(t("送金額（USD）を入力してください。"));
      return;
    }

    if (!window.confirm(t("この出金を実行します。送金額と送金先を確認しましたか？"))) return;
    setBusyId(p.id);
    setNote("");
    try {
      const r = await studio.adminPayoutCommit(p.id, { amountMinor, currency: "USD" });
      // ok:false = outcome UNKNOWN: money may have moved. Never render as failure/success.
      setNote(
        r.ok
          ? `${p.id}: ${payoutStatusLabel(r.status, t)}`
          : `${p.id}: ${t("送金結果が未確定です。「状態を再確認」で確認してください。")} (${r.detail})`,
      );
      await load();
    } catch (e: any) {
      setNote(
        e instanceof StudioError && e.code === "payout_fee_unverifiable"
          ? t("送金手数料を確認できません。")
          : (e.message ?? t("コミットできませんでした。")),
      );
      await load();
    } finally {
      setBusyId("");
    }
  };
  const cancel = async (p: AdminPayoutRow) => {
    if (busyId || !window.confirm(t("この出金申請をキャンセルします。よろしいですか？"))) return;
    setBusyId(p.id);
    setNote("");
    try {
      await studio.adminPayoutCancel(p.id);
      setNote(`${p.id}: ${t("キャンセルしました。")}`);
      await load();
    } catch (e: any) {
      setNote(e.message ?? t("キャンセルできませんでした。"));
      await load();
    } finally {
      setBusyId("");
    }
  };
  const recover = async (p: AdminPayoutRow) => {
    if (busyId) return;
    setBusyId(p.id);
    setNote("");
    try {
      const r = await studio.adminPayoutRecover(p.id);
      setNote(`${p.id}: ${payoutStatusLabel(r.status, t)}${r.detail ? ` (${r.detail})` : ""}`);
      await load();
    } catch (e: any) {
      setNote(
        e instanceof StudioError && e.code === "payout_needs_admin_recommit"
          ? t("管理者の再コミットが必要です。")
          : e instanceof StudioError && e.code === "payout_replay_window_expired"
            ? t("再送可能期間を過ぎています。Stripeダッシュボードで確認してください。")
            : (e.message ?? t("状態を確認できませんでした。")),
      );
      await load();
    } finally {
      setBusyId("");
    }
  };
  const refundReconcile = async () => {
    const id = reconcileId.trim();
    if (!id || busyId) return;
    setBusyId("reconcile");
    setNote("");
    try {
      const r = await studio.adminPayoutRefundReconcile(id);
      setNote(t("診断フラグ: {{count}}件", { count: r.flagged }));
    } catch (e: any) {
      setNote(e.message ?? t("照合できませんでした。"));
    } finally {
      setBusyId("");
    }
  };
  const toggleFeeReadiness = async (p: AdminPayoutRow) => {
    if (expandedId === p.id) {
      setExpandedId(null);
      return;
    }

    setExpandedId(p.id);
    if (feeRows[p.id] !== undefined) return;
    setFeeRows((prev) => ({ ...prev, [p.id]: { kind: "loading" } }));
    try {
      const data = await studio.adminPayoutFeeReadiness(p.id);
      setFeeRows((prev) => ({ ...prev, [p.id]: { kind: "data", data } }));
    } catch (e: any) {
      setFeeRows((prev) => ({
        ...prev,
        [p.id]: { kind: "error", code: e instanceof StudioError ? e.code : undefined },
      }));
    }
  };
  // Classifier held reasons (NOT_CALCULABLE_REASONS + the per-kind HELD
  // template), each mapped; unmapped strings fall back honestly below.
  const classifierReasonText = (heldReason: string, kind: string): { primary: string; diag?: string } | null => {
    const fixed: Record<string, string> = {
      "applicability unknown": t("適用可否が未確認です（{{kind}}）。", { kind }),
      "scope dependencies unproven (held)": t("適用範囲の根拠が未確認です（{{kind}}）。", { kind }),
      "evidence not yet effective": t("根拠はまだ有効期間前です（{{kind}}）。", { kind }),
      "evidence expired": t("根拠の有効期限が切れています（{{kind}}）。", { kind }),
      "rate unknown": t("料率が未確認です（{{kind}}）。", { kind }),
      "collection unevidenced": t("徴収方法の根拠が未確認です（{{kind}}）。", { kind }),
      "recovery semantics unapproved": t("精算方法が未承認です（{{kind}}）。", { kind }),
      "unsupported basis period/scope/value": t("未対応の計算基準です（{{kind}}）。", { kind }),
      "unsupported percent basis/currency/equation/rounding": t("未対応の料率計算方式です（{{kind}}）。", { kind }),
      "fx state incoherent for USD percent": t("為替の状態が料率方式と一致しません（{{kind}}）。", { kind }),
      "unsupported flat basis/equation": t("未対応の定額計算方式です（{{kind}}）。", { kind }),
      "unsupported USD flat rounding": t("未対応の端数処理です（{{kind}}）。", { kind }),
      "fx state incoherent for USD flat": t("為替の状態が定額方式と一致しません（{{kind}}）。", { kind }),
      "unsupported non-USD flat rounding": t("未対応の外貨定額の端数処理です（{{kind}}）。", { kind }),
      "fx/conversion unevidenced": t("為替・換算の根拠が未確認です（{{kind}}）。", { kind }),
    };
    if (fixed[heldReason]) return { primary: fixed[heldReason] };
    const held = heldReason.match(/^kind (.+) is HELD this phase$/);
    if (held) return { primary: t("この種別は現段階では保留です（{{kind}}）。", { kind: held[1] }) };
    return null;
  };
  const feeReasonText = (reason: string): { primary: string; diag?: string } => {
    const fixed: Record<string, string> = {
      "stored route snapshot absent/unreadable": t("保存された送金経路の情報を読み取れません。"),
      "fee registry schema not installed": t("手数料レジストリのスキーマが未導入です。"),
      "no fee obligation set for this exact route scope": t("この経路条件に一致する手数料義務が設定されていません。"),
      "obligation scope mismatch": t("手数料義務の適用範囲が経路と一致しません。"),
      "obligation scope dependencies unproven": t("手数料義務の適用根拠が未確認です。"),
      "obligation evidence not yet effective": t("手数料義務の根拠はまだ有効期間前です。"),
      "obligation evidence expired": t("手数料義務の根拠の有効期限が切れています。"),
      "no prepared fee quote for this payout": t("この出金の準備済み手数料見積もりはありません。"),
      "latest prepared quote expired (audit only); next admission prepares a new attempt":
        t("最新の見積もりは期限切れです（記録のみ）。"),
      "payout minimum unset": t("最低出金額が未設定です。"),
      "payout schedule unset": t("出金スケジュールが未設定です。"),
      "payout fee policy unset": t("送金手数料の設定が未設定です。"),
      "monthly active-account fee unset": t("月額手数料が未設定です。"),
      "month-end automatic payout run disabled (STUDIO_PAYOUT_MONTH_END_AUTO unset)": t(
        "月末の自動出金が無効です（STUDIO_PAYOUT_MONTH_END_AUTO 未設定）。",
      ),
      "month-end run schema not installed": t("月末出金ランのスキーマが未導入です。"),
      "admission gate not wired in payout composition": t("送金ゲートが出金構成に配線されていません。"),
    };
    if (fixed[reason]) return { primary: fixed[reason] };
    const missingRun = reason.match(/^month-end payout run missing for month (.+)$/);
    if (missingRun)
      return { primary: t("月末出金が実行されていない月があります（{{month}}）。", { month: missingRun[1] }) };
    const missing = reason.match(/^missing fee component: (.+)$/);
    if (missing) return { primary: t("手数料コンポーネントがありません（{{kind}}）。", { kind: missing[1] }) };
    const scope = reason.match(/^component scope mismatch: (.+)$/);
    if (scope) return { primary: t("コンポーネントの適用範囲が経路と一致しません（{{kind}}）。", { kind: scope[1] }) };
    const comp = reason.match(/^([^:]+): (.+)$/);
    if (comp) {
      const mapped = classifierReasonText(comp[2], comp[1]);
      if (mapped) return mapped;
      return { primary: t("手数料の根拠が未確認です（{{kind}}）。", { kind: comp[1] }), diag: reason };
    }

    return { primary: t("手数料の根拠が未確認です。"), diag: reason };
  };
  const renderFeeReadiness = (p: AdminPayoutRow) => {
    const st = feeRows[p.id];
    if (!st || st.kind === "loading") return <span className="muted">{t("読み込み中…")}</span>;
    if (st.kind === "error")
      return (
        <span className="muted">
          {st.code === "payout_not_found" ? t("出金が見つかりません。") : t("確認できませんでした。")}
        </span>
      );
    const d = st.data;
    return (
      <div style={{ fontSize: 12, maxWidth: 720 }}>
        <span className="badge muted">
          {d.verdict === "HELD" ? t("保留（手数料未確認）") : t("受理が必要（未確認）")}
        </span>
        {d.verdict === "ADMISSION_REQUIRED" && (
          <div className="muted">
            {t(
              "分類上ブロックする理由は見つかりませんでした。手数料の受理は送金時にまだ必要で、手数料・支払いの準備は確認されていません。",
            )}
          </div>
        )}
        <div className="muted" style={{ marginTop: 4 }}>
          {d.routeError
            ? t("保存された送金経路の情報を読み取れません。")
            : d.route &&
              t("経路: {{lane}} / {{country}} / {{currency}} / {{mode}}", {
                lane: d.route.lane,
                country: d.route.destinationCountry,
                currency: d.route.currency,
                mode: d.route.livemode ? t("本番") : t("テスト"),
              })}
        </div>
        <div className="muted">
          {t("最低出金額")}: {usdMicros(d.policy?.minimumUsdMicros ?? null, t)} / {t("スケジュール")}:{" "}
          {d.policy?.schedule ?? t("未設定")} / {t("月の境界")}: {d.policy?.payoutTimezone ?? t("未設定")}
        </div>
        <div className="muted">
          {d.policy?.feeConfigured
            ? t("送金手数料（設定額・1回あたり）: {{flat}} + {{pct}}%", {
                flat: usdMicros(d.policy.feeFlatUsdMicros, t),
                pct: String((d.policy.feeBps ?? 0) / 100),
              })
            : t("送金手数料: 未設定。")}
        </div>
        <div className="muted">
          {d.policy?.monthlyConfigured
            ? t("月額手数料（設定額）: {{amount}}（出金のある月）", {
                amount: usdMicros(d.policy.feeMonthlyActiveUsdMicros, t),
              })
            : t("月額手数料: 未設定。")}
        </div>
        <div className="muted">
          {d.execution.sendingFeeGate === "wired" ? t("送金ゲート: 配線済み") : t("送金ゲート: 未配線")}
        </div>
        {d.reasons.length > 0 && (
          <ul style={{ margin: "4px 0", paddingLeft: 18 }}>
            {d.reasons.map((r, i) => {
              const m = feeReasonText(r);
              return (
                <li key={i}>
                  {m.primary}
                  {m.diag && (
                    <div className="muted" style={{ fontSize: 11 }}>
                      <code>{m.diag}</code> {t("（診断）")}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {d.components.length > 0 && (
          <div className="muted" style={{ marginTop: 4 }}>
            {d.components.map((c) => (
              <div key={c.kind}>
                {c.kind}:{" "}
                {!c.present
                  ? t("未設定")
                  : c.heldReason
                    ? (classifierReasonText(c.heldReason, c.kind)?.primary ??
                      t("手数料の根拠が未確認です（{{kind}}）。", { kind: c.kind }))
                    : t("分類上の保留理由なし")}
                {c.present && (c.effectiveFrom || c.effectiveTo) && (
                  <span>
                    {" "}
                    - {t("有効期間")}: {c.effectiveFrom ? new Date(c.effectiveFrom).toLocaleString(dateLocale()) : "-"}{" "}
                    〜 {c.effectiveTo ? new Date(c.effectiveTo).toLocaleString(dateLocale()) : t("無期限")}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
        {d.recordedQuoteCount > 0 && (
          <div className="muted" style={{ marginTop: 4 }}>
            {d.recordedQuotes.map((q) => (
              <div key={q.prepId}>
                {new Date(q.createdAt).toLocaleString(dateLocale())} -{" "}
                {q.expiryInFuture
                  ? t("記録上の期限: {{until}}", { until: new Date(q.expiresAt).toLocaleString(dateLocale()) })
                  : t("期限切れ（記録のみ）")}
              </div>
            ))}
            {d.recordedQuoteCount > d.recordedQuotes.length && (
              <div>{t("記録 {{count}} 件", { count: d.recordedQuoteCount })}</div>
            )}
            <div>{t("記録のみ。受理・確認は行われていません。")}</div>
          </div>
        )}
      </div>
    );
  };
  if (err)
    return (
      <div className="empty-note">
        {t("出金管理を開けません:")} {err}
      </div>
    );
  return (
    <div className="card" style={{ marginTop: 16, padding: 16 }}>
      <h2 style={{ fontSize: 16 }}>{t("クリエイター出金")}</h2>
      <section style={{ marginBottom: 16 }}>
        <h3 style={{ fontSize: 14, margin: "0 0 4px" }}>{t("出金ポリシー")}</h3>
        {policy === undefined ? (
          <p className="muted">{t("読み込み中…")}</p>
        ) : (
          <>
            {policy === null && (
              <p className="muted" style={{ fontSize: 13 }}>
                {t(
                  "最低出金額は未設定です。追加の最低額はありません。実際の送金手数料は未確認のため、送金は利用できません。",
                )}
              </p>
            )}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 13 }}>
              <label>
                {t("最低出金額（USD・任意）")}{" "}
                <input
                  className="input"
                  style={{ width: 110 }}
                  value={minUsd}
                  onChange={(e) => setMinUsd(e.target.value)}
                  placeholder={t("追加の最低額なし")}
                />
              </label>
              <label>
                {t("手数料・定額（USD）")}{" "}
                <input
                  className="input"
                  style={{ width: 100 }}
                  value={feeFlatUsd}
                  onChange={(e) => setFeeFlatUsd(e.target.value)}
                />
              </label>
              <label>
                {t("手数料・bps")}{" "}
                <input
                  className="input"
                  style={{ width: 80 }}
                  value={feeBps}
                  onChange={(e) => setFeeBps(e.target.value)}
                />
              </label>
              <label>
                {t("手数料の徴収方法")}{" "}
                <select
                  className="input"
                  value={feeCollection}
                  onChange={(e) => setFeeCollection(e.target.value as any)}
                >
                  <option value="">{t("未設定")}</option>
                  <option value="platform_withheld">platform_withheld</option>
                  <option value="provider_deducted">provider_deducted</option>
                </select>
              </label>
              <label>
                {t("月額手数料（出金のある月・USD）")}{" "}
                <input
                  className="input"
                  style={{ width: 100 }}
                  value={feeMonthlyUsd}
                  onChange={(e) => setFeeMonthlyUsd(e.target.value)}
                />
              </label>
              <label>
                {t("出金スケジュール")}{" "}
                <select className="input" value={schedule} onChange={(e) => setSchedule(e.target.value as any)}>
                  <option value="">{t("未設定")}</option>
                  <option value="on_request">on_request</option>
                  <option value="month_end">month_end</option>
                </select>
              </label>
              <label>
                {t("出金月の境界（IANAタイムゾーン）")}{" "}
                <input
                  className="input"
                  style={{ width: 170 }}
                  value={payoutTimezone}
                  onChange={(e) => setPayoutTimezone(e.target.value)}
                  placeholder="America/Vancouver"
                />
              </label>
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center" }}>
              <input
                className="input"
                style={{ flex: 1 }}
                value={policyNote}
                onChange={(e) => setPolicyNote(e.target.value)}
                placeholder={t("備考（設定根拠など）")}
                aria-label={t("備考")}
              />
              <button type="button" className="btn" disabled={policyBusy} onClick={savePolicy}>
                {policyBusy ? t("保存") + "…" : t("保存")}
              </button>
            </div>
            <p className="muted" style={{ fontSize: 12 }}>
              {t(
                "空欄の項目は未設定のまま保存されます。最低出金額を空欄にしても追加の最低額はかかりません（0を設定した意味にはなりません）。",
              )}
            </p>
            <p className="muted" style={{ fontSize: 12 }}>
              {t(
                "手数料の3項目（定額・bps・徴収方法）はすべて設定するか、すべて未設定にしてください。月額手数料は独立して設定できます。",
              )}
            </p>
            <p className="muted" style={{ fontSize: 12 }}>
              {t(
                "この手数料はAdSurfがクリエイターの出金から差し引く独自の料金です。Stripeの実際の費用の確認・一致を意味しません。",
              )}
            </p>
            <p className="muted" style={{ fontSize: 12 }}>
              {t(
                "手数料の設定を保存しても、実際の送金手数料が確認されるわけではなく、送金が有効になるわけでもありません。",
              )}
            </p>
          </>
        )}
      </section>
      {note && (
        <p role="status" style={{ fontSize: 13 }}>
          {note}
        </p>
      )}
      <section>
        <h3 style={{ fontSize: 14, margin: "0 0 4px" }}>{t("出金一覧")}</h3>
        {!rows ? (
          <p className="muted">{t("読み込み中…")}</p>
        ) : rows.length === 0 ? (
          <p className="muted">{t("出金はまだありません。")}</p>
        ) : (
          <>
            <div style={{ overflowX: "auto" }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>{t("出金")}</th>
                    <th>{t("クリエイター")}</th>
                    <th>{t("状態")}</th>
                    <th>{t("金額")}</th>
                    <th>{t("手数料")}</th>
                    <th>{t("操作")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.id}>
                      <td style={{ fontSize: 11 }}>
                        {p.id.slice(0, 8)}…
                        <div className="muted">{new Date(p.created_at).toLocaleString(dateLocale())}</div>
                        {(p.failure_code || p.failure_detail) && (
                          <div className="muted" style={{ maxWidth: 220 }}>
                            {p.failure_code}
                            {p.failure_detail ? `: ${p.failure_detail}` : ""}
                          </div>
                        )}
                      </td>
                      <td style={{ fontSize: 11 }}>{p.creator_id.slice(0, 8)}…</td>
                      <td>
                        <span className={"badge" + (p.status === "succeeded" ? "" : " muted")}>
                          {payoutStatusLabel(p.status, t)}
                        </span>
                      </td>
                      <td style={{ fontSize: 12 }}>
                        {usdMicros(p.gross_usd_micros, t)}
                        {p.transfer_amount_minor !== null && (
                          <div className="muted">
                            {t("送金")}: {(p.transfer_amount_minor / 100).toFixed(2)} {p.transfer_currency ?? ""}
                          </div>
                        )}
                      </td>
                      <td style={{ fontSize: 12 }}>
                        {usdMicros(p.sending_fee_usd_micros, t)}
                        {p.net_usd_micros !== null && (
                          <div className="muted">
                            {t("差引後")}: {usdMicros(p.net_usd_micros, t)}
                          </div>
                        )}
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        {p.status === "pending_commit" && (
                          <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                            <input
                              className="input"
                              style={{ width: 90 }}
                              placeholder="USD"
                              value={amountByPayout[p.id] ?? ""}
                              onChange={(e) => setAmountByPayout((prev) => ({ ...prev, [p.id]: e.target.value }))}
                              aria-label={t("送金額（USD）")}
                            />
                            <button
                              type="button"
                              className="btn btn-sm btn-accent"
                              disabled={busyId !== ""}
                              onClick={() => commit(p)}
                            >
                              {t("送金を実行")}
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={busyId !== ""}
                              onClick={() => cancel(p)}
                            >
                              {t("キャンセル")}
                            </button>
                          </span>
                        )}
                        {(p.status === "processing" || p.status === "unknown" || p.status === "succeeded") && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busyId !== ""}
                            onClick={() => recover(p)}
                          >
                            {t("状態を再確認")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => toggleFeeReadiness(p)}
                          aria-expanded={expandedId === p.id}
                        >
                          {t("手数料の状況")}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {expandedId && rows.find((r) => r.id === expandedId) && (
              <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid rgba(128,128,128,.25)", fontSize: 12 }}>
                <div className="muted" style={{ marginBottom: 4 }}>
                  {expandedId.slice(0, 8)}… ・{" "}
                  {new Date(rows.find((r) => r.id === expandedId)!.created_at).toLocaleString(dateLocale())}
                </div>
                {renderFeeReadiness(rows.find((r) => r.id === expandedId)!)}
              </div>
            )}
          </>
        )}
      </section>
      <section style={{ marginTop: 12 }}>
        <h3 style={{ fontSize: 14, margin: "0 0 4px" }}>{t("返金義務の照合（診断）")}</h3>
        <p className="muted" style={{ fontSize: 12 }}>
          {t("診断のみです。残高・出金・債務は変更されません。")}
        </p>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            className="input"
            style={{ flex: 1 }}
            value={reconcileId}
            onChange={(e) => setReconcileId(e.target.value)}
            placeholder={t("クリエイターID")}
            aria-label={t("クリエイターID")}
          />
          <button
            type="button"
            className="btn"
            disabled={busyId !== "" || !reconcileId.trim()}
            onClick={refundReconcile}
          >
            {t("照合を実行")}
          </button>
        </div>
      </section>
    </div>
  );
}

function AdminUsersTab() {
  const { t } = useTranslation();
  const [editUser, setEditUser] = useState<import("../api").AdminUserRow | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [qInput, setQInput] = useState("");
  const [q, setQ] = useState("");
  const [plan, setPlan] = useState("all");
  const [sort, setSort] = useState<UserSort>("createdAt");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AdminUsersResponse | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const id = setTimeout(() => {
      setQ(qInput);
      setPage(1);
    }, 300);
    return () => clearTimeout(id);
  }, [qInput]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    studio
      .adminUsers({ q, plan, sort, direction, page, pageSize: 25 })
      .then((r) => {
        if (!cancelled) {
          setData(r);
          setError("");
        }
      })
      .catch((e: any) => {
        if (!cancelled) {
          setError(e.message);
          setData(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [q, plan, sort, direction, page, refresh]);

  const toggleSort = (field: UserSort) => {
    if (sort === field) setDirection((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSort(field);
      setDirection("asc");
    }

    setPage(1);
  };
  const SortTh = ({ label, field }: { label: string; field: UserSort }) => (
    <th style={{ cursor: "pointer", whiteSpace: "nowrap" }} onClick={() => toggleSort(field)}>
      {label} {sort === field ? direction === "asc" ? "▲" : "▼" : <span className="muted">▲▼</span>}
    </th>
  );

  if (error)
    return (
      <div className="empty-note">
        {t("ユーザー一覧を開けません:")} {error}
      </div>
    );
  const users = data?.users ?? [];
  const totalPages = data?.totalPages ?? 1;
  return (
    <>
      {editUser && (
        <AdminAccessEditor
          user={editUser}
          onClose={() => setEditUser(null)}
          onSaved={() => {
            setEditUser(null);
            setRefresh((x) => x + 1);
          }}
        />
      )}
      <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
        <input
          className="input"
          style={{ maxWidth: 280 }}
          aria-label={t("名前・メールで検索")}
          placeholder={t("名前・メールで検索")}
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
        />
        <select
          className="input"
          style={{ maxWidth: 180 }}
          aria-label={t("プラン")}
          value={plan}
          onChange={(e) => {
            setPlan(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">
            {t("プラン")}: {t("すべて")}
          </option>
          <option value="none">{t("なし")}</option>
          <option value="plan_intro">{PLAN_LABELS.plan_intro}</option>
          <option value="plan_mid">{PLAN_LABELS.plan_mid}</option>
          <option value="plan_pro">{PLAN_LABELS.plan_pro}</option>
        </select>
        {data && (
          <span className="muted" style={{ marginLeft: "auto", alignSelf: "center" }}>
            {t("{{total}} ユーザー", { total: data.total })}
          </span>
        )}
      </div>
      {loading && !data ? (
        <p className="muted">{t("読み込み中…")}</p>
      ) : users.length === 0 ? (
        <div className="empty-note">{t("ユーザーが見つかりません。")}</div>
      ) : (
        <>
          <div style={{ overflowX: "auto", maxWidth: "100%" }} role="region" aria-label={t("ユーザー")}>
            <table className="table">
              <thead>
                <tr>
                  <SortTh label={t("メール")} field="email" />
                  <SortTh label={t("名前")} field="name" />
                  <SortTh label={t("クレジット残高")} field="credits" />
                  <SortTh label={t("使用クレジット")} field="creditsUsed" />
                  <SortTh label={t("プラン")} field="plan" />
                  <SortTh label={t("確定済みクリエイター報酬（USD）")} field="incentiveUsdMicros" />
                  <SortTh label={t("ワークフロー")} field="workflowCount" />
                  <SortTh label={t("生成数")} field="generationCount" />
                  <SortTh label={t("ストレージ")} field="storageBytes" />
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <button type="button" className="btn btn-sm" onClick={() => setEditUser(u)}>
                        {u.email}
                      </button>
                    </td>
                    <td>{u.name}</td>
                    <td>{u.credits.toLocaleString(dateLocale())}</td>
                    <td>{u.creditsUsed.toLocaleString(dateLocale())}</td>
                    <td>
                      <span className="badge">{u.planKey ? (PLAN_LABELS[u.planKey] ?? t("不明")) : t("なし")}</span>
                    </td>
                    <td>
                      {new Intl.NumberFormat(undefined, {
                        style: "currency",
                        currency: "USD",
                        maximumFractionDigits: 4,
                      }).format(u.incentiveUsdMicros / 1000000)}
                    </td>
                    <td>{u.workflowCount}</td>
                    <td>{u.generationCount}</td>
                    <td>{bytesLabel(u.storageBytes, dateLocale())}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12 }}>
            <button className="btn btn-sm" disabled={loading || page <= 1} onClick={() => setPage((p) => p - 1)}>
              {t("前へ")}
            </button>
            <span className="muted">
              {page} / {totalPages}
            </span>
            <button
              className="btn btn-sm"
              disabled={loading || page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              {t("次へ")}
            </button>
          </div>
        </>
      )}
    </>
  );
}

function AdminModelsTab() {
  const { t } = useTranslation();
  const [models, setModels] = useState<AdminModelRow[] | null>(null);
  const [nodeTypes, setNodeTypes] = useState<AdminNodeTypeRow[]>([]);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("all");
  const [state, setState] = useState("all");
  const [busyId, setBusyId] = useState("");

  useEffect(() => {
    Promise.all([studio.adminModels(), studio.adminNodeTypes()])
      .then(([r, n]) => {
        setModels(r.models);
        setNodeTypes(n.nodeTypes);
        setError("");
      })
      .catch((e: any) => {
        setError(e.message);
        setModels([]);
      });
  }, []);

  const kindLabel = (k: string) =>
    k === "image"
      ? t("画像")
      : k === "video"
        ? t("動画")
        : k === "voice"
          ? t("音声")
          : k === "sfx"
            ? t("効果音")
            : k === "bgm"
              ? t("BGM")
              : k === "text" || k === "llm"
                ? t("テキスト")
                : k;

  const setEnabled = async (m: AdminModelRow, enabled: boolean) => {
    if (busyId || m.enabled === enabled) return;
    setBusyId(m.id);
    try {
      const r = await studio.adminSetModelEnabled(m.id, enabled);
      setModels((prev) => (prev ? prev.map((x) => (x.id === m.id ? r.model : x)) : prev));
    } catch (e: any) {
      toast(e.message, true);
    } finally {
      setBusyId("");
    }
  };

  const setNodeEnabled = async (row: AdminNodeTypeRow, enabled: boolean) => {
    if (busyId || row.enabled === enabled) return;
    setBusyId(`node:${row.kind}`);
    try {
      const r = await studio.adminSetNodeTypeEnabled(row.kind, enabled);
      setNodeTypes((prev) => prev.map((x) => (x.kind === row.kind ? r.nodeType : x)));
    } catch (e: any) {
      toast(e.message, true);
    } finally {
      setBusyId("");
    }
  };
  const utilities = PALETTE_ORDER.flatMap((kind) => nodeTypes.filter((row) => row.kind === kind));
  const filteredUtilities = utilities.filter(
    (row) =>
      (!q || `${nodeKindLabel(row.kind)} ${row.kind}`.toLowerCase().includes(q.toLowerCase())) &&
      (kind === "all" || kind === row.kind) &&
      (state === "all" || (state === "disabled" && !row.enabled)),
  );
  const setFlags = async (m: AdminModelRow, flags: { maxPreview?: boolean; freeImageEligible?: boolean }) => {
    if (busyId) return;
    setBusyId(m.id);
    try {
      const r = await studio.adminSetModelValueFlags(m.id, flags);
      setModels((prev) => prev?.map((x) => (x.id === m.id ? r.model : x)) ?? null);
    } catch (e: any) {
      toast(e.message, true);
    } finally {
      setBusyId("");
    }
  };
  if (error)
    return (
      <div className="empty-note">
        {t("モデル一覧を開けません:")} {error}
      </div>
    );
  if (models === null) return <p className="muted">{t("読み込み中…")}</p>;

  const kinds = Array.from(new Set([...models.map((m) => m.kind), ...utilities.map((row) => row.kind)]));
  const filtered = models.filter((m) => {
    if (q && !`${m.label} ${m.id}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (kind !== "all" && m.kind !== kind) return false;
    if (state === "disabled") return !m.enabled;
    if (state !== "all" && m.readiness !== state) return false;
    return true;
  });
  const groupNames = Array.from(
    new Set([...filtered.map((m) => m.maker ?? ""), ...(filteredUtilities.length ? [""] : [])]),
  );
  return (
    <>
      <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
        <input
          className="input"
          style={{ maxWidth: 280 }}
          aria-label={t("モデル名で検索")}
          placeholder={t("モデル名で検索")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select
          className="input"
          style={{ maxWidth: 160 }}
          aria-label={t("種類")}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="all">
            {t("種類")}: {t("すべて")}
          </option>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {nodeTypes.some((row) => row.kind === k) ? nodeKindLabel(k) : kindLabel(k)}
            </option>
          ))}
        </select>
        <select
          className="input"
          style={{ maxWidth: 160 }}
          aria-label={t("状態")}
          value={state}
          onChange={(e) => setState(e.target.value)}
        >
          <option value="all">
            {t("状態")}: {t("すべて")}
          </option>
          <option value="configured_unverified">{t("設定済み")}</option>
          <option value="not_configured">{t("未設定")}</option>
          <option value="disabled">{t("無効")}</option>
        </select>
      </div>
      {groupNames.length === 0 ? (
        <div className="empty-note">{t("モデルが見つかりません。")}</div>
      ) : (
        groupNames.map((maker) => (
          <section key={maker || "-"} style={{ marginBottom: 20 }}>
            <h3 style={{ margin: "0 0 8px" }}>{maker || t("その他")}</h3>
            {filtered
              .filter((m) => (m.maker ?? "") === maker)
              .map((m) => (
                <div
                  key={m.id}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 12,
                    border: "1px solid var(--line)",
                    borderRadius: 10,
                    background: "var(--paper)",
                    padding: "10px 14px",
                    marginBottom: -1,
                  }}
                >
                  <span style={{ fontWeight: 600 }}>{m.label}</span>
                  <span className="badge">{kindLabel(m.kind)}</span>
                  <span className="badge">{m.readiness === "configured_unverified" ? t("設定済み") : t("未設定")}</span>
                  {m.readinessNote && (
                    <span className="muted" style={{ fontSize: 12 }}>
                      {m.readinessNote}
                    </span>
                  )}
                  <label className="val-admin-toggle">
                    <input
                      type="checkbox"
                      checked={m.maxPreview === true}
                      disabled={busyId === m.id}
                      onChange={(e) => void setFlags(m, { maxPreview: e.target.checked })}
                    />
                    {t("val.maxFlag")}
                  </label>
                  <span className="seg" style={{ marginLeft: "auto", minWidth: 140 }}>
                    <button
                      type="button"
                      className={m.enabled ? "active" : ""}
                      disabled={busyId === m.id}
                      onClick={() => setEnabled(m, true)}
                    >
                      {t("有効")}
                    </button>
                    <button
                      type="button"
                      className={!m.enabled ? "active" : ""}
                      disabled={busyId === m.id}
                      onClick={() => setEnabled(m, false)}
                    >
                      {t("無効")}
                    </button>
                  </span>
                </div>
              ))}
            {!maker &&
              filteredUtilities.map((row) => (
                <div
                  key={`node:${row.kind}`}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 12,
                    border: "1px solid var(--line)",
                    borderRadius: 10,
                    background: "var(--paper)",
                    padding: "10px 14px",
                    marginBottom: -1,
                  }}
                >
                  <span style={{ fontWeight: 600 }}>{nodeKindLabel(row.kind)}</span>
                  <span className="badge">{nodeKindLabel(row.kind)}</span>
                  <span
                    className="seg"
                    role="group"
                    aria-label={nodeKindLabel(row.kind)}
                    style={{ marginLeft: "auto", minWidth: 140 }}
                  >
                    <button
                      type="button"
                      aria-pressed={row.enabled}
                      className={row.enabled ? "active" : ""}
                      disabled={!!busyId}
                      onClick={() => void setNodeEnabled(row, true)}
                    >
                      {t("有効")}
                    </button>
                    <button
                      type="button"
                      aria-pressed={!row.enabled}
                      className={!row.enabled ? "active" : ""}
                      disabled={!!busyId}
                      onClick={() => void setNodeEnabled(row, false)}
                    >
                      {t("無効")}
                    </button>
                  </span>
                </div>
              ))}
          </section>
        ))
      )}
    </>
  );
}

function AdminSettingsTab() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<AdminSettingsResponse | null>(null);
  const [error, setError] = useState("");
  const [percent, setPercent] = useState("");
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveNote, setSaveNote] = useState("");
  const [email, setEmail] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [addNote, setAddNote] = useState("");
  const [meEmail, setMeEmail] = useState("");
  const [exploreBusy, setExploreBusy] = useState(false);
  const [exploreNote, setExploreNote] = useState("");

  useEffect(() => {
    studio
      .adminSettings()
      .then((r) => {
        setSettings(r);
        setPercent(String(r.usageRewardPercent));
        setError("");
      })
      .catch((e: any) => {
        setError(e.message);
      });
    studio
      .me()
      .then((m) => setMeEmail(m.user?.email ?? ""))
      .catch(() => {});
  }, []);

  const save = async () => {
    const value = Number(percent);
    if (saveBusy || !Number.isFinite(value) || value < 0 || value > 100) return;
    setSaveBusy(true);
    setSaveNote("");
    try {
      const r = await studio.adminSetUsageRewardPercent(value);
      setSettings(r);
      setPercent(String(r.usageRewardPercent));
      setSaveNote(t("保存しました。"));
    } catch (e: any) {
      setSaveNote(e.message);
    } finally {
      setSaveBusy(false);
    }
  };

  const toggleExplore = async () => {
    if (exploreBusy || !settings) return;
    setExploreBusy(true);
    setExploreNote("");
    try {
      const r = await studio.adminSetExploreEnabled(!settings.exploreEnabled);
      setSettings(r);
      setExploreNote(t("保存しました。"));
    } catch (e: any) {
      setExploreNote(e.message);
    } finally {
      setExploreBusy(false);
    }
  };

  const add = async () => {
    const v = email.trim();
    if (!v || addBusy) return;
    setAddBusy(true);
    setAddNote("");
    try {
      const r = await studio.adminAddAdmin(v);
      if (r.alreadyAdmin) setAddNote(t("既に管理者です。"));
      else {
        setSettings((prev) => (prev ? { ...prev, admins: [...prev.admins, r.admin] } : prev));
        setEmail("");
      }
    } catch (e: any) {
      setAddNote(e.message);
    } finally {
      setAddBusy(false);
    }
  };

  if (error)
    return (
      <div className="empty-note">
        {t("設定を開けません:")} {error}
      </div>
    );
  if (!settings) return <p className="muted">{t("読み込み中…")}</p>;
  return (
    <>
      <AdminIntegrationsCard />
      <section
        style={{
          border: "1px solid var(--line)",
          borderRadius: 12,
          background: "var(--paper)",
          padding: 20,
          maxWidth: 640,
          marginBottom: 24,
        }}
      >
        <h3 style={{ margin: "0 0 4px" }}>{t("クリエイター報酬")}</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          {t("他のユーザーが公開ワークフローで消費したクレジットに対して、作者に付与する報酬の割合です。")}
        </p>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            className="input"
            style={{ width: 90 }}
            type="number"
            min={0}
            max={100}
            step={0.01}
            value={percent}
            onChange={(e) => {
              setPercent(e.target.value);
              setSaveNote("");
            }}
          />
          <span>%</span>
          <button className="btn" disabled={saveBusy} onClick={save}>
            {saveBusy ? t("保存") + "…" : t("保存")}
          </button>
        </div>
        {saveNote && <p role="status">{saveNote}</p>}
        <p className="muted" style={{ marginBottom: 0 }}>
          {t("変更は保存後の報酬計算から適用されます。過去の報酬は変わりません。")}
        </p>
      </section>
      <section
        style={{
          border: "1px solid var(--line)",
          borderRadius: 12,
          background: "var(--paper)",
          padding: 20,
          maxWidth: 640,
          marginBottom: 24,
        }}
      >
        <h3 style={{ margin: "0 0 4px" }}>{t("みんなのワークフロー (Explore)")}</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          {t("アプリのナビゲーションにExploreタブを表示するかどうかを切り替えます。")}
        </p>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button className="btn" disabled={exploreBusy} onClick={toggleExplore}>
            {exploreBusy ? t("保存") + "…" : settings.exploreEnabled ? t("非表示にする") : t("表示する")}
          </button>
          <span className="muted">{settings.exploreEnabled ? t("現在: 表示中") : t("現在: 非表示")}</span>
        </div>
        {exploreNote && <p role="status">{exploreNote}</p>}
      </section>
      <section
        style={{
          border: "1px solid var(--line)",
          borderRadius: 12,
          background: "var(--paper)",
          padding: 20,
          maxWidth: 640,
        }}
      >
        <h3 style={{ margin: "0 0 4px" }}>{t("管理者")}</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          {t("管理者はこのページのすべての管理機能にアクセスできます。")}
        </p>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            className="input"
            aria-label={t("メールアドレス")}
            placeholder={t("メールアドレス")}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setAddNote("");
            }}
          />
          <button className="btn" style={{ whiteSpace: "nowrap" }} disabled={addBusy || !email.trim()} onClick={add}>
            {t("追加")}
          </button>
        </div>
        {addNote && <p role="status">{addNote}</p>}
        <div style={{ marginTop: 12 }}>
          {settings.admins.map((a) => (
            <div
              key={a.id}
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                padding: "8px 0",
                borderTop: "1px solid var(--line)",
              }}
            >
              <span>{a.email}</span>
              {a.name && <span className="muted">{a.name}</span>}
              {meEmail && a.email.toLowerCase() === meEmail.toLowerCase() && (
                <span className="badge">{t("あなた")}</span>
              )}
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

// TRK #58: analytics/ad destination keys. Values are write-only: the server returns
// masked status only, tokens are never sent back to the browser. An unset destination
// is fully inert (no scripts, no events).
function AdminIntegrationsCard() {
  const { t } = useTranslation();
  const [rows, setRows] = useState<AdminIntegrationStatus[] | null>(null);
  const [error, setError] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");

  const load = () =>
    studio
      .adminIntegrations()
      .then((r) => {
        setRows(r.integrations);
        setError("");
      })
      .catch((e: any) => {
        setError(e.message);
        setRows([]);
      });
  useEffect(() => {
    load();
  }, []);

  const save = async (name: string) => {
    const value = (values[name] ?? "").trim();
    if (!value || busy) return;
    setBusy(name);
    setNotes((prev) => ({ ...prev, [name]: "" }));
    try {
      await studio.adminSetIntegration(name, value);
      setValues((prev) => ({ ...prev, [name]: "" }));
      setNotes((prev) => ({ ...prev, [name]: t("保存しました。") }));
      await load();
    } catch (e: any) {
      setNotes((prev) => ({ ...prev, [name]: e.message }));
    } finally {
      setBusy("");
    }
  };
  const clear = async (name: string) => {
    if (busy) return;
    setBusy(name);
    setNotes((prev) => ({ ...prev, [name]: "" }));
    try {
      await studio.adminClearIntegration(name);
      setNotes((prev) => ({ ...prev, [name]: t("削除しました。") }));
      await load();
    } catch (e: any) {
      setNotes((prev) => ({ ...prev, [name]: e.message }));
    } finally {
      setBusy("");
    }
  };

  if (error)
    return (
      <div className="empty-note">
        {t("連携設定を開けません:")} {error}
      </div>
    );
  if (!rows) return <p className="muted">{t("読み込み中…")}</p>;
  return (
    <section
      style={{
        border: "1px solid var(--line)",
        borderRadius: 12,
        background: "var(--paper)",
        padding: 20,
        maxWidth: 640,
        marginBottom: 24,
      }}
    >
      <h3 style={{ margin: "0 0 4px" }}>{t("広告・アナリティクス連携")}</h3>
      <p className="muted" style={{ marginTop: 0 }}>
        {t(
          "Google Analytics・Microsoft Clarity・Meta・TikTok・Google AdsのIDを設定すると計測とコンバージョン送信が有効になります。未設定の連携は完全に無効のままです。値は保存後は表示されません。",
        )}
      </p>
      {rows.map((row) => (
        <div key={row.name} style={{ padding: "12px 0", borderTop: "1px solid var(--line)" }}>
          <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
            <strong style={{ fontSize: 14 }}>{t(row.label)}</strong>
            {row.configured ? (
              <span className="badge">
                {t("設定済み")}
                {row.maskedSuffix ? ` …${row.maskedSuffix}` : ""}
                {row.source === "environment" ? ` (${t("環境変数")})` : ""}
              </span>
            ) : (
              <span className="muted" style={{ fontSize: 13 }}>
                {t("未設定")}
              </span>
            )}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <input
              className="input"
              style={{ flex: 1, minWidth: 0 }}
              aria-label={row.label}
              placeholder={row.configured ? t("新しい値を入力して上書き") : t("値を入力")}
              value={values[row.name] ?? ""}
              onChange={(e) => {
                setValues((prev) => ({ ...prev, [row.name]: e.target.value }));
                setNotes((prev) => ({ ...prev, [row.name]: "" }));
              }}
            />
            <button
              className="btn"
              style={{ whiteSpace: "nowrap" }}
              disabled={busy === row.name || !(values[row.name] ?? "").trim()}
              onClick={() => void save(row.name)}
            >
              {t("保存")}
            </button>
            {row.configured && row.source !== "environment" && (
              <button
                className="btn"
                style={{ whiteSpace: "nowrap" }}
                disabled={busy === row.name}
                onClick={() => void clear(row.name)}
              >
                {t("クリア")}
              </button>
            )}
          </div>
          {notes[row.name] && (
            <p role="status" style={{ marginBottom: 0 }}>
              {notes[row.name]}
            </p>
          )}
        </div>
      ))}
    </section>
  );
}

function AdminModerationTab() {
  const { t } = useTranslation();
  const [reports, setReports] = useState<AdminReport[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () =>
    studio
      .adminReports()
      .then((r) => {
        setReports(r.reports);
        setError("");
      })
      .catch((e) => {
        setError(e.message);
        setReports([]);
      });
  useEffect(() => {
    load();
  }, []);

  const unpublish = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await studio.adminUnpublish(id);
      toast(t("非公開にしました。"));
      await load();
    } catch (e: any) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };
  const suspend = async (userId?: string | null) => {
    if (!userId || busy) return;
    const reason = window.prompt(t("停止理由を入力してください"));
    if (!reason) return;
    setBusy(true);
    try {
      await studio.adminSuspend(userId, reason);
      toast(t("アカウントを停止しました。"));
      await load();
    } catch (e: any) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };

  if (error)
    return (
      <div className="empty-note">
        {t("運営画面を開けません:")} {error}
      </div>
    );

  return (
    <>
      <h2 className="page-title">{t("運営・通報対応")}</h2>
      <p className="page-sub">{t("通報されたワークフローの確認、非公開化、アカウント停止を行います。")}</p>
      {reports === null ? (
        <p className="muted">{t("読み込み中…")}</p>
      ) : reports.length === 0 ? (
        <div className="empty-note">{t("未対応の通報はありません。")}</div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>{t("ワークフロー")}</th>
              <th>{t("理由")}</th>
              <th>{t("通報日時")}</th>
              <th>{t("状態")}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {reports.map((r) => (
              <tr key={r.id}>
                <td>{r.workflowName ?? r.workflowId}</td>
                <td style={{ maxWidth: 260 }}>{r.reason}</td>
                <td>{new Date(r.createdAt).toLocaleString(dateLocale())}</td>
                <td>
                  <span className="badge">{r.status}</span>
                  <div className="muted">
                    {r.workflowStatus === "active"
                      ? t("公開対象")
                      : r.workflowStatus === "suspended"
                        ? t("非公開化済み")
                        : r.workflowStatus == null
                          ? t("元のワークフローなし")
                          : t("状態を確認できません")}
                  </div>
                  {r.ownerSuspended === true && <div className="muted">{t("作者は停止済み")}</div>}
                </td>
                <td style={{ whiteSpace: "nowrap" }}>
                  <button
                    className="btn btn-sm"
                    disabled={busy || r.workflowStatus !== "active"}
                    onClick={() => unpublish(r.workflowId)}
                  >
                    {t("非公開化")}
                  </button>{" "}
                  <button
                    className="btn btn-sm btn-accent"
                    disabled={busy || !r.ownerId || r.ownerSuspended !== false}
                    onClick={() => suspend(r.ownerId)}
                  >
                    {t("作者を停止")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
