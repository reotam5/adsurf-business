// VED account-scoped sound-favorite routes (issue #5 parity scope). Every
// handler calls the application functions in app/ved-sound-favorites.ts -
// the SAME functions the MCP tools call (shared application layer; MCP is a
// translation layer only). Registered by routes.ts at the composition root,
// next to the VED entity/font routes. The preHandler hook's studio gate
// (verified email + not suspended) covers /api/studio/* like every other
// studio route.
import type { FastifyInstance } from "fastify";
import { requireUser } from "./access.js";
import {
  listSoundFavorites,
  addSoundFavorite,
  removeSoundFavorite,
  clearSoundFavorites,
} from "./app/ved-sound-favorites.js";

export function registerVedSoundFavoritesRoutes(
  app: FastifyInstance,
  handleError: (reply: any, e: unknown) => unknown,
) {
  // Every call binds the client session's account: expectedAccountId travels
  // in the query/body and is checked against the authenticated principal in
  // the application functions (fail-closed 409 account_mismatch).
  app.get("/api/studio/sound-favorites", async (req: any, reply) => {
    try {
      return await listSoundFavorites(await requireUser(req), (req.query ?? {}) as any);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  // Idempotent add (PUT): the catalog sound id travels in the path; no
  // request-body metadata is trusted or stored.
  app.put("/api/studio/sound-favorites/:soundId", async (req: any, reply) => {
    try {
      return await addSoundFavorite(await requireUser(req), {
        ...((req.body ?? {}) as any),
        soundId: req.params.soundId,
      });
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.delete("/api/studio/sound-favorites/:soundId", async (req: any, reply) => {
    try {
      return await removeSoundFavorite(await requireUser(req), {
        ...((req.body ?? {}) as any),
        soundId: req.params.soundId,
      });
    } catch (e) {
      return handleError(reply, e);
    }
  });
  // UI "Clear all": same account-scoped clear operation (issue #5: expose it).
  // The server requires an explicit confirm flag, matching the MCP tool.
  app.delete("/api/studio/sound-favorites", async (req: any, reply) => {
    try {
      return await clearSoundFavorites(await requireUser(req), (req.body ?? {}) as any);
    } catch (e) {
      return handleError(reply, e);
    }
  });
}
