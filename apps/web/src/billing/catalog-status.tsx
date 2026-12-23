import type { RefObject } from "react";
import { useTranslation } from "react-i18next";

type CatalogStatusProps = {
  failed: boolean;
  loading: boolean;
  retryButtonRef: RefObject<HTMLButtonElement | null>;
  onRetry: () => void;
};

/** The loading and load-failure line above the catalog, with its retry button. */
export function CatalogStatus({ failed, loading, retryButtonRef, onRetry }: CatalogStatusProps) {
  const { t } = useTranslation();
  return (
    <div className="billing-catalog-status">
      <p role={failed ? "alert" : "status"}>
        {t(failed ? "価格情報を読み込めませんでした。" : "価格情報を読み込んでいます…")}
      </p>
      <button
        ref={retryButtonRef}
        type="button"
        className="btn"
        disabled={loading}
        aria-busy={loading}
        onClick={onRetry}
        style={{ opacity: loading ? 0.55 : 1, cursor: loading ? "wait" : "pointer" }}
      >
        {t("もう一度読み込む")}
      </button>
    </div>
  );
}
