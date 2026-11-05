import { useState } from "react";
import { BaseEdge, EdgeLabelRenderer, getBezierPath, useStore, useViewport, type EdgeProps } from "@xyflow/react";
import { X, ChevronDown } from "lucide-react";
import { nodeCallbacks } from "./nodes";
import { roleLabel } from "./model-ports";

// Parallel wires share one chooser. Individual delete targets cannot overlap.
export function ConnectionEdge(props:EdgeProps){
 const[path,x,y]=getBezierPath(props);
 const [open,setOpen]=useState(false);
 const edges=useStore(s=>s.edges);
 const {zoom,x:viewportX}=useViewport();
 const width=useStore(s=>s.width);
 const parallel=edges.filter(e=>e.source===props.source&&e.target===props.target).sort((a,b)=>a.id.localeCompare(b.id));
 const margin=parallel.length>1?140:70;
 const screenX=x*zoom+viewportX;
 const boundedX=x+(Math.min(Math.max(margin,screenX),Math.max(margin,width-margin))-screenX)/zoom;
 const compactRole=roleLabel(props.targetHandleId??"").replace(/^[a-zA-Z_][a-zA-Z0-9_-]*$/, "入力")||"入力";
 const leader=parallel[0]?.id===props.id;
 const remove=(id:string)=>{nodeCallbacks.onDeleteConnection(id);setOpen(false);requestAnimationFrame(()=>document.querySelector<HTMLElement>(`[data-id="${CSS.escape(props.target)}"] .input-list-btn`)?.focus());};
 const description=(e:{data?:Record<string,unknown>})=>String(e.data?.description??"接続");
 return <><BaseEdge path={path} markerEnd={props.markerEnd} style={props.style}/>{leader&&<EdgeLabelRenderer><div className="edge-control nodrag nopan nowheel" style={{position:"absolute",pointerEvents:"all",zIndex:open?1000:5,transform:`translate(-50%,-50%) translate(${boundedX}px,${y}px) scale(${1/zoom})`,transformOrigin:"center"}} onKeyDown={e=>{e.stopPropagation();if(e.key==="Escape"){setOpen(false);e.currentTarget.querySelector<HTMLButtonElement>(".edge-group-trigger")?.focus();}}}>
 {parallel.length>1?<><button className="edge-group-trigger" aria-expanded={open} aria-label={`${parallel.length}本の接続を確認して削除`} onClick={e=>{e.stopPropagation();const root=e.currentTarget.parentElement;setOpen(v=>!v);requestAnimationFrame(()=>root?.querySelector<HTMLButtonElement>(".edge-role-delete")?.focus())}}>接続 {parallel.length}<ChevronDown size={12}/></button>{open&&<div className="edge-group-menu" role="group" aria-label="削除する接続を選択">{parallel.map(e=><button key={e.id} className="edge-role-delete" aria-label={`${description(e)}を削除`} onClick={ev=>{ev.stopPropagation();remove(e.id)}}><span>{description(e)}</span><X size={14}/></button>)}<button className="edge-group-close" onClick={()=>setOpen(false)}>閉じる</button></div>}</>:<button className="edge-single-delete" aria-label={`${description(props)}を削除`} title={`${description(props)}を削除`} onClick={e=>{e.stopPropagation();remove(props.id)}}><span>{compactRole}</span><X size={14}/></button>}
 </div></EdgeLabelRenderer>}</>;
}
export const connectionEdgeTypes={connection:ConnectionEdge};
