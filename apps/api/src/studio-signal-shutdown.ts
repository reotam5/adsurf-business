import "./env.js";
import { studioProcessReceipt } from "./studio-process-receipt.js";
import type { FastifyInstance } from "fastify";
import { ownedStudioWork } from "./node-studio/owned-work.js";
import { stopStudioRunner } from "./node-studio/execution.js";
import { llmDrainTimeoutMs } from "./node-studio/llm-execution-policy.js";
import { drainNamedWork } from "./shutdown-drain.js";

// Used only by the direct API entries. HTTP-only carrier consumers keep their
// existing gate/owner protocol and never install these process handlers.
export function installStudioSignalShutdown(app: FastifyInstance, invoice: { stop(): Promise<unknown> }) {
  const receipt = studioProcessReceipt("api");
  let closing = false;
  app.addHook("onRequest", async (_request, reply) => {
    if (closing) return reply.code(503).send({ error: { code: "deployment_maintenance" } });
  });
  let shutdown: Promise<void> | null = null;
  const stop = (signal: string) => {
    if (shutdown) return shutdown;
    closing = true;
    ownedStudioWork.drain();
    shutdown = (async () => {
      const budget = llmDrainTimeoutMs();
      const result = await drainNamedWork(
        {
          executor: () => stopStudioRunner(budget),
          invoice: () => invoice.stop(),
          http_and_registered_timers: () => app.close(),
        },
        budget,
      );
      receipt.shutdown(signal, result);
      process.exit(result.drained ? 0 : 1);
    })();
    return shutdown;
  };
  process.on("SIGTERM", () => {
    void stop("SIGTERM");
  });
  process.on("SIGINT", () => {
    void stop("SIGINT");
  });
  return stop;
}
