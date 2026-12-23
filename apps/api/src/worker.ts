import "./env.js";
import { studioProcessReceipt } from "./studio-process-receipt.js";
import { llmDrainTimeoutMs } from "./node-studio/llm-execution-policy.js";
// Studio durable executor. Runs sync-chat dispatch plus
// orphan and completed-receipt recovery OUTSIDE the watch-reloaded API
// process so dev hot reloads, API crashes and API deploys never interrupt an
// in-flight provider call. The API keeps HTTP enqueue only.
//
// Safety model (all in node-studio/execution.ts):
// - queued->running claims carry executor id + fencing deadline with heartbeat;
// - publish requires a live claim (a stale worker can never overwrite output);
// - a worker death lets the claim expire and orphan recovery settles
//   pending_usage + recovery_required - NEVER a silent paid resend;
// - a dedicated direct PostgreSQL session serializes worker cycles;
//   per-run claims fence an active request if the advisory session is lost.
//   API cutover requires an explicit old-dispatcher drain, never overlap.
//
// Cutover: default keeps loops in the API (STUDIO_EXECUTION_LOOPS_ENABLED
// unset). At controlled install, set STUDIO_EXECUTION_LOOPS_ENABLED=0 on the
// API service and STUDIO_BACKGROUND_ENABLED=1 here.
//
// Hot reload is deliberately OFF for this process (plain `node dist/worker.js`):
// reloading the executor reintroduces the exact failure this service removes.
// Iterate on execution code with an explicit worker rebuild + restart.
import { startStudioRunner, stopStudioRunner, preflightLlmExecutor } from "./node-studio/execution.js";
import { containedMediaProbeClient } from "./node-studio/contained-media-probe-client.js";
import * as billing from "./node-billing/helpers.js";

const receipt = studioProcessReceipt("worker");

if (process.env.STUDIO_BACKGROUND_ENABLED !== "1") {
  console.info("AdSurf worker idle: STUDIO_BACKGROUND_ENABLED is not 1 (studio execution loops disabled).");
  setInterval(() => {}, 60_000);
} else {
  // Media-retention cleanup remains with the configured API service.
  process.env.STUDIO_EXECUTOR_ROLE = "llm";
  process.env.STUDIO_CLEANUP_ENABLED = "0";
  await preflightLlmExecutor();
  // Same probe wiring as the API (node-studio-app.ts): an executor that runs
  // the run loop without it can never admit a generated output, so every paid
  // output would fail closed as "admission unavailable" in this process.
  const probeSocket = process.env.STUDIO_CONTAINED_PROBE_SOCKET;
  startStudioRunner({ billing, ...(probeSocket ? { mediaProbe: containedMediaProbeClient(probeSocket) } : {}) });
  setInterval(() => {}, 60_000); // runner timer is unref-ed; keep worker alive
  console.info("AdSurf worker: sync-chat execution loop started (durable executor).");
}

let stopping = false;

async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.info(`AdSurf worker: ${signal} received; draining in-flight execution (no new cycles).`);
  try {
    await stopStudioRunner(llmDrainTimeoutMs());
    receipt.shutdown(signal, { drained: true, pending: [], failed: [] });
    process.exit(0);
  } catch {
    receipt.shutdown(signal, { drained: false, pending: ["executor"], failed: [] });
    process.exit(1);
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));

process.on("SIGINT", () => void shutdown("SIGINT"));
