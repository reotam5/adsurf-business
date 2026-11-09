import { StudioError } from './types.js';

// Owning-layer contract: caller supplies an adapter bound to its transaction /
// workflow publication lock. Do not use a prior library-page result as proof.
export type ReferenceAsset = { id:string; userId:string; source:string; stale:boolean; expiresAt:Date|null; workflowId:string|null; runId:string|null };
export type ReferenceGuardStore = {
  loadAssets: (ids: string[]) => Promise<ReferenceAsset[]>;
  generatedCurrent: (assets: ReferenceAsset[]) => Promise<Set<string>>;
};
// User-settled (2026-11-08): a generated output stays referenceable until
// expiry regardless of output currency (stale / current-output state). The only
// stale writer pairs it with expiresAt=now (license revocation), so the expiry
// legs below and in callers keep revocations blocked. Ownership, provenance,
// active workflow, succeeded run, source and expiry still gate every reference.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function guardOwnedAssetReferences(userId:string, ids:readonly string[], store:ReferenceGuardStore, clock:()=>number=Date.now):Promise<void>{
  const unique=[...new Set(ids)];
  if(!unique.length)return;
  if(unique.length>500 || unique.some(id=>!UUID.test(id)))throw new StudioError(400,'bad_reference','参照アセットが利用できません。');
  const assets=await store.loadAssets(unique);
  const byId=new Map(assets.map(a=>[a.id,a]));
  if(unique.some(id=>{const a=byId.get(id);return !a || a.userId!==userId || (a.stale&&a.source!=='generated') || (a.expiresAt!==null&&a.expiresAt&&a.expiresAt.getTime()<=clock()) || !['upload','generated'].includes(a.source);}))throw new StudioError(400,'bad_reference','参照アセットが利用できません。');
  const generated=assets.filter(a=>a.source==='generated');
  const current=generated.length?await store.generatedCurrent(generated):new Set<string>();
  if(generated.some(a=>!a.runId || !a.workflowId || !current.has(a.id)))throw new StudioError(400,'bad_reference','参照アセットが利用できません。');
  // Expiry can pass during currency lookup. No final decision from start time.
  if(assets.some(a=>a.expiresAt!==null&&a.expiresAt.getTime()<=clock()))throw new StudioError(400,'bad_reference','参照アセットが利用できません。');
}
