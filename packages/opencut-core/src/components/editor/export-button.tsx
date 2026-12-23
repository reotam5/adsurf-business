"use client";

import { useState } from "react";
import { TransitionTopIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.js";
import { Button } from "../ui/button.js";
import { Label } from "../ui/label.js";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group.js";
import { Progress } from "../ui/progress.js";
import { Checkbox } from "../ui/checkbox.js";
import { cn } from "../../utils/ui.js";
import { getExportMimeType, getExportFileExtension, downloadBuffer } from "../../export/index.js";
import { Check, Copy, Download, RotateCcw } from "lucide-react";
import {
  EXPORT_FORMAT_VALUES,
  EXPORT_QUALITY_VALUES,
  type ExportFormat,
  type ExportQuality,
} from "../../export/index.js";
import { Section, SectionContent, SectionHeader, SectionTitle } from "../section.js";
import { useEditor } from "../../editor/use-editor.js";
import { DEFAULT_EXPORT_OPTIONS } from "../../export/defaults.js";
// VED host chrome localization (DSN visual pass): visible chrome runs
// through the host's shared i18next instance (JA keys, EN values in
// apps/web i18n.ts) - same pattern as the VED shell, no mixed-locale UI.
import { useTranslation } from "react-i18next";

function isExportFormat(value: string): value is ExportFormat {
  return EXPORT_FORMAT_VALUES.some((formatValue) => formatValue === value);
}

function isExportQuality(value: string): value is ExportQuality {
  return EXPORT_QUALITY_VALUES.some((qualityValue) => qualityValue === value);
}

export function ExportButton() {
  const [isExportPopoverOpen, setIsExportPopoverOpen] = useState(false);
  const editor = useEditor();
  const activeProject = useEditor((e) => e.project.getActiveOrNull());
  const hasProject = !!activeProject;
  const { t } = useTranslation();

  const handlePopoverOpenChange = ({ open }: { open: boolean }) => {
    if (!open) {
      editor.project.cancelExport();
      editor.project.clearExportState();
    }

    setIsExportPopoverOpen(open);
  };

  return (
    <Popover open={isExportPopoverOpen} onOpenChange={(open) => handlePopoverOpenChange({ open })}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            // House primary treatment (DSN visual pass): monochrome black
            // primary, not the upstream blue gradient.
            "flex items-center gap-1.5 rounded-md bg-black px-[0.12rem] py-[0.12rem] text-white",
            hasProject ? "cursor-pointer" : "cursor-not-allowed opacity-50",
          )}
          onClick={hasProject ? () => setIsExportPopoverOpen(true) : undefined}
          disabled={!hasProject}
          onKeyDown={(event) => {
            if (hasProject && (event.key === "Enter" || event.key === " ")) {
              event.preventDefault();
              setIsExportPopoverOpen(true);
            }
          }}
        >
          <div className="relative flex items-center gap-1.5 rounded-[0.6rem] bg-black px-4 py-1 shadow-[0_1px_3px_0px_rgba(0,0,0,0.65)]">
            <HugeiconsIcon icon={TransitionTopIcon} className="z-50 size-3.5" />
            <span className="z-50 text-[0.875rem]">{t("書き出し")}</span>
          </div>
        </button>
      </PopoverTrigger>
      {hasProject && <ExportPopover onOpenChange={setIsExportPopoverOpen} />}
    </Popover>
  );
}

