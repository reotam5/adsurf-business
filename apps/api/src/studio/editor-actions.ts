import {z} from 'zod';
import type {Composition} from './domain.js';
import {audioLayerSchema} from './audio-schema.js';
type Timeline=Composition;type TimelineSegment=Timeline['segments'][number];
export const cloneTimeline=(t:Timeline):Timeline=>structuredClone(t);
export const timelineEnd=(t:Timeline)=>Math.max(...t.segments.map(s=>s.start+s.duration),0);
export function splitClip(t:Timeline,id:string,time:number,newId:string){const next=cloneTimeline(t),i=next.segments.findIndex(s=>s.id===id),s=next.segments[i];if(!s||time-s.start<1/t.fps||s.start+s.duration-time<1/t.fps)return t;if(next.segments.some(s=>s.id===newId)||next.overlays.some(s=>s.id===newId))throw new Error('Layer ID already exists');const firstDuration=time-s.start;next.segments.splice(i,1,{...s,duration:firstDuration},{...s,id:newId,start:time,trimStart:s.trimStart+firstDuration*(s.speed??1),duration:s.duration-firstDuration,transition:'cut'});return next}
export function reorderClip(t:Timeline,id:string,targetStart:number){const next=cloneTimeline(t),moving=next.segments.find(s=>s.id===id);if(!moving)return t;const ordered=next.segments.filter(s=>s.id!==id).sort((a,b)=>a.start-b.start);const index=ordered.findIndex(s=>targetStart<s.start+s.duration/2);ordered.splice(index<0?ordered.length:index,0,moving);let cursor=0;for(const s of ordered){s.start=cursor;cursor+=s.duration}next.segments=ordered;return next}
export function trimClip(t:Timeline,id:string,edge:'left'|'right',delta:number,sourceDuration?:number){const next=cloneTimeline(t),s=next.segments.find(s=>s.id===id);if(!s)return t;const min=1/t.fps;
 if(edge==='left'){const prior=Math.max(...next.segments.filter(o=>o.id!==id&&o.start<s.start).map(o=>o.start+o.duration),0);const d=Math.min(s.duration-min,Math.max(delta,-s.trimStart/(s.speed??1),prior-s.start));s.start+=d;s.trimStart+=d*(s.speed??1);s.duration-=d}
 else{const following=Math.min(...next.segments.filter(o=>o.id!==id&&o.start>s.start).map(o=>o.start),600);const limit=Math.min(following-s.start,((sourceDuration??s.trimStart+s.duration*(s.speed??1))-s.trimStart)/(s.speed??1),600-s.start);s.duration=Math.max(min,Math.min(s.duration+delta,limit))}
 return next}
export function deleteSelection(t:Timeline,type:'clip'|'text',id:string){const next=cloneTimeline(t);if(type==='text')next.overlays=next.overlays.filter(o=>o.id!==id);else next.segments=next.segments.filter(s=>s.id!==id);return next}
export function duplicateClip(t:Timeline,id:string,newId:string){const next=cloneTimeline(t),s=next.segments.find(s=>s.id===id);if(!s||timelineEnd(t)+s.duration>600)return t;if(next.segments.some(s=>s.id===newId)||next.overlays.some(s=>s.id===newId))throw new Error('Layer ID already exists');const copy:TimelineSegment={...s,id:newId,start:timelineEnd(t),transition:'cut'};next.segments.push(copy);return next}

