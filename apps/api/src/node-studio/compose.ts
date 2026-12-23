import { composeWorkspaceBase } from "./compose-workspace.js";
// 合成プレビュー (composition preview) core: local ffmpeg composition of
// already-produced assets. NO provider calls, NO billing - zero KIE usage
// (payments 2026-11-04: bypass quote/authorize/settle entirely; the PRD min-1
// conversion applies to provider usage only).
//
// CONTRACT (UI v11, editor/nodes.tsx CompositionPreview):
//   preview node parameters: clipOrder: nodeId[] (master order, all tracks),
//   clipVolume: Record<nodeId, 0..1>, clipMuted: Record<nodeId, boolean>.
//   Default order = visible spatial order (position.y then position.x).
//   Tracks: visual (video+image), audio, text. Text clips render as title cards
//   (not dropped); image clips are still frames with a default duration.
//
// SECURITY (review 2026-11-04):
//   - inputs are fetched server-side via the pinned downloader into UUID temp
//     files; ffmpeg/ffprobe get -protocol_whitelist file (no URL/playlist/
//     delegate protocols); container+codec allowlists reject HLS/concat/exotic
//     demuxers at probe time BEFORE ffmpeg ever sees the file
//   - drawtext runs with expansion=none + escaping (no %{...} file leakage)
//   - all dimensions/durations validated as finite bounded numbers
//   - spawn without shell; args are server-built from UUID paths only
//   - per-run work dir removed in finally by the CALLER; sweepComposeOrphans
//     removes only our own prefixed dirs older than a TTL (crash safety)
import { spawn } from "node:child_process";
import { mkdtemp, open, rm, stat, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

export const COMPOSE_LIMITS = {
  maxInputs: 32,
  maxInputBytes: 2 * 1024 * 1024 * 1024, // cumulative ACTUAL downloaded bytes, checked before write/probe
  maxOutputBytes: 512 * 1024 * 1024, // == kie.ts MAX_OUTPUT_BYTES per-file cap
  diskMarginBytes: 1024 * 1024 * 1024, // headroom beyond inputs+output (image/build share the disk)
  maxClipSeconds: 30 * 60, // per input media
  maxOutputSeconds: 30 * 60, // -t cap on the composed result
  minWallClockMs: 10 * 60 * 1000,
  wallClockPerOutputSecondMs: 5 * 1000, // measured: veryfast 1080p30 encodes ~3-5x realtime with 2 threads on this class of VPS
  maxWallClockMs: 40 * 60 * 1000, // honest bound: a 30min composition may not fit; over-long inputs are rejected by the -t cap instead
  threads: 2,
  fps: 30,
  imageDurationSeconds: 3,
  textDurationSeconds: 3,
  orphanTtlMs: 60 * 60 * 1000,
} as const;

// Container + codec allowlists (security): known-good generated/uploaded media only.
const FORMAT_ALLOWLIST = new Set([
  "mov,mp4,m4a,3gp,3g2,mj2",
  "mp3",
  "wav",
  "aac",
  "ogg",
  "oga",
  "matroska,webm",
  "webm",
  "png_pipe",
  "jpeg_pipe",
  "webp_pipe",
  "image2",
]);

const VIDEO_CODEC_ALLOWLIST = new Set(["h264", "hevc", "vp9", "av1", "mpeg4", "png", "mjpeg", "webp"]);

const AUDIO_CODEC_ALLOWLIST = new Set([
  "aac",
  "mp3",
  "opus",
  "vorbis",
  "flac",
  "pcm_s16le",
  "pcm_s24le",
  "pcm_f32le",
  "pcm_u8",
  "pcm_s16be",
]);

export type ClipKind = "video" | "image" | "audio" | "text";

export type ComposeClip = {
  nodeId: string; // graph node id (clipVolume/clipMuted key)
  kind: ClipKind;
  path?: string; // server UUID temp path (video/image/audio)
  text?: string; // text clip content (title card)
  textFile?: string; // server UUID temp UTF-8 file for drawtext textfile=
  durationSeconds: number; // media: probed; image/text: the default durations
  width?: number;
  height?: number;
  hasAudio?: boolean;
  demuxer?: string; // pinned by magic sniff; forced on ffmpeg -i
  volume: number; // 0..1, audio clips (UI contract)
  muted: boolean;
};

export type ComposePlan = {
  clips: ComposeClip[];
  outPath: string;
  width: number;
  height: number;
  fontPath: string | null;
  audioMode?: "simultaneous" | "sequential";
};

function num(v: unknown, min: number, max: number): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

// Pure ffmpeg argument builder. Deterministic given the plan.
export function buildFfmpegArgs(plan: ComposePlan): string[] {
  const { clips } = plan;
  const visual = clips.filter((c) => c.kind === "video" || c.kind === "image" || c.kind === "text");
  const audio = clips.filter((c) => c.kind === "audio");
  if (!visual.length && !audio.length) throw new Error("nothing to compose");
  if (clips.length > COMPOSE_LIMITS.maxInputs) throw new Error("too many inputs");
  // text-only graphs are valid: they compose to a sequence of title cards.

  const W = plan.width,
    H = plan.height,
    fps = COMPOSE_LIMITS.fps;
  const args: string[] = ["-hide_banner", "-y", "-threads", String(COMPOSE_LIMITS.threads)];
  const inputIndex = new Map<ComposeClip, number>();
  let idx = 0;
  for (const c of clips) {
    if (c.kind === "text") continue; // generated via color source in the filtergraph
    if (c.kind === "image") args.push("-loop", "1", "-t", String(c.durationSeconds));
    args.push("-protocol_whitelist", "file");
    if (c.demuxer === "mov,mp4,m4a,3gp,3g2,mj2") args.push("-enable_drefs", "0", "-use_absolute_path", "0"); // mov-demuxer AVOptions only
    if (c.demuxer) args.push("-f", c.demuxer); // pinned interpretation, never auto-detected
    args.push("-i", c.path!);
    inputIndex.set(c, idx++);
  }

  const chains: string[] = [];
  const vLabels: string[] = [];
  const aLabels: string[] = [];
  visual.forEach((c, i) => {
    if (c.kind === "text") {
      if (!plan.fontPath) throw new Error("title cards need STUDIO_COMPOSE_FONT (CJK font deploy dependency)");
      chains.push(
        `color=c=0x111827:s=${W}x${H}:r=${fps}:d=${c.durationSeconds.toFixed(3)},` +
          `drawtext=fontfile='${plan.fontPath}':textfile='${c.textFile}':fontcolor=white:fontsize=${Math.round(H / 12)}:` +
          `x=(w-text_w)/2:y=(h-text_h)/2:borderw=2:bordercolor=black:expansion=none,format=yuv420p,setsar=1[v${i}]`,
      );
    } else {
      const src = `[${inputIndex.get(c)}:v]`;
      chains.push(
        `${src}scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,fps=${fps},setsar=1,format=yuv420p,trim=duration=${c.durationSeconds.toFixed(3)},setpts=PTS-STARTPTS[v${i}]`,
      );
    }

    vLabels.push(`[v${i}]`);
    if (c.kind === "video" && c.hasAudio) {
      // Embedded video audio honors the same per-clip volume/mute controls.
      const vol = c.muted ? 0 : Math.max(0, Math.min(1, c.volume));
      chains.push(
        `[${inputIndex.get(c)}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${vol.toFixed(3)},atrim=duration=${c.durationSeconds.toFixed(3)},asetpts=PTS-STARTPTS[av${i}]`,
      );
    } else {
      chains.push(
        `anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${c.durationSeconds.toFixed(3)}[av${i}]`,
      );
    }

    aLabels.push(`[av${i}]`);
  });

  const audioSeq = audio.map((c, j) => {
    const vol = c.muted ? 0 : Math.max(0, Math.min(1, c.volume));
    chains.push(
      `[${inputIndex.get(c)}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${vol.toFixed(3)}[u${j}]`,
    );
    return `[u${j}]`;
  });

  // Lead composition ruling (2026-11-04): voice/SFX/BGM clips are a
  // SIMULTANEOUS underlay starting at t=0 (per-source clipVolume/clipMuted,
  // default volume 1 / unmuted), mixed with any embedded video audio. Visual
  // output ends at the visual sum and audio is trimmed to it. Audio-only
  // compositions mix simultaneously too; sequential is opt-in via audioMode.
  const audioMode = plan.audioMode === "sequential" ? "sequential" : "simultaneous";
  const totalVisualSeconds = visual.reduce((s, c) => s + c.durationSeconds, 0);
  const audioOutSeconds = audio.length
    ? audioMode === "sequential"
      ? audio.reduce((s, c) => s + c.durationSeconds, 0)
      : Math.max(...audio.map((c) => c.durationSeconds))
    : 0;
  const totalSeconds = totalVisualSeconds || audioOutSeconds;
  const tCap = Math.min(Math.ceil(totalSeconds) + 1, COMPOSE_LIMITS.maxOutputSeconds);

  const mixUnderlay = (): string | null => {
    if (!audioSeq.length) return null;
    if (audioMode === "sequential") {
      chains.push(`${audioSeq.join("")}concat=n=${audioSeq.length}:v=0:a=1[useq]`);
      return "[useq]";
    }

    if (audioSeq.length === 1) return audioSeq[0];
    chains.push(`${audioSeq.join("")}amix=inputs=${audioSeq.length}:duration=longest:dropout_transition=0[umix]`);
    return "[umix]";
  };

  if (visual.length) {
    chains.push(`${vLabels.join("")}concat=n=${vLabels.length}:v=1:a=0[vout]`);
    chains.push(`${aLabels.join("")}concat=n=${aLabels.length}:v=0:a=1[vaudio]`);
    const under = mixUnderlay();
    if (under) {
      chains.push(
        `[vaudio]${under}amix=inputs=2:duration=first:dropout_transition=0,atrim=duration=${totalVisualSeconds.toFixed(3)}[aout]`,
      );
    } else {
      chains.push(`[vaudio]atrim=duration=${totalVisualSeconds.toFixed(3)}[aout]`);
    }

    args.push(
      "-filter_complex",
      chains.join(";"),
      "-map",
      "[vout]",
      "-map",
      "[aout]",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "20",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-t",
      String(tCap),
      "-movflags",
      "+faststart",
      plan.outPath,
    );
  } else {
    const under = mixUnderlay();
    if (!under) throw new Error("nothing to compose");
    chains.push(`${under}atrim=duration=${totalSeconds.toFixed(3)}[aout]`);
    args.push(
      "-filter_complex",
      chains.join(";"),
      "-map",
      "[aout]",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-t",
      String(tCap),
      "-movflags",
      "+faststart",
      plan.outPath,
    );
  }

  return args;
}

// Probe with protocol restriction + container/codec allowlists: reject playlists,
// remote delegates and exotic formats BEFORE ffmpeg ingests the file.
// Container magic sniff BEFORE ffprobe: playlist/delegate formats (m3u8,
// concat, sdp) are plain text and are rejected here, so ffprobe's local-file
// demuxer delegates never get a chance to follow references during probing.
async function sniffMagic(path: string, expectedKind: "video" | "image" | "audio"): Promise<string> {
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(12);
    const { bytesRead } = await fh.read(buf, 0, 12, 0);
    const head = buf.subarray(0, bytesRead);
    const is = (sig: number[]) => sig.every((b, i) => head[i] === b);
    const ascii = (a: number, b: number) => head.toString("ascii", a, Math.min(b, bytesRead));
    const ftyp = bytesRead >= 8 && ascii(4, 8) === "ftyp";
    const riff = (tag: string) => bytesRead >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === tag;
    // Demuxer pinning: the sniffed magic selects the ONE demuxer ffprobe/ffmpeg
    // may use, so a polyglot can never be reinterpreted as a playlist/delegate
    // format downstream.
    const demuxer =
      (ftyp && "mov,mp4,m4a,3gp,3g2,mj2") ||
      (is([0x1a, 0x45, 0xdf, 0xa3]) && "matroska,webm") ||
      (expectedKind === "image" && is([0x89, 0x50, 0x4e, 0x47]) && "png_pipe") ||
      (expectedKind === "image" && is([0xff, 0xd8, 0xff]) && "jpeg_pipe") ||
      (expectedKind === "image" && riff("WEBP") && "webp_pipe") ||
      (expectedKind === "audio" &&
        (ascii(0, 3) === "ID3" || is([0xff, 0xfb]) || is([0xff, 0xf3]) || is([0xff, 0xf2])) &&
        "mp3") ||
      (expectedKind === "audio" && is([0xff, 0xf1]) && "aac") ||
      (expectedKind === "audio" && riff("WAVE") && "wav") ||
      (expectedKind === "audio" && ascii(0, 4) === "OggS" && "ogg") ||
      (expectedKind === "audio" && ascii(0, 4) === "fLaC" && "flac") ||
      null;
    const kindOk = expectedKind === "video" ? ftyp || is([0x1a, 0x45, 0xdf, 0xa3]) : !!demuxer;
    if (!demuxer || !kindOk) throw new Error(`input magic does not match a safe ${expectedKind} container`);
    return demuxer;
  } finally {
    await fh.close();
  }
}

