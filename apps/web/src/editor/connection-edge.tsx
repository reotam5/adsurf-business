import { useState, useEffect } from "react";
import { BaseEdge, EdgeLabelRenderer, getBezierPath, useStore, useViewport, type EdgeProps } from "@xyflow/react";
import { Trash2 } from "lucide-react";
import { roleLabel } from "./model-ports";
import { nodeCallbacks } from "./nodes";

// Each selected or keyboard-focused wire owns its exact delete action.
export function ConnectionEdge(props:EdgeProps){
 const[path,x,y]=getBezierPath(props);
 const [focused,setFocused]=useState(false);
 const edges=useStore(s=>s.edges);
 const {zoom,x:viewportX,y:viewportY}=useViewport();
 const nodeLookup=useStore(s=>s.nodeLookup);
 const height=useStore(s=>s.height);
 const width=useStore(s=>s.width);
 useEffect(()=>{
  const owns=(target:Element|null)=>target?.closest('.edge-control')?.getAttribute('data-edge-id')===props.id||target?.closest('.react-flow__edge')?.getAttribute('data-id')===props.id;
  const focus=(e:FocusEvent)=>setFocused(owns(e.target as Element));
  const blur=(e:FocusEvent)=>setFocused(owns(e.relatedTarget as Element|null));
  const pointer=(e:PointerEvent)=>{if(!owns(e.target as Element))setFocused(false)};
  document.addEventListener('focusin',focus);document.addEventListener('focusout',blur);document.addEventListener('pointerdown',pointer);
  return()=>{document.removeEventListener('focusin',focus);document.removeEventListener('focusout',blur);document.removeEventListener('pointerdown',pointer)};
 },[props.id]);
 // Anchor the action on this wire, never relocate it into remote empty canvas.
 const multipleSelected=edges.filter(e=>e.selected).length>1;
 const points=path.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi)?.map(Number)??[];
 const at=(t:number)=>{const u=1-t;return {x:u*u*u*points[0]+3*u*u*t*points[2]+3*u*t*t*points[4]+t*t*t*points[6],y:u*u*u*points[1]+3*u*u*t*points[3]+3*u*t*t*points[5]+t*t*t*points[7]}};
 const visiblePoint=points.length===8?Array.from({length:41},(_,i)=>at(i/40)).filter(p=>{const px=p.x*zoom+viewportX,py=p.y*zoom+viewportY;return px>=24&&px<=width-24&&py>=76&&py<=height-90}).sort((a,b)=>Math.hypot(a.x-x,a.y-y)-Math.hypot(b.x-x,b.y-y))[0]:{x,y};
 const boundedX=visiblePoint?.x??x, boundedY=visiblePoint?.y??y;
 const sx=props.sourceX*zoom+viewportX,sy=props.sourceY*zoom+viewportY,tx=props.targetX*zoom+viewportX,ty=props.targetY*zoom+viewportY;
 const outside=(Math.max(sx,tx)<-100||Math.min(sx,tx)>width+100||Math.max(sy,ty)<-100||Math.min(sy,ty)>height+100);
 const showControl=!!visiblePoint&&!outside&&(focused||(!multipleSelected&&props.selected));
 const remove=(id:string)=>{nodeCallbacks.onDeleteConnection(id);requestAnimationFrame(()=>{const target=document.querySelector<HTMLElement>(`[data-id="${CSS.escape(props.target)}"]`);const el=target?.querySelector<HTMLElement>(".input-list-btn,button,textarea,input")??target??document.querySelector<HTMLElement>(".react-flow__pane");if(el){if(!el.hasAttribute("tabindex")&&!el.matches("button,input,textarea"))el.tabIndex=-1;el.focus();}});};
 const description=(e:{id?:string;source?:string;target?:string;targetHandle?:string|null;data?:Record<string,unknown>})=>String(e.data?.description??`${nodeLookup.get(e.source??"")?.data.label??e.source??"接続元"}から${nodeLookup.get(e.target??"")?.data.label??e.target??"接続先"}への接続`);
 const accessibleLabel=`${props.data?.invalid?'未対応の接続・要確認 / ':''}${description(props)} / ${roleLabel(props.targetHandleId??'').replace(/^[a-zA-Z_][a-zA-Z0-9_-]*$/, '入力')||'用途未設定'}を削除`;
 return <><BaseEdge path={path} markerEnd={props.markerEnd} interactionWidth={28} style={props.style}/>{showControl&&<EdgeLabelRenderer><div data-edge-id={props.id} className="edge-control nodrag nopan nowheel" style={{position:'absolute',pointerEvents:'all',zIndex:5,transform:`translate(-50%,-50%) translate(${boundedX}px,${boundedY}px) scale(${1/zoom})`,transformOrigin:'center'}} onKeyDown={e=>e.stopPropagation()}><button className="edge-delete-icon" aria-label={accessibleLabel} title={accessibleLabel} onClick={e=>{e.stopPropagation();remove(props.id)}}><Trash2 size={16}/></button></div></EdgeLabelRenderer>}</>;
}
export const connectionEdgeTypes={connection:ConnectionEdge};
