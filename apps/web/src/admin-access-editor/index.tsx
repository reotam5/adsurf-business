import { useEffect, useRef, useState } from "react";
import { api, type AdminUserRow } from "../api";
import { useTranslation } from "react-i18next";
import { buildAccessPayload, draftIsValid, localDateTimeInput, MAX_CREDITS, type AccessDraft } from "./access-draft";
import { AccessReview } from "./access-review";
import { ACCESS_PLAN_KEYS, ACCESS_PLAN_LABELS } from "./plan-options";

/** Modal for changing one account's plan, expiry and balance, with a review step before saving. */
export function AdminAccessEditor({
  user,
  onClose,
  onSaved,
}: {
  user: AdminUserRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const originalUntilInput = localDateTimeInput(user.activeUntil);
  const [planKey, setPlanKey] = useState(user.planKey ?? "none");
  const [activeUntilInput, setActiveUntilInput] = useState(originalUntilInput);
  const [credits, setCredits] = useState(String(user.credits));
  const [reason, setReason] = useState("");
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const operation = useRef(crypto.randomUUID());
  const draft: AccessDraft = { planKey, activeUntilInput, credits, reason };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [busy]);

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await api(`/api/studio/admin/users/${encodeURIComponent(user.id)}/access`, {
        method: "POST",
        body: JSON.stringify(buildAccessPayload(draft, user, operation.current, originalUntilInput)),
      });
      onSaved();
    } catch (e: any) {
      setError(e.message);
      setReview(false);
    } finally {
      setBusy(false);
    }
  };

  const fieldsDisabled = review || busy;

  return (
    <div className="shell-modal-veil">
      <div className="shell-modal admin-access-editor" role="dialog" aria-modal="true" aria-labelledby="access-title">
        <h2 id="access-title" className="shell-modal-title">
          {t("adminAccess.title")}
        </h2>
        <p>{user.email}</p>
        <p className="shell-modal-text">{t("adminAccess.note")}</p>
        <label>
          {t("プラン")}
          <select
            className="input"
            disabled={fieldsDisabled}
            value={planKey}
            onChange={(e) => setPlanKey(e.target.value)}
          >
            <option value="none">{t("なし")}</option>
            {ACCESS_PLAN_KEYS.map((key) => (
              <option key={key} value={key}>
                {ACCESS_PLAN_LABELS[key]}
              </option>
            ))}
          </select>
        </label>
        {planKey !== "none" && (
          <label>
            {t("adminAccess.expiry")}
            <input
              className="input"
              type="datetime-local"
              value={activeUntilInput}
              disabled={fieldsDisabled}
              onChange={(e) => setActiveUntilInput(e.target.value)}
            />
          </label>
        )}
        <label>
          {t("adminAccess.balance")}
          <input
            className="input"
            type="number"
            min="0"
            max={MAX_CREDITS}
            step="1"
            value={credits}
            disabled={fieldsDisabled}
            onChange={(e) => setCredits(e.target.value)}
          />
        </label>
        <label>
          {t("adminAccess.reason")}
          <textarea
            className="input"
            maxLength={500}
            value={reason}
            disabled={fieldsDisabled}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        {review && <AccessReview user={user} draft={draft} />}
        {error && <p role="alert">{error}</p>}
        <div className="shell-modal-actions">
          <button className="btn" disabled={busy} onClick={review ? () => setReview(false) : onClose}>
            {t(review ? "戻る" : "キャンセル")}
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || !draftIsValid(draft)}
            onClick={review ? () => void save() : () => setReview(true)}
          >
            {t(busy ? "保存中…" : review ? "保存" : "adminAccess.reviewButton")}
          </button>
        </div>
      </div>
    </div>
  );
}
