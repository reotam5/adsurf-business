import type { BillingCatalog } from "../api";
import { useTranslation } from "react-i18next";
import { pendingChangeMessage, planLabel } from "./billing-plan-change-copy";
import { planParen } from "./billing-notes";

const smallButton = { padding: "4px 10px", fontSize: 13 };

type CurrentPlanNoteProps = {
  currentPlanKey: string;
  currentInterval: "month" | "year" | null;
  planChangesEnabled: boolean;
  planChangeUnavailable: BillingCatalog["planChangeUnavailable"];
  pendingChange: BillingCatalog["planChangePending"];
  pendingDate: string | null;
  busy: boolean;
  settling: boolean;
  settleUnknown: boolean;
  onChangeInterval: () => void;
  onRetrySettle: () => void;
};

/**
 * The line under the plan heading that names the current plan and carries the cadence
 * control. State comes ONLY from the server-declared contract - never inferred from a single
 * null:
 * - planChangesEnabled + interval: active control targeting the other interval.
 * - planChangeUnavailable "no_subscription": verified absence of a stored paid subscription
 *   id (e.g. granted plan) - neutral fact, no error, no control.
 * - "binding_unverified": a subscription id IS stored but unreadable - possible paid account,
 *   fail-closed disabled control with billing-state copy.
 * - "disabled"/undeclared: capability rollout/ops state - silent fail-closed.
 * - planChangesEnabled but interval null is NOT a normal state: it fails closed VISIBLY
 *   (disabled control + reason), never silently suppressed and never inferred as a grant.
 */
export function CurrentPlanNote({
  currentPlanKey,
  currentInterval,
  planChangesEnabled,
  planChangeUnavailable,
  pendingChange,
  pendingDate,
  busy,
  settling,
  settleUnknown,
  onChangeInterval,
  onRetrySettle,
}: CurrentPlanNoteProps) {
  const { t, i18n } = useTranslation();
  const name = planLabel(currentPlanKey);
  const cadence = planParen(t(currentInterval === "year" ? "年払い" : "月払い"), i18n.language);

  if (pendingChange) {
    return (
      <p className="billing-note">
        {t("現在のプラン")}: {name}
        {cadence}{" "}
        <button type="button" className="btn" style={smallButton} disabled>
          {t("支払い間隔の変更")}
        </button>{" "}
        {pendingChangeMessage({ pendingChange, currentPlanKey, pendingDate, t })}
      </p>
    );
  }

  if (planChangesEnabled && currentInterval !== null) {
    return (
      <p className="billing-note">
        {t("現在のプラン")}: {name}
        {cadence}{" "}
        <button
          type="button"
          className="btn"
          style={{ ...smallButton, cursor: "pointer" }}
          disabled={!!busy || settling}
          onClick={onChangeInterval}
        >
          {t("支払い間隔の変更")}
        </button>{" "}
        {settling &&
          (settleUnknown ? (
            <>
              {t("変更の状態を確認できないため、間隔の変更は利用できません。")}{" "}
              <button
                type="button"
                className="btn"
                style={{ ...smallButton, cursor: "pointer" }}
                onClick={onRetrySettle}
              >
                {t("状態を確認")}
              </button>
            </>
          ) : (
            t("変更を受け付けました。確定を確認しています…")
          ))}
      </p>
    );
  }

  if (planChangeUnavailable === "no_subscription") {
    return (
      <p className="billing-note">
        {t("現在のプラン")}: {name}
        {planParen(t("支払い間隔なし"), i18n.language)}
      </p>
    );
  }

  if (planChangeUnavailable === "binding_unverified" || planChangesEnabled) {
    return (
      <p className="billing-note">
        {t("現在のプラン")}: {name}{" "}
        <button type="button" className="btn" style={smallButton} disabled>
          {t("支払い間隔の変更")}
        </button>{" "}
        {planChangeUnavailable === "binding_unverified"
          ? t("支払い状況を確認できないため、間隔の変更は利用できません。")
          : t("現在の支払い間隔を確認できないため、間隔の変更は利用できません。")}
      </p>
    );
  }

  return null;
}
