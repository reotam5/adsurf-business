import type { ModelInfo, WireType } from "../api";
import type { Node } from "@xyflow/react";
import { capabilities } from "./model-ports";
export const COMPOSE_AUDIO_PORT="__compose_clips_audio";
export const COMPOSE_VIDEO_PORT="__compose_clips_video";
export function compositionIntent(handle:string|null|undefined):WireType|null{
 return handle===COMPOSE_AUDIO_PORT?"audio":handle===COMPOSE_VIDEO_PORT?"video":null;
}
export function resolveInputIntent(target:Node,handle:string,models:ModelInfo[]){
 const type=compositionIntent(handle),caps=capabilities(target,models);
 if(!type){const role=caps?.inputs.find(r=>r.role===handle);return role&&role.enabled!==false?{role:handle,accepts:role.accepts}:null;}
 if(target.data.kind!=="preview"||target.data.modelId!=="local/ffmpeg-compose")return null;
 const role=caps?.inputs.find(r=>r.role==="clips");
 return role&&role.enabled!==false&&role.accepts.includes(type)?{role:"clips",accepts:[type]}:null;
}
