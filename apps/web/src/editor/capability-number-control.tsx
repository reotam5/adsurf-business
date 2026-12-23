import { useState } from "react";
import { useTranslation } from "react-i18next";
import { OptionMenu } from "./option-menu";
type Props = {
  title: string;
  value: unknown;
  integer: boolean;
  spec?: Record<string, unknown>;
  disabled?: boolean;
  seconds?: boolean;
  onChange: (value: number | undefined) => void;
};

/** Numeric presentation suggestions are not validation. Custom values stay available. */
export function CapabilityNumberControl({ title, value, integer, spec = {}, disabled, seconds, onChange }: Props) {
  const { t } = useTranslation();
  const [custom, setCustom] = useState(false);
  const min = typeof spec.min === "number" ? spec.min : typeof spec.minimum === "number" ? spec.minimum : undefined;
  const max = typeof spec.max === "number" ? spec.max : typeof spec.maximum === "number" ? spec.maximum : undefined;
  const step = typeof spec.step === "number" && spec.step > 0 ? spec.step : 1;
  const auto = typeof spec.auto === "number" ? spec.auto : undefined;
  const choices: number[] = [];
  if (
    min !== undefined &&
    max !== undefined &&
    Number.isFinite(min) &&
    Number.isFinite(max) &&
    (max - min) / step <= 60
  )
    for (let n = min; n <= max + step / 100; n += step) choices.push(Number(n.toFixed(8)));
  const valueLabels =
    spec.valueLabels && typeof spec.valueLabels === "object" && !Array.isArray(spec.valueLabels)
      ? (spec.valueLabels as Record<string, unknown>)
      : {};
  const format = (n: number) =>
    typeof valueLabels[String(n)] === "string"
      ? t(valueLabels[String(n)] as string)
      : auto !== undefined && n === auto
        ? t("自動")
        : seconds
          ? t("{{value}}秒", { value: String(n) })
          : String(n);
  if (custom)
    return (
      <input
        className="param-num cfg-custom-number"
        aria-label={t("{{label}}のカスタム値", { label: title })}
        autoFocus
        disabled={disabled}
        type="number"
        step={integer ? 1 : "any"}
        defaultValue={typeof value === "number" ? value : ""}
        placeholder={t("指定なし")}
        onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.valueAsNumber)}
        onBlur={() => setCustom(false)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            setCustom(false);
          }
        }}
      />
    );
  const current = typeof value === "number" ? String(value) : "";
  return (
    <OptionMenu
      stableWidth
      title={title}
      disabled={disabled}
      value={current}
      selectedLabel={typeof value === "number" ? format(value) : t("指定なし")}
      onChange={(e) => {
        if (e.target.value === "custom") setCustom(true);
        else onChange(e.target.value === "" ? undefined : Number(e.target.value));
      }}
    >
      <option value="">{t("指定なし")}</option>
      {auto !== undefined && !choices.includes(auto) && <option value={String(auto)}>{t("自動")}</option>}
      {choices.map((n) => (
        <option key={n} value={String(n)}>
          {format(n)}
        </option>
      ))}
      {typeof value === "number" && !choices.includes(value) && value !== auto && (
        <option data-sizing-exclude value={String(value)}>
          {format(value)}
        </option>
      )}
      <option value="custom">{t("カスタム値")}</option>
    </OptionMenu>
  );
}