function ExportPopover({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  const editor = useEditor();
  const activeProject = useEditor((e) => e.project.getActive());
  const exportState = useEditor((e) => e.project.getExportState());
  const { isExporting, progress, result: exportResult } = exportState;
  const [format, setFormat] = useState<ExportFormat>(DEFAULT_EXPORT_OPTIONS.format);
  const [quality, setQuality] = useState<ExportQuality>(DEFAULT_EXPORT_OPTIONS.quality);
  const [shouldIncludeAudio, setShouldIncludeAudio] = useState<boolean>(DEFAULT_EXPORT_OPTIONS.includeAudio ?? true);

  const handleExport = async () => {
    if (!activeProject) return;

    const result = await editor.project.export({
      options: {
        format,
        quality,
        fps: activeProject.settings.fps,
        includeAudio: shouldIncludeAudio,
      },
    });

    if (result.cancelled) {
      editor.project.clearExportState();
      return;
    }

    if (result.success && result.buffer) {
      downloadBuffer({
        buffer: result.buffer,
        filename: `${activeProject.metadata.name}${getExportFileExtension({ format })}`,
        mimeType: getExportMimeType({ format }),
      });

      editor.project.clearExportState();
      onOpenChange(false);
    }
  };

  const handleCancel = () => {
    editor.project.cancelExport();
  };

  return (
    <PopoverContent className="bg-background mr-4 flex w-80 flex-col p-0">
      {exportResult && !exportResult.success ? (
        <ExportError error={exportResult.error || "Unknown error occurred"} onRetry={handleExport} />
      ) : (
        <>
          <div className="flex items-center justify-between p-3 border-b">
            <h3 className="font-medium text-sm">{isExporting ? t("書き出し中") : t("プロジェクトの書き出し")}</h3>
          </div>

          <div className="flex flex-col gap-4">
            {!isExporting && (
              <>
                <div className="flex flex-col">
                  <Section collapsible defaultOpen={false} showTopBorder={false}>
                    <SectionHeader>
                      <SectionTitle>{t("形式")}</SectionTitle>
                    </SectionHeader>
                    <SectionContent>
                      <RadioGroup
                        value={format}
                        onValueChange={(value) => {
                          if (isExportFormat(value)) {
                            setFormat(value);
                          }
                        }}
                      >
                        <div className="flex items-center space-x-2">
                          <RadioGroupItem value="mp4" id="mp4" />
                          <Label htmlFor="mp4">{t("MP4 (H.264) - 互換性重視")}</Label>
                        </div>
                        <div className="flex items-center space-x-2">
                          <RadioGroupItem value="webm" id="webm" />
                          <Label htmlFor="webm">{t("WebM (VP9) - ファイルサイズ削減")}</Label>
                        </div>
                      </RadioGroup>
                    </SectionContent>
                  </Section>

                  <Section collapsible defaultOpen={false}>
                    <SectionHeader>
                      <SectionTitle>{t("画質")}</SectionTitle>
                    </SectionHeader>
                    <SectionContent>
                      <RadioGroup
                        value={quality}
                        onValueChange={(value) => {
                          if (isExportQuality(value)) {
                            setQuality(value);
                          }
                        }}
                      >
                        <div className="flex items-center space-x-2">
                          <RadioGroupItem value="low" id="low" />
                          <Label htmlFor="low">{t("低 - 最小ファイルサイズ")}</Label>
                        </div>
                        <div className="flex items-center space-x-2">
                          <RadioGroupItem value="medium" id="medium" />
                          <Label htmlFor="medium">{t("中 - バランス")}</Label>
                        </div>
                        <div className="flex items-center space-x-2">
                          <RadioGroupItem value="high" id="high" />
                          <Label htmlFor="high">{t("高 - 推奨")}</Label>
                        </div>
                        <div className="flex items-center space-x-2">
                          <RadioGroupItem value="very_high" id="very_high" />
                          <Label htmlFor="very_high">{t("最高 - 最大ファイルサイズ")}</Label>
                        </div>
                      </RadioGroup>
                    </SectionContent>
                  </Section>

                  <Section collapsible defaultOpen={false}>
                    <SectionHeader>
                      <SectionTitle>{t("音声")}</SectionTitle>
                    </SectionHeader>
                    <SectionContent>
                      <div className="flex items-center space-x-2">
                        <Checkbox
                          id="include-audio"
                          checked={shouldIncludeAudio}
                          onCheckedChange={(checked) => setShouldIncludeAudio(!!checked)}
                        />
                        <Label htmlFor="include-audio">{t("書き出しに音声を含める")}</Label>
                      </div>
                    </SectionContent>
                  </Section>
                </div>

                <div className="p-3 pt-0">
                  <Button onClick={handleExport} className="w-full gap-2">
                    <Download className="size-4" />
                    {t("書き出し")}
                  </Button>
                </div>
              </>
            )}

            {isExporting && (
              <div className="space-y-4 p-3">
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between text-center">
                    <p className="text-muted-foreground text-sm">{Math.round(progress * 100)}%</p>
                    <p className="text-muted-foreground text-sm">100%</p>
                  </div>
                  <Progress value={progress * 100} className="w-full" />
                </div>

                <Button variant="outline" className="w-full rounded-md" onClick={handleCancel}>
                  {t("キャンセル")}
                </Button>
              </div>
            )}
          </div>
        </>
      )}
    </PopoverContent>
  );
}

function ExportError({ error, onRetry }: { error: string; onRetry: () => void }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(error);
    setCopied(true);
    setTimeout(() => setCopied(false), 1000);
  };

  return (
    <div className="space-y-4 p-3">
      <div className="flex flex-col gap-1.5">
        <p className="text-destructive text-sm font-medium">Export failed</p>
        <p className="text-muted-foreground text-xs">{error}</p>
      </div>

      <div className="flex gap-2">
        <Button variant="outline" size="sm" className="h-8 flex-1 text-xs" onClick={handleCopy}>
          {copied ? <Check className="text-constructive" /> : <Copy />}
          Copy
        </Button>
        <Button variant="outline" size="sm" className="h-8 flex-1 text-xs" onClick={onRetry}>
          <RotateCcw />
          Retry
        </Button>
      </div>
    </div>
  );
}
