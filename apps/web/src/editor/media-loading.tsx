import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { MediaDownload } from "./media-download";
import "./media-loading.css";

export function MediaLoadingSurface() {
  const { t } = useTranslation();
  return <div className="bch-media-loading" role="status" aria-label={t("読み込み中…")} />;
}

// Permanent rejection (canonical mediaMetadata.status "rejected"): no <img> is attempted, there is no Retry, and the
// retained original stays downloadable. Copy is user-facing; the internal reason token is never shown.
export function RejectedMediaNotice({ url, downloadUrl }: { url?: string | null; downloadUrl?: string | null }) {
  const { t } = useTranslation();
  return (
    <div className="bch-media-rejected" role="status">
      <p>{t("このファイルは画像として確認できなかったため、プレビューを表示していません。")}</p>
      {url ? (
        <MediaDownload className="btn btn-sm nodrag" url={url} downloadUrl={downloadUrl ?? undefined}>
          {t("元のファイルをダウンロード")}
        </MediaDownload>
      ) : null}
    </div>
  );
}

// This is the rendered image, not an offscreen preloader. A keyed parent must
// bind this instance to context/run/asset/URL. No prior pixels are reused.
export function PresentedResultImage({
  url,
  label,
  onReady,
  onFailure,
  onLoading,
  previewProps,
}: {
  url: string;
  label?: string;
  onReady: () => void;
  onFailure: () => void;
  onLoading?: () => void;
  previewProps: Record<string, unknown>;
}) {
  const { t } = useTranslation();
  const image = useRef<HTMLImageElement>(null);
  const live = useRef(true);
  const frames = useRef<number[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      frames.current.forEach(cancelAnimationFrame);
    };
  }, []);
  const loaded = async () => {
    const el = image.current;
    if (!el) return;
    try {
      await el.decode();
    } catch {
      if (live.current) {
        setStatus("failed");
        onFailure();
      }

      return;
    }

    if (!live.current || image.current !== el || !el.naturalWidth) return;
    // Allow the actual rendered target to enter a paint before reporting ready.
    frames.current.push(
      requestAnimationFrame(() => {
        if (!live.current) return;
        setStatus("ready");
        frames.current.push(
          requestAnimationFrame(() => {
            if (live.current && image.current === el) onReady();
          }),
        );
      }),
    );
  };
  return (
    <>
      <img
        key={attempt}
        ref={image}
        src={url}
        alt={label ?? ""}
        {...(status === "ready" ? previewProps : {})}
        style={{ visibility: status === "ready" ? "visible" : "hidden" }}
        onLoad={() => {
          void loaded();
        }}
        onError={() => {
          setStatus("failed");
          onFailure();
        }}
      />
      {status === "loading" ? (
        <MediaLoadingSurface />
      ) : status === "failed" ? (
        <div className="bch-media-error" role="alert">
          {t("画像を読み込めませんでした。")}
          <button
            className="btn btn-sm nodrag"
            type="button"
            onClick={() => {
              onLoading?.();
              setStatus("loading");
              setAttempt((n) => n + 1);
            }}
          >
            {t("再試行")}
          </button>
        </div>
      ) : null}
    </>
  );
}
