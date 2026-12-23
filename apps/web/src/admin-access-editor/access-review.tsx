import { useTranslation } from "react-i18next";
import type { AdminUserRow } from "../api";
import type { AccessDraft } from "./access-draft";
import { currentPlanLabel, targetPlanLabel } from "./plan-options";

/** What the admin is about to change, shown once before the change is applied. */
export function AccessReview({ user, draft }: { user: AdminUserRow; draft: AccessDraft }) {
  const { t } = useTranslation();
  return (
    <div className="mcp-plan">
      <p>{t("adminAccess.review")}</p>
      <p>
        {currentPlanLabel(user.planKey ?? "none", t("なし"))} → {targetPlanLabel(draft.planKey, t("なし"))}
      </p>
      <p>
        {user.credits} → {draft.credits} {t("クレジット")}
      </p>
      {draft.planKey !== "none" && (
        <p>
          {new Date(draft.activeUntilInput).toLocaleString(undefined, {
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          })}
        </p>
      )}
      <p>{draft.reason}</p>
    </div>
  );
}
