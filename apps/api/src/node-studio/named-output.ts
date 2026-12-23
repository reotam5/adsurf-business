// Generic named-output edge handle grammar, shared by graph validation
// (graph.ts) and execution binding (execution.ts). The web client uses
// the same grammar for the handles it draws.
//
// Grammar: result:<name>:<index>
//   name  - declared contract output name (e.g. "video", "last_frame");
//           case-preserving safe charset, nonempty, bounded so the whole handle
//           stays well under graph.ts's 100-character sourceHandle limit.
//   index - 0-based position among results carrying that SAME name
//           (single-output models use :0).
//
// A named handle is edge-specific identity: it binds the persisted receipt
// output with that name/index, independent of the node's preview selection.
// Legacy wire-type handles (image/video/audio/...) are untouched and keep
// following the node's selected asset.
export interface NamedOutputHandle {
  name: string;
  index: number;
}

const NAMED_OUTPUT_RE = /^result:([A-Za-z0-9][A-Za-z0-9_-]{0,49}):([0-9]{1,3})$/;

export function parseNamedOutputHandle(sourceHandle: string | null | undefined): NamedOutputHandle | null {
  if (typeof sourceHandle !== "string") return null;
  const m = NAMED_OUTPUT_RE.exec(sourceHandle);
  if (!m) return null;
  return { name: m[1], index: Number(m[2]) };
}

export function isNamedOutputHandle(sourceHandle: string | null | undefined): boolean {
  return parseNamedOutputHandle(sourceHandle) !== null;
}

// Position of the index-th result carrying `name` inside the url-bearing
// receipt results (the same filtered array assetOutputIndex positions map
// onto). Pure and exported for testing; null when the name/index pair is not
// present in the persisted receipt.
export function namedOutputPosition(results: readonly unknown[], name: string, index: number): number | null {
  let seen = 0;
  for (let i = 0; i < results.length; i++) {
    const r = results[i] as { name?: unknown };
    if (r?.name === name) {
      if (seen === index) return i;
      seen++;
    }
  }

  return null;
}
