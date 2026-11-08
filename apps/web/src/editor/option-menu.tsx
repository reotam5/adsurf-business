import { Children, isValidElement, useState, type ReactNode, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import * as Select from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
export function OptionMenu({value,onChange,children,title,className="",style,disabled,hideFieldLabel=false}:{value:string;onChange:(e:{target:{value:string}})=>void;children:ReactNode;title?:string;className?:string;style?:CSSProperties;disabled?:boolean;hideFieldLabel?:boolean}){
  const { t } = useTranslation();
  const options=Children.toArray(children).filter(isValidElement).map(e=>e.props as {value:string|number;children:ReactNode;disabled?:boolean});
  const selected=options.find(o=>String(o.value)===value);
  // Shared menu veil (FOC2): Radix Select.Portal is asChild and slots onto its single
  // child, so the veil CANNOT live inside the Portal. Track open state and portal the
  // veil separately; Radix keeps full keyboard/dismissal semantics on the menu itself.
  const [open,setOpen]=useState(false);
 return <>{open&&createPortal(<div className="popup-veil popup-veil--menu" aria-hidden="true" />,document.body)}<Select.Root open={open} onOpenChange={setOpen} value={value===""?"__empty__":value} onValueChange={v=>onChange({target:{value:v==="__empty__"?"":v}})} disabled={disabled}><Select.Trigger className={`option-trigger nodrag ${className}`} aria-label={title ?? t("選択")} title={title} style={style}><Select.Value>{title&&!hideFieldLabel&&title!==t("モデル")&&<small className="option-field-label">{title} </small>}{selected?.children ?? t("選択してください")}</Select.Value><Select.Icon><ChevronDown size={12}/></Select.Icon></Select.Trigger><Select.Portal><Select.Content className="option-menu nodrag nopan nowheel" style={{minWidth:"max(220px, var(--radix-select-trigger-width))"}} onKeyDown={e=>{e.stopPropagation();}} position="popper" sideOffset={5} collisionPadding={12}><Select.ScrollUpButton>⌃</Select.ScrollUpButton><Select.Viewport>{options.map(o=><Select.Item className="option-item" value={String(o.value)===""?"__empty__":String(o.value)} key={String(o.value)} disabled={o.disabled}><Select.ItemText>{o.children}</Select.ItemText><Select.ItemIndicator><Check size={12}/></Select.ItemIndicator></Select.Item>)}</Select.Viewport><Select.ScrollDownButton>⌄</Select.ScrollDownButton></Select.Content></Select.Portal></Select.Root></>;
}
