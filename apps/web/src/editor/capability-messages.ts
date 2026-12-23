import i18n from "../i18n";
import type {
  CapabilityContext,
  CapabilityContract,
  ContractSchema,
  CapabilityIssue,
} from "../lib/capability-contract";
import { matchesCapabilityCondition } from "../lib/capability-contract";
// Presentation only. Preserve evaluator codes/paths and never decide validity.
// Attention is presentation, not a second validity decision. Preview schema
// diagnostics still need a recoverable field even when marked unverified.
// The public asset projection intentionally omits private execution lineage.
// Only that exact missing fact is deferred, never known invalid lineage.
export const capabilityIssueIsDeferredPrivateFact = (issue: CapabilityIssue): boolean =>
  issue.severity === "unverified" &&
  issue.code === "schema" &&
  issue.keyword === "required" &&
  issue.missingProperty === "lineage" &&
  /^roles\.[^.]+\.\d+\.lineage$/.test(issue.path.replace(/^\//, "").replaceAll("/", "."));

export const capabilityIssueNeedsAttention = (issue: CapabilityIssue): boolean =>
  !capabilityIssueIsDeferredPrivateFact(issue) && (issue.severity !== "unverified" || issue.code === "schema");

export function capabilityIssueLabel(issue: CapabilityIssue): string {
  return capabilityFieldIssueLabel(issue);
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

// Read only unambiguous applicable bounds from the original schema. This is
// label data, never validation, coercion, or a replacement schema.
export function capabilityNumericBound(
  issue: CapabilityIssue,
  contract?: CapabilityContract,
  context?: CapabilityContext,
): number | undefined {
  if (
    !contract ||
    !context ||
    !["maximum", "minimum", "exclusiveMaximum", "exclusiveMinimum"].includes(issue.keyword ?? "")
  )
    return;
  const [root, key, ...tail] = issue.path.replace(/^\//, "").replaceAll("/", ".").split(".");
  const schema =
    root === "roles"
      ? contract.roles.find((r) => r.role === key)?.schema
      : root === "settings"
        ? contract.settings.find((s) => s.key === key)?.schema
        : undefined;
  const value = root === "roles" ? context.roles[key] : root === "settings" ? context.settings[key] : undefined;
  const bounds: number[] = [];
  const visit = (node: unknown, parts: string[], current: unknown, depth: number) => {
    if (depth > 24 || !record(node)) return;
    if (!parts.length) {
      const bound = node[issue.keyword!];
      if (typeof bound === "number" && Number.isFinite(bound)) bounds.push(bound);
    } else {
      const [part, ...rest] = parts;
      if (Array.isArray(current) && /^\d+$/.test(part))
        visit(
          Array.isArray(node.items) ? node.items[Number(part)] : node.items,
          rest,
          current[Number(part)],
          depth + 1,
        );
      else if (record(node.properties))
        visit(node.properties[part], rest, record(current) ? current[part] : undefined, depth + 1);
    }

    if (Array.isArray(node.allOf)) for (const branch of node.allOf) visit(branch, parts, current, depth + 1);
    for (const union of [node.anyOf, node.oneOf])
      if (Array.isArray(union)) {
        const matched = union.filter((branch) => {
          try {
            return matchesCapabilityCondition(branch as ContractSchema, current);
          } catch {
            return false;
          }
        });
        if (matched.length === 1) visit(matched[0], parts, current, depth + 1);
      }
    if (node.if !== undefined && current !== undefined) {
      try {
        visit(
          matchesCapabilityCondition(node.if as ContractSchema, current) ? node.then : node.else,
          parts,
          current,
          depth + 1,
        );
      } catch {
        /* No bound is safer than guessing a condition. */
      }
    }
  };
  visit(schema, tail, value, 0);
  const unique = [...new Set(bounds)];
  return unique.length === 1 ? unique[0] : undefined;
}

export function capabilityFieldIssueLabel(
  issue: CapabilityIssue,
  fieldLabel?: string,
  fieldPath?: string,
  context?: CapabilityContext,
  contract?: CapabilityContract,
): string {
  if (issue.code === "input_mode_conflict")
    return i18n.t("これらの入力は同時に使えません。競合する入力を外すか、設定を変更してください。");
  if (capabilityIssueIsDeferredPrivateFact(issue))
    return i18n.t("選択したファイルの生成元との適合性は、実行時にサーバーで確認します。入力の追加は不要です。");
  const path = issue.path.replace(/^\//, "").replaceAll("/", ".");
  const label = fieldPath === path ? fieldLabel : undefined;
  if (
    issue.code === "schema" &&
    ["maximum", "minimum", "exclusiveMaximum", "exclusiveMinimum"].includes(issue.keyword ?? "")
  ) {
    const bound = capabilityNumericBound(issue, contract, context);
    const page = /(?:^|\.)metadata\.pageCount$/.test(path);
    if (bound !== undefined) {
      const direction = i18n.t(
        issue.keyword === "maximum"
          ? "以下"
          : issue.keyword === "minimum"
            ? "以上"
            : issue.keyword === "exclusiveMaximum"
              ? "未満"
              : "より大きい値",
      );
      return page
        ? i18n.t("書類のページ数は{{bound}}ページ{{direction}}にしてください。条件に合う書類を選び直してください。", {
            bound,
            direction,
          })
        : i18n.t("この入力の値は{{bound}}{{direction}}にしてください。", { bound, direction });
    }

    return page
      ? i18n.t("書類のページ数が入力条件に合いません。条件に合う書類を選び直してください。")
      : i18n.t("この入力の数値が許容範囲に合いません。条件に合う値を確認してください。");
  }

  if (issue.code === "schema" && /^roles\.[^.]+\.\d+\.metadata\.hasAlpha$/.test(path)) {
    if (issue.keyword === "required")
      return i18n.t(
        "アルファチャンネルの有無を確認できません。確認できる画像をアップロードし直すか、別の画像を選んでください。",
      );
    if (issue.keyword === "const") {
      const [, role, index] = path.split(".");
      const entry = context?.roles[role]?.[Number(index)];
      const metadata = entry && typeof entry === "object" && "metadata" in entry ? entry.metadata : undefined;
      if (
        metadata &&
        typeof metadata === "object" &&
        "status" in metadata &&
        metadata.status === "verified" &&
        "hasAlpha" in metadata &&
        metadata.hasAlpha === true
      )
        return i18n.t("アルファチャンネルを含む画像です。この入力の条件に合う別の画像を選んでください。");
      return i18n.t("画像のアルファチャンネル情報が入力条件に合いません。条件に合う別の画像を選んでください。");
    }
  }

  if (issue.code === "schema" && issue.keyword === "const")
    return i18n.t("この入力の条件に合う値を選び直してください。");
  if (issue.code === "required" || issue.keyword === "required")
    return label
      ? i18n.t(path.startsWith("roles.") ? "{{field}}を追加してください。" : "{{field}}を入力してください。", {
          field: label,
        })
      : i18n.t("必須の項目を入力してください。");
  if (issue.keyword === "minLength")
    return label
      ? i18n.t("{{field}}の長さを確認してください。", { field: label })
      : i18n.t("入力の長さを確認してください。");
  if (issue.keyword === "maxLength")
    return label ? i18n.t("{{field}}を短くしてください。", { field: label }) : i18n.t("入力を短くしてください。");
  if (issue.code === "schema" && issue.keyword === "if") return i18n.t("この入力の条件に合う値を確認してください。");
  if (issue.code === "schema" && issue.keyword === "enum" && /(?:^|\.)contentType$/.test(path))
    return i18n.t("この入力に対応するファイル形式を選び直してください。");
  const labels: Record<string, string> = {
    missing_capability_contract:
      "このモデルでは新しい設定を使えません。保存値は消えていません。対応するモデルを選ぶか、設定を確認して元の設定に戻してください。",
    unknown_mode: "対応するモードを選択してください。",
    mode_unavailable: "この入力では選択したモードを利用できません。",
    mode_unverified: "保存されたメディアとの適合性は実行時に確認します。",
    unknown_setting: "このモデルでは使えない設定が保存されています。",
    unknown_role: "このモデルでは使えない入力が保存されています。",
    inactive_setting: "このモード・形式では利用できない設定です。消去するか、対応するモードへ戻してください。",
    inactive_role: "このモード・形式では利用できない入力です。対応するモードへ戻すか、入力を外してください。",
    document_identity_unverified:
      "書類の実際の形式を確認できませんでした。元のファイルは保持しています。PDFまたは対応するOffice形式で書き出して、アップロードし直してください。",
    midi_identity_unverified:
      "MIDIファイルの内容を確認できませんでした。元のファイルは保持しています。標準MIDI形式で書き出して、アップロードし直してください。",
    unsupported_format: "実際のファイル形式が未確認、または対応していない形式です。",
    required: "必須の値が設定されていません。",
    invalid_saved_capability: "保存された設定を確認できませんでした。設定を確認してから実行してください。",
  };
  if (labels[issue.code]) return i18n.t(labels[issue.code]);
  if (issue.code === "schema") {
    if (/^\/?prompt(?:[./]|$)/.test(issue.path)) return i18n.t("プロンプトの長さや内容を確認してください。");
    const patterns: [RegExp, string][] = [
      [/must have required property/, "必須の項目がありません。"],
      [/must NOT have additional properties/, "対応していない項目が保存されています。"],
      [/must be equal to one of the allowed values/, "対応する選択肢から値を選んでください。"],
      [/must be (?:integer|number)/, "指定された数値の形式を確認してください。"],
      [/must be array/, "入力は一覧形式で指定してください。"],
      [/must be object/, "入力の項目構成を確認してください。"],
      [/must (?:NOT have|have) (?:more|fewer) than/, "入力件数を確認してください。"],
    ];
    for (const [pattern, label] of patterns) if (pattern.test(issue.message)) return i18n.t(label);
  }

  // Config-authored relationship rules keep their exact meaning. They are
  // translation keys, not a reconstructed or model-specific UI rule.
  return i18n.t(issue.message);
}

export function capabilityValueLabel(value: unknown): string {
  if (typeof value !== "string") return JSON.stringify(value);
  const labels: Record<string, string> = { high: "高", low: "低", standard: "標準", auto: "自動" };
  return labels[value] ? `${i18n.t(labels[value])} (${value})` : value;
}
