import { useState } from "react";
import type { Run } from "../api";
import { runTypedResults } from "./retained-output";
import { outputLabel } from "./named-output";
function boundedValue(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return text === undefined
    ? "未設定"
    : text.length > 4096
      ? `${text.slice(0, 4096)}\n… 表示を省略しました。元の結果は保持されています。`
      : text;
}

/** Only public run.output.typedResults DTO values. Never accepts execution
 * receipts, provider raw envelopes or lineage. No output wire is synthesized. */
export function CapabilityResultSummary({ run }: { run: Run | null | undefined }) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const results = runTypedResults(run);
  if (!results.length) return null;
  return (
    <section
      className="capability-result-summary nodrag nopan nowheel"
      aria-label="保存された結果"
      data-capability-result-summary="true"
    >
      <div className="capability-result-title">
        保存された結果 <small>{results.length}件</small>
      </div>
      {results.slice(0, 100).map((result) => {
        const key = `${result.name}:${result.index}`;
        const open = expanded.has(key) || (result.name === "function_calls" && !closed.has(key));
        return (
          <div
            key={key}
            className="capability-result"
            data-capability-result-name={result.name}
            data-capability-result-index={result.index}
          >
            <button
              type="button"
              className="capability-result-toggle"
              aria-expanded={open}
              onClick={() => {
                setClosed((previous) => new Set([...previous, key]));
                setExpanded((previous) => {
                  const next = new Set(previous);
                  if (open) next.delete(key);
                  else next.add(key);
                  return next;
                });
              }}
            >
              <span>
                {open ? "▾" : "▸"} {outputLabel(result.name, result.kind)} · {result.index + 1}
              </span>
              <small>{run?.stale ? "要確認" : "保存済み"}</small>
            </button>
            {open && (
              <>
                <pre tabIndex={0}>{boundedValue(result.value)}</pre>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={`${outputLabel(result.name, result.kind)} JSONをダウンロード`}
                  onClick={() => {
                    const url = URL.createObjectURL(
                      new Blob([JSON.stringify(result.value, null, 2)], { type: "application/json" }),
                    );
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `${result.name}-${result.index + 1}.json`;
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  }}
                >
                  JSONをダウンロード
                </button>
              </>
            )}
          </div>
        );
      })}
      {results.length > 100 && <small>表示は最初の100件です。全ての結果は保持されています。</small>}
      <small>保存されたデータです。接続に対応する結果は入力ソケットで使えます。</small>
    </section>
  );
}
