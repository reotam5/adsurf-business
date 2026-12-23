import "./env.js";
import { randomUUID } from "node:crypto";
import { writeSync } from "node:fs";
export type ShutdownRole = "api" | "worker";

const roleLanes = Object.freeze({
  api: Object.freeze(["executor", "invoice", "http_and_registered_timers"]),
  worker: Object.freeze(["executor"]),
});

const owners = new Map<ShutdownRole, ReturnType<typeof makeOwner>>();

function makeOwner(role: ShutdownRole) {
  const release = process.env.STUDIO_RELEASE_ID;
  if (!release || !/^[a-f0-9]{40}$/.test(release)) throw new Error("studio_release_identity_required");
  const bootId = randomUUID(),
    lanes = [...roleLanes[role]];
  const identity = { type: "adsurf_shutdown_v1", role, bootId, release, lanes };
  let terminal = false;
  const emit = (record: object) => writeSync(1, JSON.stringify(record) + "\n");
  // Identity is asserted by this process. The release receiver must bind it to
  // independently inspected container/image generation; this is not self-proof.
  emit({ ...identity, event: "startup", signal: null });
  return Object.freeze({
    shutdown(signal: string, result: { drained: boolean; pending: string[]; failed: string[] }) {
      if (terminal) throw new Error("studio_duplicate_shutdown_receipt");
      if (!["SIGTERM", "SIGINT"].includes(signal)) throw new Error("studio_shutdown_signal_invalid");
      const pending = [...result.pending].sort(),
        failed = [...result.failed].sort();
      for (const entries of [pending, failed])
        if (new Set(entries).size !== entries.length || entries.some((x) => !lanes.includes(x)))
          throw new Error("studio_shutdown_lanes_invalid");
      if (result.drained !== (pending.length === 0 && failed.length === 0))
        throw new Error("studio_shutdown_result_invalid");
      terminal = true;
      emit({ ...identity, event: "shutdown", signal, drained: result.drained, pending, failed });
    },
  });
}

export function studioProcessReceipt(role: ShutdownRole) {
  let owner = owners.get(role);
  if (!owner) {
    owner = makeOwner(role);
    owners.set(role, owner);
  }

  return owner;
}
