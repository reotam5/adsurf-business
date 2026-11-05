import { useRef, useState, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-dropdown-menu";
import { Image, Film, AudioLines, Type, FileQuestion, X } from "lucide-react";
import type { ReferenceInput, ReferenceMention, ReferenceSelection } from "./reference-contract";
import "./reference-inputs.css";
export type { ReferenceInput, ReferenceMention, ReferenceSelection } from "./reference-contract";
const identity=(r:ReferenceInput):ReferenceSelection=>({edgeId:r.edgeId,sourceId:r.sourceId,role:r.role});
const name=(r:ReferenceInput)=>r.filename||r.label;
const Icon=({type}:{type:ReferenceInput["mediaType"]})=>{const I=type==="image"?Image:type==="video"?Film:type==="audio"?AudioLines:type==="text"?Type:FileQuestion;return <I size={13}/>;};
function Thumbnail({item}:{item:ReferenceInput}){
 const [failed,setFailed]=useState(false);
 // Only authoritative image/video kinds can render their URL. Never infer from suffixes.
 return item.url&&!failed&&item.mediaType==="image"?<img src={item.url} alt="" onError={()=>setFailed(true)}/>:item.url&&!failed&&item.mediaType==="video"?<video src={item.url} muted playsInline preload="metadata" onError={()=>setFailed(true)}/>:<Icon type={item.mediaType}/>;
}
/** Place inside the media frame, immediately above prompt. Input order is semantic. */
export function ReferenceInputs({items,onSelect,onRemove,disabled=false}:{items:readonly ReferenceInput[];onSelect?:(value:ReferenceSelection)=>void;onRemove?:(edgeId:string)=>void;disabled?:boolean}){
 if(!items.length)return null;
 return <div className="reference-inputs nodrag nopan nowheel" role="list" aria-label="参照ファイル">{items.map(r=><div role="listitem" key={r.edgeId}><Popover.Root><Popover.Trigger className={`reference-tile${r.stale?" is-stale":""}${!r.valid?" is-invalid":""}`} disabled={disabled} onKeyDown={e=>{if(["Backspace","Delete","Enter"," "].includes(e.key))e.stopPropagation();if(e.key==="Backspace"||e.key==="Delete")e.preventDefault();}} aria-label={`${name(r)}${r.stale?"、更新が必要":!r.valid?"、接続を確認":""}`} title={`${name(r)}${r.stale?"・更新が必要":!r.valid?"・接続を確認":""}`}><Thumbnail key={`${r.sourceId}:${r.url}`} item={r}/>{(r.stale||!r.valid)&&<span className="reference-attention" aria-hidden="true">!</span>}</Popover.Trigger><Popover.Portal><Popover.Content className="reference-menu nodrag nopan nowheel" sideOffset={6} collisionPadding={12} onKeyDown={e=>e.stopPropagation()}><Popover.Label>{name(r)}</Popover.Label>{(r.stale||!r.valid)&&<p role="status">{r.stale?"このプレビューは以前の出力です。先に接続元を更新してください。":"この接続を確認してください。"}</p>}{onSelect&&<Popover.Item disabled={r.stale||!r.valid} onSelect={()=>{if(!r.stale&&r.valid)onSelect(identity(r));}}>{r.stale||!r.valid?"更新後にプロンプトで参照できます":"プロンプトで参照"}</Popover.Item>}{onRemove&&<Popover.Item onSelect={()=>onRemove(r.edgeId)}><X size={12}/>参照を外す</Popover.Item>}</Popover.Content></Popover.Portal></Popover.Root></div>)}</div>;
}
/** Reject missing, overlapping, mismatched or unbound ranges. Never match by filename. */
export function boundMentions(value:string,mentions:readonly ReferenceMention[],items:readonly ReferenceInput[]):ReferenceMention[]{
 let end=0;const result:ReferenceMention[]=[];
 for(const m of [...mentions].sort((a,b)=>a.start-b.start)){
  if(!Number.isInteger(m.start)||!Number.isInteger(m.end)||m.start<end||m.end<=m.start||m.end>value.length||value.slice(m.start,m.end)!==m.text||!items.some(r=>r.edgeId===m.edgeId&&r.sourceId===m.sourceId&&r.role===m.role))continue;
  result.push(m);end=m.end;
 }return result;
}
export function ReferenceMentionText({value,mentions,items}:{value:string;mentions:readonly ReferenceMention[];items:readonly ReferenceInput[]}){
 const pieces:ReactNode[]=[];let cursor=0;
 for(const m of [...mentions].sort((a,b)=>a.start-b.start)){
  if(!Number.isInteger(m.start)||!Number.isInteger(m.end)||m.start<cursor||m.end<=m.start||m.end>value.length||value.slice(m.start,m.end)!==m.text)continue;
  pieces.push(value.slice(cursor,m.start));const item=items.find(r=>r.edgeId===m.edgeId&&r.sourceId===m.sourceId&&r.role===m.role);
  pieces.push(<mark key={`${m.edgeId}:${m.start}`} title={!item?"参照の接続がありません。選び直してください。":undefined} className={`reference-mention${!item||item.stale||!item.valid?" is-unavailable":""}`}>{m.text}</mark>);cursor=m.end;
 }
 pieces.push(value.slice(cursor));return <>{pieces}</>;
}
/** Exact plain-string edit remains caller-owned. Selection emits identity + range only. */
export function ReferencePrompt({value,onChange,items,mentions=[],onMentionSelect,placeholder="画像について説明してください…",disabled=false,label="プロンプト"}:{value:string;onChange:(value:string)=>void;items:readonly ReferenceInput[];mentions?:readonly ReferenceMention[];onMentionSelect?:(selection:ReferenceSelection,range:{start:number;end:number})=>void;placeholder?:string;disabled?:boolean;label?:string}){
 const input=useRef<HTMLTextAreaElement>(null),paint=useRef<HTMLDivElement>(null);
 const [query,setQuery]=useState<{start:number;end:number;text:string}|null>(null);
 const [active,setActive]=useState(0);
 const candidates=query?items.filter(r=>name(r).toLocaleLowerCase().includes(query.text.toLocaleLowerCase())):[];
 const choose=(r:ReferenceInput)=>{if(!query||r.stale||!r.valid)return;onMentionSelect?.(identity(r),{start:query.start,end:query.end});setQuery(null);input.current?.focus();};
 return <div className="reference-prompt nodrag nopan nowheel"><div ref={paint} className={`reference-prompt-paint${!value?" is-placeholder":""}`} aria-hidden="true"><ReferenceMentionText value={value||placeholder} mentions={value?mentions:[]} items={items}/>{"\n"}</div><textarea ref={input} aria-label={label} value={value} placeholder={placeholder} disabled={disabled} spellCheck={false} onScroll={e=>{if(paint.current){paint.current.scrollTop=e.currentTarget.scrollTop;paint.current.scrollLeft=e.currentTarget.scrollLeft;}}} onChange={e=>{const next=e.target.value,caret=e.target.selectionStart;onChange(next);const m=next.slice(0,caret).match(/(?:^|\s)@([^@\s]*)$/);setQuery(onMentionSelect&&m?{start:caret-m[1].length-1,end:caret,text:m[1]}:null);setActive(0);}} onKeyDown={e=>{e.stopPropagation();if(e.nativeEvent.isComposing||!query)return;if(e.key==="Escape"){setQuery(null);e.preventDefault();}if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();const direction=e.key==="ArrowDown"?1:-1;setActive(a=>{for(let next=a+direction;next>=0&&next<candidates.length;next+=direction)if(!candidates[next].stale&&candidates[next].valid)return next;return a;});}if(e.key==="Enter"){e.preventDefault();const current=candidates[active];const eligible=current&&!current.stale&&current.valid?current:candidates.find(r=>!r.stale&&r.valid);if(eligible)choose(eligible);}}}/>{query&&<div className="reference-suggestions" role="group" aria-label="参照を選択">{candidates.map((r,i)=><button key={r.edgeId} className={i===active?"active":""} disabled={r.stale||!r.valid} aria-label={`${name(r)}${r.stale||!r.valid?"、更新後に参照できます":""}`} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(r)}><span className="reference-suggestion-thumb"><Thumbnail item={r}/></span>{name(r)}{(r.stale||!r.valid)&&<small>更新が必要</small>}</button>)}{!candidates.length&&<span>一致する参照がありません</span>}<button className="reference-suggestions-close" onClick={()=>{setQuery(null);input.current?.focus();}}>閉じる</button></div>}</div>;
}
