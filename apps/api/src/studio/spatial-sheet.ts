import{createHash}from'node:crypto';
import{spatialSheetReadiness,type SpatialScene,type InspectedSpatialView}from'./spatial-contract.js';
import{composeLocationSheet}from'./location-sheet-layout.js';
// No provider calls or application to a project node. Evidence and bytes are bound
// before assembly; a pretty grid never upgrades unresolved spatial evidence.
export async function assembleInspectedSpatialSheet(scene:SpatialScene,views:(InspectedSpatialView&{sha256:string})[],resolve:(assetId:string)=>Promise<Buffer>){
 const readiness=spatialSheetReadiness(scene,views);if(!readiness.ready)throw Error('Spatial sheet blocked: '+readiness.reasons.join('; '));
 const ordered=scene.cameras.map(c=>views.find(v=>v.cameraId===c.id)!);
 const buffers=await Promise.all(ordered.map(async v=>{const bytes=await resolve(v.assetId);if(createHash('sha256').update(bytes).digest('hex')!==v.sha256)throw Error('Inspected view bytes changed');return bytes}));
 return{image:await composeLocationSheet(buffers),manifest:{basis:scene.basis,sourceAssetId:scene.sourceAssetId,unknowns:scene.unknowns,claim:readiness.claim,views:ordered.map(v=>({cameraId:v.cameraId,assetId:v.assetId,sha256:v.sha256,checks:v.checks}))}};
}
