import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.js";
import { projects, assets, generations, studioProjects, studioEvents, studioTasks } from "../db/schema.js";
import { emptyStudio, studioView, nodeKinds, contentSchema, saveNode, approveNode, restoreNode, makeFirstCut, replaceCompositionScene, getNode, current, StudioError, type StudioDocument } from "./domain.js";
const nodeId=z.string().min(1).max(100);
const operation=z.discriminatedUnion("action",[
 z.object({action:z.literal("save"),id:nodeId.optional(),proposalMessageId:nodeId.optional(),proposalIndex:z.number().int().min(0).optional(),kind:z.enum(nodeKinds),content:contentSchema,dependencyIds:z.array(nodeId).max(100)}).strict(),
 z.object({action:z.literal("replace-scene"),id:nodeId,clipId:nodeId,version:z.number().int().positive(),mode:z.enum(["keep-timing","ripple"])}).strict(),
 z.object({action:z.literal("approve"),id:nodeId}).strict(),
 z.object({action:z.literal("restore"),id:nodeId,version:z.number().int().positive()}).strict(),
 z.object({action:z.literal("first-cut"),clipIds:z.array(nodeId).min(1).max(80),compositionId:nodeId.optional(),width:z.number().int().min(256).max(3840),height:z.number().int().min(256).max(3840)}).strict(),
]);
const command=z.object({requestId:z.string().uuid(),expectedRevision:z.number().int().min(0),operation}).strict();
type SignIn=(req:any,reply:any)=>Promise<{id:string}|null|undefined>;
export function registerStudioRoutes(app:FastifyInstance,signIn:SignIn){
 app.get("/api/projects/:id/studio/tasks/:taskId",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;
  if(!z.string().uuid().safeParse(req.params.taskId).success||!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:"Invalid task"});
  const [task]=await db.select().from(studioTasks).where(and(eq(studioTasks.id,req.params.taskId),eq(studioTasks.userId,u.id),eq(studioTasks.projectId,req.params.id)));
  if(!task)return reply.code(404).send({error:"Task not found"});
  return {task:{id:task.id,state:task.state,error:task.error,output:task.output,baseRevision:task.baseRevision}};
 });
 app.post("/api/projects/:id/studio/assistant",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;
  const parsed=z.object({requestId:z.string().uuid(),expectedRevision:z.number().int().min(0),message:z.string().trim().min(1).max(8000)}).strict().safeParse(req.body);
  if(!parsed.success||!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:"Invalid message"});
  if(process.env.STUDIO_AI_ENABLED!=="true")return reply.code(503).send({error:"AI接続の準備中です。入力内容は保存されています。",code:"STUDIO_AI_DISABLED"});
  const result=await db.transaction(async tx=>{
   const [p]=await tx.select().from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id))).for("update");
   if(!p)return null;
   const [prior]=await tx.select().from(studioTasks).where(and(eq(studioTasks.projectId,p.id),eq(studioTasks.requestId,parsed.data.requestId)));
   if(prior)return {taskId:prior.id};
   await tx.insert(studioProjects).values({projectId:p.id,document:emptyStudio()}).onConflictDoNothing();
   const [state]=await tx.select().from(studioProjects).where(eq(studioProjects.projectId,p.id)).for("update");
   if((state?.revision??0)!==parsed.data.expectedRevision)return {conflict:true};
   const active=await tx.select({id:studioTasks.id}).from(studioTasks).where(and(eq(studioTasks.projectId,p.id),eq(studioTasks.state,"queued")));
   const running=await tx.select({id:studioTasks.id}).from(studioTasks).where(and(eq(studioTasks.projectId,p.id),eq(studioTasks.state,"running")));
   if(active.length||running.length)return {busy:true};
   const [task]=await tx.insert(studioTasks).values({projectId:p.id,userId:u.id,requestId:parsed.data.requestId,baseRevision:state?.revision??0,kind:"assistant",input:{message:parsed.data.message,document:state?.document??emptyStudio(),product:{name:p.name,description:p.productDescription,url:p.businessUrl}}}).returning();
   return {taskId:task.id};
  });
  if(!result)return reply.code(404).send({error:"Project not found"});
  if(result.conflict)return reply.code(409).send({error:"別の画面で内容が変わりました。最新の状態を読み込んでください。"});
  if(result.busy)return reply.code(409).send({error:"アシスタントが応答中です。完了するまでお待ちください。"});
  return reply.code(202).send(result);
 });

 app.get("/api/projects/:id/studio",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;
  if(!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:"Invalid project"});
  const [p]=await db.select({id:projects.id}).from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id)));
  if(!p)return reply.code(404).send({error:"Project not found"});
  const [state]=await db.select().from(studioProjects).where(eq(studioProjects.projectId,p.id));
  return {revision:state?.revision??0,...studioView((state?.document as StudioDocument)??emptyStudio())};
 });
 app.post("/api/projects/:id/studio/commands",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;
  if(!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:"Invalid project"});
  const parsed=command.safeParse(req.body);if(!parsed.success)return reply.code(400).send({error:"Invalid studio command",issues:parsed.error.issues.map(i=>({path:i.path,message:i.message}))});
  try{return await db.transaction(async tx=>{
   const [p]=await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id))).for("update");
   if(!p)throw new StudioError(404,"Project not found");
   await tx.insert(studioProjects).values({projectId:p.id,document:emptyStudio()}).onConflictDoNothing();
   const [state]=await tx.select().from(studioProjects).where(eq(studioProjects.projectId,p.id)).for("update");
   const cmd=parsed.data;
   const [previous]=await tx.select().from(studioEvents).where(and(eq(studioEvents.projectId,p.id),eq(studioEvents.requestId,cmd.requestId)));
   if(previous)return {revision:state.revision,...studioView(state.document as StudioDocument),replayed:true};
   if(state.revision!==cmd.expectedRevision)throw new StudioError(409,"This project changed in another tab. Refresh before saving. Your unsaved edit is still available.");
   const doc=structuredClone(state.document) as StudioDocument,op=cmd.operation;
   if(op.action==="save"){
    if(op.proposalMessageId){
     const message=doc.messages.find(m=>m.id===op.proposalMessageId);
     const proposal=(message?.proposals??[])[op.proposalIndex??-1] as any;
     if(!proposal||JSON.stringify({id:proposal.id,kind:proposal.kind,content:proposal.content,dependencyIds:proposal.dependencyIds})!==JSON.stringify({id:op.id,kind:op.kind,content:op.content,dependencyIds:op.dependencyIds}))throw new StudioError(400,"Proposal does not match its original content");
     if(op.id&&message!.baseRevision!==state.revision-1)throw new StudioError(409,"この提案の後に内容が変わりました。現在の内容を見て、新しい提案を依頼してください。");
    }

    // Asset IDs cannot be used to pull another user's/project's media into this document.
    const assetIds=[op.content.assetId,op.content.composition?.music?.assetId].filter(Boolean) as string[];
    for(const id of assetIds){
     if(!z.string().uuid().safeParse(id).success)throw new StudioError(400,"Invalid media reference");
     const [asset]=await tx.select({contentType:assets.contentType}).from(assets).where(and(eq(assets.id,id),eq(assets.projectId,p.id),eq(assets.userId,u.id)));
     if(!asset)throw new StudioError(400,"Media must belong to this project");
     if(id===op.content.composition?.music?.assetId&&!asset.contentType.startsWith("audio/"))throw new StudioError(400,"Music must be an audio file");
     if(id===op.content.assetId&&op.kind!=="clip"&&op.kind!=="composition"&&op.kind!=="story"&&!asset.contentType.startsWith("image/"))throw new StudioError(400,"This resource needs an image");
     if(id===op.content.assetId&&op.kind==="clip"&&!asset.contentType.startsWith("video/"))throw new StudioError(400,"A scene clip needs a video");
    }
    if(op.content.generationId){
     if(!z.string().uuid().safeParse(op.content.generationId).success)throw new StudioError(400,"Invalid generation reference");
     const [g]=await tx.select({state:generations.state,outputKey:generations.outputKey}).from(generations).where(and(eq(generations.id,op.content.generationId),eq(generations.projectId,p.id),eq(generations.userId,u.id)));
     if(!g||g.state!=="complete"||!g.outputKey)throw new StudioError(400,"Choose a completed video from this project");
    }
    if(op.content.composition){
     if(op.kind!=="composition")throw new StudioError(400,"Timeline data belongs to a composition");
     for(const seg of op.content.composition.segments){const clip=getNode(doc,seg.clipNodeId);if(clip.kind!=="clip"||!clip.revisions.some(r=>r.version===seg.clipVersion))throw new StudioError(400,"Invalid timeline scene reference");if(!op.dependencyIds.includes(clip.id))throw new StudioError(400,"Timeline must track its scene dependencies")}
     if(op.content.composition.music&&!op.content.composition.music.rightsConfirmed)throw new StudioError(400,"Confirm music usage rights before adding it");
    }
    saveNode(doc,{...op,origin:"manual"});
   }else if(op.action==="replace-scene")replaceCompositionScene(doc,op.id,op.clipId,op.version,op.mode);
   else if(op.action==="approve")approveNode(doc,op.id);
   else if(op.action==="restore")restoreNode(doc,op.id,op.version);
   else {
    const composition=makeFirstCut(doc,op.clipIds,{width:op.width,height:op.height});
    if(op.compositionId){const old=getNode(doc,op.compositionId);if(old.kind!=="composition")throw new StudioError(400,"Not a composition");if(current(old).content.composition)throw new StudioError(409,"A first cut already exists. Edit it or create a new version explicitly instead of overwriting manual work.")}
    saveNode(doc,{id:op.compositionId,kind:"composition",content:{title:"First cut",description:"Editable scene timing and text layers",prompt:"",composition},dependencyIds:op.clipIds});
   }
   const revision=state.revision+1;
   await tx.update(studioProjects).set({revision,document:doc,updatedAt:new Date()}).where(eq(studioProjects.projectId,p.id));
   await tx.insert(studioEvents).values({projectId:p.id,requestId:cmd.requestId,revision,action:op.action});
   return {revision,...studioView(doc)};
  })}catch(error){if(error instanceof StudioError)return reply.code(error.status).send({error:error.message});throw error}
 });
}
