import { randomUUID } from "node:crypto";
import { z } from "zod";

export const nodeKinds = ["story", "character-face", "character-outfit", "character-sheet", "prop", "location", "storyboard", "clip", "composition"] as const;
export type NodeKind = typeof nodeKinds[number];
const text = z.string().max(16000);
const overlay = z.object({id:z.string().max(100),text:z.string().max(1000),start:z.number().min(0),duration:z.number().positive().max(600),x:z.number().min(0).max(1),y:z.number().min(0).max(1),fontSize:z.number().min(8).max(160),shape:z.enum(["rectangle","ellipse"]).optional(),width:z.number().min(.02).max(1).optional(),height:z.number().min(.02).max(1).optional(),rotation:z.number().min(-360).max(360).optional(),color:z.string().regex(/^#[0-9a-fA-F]{6}$/)}).strict();
const segment = z.object({id:z.string().max(100),clipNodeId:z.string().max(100),clipVersion:z.number().int().positive(),start:z.number().min(0),trimStart:z.number().min(0),duration:z.number().positive().max(600),volume:z.number().min(0).max(2),speed:z.number().min(.25).max(4).optional(),audioFadeIn:z.number().min(0).max(30).optional(),audioFadeOut:z.number().min(0).max(30).optional(),scale:z.number().min(.1).max(5).optional(),rotation:z.number().min(-360).max(360).optional(),positionX:z.number().min(-1).max(1).optional(),positionY:z.number().min(-1).max(1).optional(),opacity:z.number().min(0).max(1).optional(),fit:z.enum(["cover","contain"]).optional(),brightness:z.number().min(0).max(2).optional(),contrast:z.number().min(0).max(2).optional(),saturation:z.number().min(0).max(2).optional(),blur:z.number().min(0).max(20).optional(),transition:z.enum(["cut","fade"])}).strict();
import {audioLayerSchema} from './audio-schema.js';
export const compositionSchema = z.object({width:z.number().int().min(256).max(3840),height:z.number().int().min(256).max(3840),fps:z.number().int().min(24).max(60),segments:z.array(segment).max(80),overlays:z.array(overlay).max(200),audioLayers:z.array(audioLayerSchema).max(40).optional(),music:z.object({assetId:z.string().max(100),volume:z.number().min(0).max(1),rightsConfirmed:z.boolean()}).strict().nullable()}).strict();
export type Composition = z.infer<typeof compositionSchema>;
export const contentSchema = z.object({title:z.string().min(1).max(240),description:text.default(""),prompt:text.default(""),assetId:z.string().max(100).optional(),generationId:z.string().max(100).optional(),duration:z.number().positive().max(600).optional(),imageMode:z.enum(['base-image','reference-sheet']).optional(),dialogue:z.string().max(4000).optional(),overlayText:z.string().max(1000).optional(),composition:compositionSchema.optional()}).strict();
export type NodeContent = z.infer<typeof contentSchema>;
export type Revision = {version:number;content:NodeContent;dependencies:Record<string,number>;createdAt:string;origin:"manual"|"assistant"|"generation"|"restore"};
export type StudioNode = {id:string;kind:NodeKind;label:string;currentVersion:number;approvedVersion:number|null;revisions:Revision[]};
export type StudioDocument = {schemaVersion:1;nodes:StudioNode[];appliedProposals?:string[];productionPlans?:{id:string;hash:string;storyId:string;storyVersion:number;plan:import("./production-plan.js").ProductionPlan;bindings:Record<string,string>;baselineVersions:Record<string,number>;createdAt:string}[];messages:{id:string;role:"user"|"assistant";text:string;createdAt:string;assetIds?:string[];proposals?:unknown[];creationActions?:unknown[];editorSessionActions?:unknown[];baseRevision?:number;sourceVersions?:Record<string,number>;productionPlan?:unknown}[]};
export class StudioError extends Error {constructor(public status:number,message:string){super(message)}}
export const emptyStudio = ():StudioDocument => ({schemaVersion:1,nodes:[],messages:[]});
export const current = (node:StudioNode) => node.revisions.find(r=>r.version===node.currentVersion)!;
export function getNode(doc:StudioDocument,id:string){const n=doc.nodes.find(n=>n.id===id);if(!n)throw new StudioError(404,"Studio item not found");return n}
export function staleReasons(doc:StudioDocument,node:StudioNode,seen=new Set<string>()):string[]{
 if(seen.has(node.id))return ["Circular dependency"];seen.add(node.id);
 const reasons:string[]=[];
 for(const [id,version] of Object.entries(current(node).dependencies)){
  const dep=doc.nodes.find(n=>n.id===id);
  if(!dep){reasons.push(`Missing source ${id}`);continue}
  if(dep.currentVersion!==version)reasons.push(`${dep.label} changed from v${version} to v${dep.currentVersion}`);
  else if(staleReasons(doc,dep,new Set(seen)).length)reasons.push(`${dep.label} needs review`);
 }
 return reasons;
}
export function impactedNodes(doc:StudioDocument,id:string):string[]{
 const affected=new Set([id]);let changed=true;
 while(changed){changed=false;for(const n of doc.nodes)if(!affected.has(n.id)&&Object.keys(current(n).dependencies).some(d=>affected.has(d))){affected.add(n.id);changed=true}}
 affected.delete(id);return [...affected];
}
export function validateDependencies(doc:StudioDocument,id:string,dependencies:Record<string,number>){
 for(const [depId,version] of Object.entries(dependencies)){
  const dep=getNode(doc,depId);
  if(depId===id||impactedNodes(doc,id).includes(depId))throw new StudioError(400,"Circular dependencies are not allowed");
  if(dep.currentVersion!==version)throw new StudioError(409,`${dep.label} changed. Refresh before saving.`);
 }
}
export function saveNode(doc:StudioDocument,input:{id?:string;kind:NodeKind;content:NodeContent;dependencyIds:string[];origin?:Revision["origin"]}){
 const id=input.id??randomUUID();let node=doc.nodes.find(n=>n.id===id);
 if(input.id&&!node)throw new StudioError(404,"Studio item not found");
 if(node&&node.kind!==input.kind)throw new StudioError(400,"Item type cannot change");
 if(!node&&doc.nodes.length>=500)throw new StudioError(400,"Project item limit reached");
 const dependencies=Object.fromEntries(input.dependencyIds.map(id=>{const n=getNode(doc,id);return [id,n.currentVersion]}));
 validateDependencies(doc,id,dependencies);
 const content=contentSchema.parse(input.content);
 if(content.composition){
  const timeline=content.composition;
  const layerIds=[...timeline.segments,...timeline.overlays,...(timeline.audioLayers??[])].map(layer=>layer.id);if(new Set(layerIds).size!==layerIds.length)throw new StudioError(400,"Timeline layer IDs must be unique");
  const end=Math.max(...timeline.segments.map(s=>s.start+s.duration),0);
  if(end>600)throw new StudioError(400,"Composition must be no longer than ten minutes");
  const ordered=timeline.segments.slice().sort((a,b)=>a.start-b.start);
  for(let i=0;i<ordered.length;i++){
   const seg=ordered[i],clip=getNode(doc,seg.clipNodeId),revision=clip.revisions.find(r=>r.version===seg.clipVersion);
   if(!revision||clip.kind!=="clip")throw new StudioError(400,"Timeline refers to a missing scene version");
   if(revision.content.duration&&seg.trimStart+seg.duration*(seg.speed??1)>revision.content.duration+.02)throw new StudioError(400,"Trim extends beyond the source scene");
   if(i&&seg.start<ordered[i-1].start+ordered[i-1].duration-.02)throw new StudioError(400,"Scene clips cannot overlap. Adjust the start time or duration.");
  }
  if(timeline.audioLayers?.some(a=>a.start+a.duration>end+.02))throw new StudioError(400,"Audio extends beyond the end of the ad");
  if(timeline.overlays.some(o=>o.start+o.duration>end+.02))throw new StudioError(400,"Text extends beyond the end of the ad");
 }
 const revision:Revision={version:(node?.currentVersion??0)+1,content,dependencies,createdAt:new Date().toISOString(),origin:input.origin??"manual"};
 if(node&&node.revisions.length>=250)throw new StudioError(400,"Revision limit reached for this item");
 if(!node){node={id,kind:input.kind,label:content.title,currentVersion:1,approvedVersion:null,revisions:[]};doc.nodes.push(node)}
 node.revisions.push(revision);node.currentVersion=revision.version;node.label=content.title;
 return node;
}
export function approveNode(doc:StudioDocument,id:string){
 const node=getNode(doc,id);const reasons=staleReasons(doc,node);
 if(reasons.length)throw new StudioError(409,"Review changed sources before approving: "+reasons.join("; "));
 const deps=Object.keys(current(node).dependencies).map(id=>getNode(doc,id));
 if(deps.some(d=>d.approvedVersion!==d.currentVersion))throw new StudioError(409,"Approve this item's sources first");
 if(["character-face","character-outfit","character-sheet","prop","location","storyboard"].includes(node.kind)&&!current(node).content.assetId)throw new StudioError(409,"Add or generate an image before approving");
 if(node.kind==="composition"&&(!current(node).content.composition?.segments.length))throw new StudioError(409,"Create a populated edit before approving");
 if(node.kind==="clip"&&!current(node).content.generationId&&!current(node).content.assetId)throw new StudioError(409,"Generate or upload the scene video before approving");
 node.approvedVersion=node.currentVersion;return node;
}
export function restoreNode(doc:StudioDocument,id:string,version:number){
 const node=getNode(doc,id),revision=node.revisions.find(r=>r.version===version);
 if(!revision)throw new StudioError(404,"Revision not found");
 // Restore is a new revision, but preserves its historical source bindings.
 if(node.revisions.length>=250)throw new StudioError(400,"Revision limit reached for this item");
 const next={...structuredClone(revision),version:node.currentVersion+1,createdAt:new Date().toISOString(),origin:"restore" as const};
 node.revisions.push(next);node.currentVersion=next.version;node.label=next.content.title;return node;
}
export function makeFirstCut(doc:StudioDocument,clipIds:string[],size={width:1080,height:1920}):Composition {
 if(new Set(clipIds).size!==clipIds.length)throw new StudioError(400,"Choose each source scene only once for the first cut");
 const clips=clipIds.map(id=>getNode(doc,id));if(!clips.length)throw new StudioError(400,"Choose scene videos first");
 let start=0;const overlays:Composition["overlays"]=[];
 const segments=clips.map((clip,index)=>{
  if(clip.kind!=="clip"||staleReasons(doc,clip).length||clip.approvedVersion!==clip.currentVersion)throw new StudioError(409,"Approve current scene videos before making the first cut");
  const content=current(clip).content,duration=content.duration??5;
  const seg={id:randomUUID(),clipNodeId:clip.id,clipVersion:clip.currentVersion,start,trimStart:0,duration,volume:1,transition:index===0?"cut" as const:"fade" as const};
  if(content.overlayText)overlays.push({id:randomUUID(),text:content.overlayText,start,duration,x:.5,y:.8,fontSize:48,color:"#ffffff"});
  start+=duration;return seg;
 });
 return compositionSchema.parse({...size,fps:30,segments,overlays,music:null});
}
export function studioView(doc:StudioDocument){return {...doc,nodes:doc.nodes.map(n=>({...n,content:current(n).content,dependencies:current(n).dependencies,staleReasons:staleReasons(doc,n),affectedNodeIds:impactedNodes(doc,n.id),status:staleReasons(doc,n).length?"needs-review":n.approvedVersion===n.currentVersion?"approved":"draft"}))}}

export function replaceCompositionScene(doc:StudioDocument,compositionId:string,clipId:string,version:number,mode:"keep-timing"|"ripple"){
 const compositionNode=getNode(doc,compositionId),clip=getNode(doc,clipId);
 if(compositionNode.kind!=="composition"||clip.kind!=="clip")throw new StudioError(400,"Choose an edit and a scene video");
 if(clip.currentVersion!==version||clip.approvedVersion!==version||staleReasons(doc,clip).length)throw new StudioError(409,"Approve the replacement scene first");
 const timeline=structuredClone(current(compositionNode).content.composition);if(!timeline)throw new StudioError(400,"Edit has no timeline");
 const source=current(clip).content;const segments=timeline.segments.filter(s=>s.clipNodeId===clipId);if(segments.length!==1)throw new StudioError(400,"Choose a scene used exactly once in this edit");
 const segment=segments[0];const available=(source.duration??segment.duration)-segment.trimStart;
 if(mode==="keep-timing"&&available<segment.duration-.02)throw new StudioError(409,"Replacement is shorter. Choose ripple timing or generate a longer scene.");
 const oldEnd=segment.start+segment.duration;
 if(mode==="ripple"){
  const delta=available-segment.duration;
  if(available<=0)throw new StudioError(400,"Existing trim exceeds the new scene");
  segment.duration=available;
  for(const next of timeline.segments)if(next.id!==segment.id&&next.start>=oldEnd)next.start+=delta;
  for(const overlay of timeline.overlays){if(overlay.start>=oldEnd)overlay.start+=delta;else if(overlay.start>=segment.start&&overlay.start+overlay.duration>segment.start+available)overlay.duration=Math.max(.1,segment.start+available-overlay.start)}
 }
 segment.clipVersion=version;
 return saveNode(doc,{id:compositionNode.id,kind:"composition",content:{...current(compositionNode).content,composition:timeline},dependencyIds:Object.keys(current(compositionNode).dependencies)});
}

export function approvedReferenceNodes(doc:StudioDocument,node:StudioNode){
 const collected=new Map<string,StudioNode>();const seen=new Set<string>();
 const visit=(id:string)=>{
  if(seen.has(id))return;seen.add(id);const dep=getNode(doc,id);
  if(dep.approvedVersion!==dep.currentVersion||staleReasons(doc,dep).length)throw new StudioError(409,`Review and approve ${dep.label} first`);
  for(const child of Object.keys(current(dep).dependencies))visit(child);
  if(["character-face","character-outfit","character-sheet","prop","location","storyboard"].includes(dep.kind)&&current(dep).content.assetId)collected.set(dep.id,dep);
 };
 for(const id of Object.keys(current(node).dependencies))visit(id);
 // Combined sheets supersede their source face/outfit for downstream scenes.
 const usedInSheets=new Set([...collected.values()].filter(n=>n.kind==="character-sheet"||((n.kind==="prop"||n.kind==="location")&&current(n).content.imageMode==="reference-sheet")).flatMap(n=>Object.keys(current(n).dependencies)));
 return [...collected.values()].filter(n=>!usedInSheets.has(n.id));
}
