import { AsyncLocalStorage } from "node:async_hooks";
export type RecoveryCounts = {
  attempted: number;
  completed: number;
  failed: number;
  integrityConflicts: number;
  remainingEligible: number;
  unknownRetained: number;
};

export type RecoveryLane = "llm" | "uncertain" | "invoice";

export const newRecoveryCounts = (): RecoveryCounts => ({
  attempted: 0,
  completed: 0,
  failed: 0,
  integrityConflicts: 0,
  remainingEligible: 0,
  unknownRetained: 0,
});

export type RecoveryContext = { cap: number; lanes: Record<RecoveryLane, RecoveryCounts> };

const storage = new AsyncLocalStorage<RecoveryContext>();
export const recoveryContext = () => storage.getStore();
export const withRecoveryContext = <T>(context: RecoveryContext, fn: () => Promise<T>) => storage.run(context, fn);

export function assertRecoveryOnlyEnvironment() {
  if (
    process.env.STUDIO_RECOVERY_ONLY !== "1" ||
    process.env.STUDIO_BACKGROUND_ENABLED !== "0" ||
    process.env.TZ !== "UTC" ||
    process.env.STUDIO_BILLING_EFFECTS_ENABLED !== "false" ||
    !/^[a-f0-9]{40}$/.test(process.env.STUDIO_RELEASE_ID ?? "")
  )
    throw new Error("recovery_gate_refused");
}
