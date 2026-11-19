import * as transcription from "./app/ved-transcription.js";
// VED video-edit routes (HIS v10 point 9): entity load/save/op-edit plus the
// server-render job lifecycle. Every handler calls the application functions
// in app/video-edit.ts - the SAME functions the MCP tools call (shared edit
// functions; MCP is a translation layer only). Registered by
// node-studio-app.ts at the composition root.
import type { FastifyInstance } from "fastify";
import { requireUser } from "./access.js";
import type { StudioAppDeps } from "./app/deps.js";
import {
  getVideoEdit,
  editVideoEdit,
  renderVideoEdit,
  getVideoEditRender,
  cancelVideoEditRender,
  getVideoEditFrame,
} from "./app/video-edit.js";

export function registerVideoEditRoutes(
  app: FastifyInstance,
  appDeps: StudioAppDeps,
  handleError: (reply: any, e: unknown) => unknown,
) {
  app.get("/api/studio/workflows/:id/video-edit/:nodeId", async (req: any, reply) => {
    try { return await getVideoEdit(await requireUser(req), appDeps, req.params.id, req.params.nodeId); }
    catch (e) { return handleError(reply, e); }
  });
  app.put("/api/studio/workflows/:id/video-edit/:nodeId", async (req: any, reply) => {
    try { return await editVideoEdit(await requireUser(req), appDeps, req.params.id, req.params.nodeId, (req.body ?? {}) as any); }
    catch (e) { return handleError(reply, e); }
  });
  // Compatibility for already-open editors that shipped POST /ops. Keep
  // the exact same application admission, ACL and expectedVersion fences
  // as canonical PUT so an unsaved session can retry without refreshing.
  app.post("/api/studio/workflows/:id/video-edit/:nodeId/ops", async (req: any, reply) => {
    try { return await editVideoEdit(await requireUser(req), appDeps, req.params.id, req.params.nodeId, (req.body ?? {}) as any); }
    catch (e) { return handleError(reply, e); }
  });
  app.post("/api/studio/workflows/:id/video-edit/:nodeId/render", async (req: any, reply) => {
    try { return await renderVideoEdit(await requireUser(req), appDeps, req.params.id, req.params.nodeId, (req.body ?? {}) as any); }
    catch (e) { return handleError(reply, e); }
  });
  app.get("/api/studio/workflows/:id/video-edit/:nodeId/render/:jobId", async (req: any, reply) => {
    try { return await getVideoEditRender(await requireUser(req), appDeps, req.params.id, req.params.nodeId, req.params.jobId); }
    catch (e) { return handleError(reply, e); }
  });
  app.post("/api/studio/workflows/:id/video-edit/:nodeId/render/:jobId/cancel", async (req: any, reply) => {
    try { return await cancelVideoEditRender(await requireUser(req), appDeps, req.params.id, req.params.nodeId, req.params.jobId); }
    catch (e) { return handleError(reply, e); }
  });
  app.post("/api/studio/workflows/:id/video-edit/:nodeId/frame", async (req: any, reply) => {
    try { return await getVideoEditFrame(await requireUser(req), appDeps, req.params.id, req.params.nodeId, (req.body ?? {}) as any); }
    catch (e) { return handleError(reply, e); }
  });
  app.post("/api/studio/workflows/:id/video-edit/:nodeId/transcription",async(req:any,reply)=>{try{return await transcription.startVedTranscription(await requireUser(req),appDeps,req.params.id,req.params.nodeId,req.body??{});}catch(e){return handleError(reply,e);}});
  app.get("/api/studio/workflows/:id/video-edit/:nodeId/transcription",async(req:any,reply)=>{try{return await transcription.listVedTranscriptions(await requireUser(req),appDeps,req.params.id,req.params.nodeId);}catch(e){return handleError(reply,e);}});
  app.get("/api/studio/workflows/:id/video-edit/:nodeId/transcription/:jobId",async(req:any,reply)=>{try{return await transcription.getVedTranscription(await requireUser(req),appDeps,req.params.id,req.params.nodeId,req.params.jobId);}catch(e){return handleError(reply,e);}});
  for(const action of ["cancel","discard","apply"] as const)app.post(`/api/studio/workflows/:id/video-edit/:nodeId/transcription/:jobId/${action}`,async(req:any,reply)=>{try{const user=await requireUser(req);return action==="apply"?await transcription.applyVedTranscription(user,appDeps,req.params.id,req.params.nodeId,req.params.jobId,req.body??{}):await (action==="cancel"?transcription.cancelVedTranscription:transcription.discardVedTranscription)(user,appDeps,req.params.id,req.params.nodeId,req.params.jobId);}catch(e){return handleError(reply,e);}});

}
