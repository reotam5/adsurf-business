import { CapabilityTextField } from "./capability-text-field";
import {
  capabilityStructureLabel,
  capabilityArrayItemLabel,
  isFixedNumericTuple,
} from "./capability-structure-presentation";
import { capabilityPresentationSchema } from "./capability-schema-view";
import { capabilityValueLabel } from "./capability-messages";
import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CapabilityChoice } from "./capability-preview";
import type { ContractInputRole, ContractSchema } from "../lib/capability-contract";
import { matchesCapabilityCondition } from "../lib/capability-contract";
import { OptionMenu } from "./option-menu";
import { moveCapabilityItem } from "./capability-configuration";
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const kindLabel = (kind: string) =>
  ({
    image: "画像",
    video: "動画",
    audio: "音声",
    text: "テキスト",
    document: "ドキュメント",
    midi: "MIDI",
    structured: "登録済み結果",
  })[kind] ?? kind;

const display = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

const pathMatches = (pattern: string, path: string) => {
  const a = pattern ? pattern.split(".") : [],
    b = path ? path.split(".") : [];
  return a.length === b.length && a.every((p, i) => p === "*" || p === b[i]);
};

type ReferenceHint = NonNullable<NonNullable<ContractInputRole["presentation"]>["references"]>[number];

export type CapabilityFieldProps = {
  schema: ContractSchema;
  value: unknown;
  onChange: (value: unknown) => void;
  label: string;
  path: string;
  referencePath?: string;
  references?: readonly ReferenceHint[];
  choices: CapabilityChoice[];
  disabled?: boolean;
  depth?: number;
};

/** Bounded JSON Schema presenter only. All eligibility and validation remains
 * in the shared evaluator. No defaults, coercion, omission, silent sorting or
 * clearing fields when selecting an alternative. */
