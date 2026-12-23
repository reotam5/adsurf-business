// Closed-schema submission protocol v1 for the host-owned compose supervisor.
// MIRROR of compose-supervisor/supervisor.py validate_submit + framing - keep
// both sides in lockstep; the cross-language parity test asserts identical
// wire bytes for the same descriptor.
//
// The descriptor is DATA, never shell syntax: job UUID + lease UUID + plan.
// It CANNOT supply an image, command, pathname, demuxer override, flag, UID
// or resource limit. Unknown fields are rejected on BOTH sides. The host
// computes every path; media inputs are numbered slots (in00, in01, ...)
// streamed after the header under per-file and aggregate byte caps.
//
// Review candidate, wired only when a server injects the qualified probe and
// configures the supervisor socket. No registration is included in this patch.

export const SUPERVISOR_PROTOCOL_VERSION = 1;

export const SUPERVISOR_LIMITS = {
  maxHeaderBytes: 16 * 1024,
  maxInputs: 32,
  maxInputFileBytes: 512 * 1024 * 1024,
  maxInputTotalBytes: 2 * 1024 * 1024 * 1024,
  maxOutputBytes: 512 * 1024 * 1024,
  maxOutputSeconds: 30 * 60,
  maxTextChars: 4000,
} as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function canonicalUuid(v: unknown): string {
  if (typeof v !== "string" || !UUID_RE.test(v)) throw new Error("canonical lowercase UUID required");
  return v;
}

export type SupervisorClip =
  { kind: "text"; text: string } | { kind: "video" | "image" | "audio"; slot: number; volume: number; muted: boolean };

export type SubmitDescriptor = {
  op: "submit";
  version: 1;
  jobUuid: string;
  leaseUuid: string;
  width: number;
  height: number;
  audioMode: "simultaneous" | "sequential";
  outputSeconds: number;
  clips: SupervisorClip[];
  inputs: { slot: number; bytes: number }[];
};

export type SupervisorState =
  | { state: "ready" }
  | { state: "accepted"; jobUuid: string }
  | { state: "busy" }
  | { state: "stuck"; detail?: string }
  | { state: "rejected"; detail?: string }
  | {
      state: "staged" | "running" | "failed" | "succeeded_unfetched" | "unknown" | "gone" | "ok";
      detail?: string;
      reasonCode?: "host_capacity" | "compose_execution_failed";
      resultBytes?: number;
      quiescent?: boolean;
    }
  | { state: "data"; bytes: number }
  | { error: string };

function isInt(v: unknown, lo: number, hi: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
}

