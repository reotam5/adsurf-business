// A designed continuity scaffold, never a reconstruction from a single photo.
// Coordinates constrain generation; only inspected pixels can validate outputs.
export type SpatialPoint={x:number;z:number};
export type SpatialObject={id:string;position:SpatialPoint;provenance:'observed-placement'|'designed';sourceAssetId?:string;note:string};
export type SpatialCamera={id:string;position:SpatialPoint;target:SpatialPoint};
export type SpatialScene={version:1;basis:'designed-consistent-scaffold';sourceAssetId:string;objects:SpatialObject[];cameras:SpatialCamera[];unknowns:string[]};
export function cameraRelations(scene:SpatialScene,cameraId:string){
 const c=scene.cameras.find(c=>c.id===cameraId);if(!c)throw Error('Missing camera');
 const dx=c.target.x-c.position.x,dz=c.target.z-c.position.z,length=Math.hypot(dx,dz);if(length<.01)throw Error('Camera direction missing');
 return scene.objects.map(o=>{const x=o.position.x-c.position.x,z=o.position.z-c.position.z;return{id:o.id,depth:(x*dx+z*dz)/length,screenRight:(x*dz-z*dx)/length,provenance:o.provenance}});
}
export type InspectedSpatialView={cameraId:string;assetId:string;pixelInspection:'verified'|'unverified';checks:{objectId:string;visible:boolean;orientation:'verified'|'unverified';evidence:string;screenSide?:'left'|'center'|'right';nearerThan?:string[]}[];unresolved:string[]};
export function spatialSheetReadiness(scene:SpatialScene,views:InspectedSpatialView[]){
 if(new Set(scene.objects.map(o=>o.id)).size!==scene.objects.length)throw Error('Duplicate object');
 if(new Set(scene.cameras.map(c=>c.id)).size!==6||scene.cameras.length!==6)throw Error('Exactly six distinct cameras required');
 if(scene.objects.some(o=>!o.note.trim()||o.provenance==='observed-placement'&&!o.sourceAssetId))throw Error('Object provenance missing');
 const reasons:string[]=[];
 for(const c of scene.cameras){cameraRelations(scene,c.id);const matching=views.filter(v=>v.cameraId===c.id);if(matching.length!==1){reasons.push(c.id+': missing or duplicate view');continue}const v=matching[0];if(v.pixelInspection!=='verified'||v.unresolved.length)reasons.push(c.id+': pixel evidence unresolved');const expected=cameraRelations(scene,c.id);for(const o of scene.objects){const check=v.checks.find(check=>check.objectId===o.id);if(!check||!check.evidence.trim()||check.visible&&check.orientation!=='verified')reasons.push(c.id+': '+o.id+' not grounded');if(check?.visible){const relation=expected.find(r=>r.id===o.id)!;const side=relation.screenRight<-.1?'left':relation.screenRight>.1?'right':'center';if(check.screenSide!==side)reasons.push(c.id+': '+o.id+' screen side unverified or conflicts with designed scaffold');for(const other of expected.filter(r=>r.depth>relation.depth+.1)){if(!check.nearerThan?.includes(other.id))reasons.push(c.id+': '+o.id+' depth relative to '+other.id+' unverified');}}}}
 if(new Set(views.map(v=>v.assetId)).size!==views.length)reasons.push('Repeated image cannot establish distinct cameras');
 return{ready:!reasons.length,reasons,claim:'Designed consistent geometry, not recovered hidden room geometry' as const};
}
