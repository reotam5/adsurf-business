import { useRef } from "react";
import { useEditor } from "../../editor/use-editor.js";
// VED host chrome localization (DSN visual pass): visible chrome labels run
// through the host's shared i18next instance (JA keys, EN values in
// apps/web i18n.ts).
import { useTranslation } from "react-i18next";
import { NumberField } from "../../components/ui/number-field.js";
import { Switch } from "../../components/ui/switch.js";
import { HugeiconsIcon } from "@hugeicons/react";
import { DashboardSpeed02Icon } from "@hugeicons/core-free-icons";
import { buildConstantRetime } from "../../retime/index.js";
import {
  DEFAULT_RETIME_RATE,
  MIN_RETIME_RATE,
  MAX_RETIME_RATE,
  clampRetimeRate,
  canMaintainPitch,
} from "../../retime/rate.js";
import type { AudioElement, VideoElement } from "../../timeline/index.js";
import {
  Section,
  SectionContent,
  SectionField,
  SectionFields,
  SectionHeader,
  SectionTitle,
} from "../../components/section.js";
import { usePropertyDraft } from "../../components/editor/panels/properties/hooks/use-property-draft.js";
import { formatNumberForDisplay, getFractionDigitsForStep, snapToStep } from "../../utils/math.js";

const SPEED_STEP = 0.01;
const SPEED_FRACTION_DIGITS = getFractionDigitsForStep({ step: SPEED_STEP });

function rateToDisplay({ rate }: { rate: number }): string {
  return formatNumberForDisplay({
    value: rate,
    fractionDigits: SPEED_FRACTION_DIGITS,
  });
}

function parseSpeedInput({ input }: { input: string }): number | null {
  const parsed = parseFloat(input);
  if (Number.isNaN(parsed)) return null;
  return clampRetimeRate({
    rate: snapToStep({ value: parsed, step: SPEED_STEP }),
  });
}

function buildRetime({ rate, maintainPitch }: { rate: number; maintainPitch: boolean }) {
  if (rate === DEFAULT_RETIME_RATE && !maintainPitch) return undefined;
  return buildConstantRetime({ rate, maintainPitch });
}

export function SpeedTab({ element, trackId }: { element: AudioElement | VideoElement; trackId: string }) {
  const { t } = useTranslation();
  const editor = useEditor();
  const rate = clampRetimeRate({
    rate: element.retime?.rate ?? DEFAULT_RETIME_RATE,
  });
  const isPitchPreserveAvailable = canMaintainPitch({ rate });
  const maintainPitch = element.retime?.maintainPitch ?? false;
  const pendingRateRef = useRef(rate);

  const commitRetime = ({
    rate: nextRate,
    maintainPitch: nextMaintainPitch,
  }: {
    rate: number;
    maintainPitch: boolean;
  }) => {
    editor.timeline.updateElementRetime({
      trackId,
      elementId: element.id,
      retime: buildRetime({ rate: nextRate, maintainPitch: nextMaintainPitch }),
    });
  };

  const speedDraft = usePropertyDraft({
    displayValue: rateToDisplay({ rate }),
    parse: (input) => parseSpeedInput({ input }),
    onPreview: (nextRate) => {
      pendingRateRef.current = nextRate;
      editor.timeline.previewElements({
        updates: [
          {
            trackId,
            elementId: element.id,
            updates: {
              retime: buildRetime({ rate: nextRate, maintainPitch }),
            },
          },
        ],
      });
    },
    onCommit: () => {
      commitRetime({ rate: pendingRateRef.current, maintainPitch });
    },
  });

  return (
    <Section collapsible sectionKey={`${element.id}:speed`}>
      <SectionHeader>
        <SectionTitle>Speed</SectionTitle>
      </SectionHeader>
      <SectionContent>
        <SectionFields>
          <SectionField label={t("速度")}>
            <NumberField
              icon={<HugeiconsIcon icon={DashboardSpeed02Icon} />}
              value={speedDraft.displayValue}
              suffix="x"
              scrubRanges={[
                { from: 0.01, to: 1, pixelsPerUnit: 160 },
                { from: 1, to: 5, pixelsPerUnit: 48 },
              ]}
              scrubClamp={{ min: MIN_RETIME_RATE, max: MAX_RETIME_RATE }}
              onFocus={() => {
                pendingRateRef.current = rate;
                speedDraft.onFocus();
              }}
              onChange={speedDraft.onChange}
              onBlur={speedDraft.onBlur}
              onScrub={speedDraft.scrubTo}
              onScrubEnd={speedDraft.commitScrub}
              onReset={() => commitRetime({ rate: DEFAULT_RETIME_RATE, maintainPitch })}
              isDefault={rate === DEFAULT_RETIME_RATE}
            />
          </SectionField>
          <div className="flex items-center justify-between">
            <span className="text-sm">{t("ピッチを変更")}</span>
            <Switch
              checked={!maintainPitch}
              disabled={!isPitchPreserveAvailable}
              onCheckedChange={(checked) => commitRetime({ rate, maintainPitch: !checked })}
            />
          </div>
        </SectionFields>
      </SectionContent>
    </Section>
  );
}