export const editorActionSchema=z.discriminatedUnion('type',[
 z.object({type:z.literal('audio-add'),layer:audioLayerSchema}),
 z.object({type:z.literal('audio-update'),id:z.string(),start:z.number().min(0).optional(),duration:z.number().positive().max(600).optional(),trimStart:z.number().min(0).optional(),volume:z.number().min(0).max(1).optional(),fadeIn:z.number().min(0).max(30).optional(),fadeOut:z.number().min(0).max(30).optional(),rightsConfirmed:z.boolean().optional()}),
 z.object({type:z.literal('audio-duplicate'),id:z.string(),newId:z.string()}),
 z.object({type:z.literal('audio-delete'),id:z.string()}),
 z.object({type:z.literal('insert-clip'),id:z.string(),clipNodeId:z.string(),clipVersion:z.number().int().positive(),duration:z.number().positive().max(600),targetStart:z.number().min(0)}),
 z.object({type:z.literal('split'),id:z.string(),time:z.number().min(0),newId:z.string()}),
 z.object({type:z.literal('reorder'),id:z.string(),targetStart:z.number().min(0)}),
 z.object({type:z.literal('trim'),id:z.string(),edge:z.enum(['left','right']),delta:z.number()}),
 z.object({type:z.literal('delete'),target:z.enum(['clip','text']),id:z.string()}),
 z.object({type:z.literal('duplicate'),id:z.string(),newId:z.string()}),
 z.object({type:z.literal('clip-volume'),id:z.string(),volume:z.number().min(0).max(2)}),
 z.object({type:z.literal('clip-transition'),id:z.string(),transition:z.enum(['cut','fade'])}),
 z.object({type:z.literal('text-update'),id:z.string(),text:z.string().max(1000).optional(),start:z.number().min(0).optional(),duration:z.number().positive().optional(),x:z.number().min(0).max(1).optional(),y:z.number().min(0).max(1).optional(),fontSize:z.number().min(8).max(160).optional(),color:z.string().regex(/^#[a-fA-F0-9]{6}$/).optional()}),
 z.object({type:z.literal('add-shape'),id:z.string(),shape:z.enum(['rectangle','ellipse']),start:z.number().min(0),duration:z.number().positive(),color:z.string().regex(/^#[a-fA-F0-9]{6}$/)}),
 z.object({type:z.literal('overlay-transform'),id:z.string(),x:z.number().min(0).max(1).optional(),y:z.number().min(0).max(1).optional(),fontSize:z.number().min(8).max(160).optional(),width:z.number().min(.02).max(1).optional(),height:z.number().min(.02).max(1).optional(),rotation:z.number().min(-360).max(360).optional(),shape:z.enum(['rectangle','ellipse']).optional()}),
 z.object({type:z.literal('add-text'),id:z.string(),text:z.string().max(1000),start:z.number().min(0),duration:z.number().positive()}),
 z.object({type:z.literal('clip-effects'),id:z.string(),brightness:z.number().min(0).max(2).optional(),contrast:z.number().min(0).max(2).optional(),saturation:z.number().min(0).max(2).optional(),blur:z.number().min(0).max(20).optional()}),
 z.object({type:z.literal('clip-speed'),id:z.string(),speed:z.number().min(.25).max(4)}),
 z.object({type:z.literal('clip-transform'),id:z.string(),scale:z.number().min(.1).max(5).optional(),rotation:z.number().min(-360).max(360).optional(),positionX:z.number().min(-1).max(1).optional(),positionY:z.number().min(-1).max(1).optional(),opacity:z.number().min(0).max(1).optional(),fit:z.enum(['cover','contain']).optional()}),
 z.object({type:z.literal('clip-audio-fade'),id:z.string(),fadeIn:z.number().min(0).max(30),fadeOut:z.number().min(0).max(30)}),
 z.object({type:z.literal('clip-update'),id:z.string(),start:z.number().min(0).optional(),duration:z.number().positive().optional(),trimStart:z.number().min(0).optional(),volume:z.number().min(0).max(2).optional(),transition:z.enum(['cut','fade']).optional()}),
 z.object({type:z.literal('music-select'),assetId:z.string().nullable(),rightsConfirmed:z.boolean().default(false)}),
 z.object({type:z.literal('text-duplicate'),id:z.string(),newId:z.string()}),
 z.object({type:z.literal('music-volume'),volume:z.number().min(0).max(1)})
]);
export type EditorAction=z.infer<typeof editorActionSchema>;
export function applyEditorAction(t:Timeline,raw:EditorAction,sourceDurations:Record<string,number>={}):Timeline{
 const a=editorActionSchema.parse(raw);if(a.type==='split')return splitClip(t,a.id,a.time,a.newId);if(a.type==='reorder')return reorderClip(t,a.id,a.targetStart);if(a.type==='trim')return trimClip(t,a.id,a.edge,a.delta,sourceDurations[a.id]);if(a.type==='delete')return deleteSelection(t,a.target,a.id);if(a.type==='duplicate')return duplicateClip(t,a.id,a.newId);
 const next=cloneTimeline(t);if(a.type==='audio-add'){if([...t.segments,...t.overlays,...(t.audioLayers??[])].some(s=>s.id===a.layer.id))throw new Error('Layer ID already exists');next.audioLayers=[...(next.audioLayers??[]),a.layer];return next}if(a.type==='audio-duplicate'){const layer=next.audioLayers?.find(l=>l.id===a.id);if(!layer)throw new Error('Audio layer not found');if([...t.segments,...t.overlays,...(t.audioLayers??[])].some(s=>s.id===a.newId))throw new Error('Layer ID already exists');next.audioLayers!.push({...layer,id:a.newId});return next}if(a.type==='audio-delete'){next.audioLayers=(next.audioLayers??[]).filter(l=>l.id!==a.id);return next}if(a.type==='audio-update'){const layer=next.audioLayers?.find(l=>l.id===a.id);if(!layer)throw new Error('Audio layer not found');const {type,id,...update}=a;Object.assign(layer,update);return next}if(a.type==='insert-clip'){if([...t.segments,...t.overlays,...(t.audioLayers??[])].some(s=>s.id===a.id))throw new Error('Layer ID already exists');const ordered=next.segments.sort((a,b)=>a.start-b.start),index=ordered.findIndex(s=>a.targetStart<s.start+s.duration/2);ordered.splice(index<0?ordered.length:index,0,{id:a.id,clipNodeId:a.clipNodeId,clipVersion:a.clipVersion,duration:a.duration,start:0,trimStart:0,volume:1,transition:'cut'});let cursor=0;for(const s of ordered){s.start=cursor;cursor+=s.duration}if(cursor>600)throw new Error('Timeline exceeds duration limit');return next}if(((a.type==='add-text'||a.type==='add-shape')&&[...next.segments,...next.overlays,...(next.audioLayers??[])].some(o=>o.id===a.id))||(a.type==='text-duplicate'&&[...next.segments,...next.overlays,...(next.audioLayers??[])].some(o=>o.id===a.newId)))throw new Error('Layer ID already exists');if(a.type==='clip-volume'){const s=next.segments.find(s=>s.id===a.id);if(!s)throw new Error('Clip not found');s.volume=a.volume}
 if(a.type==='clip-transition'){const s=next.segments.find(s=>s.id===a.id);if(!s)throw new Error('Clip not found');s.transition=a.transition}
 if(a.type==='text-update'){const o=next.overlays.find(o=>o.id===a.id);if(!o)throw new Error('Text layer not found');const {type,id,...update}=a;Object.assign(o,update)}
 if(a.type==='overlay-transform'){const o=next.overlays.find(o=>o.id===a.id);if(!o)throw new Error('Layer not found');const {type,id,...update}=a;Object.assign(o,update)}
 if(a.type==='add-shape')next.overlays.push({id:a.id,text:'',shape:a.shape,start:a.start,duration:a.duration,x:.5,y:.5,width:.35,height:.2,fontSize:48,color:a.color});
 if(a.type==='add-text')next.overlays.push({id:a.id,text:a.text,start:a.start,duration:a.duration,x:.5,y:.8,fontSize:48,color:'#ffffff'});
 if(a.type==='clip-speed'){const s=next.segments.find(s=>s.id===a.id);if(!s)throw new Error('Clip not found');const old=s.duration;s.duration=old*(s.speed??1)/a.speed;s.speed=a.speed;const ratio=s.duration/old;const map=(time:number)=>time<=s.start?time:time>=s.start+old?time+s.duration-old:s.start+(time-s.start)*ratio;for(const o of next.overlays){const end=map(o.start+o.duration);o.start=map(o.start);o.duration=Math.max(1/t.fps,end-o.start)}for(const following of next.segments)if(following.id!==s.id&&following.start>=s.start+old-.001)following.start+=s.duration-old}
 if(a.type==='clip-effects'){const s=next.segments.find(s=>s.id===a.id);if(!s)throw new Error('Clip not found');const {type,id,...update}=a;Object.assign(s,update)}
 if(a.type==='clip-transform'){const s=next.segments.find(s=>s.id===a.id);if(!s)throw new Error('Clip not found');const {type,id,...update}=a;Object.assign(s,update)}
 if(a.type==='clip-audio-fade'){const s=next.segments.find(s=>s.id===a.id);if(!s)throw new Error('Clip not found');s.audioFadeIn=a.fadeIn;s.audioFadeOut=a.fadeOut}
 if(a.type==='clip-update'){const clip=next.segments.find(s=>s.id===a.id);if(!clip)throw new Error('Clip not found');const {type,id,...update}=a;Object.assign(clip,update)}
 if(a.type==='text-duplicate'){const text=next.overlays.find(s=>s.id===a.id);if(!text)throw new Error('Text not found');next.overlays.push({...text,id:a.newId})}
 if(a.type==='music-select')next.music=a.assetId?{assetId:a.assetId,volume:.2,rightsConfirmed:a.rightsConfirmed}:null;
 if(a.type==='music-volume'){if(!next.music)throw new Error('Music not found');next.music.volume=a.volume}
 return next;
}

// Session controls are separate from content revisions, but exposed to the same
// reviewed assistant workflow. They never submit renders or spend by themselves.
export const editorSessionActionSchema=z.discriminatedUnion('type',[
 z.object({type:z.literal('save')}),z.object({type:z.literal('export')}),
 z.object({type:z.literal('workspace'),mode:z.enum(['edit','materials'])}),z.object({type:z.literal('library-search'),query:z.string().max(200)}),
 z.object({type:z.literal('seek'),time:z.number().min(0).max(600)}),
 z.object({type:z.literal('play')}),z.object({type:z.literal('pause')}),
 z.object({type:z.literal('select'),target:z.enum(['clip','text','audio','music']),id:z.string().optional()}),
 z.object({type:z.literal('zoom'),value:z.number().min(1).max(8)}),
 z.object({type:z.literal('snap'),enabled:z.boolean()}),
 z.object({type:z.literal('undo')}),z.object({type:z.literal('redo')})
]);
export type EditorSessionAction=z.infer<typeof editorSessionActionSchema>;
