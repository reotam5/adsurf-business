import { nodeSemanticHash } from "./graph.js";
import type { StudioGraph, StudioNode } from "./types.js";
export type CurrencyRun = { nodeType: string; nodeSigHash?: string | null; outputInvalidated?: boolean };

// No signature means no trustworthy proof of current semantics. Historical
// outputs remain available through their run history, never as current input.
export function runCurrentForNode(graph: StudioGraph, node: StudioNode | undefined, run: CurrencyRun): boolean {
  if (!node || run.outputInvalidated || !run.nodeSigHash) return false;
  return run.nodeType === node.data.kind && run.nodeSigHash === nodeSemanticHash(graph, node);
}

// Captured workflow before resolving inputs; output publications change epoch
// even if the graph/version are unchanged. Fail closed on missing legacy epoch.
export function admissionSnapshotCurrent(
  captured: { version: number; outputEpoch: number },
  locked: { version: number; output_epoch: number } | undefined,
): boolean {
  return (
    !!locked &&
    Number.isInteger(captured.outputEpoch) &&
    locked.version === captured.version &&
    locked.output_epoch === captured.outputEpoch
  );
}
