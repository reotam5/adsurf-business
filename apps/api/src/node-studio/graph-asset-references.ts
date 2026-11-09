import { and, eq, inArray, sql } from 'drizzle-orm';
import { studioAssets, studioNodeRuns, studioWorkflows } from '../db/node-studio-schema.js';
import { guardOwnedAssetReferences, type ReferenceAsset } from './asset-reference-guard.js';
import { StudioError, type StudioGraph } from './types.js';
const unavailable=()=>new StudioError(400,'bad_reference','参照アセットが利用できません。');
export function graphAssetIds(graph:StudioGraph):string[]{return [...new Set(graph.nodes.flatMap(n=>typeof n.data.assetId==='string'&&n.data.assetId?[n.data.assetId]:[]))];}
// Caller owns transaction lifetime. Lock user first, then all discovered source
// and target workflow UUIDs in order. Discovery is rechecked under these locks.
export async function lockGraphAssetReferences(tx:any,userId:string,targetId:string|null,ids:string[]):Promise<void>{
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
  if(ids.some(id=>! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)))throw unavailable();
  const discover=async()=>ids.length?await tx.select({id:studioAssets.id,source:studioAssets.source,workflowId:studioAssets.workflowId,runId:studioAssets.runId}).from(studioAssets).where(and(eq(studioAssets.userId,userId),inArray(studioAssets.id,ids))):[];
  const before=await discover();
  const locks=[...new Set<string>([...(targetId?[targetId]:[]),...before.filter((a:any)=>a.source==='generated'&&a.workflowId).map((a:any)=>a.workflowId)])].sort();
  for(const id of locks)await tx.execute(sql`SELECT id FROM studio_workflows WHERE id=${id} FOR UPDATE`);
  const after=await discover();
  const identity=(rows:any[])=>JSON.stringify(rows.map(a=>[a.id,a.source,a.workflowId,a.runId]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
  if(identity(before)!==identity(after))throw new StudioError(409,'reference_changed','参照が更新されました。再読み込みしてください。');
}
export async function guardGraphAssetReferences(tx:any,userId:string,graph:StudioGraph,oldGraph:StudioGraph|null):Promise<void>{
  const ids=graphAssetIds(graph);if(!ids.length)return;
  const rows:ReferenceAsset[]=await tx.select().from(studioAssets).where(inArray(studioAssets.id,ids)).orderBy(studioAssets.id).for("share");
  if(ids.some(id=>!rows.some(a=>a.id===id&&a.userId===userId)))throw unavailable();
  const oldById=new Map((oldGraph?.nodes??[]).map(n=>[n.id,n.data.assetId]));
  const changed=[...new Set(graph.nodes.filter(n=>n.data.assetId&&oldById.get(n.id)!==n.data.assetId).map(n=>n.data.assetId!))];
  await guardOwnedAssetReferences(userId,changed,{loadAssets:async wanted=>rows.filter(a=>wanted.includes(a.id)),generatedCurrent:assets=>currentGeneratedReferences(tx,userId,assets)});
}
export async function currentGeneratedReferences(tx:any,userId:string,assets:ReferenceAsset[],authorizedTargetId?:string,allowSuspendedTarget=false):Promise<Set<string>>{
 const ids=assets.map(a=>a.id);const current=new Set<string>();if(!ids.length)return current;
 const rows=await tx.select({asset:studioAssets,run:studioNodeRuns,workflow:studioWorkflows}).from(studioAssets).innerJoin(studioNodeRuns,eq(studioNodeRuns.id,studioAssets.runId)).innerJoin(studioWorkflows,eq(studioWorkflows.id,studioNodeRuns.workflowId)).where(inArray(studioAssets.id,ids));
 // outputInvalidated intentionally NOT checked here: the column has no writers
 // (revocation acts at asset level via stale+expiresAt, and the expiry leg above
 // keeps that enforced), so a blanket block on it would only strand ordinary
 // historical files. Ownership/provenance/active-wf/succeeded/expiry still gate.
 for(const {asset,run,workflow}of rows){if(asset.userId!==userId||run.userId!==userId||(workflow.ownerId!==userId&&workflow.id!==authorizedTargetId)||(workflow.status!=='active'&&!(allowSuspendedTarget&&workflow.id===authorizedTargetId))||asset.workflowId!==workflow.id||run.status!=='succeeded'||(asset.expiresAt&&asset.expiresAt.getTime()<=Date.now()))continue;current.add(asset.id);}
 return current;
}

// Validate the exact bytes identity resolved BEFORE async billing/signing. The
// caller's existing ACL remains responsible for which owner IDs are permitted.
export async function guardAdmissionAssets(tx:any,userId:string,targetId:string,expected:readonly (typeof studioAssets.$inferSelect)[],allowSuspendedTarget=false):Promise<void>{
 await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
 const locks=[...new Set([targetId,...expected.filter(a=>a.source==='generated'&&a.workflowId).map(a=>a.workflowId!)])].sort();
 for(const id of locks)await tx.execute(sql`SELECT id FROM studio_workflows WHERE id=${id} FOR UPDATE`);
 if(!expected.length)return;
 const unique=[...new Map(expected.map(a=>[a.id,a])).values()];
 const current:typeof studioAssets.$inferSelect[]=await tx.select().from(studioAssets).where(inArray(studioAssets.id,unique.map(a=>a.id))).orderBy(studioAssets.id).for("share");
 for(const prior of unique){const now=current.find(a=>a.id===prior.id);if(!now||now.userId!==prior.userId||now.objectKey!==prior.objectKey||now.runId!==prior.runId||now.workflowId!==prior.workflowId||now.source!==prior.source||now.contentSha256!==prior.contentSha256||now.sizeBytes!==prior.sizeBytes||JSON.stringify(now.mediaMetadata)!==JSON.stringify(prior.mediaMetadata))throw unavailable();}
 for(const owner of new Set(current.map(a=>a.userId))){const rows=current.filter(a=>a.userId===owner);await guardOwnedAssetReferences(owner,rows.map(a=>a.id),{loadAssets:async()=>rows,generatedCurrent:assets=>currentGeneratedReferences(tx,owner,assets,targetId,allowSuspendedTarget)});}
}
