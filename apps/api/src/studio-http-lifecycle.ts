import type { FastifyInstance, FastifyRequest } from "fastify";
import { readFileSync } from "node:fs";
import { ownedStudioWork, withStudioAdmission } from "./node-studio/owned-work.js";

// Deployment readiness is process-wide, not a user/workflow authorization grant.
// Keep the existing TXT gate wire shape during a separately reviewed cutover.
export function validStudioGate(gate: unknown, release: string, now = Date.now()): boolean {
  if (!gate || typeof gate !== "object" || Array.isArray(gate)) return false;
  const g = gate as Record<string, unknown>;
  return (
    Object.keys(g).sort().join(",") === "expiresAt,mode,release" &&
    g.mode === "active" &&
    g.release === release &&
    Number.isSafeInteger(g.expiresAt) &&
    Number(g.expiresAt) > now &&
    Number(g.expiresAt) <= now + 15000
  );
}

export function installStudioHttpLifecycle(
  app: FastifyInstance,
  options: {
    gatePath: string;
    release: string;
    plane: "api" | "txt";
  },
) {
  let closing = false;
  let controlFailure = false;
  const pending = new Set<FastifyRequest>();
  const pathAllowed = (request: FastifyRequest) => {
    // Fastify may decode static segments before choosing a handler. The raw
    // URL is not a safe way to decide which process owns that handler.
    const route = request.routeOptions.url;
    const runRoute =
      request.method === "POST" &&
      (route === "/api/studio/workflows/:id/nodes/:nodeId/quote" ||
        route === "/api/studio/workflows/:id/nodes/:nodeId/run");
    if (options.plane === "api") return !runRoute;
    if (!runRoute || /[%?\\]/.test(request.url)) return false;
    return (
      /^\/api\/studio\/workflows\/[^/]+\/nodes\/[^/]+\/(quote|run)$/.test(request.url) &&
      !request.url.split("/").some((part) => part === "." || part === "..")
    );
  };
  const gateIsReady = () => {
    if (closing || controlFailure) return false;
    try {
      return validStudioGate(JSON.parse(readFileSync(options.gatePath, "utf8")), options.release);
    } catch {
      return false;
    }
  };
  const assertReady = () => {
    if (!gateIsReady())
      throw Object.assign(new Error("studio_deployment_maintenance"), {
        statusCode: 503,
        code: "deployment_maintenance",
      });
  };
  // Wrap actual product handlers, not an imported Fastify constructor. Native
  // requireUser/loadWorkflow/accessFor keep their existing business semantics.
  app.addHook("onRoute", (route) => {
    const handler = route.handler;
    route.handler = function (request, reply) {
      return withStudioAdmission(assertReady, () => handler.call(this, request, reply));
    };
  });
  app.addHook("onRequest", async (request, reply) => {
    if (!pathAllowed(request)) return reply.code(404).send({ error: { code: "not_found" } });
    if (!gateIsReady()) return reply.code(503).send({ error: { code: "deployment_maintenance" } });
    pending.add(request);
  });
  app.addHook("onResponse", async (request) => {
    pending.delete(request);
  });
  // Abort/timeout alone never removes a ticket. Process replacement is needed
  // for unresolved aborted HTTP work; do not pretend close() is its settlement.
  const snapshot = () => {
    const owned = ownedStudioWork.state();
    return {
      closing,
      controlFailure,
      activeRequests: pending.size,
      owned,
      drained:
        closing &&
        !controlFailure &&
        pending.size === 0 &&
        owned.draining &&
        owned.drained &&
        !owned.orphaned &&
        owned.activeRoots === 0 &&
        owned.activeChildren === 0 &&
        owned.ownedRoots === 0,
    };
  };
  return Object.freeze({
    close() {
      closing = true;
      try {
        ownedStudioWork.drain();
      } catch (error) {
        controlFailure = true;
        throw error;
      }

      return snapshot();
    },
    failControl() {
      controlFailure = true;
      closing = true;
      ownedStudioWork.drain();
      return snapshot();
    },
    snapshot,
  });
}