// Throws on any deviation; the supervisor applies the same rules server-side.
export function validateSubmitDescriptor(m: unknown): SubmitDescriptor {
  if (typeof m !== "object" || m === null || Array.isArray(m)) throw new Error("descriptor is not an object");
  const msg = m as Record<string, unknown>;
  const allowed = new Set([
    "op",
    "version",
    "jobUuid",
    "leaseUuid",
    "width",
    "height",
    "audioMode",
    "outputSeconds",
    "clips",
    "inputs",
  ]);
  for (const k of Object.keys(msg)) if (!allowed.has(k)) throw new Error(`unknown descriptor field: ${k}`);
  if (msg.op !== "submit" || msg.version !== SUPERVISOR_PROTOCOL_VERSION) throw new Error("unsupported op/version");
  const jobUuid = canonicalUuid(msg.jobUuid);
  const leaseUuid = canonicalUuid(msg.leaseUuid);
  const w = msg.width,
    h = msg.height;
  if (!isInt(w, 2, 8192) || !isInt(h, 2, 8192)) throw new Error("invalid output dimensions");
  const audioMode = msg.audioMode ?? "simultaneous";
  if (audioMode !== "simultaneous" && audioMode !== "sequential") throw new Error("invalid audioMode");
  const outS = msg.outputSeconds;
  if (typeof outS !== "number" || !Number.isFinite(outS) || outS < 0.1 || outS > SUPERVISOR_LIMITS.maxOutputSeconds)
    throw new Error("invalid outputSeconds");
  const clips = msg.clips;
  if (!Array.isArray(clips) || clips.length < 1 || clips.length > SUPERVISOR_LIMITS.maxInputs)
    throw new Error("clips must be 1..32");
  const mediaSlots: number[] = [];
  const outClips: SupervisorClip[] = [];
  for (const c of clips) {
    if (typeof c !== "object" || c === null) throw new Error("clip is not an object");
    const clip = c as Record<string, unknown>;
    const kind = clip.kind;
    if (kind === "text") {
      for (const k of Object.keys(clip))
        if (k !== "kind" && k !== "text") throw new Error(`unknown text clip field: ${k}`);
      if (typeof clip.text !== "string" || clip.text.length > SUPERVISOR_LIMITS.maxTextChars)
        throw new Error("invalid text clip");
      outClips.push({ kind: "text", text: clip.text });
    } else if (kind === "video" || kind === "image" || kind === "audio") {
      for (const k of Object.keys(clip))
        if (!["kind", "slot", "volume", "muted"].includes(k)) throw new Error(`unknown media clip field: ${k}`);
      const slot = clip.slot;
      if (!isInt(slot, 0, SUPERVISOR_LIMITS.maxInputs - 1)) throw new Error("invalid slot");
      const vol = clip.volume ?? 1;
      if (typeof vol !== "number" || !Number.isFinite(vol) || vol < 0 || vol > 1) throw new Error("invalid volume");
      mediaSlots.push(slot);
      outClips.push({ kind, slot, volume: vol, muted: clip.muted === true });
    } else throw new Error(`invalid clip kind: ${String(kind)}`);
  }

  if (new Set(mediaSlots).size !== mediaSlots.length) throw new Error("duplicate slot");
  const inputs = msg.inputs;
  if (!Array.isArray(inputs)) throw new Error("inputs must match media slots exactly");
  const inSlots = inputs.map((i: any) => i?.slot).sort((a, b) => a - b);
  if (JSON.stringify(inSlots) !== JSON.stringify([...mediaSlots].sort((a, b) => a - b)))
    throw new Error("inputs must match media slots exactly");
  let total = 0;
  const outInputs: { slot: number; bytes: number }[] = [];
  for (const raw of inputs) {
    if (typeof raw !== "object" || raw === null) throw new Error("input is not an object");
    const i = raw as Record<string, unknown>;
    for (const k of Object.keys(i)) if (k !== "slot" && k !== "bytes") throw new Error(`unknown input field: ${k}`);
    if (!isInt(i.bytes, 1, SUPERVISOR_LIMITS.maxInputFileBytes)) throw new Error("invalid input byte count");
    total += i.bytes;
    outInputs.push({ slot: i.slot as number, bytes: i.bytes });
  }

  if (total > SUPERVISOR_LIMITS.maxInputTotalBytes) throw new Error("aggregate inputs exceed cap");
  outInputs.sort((a, b) => a.slot - b.slot);
  return {
    op: "submit",
    version: 1,
    jobUuid,
    leaseUuid,
    width: w,
    height: h,
    audioMode,
    outputSeconds: outS,
    clips: outClips,
    inputs: outInputs,
  };
}

export function validateJobQuery(m: unknown): { jobUuid: string; leaseUuid: string } {
  if (typeof m !== "object" || m === null) throw new Error("query is not an object");
  const msg = m as Record<string, unknown>;
  for (const k of Object.keys(msg))
    if (!["op", "jobUuid", "leaseUuid"].includes(k)) throw new Error(`unknown query field: ${k}`);
  return { jobUuid: canonicalUuid(msg.jobUuid), leaseUuid: canonicalUuid(msg.leaseUuid) };
}

// Framing: 4-byte big-endian length + JSON, header-capped.
export function encodeMessage(msg: unknown): Buffer {
  const data = Buffer.from(JSON.stringify(msg), "utf8");
  if (data.length > SUPERVISOR_LIMITS.maxHeaderBytes) throw new Error("message exceeds header cap");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  return Buffer.concat([len, data]);
}
