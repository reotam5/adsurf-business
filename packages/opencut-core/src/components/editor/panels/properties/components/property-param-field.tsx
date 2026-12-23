"use client";

import type { ParamDefinition, NumberParamDefinition, ParamValue } from "../../../../../params/index.js";
import { formatNumberForDisplay, getFractionDigitsForStep, snapToStep } from "../../../../../utils/math.js";
import { SectionField } from "../../../../section.js";
import { NumberField } from "../../../../ui/number-field.js";
import { Switch } from "../../../../ui/switch.js";
import { ColorPicker } from "../../../../ui/color-picker.js";
// VED font integration: font params use the real FontPicker (font atlas +
// license-notice footer), the same control the masks tab uses - not a
// free-text input. The notice links stay one click from the font choice on
// the primary text-inspector path.
import { FontPicker } from "../../../../ui/font-picker.js";
import { useTranslation } from "react-i18next";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../../ui/select.js";
import { usePropertyDraft } from "../hooks/use-property-draft.js";
import { KeyframeToggle } from "./keyframe-toggle.js";
import { Textarea } from "../../../../ui/textarea.js";

export function PropertyParamField({
  param,
  value,
  onPreview,
  onCommit,
  keyframe,
}: {
  param: ParamDefinition;
  value: ParamValue;
  onPreview: (value: ParamValue) => void;
  onCommit: () => void;
  keyframe?: {
    isActive: boolean;
    isDisabled: boolean;
    onToggle: () => void;
  };
}) {
  const { t } = useTranslation();
  return (
    <SectionField
      label={t(param.label)}
      beforeLabel={
        keyframe && param.keyframable !== false ? (
          <KeyframeToggle
            isActive={keyframe.isActive}
            isDisabled={keyframe.isDisabled}
            title={t("{{label}} のキーフレームを切り替え", {
              label: t(param.label),
            })}
            onToggle={keyframe.onToggle}
          />
        ) : undefined
      }
    >
      <div className="w-full min-w-0">
        <ParamInput param={param} value={value} onPreview={onPreview} onCommit={onCommit} />
        {param.key === "volume" && param.type === "number" && (
          <p className="mt-1 text-xs leading-snug text-muted-foreground">
            {t("0 dBは元の音量です。負の値で小さく、正の値で大きくなります。無音にするにはミュートを使ってください。")}
          </p>
        )}
      </div>
    </SectionField>
  );
}

function ParamInput({
  param,
  value,
  onPreview,
  onCommit,
}: {
  param: ParamDefinition;
  value: ParamValue;
  onPreview: (value: ParamValue) => void;
  onCommit: () => void;
}) {
  const { t } = useTranslation();
  if (param.type === "number") {
    return (
      <NumberParamField
        param={param}
        value={typeof value === "number" ? value : Number(value)}
        onPreview={onPreview}
        onCommit={onCommit}
      />
    );
  }

  if (param.type === "boolean") {
    return (
      <Switch
        checked={Boolean(value)}
        onCheckedChange={(checked) => {
          onPreview(checked);
          onCommit();
        }}
      />
    );
  }

  if (param.type === "select") {
    return (
      <Select
        value={String(value)}
        onValueChange={(selected) => {
          onPreview(selected);
          onCommit();
        }}
      >
        <SelectTrigger className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {param.options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {t(option.label)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  if (param.type === "color") {
    return (
      <ColorPicker
        value={String(value).replace(/^#/, "").toUpperCase()}
        onChange={(color) => onPreview(`#${color}`)}
        onChangeEnd={(color) => {
          onPreview(`#${color}`);
          onCommit();
        }}
      />
    );
  }

  if (param.type === "text") {
    return (
      <Textarea value={String(value)} onChange={(event) => onPreview(event.currentTarget.value)} onBlur={onCommit} />
    );
  }

  if (param.type === "font") {
    return (
      <FontPicker
        defaultValue={String(value)}
        onValueChange={(family) => {
          onPreview(family);
          onCommit();
        }}
      />
    );
  }

  return null;
}

function NumberParamField({
  param,
  value,
  onPreview,
  onCommit,
}: {
  param: NumberParamDefinition;
  value: number;
  onPreview: (value: number) => void;
  onCommit: () => void;
}) {
  const { min, max, step, displayMultiplier = 1 } = param;
  const displayValue = value * displayMultiplier;
  const clampDisplayValue = (nextDisplayValue: number) =>
    Math.max(min, max !== undefined ? Math.min(max, nextDisplayValue) : nextDisplayValue);

  const previewFromDisplay = (displayVal: number) => {
    const clamped = clampDisplayValue(snapToStep({ value: displayVal, step }));
    onPreview(clamped / displayMultiplier);
  };

  const maxFractionDigits = getFractionDigitsForStep({ step });

  const draft = usePropertyDraft({
    displayValue: formatNumberForDisplay({
      value: displayValue,
      maxFractionDigits,
    }),
    parse: (input) => {
      const parsed = parseFloat(input);
      if (Number.isNaN(parsed)) return null;
      return clampDisplayValue(snapToStep({ value: parsed, step }));
    },
    onPreview: previewFromDisplay,
    onCommit,
  });

  const handleReset = () => {
    onPreview(param.default);
    onCommit();
  };

  return (
    <NumberField
      icon={param.shortLabel}
      value={draft.displayValue}
      dragSensitivity="slow"
      isDefault={value === param.default}
      onFocus={draft.onFocus}
      onChange={draft.onChange}
      onBlur={draft.onBlur}
      onScrub={previewFromDisplay}
      onScrubEnd={onCommit}
      onReset={handleReset}
    />
  );
}