export function CapabilityField(props: CapabilityFieldProps) {
  const {
    schema,
    value,
    onChange,
    label: rawLabel,
    path,
    choices,
    disabled,
    references = [],
    referencePath = "",
    depth = 0,
  } = props;
  const id = useId();
  const { t } = useTranslation();
  const label = capabilityStructureLabel(path, rawLabel, t);
  const [branch, setBranch] = useState<number | undefined>();
  const [expanded, setExpanded] = useState(false);
  const presented = capabilityPresentationSchema(schema);
  let s: Record<string, unknown> = record(presented) ? presented : {};
  const hint =
    depth === 0 && (s.type === "array" || s.items !== undefined)
      ? undefined
      : references.find((ref) => pathMatches(ref.path, referencePath));
  const common = { "data-capability-path": path };
  const control = (body: ReactNode) => (
    <div className="capability-field" {...common}>
      <label htmlFor={id}>{label}</label>
      {body}
    </div>
  );
  if (depth > 12)
    return control(
      <p role="status">{t("This value is too deeply nested to edit here. The saved value is unchanged.")}</p>,
    );
  if (hint) {
    const options = choices.filter((c) =>
      hint.kind === "asset"
        ? !c.result && (!hint.accepts || hint.accepts.includes(c.kind as any))
        : !!c.result && (!hint.resultName || c.result.name === hint.resultName),
    );
    const current = options.find((c) =>
      hint.kind === "asset"
        ? record(value) && value.$asset === c.id
        : record(value) &&
          record(value.$result) &&
          c.result?.runId === value.$result.runId &&
          c.result?.name === value.$result.name &&
          c.result?.index === value.$result.index,
    );
    return control(
      <div className="capability-reference">
        {current?.url && current.kind === "image" && <img src={current.url} alt="" loading="lazy" />}
        <OptionMenu
          title={label}
          hideFieldLabel
          value={current?.id ?? ""}
          selectedLabel={value === undefined ? t("選択してください") : t("保存された参照を確認してください")}
          disabled={disabled}
          onChange={(e) => {
            const c = options.find((x) => x.id === e.target.value);
            onChange(!c ? undefined : hint.kind === "asset" ? { $asset: c.id } : { $result: c.result });
          }}
        >
          <option value="">{t("未選択")}</option>
          {options.map((c) => (
            <option value={c.id} key={c.id} disabled={!!c.unavailableReason}>
              {c.label} · {hint.kind === "result" ? t("登録済み結果") : t(kindLabel(c.kind))}
              {c.unavailableReason ? t(" · 要確認") : ""}
            </option>
          ))}
        </OptionMenu>
        <small>
          {hint.kind === "result"
            ? t("登録済み結果ID。メディアURLではありません。")
            : t("保存済みファイルの参照。元ファイルは変更しません。")}
        </small>
      </div>,
    );
  }

  const alternatives = (Array.isArray(s.oneOf) ? s.oneOf : Array.isArray(s.anyOf) ? s.anyOf : undefined) as
    ContractSchema[] | undefined;
  if (alternatives?.length) {
    const matched = alternatives.flatMap((candidate, i) => {
      try {
        return matchesCapabilityCondition(candidate, value) ? [i] : [];
      } catch {
        return [];
      }
    });
    const selected = branch ?? (matched.length === 1 ? matched[0] : undefined);
    const selectedSchema = selected === undefined ? undefined : alternatives[selected];
    const base = { ...s };
    delete base.oneOf;
    delete base.anyOf;
    const merged = record(selectedSchema)
      ? {
          ...base,
          ...selectedSchema,
          ...(record(base.properties) || record(selectedSchema.properties)
            ? {
                properties: {
                  ...(record(base.properties) ? base.properties : {}),
                  ...(record(selectedSchema.properties) ? selectedSchema.properties : {}),
                },
              }
            : {}),
        }
      : selectedSchema;
    return (
      <div {...common} className="capability-alternative">
        <OptionMenu
          title={t("{{label}}の入力方法", { label })}
          value={selected === undefined ? "" : String(selected)}
          disabled={disabled}
          onChange={(e) => setBranch(e.target.value === "" ? undefined : Number(e.target.value))}
        >
          <option value="">{t("入力方法を選択")}</option>
          {alternatives.map((a, i) => (
            <option key={i} value={String(i)}>
              {record(a) && typeof a.title === "string" ? t(a.title) : t("入力方法 {{n}}", { n: i + 1 })}
            </option>
          ))}
        </OptionMenu>
        <small>{t("入力方法を切り替えても保存値は消去されません。")}</small>
        {merged !== undefined && (
          <CapabilityField {...props} schema={merged} references={references} depth={depth + 1} />
        )}
      </div>
    );
  }

  const enums = Array.isArray(s.enum) ? s.enum : "const" in s ? [s.const] : undefined;
  if (enums) {
    const selected = enums.findIndex((v) => Object.is(v, value));
    return control(
      <OptionMenu
        title={label}
        fieldLabel={label}
        value={selected < 0 ? "" : String(selected)}
        selectedLabel={value === undefined ? t("選択してください") : t("保存値: {{value}}", { value: display(value) })}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === "" ? undefined : enums[Number(e.target.value)])}
      >
        <option value="">{t("指定なし")}</option>
        {enums.map((v, i) => (
          <option value={String(i)} key={i}>
            {typeof v === "string" ? t(capabilityValueLabel(v)) : capabilityValueLabel(v)}
          </option>
        ))}
      </OptionMenu>,
    );
  }

  if (s.type === "array" || s.items !== undefined) {
    const rows = Array.isArray(value) ? value : [];
    const items = Array.isArray(s.items) ? s.items : undefined;
    const max = undefined as number | undefined;
    if (isFixedNumericTuple(s, rows))
      return (
        <div className="capability-numeric-tuple" {...common}>
          <span className="capability-tuple-title">{label}</span>
          <div className="capability-tuple-grid">
            {rows.map((item, index) => (
              <CapabilityField
                {...props}
                key={index}
                depth={depth + 1}
                schema={s.items as ContractSchema}
                value={item}
                label={capabilityStructureLabel(`${path}.${index}`, String(index + 1), t)}
                path={`${path}.${index}`}
                onChange={(next) => onChange(rows.map((v, i) => (i === index ? next : v)))}
              />
            ))}
          </div>
          {/^settings\.bbox_list\.\d+\.\d+$/.test(path) && (
            <small>{t("元画像のピクセル座標。左上から右下の順。")}</small>
          )}
        </div>
      );

    return (
      <div className="capability-array" {...common}>
        {depth === 0 && (
          <div className="capability-group-heading">
            <span>{label}</span>
          </div>
        )}
        {depth > 0 && !/^settings\.bbox_list\.\d+(?:\.\d+)?$/.test(path) && (
          <div className="capability-group-heading">
            <span>{label}</span>
            <small>{t("{{count}}件", { count: `${rows.length} / ${max === undefined ? t("制限なし") : max}` })}</small>
          </div>
        )}
        {value !== undefined && !Array.isArray(value) && (
          <p className="capability-error">{t("保存値は配列ではありません。消去してから入力してください。")}</p>
        )}
        {rows.map((item, index) => (
          <div key={index} className="capability-array-item">
            <div className="capability-item-heading">
              <b>{capabilityStructureLabel(`${path}.${index}`, `${label} ${index + 1}`, t)}</b>
              <div className="capability-item-actions">
                <button
                  type="button"
                  disabled={disabled || index === 0}
                  aria-label={t("{{label}} {{n}}を上へ移動", { label, n: index + 1 })}
                  onClick={() => onChange(moveCapabilityItem(rows, index, -1))}
                >
                  ↑
                </button>
                <button
                  type="button"
                  disabled={disabled || index === rows.length - 1}
                  aria-label={t("{{label}} {{n}}を下へ移動", { label, n: index + 1 })}
                  onClick={() => onChange(moveCapabilityItem(rows, index, 1))}
                >
                  ↓
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={t("{{label}} {{n}}を削除", { label, n: index + 1 })}
                  onClick={() => onChange(rows.filter((_, i) => i !== index))}
                >
                  {t("削除")}
                </button>
              </div>
            </div>
            <CapabilityField
              {...props}
              depth={depth + 1}
              schema={(items?.[index] ?? s.items ?? true) as ContractSchema}
              value={item}
              onChange={(next) => onChange(rows.map((v, i) => (i === index ? next : v)))}
              label={capabilityStructureLabel(`${path}.${index}`, `${label} ${index + 1}`, t)}
              path={`${path}.${index}`}
              referencePath={depth === 0 ? "" : referencePath ? `${referencePath}.${index}` : String(index)}
            />
          </div>
        ))}
        <button
          type="button"
          className="capability-add"
          disabled={disabled || (max !== undefined && rows.length >= max)}
          onClick={() => {
            const itemSchema = items?.[rows.length] ?? s.items;
            const next =
              record(itemSchema) && itemSchema.type === "object"
                ? {}
                : record(itemSchema) && itemSchema.type === "array"
                  ? []
                  : null;
            onChange([...rows, next]);
          }}
        >
          {t("＋ {{label}}を追加", { label: t(capabilityArrayItemLabel(path, label)) })}
        </button>
      </div>
    );
  }

  if (s.type === "object" || record(s.properties)) {
    const properties = record(s.properties) ? s.properties : {};
    const saved = record(value) ? value : {};
    const extra = Object.keys(saved).filter((key) => !Object.hasOwn(properties, key));
    return (
      <div className="capability-object" {...common}>
        {Object.entries(properties).map(([key, child]) => (
          <CapabilityField
            {...props}
            key={key}
            schema={child as ContractSchema}
            depth={depth + 1}
            value={saved[key]}
            onChange={(next) => {
              const result = { ...saved };
              if (next === undefined) delete result[key];
              else result[key] = next;
              onChange(result);
            }}
            label={capabilityStructureLabel(
              `${path}.${key}`,
              record(child) && typeof child.title === "string" ? child.title : key,
            )}
            path={`${path}.${key}`}
            referencePath={referencePath ? `${referencePath}.${key}` : key}
          />
        ))}
        {extra.map((key) => (
          <div key={key} className="capability-recovery">
            <span>{t("保存された追加項目: {{key}}", { key })}</span>
            <code>{display(saved[key])}</code>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                const next = { ...saved };
                delete next[key];
                onChange(next);
              }}
            >
              {t("この項目を消去")}
            </button>
          </div>
        ))}
      </div>
    );
  }

  if (s.type === "boolean")
    return control(
      <OptionMenu
        title={label}
        fieldLabel={label}
        value={value === true ? "true" : value === false ? "false" : ""}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value === "true")}
      >
        <option value="">{t("指定なし")}</option>
        <option value="true">{t("オン")}</option>
        <option value="false">{t("オフ")}</option>
      </OptionMenu>,
    );
  if (s.type === "number" || s.type === "integer")
    return control(
      <input
        id={id}
        type="number"
        disabled={disabled}
        value={typeof value === "number" ? value : ""}
        step={typeof s.multipleOf === "number" ? s.multipleOf : s.type === "integer" ? 1 : "any"}
        onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.valueAsNumber)}
      />,
    );
  if (s.type === "string")
    return (
      <CapabilityTextField
        label={label}
        path={path}
        type={s.format === "uri" ? "url" : "text"}
        value={value}
        disabled={disabled}
        onChange={onChange}
      />
    );
  return (
    <div className="capability-opaque" {...common}>
      <button type="button" onClick={() => setExpanded(!expanded)}>
        {t("{{label}} · 保存値を確認", { label })}
      </button>
      {expanded && <pre>{display(value) ?? t("未設定")}</pre>}
      <small>{t("この保存値はこの項目では開けません。値はそのまま保持しています。")}</small>
    </div>
  );
}
