import { CapabilityTextField } from "./capability-text-field";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { GripVertical, ChevronDown, ChevronRight, Plus, X } from "lucide-react";
import type { CapabilityFieldProps } from "./capability-field";
import { CapabilityField } from "./capability-field";
import { capabilityPresentationSchema } from "./capability-schema-view";
import { matchesCapabilityCondition } from "../lib/capability-contract";
import type { ContractSchema } from "../lib/capability-contract";
import { OptionMenu } from "./option-menu";
import { moveCapabilityItem } from "./capability-configuration";
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const matches = (pattern: string, path: string) => {
  const a = pattern.split("."),
    b = path.split(".");
  return a.length === b.length && a.every((v, i) => v === "*" || v === b[i]);
};

const terms: Record<string, string> = {
  name: "名前",
  description: "説明",
  prompt: "プロンプト",
  duration: "長さ",
  timestamp_s: "時刻（秒）",
  tag: "種類",
  start_time: "開始時刻",
  end_time: "終了時刻",
};

const kindTerms: Record<string, string> = {
  image: "画像",
  video: "動画",
  audio: "音声",
  text: "テキスト",
  document: "文書",
};

const variants: Record<string, string> = { "Image subject": "画像", "Video subject": "動画" };

export type AdvancedFieldPresentation = {
  label?: string;
  group?: string;
  helper?: string;
  visibleWhenReference?: { path: string; kind: string };
};

export type AdvancedFieldProps = CapabilityFieldProps & {
  errors?: string[];
  required?: boolean;
  fieldPresentation?: Record<string, AdvancedFieldPresentation>;
};

const hasIssue = (errors: string[], path: string) => errors.some((p) => p === path || p.startsWith(path + "."));

const refsIn = (value: unknown): number =>
  Array.isArray(value)
    ? value.reduce((n, v) => n + refsIn(v), 0)
    : object(value)
      ? "$asset" in value || "$result" in value
        ? 1
        : Object.values(value).reduce<number>((n, v) => n + refsIn(v), 0)
      : 0;

function fieldLabel(key: string, schema: unknown, hint?: { accepts?: readonly string[]; kind: string }) {
  if (object(schema) && typeof schema.title === "string") return variants[schema.title] ?? schema.title;
  if (hint) {
    const kinds = hint.accepts?.map((k) => kindTerms[k] ?? k);
    return hint.kind === "result" ? "登録済み結果" : kinds?.length === 1 ? `参照${kinds[0]}` : "参照素材";
  }

  return terms[key] ?? key;
}

/** Presentation only. Original schemas, nested values and reference identities
 * remain unchanged. Unqualified schema unions keep the existing presenter. */
