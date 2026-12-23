// VED owned declared-font routes (HIS arch B): bounded server-side font
// acquisition, owner-scoped byte delivery, and guarded ref deletion. Every
// handler calls the application functions in app/ved-fonts.ts. Registered by
// node-studio-app.ts routes.ts at the composition root, next to the VED
// entity/render routes.
import type { FastifyInstance } from "fastify";
import { requireUser } from "./access.js";
import type { StudioAppDeps } from "./app/deps.js";
import {
  acquireVedFont,
  listVedFonts,
  listVedPublicationFonts,
  streamVedFontBytes,
  streamVedFontNotices,
  deleteVedFontRef,
} from "./app/ved-fonts.js";

export function registerVedFontRoutes(
  app: FastifyInstance,
  appDeps: StudioAppDeps,
  handleError: (reply: any, e: unknown) => unknown,
) {
  app.post("/api/studio/workflows/:id/video-edit/:nodeId/fonts", async (req: any, reply) => {
    try {
      return await acquireVedFont(
        await requireUser(req),
        appDeps,
        req.params.id,
        req.params.nodeId,
        (req.body ?? {}) as any,
      );
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.get("/api/studio/workflows/:id/video-edit/:nodeId/fonts", async (req: any, reply) => {
    try {
      return await listVedFonts(await requireUser(req), appDeps, req.params.id, req.params.nodeId);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.get("/api/studio/publications/:publicationId/ved-fonts", async (req: any, reply) => {
    try {
      return await listVedPublicationFonts(await requireUser(req), appDeps, req.params.publicationId);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.get("/api/studio/ved-fonts/:contentId/bytes", async (req: any, reply) => {
    try {
      const r = await streamVedFontBytes(await requireUser(req), req.params.contentId);
      reply.header("content-type", r.contentType);
      if (r.contentLength) reply.header("content-length", r.contentLength);
      reply.header("cache-control", "private, immutable, max-age=31536000");
      // The immutable notice artifact for THESE bytes (RFC 8288 license
      // link); the readable endpoint shares the byte route's authorization.
      reply.header("link", `</api/studio/ved-fonts/${req.params.contentId}/notices>; rel="license"; type="text/plain"`);
      return reply.send(r.body);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  // Readable notice delivery (LIC): same authorization as the bytes (shared
  // requireVedFontContentAccess inside), full immutable artifact as inline
  // UTF-8 plain text.
  app.get("/api/studio/ved-fonts/:contentId/notices", async (req: any, reply) => {
    try {
      const r = await streamVedFontNotices(await requireUser(req), req.params.contentId);
      reply.header("content-type", "text/plain; charset=utf-8");
      reply.header("content-disposition", "inline");
      reply.header("x-content-type-options", "nosniff");
      reply.header("cache-control", "private, immutable, max-age=31536000");
      return reply.send(r.text);
    } catch (e) {
      return handleError(reply, e);
    }
  });
  app.delete("/api/studio/workflows/:id/video-edit/:nodeId/fonts/:refId", async (req: any, reply) => {
    try {
      return await deleteVedFontRef(
        await requireUser(req),
        appDeps,
        req.params.id,
        req.params.nodeId,
        req.params.refId,
      );
    } catch (e) {
      return handleError(reply, e);
    }
  });
}