export async function probeInput(
  path: string,
  expectedKind: "video" | "image" | "audio",
  signal?: AbortSignal,
): Promise<{ durationSeconds: number; width?: number; height?: number; hasAudio: boolean; demuxer: string }> {
  const demuxer = await sniffMagic(path, expectedKind);
  const out = await runProcess(
    "ffprobe",
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file",
      // mov family only: never follow external data references (explicit, not
      // assumed default). The flags are mov-demuxer AVOptions; other pinned
      // demuxers reject them, so they are conditional.
      ...(demuxer === "mov,mp4,m4a,3gp,3g2,mj2" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []),
      "-f",
      demuxer,
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      path,
    ],
    30_000,
    dirname(path),
    signal,
  );
  const meta = JSON.parse(out);
  const formatName = String(meta.format?.format_name ?? "");
  if (!FORMAT_ALLOWLIST.has(formatName)) throw new Error(`container not allowed: ${formatName}`);
  const streams = Array.isArray(meta.streams) ? meta.streams : [];
  const vstream = streams.find((s: any) => s.codec_type === "video");
  const astream = streams.find((s: any) => s.codec_type === "audio");
  if (vstream && !VIDEO_CODEC_ALLOWLIST.has(String(vstream.codec_name)))
    throw new Error(`video codec not allowed: ${vstream.codec_name}`);
  if (astream && !AUDIO_CODEC_ALLOWLIST.has(String(astream.codec_name)))
    throw new Error(`audio codec not allowed: ${astream.codec_name}`);
  if (expectedKind === "audio" && !astream) throw new Error("audio input has no audio stream");
  if ((expectedKind === "video" || expectedKind === "image") && !vstream)
    throw new Error("visual input has no video stream");
  if (vstream) {
    const w = num(vstream.width, 2, 8192),
      h = num(vstream.height, 2, 8192);
    if (!w || !h || !Number.isInteger(w) || !Number.isInteger(h))
      throw new Error(`invalid frame size: ${vstream.width}x${vstream.height}`);
    vstream.width = w;
    vstream.height = h;
  }

  if (expectedKind === "image") {
    return {
      durationSeconds: COMPOSE_LIMITS.imageDurationSeconds,
      width: vstream?.width,
      height: vstream?.height,
      hasAudio: false,
      demuxer,
    };
  }

  const durationSeconds = num(meta.format?.duration, 0.1, COMPOSE_LIMITS.maxClipSeconds);
  if (!durationSeconds) throw new Error(`invalid or excessive input duration: ${meta.format?.duration}`);
  return { durationSeconds, width: vstream?.width, height: vstream?.height, hasAudio: !!astream, demuxer };
}