export function CapabilityAdvancedField(props: AdvancedFieldProps) {
  const {
    schema,
    value,
    onChange,
    label,
    path,
    choices,
    disabled,
    references = [],
    referencePath = "",
    depth = 0,
    errors = [],
    required = false,
    fieldPresentation = {},
  } = props;
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null),
    add = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [open, setOpen] = useState<number | undefined>();
  const [more, setMore] = useState(false);
  const [branch, setBranch] = useState<number | undefined>();
  const [undo, setUndo] = useState<unknown>();
  const [hasUndo, setHasUndo] = useState(false);
  const raw = capabilityPresentationSchema(schema),
    s = object(raw) ? raw : {};
  const hint =
    depth === 0 && (s.type === "array" || s.items !== undefined)
      ? undefined
      : references.find((r) => matches(r.path, referencePath));
  const focus = (index: number) =>
    setTimeout(
      () =>
        root.current
          ?.querySelector<HTMLElement>(
            `[data-advanced-index="${index}"] .cfg-item-editor input:not(:disabled),[data-advanced-index="${index}"] .cfg-item-editor textarea:not(:disabled),[data-advanced-index="${index}"] .cfg-item-editor button:not(:disabled)`,
          )
          ?.focus({ preventScroll: true }),
      0,
    );
  const changeWithUndo = (next: unknown) => {
    setUndo(value);
    setHasUndo(true);
    onChange(next);
  };
  const restore = () => {
    onChange(undo);
    setHasUndo(false);
  };
  const child = (
    childSchema: ContractSchema,
    childValue: unknown,
    change: (next: unknown) => void,
    childLabel: string,
    childPath: string,
    refPath: string,
    req = false,
  ) => (
    <CapabilityAdvancedField
      {...props}
      schema={childSchema}
      value={childValue}
      onChange={change}
      label={childLabel}
      path={childPath}
      referencePath={refPath}
      depth={depth + 1}
      required={req}
    />
  );
  if (depth > 12) return <CapabilityField {...props} />;
  // A direct registered-result collection is a set of choices, not an editor
  // for its server-owned lineage/value schema. Keep original references intact.
  const registeredHint =
    depth === 0 && (s.type === "array" || s.items !== undefined)
      ? references.find((r) => r.path === "" && r.kind === "result")
      : undefined;
  if (registeredHint) {
    const rows = Array.isArray(value) ? value : [];
    const options = choices.filter(
      (c) => c.result && (!registeredHint.resultName || c.result.name === registeredHint.resultName),
    );
    const term = t(
      registeredHint.resultName === "characterId"
        ? "キャラクター"
        : registeredHint.resultName === "audioId"
          ? "音声"
          : "登録済み結果",
    );
    const choose = t("{{kind}}を選択", { kind: term });
    const current = (item: unknown) =>
      options.find(
        (c) =>
          object(item) &&
          object(item.$result) &&
          c.result?.runId === item.$result.runId &&
          c.result?.name === item.$result.name &&
          c.result?.index === item.$result.index,
      );
    const optionItems = options.map((c) => (
      <option key={c.id} value={c.id} disabled={!!c.unavailableReason}>
        {c.label}
        {c.unavailableReason ? t(" · 要確認") : ""}
      </option>
    ));
    return (
      <div ref={root} className="cfg-collection is-media cfg-registered-collection" data-capability-path={path}>
        <div className="cfg-collection-heading">
          <span>
            {label} <small>{rows.length}</small>
          </span>
          <OptionMenu
            title={t("{{label}}を追加", { label })}
            hideFieldLabel
            value=""
            disabled={disabled}
            touchOpenOnRelease
            onChange={(e) => {
              const c = options.find((c) => c.id === e.target.value);
              if (c) onChange([...rows, { $result: c.result }]);
            }}
          >
            <option value="">{t("＋追加")}</option>
            {optionItems}
          </OptionMenu>
        </div>
        {rows.map((item, index) => {
          const picked = current(item);
          return (
            <div
              key={index}
              className="cfg-media-row"
              data-advanced-index={index}
              data-capability-path={`${path}.${index}`}
            >
              <OptionMenu
                title={t("{{kind}} {{index}}を選択", { kind: term, index: index + 1 })}
                hideFieldLabel
                value={picked?.id ?? ""}
                disabled={disabled}
                touchOpenOnRelease
                onChange={(e) => {
                  const c = options.find((c) => c.id === e.target.value);
                  if (c) onChange(rows.map((v, i) => (i === index ? { $result: c.result } : v)));
                }}
              >
                <option value="">
                  {!object(item) || !object(item.$result)
                    ? choose
                    : picked
                      ? choose
                      : t("保存済みの{{kind}}を選び直す", { kind: term })}
                </option>
                {optionItems}
              </OptionMenu>
              <button
                type="button"
                className="cfg-quiet-icon"
                disabled={disabled}
                aria-label={t("{{kind}} {{index}}を外す", { kind: term, index: index + 1 })}
                onClick={() => changeWithUndo(rows.filter((_, i) => i !== index))}
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
        {hasUndo && (
          <button type="button" className="cfg-quiet-button" disabled={disabled} onClick={restore}>
            {t("削除を元に戻す")}
          </button>
        )}
      </div>
    );
  }

  if (hint) {
    const declaredKind =
      object(s.properties) && object(s.properties.kind) && typeof s.properties.kind.const === "string"
        ? s.properties.kind.const
        : undefined;
    const options = choices.filter(
      (c) =>
        (!declaredKind || c.kind === declaredKind) &&
        (hint.kind === "asset"
          ? !c.result && (!hint.accepts || hint.accepts.includes(c.kind as any))
          : !!c.result && (!hint.resultName || c.result.name === hint.resultName)),
    );
    const current = options.find((c) =>
      hint.kind === "asset"
        ? object(value) && value.$asset === c.id
        : object(value) &&
          object(value.$result) &&
          c.result?.runId === value.$result.runId &&
          c.result?.name === value.$result.name &&
          c.result?.index === value.$result.index,
    );
    return (
      <div className="cfg-media-row" data-capability-path={path}>
        {current?.url && current.kind === "image" && <img src={current.url} alt="" />}
        <div className="cfg-media-identity">
          <span>
            {label}
            {required ? " *" : ""}
          </span>
          {value !== undefined && (
            <small>
              {current?.label ?? t("保存された参照")}
              {current?.unavailableReason ? t(" · 要確認") : ""}
            </small>
          )}
        </div>
        <OptionMenu
          title={t("{{label}}を{{action}}", { label, action: t(value === undefined ? "追加" : "変更") })}
          hideFieldLabel
          value={current?.id ?? ""}
          disabled={disabled}
          onChange={(e) => {
            const c = options.find((c) => c.id === e.target.value);
            onChange(!c ? undefined : hint.kind === "asset" ? { $asset: c.id } : { $result: c.result });
          }}
        >
          <option value="">{t("指定なし")}</option>
          {options.map((c) => (
            <option key={c.id} value={c.id} disabled={!!c.unavailableReason}>
              {c.label}
              {c.unavailableReason ? t(" · 要確認") : ""}
            </option>
          ))}
        </OptionMenu>
        {value !== undefined && (
          <button
            type="button"
            className="cfg-quiet-icon"
            disabled={disabled}
            aria-label={t("{{label}}を外す", { label })}
            onClick={() => onChange(undefined)}
          >
            <X size={12} />
          </button>
        )}
      </div>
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
    const referenceMatches =
      Array.isArray(value) && value.length
        ? alternatives.flatMap((a, i) => {
            const item = object(a) && object(a.items) ? a.items : undefined;
            const kind =
              item && object(item.properties) && object(item.properties.kind) ? item.properties.kind.const : undefined;
            return typeof kind === "string" &&
              value.every(
                (v) =>
                  object(v) && typeof v.$asset === "string" && choices.find((c) => c.id === v.$asset)?.kind === kind,
              )
              ? [i]
              : [];
          })
        : [];
    const selected =
      branch ?? (matched.length === 1 ? matched[0] : referenceMatches.length === 1 ? referenceMatches[0] : undefined);
    // A real, named union may be chosen for presentation; switching never writes.
    if (!alternatives.every((a) => object(a) && typeof a.title === "string")) return <CapabilityField {...props} />;
    const chosen = selected === undefined ? undefined : alternatives[selected];
    const base = { ...s };
    delete base.oneOf;
    delete base.anyOf;
    return (
      <div className="cfg-variant" data-capability-path={path}>
        <OptionMenu
          title={t("{{label}}の種類", { label })}
          fieldLabel={label}
          value={selected === undefined ? "" : String(selected)}
          disabled={disabled}
          onChange={(e) => setBranch(e.target.value === "" ? undefined : Number(e.target.value))}
        >
          <option value="">{t("種類を選択")}</option>
          {alternatives.map((a, i) => (
            <option key={i} value={String(i)}>
              {t(variants[(a as Record<string, string>).title] ?? (a as Record<string, string>).title)}
            </option>
          ))}
        </OptionMenu>
        {chosen !== undefined &&
          child(
            object(chosen) ? { ...base, ...chosen } : chosen,
            value,
            onChange,
            label,
            path,
            referencePath,
            required,
          )}
      </div>
    );
  }

  if (s.type === "array" || s.items !== undefined) {
    const rows = Array.isArray(value) ? value : [],
      itemSchema = (s.items ?? true) as ContractSchema,
      max = undefined as number | undefined;
    const itemReference = references.find((r) => matches(r.path, referencePath ? referencePath + ".0" : "0"));
    const minimum = typeof s.minItems === "number" ? s.minItems : undefined;
    const declaredKind =
      object(itemSchema) &&
      object(itemSchema.properties) &&
      object(itemSchema.properties.kind) &&
      typeof itemSchema.properties.kind.const === "string"
        ? itemSchema.properties.kind.const
        : undefined;
    const mediaKind = declaredKind
      ? kindTerms[declaredKind]
      : itemReference?.accepts?.length === 1
        ? kindTerms[itemReference.accepts[0]]
        : undefined;
    const selectionHint =
      mediaKind && max !== undefined
        ? t("{{kind}}を{{count}}{{unit}}選択", {
            kind: t(mediaKind),
            count: minimum === undefined || minimum === max ? max : `${minimum}-${max}`,
            unit: t(mediaKind === "画像" ? "枚" : "件"),
          })
        : undefined;
    const structured =
      object(itemSchema) &&
      (itemSchema.type === "object" || object(itemSchema.properties)) &&
      !references.some((r) => matches(r.path, referencePath ? referencePath + ".0" : "0"));
    const remove = (index: number) => {
      changeWithUndo(rows.filter((_, i) => i !== index));
      const next = rows.length - 1 ? Math.min(index, rows.length - 2) : undefined;
      setOpen(next);
      setTimeout(() => {
        if (next === undefined) add.current?.focus({ preventScroll: true });
        else root.current?.querySelector<HTMLElement>(`[data-summary-index="${next}"]`)?.focus({ preventScroll: true });
      }, 0);
    };
    return (
      <div
        ref={root}
        className={`cfg-collection ${structured ? "is-structured" : "is-media"}`}
        data-capability-path={path}
      >
        <div className="cfg-collection-heading">
          <span>
            {label}
            {required ? " *" : ""}{" "}
            <small>
              {rows.length}
              {max === undefined ? "" : ` / ${max}`}
            </small>
          </span>
          <button
            ref={add}
            type="button"
            className="cfg-quiet-button"
            disabled={disabled || (max !== undefined && rows.length >= max)}
            aria-label={t("{{label}}を追加", { label })}
            onClick={() => {
              onChange([
                ...rows,
                object(itemSchema) && itemSchema.type === "object"
                  ? {}
                  : object(itemSchema) && itemSchema.type === "array"
                    ? []
                    : null,
              ]);
              setOpen(rows.length);
              focus(rows.length);
            }}
          >
            <Plus size={12} />
            {t("追加")}
          </button>
        </div>
        {selectionHint && <small className="cfg-selection-hint">{selectionHint}</small>}
        {value !== undefined && !Array.isArray(value) && (
          <p role="status">{t("保存値を確認してください。元の値は変更していません。")}</p>
        )}
        {rows.map((item, index) => {
          const name =
            object(item) && typeof item.name === "string" && item.name.trim() ? item.name : `${label} ${index + 1}`;
          const firstError = rows.findIndex((_, i) => hasIssue(errors, `${path}.${i}`));
          const active = open === index || (open === undefined && index === firstError);
          return (
            <div key={index} className="cfg-collection-item" data-advanced-index={index}>
              {structured && (
                <div className="cfg-item-summary">
                  <OptionMenu
                    title={t("{{name}}を並び替え", { name })}
                    hideFieldLabel
                    value=""
                    selectedLabel={<GripVertical size={12} />}
                    disabled={disabled}
                    onChange={(e) => {
                      if (e.target.value === "up" || e.target.value === "down") {
                        const to = e.target.value === "up" ? -1 : 1;
                        onChange(moveCapabilityItem(rows, index, to));
                        setOpen(index + to);
                      }
                    }}
                  >
                    <option value="">
                      <GripVertical size={12} />
                    </option>
                    <option value="up" disabled={index === 0}>
                      {t("上へ移動")}
                    </option>
                    <option value="down" disabled={index === rows.length - 1}>
                      {t("下へ移動")}
                    </option>
                  </OptionMenu>
                  <button
                    data-summary-index={index}
                    className="cfg-item-disclosure"
                    type="button"
                    aria-expanded={active}
                    disabled={disabled}
                    onClick={() => setOpen(open === index ? undefined : index)}
                  >
                    <span>
                      {name}
                      <small>
                        {refsIn(item) > 0 ? t("{{count}}件の参照", { count: refsIn(item) }) : null}
                        {hasIssue(errors, `${path}.${index}`) ? t(" · 要確認") : ""}
                      </small>
                    </span>
                    {active ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </button>
                  <button
                    type="button"
                    className="cfg-quiet-icon"
                    disabled={disabled}
                    aria-label={t("{{name}}を削除", { name })}
                    onClick={() => remove(index)}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
              {(!structured || active) && (
                <div className="cfg-item-editor">
                  {child(
                    itemSchema,
                    item,
                    (next) =>
                      onChange(
                        next === undefined
                          ? rows.filter((_, i) => i !== index)
                          : rows.map((v, i) => (i === index ? next : v)),
                      ),
                    structured ? name : label,
                    `${path}.${index}`,
                    referencePath ? `${referencePath}.${index}` : depth === 0 ? "" : String(index),
                    true,
                  )}
                  {!structured && !itemReference && (
                    <button
                      type="button"
                      className="cfg-quiet-button"
                      disabled={disabled}
                      onClick={() => remove(index)}
                    >
                      {t("{{label}}を外す", { label })}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {hasUndo && (
          <button type="button" className="cfg-quiet-button" disabled={disabled} onClick={restore}>
            {t("削除を元に戻す")}
          </button>
        )}
      </div>
    );
  }

  if (s.type === "object" || object(s.properties)) {
    const properties = object(s.properties) ? s.properties : {},
      saved = object(value) ? value : {},
      requiredKeys = Array.isArray(s.required) ? (s.required as string[]) : [];
    const collectRequired = (node: unknown): string[] => {
      if (!object(node)) return [];
      return [
        ...(Array.isArray(node.required) ? node.required.filter((k): k is string => typeof k === "string") : []),
        ...["allOf", "oneOf", "anyOf"].flatMap((k) =>
          Array.isArray(node[k]) ? (node[k] as unknown[]).flatMap(collectRequired) : [],
        ),
      ];
    };
    const conditionKeys = collectRequired(s);
    const keys = Object.keys(properties),
      primary = keys.filter(
        (k) => requiredKeys.includes(k) || conditionKeys.includes(k) || hasIssue(errors, `${path}.${k}`),
      );
    const referenceKinds = (key: string) => {
      const v = saved[key];
      return (Array.isArray(v) ? v : [v]).flatMap((item) =>
        object(item) && typeof item.$asset === "string"
          ? [choices.find((c) => c.id === item.$asset)?.kind ?? "unknown"]
          : [],
      );
    };
    const visible = (key: string) => {
      const when = fieldPresentation[key]?.visibleWhenReference;
      if (!when) return true;
      return referenceKinds(when.path).includes(when.kind) || hasIssue(errors, `${path}.${key}`);
    };
    const optional = keys.filter((k) => !primary.includes(k) && visible(k));
    const inactive = keys.filter((k) => !visible(k) && Object.hasOwn(saved, k));
    const populated = optional.filter((k) => Object.hasOwn(saved, k));
    const labelFor = (key: string) => {
      const refPath = referencePath ? `${referencePath}.${key}` : key;
      return t(
        fieldPresentation[key]?.label ??
          fieldLabel(
            key,
            properties[key],
            references.find((r) => matches(r.path, refPath) || matches(r.path, refPath + ".0")),
          ),
      );
    };
    const render = (key: string) => {
      const refPath = referencePath ? `${referencePath}.${key}` : key;
      return child(
        properties[key] as ContractSchema,
        saved[key],
        (next) => {
          const copy = { ...saved };
          if (next === undefined) delete copy[key];
          else copy[key] = next;
          onChange(copy);
        },
        labelFor(key),
        `${path}.${key}`,
        refPath,
        requiredKeys.includes(key),
      );
    };
    return (
      <div className="cfg-object" data-capability-path={path}>
        {primary.map((key) => (
          <div key={key}>{render(key)}</div>
        ))}
        {optional.length > 0 && (
          <>
            <button
              type="button"
              className="cfg-more-fields"
              aria-expanded={more}
              aria-controls={id}
              onClick={() => setMore(!more)}
            >
              {more ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              {t("その他の項目")}
              {!more && populated.length > 0 && (
                <small>
                  {populated
                    .map((k) =>
                      t("{{label}}: {{summary}}", {
                        label: labelFor(k),
                        summary: refsIn(saved[k])
                          ? t("{{count}}件の参照", { count: refsIn(saved[k]) })
                          : Array.isArray(saved[k])
                            ? t("{{count}}件", { count: (saved[k] as unknown[]).length })
                            : object(saved[k])
                              ? t("保存値あり")
                              : String(saved[k]),
                      }),
                    )
                    .join(" / ")}
                </small>
              )}
            </button>
            {more && (
              <div id={id} className="cfg-optional-fields">
                {optional.map((key) => (
                  <div className={fieldPresentation[key]?.group ? "cfg-paired-scalar" : ""} key={key}>
                    {render(key)}
                  </div>
                ))}
                {[...new Set(optional.map((key) => fieldPresentation[key]?.helper).filter(Boolean))].map((helper) => (
                  <small className="cfg-group-helper" key={helper}>
                    {t(helper!)}
                  </small>
                ))}
              </div>
            )}
          </>
        )}
        {inactive.map((key) => (
          <div className="cfg-preserved-value" key={key}>
            <span>
              {t(fieldPresentation[key]?.label ?? fieldLabel(key, properties[key]))}: {String(saved[key])}
            </span>
            <small>{t("現在の参照では使いません。保存値は保持されます。")}</small>
            <button
              type="button"
              className="cfg-quiet-button"
              disabled={disabled}
              onClick={() => {
                const next = { ...saved };
                delete next[key];
                changeWithUndo(next);
              }}
            >
              {t("この値を外す")}
            </button>
          </div>
        ))}
        {Object.keys(saved)
          .filter((k) => !keys.includes(k))
          .map((key) => (
            <div key={key} className="cfg-preserved-value">
              <span>{t("保存された追加項目: {{key}}", { key })}</span>
              <code>{JSON.stringify(saved[key])}</code>
              <button
                className="cfg-quiet-button"
                type="button"
                disabled={disabled}
                onClick={() => {
                  const next = { ...saved };
                  delete next[key];
                  changeWithUndo(next);
                }}
              >
                {t("この項目を外す")}
              </button>
            </div>
          ))}
      </div>
    );
  }

  if (s.type === "string" && !s.enum && s.const === undefined)
    return (
      <CapabilityTextField
        label={label}
        path={path}
        type={s.format === "uri" ? "url" : "text"}
        value={value}
        disabled={disabled}
        required={required}
        nested={depth > 0}
        multiline={/\.(description|prompt)$/.test(path)}
        onChange={onChange}
      />
    );
  return (
    <div className="cfg-scalar-fallback">
      <CapabilityField {...props} />
    </div>
  );
}
