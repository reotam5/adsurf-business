/** Field semantics shared by every model. Never changes a schema or value. */
export function capabilityStructureLabel(
  path: string,
  fallback: string,
  t: (key: string, options?: Record<string, unknown>) => string = (key) => key,
): string {
  if (/^settings\.bbox_list\.\d+\.\d+\.\d+$/.test(path)) {
    const n = Number(path.split(".").at(-1));
    return t(["左上 X", "左上 Y", "右下 X", "右下 Y"][n] ?? fallback);
  }

  if (/^settings\.bbox_list\.\d+\.\d+$/.test(path))
    return t("範囲 {{index}}", { index: Number(path.split(".").at(-1)) + 1 });
  if (/^settings\.bbox_list\.\d+$/.test(path))
    return t("入力画像 {{index}}", { index: Number(path.split(".").at(-1)) + 1 });
  if (/^settings\.color_palette\.\d+$/.test(path))
    return t("色 {{index}}", { index: Number(path.split(".").at(-1)) + 1 });
  return t(
    (
      {
        width: "幅（ピクセル）",
        height: "高さ（ピクセル）",
        bbox_list: "編集する範囲",
        color_palette: "配色",
        enable_sequential: "連続した画像を生成",
        watermark: "透かし",
        seed: "シード",
        hex: "カラーコード",
        ratio: "割合（%）",
        model: "モデル",
      } as Record<string, string>
    )[path.split(".").at(-1) ?? ""] ?? fallback,
  );
}

export function isFixedNumericTuple(schema: unknown, value: unknown): boolean {
  if (!schema || typeof schema !== "object" || Array.isArray(schema) || !Array.isArray(value)) return false;
  const s = schema as Record<string, unknown>,
    items = s.items as Record<string, unknown> | undefined;
  return (
    s.type === "array" &&
    typeof s.minItems === "number" &&
    s.minItems === s.maxItems &&
    value.length === s.minItems &&
    !!items &&
    !Array.isArray(items) &&
    ["integer", "number"].includes(String(items.type))
  );
}

export function capabilityArrayItemLabel(path: string, fallback: string): string {
  return path === "settings.bbox_list"
    ? "入力画像"
    : /^settings\.bbox_list\.\d+$/.test(path)
      ? "範囲"
      : path === "settings.color_palette"
        ? "色"
        : fallback;
}
