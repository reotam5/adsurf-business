// 合成プレビュー (composition preview) core: local ffmpeg composition of
// already-produced assets. NO provider calls, NO billing - zero KIE usage.
//
// SEMANTICS STATUS (2026-11-04): v1 semantics below are the API worker's
// recommendation, pending UI/lead confirmation (main coordination):
//   - videos concatenated in the order given by the caller (UI-owned ordering)
//   - every input's embedded audio + connected audio assets mixed from t=0,
//     trimmed to the video length; audio-only graphs produce m4a
//   - videos normalized to the FIRST clip's resolution, 30fps, h264/aac mp4
// The builder is pure and unit-verified locally with synthetic assets; the
// catalog/routes wiring ships only after the semantics answer lands.
//
// SECURITY (same bar as generation):
//   - args are built from server-generated UUID temp paths only; no user
//     string ever reaches the ffmpeg command line (spawn, no shell)
//   - input count/bytes caps, per-run wall-clock timeout, -t duration cap,
//     thread cap; temp dir always removed in finally
//   - inputs are downloaded from OUR storage via server-side signed URLs
//     (execution.ts); no user-supplied URL reaches this module
import { spawn } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export const COMPOSE_LIMITS = {
  maxInputs: 32,
  maxInputBytes: 2 * 1024 * 1024 * 1024, // 2 GiB total across inputs
  maxOutputSeconds: 30 * 60,             // -t cap: never compose beyond 30 min
  wallClockMs: 10 * 60 * 1000,           // hard timeout per compose
  threads: 2,                            // CPU fairness on a shared VPS
  fps: 30,
} as const;

export type ProbedInput = {
  path: string;          // server temp path (UUID name)
  kind: "video" | "audio";
  durationSeconds: number;
  width?: number;
  height?: number;
  hasAudio: boolean;
};

export type ComposePlan = {
  videos: ProbedInput[]; // in final playback order (caller/UI owns ordering)
  audios: ProbedInput[]; // underlay tracks, mixed from t=0
  outPath: string;       // server temp path
};

// Pure ffmpeg argument builder. Deterministic given probed inputs.
export function buildFfmpegArgs(plan: ComposePlan): string[] {
  // Local temp files ONLY (security 2026-11-04): inputs are fetched server-side via the
  // pinned downloader into UUID files before planning; ffmpeg must never open a URL,
  // playlist or delegate protocol. The whitelist makes a smuggled path fail closed.
  const inputs: string[] = [];
  for (const v of plan.videos) inputs.push("-protocol_whitelist", "file", "-i", v.path);
  for (const a of plan.audios) inputs.push("-protocol_whitelist", "file", "-i", a.path);

  const totalSeconds = plan.videos.reduce((s, v) => s + v.durationSeconds, 0)
    || plan.audios.reduce((s, a) => s + a.durationSeconds, 0);
  const tCap = Math.min(Math.ceil(totalSeconds) + 60, COMPOSE_LIMITS.maxOutputSeconds);

  const args: string[] = ["-hide_banner", "-y", "-threads", String(COMPOSE_LIMITS.threads), ...inputs];

  if (plan.videos.length > 0) {
    const w = plan.videos[0].width ?? 1280;
    const h = plan.videos[0].height ?? 720;
    // Normalize each video: scale preserving aspect, pad to target, fps, setsar.
    const chains: string[] = [];
    plan.videos.forEach((v, i) => {
      chains.push(
        `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,fps=${COMPOSE_LIMITS.fps},setsar=1,format=yuv420p[v${i}]`,
      );
    });
    // Video concat. Embedded audio per clip is normalized to aac 48k stereo and
    // concatenated alongside; clips without embedded audio contribute silence.
    plan.videos.forEach((v, i) => {
      if (v.hasAudio) {
        chains.push(`[${i}:a]aresample=48000,aformat=channel_layouts=stereo[a${i}]`);
      } else {
        chains.push(`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${v.durationSeconds.toFixed(3)}[a${i}]`);
      }
    });
    const vLabels = plan.videos.map((_, i) => `[v${i}]`).join("");
    const aLabels = plan.videos.map((_, i) => `[a${i}]`).join("");
    chains.push(`${vLabels}concat=n=${plan.videos.length}:v=1:a=0[vout]`);
    chains.push(`${aLabels}concat=n=${plan.videos.length}:v=0:a=1[vaudio]`);
    // Underlay: mix concatenated video audio with external audio tracks.
    const audioCount = plan.audios.length;
    if (audioCount > 0) {
      const mixInputs = ["[vaudio]"];
      plan.audios.forEach((a, j) => {
        const idx = plan.videos.length + j;
        chains.push(`[${idx}:a]aresample=48000,aformat=channel_layouts=stereo[u${j}]`);
        mixInputs.push(`[u${j}]`);
      });
      chains.push(`${mixInputs.join("")}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0,atrim=duration=${totalSeconds.toFixed(3)}[aout]`);
    } else {
      chains.push(`[vaudio]atrim=duration=${totalSeconds.toFixed(3)}[aout]`);
    }
    args.push(
      "-filter_complex", chains.join(";"),
      "-map", "[vout]", "-map", "[aout]",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
      "-c:a", "aac", "-b:a", "160k",
      "-t", String(tCap), "-movflags", "+faststart", plan.outPath,
    );
  } else {
    // Audio-only: concatenate underlay tracks in order into a single output.
    const chains: string[] = [];
    plan.audios.forEach((a, j) => {
      const idx = plan.videos.length + j; // videos.length === 0 here
      chains.push(`[${idx}:a]aresample=48000,aformat=channel_layouts=stereo[u${j}]`);
    });
    chains.push(`${plan.audios.map((_, j) => `[u${j}]`).join("")}concat=n=${plan.audios.length}:v=0:a=1[aout]`);
    args.push(
      "-filter_complex", chains.join(";"),
      "-map", "[aout]", "-c:a", "aac", "-b:a", "160k",
      "-t", String(tCap), "-movflags", "+faststart", plan.outPath,
    );
  }
  return args;
}