function runProcess(
  cmd: string,
  args: string[],
  timeoutMs: number,
  cwd?: string,
  signal?: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    // Sanitized environment: ffmpeg/ffprobe never inherit process.env (secrets).
    // cwd scopes relative path resolution to the work dir. detached puts the
    // child in its OWN process group so abort can SIGKILL the whole group.
    const child = spawn(cmd, args, {
      stdio: ["ignore", "pipe", "pipe"], // no shell
      cwd,
      detached: true,
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        HOME: cwd ?? composeWorkspaceBase(),
        LC_ALL: "C.UTF-8",
        FONTCONFIG_PATH: "/etc/fonts",
      },
    });
    const killGroup = () => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {}
      }
    };
    let abortReason: Error | null = null;
    const onAbort = () => {
      abortReason = new Error("compose aborted: lease lost");
      killGroup();
    };
    const detachAbort = () => signal?.removeEventListener("abort", onAbort); // a late abort must never hit a REUSED PGID
    if (signal) {
      if (signal.aborted) {
        abortReason = new Error("compose aborted: lease lost");
        killGroup();
      } else signal.addEventListener("abort", onAbort, { once: true });
    }

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      if (!abortReason) abortReason = new Error(`${cmd} timed out after ${timeoutMs}ms`);
      killGroup();
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      stdout += d;
      if (stdout.length > 4_000_000) killGroup();
    });
    child.stderr.on("data", (d) => {
      stderr += d;
      if (stderr.length > 4_000_000) stderr = stderr.slice(-4_000_000);
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      detachAbort();
      reject(abortReason ?? e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      detachAbort();
      abortReason
        ? reject(abortReason)
        : code === 0
          ? resolve(stdout)
          : reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-500)}`));
    });
  });
}

export function composeOutputSeconds(plan: ComposePlan): number {
  const visualSum = plan.clips.filter((c) => c.kind !== "audio").reduce((s, c) => s + c.durationSeconds, 0);
  if (visualSum > 0) return visualSum;
  const audio = plan.clips.filter((c) => c.kind === "audio");
  if (!audio.length) return 0;
  return plan.audioMode === "sequential"
    ? audio.reduce((s, c) => s + c.durationSeconds, 0)
    : Math.max(...audio.map((c) => c.durationSeconds));
}

export function composeWallClockMs(totalSeconds: number): number {
  return Math.min(
    Math.max(COMPOSE_LIMITS.minWallClockMs, totalSeconds * COMPOSE_LIMITS.wallClockPerOutputSecondMs + 120_000),
    COMPOSE_LIMITS.maxWallClockMs,
  );
}

export async function runCompose(workDir: string, plan: ComposePlan, signal?: AbortSignal): Promise<{ bytes: number }> {
  for (const c of plan.clips)
    if (c.path && !c.path.startsWith(workDir + "/")) throw new Error("compose path escapes work dir");
  for (const c of plan.clips)
    if (c.textFile && !c.textFile.startsWith(workDir + "/")) throw new Error("compose path escapes work dir");
  // drawtext reads literal UTF-8 text files (never inline-escaped filter text).
  for (const c of plan.clips) {
    if (c.kind === "text" && !c.textFile) {
      c.textFile = join(workDir, `txt-${randomUUID()}.txt`);
      await writeFile(c.textFile, c.text ?? "", "utf8");
    }
  }

  if (!plan.outPath.startsWith(workDir + "/")) throw new Error("compose path escapes work dir");
  let total = 0;
  for (const c of plan.clips) if (c.path) total += (await stat(c.path)).size;
  if (total > COMPOSE_LIMITS.maxInputBytes) throw new Error("compose inputs exceed byte cap");
  const outSeconds = composeOutputSeconds(plan);
  // Honest length limit, measured 2026-11-04: veryfast 1080p30 encodes ~3.6x
  // realtime with 2 threads on a 2-core box of the VPS class, so the 5x
  // wall-clock factor carries ~1.4x headroom. Outputs that cannot fit the
  // 40min budget (~7.5min at 1080p) are REJECTED UP FRONT instead of being
  // killed mid-encode.
  if (outSeconds * COMPOSE_LIMITS.wallClockPerOutputSecondMs + 120_000 > COMPOSE_LIMITS.maxWallClockMs) {
    throw new Error(
      `composition too long for the server time budget (>${Math.floor((COMPOSE_LIMITS.maxWallClockMs - 120_000) / COMPOSE_LIMITS.wallClockPerOutputSecondMs / 60)}min of output)`,
    );
  }

  const args = buildFfmpegArgs(plan);
  await runProcess("ffmpeg", args, composeWallClockMs(outSeconds), workDir, signal);
  const st = await stat(plan.outPath);
  if (!st.size) throw new Error("compose produced an empty file");
  return { bytes: st.size };
}

// Runtime capability check: staging/prod images ship static ffmpeg/ffprobe
// binaries (deploy dependency - the e71dec4 API image has none). Fail closed
// and honestly when they are absent; never assume dev-local availability.
// Local composition has its OWN gate (STUDIO_COMPOSE_ENABLED=1), separate from
// the paid-dispatch STUDIO_RUNS_ENABLED: authorized local testing must not
// open KIE-paid calls, and vice versa.
// Backpressure (technical, not monetary): max queued+running compositions per user.
export const COMPOSE_PER_USER_INFLIGHT = 3;

export function composeEnabled(): boolean {
  return process.env.STUDIO_COMPOSE_ENABLED === "1";
}

let runtimeAvailable: boolean | null = null;

export async function composeRuntimeAvailable(): Promise<boolean> {
  if (runtimeAvailable !== null) return runtimeAvailable;
  try {
    await runProcess("ffmpeg", ["-version"], 10_000);
    await runProcess("ffprobe", ["-version"], 10_000);
    runtimeAvailable = true;
  } catch {
    runtimeAvailable = false;
  }

  return runtimeAvailable;
}

export async function makeComposeWorkDir(runId?: string): Promise<string> {
  // runId in the dir name lets operators attribute a live/orphaned worker to
  // its run (argv alone only shows this otherwise-random path).
  return mkdtemp(join(composeWorkspaceBase(), `studio-compose-${runId ? `${runId}-` : ""}${randomUUID()}`));
}

export async function cleanupComposeWorkDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

// Online crash-orphan cleanup is disabled: age does not prove quiescence.
export async function sweepComposeOrphans(_now = Date.now()): Promise<number> {
  // Persistent workspaces can outlive an API process. Age alone cannot prove
  // the writer is dead, so no online janitor may remove them. Root-only offline
  // cleanup requires exact stopped API incarnation + free host lease.
  return 0;
}
