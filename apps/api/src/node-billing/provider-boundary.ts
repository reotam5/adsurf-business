import { BillingError } from "./errors.js";
function timeoutHold(): never {
  throw new BillingError(
    "delete_verification_delayed",
    "処理結果を確認できませんでした。しばらくしてからもう一度お試しください。",
    409,
  );
}

const REQUEST_TIMEOUT = 2_000;

// Each provider call has a hard client timeout and zero SDK retries. A local
// total budget also limits paginated reads under the identity locks. Never
// accept a provider result that arrives after the budget.
export function boundedProvider(client: any) {
  let deadline: number | null = null;
  const wrap = (target: any): any =>
    new Proxy(target, {
      get(obj, key) {
        const value = obj[key];
        if (typeof value === "function")
          return async (...args: any[]) => {
            deadline ??= Date.now() + 8_000;
            const left = deadline - Date.now();
            if (left <= 0) timeoutHold();
            const options = { timeout: Math.min(REQUEST_TIMEOUT, left), maxNetworkRetries: 0 };
            const slots: Record<string, number> = {
              list: 1,
              create: 1,
              search: 1,
              retrieve: 2,
              update: 2,
              expire: 2,
              listPaymentMethods: 2,
              listSources: 2,
              detach: 2,
              deleteSource: 3,
              cancel: 2,
            };
            const optionIndex = slots[String(key)];
            if (optionIndex === undefined || args.length !== optionIndex + 1)
              throw new Error("Bounded provider requires explicit final request-options argument");
            args[optionIndex] = { ...args[optionIndex], ...options };
            const out = await value.apply(obj, args);
            if (Date.now() > deadline) timeoutHold();
            return out;
          };
        return value && typeof value === "object" ? wrap(value) : value;
      },
    });
  return wrap(client);
}

// A shared sum-budget for mixed custom-fetch/SDK paths. The supplied function
// must install its timeout in the actual transport; Promise.race is not cancel.
export function providerBudget(total = 8_000) {
  let deadline: number | null = null;
  return {
    async call<T>(fn: (timeout: number) => Promise<T>): Promise<T> {
      deadline ??= Date.now() + total;
      const left = deadline - Date.now();
      if (left <= 0) timeoutHold();
      const out = await fn(Math.min(REQUEST_TIMEOUT, left));
      if (Date.now() > deadline) timeoutHold();
      return out;
    },
  };
}
