// One named background lane, no overlapping passes. Stopping is synchronous;
// its in-flight promise remains owned until settlement, including rejection.
export function startOwnedInterval(options: {
  run: () => Promise<unknown>;
  onError: () => void;
  intervalMs: number;
  immediate?: boolean;
}) {
  let stopped = false;
  let pending: Promise<void> | null = null;
  const tick = () => {
    if (stopped || pending) return;
    pending = Promise.resolve()
      .then(options.run)
      .then(
        () => {},
        () => {
          options.onError();
        },
      )
      .finally(() => {
        pending = null;
      });
  };
  const timer = setInterval(tick, options.intervalMs);
  timer.unref?.();
  if (options.immediate) tick();
  return Object.freeze({
    snapshot: () => ({ stopped, pending: pending !== null }),
    stop() {
      stopped = true;
      clearInterval(timer);
      return pending ?? Promise.resolve();
    },
  });
}
