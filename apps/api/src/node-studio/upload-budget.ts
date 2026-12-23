// In-flight upload memory budget. The upload route buffers the whole file, so up to 100 MB per request
// sits in memory (plus hash/probe copies). Reserve before reading the body, release in the handler finally (after all work, not on socket close).
// Process-local by design (one budget per API process); the numbers are conservative and tunable by env.
const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

const GLOBAL_MAX = () => num(process.env.STUDIO_UPLOAD_INFLIGHT_BYTES_GLOBAL, 900_000_000);
const USER_MAX_BYTES = () => num(process.env.STUDIO_UPLOAD_INFLIGHT_BYTES_USER, 450_000_000);
const USER_MAX_COUNT = 2;
// Accounted peak = file bytes x factor: the buffered body plus transient copies (chunk concat, probe/broker write, storage SDK).
// Unmeasured in a running app; 2 is a conservative placeholder to be set from HIS memory timing.
const PEAK_FACTOR = () => num(process.env.STUDIO_UPLOAD_PEAK_COPY_FACTOR, 2);
let globalBytes = 0;
const byUser = new Map<string, { bytes: number; count: number }>();

/** Returns a release function, or null when over budget (caller answers 429 before reading the body). */
export const MULTIPART_FILE_MAX = 210 * 1024 * 1024; // must equal the multipart plugin fileSize limit

export type UploadReservation = { bytes: number; release: () => void };

export function reserveUpload(
  userId: string,
  declaredLength: number | undefined,
  fallbackBytes = MULTIPART_FILE_MAX,
): UploadReservation | null {
  const want = Math.max(
    1,
    Math.min(declaredLength && Number.isFinite(declaredLength) ? declaredLength : fallbackBytes, MULTIPART_FILE_MAX),
  );
  const weight = want * PEAK_FACTOR();
  const u = byUser.get(userId) ?? { bytes: 0, count: 0 };
  if (u.count >= USER_MAX_COUNT || u.bytes + weight > USER_MAX_BYTES() || globalBytes + weight > GLOBAL_MAX())
    return null;
  u.bytes += weight;
  u.count += 1;
  byUser.set(userId, u);
  globalBytes += weight;
  let done = false;
  const release = () => {
    if (done) return;
    done = true;
    globalBytes -= weight;
    const cur = byUser.get(userId);
    if (!cur) return;
    cur.bytes -= weight;
    cur.count -= 1;
    if (cur.count <= 0) byUser.delete(userId);
  };
  return { bytes: want, release };
}
