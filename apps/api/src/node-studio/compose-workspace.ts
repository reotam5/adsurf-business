import { tmpdir } from "node:os";
// Disk-backed workspace admission. Does not qualify maximum media capacity.
// Guards fail closed on unknown filesystem state. No cleanup of live writers.
import { lstat, statfs, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { StudioError } from "./types.js";
export const COMPOSE_HOST_DISK_RESERVE = 4 * 1024 ** 3;

const unavailable = (): never => {
  throw new StudioError(
    503,
    "compose_workspace_unavailable",
    "保存先の容量または安全設定を確認できないため、合成を停止しました。",
  );
};

function unescapeMount(s: string): string {
  return s.replace(/\\([0-7]{3})/g, (_, n) => String.fromCharCode(parseInt(n, 8)));
}

// Peak additional bytes on the SAME shared filesystem, not reserved quota.
// API inputs remain through publication; supervisor stages a second input copy.
// Codec output is RAM tmpfs; retained broker/API fetch/probe outputs are disk.
export function composeAdditionalDiskBytes(
  inputBytes: number,
  outputBytes: number,
  phase: "before-inputs" | "inputs-present" | "broker-result" | "fetched-result",
): number {
  if (![inputBytes, outputBytes].every((n) => Number.isSafeInteger(n) && n >= 0)) unavailable();
  const n =
    phase === "before-inputs"
      ? Math.max(2 * inputBytes + outputBytes, inputBytes + 3 * outputBytes)
      : phase === "inputs-present"
        ? Math.max(inputBytes + outputBytes, 3 * outputBytes)
        : phase === "broker-result"
          ? 2 * outputBytes
          : phase === "fetched-result"
            ? outputBytes
            : NaN;
  if (!Number.isSafeInteger(n) || n < 0) unavailable();
  return n;
}

export async function requireComposeWorkspace(base: string, bytesToWrite: number): Promise<void> {
  if (!Number.isSafeInteger(bytesToWrite) || bytesToWrite < 0 || !base.startsWith("/") || resolve(base) !== base)
    unavailable();
  try {
    const st = await lstat(base);
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid?.() || (st.mode & 0o777) !== 0o700)
      unavailable();
    // Require an exact mounted base, not a writable directory after reboot when
    // the host bind mount did not come back. Mount flags are inspected, not inferred.
    const mounts = (await readFile("/proc/self/mountinfo", "utf8"))
      .trim()
      .split("\n")
      .map((l) => l.split(" "));
    const m = mounts.filter((parts) => unescapeMount(parts[4] ?? "") === base).at(-1);
    if (!m)
      throw new StudioError(
        503,
        "compose_workspace_unavailable",
        "保存先が安全な作業領域としてマウントされていないため、合成を停止しました。",
      );
    const flags = new Set(m[5].split(","));
    if (!["rw", "noexec", "nosuid", "nodev"].every((f) => flags.has(f))) unavailable();
    const fs = await statfs(base);
    const free = Number(fs.bavail) * Number(fs.bsize);
    if (!Number.isSafeInteger(free) || !Number.isSafeInteger(COMPOSE_HOST_DISK_RESERVE + bytesToWrite)) unavailable();
    if (free < COMPOSE_HOST_DISK_RESERVE + bytesToWrite) {
      console.warn("COMPOSE_SPACE_REFUSED", {
        requiredBytes: COMPOSE_HOST_DISK_RESERVE + bytesToWrite,
        freeBytes: free,
        reserveBytes: COMPOSE_HOST_DISK_RESERVE,
      });
      throw new StudioError(
        503,
        "compose_space_insufficient",
        `合成用の一時空き容量が不足しています。この処理の追加作業領域は最大 ${Math.ceil(bytesToWrite / 1048576)} MiB です。時間をおいて再度お試しください。空き容量はほかの処理でも変わります。`,
      );
    }
  } catch (error) {
    if (error instanceof StudioError) throw error;
    unavailable();
  }
}

// IO can fail after admission because other services share the disk. Translate
// only explicit local filesystem failures; do not conflate provider/lease errors.
export function composeWorkspaceError(error: unknown): never {
  const code = (error as { code?: string })?.code;
  if (["ENOSPC", "EDQUOT", "EACCES", "EROFS", "ENOENT", "ENOTDIR"].includes(code ?? "")) unavailable();
  throw error;
}

export function composeWorkspaceBase(): string {
  const p = process.env.STUDIO_COMPOSE_WORKDIR;
  if (p === undefined) return tmpdir();
  if (!p.startsWith("/") || resolve(p) !== p) unavailable();
  return p;
}
