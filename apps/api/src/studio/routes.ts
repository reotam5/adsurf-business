import{validateSceneSpecSheets}from'./spec-sheet-gate.js';
import {quoteProduction,acceptProduction,cancelProduction} from "./production-execution.js";
import {acceptProductionPlan} from "./production-plan.js";
import {isDeepStrictEqual} from "node:util";
import {applyEditorAction,editorActionSchema} from "./editor-actions.js";
import { randomUUID } from "node:crypto";
import { getStudioPriceCard,quoteCredits,signQuote,verifyQuote,studioMessageHash } from "./pricing.js";
import {reserveCreditsInTransaction} from "../credit-reservations.js";
import type { FastifyInstance } from "fastify";
import { and, eq,desc } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.js";
import { projects, assets, generations, notebooks, studioProjects, studioEvents, studioTasks } from "../db/schema.js";
import { resolveProjectImage,storeStudioImage } from "./media.js";
import { templateFor } from "./templates.js";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import {studioS3} from "./media.js";
import { type BoundReference } from "./prompt-pipeline.js";
import { emptyStudio, studioView, nodeKinds, contentSchema, saveNode, approveNode, restoreNode, makeFirstCut, replaceCompositionScene, staleReasons, approvedReferenceNodes, getNode, current, StudioError, type StudioDocument } from "./domain.js";
const nodeId=z.string().min(1).max(100);
const operation=z.discriminatedUnion("action",[
 z.object({action:z.literal("import-legacy-video"),generationId:z.string().uuid()}).strict(),
 z.object({action:z.literal("accept-production-plan"),messageId:nodeId}).strict(),
 z.object({action:z.literal("save"),id:nodeId.optional(),proposalMessageId:nodeId.optional(),proposalIndex:z.number().int().min(0).optional(),kind:z.enum(nodeKinds),content:contentSchema,dependencyIds:z.array(nodeId).max(100),editorActions:z.array(editorActionSchema).max(100).optional()}).strict(),
 z.object({action:z.literal("replace-scene"),id:nodeId,clipId:nodeId,version:z.number().int().positive(),mode:z.enum(["keep-timing","ripple"])}).strict(),
 z.object({action:z.literal("approve"),id:nodeId}).strict(),
 z.object({action:z.literal("restore"),id:nodeId,version:z.number().int().positive()}).strict(),
 z.object({action:z.literal("first-cut"),clipIds:z.array(nodeId).min(1).max(80),compositionId:nodeId.optional(),width:z.number().int().min(256).max(3840),height:z.number().int().min(256).max(3840)}).strict(),
]);
const command=z.object({requestId:z.string().uuid(),expectedRevision:z.number().int().min(0),operation}).strict();
type SignIn=(req:any,reply:any)=>Promise<{id:string}|null|undefined>;
async function billTask(tx:any,input:{projectId:string;userId:string;kind:"assistant"|"image"|"video";nodeId?:string;revision:number;duration?:number;aspectRatio?:"9:16"|"16:9";speechRequested?:boolean;messageHash?:string;requestId:string;quoteToken:string}){
 const card=getStudioPriceCard();const quote=verifyQuote(input.quoteToken,process.env.STUDIO_QUOTE_SECRET??"",input,card);
 const reservationKey=`studio:${input.projectId}:${input.requestId}`;
 const result=await reserveCreditsInTransaction(tx,{userId:input.userId,projectId:input.projectId,amount:quote.appCredits,kind:"studio_reserve",description:"Studio task credit reservation",idempotencyKey:reservationKey});
 if(!result.ok)throw new StudioError(402,"クレジットが不足しています。必要: "+quote.appCredits);
 return {quote,reservationKey};
}
export function registerStudioRoutes(app:FastifyInstance,signIn:SignIn){
 const productionRequest=z.object({planId:nodeId,requestId:z.string().uuid(),revision:z.number().int().min(0),mode:z.enum(['images','full'])}).strict();
 for(const action of ['quote','accept'] as const)app.post(`/api/projects/:id/studio/production/${action}`,async(req:any,reply)=>{const u=await signIn(req,reply);if(!u)return;const schema=action==='accept'?productionRequest.extend({quoteToken:z.string().min(1).max(64000)}):productionRequest;const b=schema.safeParse(req.body);if(!b.success||!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:'Invalid production request'});try{return action==='quote'?await quoteProduction({...b.data,projectId:req.params.id,userId:u.id}):reply.code(202).send(await acceptProduction({...b.data,projectId:req.params.id,userId:u.id,quoteToken:(b.data as any).quoteToken}))}catch(e){if(e instanceof StudioError)return reply.code(e.status).send({error:e.message});throw e}});
 app.post('/api/projects/:id/studio/production/:taskId/cancel',async(req:any,reply)=>{const u=await signIn(req,reply);if(!u)return;if(!z.string().uuid().safeParse(req.params.id).success||!z.string().uuid().safeParse(req.params.taskId).success)return reply.code(400).send({error:'Invalid production'});try{return await cancelProduction({projectId:req.params.id,userId:u.id,taskId:req.params.taskId})}catch(e){if(e instanceof StudioError)return reply.code(e.status).send({error:e.message});throw e}});

 app.get("/api/projects/:id/studio/media",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;if(!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:"Invalid project"});
  const [p]=await db.select({id:projects.id}).from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id)));if(!p)return reply.code(404).send({error:"Project not found"});
  const list=await db.select().from(assets).where(and(eq(assets.projectId,p.id),eq(assets.userId,u.id)));const {getSignedUrl}=await import("@aws-sdk/s3-request-presigner");
  return {assets:await Promise.all(list.map(async a=>({id:a.id,fileName:a.fileName,contentType:a.contentType,sizeBytes:a.sizeBytes,url:await getSignedUrl(studioS3(),new GetObjectCommand({Bucket:process.env.R2_BUCKET,Key:a.objectKey}),{expiresIn:900})})))};
 });
 app.post("/api/projects/:id/studio/media",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;if(!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:"Invalid project"});
  const [p]=await db.select({id:projects.id}).from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id)));if(!p)return reply.code(404).send({error:"Project not found"});
  try{const part=await req.file();if(!part)throw new StudioError(400,"Choose an image");if(!["image/jpeg","image/png","image/webp"].includes(part.mimetype))throw new StudioError(415,"JPEG・PNG・WebP画像を選んでください。");const bytes=await part.toBuffer();if(part.file.truncated)throw new StudioError(413,"画像は12MB以下にしてください。");const asset=await storeStudioImage(u.id,p.id,bytes,part.filename.replace(/\.[^.]+$/,""));return reply.code(201).send({asset:{id:asset.id,fileName:asset.fileName,contentType:asset.contentType,sizeBytes:asset.sizeBytes}})}catch(error){if(error instanceof StudioError)return reply.code(error.status).send({error:error.message});throw error}
 });

 app.post("/api/projects/:id/studio/quotes",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;
  const parsed=z.object({kind:z.enum(["assistant","image","video"]),nodeId:nodeId.optional(),revision:z.number().int().min(0),duration:z.number().int().optional(),aspectRatio:z.enum(["9:16","16:9"]).optional(),speechRequested:z.boolean().optional(),requestId:z.string().uuid(),message:z.string().trim().min(1).max(8000).optional(),assetIds:z.array(z.string().uuid()).max(4).default([])}).strict().safeParse(req.body);
  if(!parsed.success||!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:"Invalid quote request"});
  try{const [p]=await db.select({id:projects.id}).from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id)));if(!p)throw new StudioError(404,"Project not found");
   const [state]=await db.select().from(studioProjects).where(eq(studioProjects.projectId,p.id));if((state?.revision??0)!==parsed.data.revision)throw new StudioError(409,"Project changed. Refresh before requesting a price.");
   if(parsed.data.nodeId)getNode((state?.document as StudioDocument)??emptyStudio(),parsed.data.nodeId);
   const {message,assetIds,...parameters}=parsed.data;if(parsed.data.kind==="assistant"&&!message)throw new StudioError(400,"Message required for assistant quote");
   const card=getStudioPriceCard(),quote={version:1 as const,...parameters,...(message?{messageHash:studioMessageHash(message,assetIds)}:{}),projectId:p.id,userId:u.id,...quoteCredits(card,parsed.data.kind,parsed.data.duration),priceCardVersion:card.version,expiresAt:new Date(Date.now()+5*60000).toISOString(),nonce:randomUUID()};
   return {quoteToken:signQuote(quote,process.env.STUDIO_QUOTE_SECRET??""),appCredits:quote.appCredits,kind:quote.kind,assetQuality:quote.assetQuality,expiresAt:quote.expiresAt,priceCardVersion:card.version};
  }catch(error){if(error instanceof StudioError)return reply.code(error.status).send({error:error.message});throw error}
 });

 app.post("/api/projects/:id/studio/exports",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;
  const body=z.object({requestId:z.string().uuid(),expectedRevision:z.number().int().min(0),nodeId:nodeId}).strict().safeParse(req.body);
  if(!body.success||!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:"Invalid export request"});
  if(process.env.STUDIO_RENDER_ENABLED!=="true")return reply.code(503).send({error:"書き出し機能を準備中です。編集内容は保存されています。"});
  try{const result=await db.transaction(async tx=>{
   const [p]=await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id))).for("update");if(!p)throw new StudioError(404,"Project not found");
   const [old]=await tx.select().from(studioTasks).where(and(eq(studioTasks.projectId,p.id),eq(studioTasks.requestId,body.data.requestId)));if(old){if(old.kind!=="export"||(old.input as any)?.compositionNodeId!==body.data.nodeId)throw new StudioError(409,"Request ID already belongs to another operation");return {taskId:old.id}}
   const [state]=await tx.select().from(studioProjects).where(eq(studioProjects.projectId,p.id));if(!state||state.revision!==body.data.expectedRevision)throw new StudioError(409,"Save the latest edit first");
   const doc=state.document as StudioDocument,node=getNode(doc,body.data.nodeId),timeline=current(node).content.composition;if(node.kind!=="composition"||!timeline?.segments.length)throw new StudioError(400,"Choose a populated edit");
   if(node.approvedVersion!==node.currentVersion||staleReasons(doc,node).length)throw new StudioError(409,"Review and approve this edit version before export");
   if(timeline.width>1920||timeline.height>1920||timeline.fps>30||Math.max(...timeline.segments.map(s=>s.start+s.duration))>180)throw new StudioError(400,"現在の書き出しは1920px・30fps・180秒までです。編集内容は保存されています。");
   const running=await tx.select({state:studioTasks.state}).from(studioTasks).where(and(eq(studioTasks.projectId,p.id),eq(studioTasks.kind,"export")));if(running.some(t=>["queued","rendering"].includes(t.state)))throw new StudioError(409,"Export in progress");
   const [task]=await tx.insert(studioTasks).values({projectId:p.id,userId:u.id,requestId:body.data.requestId,baseRevision:state.revision,kind:"export",input:{compositionNodeId:node.id,compositionVersion:node.currentVersion,timeline,document:doc}}).returning();return {taskId:task.id};
  });return reply.code(202).send(result)}catch(error){if(error instanceof StudioError)return reply.code(error.status).send({error:error.message});throw error}
 });
 app.get("/api/projects/:id/studio/exports/:taskId/file",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;
  if(!z.string().uuid().safeParse(req.params.id).success||!z.string().uuid().safeParse(req.params.taskId).success)return reply.code(400).send({error:"Invalid export"});
  const [task]=await db.select().from(studioTasks).where(and(eq(studioTasks.id,req.params.taskId),eq(studioTasks.projectId,req.params.id),eq(studioTasks.userId,u.id),eq(studioTasks.kind,"export")));
  const output=task?.output as any;if(task?.state!=="complete"||!output?.objectKey)return reply.code(404).send({error:"Export not ready"});
  const object=await studioS3().send(new GetObjectCommand({Bucket:process.env.R2_BUCKET,Key:output.objectKey}));if(!object.Body)return reply.code(404).send({error:"Export media missing"});
  reply.header("Content-Type","video/mp4").header("Content-Disposition",`attachment; filename="adsurf-${task.id.slice(0,8)}.mp4"`);return reply.send(object.Body);
 });
 app.post("/api/projects/:id/studio/images",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;
  const body=z.object({requestId:z.string().uuid(),expectedRevision:z.number().int().min(0),nodeId:nodeId,quoteToken:z.string().min(1).max(8000)}).strict().safeParse(req.body);
  if(!body.success||!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:"Invalid image request"});
  if(process.env.STUDIO_AI_ENABLED!=="true"||process.env.STUDIO_IMAGE_ENABLED!=="true")return reply.code(503).send({error:"画像生成はテスト予算の承認待ちです。",code:"STUDIO_IMAGE_DISABLED"});
  try{const result=await db.transaction(async tx=>{
   const [project]=await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id))).for("update");if(!project)throw new StudioError(404,"Project not found");
   const [old]=await tx.select().from(studioTasks).where(and(eq(studioTasks.projectId,project.id),eq(studioTasks.requestId,body.data.requestId)));if(old){if(old.kind!=="image"||(old.input as any)?.nodeId!==body.data.nodeId)throw new StudioError(409,"Request ID already belongs to another operation");return {taskId:old.id}}
   const [state]=await tx.select().from(studioProjects).where(eq(studioProjects.projectId,project.id)).for("update");if(!state||state.revision!==body.data.expectedRevision)throw new StudioError(409,"Project changed. Refresh before generating.");
   const doc=state.document as StudioDocument,node=getNode(doc,body.data.nodeId);if(staleReasons(doc,node).length)throw new StudioError(409,"Review changed sources before generating");await templateFor(node.kind,current(node).content.imageMode);if(node.kind==="storyboard")validateSceneSpecSheets(doc,node.id);
   const references:BoundReference[]=[];
   for(const dep of node.kind==="storyboard"?approvedReferenceNodes(doc,node):Object.keys(current(node).dependencies).map(id=>getNode(doc,id))){if(dep.approvedVersion!==dep.currentVersion)throw new StudioError(409,"Approve source versions first");
    const assetId=current(dep).content.assetId;if(!assetId)continue;
    const role=dep.kind==="character-face"?"face":dep.kind==="character-outfit"?"outfit":dep.kind==="character-sheet"?"character-sheet":dep.kind==="prop"?"prop":dep.kind==="location"?"location":dep.kind==="storyboard"?"storyboard":null;
    if(!role)continue;const media=await resolveProjectImage(u.id,project.id,assetId);references.push({assetId,nodeId:dep.id,version:dep.currentVersion,role,sha256:media.sha256});
   }
   if(node.kind==="character-sheet")references.sort((a,b)=>(a.role==="face"?-1:1)-(b.role==="face"?-1:1));
   // A prop/location can use its own uploaded base image as the single source.
   if(["prop","location","character-face","character-outfit"].includes(node.kind)&&current(node).content.assetId){const assetId=current(node).content.assetId!;const media=await resolveProjectImage(u.id,project.id,assetId);references.splice(0,references.length,{assetId,nodeId:node.id,version:node.currentVersion,role:node.kind==="character-face"?"face":node.kind==="character-outfit"?"outfit":node.kind as "prop"|"location",sha256:media.sha256})}
   if(references.length>8)throw new StudioError(400,"Choose at most eight source images");
   const active=await tx.select({input:studioTasks.input,state:studioTasks.state,kind:studioTasks.kind}).from(studioTasks).where(eq(studioTasks.projectId,project.id));
   if(active.some(t=>t.kind==="image"&&(t.input as any)?.nodeId===node.id&&!["complete","failed","review-required"].includes(t.state)))throw new StudioError(409,"This image is already generating or awaiting reconciliation");
   const billing=await billTask(tx,{projectId:project.id,userId:u.id,requestId:body.data.requestId,kind:"image",nodeId:node.id,revision:state.revision,quoteToken:body.data.quoteToken});
   const [task]=await tx.insert(studioTasks).values({projectId:project.id,userId:u.id,requestId:body.data.requestId,baseRevision:state.revision,kind:"image",input:{billing,nodeId:node.id,nodeVersion:node.currentVersion,kind:node.kind,imageMode:current(node).content.imageMode,dependencies:current(node).dependencies,instructions:JSON.stringify({item:current(node).content,dependencies:Object.keys(current(node).dependencies).map(id=>({kind:getNode(doc,id).kind,content:current(getNode(doc,id)).content}))}),references}}).returning();return {taskId:task.id};
  });return reply.code(202).send(result)}catch(error){if(error instanceof StudioError)return reply.code(error.status).send({error:error.message});throw error}
 });
 app.post("/api/projects/:id/studio/videos",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;
  const body=z.object({requestId:z.string().uuid(),expectedRevision:z.number().int().min(0),nodeId:nodeId,duration:z.number().int().min(4).max(15),aspectRatio:z.enum(["9:16","16:9"]),speechRequested:z.boolean().default(false),quoteToken:z.string().min(1).max(8000)}).strict().safeParse(req.body);
  if(!body.success||!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:"Invalid image request"});
  if(process.env.STUDIO_AI_ENABLED!=="true"||process.env.STUDIO_VIDEO_ENABLED!=="true")return reply.code(503).send({error:"動画生成はテスト予算の承認待ちです。",code:"STUDIO_VIDEO_DISABLED"});
  try{const result=await db.transaction(async tx=>{
   const [project]=await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id))).for("update");if(!project)throw new StudioError(404,"Project not found");
   const [old]=await tx.select().from(studioTasks).where(and(eq(studioTasks.projectId,project.id),eq(studioTasks.requestId,body.data.requestId)));if(old){if(old.kind!=="video"||(old.input as any)?.nodeId!==body.data.nodeId)throw new StudioError(409,"Request ID already belongs to another operation");return {taskId:old.id}}
   const [state]=await tx.select().from(studioProjects).where(eq(studioProjects.projectId,project.id)).for("update");if(!state||state.revision!==body.data.expectedRevision)throw new StudioError(409,"Project changed. Refresh before generating.");
   const doc=state.document as StudioDocument,node=getNode(doc,body.data.nodeId);if(node.kind!=="clip")throw new StudioError(400,"Choose a scene video item");if(staleReasons(doc,node).length)throw new StudioError(409,"Review changed sources before generating");if(!Object.keys(current(node).dependencies).some(id=>getNode(doc,id).kind==="storyboard"))throw new StudioError(409,"Scene video must depend on an approved storyboard");
   validateSceneSpecSheets(doc,node.id);const references:BoundReference[]=[];
   for(const dep of approvedReferenceNodes(doc,node)){if(dep.approvedVersion!==dep.currentVersion)throw new StudioError(409,"Approve source versions first");
    const assetId=current(dep).content.assetId;if(!assetId)continue;
    const role=dep.kind==="character-face"?"face":dep.kind==="character-outfit"?"outfit":dep.kind==="character-sheet"?"character-sheet":dep.kind==="prop"?"prop":dep.kind==="location"?"location":dep.kind==="storyboard"?"storyboard":null;
    if(!role)continue;const media=await resolveProjectImage(u.id,project.id,assetId);references.push({assetId,nodeId:dep.id,version:dep.currentVersion,role,sha256:media.sha256});
   }
   if(references.length>9)throw new StudioError(400,"Choose at most nine source images");
   const active=await tx.select({input:studioTasks.input,state:studioTasks.state,kind:studioTasks.kind}).from(studioTasks).where(eq(studioTasks.projectId,project.id));
   if(active.some(t=>t.kind==="video"&&(t.input as any)?.nodeId===node.id&&!["complete","failed","review-required"].includes(t.state)))throw new StudioError(409,"This image is already generating or awaiting reconciliation");
   const billing=await billTask(tx,{projectId:project.id,userId:u.id,requestId:body.data.requestId,kind:"video",nodeId:node.id,revision:state.revision,duration:body.data.duration,aspectRatio:body.data.aspectRatio,speechRequested:body.data.speechRequested,quoteToken:body.data.quoteToken});
   const [task]=await tx.insert(studioTasks).values({projectId:project.id,userId:u.id,requestId:body.data.requestId,baseRevision:state.revision,kind:"video",input:{billing,duration:body.data.duration,aspectRatio:body.data.aspectRatio,speechRequested:body.data.speechRequested,nodeId:node.id,nodeVersion:node.currentVersion,kind:node.kind,dependencies:current(node).dependencies,instructions:JSON.stringify({item:current(node).content,dependencies:Object.keys(current(node).dependencies).map(id=>({kind:getNode(doc,id).kind,content:current(getNode(doc,id)).content}))}),references}}).returning();return {taskId:task.id};
  });return reply.code(202).send(result)}catch(error){if(error instanceof StudioError)return reply.code(error.status).send({error:error.message});throw error}
 });
 app.get("/api/projects/:id/studio/tasks/:taskId",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;
  if(!z.string().uuid().safeParse(req.params.taskId).success||!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:"Invalid task"});
  const [task]=await db.select().from(studioTasks).where(and(eq(studioTasks.id,req.params.taskId),eq(studioTasks.userId,u.id),eq(studioTasks.projectId,req.params.id)));
  if(!task)return reply.code(404).send({error:"Task not found"});
  return {task:{id:task.id,state:task.state,error:task.error,output:task.output,baseRevision:task.baseRevision}};
 });
 app.post("/api/projects/:id/studio/assistant",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;
  const parsed=z.object({requestId:z.string().uuid(),expectedRevision:z.number().int().min(0),message:z.string().trim().min(1).max(8000),assetIds:z.array(z.string().uuid()).max(4).default([]),quoteToken:z.string().min(1).max(8000)}).strict().safeParse(req.body);
  if(!parsed.success||!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:"Invalid message"});
  if(process.env.STUDIO_AI_ENABLED!=="true")return reply.code(503).send({error:"AI接続の準備中です。入力内容は保存されています。",code:"STUDIO_AI_DISABLED"});
  let result;try{result=await db.transaction(async tx=>{
   const [p]=await tx.select({id:projects.id,name:projects.name,productDescription:projects.productDescription,businessUrl:projects.businessUrl}).from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id))).for("update");
   if(!p)return null;
   const [prior]=await tx.select().from(studioTasks).where(and(eq(studioTasks.projectId,p.id),eq(studioTasks.requestId,parsed.data.requestId)));
   if(prior){if(prior.kind!=="assistant"||(prior.input as any)?.message!==parsed.data.message||JSON.stringify(((prior.input as any)?.imageBindings??[]).map((b:any)=>b.assetId))!==JSON.stringify(parsed.data.assetIds))throw new StudioError(409,"Request ID already belongs to another message");return {taskId:prior.id}}
   await tx.insert(studioProjects).values({projectId:p.id,document:emptyStudio()}).onConflictDoNothing();
   const [state]=await tx.select().from(studioProjects).where(eq(studioProjects.projectId,p.id)).for("update");
   if((state?.revision??0)!==parsed.data.expectedRevision)return {conflict:true};
   const active=await tx.select({id:studioTasks.id}).from(studioTasks).where(and(eq(studioTasks.projectId,p.id),eq(studioTasks.state,"queued")));
   const running=await tx.select({id:studioTasks.id}).from(studioTasks).where(and(eq(studioTasks.projectId,p.id),eq(studioTasks.state,"running")));
   if(active.length||running.length)return {busy:true};
   const imageBindings: {assetId:string;sha256:string}[]=[];
   for(const assetId of parsed.data.assetIds){const resolved=await resolveProjectImage(u.id,p.id,assetId);imageBindings.push({assetId,sha256:resolved.sha256})}
   const billing=await billTask(tx,{projectId:p.id,userId:u.id,requestId:parsed.data.requestId,kind:"assistant",revision:state?.revision??0,messageHash:studioMessageHash(parsed.data.message,parsed.data.assetIds),quoteToken:parsed.data.quoteToken});
   const [notebook]=await tx.select().from(notebooks).where(eq(notebooks.projectId,p.id));
   const document=structuredClone((state?.document as StudioDocument)??emptyStudio());
   if(!document.messages.length&&Array.isArray(notebook?.chatMessages)){document.messages=(notebook.chatMessages as any[]).filter(m=>['user','assistant'].includes(m.role)).slice(-100).map((m:any,i:number)=>({...m,id:`legacy:${m.requestId??i}:${m.role}`,role:m.role,text:String(m.text??''),createdAt:m.createdAt??new Date().toISOString()}))}
   const [task]=await tx.insert(studioTasks).values({projectId:p.id,userId:u.id,requestId:parsed.data.requestId,baseRevision:state?.revision??0,kind:"assistant",input:{billing,imageBindings,creativeOrchestration:process.env.STUDIO_CREATIVE_ORCHESTRATION==="true"&&(!document.nodes.some(n=>n.kind==="story"&&n.approvedVersion===n.currentVersion)||/新しい.*ストーリー|新しい.*企画|新規.*商品/.test(parsed.data.message)),message:parsed.data.message,document,product:{name:p.name,description:p.productDescription,url:p.businessUrl}}}).returning();
   return {taskId:task.id};
  });
  }catch(error){if(error instanceof StudioError)return reply.code(error.status).send({error:error.message});throw error}
  if(!result)return reply.code(404).send({error:"Project not found"});
  if(result.conflict)return reply.code(409).send({error:"別の画面で内容が変わりました。最新の状態を読み込んでください。"});
  if(result.busy)return reply.code(409).send({error:"アシスタントが応答中です。完了するまでお待ちください。"});
  return reply.code(202).send(result);
 });

 app.get("/api/projects/:id/studio/tasks",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;
  if(!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:"Invalid project"});
  const tasks=await db.select({id:studioTasks.id,requestId:studioTasks.requestId,kind:studioTasks.kind,state:studioTasks.state,error:studioTasks.error,createdAt:studioTasks.createdAt,output:studioTasks.output}).from(studioTasks).where(and(eq(studioTasks.projectId,req.params.id),eq(studioTasks.userId,u.id))).orderBy(desc(studioTasks.createdAt)).limit(100);
  return {tasks:tasks.reverse().map(t=>({...t,output:t.kind==="production"?{planId:(t.output as any)?.planId,mode:(t.output as any)?.approvedBudget?.mode,reason:(t.output as any)?.reason,items:(t.output as any)?.items?.map((i:any)=>({key:i.key,nodeId:i.nodeId,taskId:i.taskId}))}:t.kind==="export"&&t.state==="complete"?{downloadUrl:`/api/projects/${req.params.id}/studio/exports/${t.id}/file`}:t.output&&typeof t.output==="object"?{assetId:(t.output as any).assetId,note:(t.output as any).note,qualityState:(t.output as any).qualityState??(t.output as any).assetQuality?.phase,qualityIssues:(t.output as any).assetQuality?.reviews?.at(-1)?.issues?.map((i:any)=>({code:i.code,evidence:i.evidence})),repairAssetId:(t.output as any).assetQuality?.candidateId}:null}))};
 });
 app.get("/api/projects/:id/studio",async(req:any,reply)=>{
  const u=await signIn(req,reply);if(!u)return;
  if(!z.string().uuid().safeParse(req.params.id).success)return reply.code(400).send({error:"Invalid project"});
  const [p]=await db.select({id:projects.id}).from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id)));
  if(!p)return reply.code(404).send({error:"Project not found"});
  const [state]=await db.select().from(studioProjects).where(eq(studioProjects.projectId,p.id));
  const document=structuredClone((state?.document as StudioDocument)??emptyStudio());
  if(process.env.STUDIO_CHAT_WORKFLOW==="true"&&!document.messages.length){const [notebook]=await db.select().from(notebooks).where(eq(notebooks.projectId,p.id));if(Array.isArray(notebook?.chatMessages))document.messages=(notebook.chatMessages as any[]).map((m:any,i:number)=>({...m,id:`legacy:${m.requestId??i}:${m.role}`}))}
  return {chatWorkflow:process.env.STUDIO_CHAT_WORKFLOW==="true",capabilities:{assistant:process.env.STUDIO_AI_ENABLED==="true",image:process.env.STUDIO_AI_ENABLED==="true"&&process.env.STUDIO_IMAGE_ENABLED==="true",video:process.env.STUDIO_AI_ENABLED==="true"&&process.env.STUDIO_VIDEO_ENABLED==="true",export:process.env.STUDIO_RENDER_ENABLED==="true"},revision:state?.revision??0,...studioView(document)};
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
   if(op.action==='import-legacy-video'){
    const [g]=await tx.select({id:generations.id,state:generations.state,outputKey:generations.outputKey}).from(generations).where(and(eq(generations.id,op.generationId),eq(generations.projectId,p.id),eq(generations.userId,u.id)));if(!g||g.state!=='complete'||!g.outputKey)throw new StudioError(400,'Choose a completed video from this project');
    const existing=doc.nodes.find(n=>n.kind==='clip'&&current(n).content.generationId===g.id);if(!existing){const [project]=await tx.select({targetDuration:projects.targetDuration}).from(projects).where(eq(projects.id,p.id));const clip=saveNode(doc,{kind:'clip',content:{title:'読み込んだ完成動画',description:'完成動画を1本のクリップとして読み込みました。元の字幕と音声は分離されません。',prompt:'',generationId:g.id,duration:project.targetDuration},dependencyIds:[]});approveNode(doc,clip.id);saveNode(doc,{kind:'composition',content:{title:'完成動画の編集',description:'完成動画を1本のクリップとして編集',prompt:'',composition:makeFirstCut(doc,[clip.id])},dependencyIds:[clip.id]})}
   }else if(op.action==="accept-production-plan"){const message=doc.messages.find(m=>m.id===op.messageId);if(!message?.productionPlan)throw new StudioError(404,"Production inventory not found");acceptProductionPlan(doc,message.productionPlan);}
   else if(op.action==="save"){
    if(op.proposalMessageId){
     if(doc.appliedProposals?.includes(`${op.proposalMessageId}:${op.proposalIndex}`))throw new StudioError(409,"This proposal was already applied");
     const message=doc.messages.find(m=>m.id===op.proposalMessageId);
     const proposal=(message?.proposals??[])[op.proposalIndex??-1] as any;
     if(!proposal||!isDeepStrictEqual({id:proposal.id,kind:proposal.kind,content:proposal.content,dependencyIds:proposal.dependencyIds,editorActions:proposal.editorActions},{id:op.id,kind:op.kind,content:op.content,dependencyIds:op.dependencyIds,editorActions:op.editorActions}))throw new StudioError(400,"Proposal does not match its original content");
     if(message?.sourceVersions&&op.dependencyIds.some(id=>message.sourceVersions?.[id]!==getNode(doc,id).currentVersion))throw new StudioError(409,"提案が参照する素材が変わりました。現在の内容を見て、新しい提案を依頼してください。");
     if(op.id&&message!.baseRevision!==state.revision-1)throw new StudioError(409,"この提案の後に内容が変わりました。現在の内容を見て、新しい提案を依頼してください。");
    }

    if(op.editorActions?.length){if(op.kind!=="composition"||!op.id)throw new StudioError(400,"Editor actions require an existing composition");const existing=current(getNode(doc,op.id)).content.composition;if(!existing)throw new StudioError(400,"Composition missing");let timeline=structuredClone(existing);for(const action of op.editorActions){if(op.proposalMessageId&&((action.type==="music-select"||action.type==="audio-update")&&action.rightsConfirmed||action.type==="audio-add"&&action.layer.rightsConfirmed))throw new StudioError(400,"The assistant cannot confirm music rights");const durations=Object.fromEntries(timeline.segments.map(s=>[s.id,getNode(doc,s.clipNodeId).revisions.find(r=>r.version===s.clipVersion)?.content.duration??s.trimStart+s.duration]));timeline=applyEditorAction(timeline,action,durations)}op.content={...op.content,composition:timeline}}
    if(op.proposalMessageId&&op.content.composition){const before=op.id?current(getNode(doc,op.id)).content.composition:undefined;const after=op.content.composition;if(after.music?.rightsConfirmed&&!(before?.music?.assetId===after.music.assetId&&before.music.rightsConfirmed))throw new StudioError(400,"The assistant cannot confirm new music rights");for(const layer of after.audioLayers??[])if(layer.rightsConfirmed&&!before?.audioLayers?.some(old=>old.id===layer.id&&old.assetId===layer.assetId&&old.rightsConfirmed))throw new StudioError(400,"The assistant cannot confirm new audio usage rights")}
    // Asset IDs cannot be used to pull another user's/project's media into this document.
    const assetIds=[op.content.assetId,op.content.composition?.music?.assetId,...(op.content.composition?.audioLayers??[]).map(a=>a.assetId)].filter(Boolean) as string[];
    for(const id of assetIds){
     if(!z.string().uuid().safeParse(id).success)throw new StudioError(400,"Invalid media reference");
     const [asset]=await tx.select({contentType:assets.contentType}).from(assets).where(and(eq(assets.id,id),eq(assets.projectId,p.id),eq(assets.userId,u.id)));
     if(!asset)throw new StudioError(400,"Media must belong to this project");
     if((id===op.content.composition?.music?.assetId||op.content.composition?.audioLayers?.some(a=>a.assetId===id))&&!asset.contentType.startsWith("audio/"))throw new StudioError(400,"Music must be an audio file");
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
     if(op.content.composition.audioLayers?.some(a=>!a.rightsConfirmed))throw new StudioError(400,"Confirm usage rights for every audio layer");
     if(op.content.composition.music&&!op.content.composition.music.rightsConfirmed)throw new StudioError(400,"Confirm music usage rights before adding it");
    }
    saveNode(doc,{...op,origin:op.proposalMessageId?"assistant":"manual"});
    if(op.proposalMessageId)doc.appliedProposals=[...(doc.appliedProposals??[]),`${op.proposalMessageId}:${op.proposalIndex}`];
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
