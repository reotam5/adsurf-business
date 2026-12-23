// Fail closed on a shutdown budget expiry. A timeout never turns outstanding
// work into a completed receipt. Only fixed lane names enter the receipt.
export async function drainNamedWork(lanes: Record<string, () => Promise<unknown>>, budgetMs: number) {
  const pending = new Set(Object.keys(lanes));
  const failed = new Set<string>();
  const settled = Promise.all(
    Object.entries(lanes).map(async ([name, stop]) => {
      try {
        await stop();
      } catch {
        failed.add(name);
      } finally {
        pending.delete(name);
      }
    }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    settled,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, budgetMs);
    }),
  ]);
  if (timer) clearTimeout(timer);
  return { drained: pending.size === 0 && failed.size === 0, pending: [...pending].sort(), failed: [...failed].sort() };
}
