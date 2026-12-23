import { lstat, realpath, mkdir, statfs, open } from "node:fs/promises";
import { constants } from "node:fs";
import { resolve, join } from "node:path";
export const VED_SPOOL_ADMISSION_BYTES = 8 * 1024 ** 3;
export const VED_SPOOL_RESERVE_BYTES = 2 * 1024 ** 3;

export function assertSpoolSpace(s: { type: number; bavail: number; bsize: number }, minimum: number): void {
  if (
    !Number.isSafeInteger(s.type) ||
    !Number.isSafeInteger(s.bavail) ||
    s.bavail < 0 ||
    !Number.isSafeInteger(s.bsize) ||
    s.bsize <= 0 ||
    !Number.isSafeInteger(s.bavail * s.bsize)
  )
    throw new Error("Unverifiable VED spool capacity");
  if (s.type === 0x01021994) throw new Error("VED spool must be disk-backed, not tmpfs");
  if (s.bavail * s.bsize < minimum) throw new Error("VED spool available-space reserve exhausted");
}

export async function boundedSpoolCheck(check: () => Promise<void>, timeoutMs = 2000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      check(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("VED spool capacity check timed out")), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function checkSpoolSpace(path: string, minimum: number): Promise<void> {
  await boundedSpoolCheck(async () => assertSpoolSpace(await statfs(path), minimum));
}

/** Only a canonical owner-controlled directory is adopted. Unknown contents are
 * preserved, including crash leftovers: prefixes are not proof of ownership. */
export async function prepareSpoolRoot(path: string): Promise<void> {
  if (resolve(path) !== path) throw new Error("VED spool path must be absolute and canonical");
  await mkdir(path, { recursive: true, mode: 0o700 });
  const s = await lstat(path);
  if (
    !s.isDirectory() ||
    s.isSymbolicLink() ||
    (await realpath(path)) !== path ||
    s.uid !== process.getuid?.() ||
    (s.mode & 0o022) !== 0
  )
    throw new Error("Unsafe VED spool ownership or permissions");
  const marker = join(path, ".ved-spool-owner.json");
  let fd;
  try {
    fd = await open(marker, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    await fd.writeFile(JSON.stringify({ version: 2, uid: s.uid, inode: s.ino }));
    await fd.sync();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  } finally {
    await fd?.close();
  }

  const m = await open(marker, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = await m.stat();
    if (!st.isFile() || st.uid !== s.uid || (st.mode & 0o077) !== 0 || st.size > 1024)
      throw new Error("Unsafe VED spool owner marker");
    const v = JSON.parse(await m.readFile("utf8"));
    if (v.version !== 2 || v.uid !== s.uid || v.inode !== s.ino)
      throw new Error(
        "VED spool owner marker mismatch: preserve directory; operator must verify ownership and recover marker explicitly",
      );
  } finally {
    await m.close();
  }
}

/** Sticky failure, serial checks. Caller must await before publication. This is
 * headroom protection, not a hard physical quota against concurrent writers. */
export function createSpoolReserveGuard(check: () => Promise<void>, onFailure: () => void) {
  let failure: Error | null = null;
  let pending: Promise<void> | null = null;
  let stopped = false;
  const verify = async () => {
    if (failure) throw failure;
    if (stopped) throw new Error("VED spool guard stopped");
    if (!pending)
      pending = boundedSpoolCheck(check)
        .catch((e) => {
          failure = e instanceof Error ? e : new Error(String(e));
          onFailure();
          throw failure;
        })
        .finally(() => {
          pending = null;
        });
    await pending;
    if (failure) throw failure;
  };
  const timer = setInterval(() => {
    void verify().catch(() => {});
  }, 1000);
  timer.unref();
  return {
    verify,
    assertHealthy() {
      if (failure) throw failure;
      if (stopped) throw new Error("VED spool guard stopped");
    },
    async stop() {
      clearInterval(timer);
      await pending?.catch(() => {});
      stopped = true;
    },
  };
}
