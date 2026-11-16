// Permanent rejection is only the canonical server verdict mediaMetadata.status === "rejected" (the contained
// verifier refused the bytes). Unverified / unavailable metadata is recoverable and is NOT treated as rejected, and
// nothing here looks at MIME, file name or model. Presentation only: storage, validation and download are unchanged.
export const isPermanentlyRejectedMedia = (asset: { mediaMetadata?: unknown } | null | undefined): boolean => {
  const m = asset?.mediaMetadata;
  return !!m && typeof m === "object" && (m as { status?: unknown }).status === "rejected";
};
