import type { AnchorHTMLAttributes } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "../toasts";

const OBJECT_KEY =
  /^(studio-(?:uploads|publications)\/[A-Za-z0-9_-]+\/[A-Za-z0-9][A-Za-z0-9._-]*|studio\/[0-9a-fA-F-]{36}\/[0-9a-fA-F-]{36}\/[A-Za-z0-9][A-Za-z0-9._-]*)$/;

// A native same-origin download streams to the browser's download manager.
// It does not buffer large audio/video blobs in JS or open another canvas tab.
export function mediaDownloadTarget(
  source: string | null | undefined,
  preferred: string | null | undefined,
  origin: string,
  pathname: string,
): { href: string; filename: string } | null {
  const raw = preferred?.trim() || source?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw, origin);
    if (!["http:", "https:", "blob:", "data:"].includes(u.protocol)) return null;
    if (u.protocol === "blob:" || u.protocol === "data:") return { href: raw, filename: "media" };
    const key = u.pathname.replace(/^\/+/, "");
    const proxyKey =
      u.origin === origin && key.startsWith("api/studio/media/") ? key.slice("api/studio/media/".length) : key;
    if (OBJECT_KEY.test(proxyKey)) {
      const q = new URLSearchParams();
      const wf = /^\/studio\/([0-9a-fA-F-]{36})(?:\/|$)/.exec(pathname)?.[1];
      if (wf) q.set("workflow", wf);
      const filename = proxyKey.split("/").pop() || "media";
      return { href: `/api/studio/media/${proxyKey}${q.size ? `?${q}` : ""}`, filename };
    }

    if (u.origin === origin && /^\/api\/studio\/assets\/[0-9a-fA-F-]{36}\/download$/.test(u.pathname))
      return { href: u.href, filename: "media" };
  } catch {
    /* malformed URLs never become the current canvas URL */
  }

  return null;
}

type Props = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "download" | "target"> & {
  url?: string | null;
  downloadUrl?: string | null;
};

export function MediaDownload({ url, downloadUrl, onClick, children, ...props }: Props) {
  const { t } = useTranslation();
  const target = mediaDownloadTarget(url, downloadUrl, window.location.origin, window.location.pathname);
  return (
    <a
      {...props}
      href={target?.href}
      download={target?.filename ?? "media"}
      aria-disabled={!target || undefined}
      onClick={(e) => {
        e.stopPropagation();
        if (!target) {
          e.preventDefault();
          toast(t("ダウンロードできません。ページを再読み込みして再試行してください。"));
          return;
        }

        onClick?.(e);
      }}
    >
      {children}
    </a>
  );
}
