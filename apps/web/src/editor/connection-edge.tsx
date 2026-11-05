import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { BaseEdge, EdgeLabelRenderer, getBezierPath, useStore, useViewport, type EdgeProps } from "@xyflow/react";
import { X, ChevronDown } from "lucide-react";
import { roleLabel } from "./model-ports";
import { nodeCallbacks } from "./nodes";

let placementCache:{edges:unknown;nodes:unknown;transform:unknown;width:number;height:number;points:Map<string,{x:number;y:number}>}|undefined;
// Parallel wires share one chooser. Individual delete targets cannot overlap.
export function ConnectionEdge(props:EdgeProps){
 const[path,x,y]=getBezierPath(props);
 const [open,setOpen]=useState(false);
 const [focused,setFocused]=useState(false);

 const trigger=useRef<HTMLButtonElement>(null);
 const close=()=>{setOpen(false);requestAnimationFrame(()=>trigger.current?.focus());};
 useEffect(()=>{if(!open)return;const dismiss=(e:PointerEvent)=>{if(!(e.target as Element).closest(".edge-control"))setOpen(false)};document.addEventListener("pointerdown",dismiss);return()=>document.removeEventListener("pointerdown",dismiss)},[open]);
 const [menuAt,setMenuAt]=useState({x:0,y:0});
 const edges=useStore(s=>s.edges);
 const nodes=useStore(s=>s.nodes);
 const transform=useStore(s=>s.transform);
 const {zoom,x:viewportX,y:viewportY}=useViewport();
 const nodeLookup=useStore(s=>s.nodeLookup);
 const height=useStore(s=>s.height);
 const width=useStore(s=>s.width);
 const parallel=edges.filter(e=>e.source===props.source&&e.target===props.target).sort((a,b)=>a.id.localeCompare(b.id));
 const parallelIds=parallel.map(e=>e.id).join("\n");
 useEffect(()=>{const focus=(e:FocusEvent)=>{if((e.target as Element)?.closest?.(".edge-control"))return;const id=(e.target as Element)?.closest?.(".react-flow__edge")?.getAttribute("data-id");setFocused(!!id&&parallelIds.split("\n").includes(id))};document.addEventListener("focusin",focus);return()=>document.removeEventListener("focusin",focus)},[parallelIds]);
 // Place compact touch targets in free canvas, never on top of node media.
 const cacheValid=placementCache?.edges===edges&&placementCache?.nodes===nodes&&placementCache?.transform===transform&&placementCache?.width===width&&placementCache?.height===height;
 let chosen:Map<string,{x:number;y:number}>;
 if(cacheValid){chosen=placementCache!.points;}else{
 const rects=[...nodeLookup.values()].map(n=>({x:n.internals.positionAbsolute.x*zoom+viewportX,y:n.internals.positionAbsolute.y*zoom+viewportY,w:(n.measured.width??n.width??0)*zoom,h:(n.measured.height??n.height??0)*zoom}));
 chosen=new Map<string,{x:number;y:number}>();
 const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(v,Math.max(min,max)));
 for(const e of [...edges].sort((a,b)=>a.id.localeCompare(b.id))){
   if(edges.length>20&&!edges.some(other=>other.source===e.source&&other.target===e.target&&other.selected))continue;
   if(edges.some(other=>other.source===e.source&&other.target===e.target&&other.id.localeCompare(e.id)<0))continue;
   const src=nodeLookup.get(e.source),dst=nodeLookup.get(e.target);
   if(!src||!dst)continue;
   // Stable endpoint midpoint is shared by all edge instances.
   const sh=src.internals.handleBounds?.source?.find(h=>h.id===e.sourceHandle)??src.internals.handleBounds?.source?.[0];
   const th=dst.internals.handleBounds?.target?.find(h=>h.id===e.targetHandle)??dst.internals.handleBounds?.target?.[0];
   const sx=src.internals.positionAbsolute.x+(sh?sh.x+sh.width/2:(src.measured.width??0)),sy=src.internals.positionAbsolute.y+(sh?sh.y+sh.height/2:(src.measured.height??0)/2);
   const tx=dst.internals.positionAbsolute.x+(th?th.x+th.width/2:0),ty=dst.internals.positionAbsolute.y+(th?th.y+th.height/2:(dst.measured.height??0)/2);
   const mid={x:(sx+tx)/2*zoom+viewportX,y:(sy+ty)/2*zoom+viewportY};
   const candidates=[];
   for(const dy of [0,-48,48,-96,96,-144,144,-192,192])for(const dx of [0,-48,48,-96,96])candidates.push({x:clamp(mid.x+dx,48,width-48),y:clamp(mid.y+dy,76,height-90)});
   const cost=(p:{x:number;y:number})=>rects.reduce((v,r)=>v+(p.x+46>r.x-6&&p.x-46<r.x+r.w+6&&p.y+24>r.y-6&&p.y-24<r.y+r.h+6?10000:0),0)+[...chosen.values()].reduce((v,q)=>v+(Math.abs(p.x-q.x)<92&&Math.abs(p.y-q.y)<48?10000:0),0)+Math.hypot(p.x-mid.x,p.y-mid.y);
   candidates.sort((a,b)=>cost(a)-cost(b));chosen.set(e.id,candidates[0]);
 }
 placementCache={edges,nodes,transform,width,height,points:chosen};
 }
 const layoutSignature=nodes.map(n=>{const q=nodeLookup.get(n.id);return `${n.id}:${q?.internals.positionAbsolute.x},${q?.internals.positionAbsolute.y},${q?.measured.width},${q?.measured.height}`}).join(";");
 useEffect(()=>{if(!open)return;setOpen(false);requestAnimationFrame(()=>{const el=trigger.current??document.querySelector<HTMLElement>(`.react-flow__edge[data-id="${CSS.escape(props.id)}"]`)??document.querySelector<HTMLElement>(".react-flow__pane");if(el){if(!el.hasAttribute("tabindex"))el.tabIndex=-1;el.focus()}})},[transform,layoutSignature,width,height]);
 useEffect(()=>{const resize=()=>setOpen(false);window.addEventListener("resize",resize);return()=>window.removeEventListener("resize",resize)},[]);
 const point=chosen.get(parallel[0]?.id)??{x:x*zoom+viewportX,y:y*zoom+viewportY};
 const boundedX=(point.x-viewportX)/zoom,boundedY=(point.y-viewportY)/zoom;
 const leader=parallel[0]?.id===props.id;
 const sx=props.sourceX*zoom+viewportX,sy=props.sourceY*zoom+viewportY,tx=props.targetX*zoom+viewportX,ty=props.targetY*zoom+viewportY;
 const outside=(Math.max(sx,tx)<-100||Math.min(sx,tx)>width+100||Math.max(sy,ty)<-100||Math.min(sy,ty)>height+100);
 const showControl=!outside&&(focused||open||parallel.some(e=>e.selected));
 const remove=(id:string)=>{nodeCallbacks.onDeleteConnection(id);setOpen(false);requestAnimationFrame(()=>{const target=document.querySelector<HTMLElement>(`[data-id="${CSS.escape(props.target)}"]`);const el=target?.querySelector<HTMLElement>(".input-list-btn,button,textarea,input")??target??document.querySelector<HTMLElement>(".react-flow__pane");if(el){if(!el.hasAttribute("tabindex")&&!el.matches("button,input,textarea"))el.tabIndex=-1;el.focus();}});};
 const description=(e:{id?:string;source?:string;target?:string;targetHandle?:string|null;data?:Record<string,unknown>})=>String(e.data?.description??`${nodeLookup.get(e.source??"")?.data.label??e.source??"接続元"}から${nodeLookup.get(e.target??"")?.data.label??e.target??"接続先"}への接続`);
 const rowDescription=(e:typeof parallel[number],i:number)=>`${e.data?.invalid?"未対応の接続・要確認 / ":""}${description(e)} / ${roleLabel(e.targetHandle??"").replace(/^[a-zA-Z_][a-zA-Z0-9_-]*$/, "入力")||"用途未設定"} (${i+1})`;
 const menu=useRef<HTMLDivElement>(null);
 return <><BaseEdge path={path} markerEnd={props.markerEnd} interactionWidth={28} style={props.style}/>{leader&&showControl&&Math.hypot(boundedX-x,boundedY-y)>2&&<path d={`M ${x} ${y} L ${boundedX} ${boundedY}`} fill="none" stroke="var(--muted)" strokeWidth={1/zoom} strokeDasharray={`${3/zoom} ${3/zoom}`} pointerEvents="none"/>}{leader&&showControl&&<EdgeLabelRenderer><div className="edge-control nodrag nopan nowheel" style={{position:"absolute",pointerEvents:"all",zIndex:open?1000:5,transform:`translate(-50%,-50%) translate(${boundedX}px,${boundedY}px) scale(${1/zoom})`,transformOrigin:"center"}} onKeyDown={e=>{e.stopPropagation();if(e.key==="Escape"){setOpen(false);e.currentTarget.querySelector<HTMLButtonElement>(".edge-group-trigger")?.focus();}}}>
 <button ref={trigger} className="edge-group-trigger" aria-expanded={open} aria-label={`${description(props)}を確認${parallel.length>1?` (${parallel.length}本)`:""}`} onClick={e=>{e.stopPropagation();const r=e.currentTarget.getBoundingClientRect();setMenuAt({x:Math.max(140,Math.min(window.innerWidth-140,r.x+r.width/2)),y:Math.max(16,Math.min(window.innerHeight-380,r.bottom+6))});setOpen(v=>!v);requestAnimationFrame(()=>menu.current?.querySelector<HTMLButtonElement>(".edge-role-delete")?.focus())}} title={description(props)}><span>{description(props).includes("から")?description(props).split("から")[0]:roleLabel(props.targetHandleId??"").replace(/^[a-zA-Z_][a-zA-Z0-9_-]*$/, "接続")||"接続"}{parallel.length>1?` ${parallel.length}`:""}<ChevronDown size={10}/></span></button>{open&&createPortal(<div ref={menu} className="edge-control edge-group-menu nodrag nopan nowheel" style={{position:"fixed",left:menuAt.x,top:menuAt.y,zIndex:10001}} role="group" aria-label="接続を確認して削除" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node)&&!trigger.current?.contains(e.relatedTarget as Node))setOpen(false)}} onKeyDown={e=>{e.stopPropagation();if(e.key==="Escape")close()}}>{parallel.map((e,i)=><button key={e.id} className="edge-role-delete" aria-label={`${rowDescription(e,i)}を削除`} onClick={ev=>{ev.stopPropagation();remove(e.id)}}><span>{rowDescription(e,i)}</span><X size={14}/></button>)}<button className="edge-group-close" onClick={close}>閉じる</button></div>,document.body)}

 </div></EdgeLabelRenderer>}</>;
}
export const connectionEdgeTypes={connection:ConnectionEdge};
