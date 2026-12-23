import { registeredResultName } from "../../../api/src/node-studio/registered-result.js";
import i18n from "../i18n";
import type { Node } from "@xyflow/react";
import type { ModelInfo, Run, WireType } from "../api";
import { resolveSelectedAsset } from "./retained-output";
import { matchesCapabilityCondition } from "../lib/capability-contract";
const media = ["image", "video", "audio", "document", "midi"];

export function edgeOutputResult(node: Node, handle?: string | null) {
  const ref = parseOutputHandle(handle),
    run = (node.data.outputRun === undefined ? node.data.run : node.data.outputRun) as Run | undefined | null;
  if (!ref || run?.status !== "succeeded" || node.data.runReadError) return undefined;
  const result = run.output?.typedResults?.find(
    (r) => r.kind === "structured" && r.name === ref.name && r.index === ref.index,
  );
  return result ? { ...result, result: { runId: run.id, name: ref.name, index: ref.index } } : undefined;
}

export { parseNamedOutputHandle as parseOutputHandle } from "../../../api/src/node-studio/named-output.js";
import { parseNamedOutputHandle as parseOutputHandle } from "../../../api/src/node-studio/named-output.js";
export function namedOutputHandle(name: string, index = 0) {
  return `result:${name}:${index}`;
}

export function edgeOutputAsset(node: Node, handle?: string | null) {
  const run = (node.data.outputRun === undefined ? node.data.run : node.data.outputRun) as Run | undefined | null;
  const ref = parseOutputHandle(handle);
  if (ref) {
    if (run?.status !== "succeeded" || run.output?.capabilityVersion !== 2 || node.data.runReadError) return undefined;
    return run.output.assets?.find((a) => a.outputName === ref.name && a.outputIndex === ref.index);
  }

  const selected = resolveSelectedAsset(run, node.data.selectedAssetId, node.data.kind);
  return selected.status === "ok" ? selected.asset : undefined;
}

export function namedOutputPorts(node: Node, models: ModelInfo[]) {
  const displayed = (node.data.outputRun === undefined ? node.data.run : node.data.outputRun) as Run | undefined | null;
  if (
    node.data.kind === "llm" &&
    displayed?.status === "succeeded" &&
    displayed.output?.typedResults?.some((r) => r.name === "function_calls" && r.kind === "structured" && r.index === 0)
  )
    return [
      ...(displayed.output.text?.trim()
        ? [{ handle: "text", name: "text", index: 0, kind: "text" as WireType, available: !node.data.runReadError }]
        : []),
      {
        handle: namedOutputHandle("function_calls", 0),
        name: "function_calls",
        index: 0,
        kind: "structured" as WireType,
        available: !node.data.runReadError,
      },
    ];
  const contract = models.find((m) => m.id === node.data.modelId)?.capabilities?.contract;
  const outputs = contract?.outputs
    ?.filter(
      (o) =>
        media.includes(o.kind) ||
        (o.kind === "structured" &&
          models.some((m) =>
            m.capabilities?.contract?.roles.some(
              (r) => registeredResultName(m.capabilities?.contract, r.role) === o.name,
            ),
          )),
    )
    .sort((a, b) => Number(a.kind === "structured") - Number(b.kind === "structured"));
  if (!outputs || (!outputs.some((o) => o.kind === "structured") && outputs.length < 2)) return [];
  const params = (node.data.parameters ?? {}) as Record<string, any>;
  const settings = { ...(params.advanced ?? {}), ...params, ...(params.capabilitySettings ?? {}) };
  const run = (node.data.outputRun === undefined ? node.data.run : node.data.outputRun) as Run | undefined | null;
  // Alternative response paths may declare the same logical output. Render one socket per name/index/kind.
  // Legacy executions carry generic media, not named capability receipts.
  // A multi-output catalog is not proof that this run produced named outputs.
  // Keep the ordinary selected-output socket until v2 is explicitly adopted.
  if (run?.status === "succeeded" && run.output?.capabilityVersion !== 2) return [];
  const ports = outputs.flatMap((o) => {
    const assets = run?.output?.assets?.filter((a) => a.outputName === o.name) ?? [];
    const typed = run?.output?.typedResults?.filter((r) => r.kind === "structured" && r.name === o.name) ?? [];
    const connected = ((node.data.namedSourceHandles ?? []) as string[]).flatMap((h) => {
      const ref = parseOutputHandle(h);
      return ref?.name === o.name ? [ref.index] : [];
    });
    const on =
      o.required ||
      !o.socketWhen ||
      matchesCapabilityCondition(o.socketWhen, { settings, mode: params.capabilityMode ?? "" });
    if (!on && !assets.length && !connected.length) return [];
    const indices = [
      ...new Set([
        ...assets.map((a) => a.outputIndex ?? 0),
        ...typed.map((r) => r.index),
        ...connected,
        ...(on && !assets.length ? [0] : []),
      ]),
    ];
    return indices.map((index) => ({
      handle: namedOutputHandle(o.name, index),
      name: o.name,
      index,
      kind: o.kind as WireType,
      available: !!(
        edgeOutputResult(node, namedOutputHandle(o.name, index)) ??
        edgeOutputAsset(node, namedOutputHandle(o.name, index))
      ),
    }));
  });
  return ports.filter(
    (port, index) => ports.findIndex((other) => other.handle === port.handle && other.kind === port.kind) === index,
  );
}

export function outputLabel(name: string, kind?: string) {
  return i18n.t(
    (
      {
        original_720p: "元動画（720p）",
        continuation: "続きの動画",
        full_video: "結合した動画",
        preview: "プレビュー画像",
        portrait: "顔画像",
        body: "全身画像",
        timestamps: "タイムスタンプ",
        audioName: "音声の名前",
        characterName: "キャラクター名",
        stream: "ストリーム音声",
        cover: "カバー画像",
        clips: "クリップ情報",
        characterId: "キャラクター",
        audioId: "登録済み音声",
        characterPhoto: "キャラクター画像",
        video: "動画",
        image: "画像",
        audio: "音声",
        document: "ドキュメント",
        last_frame: "最後のフレーム",
        text: "テキスト",
        function_calls: "関数リクエスト (JSON・自動実行なし)",
      } as Record<string, string>
    )[name] ??
      (
        {
          video: "動画",
          image: "画像",
          audio: "音声",
          document: "ドキュメント",
          text: "テキスト",
          function_calls: "関数リクエスト (JSON・自動実行なし)",
        } as Record<string, string>
      )[kind ?? ""] ??
      "出力",
  );
}
