import { registeredResultName } from "../../../api/src/node-studio/registered-result.js";
import { CapabilityNumberControl } from "./capability-number-control";
import { useEffect, useLayoutEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  CapabilityContract,
  CapabilityContext,
  CapabilityIssue,
  ContractSetting,
} from "../lib/capability-contract";
import { capabilityConditionState, resolveCapabilityMode } from "../lib/capability-contract";
import type { CapabilityChoice } from "./capability-preview";
import { CapabilityField } from "./capability-field";
import { type AdvancedFieldPresentation, CapabilityAdvancedField } from "./capability-advanced-field";
import { OptionMenu } from "./option-menu";
import { capabilityControlInventory } from "./capability-control-inventory";
import { capabilityPresentationSchema, capabilityModeFieldSchema } from "./capability-schema-view";
import {
  adoptCapabilityConfiguration,
  changeCapabilityInput,
  changeCapabilityMode,
  changeCapabilitySetting,
  hasExplicitCapabilityConfiguration,
} from "./capability-configuration";
import { capabilityFieldIssueLabel, capabilityIssueNeedsAttention } from "./capability-messages";
import "./capability-controls.css";
import "./capability-compact-controls.css";
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const normalize = (path: string) => path.replace(/^\//, "").replaceAll("/", ".");

const labels: Record<string, string> = {
  width: "幅（ピクセル）",
  height: "高さ（ピクセル）",
  aspect_ratio: "画像比率",
  duration: "長さ（秒）",
  resolution: "解像度",
  keep_original_sound: "元音声を保持",
  enable_safety_checker: "安全性チェック",
  nsfw_checker: "追加コンテンツフィルター",
  moderation: "モデレーション",
  negative_prompt: "ネガティブプロンプト",
  size: "フレームサイズ",
  frame_count: "フレーム数",
  frame_duration_ms: "1フレームの長さ（ミリ秒）",
  svg: "SVG設定",
  markup: "編集指示画像URL",
  expand_prompt: "プロンプトを補完",
  bbox_list: "編集する範囲",
  color_palette: "配色",
  enable_sequential: "連続した画像を生成",
  watermark: "透かし",
  seed: "シード",
};

const lead = ["aspectRatio", "aspect", "duration", "resolution", "size"];

export type CompactCapabilityProps = {
  connectedInputs?: Record<string, { edgeId: string; label: string; sourceId: string }[]>;
  onDisconnect?: (edgeId: string, sourceId: string, role: string) => void;
  contract: CapabilityContract;
  legacyParameters: Record<string, unknown>;
  parameters: Record<string, unknown>;
  context: CapabilityContext;
  issues: CapabilityIssue[];
  choices: CapabilityChoice[];
  expanded: boolean;
  disabled?: boolean;
  reveal?: number;
  onChange: (next: Record<string, unknown>) => void;
  onAttentionChange?: (value: boolean) => void;
};

export function CapabilityCompactControls(props: CompactCapabilityProps) {
  const {
    contract,
    legacyParameters,
    parameters,
    context,
    issues,
    choices,
    expanded,
    disabled,
    onChange,
    reveal,
    onAttentionChange,
  } = props;
  const { t } = useTranslation();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [advanced, setAdvanced] = useState(false);
  const [undo, setUndo] = useState<Record<string, unknown>>();
  const [resetConfirmed, setResetConfirmed] = useState(false);
  const explicit = hasExplicitCapabilityConfiguration(parameters);
  const inventory = capabilityControlInventory(legacyParameters, contract, parameters);
  const ordinary = inventory.controls
    .map((c) => ({ ...c, setting: contract.settings.find((s) => s.key === c.settingKey)! }))
    .sort((a, b) => {
      const rank = (key: string) => (lead.includes(key) ? lead.indexOf(key) : lead.length);
      return rank(a.legacyKey) - rank(b.legacyKey);
    });
  const shown = ordinary;
  const ordinaryKeys = inventory.ordinaryKeys;
  const storedInputs = record(parameters.capabilityInputs) ? parameters.capabilityInputs : {};
  // Flat media bindings stay at their sockets. Structured/nested roles and
  // already saved inline bindings keep a real authoring/recovery path here.
  const extraRoles = contract.roles.filter(
    (r) => r.kind === "structured" || r.presentation?.kind === "registered" || r.presentation?.kind === "webpage",
  );
  const unknownMode = !!context.mode && !contract.modes.some((mode) => mode.id === context.mode);
  const modeChoices = unknownMode
    ? contract.modes.map((mode) => mode.id)
    : resolveCapabilityMode(contract, context, "preview").candidates;
  const showMode = unknownMode || modeChoices.length > 1;
  const extras =
    inventory.additionalSettings.length > 0 ||
    extraRoles.some((r) => !registeredResultName(contract, r.role)) ||
    showMode;
  const emit = (next: Record<string, unknown>) => {
    if (!disabled) onChange(next);
  };
  useEffect(() => {
    if (explicit)
      onAttentionChange?.(issues.some((i) => i.severity !== "unverified" && !/^\/?prompt(?:[./]|$)/.test(i.path)));
  }, [explicit, JSON.stringify(issues), onAttentionChange]);
  const reset = (next: Record<string, unknown>) => {
    setUndo(parameters);
    emit(next);
  };
  const resetButton = (label: string, next: () => Record<string, unknown>) => (
    <button
      className="cfg-field-reset"
      type="button"
      disabled={disabled}
      title={t("{{label}}を指定なしに戻す", { label: t(label) })}
      aria-label={t("{{label}}を指定なしに戻す", { label: t(label) })}
      onClick={() => reset(next())}
    >
      ↺
    </button>
  );
  const close = () => {
    if (body.current?.contains(document.activeElement)) toggle.current?.focus({ preventScroll: true });
    setAdvanced(false);
  };
  useEffect(() => {
    if (!expanded) close();
  }, [expanded]);
  useLayoutEffect(() => {
    if (!reveal || !explicit) return;
    const issue = issues.find(capabilityIssueNeedsAttention);
    if (!issue) return;
    const path = normalize(issue.path || issue.paths?.[0] || ""),
      key = path.split(".")[1];
    const socketRole = path.startsWith("roles.") && !extraRoles.some((r) => r.role === key);
    if (socketRole) {
      const node = root.current?.closest(".anode");
      const socket = Array.from(node?.querySelectorAll<HTMLElement>("[data-capability-role]") ?? []).find(
        (e) => e.dataset.capabilityRole === key,
      );
      socket?.focus({ preventScroll: true });
      return;
    }

    if (!ordinaryKeys.includes(key) && !path.startsWith("prompt")) setAdvanced(true);
    const timer = setTimeout(() => {
      const fields = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-capability-path]") ?? []);
      const field = fields
        .filter((e) => {
          const p = e.dataset.capabilityPath;
          return p && (p === path || path.startsWith(p + "."));
        })
        .sort((a, b) => (b.dataset.capabilityPath?.length ?? 0) - (a.dataset.capabilityPath?.length ?? 0))[0];
      const target = field?.querySelector<HTMLElement>(
        "input:not(:disabled),textarea:not(:disabled),select:not(:disabled),button:not(:disabled)",
      );
      target?.focus({ preventScroll: true });
    }, 0);
    return () => clearTimeout(timer);
  }, [reveal]);
  const messages = (path: string) =>
    issues
      .filter((i) => {
        return [i.path, ...(i.paths ?? [])].some((raw) => {
          const p = normalize(raw);
          return p === path || p.startsWith(path + ".");
        });
      })
      .map((issue, index) => (
        <p
          className={issue.severity === "unverified" ? "capability-unverified" : "capability-error"}
          key={index}
          role="status"
        >
          {capabilityFieldIssueLabel(issue, undefined, undefined, context, contract)}
        </p>
      ));
  const field = (setting: ContractSetting) => {
    // Visibility only. Saved values and provider dispatch remain unchanged.
    const active = capabilityConditionState(setting.when, context, "preview") !== "no-match";
    const present = Object.hasOwn(context.settings, setting.key);
    if (!active) return null;
    return (
      <div className="cfg-field-wrap" key={setting.key} data-capability-group={`settings.${setting.key}`}>
        <CapabilityField
          label={t(labels[setting.key] ?? setting.label)}
          path={`settings.${setting.key}`}
          schema={capabilityModeFieldSchema(contract.schema, context.mode, "settings", setting.key, setting.schema)}
          value={context.settings[setting.key]}
          choices={choices}
          disabled={disabled || !active}
          onChange={(v) => emit(changeCapabilitySetting(parameters, setting.key, v))}
        />
        {present &&
          resetButton(labels[setting.key] ?? setting.label, () =>
            changeCapabilitySetting(parameters, setting.key, undefined),
          )}
        {!active && present && <small>{t("このモードでは使いません。保存値は保持されます。")}</small>}
        {messages(`settings.${setting.key}`)}
      </div>
    );
  };
  const ordinaryField = (setting: ContractSetting, legacyKey: string, advancedField = false) => {
    // Visibility only. Saved values and provider dispatch remain unchanged.
    const active = capabilityConditionState(setting.when, context, "preview") !== "no-match";
    const present = Object.hasOwn(context.settings, setting.key);
    if (!active) return null;
    const schema = capabilityPresentationSchema(
      capabilityModeFieldSchema(contract.schema, context.mode, "settings", setting.key, setting.schema),
    );
    const s = record(schema) ? schema : {};
    const legacySpec = advancedField
      ? ((Array.isArray(legacyParameters.advanced) ? legacyParameters.advanced : []) as Record<string, unknown>[]).find(
          (s) => s.key === legacyKey,
        )
      : legacyParameters[legacyKey];
    const legacyValues = advancedField && record(parameters.advanced) ? parameters.advanced : parameters;
    const value = explicit
      ? context.settings[setting.key]
      : (legacyValues[legacyKey] ?? (record(legacySpec) ? legacySpec.default : undefined));
    const shownPresent = explicit ? present : value !== undefined;
    const title = t(
      labels[setting.key] ??
        (advancedField && record(legacySpec) && typeof legacySpec.label === "string"
          ? legacySpec.label
          : ((
              {
                aspectRatio: "アスペクト比",
                resolution: "解像度",
                duration: "長さ（秒）",
                generateAudio: "音声を生成",
                outputFormat: "出力形式",
                numImages: "枚数",
                quality: "品質",
                sunoModel: "BGMモデル",
                negativeTags: "除外タグ",
              } as Record<string, string>
            )[legacyKey] ??
            labels[setting.key] ??
            setting.label)),
    );
    const values = Array.isArray(s.enum) ? s.enum : s.type === "boolean" ? [false, true] : undefined;
    if (!values && s.type !== "integer" && s.type !== "number" && s.type !== "string") return field(setting);
    const update = (next: unknown) => {
      if (explicit) {
        emit(changeCapabilitySetting(parameters, setting.key, next));
        return;
      }

      const values = { ...(advancedField && record(parameters.advanced) ? parameters.advanced : parameters) };
      values[legacyKey] = next;
      emit(advancedField ? { ...parameters, advanced: values } : values);
    };
    return (
      <span
        key={setting.key}
        className="param-control"
        data-capability-group={`settings.${setting.key}`}
        data-capability-path={`settings.${setting.key}`}
      >
        <span className="cfg-basic-label">{title}</span>
        {values ? (
          <OptionMenu
            stableWidth
            title={title}
            disabled={disabled || !active}
            value={shownPresent ? String(values.findIndex((v) => Object.is(v, value))) : ""}
            selectedLabel={
              shownPresent && !values.some((v) => Object.is(v, value))
                ? t("保存値: {{value}}", { value: String(value) })
                : shownPresent
                  ? undefined
                  : t("指定なし")
            }
            onChange={(e) => update(e.target.value === "" ? undefined : values[Number(e.target.value)])}
          >
            <option value="">{t("指定なし")}</option>
            {values.map((v, index) => (
              <option key={index} value={String(index)}>
                {typeof v === "boolean"
                  ? v
                    ? t("オン")
                    : t("オフ")
                  : legacyKey === "duration"
                    ? t("{{value}}秒", { value: String(v) })
                    : legacyKey === "numImages"
                      ? t("{{value}}枚", { value: String(v) })
                      : t(String(v))}
              </option>
            ))}
          </OptionMenu>
        ) : s.type === "integer" || s.type === "number" ? (
          <CapabilityNumberControl
            title={title}
            integer={s.type === "integer"}
            value={value}
            spec={record(legacySpec) ? legacySpec : s}
            disabled={disabled || !active}
            seconds={legacyKey === "duration"}
            onChange={update}
          />
        ) : s.type === "string" ? (
          <input
            className="cfg-basic-text nodrag"
            aria-label={title}
            title={title}
            type="text"
            value={typeof value === "string" ? value : ""}
            placeholder={t("指定なし")}
            disabled={disabled || !active}
            onChange={(e) => update(e.target.value === "" ? undefined : e.target.value)}
          />
        ) : (
          field(setting)
        )}
        {!active && present && resetButton(title, () => changeCapabilitySetting(parameters, setting.key, undefined))}
        {!active && present && <small>{t("このモードでは使いません。保存値は保持されます。")}</small>}
        {messages(`settings.${setting.key}`)}
      </span>
    );
  };
  const damaged = explicit && (!record(parameters.capabilitySettings) || !record(parameters.capabilityInputs));
  return (
    <div ref={root} className={`capability-compact-controls nodrag nopan nowheel${expanded ? " cfg-organized" : ""}`}>
      {!damaged && (
        <div className="cfg-basic-grid">{shown.map((c) => ordinaryField(c.setting, c.legacyKey, c.advanced))}</div>
      )}
      {contract.roles
        .filter((role) => registeredResultName(contract, role.role))
        .flatMap((role) => {
          const saved = Array.isArray(storedInputs[role.role]) ? (storedInputs[role.role] as unknown[]) : [];
          return saved.flatMap((v, index) =>
            record(v) && record(v.$result)
              ? []
              : [
                  <div className="cfg-media-row" key={`${role.role}-repair-${index}`} role="status">
                    <span>{t("未指定の保存参照があります。使わない場合は外してください。")}</span>
                    <button
                      type="button"
                      className="cfg-quiet-icon"
                      disabled={disabled}
                      aria-label={t("未指定の保存参照 {{index}}を外す", { index: index + 1 })}
                      onClick={() =>
                        reset(
                          changeCapabilityInput(
                            parameters,
                            role.role,
                            saved.filter((_, i) => i !== index),
                          ),
                        )
                      }
                    >
                      ×
                    </button>
                  </div>,
                ],
          );
        })}
      {undo && (
        <button
          type="button"
          className="capability-undo"
          disabled={disabled}
          onClick={() => {
            emit(undo);
            setUndo(undefined);
          }}
        >
          {t("指定なしへの変更を元に戻す")}
        </button>
      )}
      {expanded && extras && (
        <section className="cfg-advanced-section">
          <button
            ref={toggle}
            className="cfg-advanced-toggle"
            type="button"
            aria-expanded={advanced}
            aria-controls={id}
            onClick={() => (advanced ? close() : setAdvanced(true))}
          >
            {advanced ? <ChevronUp size={11} /> : <ChevronDown size={11} />}{" "}
            {advanced ? t("詳細設定を閉じる") : t("詳細設定")}
          </button>
          <div id={id} ref={body} className="capability-details cfg-advanced-body" hidden={!advanced}>
            {damaged ? (
              <div role="status">
                <p>{t("保存された設定を確認できません。保存値は変更していません。")}</p>
                <button type="button" disabled={disabled} onClick={() => setResetConfirmed(true)}>
                  {t("新しい設定の再入力を確認")}
                </button>
                {resetConfirmed && (
                  <>
                    <p>{t("新しい設定と入力を空にします。元の保存値はそのまま残ります。")}</p>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => reset({ ...parameters, capabilitySettings: {}, capabilityInputs: {} })}
                    >
                      {t("新しい設定と入力を空にする")}
                    </button>
                  </>
                )}
              </div>
            ) : !explicit ? (
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  const mode = contract.defaultMode ?? contract.modes[0]?.id;
                  if (mode) emit(adoptCapabilityConfiguration(parameters, mode, contract));
                }}
              >
                {t("追加設定を使う（これまでの保存値は消えませんが、この設定では使われません）")}
              </button>
            ) : (
              <>
                {showMode && (
                  <div className="cfg-mode-field">
                    <span className="cfg-basic-label">{t("モード")}</span>
                    <OptionMenu
                      title={t("モード")}
                      fieldLabel={t("モード")}
                      value={context.mode}
                      disabled={disabled}
                      onChange={(e) => emit(changeCapabilityMode(parameters, e.target.value, contract))}
                    >
                      {unknownMode && (
                        <option value={context.mode} disabled>
                          {t("保存されたモードは使えません。選び直してください。")}
                        </option>
                      )}
                      {contract.modes
                        .filter((mode) => modeChoices.includes(mode.id))
                        .map((mode) => (
                          <option key={mode.id} value={mode.id}>
                            {t(mode.label)}
                          </option>
                        ))}
                    </OptionMenu>
                  </div>
                )}
                {inventory.additionalSettings.map(field)}
                {extraRoles.map((role) => {
                  const active = capabilityConditionState(role.when, context, "preview") !== "no-match";
                  const present = Object.hasOwn(storedInputs, role.role);
                  if (!active) return null;
                  if (registeredResultName(contract, role.role)) return null;
                  return (
                    <section key={role.role} data-capability-group={`roles.${role.role}`}>
                      <CapabilityAdvancedField
                        label={t(
                          role.label === "Elements"
                            ? "エレメント"
                            : role.label === "Shots"
                              ? "ショット"
                              : role.label === "Keyframes"
                                ? "キーフレーム"
                                : role.label === "Voices"
                                  ? "ボイス"
                                  : role.presentation?.kind === "registered"
                                    ? role.presentation.references?.some((r) => r.resultName === "characterId")
                                      ? "登録済みキャラクター"
                                      : role.presentation.references?.some((r) => r.resultName === "audioId")
                                        ? "登録済み音声"
                                        : role.label
                                    : role.label,
                        )}
                        path={`roles.${role.role}`}
                        schema={capabilityModeFieldSchema(
                          contract.schema,
                          context.mode,
                          "roles",
                          role.role,
                          role.schema,
                        )}
                        fieldPresentation={
                          record(legacyParameters.capabilityFieldPresentation)
                            ? (legacyParameters.capabilityFieldPresentation[role.role] as Record<
                                string,
                                AdvancedFieldPresentation
                              >)
                            : undefined
                        }
                        value={storedInputs[role.role]}
                        references={role.presentation?.references}
                        choices={choices}
                        errors={issues
                          .filter(capabilityIssueNeedsAttention)
                          .flatMap((i) => [i.path, ...(i.paths ?? [])])
                          .map(normalize)}
                        disabled={disabled || !active}
                        onChange={(value) =>
                          emit(changeCapabilityInput(parameters, role.role, Array.isArray(value) ? value : undefined))
                        }
                      />
                      {present && role.presentation?.kind !== "registered" && (
                        <details className="cfg-collection-actions">
                          <summary aria-label={t("{{label}}の操作", { label: t(role.label) })}>{t("操作")}</summary>
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => reset(changeCapabilityInput(parameters, role.role, undefined))}
                          >
                            {t("{{label}}の保存入力をすべて外す", { label: t(role.label) })}
                          </button>
                        </details>
                      )}
                      {!active && present && <small>{t("このモードでは使いません。保存値は保持されます。")}</small>}
                      {messages(`roles.${role.role}`)}
                    </section>
                  );
                })}
                {issues
                  .filter((i) => !i.path || !/^\/?(settings|roles)[./]/.test(i.path))
                  .map((issue, index) => (
                    <p key={index} role="status">
                      {capabilityFieldIssueLabel(issue, undefined, undefined, context, contract)}
                    </p>
                  ))}
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
