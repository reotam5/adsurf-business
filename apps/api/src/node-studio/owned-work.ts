import { AsyncLocalStorage } from "node:async_hooks";

// Recheck process readiness immediately before new executor roots, including
// after async native auth/resource checks. Background callers have no HTTP
// admission context and retain their existing behavior.
const admissionContext = new AsyncLocalStorage<() => void>();

export function withStudioAdmission<T>(assertReady: () => void, body: () => T): T {
  return admissionContext.run(assertReady, body);
}

// HTTP response completion is not an executor drain receipt. A root remains
// owned until its body AND every explicitly registered detached child settle.
// The async context belongs to one root, including callbacks it schedules.
export function createOwnedStudioWork() {
  type Root = { label: string; settled: boolean; children: number };
  const context = new AsyncLocalStorage<Root>();
  const roots = new Set<Root>();
  let draining = false;
  let orphaned = false;
  const collect = (root: Root) => {
    if (root.settled && root.children === 0) roots.delete(root);
  };
  return Object.freeze({
    async run<T>(label: string, body: () => Promise<T>): Promise<T> {
      const parent = context.getStore();
      if (parent && roots.has(parent) && !parent.settled) return body();
      if (parent) {
        orphaned = true;
        throw new Error("studio_owned_work_parent_settled");
      }

      admissionContext.getStore()?.();
      if (draining || orphaned) throw new Error("studio_owned_work_draining");
      const root: Root = { label, settled: false, children: 0 };
      roots.add(root);
      return context.run(root, async () => {
        try {
          return await body();
        } finally {
          root.settled = true;
          collect(root);
        }
      });
    },
    async child<T>(body: () => PromiseLike<T>): Promise<T> {
      const root = context.getStore();
      if (!root || !roots.has(root) || root.settled) {
        // A detached callback without a live owner must never look drained.
        // Latch unknown ownership until process replacement, not a reset API.
        orphaned = true;
        throw new Error("studio_owned_work_orphaned");
      }

      root.children++;
      try {
        return await body();
      } finally {
        root.children--;
        collect(root);
      }
    },
    drain() {
      draining = true;
    },
    state() {
      const rows = [...roots];
      return {
        draining,
        orphaned,
        activeRoots: rows.filter((r) => !r.settled).length,
        activeChildren: rows.reduce((n, r) => n + r.children, 0),
        ownedRoots: roots.size,
        drained: roots.size === 0 && !orphaned,
      };
    },
  });
}

export const ownedStudioWork = createOwnedStudioWork();
