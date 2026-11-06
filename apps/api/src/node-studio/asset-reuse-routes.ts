import type { FastifyInstance } from 'fastify';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { db } from '../db/index.js';
import { studioAssets, studioNodeRuns, studioWorkflows } from '../db/node-studio-schema.js';
import { requireUser, requireNotSuspended } from './access.js';
import { acquisitionEligibleForLibrary, savedOutputAcquisition } from './asset-provenance.js';
import { lockGraphAssetReferences, currentGeneratedReferences } from './graph-asset-references.js';
import { guardOwnedAssetReferences } from './asset-reference-guard.js';
import { assetMediaMetadata } from './media-metadata.js';
import { copyObject, deleteObject, signedGetUrl } from './storage.js';
import { withStorageQuota } from './execution.js';
import type { BillingService } from './billing-service.js';
import { StudioError, studioErrorBody } from './types.js';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
import { filesReuseEnabled, filesGeneratedOnly } from './files-gates.js';
// Descriptor admission only: never copies bytes, prolongs expiry, grants rights,
// writes a graph, invokes a probe/provider, or trusts a library-page URL.
export function registerAssetReuseRoutes(app:FastifyInstance, billing:BillingService):void{
 app.post('/api/studio/assets/:id/reuse',async(req:any,reply)=>{
  reply.header('Cache-Control','private, no-store');reply.header('Vary','Cookie');
  try{
   const user=await requireUser(req);await requireNotSuspended(user.id);
   if(!filesReuseEnabled())throw new StudioError(503,'files_reuse_disabled','ファイルの再利用は現在確認中です。');
   const body=req.body;
   if(!UUID.test(req.params.id)||!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||typeof body.workflowId!=='string'||!UUID.test(body.workflowId))throw new StudioError(400,'bad_reference','参照アセットが利用できません。');
   const row=await db.transaction(async tx=>{
    await lockGraphAssetReferences(tx,user.id,body.workflowId,[req.params.id]);
    const [target]=await tx.select().from(studioWorkflows).where(and(eq(studioWorkflows.id,body.workflowId),eq(studioWorkflows.ownerId,user.id))).limit(1);
    if(!target||target.status!=='active')throw new StudioError(403,'forbidden','このワークフローには追加できません。');
    const rows=await tx.select().from(studioAssets).where(and(eq(studioAssets.id,req.params.id),eq(studioAssets.userId,user.id))).for('share');
    const asset=rows[0];
    if(!asset||(filesGeneratedOnly()&&asset.source!=='generated')||!acquisitionEligibleForLibrary(asset)||!['image','video','audio'].includes(asset.kind))throw new StudioError(400,'bad_reference','参照アセットが利用できません。');
    await guardOwnedAssetReferences(user.id,[asset.id],{loadAssets:async()=>rows,generatedCurrent:assets=>currentGeneratedReferences(tx,user.id,assets)});
    return asset;
   });
   const now=Date.now();const ttl=Math.min(300,row.expiresAt?Math.floor((row.expiresAt.getTime()-now)/1000):300);
   if(ttl<1)throw new StudioError(400,'bad_reference','参照アセットが利用できません。');
   const url=await signedGetUrl(row.objectKey,ttl);
   if(row.expiresAt&&row.expiresAt.getTime()<=Date.now())throw new StudioError(400,'bad_reference','参照アセットが利用できません。');
   return {asset:{id:row.id,name:row.fileName,kind:row.kind,mimeType:row.contentType,sizeBytes:row.sizeBytes,mediaMetadata:assetMediaMetadata(row),url,expiresAt:row.expiresAt?.toISOString()??null,previewExpiresAt:new Date(Math.min(now+ttl*1000,row.expiresAt?.getTime()??Infinity)).toISOString()}};
  }catch(error){if(error instanceof StudioError)return reply.code(error.statusCode).send(studioErrorBody(error));throw error;}
 });

 // Explicit "save output to Files": server-side copy of the owner's own generated
 // output as a NEW upload-shaped asset. The source stays untouched (a stale output
 // never becomes current implicitly); the copy keeps the source expiry (never
 // prolonged) and recorded saved_output lineage. Idempotent per source asset:
 // double taps/retries return the first copy. Quota-bound like uploads.
 app.post('/api/studio/assets/:id/save-to-files',async(req:any,reply)=>{
  reply.header('Cache-Control','private, no-store');reply.header('Vary','Cookie');
  try{
   const user=await requireUser(req);await requireNotSuspended(user.id);
   if(!filesReuseEnabled())throw new StudioError(503,'files_reuse_disabled','ファイルの再利用は現在確認中です。');
   const body=req.body;
   if(!UUID.test(req.params.id)||(body!==undefined&&(typeof body!=='object'||body===null||Array.isArray(body)||Object.keys(body).length!==0)))throw new StudioError(400,'bad_reference','参照アセットが利用できません。');
   const load=async(tx:any)=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${user.id}))`);
    const rows=await tx.select().from(studioAssets).where(and(eq(studioAssets.id,req.params.id),eq(studioAssets.userId,user.id))).for('share');
    const asset=rows[0];
    if(!asset||asset.source!=='generated'||!acquisitionEligibleForLibrary(asset)||!['image','video','audio'].includes(asset.kind)||(asset.expiresAt&&asset.expiresAt.getTime()<=Date.now()))throw new StudioError(400,'bad_reference','参照アセットが利用できません。');
    const runRows=asset.runId?await tx.select().from(studioNodeRuns).where(eq(studioNodeRuns.id,asset.runId)).limit(1):[];
    const run=runRows[0];
    if(!run||run.userId!==user.id||run.status!=='succeeded')throw new StudioError(400,'bad_reference','参照アセットが利用できません。');
    const dupes=await tx.select().from(studioAssets).where(and(eq(studioAssets.userId,user.id),eq(studioAssets.acquisitionKind,'saved_output'),eq(studioAssets.copiedFromAssetId,asset.id))).limit(1);
    return {asset,existing:dupes[0]};
   };
   const first=await db.transaction(load);
   let row=first.existing;let deduplicated=!!first.existing;
   if(!row){
    const source=first.asset;
    const ext=(source.contentType.split('/')[1]??'bin').replace('jpeg','jpg').replace(/[^a-z0-9]/g,'')||'bin';
    const objectKey=`studio-uploads/${user.id}/${randomUUID()}.${ext}`;
    await copyObject(source.objectKey,objectKey);
    let inserted;
    try{
     inserted=await withStorageQuota(billing,user.id,source.sizeBytes,async(tx:any)=>{
      const recheck=await load(tx);
      if(recheck.existing)return recheck.existing;
      const [created]=await tx.insert(studioAssets).values({workflowId:null,runId:null,userId:user.id,kind:source.kind,source:'upload',...savedOutputAcquisition(source.id,new Date()),objectKey,fileName:source.fileName,contentType:source.contentType,sizeBytes:source.sizeBytes,contentSha256:source.contentSha256,mediaMetadata:source.mediaMetadata,stale:false,expiresAt:source.expiresAt}).returning();
      return created;
     });
    }catch(error){await deleteObject(objectKey).catch(()=>{});throw error;}
    if(inserted.objectKey!==objectKey){await deleteObject(objectKey).catch(()=>{});deduplicated=true;}
    row=inserted;
   }
   const now=Date.now();const ttl=Math.min(300,row.expiresAt?Math.floor((row.expiresAt.getTime()-now)/1000):300);
   if(ttl<1)throw new StudioError(400,'bad_reference','参照アセットが利用できません。');
   const url=await signedGetUrl(row.objectKey,ttl);
   if(row.expiresAt&&row.expiresAt.getTime()<=Date.now())throw new StudioError(400,'bad_reference','参照アセットが利用できません。');
   return {asset:{id:row.id,name:row.fileName,kind:row.kind,mimeType:row.contentType,sizeBytes:row.sizeBytes,mediaMetadata:assetMediaMetadata(row),url,expiresAt:row.expiresAt?.toISOString()??null,previewExpiresAt:new Date(Math.min(now+ttl*1000,row.expiresAt?.getTime()??Infinity)).toISOString()},savedFromAssetId:req.params.id,deduplicated};
  }catch(error){if(error instanceof StudioError)return reply.code(error.statusCode).send(studioErrorBody(error));throw error;}
 });
}
