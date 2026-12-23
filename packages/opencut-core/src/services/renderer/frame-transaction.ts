// One shared compositor/cache transaction. Ordinary work cannot consume
// the export's reserved slot, and a second export is rejected before it starts.
const MAX_ORDINARY_FRAMES = 7;
let ordinaryOutstanding = 0;
let exportOutstanding = 0;
let exportActive = false;
let tail: Promise<void> = Promise.resolve();

export async function withExportSession<T>(work: () => Promise<T>): Promise<T> {
  if (exportActive) throw new Error("An export is already in progress");
  exportActive = true;
  try {
    return await work();
  } finally {
    exportActive = false;
  }
}

export function withSharedRenderFrame<T>(
  work: () => Promise<T>,
  { exportFrame = false }: { exportFrame?: boolean } = {},
): Promise<T> {
  if (exportFrame) {
    if (!exportActive || exportOutstanding !== 0) {
      return Promise.reject(new Error("Invalid export frame admission"));
    }

    exportOutstanding++;
  } else {
    if (ordinaryOutstanding >= MAX_ORDINARY_FRAMES) {
      return Promise.reject(new Error("Render queue is busy"));
    }

    ordinaryOutstanding++;
  }

  const run = tail.then(work);
  tail = run.then(
    () => undefined,
    () => undefined,
  );
  return run.finally(() => {
    if (exportFrame) exportOutstanding--;
    else ordinaryOutstanding--;
  });
}
