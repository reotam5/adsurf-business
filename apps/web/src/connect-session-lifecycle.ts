// Track only this document's initialized Connect instances. No secrets/ids.
// Unmount is not logout. Keep instances until actual app signout/deletion so
// account sessions can be disabled even after their component was closed.
const instances = new Set<{ logout: () => Promise<void> | void }>();
let generation = 0;
const invalidationListeners = new Set<() => void>();

// Document-local only. A listener cannot prevent other local cleanup.
export function subscribeConnectSessionInvalidation(listener: () => void): () => void {
  invalidationListeners.add(listener);
  return () => {
    invalidationListeners.delete(listener);
  };
}

export function connectSessionGeneration(): number {
  return generation;
}

export function isConnectSessionCurrent(expected: number): boolean {
  return expected === generation;
}

export function registerConnectInstance(instance: any): void {
  if (typeof instance?.logout === "function") instances.add(instance);
}

export async function logoutConnectInstances(): Promise<void> {
  // Invalidate pending imports/refreshes synchronously, before any await.
  generation++;
  for (const listener of [...invalidationListeners]) {
    try {
      listener();
    } catch {
      /* continue local cleanup */
    }
  }

  const current = [...instances];
  instances.clear();
  // Do not let an unavailable SDK prevent AdSurf logout. This timeout is
  // client cleanup best effort, not proof the external session was revoked.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all(
        current.map(async (instance) => {
          try {
            await instance.logout();
          } catch {
            /* no global revocation proof */
          }
        }),
      ),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 2000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
