import { AsyncLocalStorage } from "node:async_hooks";
type Origin = { channel: "app" | "mcp"; userId: string };

const origin = new AsyncLocalStorage<Origin>();

// Only authenticated server adapters call this. No request/header/body origin flags.
export function withGenerationOrigin<T>(channel: Origin["channel"], userId: string, fn: () => T): T {
  return origin.run({ channel, userId }, fn);
}

export function appOfferAllowed(userId: string) {
  const o = origin.getStore();
  return o?.channel === "app" && o.userId === userId;
}
