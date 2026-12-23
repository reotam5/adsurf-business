import "./env.js";
import { createNodeStudioApp } from "./node-studio-app.js";
import { installStudioHttpLifecycle } from "./studio-http-lifecycle.js";

// Existing main entry is untouched. API/TXT each get a separate process and
// their existing route/DB/business functions, with background work disabled.
export async function startStudioHttpServer(options: {
  plane: "api" | "txt";
  gatePath: string;
  release: string;
  port: number;
  host: string;
}) {
  if (process.env.STUDIO_BACKGROUND_ENABLED !== "0" || process.env.ENV_FILE !== "/dev/null") {
    throw new Error("studio_http_only_environment_required");
  }

  if (
    !options.gatePath ||
    !options.release ||
    !Number.isSafeInteger(options.port) ||
    options.port < 1 ||
    options.port > 65535
  ) {
    throw new Error("studio_http_only_options_required");
  }

  let lifecycle: ReturnType<typeof installStudioHttpLifecycle> | undefined;
  const app = await createNodeStudioApp({
    beforeRoutes(instance) {
      lifecycle = installStudioHttpLifecycle(instance, options);
    },
  });
  if (!lifecycle) {
    await app.close();
    throw new Error("studio_http_lifecycle_missing");
  }

  const owner = lifecycle;
  try {
    await app.listen({ port: options.port, host: options.host });
  } catch (error) {
    owner.close();
    await app.close();
    throw error;
  }

  return Object.freeze({
    snapshot: owner.snapshot,
    failControl: owner.failControl,
    drain: owner.close,
    async closeFailedSetup() {
      const state = owner.snapshot();
      if (!state.closing || state.activeRequests !== 0 || !state.owned.drained || state.owned.orphaned) {
        throw new Error("studio_http_setup_work_unresolved");
      }

      await app.close();
    },
    async closeDrained() {
      const state = owner.snapshot();
      if (!state.drained) throw new Error("studio_http_work_not_drained");
      await app.close();
      return owner.snapshot();
    },
  });
}
