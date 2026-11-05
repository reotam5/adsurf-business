import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import "./empty-image-input-menu.css";

/** Empty image-only input action, based on the inspected Flows input-add menu.
 * Eligibility and mutation stay with the editor. This component never creates
 * nodes, changes connections, chooses models, uploads, quotes, or runs providers.
 * Connected-input management and advanced settings are deliberately out of scope.
 */
export function EmptyImageInputMenu({ anchorElement, open, onOpenChange, canGenerate,
  canUpload, onGenerate, onUpload, onCloseAutoFocus, onUnavailable, feedback }: {
  anchorElement: HTMLElement;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canGenerate: boolean;
  canUpload: boolean;
  onGenerate: () => boolean;
  onUnavailable: () => void;
  feedback?: string | null;
  onUpload: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const [anchorRect,setAnchorRect]=useState(()=>anchorElement.getBoundingClientRect());
  const closeRef=useRef(onOpenChange);closeRef.current=onOpenChange;
  // Follow the real port during delayed ReactFlow pan/focus and viewport changes.
  // Portal coordinates must stay in the same client coordinate space as the port.
  useLayoutEffect(()=>{
    if(!open)return;
    let frame=0,active=true;
    const measure=()=>{
      if(!active)return;
      if(!anchorElement.isConnected){closeRef.current(false);return;}
      const next=anchorElement.getBoundingClientRect();
      if(!Number.isFinite(next.left)||!Number.isFinite(next.top)||next.width<=0||next.height<=0){closeRef.current(false);return;}
      setAnchorRect(old=>old.left===next.left&&old.top===next.top&&old.width===next.width&&old.height===next.height?old:next);
      frame=requestAnimationFrame(measure);
    };
    measure();
    return()=>{active=false;cancelAnimationFrame(frame)};
  },[open,anchorElement]);
  useEffect(()=>{if(open&&!canGenerate&&!canUpload)onUnavailable()},[open,canGenerate,canUpload]);
  return <DropdownMenu.Root open={open} onOpenChange={onOpenChange}>
    {createPortal(<DropdownMenu.Trigger asChild><span aria-hidden="true" style={{position:"fixed",pointerEvents:"none",left:anchorRect.left,top:anchorRect.top,width:anchorRect.width,height:anchorRect.height}}/></DropdownMenu.Trigger>,document.body)}
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="empty-image-input-menu nodrag nopan nowheel"
        side="left" align="start" sideOffset={10} collisionPadding={12} updatePositionStrategy="always"
        onCloseAutoFocus={onCloseAutoFocus}
        onPointerDown={event => event.stopPropagation()}
        onKeyDown={event => event.stopPropagation()}>
        <DropdownMenu.Label className="empty-image-input-menu-title">ノードを追加</DropdownMenu.Label>
        <DropdownMenu.Item disabled={!canGenerate} className="empty-image-input-menu-item"
          onSelect={event=>{if(!onGenerate())event.preventDefault()}}>画像生成</DropdownMenu.Item>
        <DropdownMenu.Item disabled={!canUpload} className="empty-image-input-menu-item"
          onSelect={onUpload}>画像をアップロード</DropdownMenu.Item>
        {feedback&&<div role="status" style={{maxWidth:240,padding:"6px 8px",fontSize:11,color:"var(--muted)"}}>{feedback}</div>}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}
