// Seam: replaces next/image in the OpenCut fork.
// OpenCut used next/image for optimization; AdSurf has no Next runtime.
// Plain <img> preserves layout behavior (fill -> absolute inset-0) with no
// optimization pipeline. Props not listed are passed through.
import type { CSSProperties, ImgHTMLAttributes } from "react";

type NextImageLikeProps = ImgHTMLAttributes<HTMLImageElement> & {
  fill?: boolean;
  unoptimized?: boolean;
  priority?: boolean;
  sizes?: string;
};

export default function Image({
  fill,
  unoptimized: _unoptimized,
  priority: _priority,
  style,
  alt = "",
  ...rest
}: NextImageLikeProps) {
  const fillStyle: CSSProperties = fill
    ? {
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        objectFit: (style?.objectFit as CSSProperties["objectFit"]) ?? "cover",
      }
    : {};
  return <img alt={alt} style={{ ...fillStyle, ...style }} {...rest} />;
}
