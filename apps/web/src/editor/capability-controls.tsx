import {capabilityPresentationSchema} from "./capability-schema-view";
import { capabilityFieldIssueLabel, capabilityValueLabel, capabilityIssueNeedsAttention } from "./capability-messages";
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { CapabilityContext, CapabilityContract, CapabilityIssue, ContractSetting } from '../lib/capability-contract';
import { capabilityConditionState,resolveCapabilityMode } from '../lib/capability-contract';
import type { CapabilityChoice } from './capability-preview';
import { CapabilityField } from './capability-field';
import { OptionMenu } from './option-menu';
import { adoptCapabilityConfiguration, changeCapabilityInput, changeCapabilityMode, changeCapabilitySetting, hasExplicitCapabilityConfiguration } from './capability-configuration';
import './capability-controls.css';

type Props={contract:CapabilityContract;parameters:Record<string,unknown>|undefined;context:CapabilityContext;issues:CapabilityIssue[];choices:CapabilityChoice[];connectedRoles:string[];disabled?:boolean;expanded:boolean;reveal?:number;onChange:(parameters:Record<string,unknown>)=>void;onRequestReveal?:()=>void;onOverflowChange?:(overflow:boolean)=>void;onAttentionChange?:(attention:boolean)=>void;onDisconnectRole?:(role:string)=>void};
// Exact validator path is actionable; relationship paths remain group provenance.
const issuePaths=(issue:CapabilityIssue)=>issue.path?[issue.path]:[...(issue.paths??[])].filter(Boolean);
const issueGroups=(issue:CapabilityIssue)=>issuePaths(issue).flatMap(path=>{const match=/^\/?(settings|roles)[./]([^./]+)/.exec(path);return match?[`${match[1]}.${match[2]}`]:[];});
const capabilityLabel=(label:string)=>({
  'Aspect Ratio':'画像比率','Resolution':'解像度','Quality':'品質','Output Format':'出力形式','Background':'背景','Complexity':'描き込み','Moderation':'モデレーション','Output Compression':'出力の圧縮率','Size':'サイズ','Frame Count':'フレーム数','Frame Duration Ms':'フレームの長さ (ms)','Reference Images':'参照画像','Mask':'マスク','Markup':'マークアップ','Svg':'SVG'
} as Record<string,string>)[label]??label;
const shortSetting=(s:ContractSetting)=>{const schema=capabilityPresentationSchema(s.schema);return ['select','number','boolean'].includes(s.control??'')||(schema&&typeof schema==='object'&&('enum'in schema||'const'in schema||['number','integer','boolean'].includes(String(schema.type))));};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export function CapabilityControls({contract,parameters,context,issues,choices,connectedRoles,disabled,expanded,reveal,onChange,onOverflowChange,onAttentionChange,onDisconnectRole,onRequestReveal}:Props) {
  const {t}=useTranslation();
  const cl=(label:string)=>t(capabilityLabel(label));
  const root=useRef<HTMLDivElement>(null);
  const [openGroups,setOpenGroups]=useState<Set<string>>(new Set());
  const [attentionRequest,setAttentionRequest]=useState(0);
  const [undo,setUndo]=useState<Record<string,unknown>>();
  const [previousMode,setPreviousMode]=useState<string>();
  const explicit=hasExplicitCapabilityConfiguration(parameters);
  const damaged=explicit&&(!object(parameters?.capabilitySettings)||!object(parameters?.capabilityInputs));
  const settings=object(parameters?.capabilitySettings)?parameters.capabilitySettings:{};
  const inputs=object(parameters?.capabilityInputs)?parameters.capabilityInputs:{};
  const errors=issues.filter(capabilityIssueNeedsAttention);
  const attentionGroups=[...new Set(errors.flatMap(issueGroups))];
  const nextGroup=attentionGroups[0];
  const missingGroup=(path:string)=>errors.some(i=>(i.code==='required'||i.keyword==='required')&&i.path.replace(/^\//,'').replaceAll('/','.')===path);
  const nextLabel=nextGroup?.startsWith('settings.')?contract.settings.find(s=>`settings.${s.key}`===nextGroup)?.label:contract.roles.find(r=>`roles.${r.role}`===nextGroup)?.label;
  const activeSettings=contract.settings.filter(s=>capabilityConditionState(s.when,context,'preview')!=='no-match');
  const presentInactiveSettings=contract.settings.filter(s=>Object.hasOwn(settings,s.key)&&capabilityConditionState(s.when,context,'preview')==='no-match');
  const roleGroups=contract.roles.filter(r=>capabilityConditionState(r.when,context,'preview')!=='no-match'||Object.hasOwn(inputs,r.role));
  const hasOverflow=true;
  useEffect(()=>onOverflowChange?.(hasOverflow),[hasOverflow,onOverflowChange]);
  useEffect(()=>onAttentionChange?.(issues.some(issue=>issue.severity!=='unverified'&&!/^\/?prompt(?:[./]|$)/.test(issue.path))),[JSON.stringify(issues),onAttentionChange]);
  useEffect(()=>{
    if((!reveal&&!attentionRequest)||!errors.length)return;
    const first=errors.find(issue=>issueGroups(issue).length>0)??errors[0];
    const group=issueGroups(first)[0]??'summary';
    setOpenGroups(previous=>new Set([...previous,group]));
    const timer=setTimeout(()=>{
      const element=Array.from(root.current?.querySelectorAll<HTMLElement>('[data-capability-group]')??[]).find(e=>e.dataset.capabilityGroup===group)??root.current;
      if(!element)return;
      const details=element.closest<HTMLElement>('.anode[data-safe-scroll=true]')??element.closest<HTMLElement>('.capability-details')??root.current?.querySelector<HTMLElement>('.capability-details');
      if(details)details.scrollTop += element.getBoundingClientRect().top-details.getBoundingClientRect().top;
      // React Flow owns the camera. Focus without page/viewport jumps.
      const path=first.path.replace(/^\//,'').replaceAll('/','.');
      const field=Array.from(element.querySelectorAll<HTMLElement>('[data-capability-path]')).filter(e=>{const candidate=e.dataset.capabilityPath;return candidate&&(candidate===path||path.startsWith(`${candidate}.`));}).sort((a,b)=>(b.dataset.capabilityPath?.length??0)-(a.dataset.capabilityPath?.length??0))[0];
      const target=field?.querySelector<HTMLElement>('input:not(:disabled),textarea:not(:disabled),select:not(:disabled),button:not(:disabled)')??element.querySelector<HTMLElement>('input:not(:disabled),textarea:not(:disabled),select:not(:disabled),button:not(:disabled)')??element;
      target.focus({preventScroll:true});
    },0);
    return()=>clearTimeout(timer);
  },[reveal,attentionRequest]);
  const edit=(next:Record<string,unknown>)=>{if(!disabled)onChange(next);};
  const clear=(make:()=>Record<string,unknown>)=>{if(disabled)return;setUndo(parameters);edit(make());};
  const inputSummary=(value:unknown):string[]=>{if(Array.isArray(value))return value.flatMap(inputSummary);if(!object(value))return [];if(typeof value.$asset==='string')return [choices.find(c=>c.id===value.$asset)?.label??t('保存されたファイル')];if(object(value.$result)){const ref=value.$result;return [choices.find(c=>c.result?.runId===ref.runId&&c.result?.name===ref.name&&c.result?.index===ref.index)?.label??t('保存された登録済み結果')];}return Object.values(value).flatMap(inputSummary);};
  const groupIssues=(path:string)=>issues.filter(i=>issuePaths(i).some(raw=>{const p=raw.replace(/^\//,'').replaceAll('/','.');return p===path||p.startsWith(`${path}.`)||p.startsWith(`${path}/`);} ));
  const messages=(items:CapabilityIssue[],label?:string,path?:string)=>{
    // Display only: retain every actionable error and every distinct source path.
    const seen=new Set<string>();
    return <>{items.flatMap((i,index)=>{
      // AJV conditional wrappers repeat a concrete child diagnostic. Hide only
      // that display row, never the child, a lone wrapper, or the stored issue.
      const normalizedPath=i.path.replace(/^\//,'').replaceAll('/','.');
      if(i.code==='schema'&&i.keyword==='if'&&normalizedPath&&items.some(child=>
        child!==i&&child.code==='schema'&&!!child.keyword&&child.keyword!=='if'&&
        (child.severity==='unverified')===(i.severity==='unverified')&&
        child.path.replace(/^\//,'').replaceAll('/','.').startsWith(`${normalizedPath}.`)
      ))return [];
      const text=capabilityFieldIssueLabel(i,label,path,context,contract);
      if(i.severity==='unverified'){
        const normalized=[...new Set(issuePaths(i).map(p=>p.replace(/^\//,'').replaceAll('/','.')))].sort();
        const key=JSON.stringify([path??'summary',normalized,text]);
        if(seen.has(key))return [];seen.add(key);
      }
      return [<p key={`${i.code}:${index}`} className={i.severity==='unverified'?'capability-unverified':'capability-error'} role="status">{i.severity==='unverified'?(capabilityIssueNeedsAttention(i)?t('確認が必要: '):t('実行時に確認: ')):''}{text}</p>];
    })}</>;
  };
  const setting=(s:ContractSetting)=><div data-capability-key={s.key}><CapabilityField label={cl(s.label)} path={`settings.${s.key}`} schema={s.schema} value={settings[s.key]} onChange={value=>edit(changeCapabilitySetting(parameters,s.key,value))} choices={choices} disabled={disabled}/>{Object.hasOwn(settings,s.key)&&<button type="button" className="capability-clear" disabled={disabled} onClick={()=>clear(()=>changeCapabilitySetting(parameters,s.key,undefined))}>{t('この設定を消去')}</button>}{messages(groupIssues(`settings.${s.key}`),cl(s.label),`settings.${s.key}`)}</div>;
  const disclosure=(id:string,label:string,body:ReactNode,count?:ReactNode)=><section className="capability-disclosure" data-capability-group={id}><button type="button" className="capability-disclosure-toggle" aria-expanded={openGroups.has(id)} disabled={disabled} onClick={()=>setOpenGroups(previous=>{const next=new Set(previous);if(next.has(id))next.delete(id);else next.add(id);return next;})}><span>{openGroups.has(id)?'▾':'▸'} {label}</span>{count&&<small>{count}</small>}</button>{openGroups.has(id)&&<div className="capability-disclosure-content">{body}</div>}</section>;
  if(damaged)return <div className="capability-recovery" role="status"><p>{t('保存された新しい設定を読み込めませんでした。元の値は変更していません。')}</p><button type="button" disabled={disabled} onClick={()=>setUndo(parameters)}>{t('保存値の再設定を確認')}</button>{undo&&<><p>{t('新しい設定・入力を空にして入力し直します。元の保存値はそのまま残ります。')}</p><button type="button" disabled={disabled} onClick={()=>{edit({...parameters,capabilitySettings:{},capabilityInputs:{}});}}>{t('新しい設定・入力を空にする')}</button></>}</div>;
  if(!explicit)return expanded?<div className="capability-adopt"><button type="button" disabled={disabled} data-capability-adopt="true" onClick={()=>{const mode=contract.defaultMode??contract.modes[0]?.id;if(mode)edit(adoptCapabilityConfiguration(parameters,mode,contract));}}>{t('このモデルの追加設定を使う')}</button><small>{t('保存中の設定は変わりません。追加の入力や設定は個別に指定できます。必須の設定がある場合は、実行前に確認できます。')}</small></div>:null;
  const unknownMode=!!context.mode&&!contract.modes.some(m=>m.id===context.mode);
  const modes=unknownMode?contract.modes:contract.modes.filter(m=>resolveCapabilityMode(contract,context,"preview").candidates.includes(m.id));
  return <div ref={root} className="capability-controls nodrag nopan nowheel" data-capability-version="2">{nextLabel&&<button type="button" className="capability-next-step" disabled={disabled} onClick={()=>{onRequestReveal?.();setAttentionRequest(v=>v+1);}}>{missingGroup(nextGroup)&&nextGroup.startsWith('roles.')?t('{{label}}を追加 →',{label:cl(nextLabel)}):attentionGroups.length>1?t('確認が必要: {{label}} ほか{{count}}件',{label:cl(nextLabel),count:attentionGroups.length-1}):t('確認が必要: {{label}}',{label:cl(nextLabel)})}</button>}{expanded&&<div className="capability-details"><div className="capability-compact">{(unknownMode||modes.length>1)&&<span data-capability-mode="true"><OptionMenu title={t('モード')} fieldLabel={t('モード')} value={context.mode} disabled={disabled} onChange={e=>{setPreviousMode(context.mode);edit(changeCapabilityMode(parameters,e.target.value,contract));}}>{unknownMode&&<option value={context.mode} disabled>{t("保存されたモードは使えません。選び直してください。")}</option>}{modes.map(m=><option key={m.id} value={m.id} disabled={capabilityConditionState(m.when,context,'preview')==='no-match'}>{t(m.label)}</option>)}</OptionMenu></span>}</div>{undo&&<button type="button" disabled={disabled} className="capability-undo" onClick={()=>{edit(undo);setUndo(undefined);}}>{t('消去を元に戻す')}</button>}{[...activeSettings.map(s=>({id:`settings.${s.key}`,type:'setting',populated:Object.hasOwn(settings,s.key),optional:s.priority==='advanced'&&!s.required,element:<section className={`capability-basic-setting ${shortSetting(s)?'':'capability-wide'}`} key={s.key} data-capability-group={`settings.${s.key}`}>{setting(s)}</section>})),...roleGroups.map(r=>{const active=capabilityConditionState(r.when,context,'preview')!=='no-match';const restoreMode=previousMode&&contract.modes.find(m=>m.id===previousMode&&capabilityConditionState(m.when,{...context,mode:previousMode},'preview')==='match'&&capabilityConditionState(r.when,{...context,mode:previousMode},'preview')==='match');const count=Array.isArray(inputs[r.role])?(inputs[r.role] as unknown[]).length:0;const max=object(r.schema)&&typeof r.schema.maxItems==='number'?r.schema.maxItems:undefined;return {id:`roles.${r.role}`,type:'role',populated:count>0||connectedRoles.includes(r.role),optional:!r.required,element:<div key={r.role} data-capability-role={r.role}>{disclosure(`roles.${r.role}`,cl(r.label),<>{!active&&<><p>{inputSummary(inputs[r.role]).join(" / ") || t("保存された入力")}</p>{restoreMode&&<button type="button" className="capability-undo" disabled={disabled} onClick={()=>edit(changeCapabilityMode(parameters,restoreMode.id,contract))}>{t('{{label}}モードに戻す',{label:t(restoreMode.label)})}</button>}</>}{active&&<CapabilityField label={cl(r.label)} path={`roles.${r.role}`} schema={r.schema} value={inputs[r.role]} choices={choices} references={r.presentation?.references} disabled={disabled||!active} onChange={value=>edit(changeCapabilityInput(parameters,r.role,Array.isArray(value)?value:undefined))}/>} {Object.hasOwn(inputs,r.role)&&<button type="button" className="capability-clear" disabled={disabled} onClick={()=>clear(()=>changeCapabilityInput(parameters,r.role,undefined))}>{t('{{label}}の入力を削除',{label:cl(r.label)})}</button>}{messages(groupIssues(`roles.${r.role}`),cl(r.label),`roles.${r.role}`)}</>,<>{(r.required||missingGroup(`roles.${r.role}`))&&<span className="capability-required-badge">{t('必須')}</span>}<span>{t('{{count}}件',{count:`${count+((context.roles[r.role]?.length??0)>count?context.roles[r.role].length-count:0)}${max===undefined?'':` / ${max}`}`})}</span></>)}</div>};})].sort((a,b)=>{const rank=(g:typeof a)=>attentionGroups.includes(g.id)?attentionGroups.indexOf(g.id):attentionGroups.length+(g.type==='role'&&g.populated?0:g.type==='setting'?1:2);return rank(a)-rank(b);}).reduce<ReactNode[]>((result,g,index,all)=>{const advanced=(item:typeof g)=>item.optional&&!item.populated&&!attentionGroups.includes(item.id);if(!advanced(g))result.push(g.element);if(index===all.length-1){const optional=all.filter(advanced);if(optional.length)result.push(<div className="capability-advanced" key="advanced">{disclosure('advanced',t('詳細設定'),optional.map(item=>item.element),t('{{count}}項目',{count:optional.length}))}</div>);}return result;},[])}{presentInactiveSettings.map(s=><div className="capability-recovery" key={s.key} data-capability-group={`settings.${s.key}`}><b>{cl(s.label)}</b><code>{capabilityValueLabel(settings[s.key])}</code><p>{s.inactivePolicy==='retain'?t('このモードでは使いません。保存値は保持され、送信されません。'):t('このモードでは利用できません。対応するモードへ戻すか、設定を消去してください。')}</p><button type="button" disabled={disabled} onClick={()=>clear(()=>changeCapabilitySetting(parameters,s.key,undefined))}>{t('この設定を消去')}</button>{messages(groupIssues(`settings.${s.key}`),cl(s.label),`settings.${s.key}`)}</div>)}{contract.roles.filter(r=>connectedRoles.includes(r.role)&&capabilityConditionState(r.when,context,'preview')==='no-match').map(r=><div className="capability-recovery" key={`edge:${r.role}`} data-capability-group={`roles.${r.role}`}><b>{t('{{label}} · 接続された入力',{label:cl(r.label)})}</b><p>{t('このモードでは利用できません。モードを戻すか、接続を解除してください。保存設定の消去だけでは接続は解除されません。')}</p><button type="button" disabled={disabled} onClick={()=>onDisconnectRole?.(r.role)}>{t('この入力の接続を解除')}</button></div>)}<div data-capability-group="summary" tabIndex={-1}>{messages(issues.filter(i=>issueGroups(i).length===0))}</div><div className="capability-end">{t('設定はここまで')}</div></div>}</div>;
}