export async function probeInput(path: string, kind: "video" | "audio"): Promise<ProbedInput> {
  const out = await runProcess("ffprobe", [
    "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path,
  ], 30_000);
  const meta = JSON.parse(out);
  const streams = Array.isArray(meta.streams) ? meta.streams : [];
  const vstream = streams.find((s: any) => s.codec_type === "video");
  const astream = streams.find((s: any) => s.codec_type === "audio");
  const durationSeconds = Number(meta.format?.duration);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > COMPOSE_LIMITS.maxOutputSeconds) {
    throw new Error(`invalid or excessive input duration: ${meta.format?.duration}`);
  }
  // Pixel-bound guard: absurd frame sizes are a memory/CPU bomb on a shared VPS.
  if (vstream && (Number(vstream.width) > 8192 || Number(vstream.height) > 8192)) {
    throw new Error(`input frame too large: ${vstream.width}x${vstream.height}`);
  }
  return {
    path, kind, durationSeconds,
    width: vstream?.width, height: vstream?.height,
    hasAudio: !!astream,
  };
}

function runProcess(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] }); // no shell: args cannot be injected
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${cmd} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on("data", (d) => { stdout += d; if (stdout.length > 4_000_000) child.kill("SIGKILL"); });
    child.stderr.on("data", (d) => { stderr += d; if (stderr.length > 4_000_000) stderr = stderr.slice(-4_000_000); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-500)}`));
    });
  });
}

// Execute one compose plan inside a fresh temp dir that is ALWAYS removed.
// Callers pass already-downloaded input file paths inside `workDir`.
export async function runCompose(workDir: string, plan: ComposePlan): Promise<{ bytes: number }> {
  if (plan.videos.length + plan.audios.length === 0) throw new Error("nothing to compose");
  if (plan.videos.length + plan.audios.length > COMPOSE_LIMITS.maxInputs) throw new Error("too many inputs");
  // Path discipline: every path the plan references must live inside this run's work dir.
  for (const p of [...plan.videos, ...plan.audios].map((i) => i.path).concat(plan.outPath)) {
    if (!p.startsWith(workDir + "/")) throw new Error("compose path escapes work dir");
  }
  // Byte cap across all inputs (defense in depth on top of the download-time cap).
  let total = 0;
  for (const i of [...plan.videos, ...plan.audios]) total += (await stat(i.path)).size;
  if (total > COMPOSE_LIMITS.maxInputBytes) throw new Error("compose inputs exceed byte cap");
  const args = buildFfmpegArgs(plan);
  await runProcess("ffmpeg", args, COMPOSE_LIMITS.wallClockMs);
  const st = await stat(plan.outPath);
  if (!st.size) throw new Error("compose produced an empty file");
  return { bytes: st.size };
}

export async function makeComposeWorkDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), `studio-compose-${randomUUID()}`));
}

export async function cleanupComposeWorkDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}
