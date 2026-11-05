import type { ModelInfo, WireType } from "../api";
export type ConnectionChoice = { key:string; kind:string; modelId:string; role:string; wire:WireType; label:string };
// A menu selection resolves the model AND role. Never let catalog order choose a binding.
export function connectionChoices(wire:WireType,models:ModelInfo[]):ConnectionChoice[]{

 const kinds=wire==="text"?["video","image","voice","sfx"]:wire==="image"?["image","video"]:["preview"];
 return kinds.flatMap(kind=>models.filter(m=>m.kind===kind&&m.executable!==false).flatMap(m=>{
  const inputs=m.capabilities?.inputs??[];
  const matching=inputs.filter(r=>r.enabled!==false&&r.accepts.includes(wire));
  const roles=wire==="image"&&kind==="video"?matching:matching.length===1?matching:[];
  return roles.flatMap(role=>{
  // This new node has only the proposed incoming edge. Other required inputs
  // must not be hidden behind an apparently ready create-and-connect action.
  if(inputs.some(r=>r.enabled!==false&&r.role!==role.role&&(r.required||r.min>0))||role.min>1||role.max===0)return [];
  if(wire==="image"&&kind==="image"&&role.role!=="reference_images")return [];
  if(m.id==="bytedance/seedance-2-5"&&role.role==="last_frame")return []; // This model requires a first frame; a new node has none.
  const title=kind==="preview"?"合成プレビュー":wire==="image"?(kind==="image"?"画像を編集":({first_frame:"動画生成（開始画像）",reference_images:"動画生成（参照画像）"}[role.role]??`動画生成（${role.role}）`)):({video:"動画生成",image:"画像生成",voice:"音声生成",sfx:"効果音"}[kind]??kind);
  return [{key:`${m.id}:${role.role}:${wire}`,kind,modelId:m.id,role:role.role,wire,label:`${title} · ${m.label}`}];
  });
 }));
}
export function connectionEndPoint(event:MouseEvent|TouchEvent):{x:number;y:number}|null{
 if(event.type==="touchcancel"||event.type==="pointercancel")return null;
 const touch="changedTouches" in event?event.changedTouches[0]:null;
 const x=touch?.clientX??("clientX" in event?event.clientX:NaN),y=touch?.clientY??("clientY" in event?event.clientY:NaN);
 return Number.isFinite(x)&&Number.isFinite(y)?{x,y}:null;
}

// Reverse creation is driven by the exact input's accepted type, not its color.
export function inputConnectionChoices(wire:WireType,models:ModelInfo[]):ConnectionChoice[]{
 if(wire==="text")return [{key:"input:plain-text",kind:"text",modelId:"",role:"",wire:"text",label:"テキスト"}];
 const kinds=wire==="audio"?["voice","sfx"]:wire==="image"?["image"]:wire==="video"?["video"]:[];
 return kinds.flatMap(kind=>models.filter(m=>m.kind===kind&&m.executable!==false&&m.capabilities?.output.type===wire&&!(m.capabilities.inputs??[]).some(r=>r.enabled!==false&&(r.required||r.min>0))).map(m=>({key:`input:${m.id}:${wire}`,kind,modelId:m.id,role:"",wire,label:`${({image:"画像生成",video:"動画生成",voice:"音声生成",sfx:"効果音"}[kind]??kind)} · ${m.label}`})));
}
