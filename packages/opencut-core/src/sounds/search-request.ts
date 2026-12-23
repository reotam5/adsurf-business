// One catalog request identity for top, search, retry and next-page reads.
// Relative route intentionally stays on the host; no external provider is
// selected or enabled here. The host must enforce its catalog/license gate.
export function soundSearchPath({
  query = "",
  commercialOnly,
  page = 1,
}: {
  query?: string;
  commercialOnly: boolean;
  page?: number;
}): string {
  const params = new URLSearchParams({
    q: query.trim(),
    type: "effects",
    page: String(page),
    page_size: "20",
    sort: "name",
    commercial_only: String(commercialOnly),
  });
  return `/api/sounds/search?${params.toString()}`;
}
