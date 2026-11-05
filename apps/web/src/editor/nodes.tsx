import { COMPOSE_AUDIO_PORT, COMPOSE_VIDEO_PORT } from "./composition-port-intent";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { memo, useEffect, useRef, useState } from "react";
import { EmptyImageInputMenu } from "./empty-image-input-menu";
import { OptionMenu } from "./option-menu";
import { parsePromptReferences } from "./reference-mentions";
import { ReferenceInputs, ReferencePrompt, type ReferenceInput, type ReferenceSelection } from "./reference-inputs";
import { ModelPicker } from "./model-picker";
import { Handle, Position, useUpdateNodeInternals, useViewport, type NodeProps, type Node } from "@xyflow/react";
import { MoreHorizontal, ChevronDown, ChevronLeft, ChevronRight, Download, Play, Pause, RefreshCw, Trash2, Volume2, VolumeX } from "lucide-react";
import { VideoPlayer } from "./video-player";
import { AudioPlayer, usePeaks, formatClock } from "./audio-player";
import type { FlowNodeData, ModelInfo, ModelCapabilities, WireType, Run } from "../api";
import { roleLabel } from "./model-ports";
import { Image as ImageIcon, Video as VideoIcon, AudioLines, Type as TextIcon, CircleHelp } from "lucide-react";
import { kindIcon, kindLabel, mediaOfKind } from "./node-defs";

// One connected upstream node's contribution to a composition preview (runtime-only, never saved).
export type UpstreamItem = {
  id: string; label: string; kind: string; media: string;
  url: string | null; text: string | null; stale: boolean; running: boolean;
};

export type StudioNodeType = Node<FlowNodeData & {
  referenceInputs?: ReferenceInput[];
  connectedText?: {edgeId:string;sourceId:string;label:string;text:string;available:boolean}[];
  modelPickerContext?: string;
  quoteDisplayContext?: string;
  modelPickerDisabled?: boolean;
  uploadBusy?: boolean;
  uploadError?: string;
  portCaps?: ModelCapabilities | null;
  portOutput?: WireType | null;
  portCounts?: Record<string, number>;
  portBoundRoles?: string[];
  displayLabel?: string;
  uploadResolved?: boolean;
  portErrors?: string[];
  connectionSources?: {id:string;label:string;type:WireType;preview?:string}[];
  incomingConnections?: {id:string;label:string;role:string;valid:boolean;reason?:string}[];
  invalidTargetHandles?: (string | null)[];
  invalidSourceHandles?: (string | null)[];
  run?: Run | null;
  stale?: boolean;
  outputUrl?: string | null;
  outputDownloadUrl?: string | null;
  outputText?: string | null;
  upstream?: UpstreamItem[];
  __upSig?: string;
}, "studio">;

// Human-facing label only; graph IDs stay internal.
export function nodeIdentity(_id:string,label:string):string { return label; }

function ConnectedTextContext({items}:{items:NonNullable<StudioNodeType["data"]["connectedText"]>}) {
 const row=(t:typeof items[number])=><div key={t.edgeId} role="listitem" className={`connected-text-value${t.available?"":" is-unavailable"}`} title={`${t.label}からの入力（接続元で編集）`}><TextIcon size={12} aria-hidden="true"/><span>{t.available?(t.text||"空のテキスト"):"テキスト出力を確認できません。接続元を更新してください。"}</span><small>{t.label} · 接続元で編集</small></div>;
 return <div className="connected-text-context nodrag nopan nowheel" role="list" aria-label="接続されたテキスト">{items.slice(0,1).map(row)}{items.length>1&&<div role="listitem"><details className="connected-text-more"><summary>ほかの接続テキスト {items.length-1} 件{items.slice(1).some(t=>!t.available)&&`・要確認 ${items.slice(1).filter(t=>!t.available).length} 件`}</summary><div role="list">{items.slice(1).map(row)}</div></details></div>}</div>;
}

export type DisplayQuote={credits:number;until:number};
export type ScopeInfo = { credits: number; count: number;until:number } | null;
type ScopeDisplay = {status:"loading"}|{status:"unavailable"}|{status:"ready";info:NonNullable<ScopeInfo>};
export type NodeCallbacks = {
  onChooseUpload: (id: string) => void;
  onPromptChange: (id: string, prompt: string) => void;
  onClearMentions:(id:string,context?:string)=>void;
  onMentionSelect:(id:string,selection:ReferenceSelection,range:{start:number;end:number},context:string|undefined,origin:{modelId:string;prompt:string})=>void;
  onModelChange: (id: string, modelId: string, context: string) => void;
  onParamChange: (id: string, key: string, value: unknown, context: string | undefined, modelId:string|undefined) => void;
  onDelete: (id: string) => void;
  onFocusNode: (id:string) => void;
  onConnectInput: (source:string,target:string,role:string) => void;
  onDeleteConnection: (edgeId:string, context?:string, expected?:{source:string;target:string;role:string}) => void;
  getInputSourceKinds: (targetId:string,role:string) => string[];
  canUploadInputSource: (targetId:string,role:string,media:WireType) => boolean;
  onCreateInputSource: (targetId:string,role:string,kind:string) => boolean;
  onUploadInputSource: (targetId:string,role:string,media:WireType) => void;
  onRunAssetFrom?: (id:string,context?:string)=>void;
  onRun: (id: string, scope: "one" | "from" | "till") => void;
  quoteNode: (id: string, opts?: { fresh?: boolean }) => Promise<DisplayQuote | null>;
  quoteScope: (id: string, scope: "from" | "till") => Promise<ScopeInfo>;
  isExecutable: (kind: string) => boolean;
  models: ModelInfo[];
  busyNodes: Set<string>;
  hasInput: (id: string) => boolean;
};

export const nodeCallbacks: NodeCallbacks = {
  onChooseUpload: () => {}, onFocusNode: () => {}, onPromptChange: () => {}, onModelChange: () => {}, onParamChange: () => {}, onDelete: () => {}, onRun: () => {},
  onConnectInput: () => {}, onDeleteConnection: () => {},
  canUploadInputSource: () => false, getInputSourceKinds: () => [], onCreateInputSource: () => false, onUploadInputSource: () => {},
  onClearMentions:()=>{},
  onMentionSelect:()=>{},
  quoteNode: async () => null, quoteScope: async () => null, isExecutable: () => false,
  models: [], busyNodes: new Set(), hasInput: () => false,
};

function statusOf(run?: Run | null): { cls: string; label: string } | null {
  if (!run) return null;
  if (run.composePaused) return {cls:"st-failed",label:"停止中"};
  if (run.storageBlocked) return { cls: "st-failed", label: "容量不足で未保存" }; // charged actual usage only; output could not be stored
  // Refund is claimed ONLY when the server reports billingStatus=refunded; never assumed from failure alone.
  if (run.status === "failed") return { cls: "st-failed", label: run.billingStatus === "refunded" ? "失敗・返却済み" : "失敗" };
  if (run.status === "succeeded" && run.usagePending) return { cls: "st-running", label: "完了・料金確認中" };
  const map = { queued: { cls: "st-queued", label: "待機中" }, running: { cls: "st-running", label: "生成中" }, succeeded: { cls: "st-succeeded", label: "完了" } } as const;
  return map[run.status as keyof typeof map] ?? null;
}

// Japanese labels for known catalog parameter keys; unknown keys render their raw
// key (honest - never invent a translation for a parameter we do not know).
function composeUserMessage(run: Run): string {
  if (run.composePaused) return "保存処理を停止しています。再実行せずお待ちください。";
  const code = run.error?.match(/^([a-z][a-z0-9_]*):/)?.[1];
  if (code === "compose_capacity" || code === "compose_busy") return "サーバーが混み合っているため、合成を開始できませんでした。時間をおいてお試しください。";
  if (code === "compose_duration_unsupported") return "画像・テキストの表示時間は現在3秒のみ対応しています。合成の設定を確認してください。";
  if (code === "compose_too_large") return "合成対象が現在の処理上限を超えています。クリップ数やサイズを減らしてください。";
  if (code === "compose_space_insufficient") return "合成に必要な一時保存領域が不足しています。時間をおいてお試しください。";
  if (code === "compose_unavailable" || code === "contained_probe_required" || code === "workspace_unavailable") return "合成機能は現在利用できません。時間をおいてお試しください。";
  return "合成を完了できませんでした。時間をおいてお試しください。";
}

const PARAM_LABEL_JA: Record<string, string> = {
  generateAudio: "音声を生成", instrumental: "インスト", duration: "長さ（秒）",
  aspect: "アスペクト比", aspectRatio: "アスペクト比", size: "サイズ", resolution: "解像度",
  quality: "品質", voice: "ボイス", speed: "速度", format: "形式", seed: "シード",
  negativePrompt: "ネガティブプロンプト", style: "スタイル", lyrics: "歌詞", negativeTags: "除外タグ",
  webSearch:"ウェブ検索", draft:"下書き", outputFormat:"出力形式",
  durationSeconds: "長さ（秒）", promptInfluence: "プロンプト忠実度", loop: "ループ", language: "言語", guidance: "ガイダンス", steps: "ステップ数",
};

// Japanese labels for known catalog enum VALUES observed in real catalogs
// (e.g. Seedance aspect "adaptive"). Unknown values render raw, never invented.
const VALUE_LABEL_JA: Record<string, string> = {
  adaptive: "自動", auto: "自動", landscape: "横", portrait: "縦", square: "正方形",
};

// Render catalog-driven generation parameters (aspect/size/duration/resolution etc.).
// Defensive: arrays become selects, {min,max,default} become number inputs, anything else is skipped.
function primaryParameterKeys(model?:ModelInfo){return ["aspectRatio","aspect","resolution","size","duration",...(model?.id==="elevenlabs/sound-effect-v2"?["loop","durationSeconds","promptInfluence"]:[])];}
function hasAdvancedControls(model?:ModelInfo) {
 return Object.entries(model?.parameters??{}).some(([k,spec]:[string,any])=>{
  if(!spec||[...primaryParameterKeys(model),"referenceImages","maxPromptChars"].includes(k))return false;
  return Array.isArray(spec)||typeof spec==="object"&&(Array.isArray(spec.values)||Array.isArray(spec.options)||"min" in spec||["string","boolean","bool"].includes(spec.type)||typeof spec.default==="string"||typeof spec.default==="boolean"||typeof spec.maxChars==="number"&&!["prompt","text"].includes(k));
 });
}
function ParamControls({ id, model, data, advanced = false }: { id: string; model: ModelInfo; data: FlowNodeData & {modelPickerDisabled?:boolean;modelPickerContext?:string}; advanced?: boolean }) {
  const change=(key:string,value:unknown)=>{if(!data.modelPickerDisabled)nodeCallbacks.onParamChange(id,key,value,data.modelPickerContext,model.id);};
  const params = (model.parameters ?? {}) as Record<string, unknown>;
  // non-control metadata entries (referenceImages, maxPromptChars, null specs) render nothing
  const keys = Object.keys(params).filter((k) => {
    const spec: any = params[k];
    if (!spec) return false;
    if (k === "referenceImages" || k === "maxPromptChars") return false;
    const primary=primaryParameterKeys(model);
    return advanced ? !primary.includes(k) : primary.includes(k);
  });
  if (keys.length === 0) return null;
  const labelJa = (k: string) => PARAM_LABEL_JA[k] ?? "追加設定";
  const render = (k: string) => {
    const spec = params[k] as any;
    const saved = (data.parameters as any)?.[k];
    if(!advanced&&model.id==="elevenlabs/sound-effect-v2"){
      if(k==="loop"&&spec?.type==="boolean")return <OptionMenu key={k} hideFieldLabel title="ループ" value={saved===undefined?"":String(saved)} disabled={data.modelPickerDisabled} onChange={e=>change(k,e.target.value===""?undefined:e.target.value==="true")}><option value="">ループ 未指定</option><option value="false">ループ オフ</option><option value="true">ループ オン</option></OptionMenu>;
      if(k==="durationSeconds"&&spec?.min===0.5&&spec?.max===22&&spec?.step===0.1)return <OptionMenu key={k} hideFieldLabel title="長さ" value={saved===undefined?"":String(saved)} disabled={data.modelPickerDisabled} onChange={e=>change(k,e.target.value===""?undefined:Number(e.target.value))}><option value="">自動</option>{Array.from({length:216},(_,i)=>(i+5)/10).map(v=><option key={v} value={v}>{v}秒</option>)}</OptionMenu>;
      if(k==="promptInfluence"&&spec?.min===0&&spec?.max===1&&spec?.step===0.01)return <OptionMenu key={k} hideFieldLabel title="プロンプト忠実度" value={String(saved??spec.default??0.3)} disabled={data.modelPickerDisabled} onChange={e=>change(k,Number(e.target.value))}>{Array.from({length:101},(_,i)=><option key={i} value={i/100}>{i}%</option>)}</OptionMenu>;
    }
    const required = spec && typeof spec === "object" && spec.required === true;
    const title = required ? `${labelJa(k)}（必須）` : labelJa(k);
    // enumerated: plain array, {values:[...]}, or {options:[...]}
    const opts: (string | number)[] | null = Array.isArray(spec) ? spec
      : (spec && typeof spec === "object" ? (Array.isArray(spec.values) ? spec.values : Array.isArray(spec.options) ? spec.options : null) : null);
    if (opts) {
      const def = !Array.isArray(spec) && spec ? spec.default : undefined;
      const hasValue = saved !== undefined || def !== undefined;
      // required enums never offer 自動: the user must make an explicit choice (run is blocked until then)
      const current = String(saved ?? def ?? (required ? "" : ""));
      return (
        <OptionMenu key={k} disabled={data.modelPickerDisabled} className="nodrag" title={title} value={current} onChange={(e) => change(k, e.target.value === "" ? undefined : e.target.value)}
          style={required && saved === undefined && def === undefined ? { outline: "2px solid var(--accent)" } : undefined}>
          {!hasValue && <option value="">{required ? "未選択" : "自動"}</option>}
          {opts.map((o) => <option key={String(o)} value={String(o)}>{VALUE_LABEL_JA[String(o)] ?? String(o)}</option>)}
        </OptionMenu>
      );
    }
    // numeric: {min, max, default?}; auto sentinel (e.g. duration -1) gets a 自動 toggle; no default = unset means provider decides
    if (spec && typeof spec === "object" && "min" in spec) {
      const hasAuto = typeof spec.auto === "number";
      const cur = saved ?? spec.default;
      const isAuto = hasAuto && Number(cur) === spec.auto;
      if(k==="duration" && !advanced && (spec.step === undefined || spec.step === 1) && Number.isInteger(spec.min) && spec.max-spec.min <= 360)return <OptionMenu key={k} disabled={data.modelPickerDisabled} title={title} className="nodrag" value={isAuto?String(spec.auto):String(cur??"")} onChange={e=>change(k,e.target.value===""?undefined:Number(e.target.value))}>
        {!hasAuto&&cur===undefined?<option value="">自動</option>:null}{hasAuto?<option value={spec.auto}>自動</option>:null}{Array.from({length:Math.min(360,Math.floor(spec.max-spec.min)+1)},(_,i)=>spec.min+i).map(v=><option key={v} value={v}>{v}秒</option>)}
      </OptionMenu>;
      return (
        <span key={k} className="nodrag" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <span style={{ fontSize: 10, color: "var(--muted)" }}>{labelJa(k)}</span>
          {hasAuto && (
            <label title={`${labelJa(k)}を自動にする`} style={{ display: "inline-flex", alignItems: "center", gap: 2, fontSize: 10 }}>
              <input disabled={data.modelPickerDisabled} type="checkbox" checked={isAuto} onChange={(e) => change(k, e.target.checked ? spec.auto : (spec.default ?? spec.min))} />自動
            </label>
          )}
          <input title={title} type="number" min={spec.min} max={spec.max} step={spec.step} disabled={isAuto||data.modelPickerDisabled}
            value={isAuto || cur === undefined ? "" : Number(cur)} placeholder={hasAuto ? String(spec.auto) : "自動"}
            style={{ width: 56, border: "1px solid var(--line)", borderRadius: 7, fontSize: 11, padding: "3px 6px", background: "var(--paper)" }}
            onChange={(e) => change(k, e.target.value === "" ? undefined : Number(e.target.value))} />
        </span>
      );
    }
    // free-form string: {type:'string', required?} (voice.voice, bgm style/lyrics/negativeTags)
    if (spec && typeof spec === "object" && (spec.type === "string" || typeof spec.default === "string" || (typeof spec.maxChars === "number" && k !== "prompt" && k !== "text"))) {
      return (
        <input disabled={data.modelPickerDisabled} key={k} className="nodrag" title={title} type="text" placeholder={labelJa(k) + (required ? "（必須）" : "")}
          value={String(saved ?? "")}
          style={{ width: 110, border: "1px solid var(--line)", borderRadius: 7, fontSize: 11, padding: "3px 6px", background: "var(--paper)" }}
          onChange={(e) => change(k, e.target.value === "" ? undefined : e.target.value)} />
      );
    }
    // boolean toggle: {type:'boolean'} or boolean default (generateAudio, loop, instrumental)
    if (spec && typeof spec === "object" && (spec.type === "boolean" || spec.type === "bool" || typeof spec.default === "boolean")) {
      const current = Boolean(saved ?? spec.default ?? false);
      return (
        <label key={k} className="nodrag" title={title} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11 }}>
          <input disabled={data.modelPickerDisabled} type="checkbox" checked={current} onChange={(e) => change(k, e.target.checked)} />{labelJa(k)}
        </label>
      );
    }
    return null;
  };
  return <span className="parameter-controls" style={{display:"contents"}}>{keys.map(render)}</span>;
}

// Server normalizeParameters fills ONLY spec defaults before hash/estimate/payload, so the UI displays
// exactly those defaults and leaves everything else unset (= provider/model decides), never inventing values.
export function modelNeedsReference(model?: ModelInfo): boolean {
  const p = (model?.parameters ?? {}) as Record<string, any>;
  return p.referenceImages?.required === true;
}
export function modelDisabled(model?: ModelInfo): string | null {
  if (!model) return null;
  if (model.executable === false) return model.disabledReason ?? "このモデルは現在利用できません";
  return model.disabledReason ?? null;
}

const unavailableInput=(role:string)=>role==="reference_videos"?"参照動画は現在利用できません。別の入力方法を選んでください。":role==="reference_audios"?"参照音声は現在利用できません。別の入力方法を選んでください。":"この入力は現在利用できません。";

// Node-local controls remain inline on desktop; narrow screens get a viewport-sized dialog.
function NodePanel({open,title,onClose,returnFocus,children,forceDialog=false}:{forceDialog?:boolean;open:boolean;title:string;onClose:()=>void;returnFocus:()=>void;children:React.ReactNode}) {
 const {zoom}=useViewport();
 const nestedEscape = useRef(false);
 useEffect(()=>{
  if(!open)return;
  const capture=(e:KeyboardEvent)=>{if(e.key==="Escape"){nestedEscape.current=!!(e.target as Element)?.closest?.('[role="listbox"],[role="menu"]');setTimeout(()=>{nestedEscape.current=false},0)}};
  const escape=(e:KeyboardEvent)=>{if(e.key==="Escape"&&!nestedEscape.current){onClose();returnFocus()}};
  document.addEventListener("keydown",capture,true);document.addEventListener("keydown",escape);
  return()=>{document.removeEventListener("keydown",capture,true);document.removeEventListener("keydown",escape)};
 },[open,onClose,returnFocus]);
 const [narrow,setNarrow]=useState(()=>window.matchMedia("(max-width: 699px), (pointer: coarse)").matches);
 useEffect(()=>{const q=window.matchMedia("(max-width: 699px), (pointer: coarse)"),changed=()=>setNarrow(q.matches);q.addEventListener("change",changed);return()=>q.removeEventListener("change",changed)},[]);
 if(!open)return null;
 if(!forceDialog&&!narrow&&zoom<1.5)return <>{children}</>;
 return <Dialog.Root open onOpenChange={v=>{if(!v)onClose()}}><Dialog.Portal><Dialog.Overlay style={{position:"fixed",inset:0,background:"#0004",zIndex:10010}}/><Dialog.Content onEscapeKeyDown={e=>{if(nestedEscape.current)e.preventDefault()}} className="mobile-node-panel nodrag nopan nowheel" aria-describedby={undefined} onCloseAutoFocus={e=>{e.preventDefault();returnFocus()}} style={{position:"fixed",top:116,maxHeight:"calc(100dvh - 128px)",left:12,right:12,zIndex:10011,maxWidth:520,margin:"0 auto",display:"flex",flexDirection:"column",overflow:"hidden",overscrollBehavior:"contain",touchAction:"pan-y",background:"var(--paper)",color:"var(--ink)",border:"1px solid var(--line)",borderRadius:12,padding:12,boxShadow:"var(--shadow)"}}>
 <Dialog.Title style={{fontSize:14,margin:"0 44px 12px 0",flexShrink:0}}>{title}</Dialog.Title><Dialog.Close aria-label="パネルを閉じる" style={{position:"absolute",right:8,top:6,width:44,height:44,border:0,background:"none",color:"var(--ink)",fontSize:20}}>×</Dialog.Close>
 <style>{`.option-menu{z-index:10020}.mobile-node-panel .node-local-inputs,.mobile-node-panel .node-detail-panel{position:static;min-width:0;max-width:none;max-height:none!important;overflow:visible;padding:0;border:0;box-shadow:none}.mobile-node-panel button,.mobile-node-panel input,.mobile-node-panel select{min-height:44px;font-size:13px}.mobile-node-panel .node-detail-heading,.mobile-node-panel .input-role-row>label,.mobile-node-panel .local-connection,.mobile-node-panel .input-role-row p{font-size:13px}.mobile-node-panel .role-tabs button{font-size:12px}.mobile-node-panel .node-detail-heading{display:none}.mobile-node-panel .node-detail-panel{display:flex;flex-direction:column;align-items:stretch}.mobile-node-panel .node-detail-panel input{max-width:100%}`}</style><div className="mobile-node-panel-scroll" style={{overflowY:"auto",minHeight:0,overscrollBehavior:"contain",touchAction:"pan-y"}}>{children}</div>
 </Dialog.Content></Dialog.Portal></Dialog.Root>;
}

export const StudioNode = memo(function StudioNode({ id, data, selected }: NodeProps<StudioNodeType>) {
  let safeMentions: NonNullable<FlowNodeData["promptReferences"]>["mentions"]=[],invalidMentionMetadata=false;
  if(data.promptReferences){try{safeMentions=parsePromptReferences(data.promptReferences,data.prompt??"").mentions;}catch{invalidMentionMetadata=true;}}
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen,setSettingsOpen]=useState(false);
  const [compositionOpen,setCompositionOpen]=useState(false);
  const compositionTriggerRef=useRef<HTMLButtonElement>(null);
  useEffect(()=>{setCompositionOpen(false)},[data.modelPickerContext,data.modelPickerDisabled]);
  const [inputsOpen,setInputsOpen]=useState(false);
  const [inputAddError,setInputAddError]=useState<string|null>(null);
  const [addInputRole,setAddInputRole]=useState<string|null>(null);
  const inputPortRef=useRef<HTMLElement|null>(null);
  const [activeRole,setActiveRole]=useState<string|null>(null);
  const inputsRef=useRef<HTMLDivElement>(null);
  const detailTriggerRef=useRef<HTMLButtonElement>(null);
  const handlePress=useRef<{role:string;x:number;y:number}|null>(null);
  const inputTriggerRef=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!inputsOpen)return;
    const bound=()=>{const el=inputsRef.current;if(!el)return;const r=el.getBoundingClientRect();const scale=r.width/el.offsetWidth||1;const toolbar=document.querySelector(".fab-bar")?.getBoundingClientRect();const bottom=Math.min(window.innerHeight-16,toolbar?.top??window.innerHeight)-12;el.style.maxHeight=`${Math.max(90,Math.min(270,(bottom-r.top)/scale))}px`;};
    const timer=setTimeout(bound,250);window.addEventListener("resize",bound);return()=>{clearTimeout(timer);window.removeEventListener("resize",bound);};
  },[inputsOpen,activeRole]);
  const closeInputs=()=>{setInputsOpen(false);if(data.kind==="sfx")detailTriggerRef.current?.focus();else if(data.kind==="preview")compositionTriggerRef.current?.focus();else if(data.kind==="video")detailTriggerRef.current?.focus();else inputTriggerRef.current?.focus();};
  const openPortInput=(role:string,element:HTMLElement)=>{
    if(data.uploadBusy)return;
    if(role===COMPOSE_AUDIO_PORT||role===COMPOSE_VIDEO_PORT){openInputs("clips");return;}
    const spec=data.portCaps?.inputs.find(r=>r.role===role);
    const occupied=(data.portCounts?.[role]??0)>0||data.incomingConnections?.some(e=>e.role===role||!e.valid);
    if(spec?.enabled!==false&&spec?.accepts.length===1&&spec.accepts[0]==="image"&&!occupied){
      inputPortRef.current=element;setInputAddError(null);setAddInputRole(role);
    }else openInputs(role);
  };
  const openInputs=(role?:string)=>{nodeCallbacks.onFocusNode(id);setActiveRole(role??null);setInputsOpen(true);requestAnimationFrame(()=>{const el=inputsRef.current;const focus=role?(el?.querySelector<HTMLElement>(`button[data-input-role="${role}"]:not(:disabled)`)??el?.querySelector<HTMLElement>(`[data-role-explanation="${role}"]`)):el?.querySelector<HTMLElement>('button');(focus??el)?.focus();});};
  useEffect(()=>{if(!inputsOpen)return;const el=inputsRef.current;if(el&&el.contains(document.activeElement)&&document.activeElement instanceof HTMLButtonElement&&document.activeElement.disabled)el.focus();},[data.connectionSources,data.portCounts,inputsOpen]);
  const [scopeInfo, setScopeInfo] = useState<{ from: ScopeDisplay; till: ScopeDisplay }>({ from:{status:"loading"}, till:{status:"loading"} });
  const [hoverCost, setHoverCost] = useState<DisplayQuote | null>(null);
  const [quoteClock,setQuoteClock]=useState(Date.now);
  useEffect(()=>{const times=[hoverCost?.until,...Object.values(scopeInfo).flatMap(s=>s.status==="ready"?[s.info.until]:[])].filter((n):n is number=>typeof n==="number"&&n>Date.now());if(!times.length)return;const timer=setTimeout(()=>setQuoteClock(Date.now()),Math.max(1,Math.min(...times)-Date.now()+1));return()=>clearTimeout(timer);},[hoverCost,scopeInfo,quoteClock]);
  // any edit invalidates the displayed estimate; the next hover re-quotes
  const editSig = `${data.modelId}|${data.prompt}|${JSON.stringify(data.parameters ?? {})}|${data.quoteDisplayContext??""}`;
  const costEpoch=useRef(0);
  useEffect(() => { costEpoch.current++;setHoverCost(null);return()=>{costEpoch.current++;}; }, [editSig]);

  const showUnavailable = false;
  const allRoles=data.portCaps?.inputs??[];
  const realRoles=allRoles.filter(r=>r.enabled!==false||showUnavailable||data.portBoundRoles?.includes(r.role));
  const composeClips=data.kind==="preview"&&data.modelId==="local/ffmpeg-compose"?realRoles.find(r=>r.role==="clips"&&r.enabled!==false):null;
  const roles=composeClips?[...realRoles,...(["video","audio"] as const).filter(type=>composeClips.accepts.includes(type)).map(type=>({...composeClips,role:type==="video"?COMPOSE_VIDEO_PORT:COMPOSE_AUDIO_PORT,accepts:[type],required:false,min:0,max:null}))]:realRoles;

  const updateInternals = useUpdateNodeInternals();
  useEffect(()=>{updateInternals(id);},[inputsOpen,activeRole,updateInternals,id]);
  const portSig = JSON.stringify([data.portCaps, data.portOutput,data.invalidTargetHandles,data.invalidSourceHandles,showUnavailable,data.portBoundRoles]);
  useEffect(() => { updateInternals(id); }, [id, portSig, updateInternals]);
  const PortIcon = (type: string | null | undefined) => ({image:ImageIcon,video:VideoIcon,audio:AudioLines,text:TextIcon}[type ?? ""] ?? CircleHelp);
  const OutIcon = PortIcon(data.portOutput);
  const Icon = kindIcon(data.kind);
  const media = mediaOfKind(data.kind);
  const models = data.kind === "preview" ? [] : nodeCallbacks.models.filter((m) => m.kind === data.kind);
  const model = models.find((m) => m.id === data.modelId);
  // Mirror the existing pre-quote guard; this only exposes its blocked state earlier.
  const missingSettings = Object.entries(model?.parameters ?? {})
    .filter(([key, spec]: [string, any]) => spec?.required === true &&
      (spec.type === "string" ? !String((data.parameters as any)?.[key] ?? "").trim() : (data.parameters as any)?.[key] === undefined))
    .map(([key]) => PARAM_LABEL_JA[key] ?? "追加設定");
  const status = statusOf(data.run);
  const busy = nodeCallbacks.busyNodes.has(id);
  const runnable = nodeCallbacks.isExecutable(data.kind);

  const showCost = () => {
    if (busy) return;
    const epoch=costEpoch.current;nodeCallbacks.quoteNode(id).then(c=>{if(epoch===costEpoch.current)setHoverCost(c);});
  };
  const openMenu = (next:boolean) => {costEpoch.current++;setHoverCost(null);setMenuOpen(next);};
  useEffect(()=>{
    if(!menuOpen)return;
    let live=true;
    setScopeInfo({from:{status:"loading"},till:{status:"loading"}});
    for(const scope of ["from","till"] as const)nodeCallbacks.quoteScope(id,scope).then(info=>{if(live)setScopeInfo(s=>({...s,[scope]:info?{status:"ready",info}:{status:"unavailable"}}));},()=>{if(live)setScopeInfo(s=>({...s,[scope]:{status:"unavailable"}}));});
    return ()=>{live=false;};
  },[menuOpen,id,data.quoteDisplayContext]);
  const scopeDetail=(scope:"from"|"till")=>{const result=scopeInfo[scope];return result.status==="ready"&&result.info.until>Date.now()?`${result.info.credits} クレジット・${result.info.count} ノード`:result.status==="loading"?"見積もりを確認中…":"見積もりを確認できません。実行前に再確認します。";};

  const displayPortErrors=[...new Set(data.portErrors?.map(reason=>{
    if(/メタデータが未記録|duration\/fps\/resolution metadata not yet recorded/i.test(reason))return "この入力は現在利用できません。";
    if(data.kind==="preview")return reason.replace(/の出力が必要です。先に生成またはアップロードしてください。$/,"の出力が必要です。生成またはアップロードしてください。").replace("クリップを1件以上接続してください","クリップを接続してください");
    return reason;
  })??[])];
  return (
    <div className={`anode${selected ? " selected" : ""}${data.kind === "preview" ? " wide composition-node" : data.kind === "sfx" ? " sfx-node" : data.kind === "video" ? " video-node" : data.kind === "upload" && data.uploadResolved ? " asset-node" : ""}`}>
      <div className="anode-label">
        <Icon size={12} />
        <span>{data.displayLabel??data.label??kindLabel(data.kind)}</span>
        {data.kind==="sfx"?<span className="model sfx-header-controls"><ModelPicker key={data.modelPickerContext} models={models} value={data.modelId??""} disabled={data.modelPickerDisabled} onValueChange={modelId=>nodeCallbacks.onModelChange(id,modelId,data.modelPickerContext??"")} /><button ref={detailTriggerRef} className="icon-btn nodrag" title="詳細設定" aria-label="効果音の詳細設定" onClick={()=>setSettingsOpen(v=>!v)} aria-expanded={settingsOpen}><MoreHorizontal size={12}/></button></span>:data.kind==="preview"?<button ref={compositionTriggerRef} className="composition-detail-trigger icon-btn nodrag" aria-label="合成の設定・入力を開く" aria-expanded={compositionOpen} onClick={()=>setCompositionOpen(v=>!v)}><MoreHorizontal size={12}/></button>:<span className="model">{data.kind==="upload"&&data.uploadResolved?<><button className="asset-replace nodrag" disabled={!!data.uploadBusy||data.modelPickerDisabled} onClick={()=>nodeCallbacks.onChooseUpload(id)}>ファイルを変更</button><button ref={detailTriggerRef} className="icon-btn nodrag" aria-label="素材の操作" aria-expanded={settingsOpen} onClick={()=>setSettingsOpen(v=>!v)}><MoreHorizontal size={12}/></button></>:model?.label??""}</span>}
        {status && (data.run?.status === "failed" || data.run?.composePaused) && <span role="status">{status.label}</span>}
        {data.stale?<span className="status-dot" role="status" aria-label="前の生成結果・現在の入力には使えません" title="前の生成結果・現在の入力には使えません" style={{background:"#b47e20"}}/>:status && <span className={`status-dot ${status.cls}`} title={status.label} />}
      </div>
      <div className="anode-media">
        <div className="anode-badges" role="status" style={{pointerEvents:"none"}}>

          {data.runReadError && <span className="stale-tag" style={{ background: "#7c5a00" }} title="状態を確認できません。再読み込みして確認してください">状態不明・要確認: 再読み込みしてください</span>}
        </div>
        {data.portCaps ? roles.map((r) => {
          const P = PortIcon(r.accepts.length === 1 ? r.accepts[0] : null);
          const count = data.portCounts?.[r.role] ?? 0;
          const virtual=r.role===COMPOSE_AUDIO_PORT||r.role===COMPOSE_VIDEO_PORT;
          const unavailable = r.enabled === false;
          return <Handle isConnectable={!unavailable} key={r.role} id={r.role} type="target" position={Position.Left}
            className={`port role-port t-${r.accepts.length === 1 ? r.accepts[0] : "any"}`}
            tabIndex={0} role="button" aria-label={`${(r.role===COMPOSE_AUDIO_PORT?"音声":r.role===COMPOSE_VIDEO_PORT?"動画":roleLabel(r.role))} 入力 ${virtual?`${count}件・クリップと合計上限を共有`:`${count}/${r.max??"制限なし"}`}${unavailable?" 現在利用不可":""}。Enterで入力メニューを開く`}
            onPointerDown={e=>{handlePress.current={role:r.role,x:e.clientX,y:e.clientY};}}
            onClick={e=>{const press=handlePress.current;handlePress.current=null;if(press?.role===r.role&&Math.hypot(e.clientX-press.x,e.clientY-press.y)<6){e.stopPropagation();openPortInput(r.role,e.currentTarget);}}}
            onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();e.stopPropagation();openPortInput(r.role,e.currentTarget);}}}
            style={r.accepts.includes("text") ? {top:"auto",bottom:26} : {top:"auto",bottom:72+(roles.filter(x=>!x.accepts.includes("text")).length-1-roles.filter(x=>!x.accepts.includes("text")).indexOf(r))*28}}
            title={`${(r.role===COMPOSE_AUDIO_PORT?"音声":r.role===COMPOSE_VIDEO_PORT?"動画":roleLabel(r.role))}: ${r.accepts.join("/")} (${virtual?`${count}件・クリップと合計上限を共有`:`${count}/${r.max ?? "制限なし"}`})${r.required ? "・必須" : ""}${unavailable ? `・${unavailableInput(r.role)}` : ""}`}>
            <P size={11} /><span className="port-role-label" style={composeClips?{left:"auto",right:"calc(100% + 9px)"}:undefined}>{(r.role===COMPOSE_AUDIO_PORT?"音声":r.role===COMPOSE_VIDEO_PORT?"動画":roleLabel(r.role))} {virtual?`${count}件`: `${count}/${r.max ?? "∞"}`}{r.required ? " *" : ""}{unavailable ? "・検証準備中" : ""}</span>
          </Handle>;
        }) : data.portCaps === undefined && data.kind !== "text" && data.kind !== "upload" ? <Handle type="target" position={Position.Left} className="port t-any" isConnectable={false}><CircleHelp size={12}/></Handle> : null}
        {data.invalidTargetHandles?.map((h,i)=><Handle key={`invalid-target-${h}`} id={h??undefined} type="target" position={Position.Left} isConnectable={false} className="port invalid-port" style={{top:34+i*28}} title="旧接続: 入力の用途を確認して接続し直してください"><CircleHelp size={12}/></Handle>)}
        {data.invalidSourceHandles?.map(h=><Handle key={`invalid-source-${h}`} id={h??undefined} type="source" position={Position.Right} isConnectable={false} className="port invalid-port" title="旧接続: 出力の種類が変わりました"><CircleHelp size={12}/></Handle>)}
        <Handle id={data.portCaps === undefined ? undefined : data.portOutput ?? "unknown"} type="source" position={Position.Right}
          isConnectable={!!data.portOutput} style={{top:18}} className={`port t-${data.portOutput ?? "any"}`}
          title={data.portOutput ? `出力: ${data.portOutput}` : "出力の種類は未確認です"}><OutIcon size={12} /></Handle>
        <div className="anode-card" style={composeClips?{paddingLeft:24}:undefined}>
        {data.kind === "preview" ? (
          <div className="anode-preview">
            <CompositionPreview key={`${data.modelPickerContext}:${data.modelPickerDisabled}`} context={data.modelPickerContext} modelId={data.modelId} disabled={data.modelPickerDisabled} inspectorOpen={compositionOpen} onInspectorClose={()=>setCompositionOpen(false)} returnInspectorFocus={()=>compositionTriggerRef.current?.focus()} extras={<div className="composition-extra-controls"><label>合成メモ（任意）<textarea className="anode-prompt nodrag" aria-label="合成メモ（任意）" placeholder="合成メモ（任意）…" value={data.prompt??""} onChange={e=>nodeCallbacks.onPromptChange(id,e.target.value)}/></label>{allRoles.length>0&&<button className="btn btn-sm" onClick={()=>{setCompositionOpen(false);openInputs()}}>入力と接続</button>}{data.outputUrl&&<a className="btn btn-sm" href={data.outputDownloadUrl??data.outputUrl} download target="_blank" rel="noreferrer">合成結果をダウンロード</a>}<button className="btn btn-sm" disabled={!!data.uploadBusy||data.modelPickerDisabled} onClick={()=>nodeCallbacks.onDelete(id)}>ノードを削除</button></div>} failed={data.run?.status === "failed" || data.run?.composePaused} id={id} upstream={data.upstream} parameters={data.parameters as Record<string, unknown> | undefined} outputUrl={typeof data.outputUrl === "string" ? data.outputUrl : null} outputDownloadUrl={typeof data.outputDownloadUrl === "string" ? data.outputDownloadUrl : null} />
          </div>
        ) : data.kind === "upload" ? (
          <div className="anode-preview">
            {data.uploadResolved&&data.outputUrl?<div className="asset-preview">
              {data.outputKind==="image"?<img src={data.outputUrl} alt={String(data.prompt??data.label??"")}/>:data.outputKind==="video"?<VideoPlayer url={data.outputUrl} downloadUrl={data.outputDownloadUrl}/>:data.outputKind==="audio"?<AudioPlayer url={data.outputUrl} downloadUrl={data.outputDownloadUrl}/>:null}
              {data.uploadError&&<p role="alert" className="err-line">{String(data.uploadError)}</p>}
              <button className="asset-run-from nodrag" disabled={data.modelPickerDisabled||!!data.uploadBusy||!!data.stale} onClick={()=>nodeCallbacks.onRunAssetFrom?.(id,data.modelPickerContext)}>ここから実行</button>
            </div>:<div style={{ padding: 14 }} aria-busy={!!data.uploadBusy}>
              <p role="status">{data.uploadBusy ? "アップロード中…" : data.assetId ? "アップロード済み" : "ファイルを選択してください"}</p>
              <p className="muted" style={{fontSize:11}}>画像・動画・音声 / 1ファイル12 MiBまで</p>
              {data.uploadError ? <p className="err-line" role="alert">{String(data.uploadError)}</p> : null}
              <button className="btn btn-sm nodrag" disabled={!!data.uploadBusy} onClick={() => nodeCallbacks.onChooseUpload(id)}>{data.uploadBusy ? "アップロード中…" : data.assetId ? "ファイルを変更" : "ファイルを選択"}</button>
            </div>}
          </div>
        ) : media === "image" || media === "video" ? (
          <div className="anode-preview" style={{position:"relative"}}>
            {data.outputUrl ? (
              media === "image" ? <img src={data.outputUrl} alt="" /> : <VideoPlayer url={data.outputUrl} downloadUrl={data.outputDownloadUrl}/>
            ) : (
              <span className="generation-placeholder"><Icon size={17}/><span>生成結果がここに表示されます</span></span>
            )}
            <ReferenceInputs key={`${data.modelPickerContext}:${data.modelPickerDisabled}`} items={(data.referenceInputs??[]).filter(r=>!(r.valid&&r.mediaType==="text"&&r.role==="prompt_context"))} disabled={data.modelPickerDisabled} onRemove={edgeId=>{const ref=data.referenceInputs?.find(r=>r.edgeId===edgeId);if(ref)nodeCallbacks.onDeleteConnection(edgeId,data.modelPickerContext,{source:ref.sourceId,target:id,role:ref.role});}} />
          </div>
        ) : media === "audio" && (data.outputUrl || data.kind === "sfx") ? (
          <div className="anode-preview compact">
            {data.outputUrl ? <AudioPlayer url={data.outputUrl} downloadUrl={data.outputDownloadUrl} voiceName={data.kind === "voice" ? String((data.parameters as Record<string, unknown> | undefined)?.voice ?? "") || null : null} /> :
              <span className="sound-effect-placeholder"><Volume2 size={14} aria-hidden="true"/><span>効果音の生成結果がここに表示されます</span></span>}
          </div>
        ) : data.outputText ? (
          <div className="anode-preview compact"><span style={{ padding: 14, display: "block", textAlign: "left", whiteSpace: "pre-wrap" }}>{data.outputText}</span></div>
        ) : null}
        <div className="anode-body">
          {data.stale && <p className="stale-tag" role="status" style={{position:"static",whiteSpace:"normal",fontSize:11,lineHeight:1.5,margin:"0 0 8px",padding:"6px 8px",display:"block"}}>前の生成結果・現在の入力には使えません {(data.run as (Run & {modelId?:string})|undefined)?.modelId??"モデル情報なし"} {data.run?.createdAt?new Date(data.run.createdAt).toLocaleString("ja-JP"):""}</p>}

          {data.portCaps === null ? <p className="muted" style={{fontSize:10,margin:0}}>入力仕様を確認できません。接続は利用できません。</p> : null}
          {!!data.connectedText?.length&&<ConnectedTextContext items={data.connectedText}/>}
          {data.kind==="image"?<>
            <ReferencePrompt key={`${data.modelPickerContext}:${data.modelPickerDisabled}:${data.modelId}`} value={data.prompt??""} onChange={prompt=>nodeCallbacks.onPromptChange(id,prompt)} items={(data.referenceInputs??[]).filter(r=>r.mediaType==="image"&&r.role==="reference_images")} mentions={safeMentions} disabled={data.modelPickerDisabled} placeholder={placeholder(data.kind)} onMentionSelect={data.modelId==="grok-imagine-image-to-image"?(selection,range)=>nodeCallbacks.onMentionSelect(id,selection,range,data.modelPickerContext,{modelId:data.modelId??"",prompt:data.prompt??""}):undefined}/>
            {invalidMentionMetadata&&<p role="alert" className="err-line">参照の紐付けを確認できません。文章を残したまま紐付けを解除して保存できます。</p>}
            {data.promptReferences&&<button type="button" className="reference-unbind nodrag" disabled={data.modelPickerDisabled} onClick={()=>nodeCallbacks.onClearMentions(id,data.modelPickerContext)}>参照の紐付けを解除（文章は残す）</button>}
            {!!safeMentions.length&&data.promptReferences?.modelId!==data.modelId&&<p role="status" className="err-line">参照を選んだモデルが変わりました。参照を選び直してください。</p>}
            {data.modelId!=="grok-imagine-image-to-image"&&!!data.referenceInputs?.some(r=>r.mediaType==="image"&&r.role==="reference_images")&&<p className="muted" style={{fontSize:10}}>このモデルの名前付き参照は未対応です。画像入力は接続で渡されます。</p>}
          </>:data.kind!=="preview"&&data.kind!=="upload"&&<textarea className="anode-prompt nodrag" placeholder={placeholder(data.kind)} value={data.prompt??""} onChange={e=>nodeCallbacks.onPromptChange(id,e.target.value)}/>}
          {data.kind !== "upload" && data.uploadBusy && <p role="status" className="muted" style={{fontSize:11,margin:0}}>画像をアップロード中…</p>}
          {data.kind !== "upload" && data.uploadError && <p role="alert" className="err-line">{data.uploadError}</p>}
          {data.kind === "text" && <p className="muted" style={{ fontSize: 10, margin: 0 }}>このテキストがそのまま下流の入力になります</p>}
          {data.kind === "preview" && (data.run?.status === "failed" || data.run?.composePaused) ? <p className="err-line" role="status">{composeUserMessage(data.run)}</p> : data.run?.status === "failed" && data.run.error ? <p className="err-line">{data.run.error}</p> : null}
          {(data as any).composeNotice ? <p className="muted" style={{ fontSize: 11, margin: 0 }}>{(data as any).composeNotice}</p> : null}
          {data.kind === "preview" && data.run?.status === "queued" ? <p className="muted" style={{ fontSize: 11, margin: 0 }}>合成の開始を待機しています…</p> : null}
          {!!missingSettings.length&&<p className="run-block-reason" role="status">実行前に{missingSettings.join("・")}を選択してください。</p>}
          {!!data.portErrors?.length&&<p className="run-block-reason" role="status">{data.kind==="preview"?"実行不可: ":"実行できません: "}{displayPortErrors.join(" / ")}</p>}
          {runnable && (
            <DropdownMenu.Root open={menuOpen} onOpenChange={openMenu}><div className="anode-run nodrag">
              {(data as any).composeNotice && (
                // separate ENABLED recheck next to the disabled Run: retries a FRESH quote;
                // a successful quote clears the notice and Run returns without reload. No ETA promises.
                <button className="run-recheck" onClick={() => nodeCallbacks.quoteNode(id, { fresh: true })}>再確認</button>
              )}
              <button className="run-btn" disabled={!!missingSettings.length || !!data.run?.composePaused || busy || !!data.portErrors?.length || !!modelDisabled(model) || !!(data as any).composeNotice} onClick={() => nodeCallbacks.onRun(id, "one")} onMouseEnter={showCost}
                title={(data as any).composeNotice ?? modelDisabled(model) ?? (hoverCost !== null&&hoverCost.until>Date.now() ? `この実行には ${hoverCost?.credits} クレジットかかります（見積もり）` : undefined)}>
                {data.run?.composePaused ? "停止中" : busy ? "生成中…" : modelDisabled(model) ? "価格確認中" : hoverCost !== null&&hoverCost.until>Date.now() ? `実行（${hoverCost?.credits} cr）` : "実行"}
              </button>
              <DropdownMenu.Trigger asChild><button className="run-caret" aria-label={`${data.label||kindLabel(data.kind)}の実行方法`} disabled={!!data.run?.composePaused}><ChevronDown size={12} /></button></DropdownMenu.Trigger>
            </div><DropdownMenu.Portal><DropdownMenu.Content className={`option-menu nodrag nopan nowheel${data.kind==="sfx"?" sfx-run-menu":""}`} side="bottom" align="end" sideOffset={6} collisionPadding={12} onKeyDown={e=>e.stopPropagation()} style={{minWidth:data.kind==="sfx"?150:260,width:data.kind==="sfx"?180:undefined,maxWidth:"calc(100vw - 24px)",fontSize:12,maxHeight:"calc(100vh - 24px)",overflowY:"auto"}}>
              {([['one','このノードだけ実行',hoverCost!==null&&hoverCost.until>Date.now()?`${hoverCost?.credits} クレジット`:"このノードのみ再生成します"],['from','ここから実行',scopeDetail("from")],['till','ここまで実行',scopeDetail("till")]] as const).filter(([scope])=>data.kind!=="sfx"||scope!=="one").map(([scope,label,detail])=><DropdownMenu.Item className="option-item" key={scope} onSelect={()=>{setMenuOpen(false);nodeCallbacks.onRun(id,scope)}} style={{display:"flex",flexDirection:"column",alignItems:"flex-start",textAlign:"left",gap:3,minHeight:52,padding:"10px 12px",borderRadius:5,cursor:"pointer",outlineOffset:-2}}><span style={{fontWeight:600}}>{label}</span>{data.kind==="sfx"&&scope!=="one"&&<small className="run-scope-description" style={{fontSize:11,color:"var(--muted)"}}>{scope==="from"?"このノードと、その先につながる実行対象を実行します。":"接続元から、このノードまでの実行対象を実行します。"}</small>}<small className="run-scope-quote" style={{fontSize:11,color:"var(--muted)"}}>{detail}</small></DropdownMenu.Item>)}
            </DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root>
          )}
        </div>
      </div>

      </div>
      {data.kind!=="preview"&&!(data.kind==="upload"&&data.uploadResolved)&&<div className={`anode-strip nodrag${data.kind==="sfx"?" sfx-controls-strip":""}`}>
        {data.kind!=="sfx" && models.length > 0 && (
          <ModelPicker key={data.modelPickerContext} models={models} value={data.modelId ?? ""} disabled={data.modelPickerDisabled} onValueChange={modelId => nodeCallbacks.onModelChange(id, modelId, data.modelPickerContext ?? "")} />
        )}
        {model && <ParamControls key={`${data.modelPickerContext}:${data.modelPickerDisabled}:${data.modelId}`} id={id} model={model} data={data} />}
        {data.kind!=="sfx"&&<span style={{ flex: 1 }} />}
        {data.outputUrl && (
          <a className="icon-btn nodrag" href={data.outputDownloadUrl ?? data.outputUrl} download target="_blank" rel="noreferrer" title="ダウンロード" aria-label={media === "video" ? "動画をダウンロード" : "出力をダウンロード"}><Download size={14} /></a>
        )}
        {data.kind!=="sfx"&&data.kind!=="video"&&allRoles.length>0&&<button ref={inputTriggerRef} className="input-list-btn nodrag" onClick={()=>inputsOpen?closeInputs():openInputs()} aria-expanded={inputsOpen}>接続</button>}
        {data.kind!=="sfx"&&(data.kind==="video"||hasAdvancedControls(model))&&<button ref={detailTriggerRef} className="icon-btn nodrag" title="詳細設定" onClick={()=>setSettingsOpen(v=>!v)} aria-expanded={settingsOpen}><MoreHorizontal size={14}/></button>}
        {data.kind!=="sfx"&&data.kind!=="video"&&(<button className="icon-btn nodrag anode-del" title="削除" disabled={!!data.uploadBusy} onClick={() => nodeCallbacks.onDelete(id)}><Trash2 size={14} /></button>)}
      </div>}
      {addInputRole&&inputPortRef.current&&<EmptyImageInputMenu anchorElement={inputPortRef.current} open
        onOpenChange={next=>{if(!next){setAddInputRole(null);setInputAddError(null)}}}
        canGenerate={nodeCallbacks.getInputSourceKinds(id,addInputRole).includes("image")} canUpload={nodeCallbacks.canUploadInputSource(id,addInputRole,"image")}
        onGenerate={()=>{const created=nodeCallbacks.onCreateInputSource(id,addInputRole,"image");if(created){setInputAddError(null);setAddInputRole(null)}else{setInputAddError("現在の状態では画像生成を追加できません。下の接続ボタンから既存ノードを選ぶこともできます。")}return created}}
        feedback={inputAddError}
        onUnavailable={()=>setInputAddError("現在の状態では新しい画像を追加できません。下の接続ボタンから既存ノードを選ぶこともできます。")}
        onUpload={()=>{nodeCallbacks.onUploadInputSource(id,addInputRole,"image");setAddInputRole(null)}}
        onCloseAutoFocus={event=>{event.preventDefault();inputPortRef.current?.focus()}}/>}
      <NodePanel open={inputsOpen} title={`${data.displayLabel??data.label??kindLabel(data.kind)} 入力と接続`} onClose={closeInputs} returnFocus={()=>{if(data.kind==="sfx")detailTriggerRef.current?.focus();else if(data.kind==="preview")compositionTriggerRef.current?.focus();else if(data.kind==="video")detailTriggerRef.current?.focus();else inputTriggerRef.current?.focus()}}><div ref={inputsRef} className="node-local-inputs nodrag nowheel" role="region" tabIndex={-1} aria-label={`${nodeIdentity(id,data.label||kindLabel(data.kind))} 入力と接続`} onKeyDown={e=>{if(e.key==="Escape"){e.preventDefault();e.stopPropagation();closeInputs();}}}>
        <div className="node-detail-heading"><span>{data.displayLabel??data.label??kindLabel(data.kind)} の接続</span><button className="icon-btn" aria-label="入力一覧を閉じる" onClick={closeInputs}>×</button></div>
        <div className="role-tabs">{allRoles.map(r=><button key={r.role} className={(activeRole??allRoles[0]?.role)===r.role?"active":""} onClick={()=>{setActiveRole(r.role);}}>{(r.role===COMPOSE_AUDIO_PORT?"音声":r.role===COMPOSE_VIDEO_PORT?"動画":roleLabel(r.role))} <small>{data.portCounts?.[r.role]??0}/{r.max??"∞"}</small></button>)}</div>
        {allRoles.filter(r=>r.role===(activeRole??allRoles[0]?.role)).map(r=><div className="input-role-row" key={r.role} tabIndex={-1} data-role-explanation={r.role} aria-label={`${(r.role===COMPOSE_AUDIO_PORT?"音声":r.role===COMPOSE_VIDEO_PORT?"動画":roleLabel(r.role))} ${data.portCounts?.[r.role]??0}/${r.max??"制限なし"}${r.enabled===false?` 利用不可 ${unavailableInput(r.role)}`:r.max!==null&&(data.portCounts?.[r.role]??0)>=r.max?" 上限に達しています":!data.connectionSources?.some(x=>r.accepts.includes(x.type))?" 対応する出力ノードがありません":" 接続元を選択"}`}>
          {composeClips&&r.role==="clips"&&<p>動画・音声ポートと同じクリップ入力です。画像・テキストや旧接続もここで管理します。合計 {r.max??"制限なし"} 件まで。</p>}
          <label htmlFor={`${id}-${r.role}`}>{(r.role===COMPOSE_AUDIO_PORT?"音声":r.role===COMPOSE_VIDEO_PORT?"動画":roleLabel(r.role))} <span>{data.portCounts?.[r.role]??0}/{r.max??"∞"}{r.required?" 必須":""}</span></label>
          {data.incomingConnections?.filter(e=>e.role===r.role||!e.valid).map(e=><div className="local-connection" key={e.id}><span>{e.label}{!e.valid&&<small>用途を確認して接続し直してください</small>}</span><button className="icon-btn" aria-label={`${e.label}の接続を削除`} onClick={()=>nodeCallbacks.onDeleteConnection(e.id)}><Trash2 size={12}/></button></div>)}
          {r.role==="last_frame"&&data.modelId==="bytedance/seedance-2-5"&&<p>終了画像には開始画像が必要です。</p>}{r.role==="reference_images"&&data.modelId==="bytedance/seedance-2-5"&&<p>開始・終了画像とは同時に使えません。</p>}{r.enabled===false?<p>{unavailableInput(r.role)}</p>:<div className="input-connect-row">{data.connectionSources?.filter(x=>r.accepts.includes(x.type)).map(x=><button key={x.id} data-input-role={r.role} className="btn btn-sm" disabled={r.max!==null&&(data.portCounts?.[r.role]??0)>=r.max} onClick={()=>nodeCallbacks.onConnectInput(x.id,id,r.role)} title={x.preview?`${x.label}: ${x.preview}`:x.label}>{x.label}を接続{x.preview&&<small className="source-preview">{x.preview}</small>}</button>)}{!data.connectionSources?.some(x=>r.accepts.includes(x.type))&&<span className="muted">対応する出力ノードがありません</span>}</div>}
        </div>)}
      </div></NodePanel>
      <NodePanel open={settingsOpen&&(data.kind==="upload"||data.kind==="sfx"||data.kind==="video"||hasAdvancedControls(model))} title={`${data.displayLabel??data.label??kindLabel(data.kind)} ${data.kind==="upload"?"素材の操作":"詳細設定"}`} onClose={()=>setSettingsOpen(false)} returnFocus={()=>detailTriggerRef.current?.focus()}><div className="node-detail-panel nodrag" onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();setSettingsOpen(false);detailTriggerRef.current?.focus()}}}><div className="node-detail-heading">{data.kind==="upload"?"素材の操作":"詳細設定"}<button className="icon-btn" onClick={()=>setSettingsOpen(false)} aria-label="閉じる">×</button></div><>{model?<ParamControls key={`${data.modelPickerContext}:${data.modelPickerDisabled}:${data.modelId}`} id={id} model={model} data={data} advanced/>:data.kind==="upload"?<><p className="muted">{data.prompt}</p>{data.outputUrl&&<a className="btn btn-sm" href={data.outputDownloadUrl??data.outputUrl} download target="_blank" rel="noreferrer">素材をダウンロード</a>}<button className="btn btn-sm" disabled={!!data.uploadBusy||data.modelPickerDisabled} onClick={()=>nodeCallbacks.onDelete(id)}>ノードを削除</button></>:<p role="status" className="muted">モデルを選択すると詳細設定を確認できます。</p>}</>{(data.kind==="sfx"||data.kind==="video")&&<div className="sfx-detail-actions">{allRoles.length>0&&<button ref={inputTriggerRef} className="btn btn-sm nodrag" onClick={()=>{setSettingsOpen(false);openInputs()}}>入力と接続</button>}<button className="btn btn-sm nodrag" disabled={!!data.uploadBusy||data.modelPickerDisabled} onClick={()=>nodeCallbacks.onDelete(id)}>ノードを削除</button></div>}</div></NodePanel>
    </div>
  );
});

// Composition preview (API v12 "local/ffmpeg-compose" contract). Definition keys persisted in
// the preview node's parameters and read verbatim by the server composer:
//   clipOrder: string[] (ranked order; unranked upstream keeps connection order - the editor
//     materializes the full list so display and compose always agree),
//   clipVolume: Record<nodeId, 0..1>, clipMuted: Record<nodeId, boolean> (audio AND video's
//     embedded audio),
//   imageDurationSeconds / textDurationSeconds: GLOBAL still durations (0.5-60, default 3),
//   audioMode: "simultaneous" (default: all audio mixed from t=0, trimmed to the visual sum)
//     or "sequential" (audio clips concatenated in order).
// Semantics verified in the API v12 source: visual clips (video/image/text) concat in order;
// text renders as title cards (drawtext); nested preview nodes and uploads without an asset
// contribute nothing and are labeled as such here. Before this node's own run succeeds, the
// stage shows the first upstream visual for reference only (individual playback, never a fake
// composite); after a compose, the stage shows this node's actual composed output.
// Track row waveform: REAL peaks from the actual audio bytes (same decode as the
// node-level player), never random placeholder bars.
function TrackWave({ url, played }: { url: string; played: number }) {
  const { status, peaks } = usePeaks(url, 24);
  if (status === "error") return <span className="comp-wave err" title="波形を読み込めませんでした" />;
  const bars = peaks ?? new Float32Array(24);
  return (
    <span className={`comp-wave${status === "loading" ? " loading" : ""}`} aria-hidden>
      {Array.from(bars).map((v, i) => (
        <span key={i} className={`comp-wave-bar${i / bars.length <= played ? " played" : ""}`} style={{ height: `${Math.max(15, Math.round(v * 100))}%` }} />
      ))}
    </span>
  );
}

// Per-clip audio control WITHOUT the native browser audio chrome (which collapses to a
// 3-dot menu at compact widths): play/pause + live time, honoring the clip's volume/mute.
function TrackAudioControl({ url, volume, muted }: { url: string; volume: number; muted: boolean }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [playError, setPlayError] = useState(false);
  useEffect(() => {
    const el = new Audio();
    el.preload = "metadata";
    el.src = url;
    el.ontimeupdate = () => setTime(el.currentTime);
    el.onended = () => { setPlaying(false); setTime(0); };
    el.onpause = () => setPlaying(false);
    el.onplay = () => { setPlaying(true); setPlayError(false); };
    el.onerror = () => { setPlaying(false); setPlayError(true); };
    // URL replacement resets playback state (time/duration/error) for the new asset.
    setTime(0);
    setPlaying(false);
    setPlayError(false);
    ref.current = el;
    return () => { el.ontimeupdate = null; el.onended = null; el.onpause = null; el.onplay = null; el.onerror = null; el.pause(); el.removeAttribute("src"); el.load(); ref.current = null; };
  }, [url]);
  useEffect(() => {
    const el = ref.current;
    if (el) { el.volume = Math.max(0, Math.min(1, volume)); el.muted = muted; }
  }, [volume, muted]);
  return (
    <span className="comp-audio-ctl">
      <button className="comp-move nodrag" aria-label={playing ? "一時停止" : "再生"} onClick={() => {
        const el = ref.current;
        if (!el) return;
        if (el.paused) { setPlayError(false); void el.play().catch(() => { setPlaying(false); setPlayError(true); }); }
        else el.pause();
      }}>{playing ? <Pause size={11} /> : <Play size={11} />}</button>
      <TrackWave url={url} played={(() => { const el = ref.current; const d = el && Number.isFinite(el.duration) ? el.duration : 0; return d > 0 ? time / d : 0; })()} />
      <span className="comp-audio-time">{formatClock(time)}</span>
      {playError ? <span className="comp-audio-time" style={{ color: "var(--red)" }}>再生不可</span> : null}
    </span>
  );
}

function CompositionPreview({ context, modelId, disabled, id, upstream, parameters, outputUrl, outputDownloadUrl, failed, inspectorOpen,onInspectorClose,returnInspectorFocus,extras }: {inspectorOpen:boolean;onInspectorClose:()=>void;returnInspectorFocus:()=>void;extras:React.ReactNode; context?:string; modelId?:string; disabled?:boolean; failed?: boolean; id: string; upstream?: UpstreamItem[]; parameters?: Record<string, unknown>; outputUrl?: string | null; outputDownloadUrl?:string|null }) {
  const up = upstream ?? [];
  const params = parameters ?? {};
  const explicit = Array.isArray(params.clipOrder) ? (params.clipOrder as unknown[]).filter((x): x is string => typeof x === "string") : [];
  const rank = (nid: string) => { const i = explicit.indexOf(nid); return i === -1 ? Number.MAX_SAFE_INTEGER : i; };
  const ordered = [...up].sort((a, b) => rank(a.id) - rank(b.id));
  const volumes = (params.clipVolume ?? {}) as Record<string, number>;
  const muted = (params.clipMuted ?? {}) as Record<string, boolean>;
  const imageSec = typeof params.imageDurationSeconds === "number" && Number.isFinite(params.imageDurationSeconds) ? Math.min(60, Math.max(0.5, params.imageDurationSeconds)) : 3;
  const textSec = typeof params.textDurationSeconds === "number" && Number.isFinite(params.textDurationSeconds) ? Math.min(60, Math.max(0.5, params.textDurationSeconds)) : 3;
  const audioMode = params.audioMode === "sequential" ? "sequential" : "simultaneous";
  const setSeconds = (key: "imageDurationSeconds" | "textDurationSeconds", v: number) => {
    if (!Number.isFinite(v)) return;
    nodeCallbacks.onParamChange(id, key, Math.min(60, Math.max(0.5, v)), context,modelId);
  };
  const move = (nid: string, dir: -1 | 1) => {
    const ids = ordered.map((u) => u.id);
    const i = ids.indexOf(nid);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    nodeCallbacks.onParamChange(id, "clipOrder", ids, context,modelId);
  };
  const setVolume = (nid: string, v: number) => nodeCallbacks.onParamChange(id, "clipVolume", { ...volumes, [nid]: v }, context,modelId);
  const setMuted = (nid: string, m: boolean) => nodeCallbacks.onParamChange(id, "clipMuted", { ...muted, [nid]: m }, context,modelId);
  // REAL media durations probed from the actual files (metadata only) - never estimated.
  // Still clips (image/text) use the configured global seconds; unknown = duration stays undefined.
  const [mediaDur, setMediaDur] = useState<Record<string, number>>({});
  const probedUrl = useRef<Record<string, string>>({});
  const [probeState, setProbeState] = useState<Record<string, "loading" | "unavailable">>({});
  const [probeNonce, setProbeNonce] = useState(0);
  // Stage playback position -> ruler playhead. The stage previews ONE source clip
  // (individual playback, never a fake composite), so the playhead is clamped to
  // that clip's own segment of the planned timeline.
  const [stagePos, setStagePos] = useState<{ t: number; d: number } | null>(null);
  const probeKey = `${probeNonce}:` + ordered.filter((u) => u.media === "video" || u.media === "audio").map((u) => `${u.id}:${u.url ?? ""}`).join("|");
  useEffect(() => {
    let live = true;
    const media = ordered.filter((u) => u.media === "video" || u.media === "audio");
    const valid = new Map(media.filter((u) => u.url).map((u) => [u.id, u.url]));
    // Removal and replacement both invalidate cached seconds, including null/empty URLs.
    setMediaDur((m) => Object.fromEntries(Object.entries(m).filter(([id]) => valid.has(id) && probedUrl.current[id] === valid.get(id))));
    const states: Record<string, "loading" | "unavailable"> = {};
    for (const u of media) {
      if (!u.url) states[u.id] = "unavailable";
      else if (probedUrl.current[u.id] !== u.url || mediaDur[u.id] === undefined) states[u.id] = "loading";
    }
    setProbeState(states);
    const elements: HTMLMediaElement[] = [];
    for (const u of media) {
      if (!u.url) { delete probedUrl.current[u.id]; continue; }
      if (mediaDur[u.id] !== undefined && probedUrl.current[u.id] === u.url) continue;
      const url = u.url;
      const el = document.createElement(u.media === "video" ? "video" : "audio");
      elements.push(el);
      el.preload = "metadata";
      const unavailable = () => { if (live) {
        setMediaDur((m) => { const n = { ...m }; delete n[u.id]; return n; });
        setProbeState((m) => ({ ...m, [u.id]: "unavailable" }));
      } };
      el.onerror = unavailable;
      el.onloadedmetadata = () => {
        if (!live) return;
        if (!Number.isFinite(el.duration) || el.duration <= 0) { unavailable(); return; }
        probedUrl.current[u.id] = url;
        setMediaDur((m) => ({ ...m, [u.id]: el.duration }));
        setProbeState((m) => { const n = { ...m }; delete n[u.id]; return n; });
      };
      el.src = url;
    }
    return () => { live = false; for (const el of elements) { el.onloadedmetadata = null; el.onerror = null; el.removeAttribute("src"); el.load(); } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [probeKey]);
  // duration of a visual clip on the composed timeline (undefined = not yet probed)
  const visualDur = (u: UpstreamItem): number | undefined =>
    u.media === "video" ? mediaDur[u.id] : u.media === "image" ? imageSec : u.media === "audio" ? undefined : textSec;
  const own = typeof outputUrl === "string" && outputUrl ? outputUrl : null;
  // First clip in the ORDERED visual sequence (clipOrder) - not "first video": the stage
  // must show the same clip the composed timeline starts with (lead-found ordering bug).
  const stage = own ? { id: "__own__", media: "video" as const, url: own } : ordered.find((u) => (u.media === "video" || u.media === "image") && u.url) ?? null;
  const running = up.some((u) => u.running);
  const tracks = [
    { label: "映像", items: ordered.filter((u) => u.media === "video" || u.media === "image") },
    { label: "音声", items: ordered.filter((u) => u.media === "audio") },
    { label: "テキスト", items: ordered.filter((u) => u.media !== "video" && u.media !== "image" && u.media !== "audio") },
  ].filter((t) => t.items.length);
  return (
    <div className="comp">
      {stage ? (
        stage.media === "video" ? (
          <VideoPlayer key={`stage:${stage.id}`} url={stage.url??""} downloadUrl={own?outputDownloadUrl:null} volume={own?1:Math.max(0,Math.min(1,volumes[stage.id]??1))} muted={own?false:!!muted[stage.id]} onPosition={setStagePos}/>
        ) : <img src={stage.url ?? undefined} alt="" />
      ) : (
        <span className="muted comp-stage-empty" style={{ padding: "12px 0", display: "block" }}>
          <VideoIcon size={16} aria-hidden="true"/>
          {failed ? "合成結果は保存されていません。" : running ? "上流が生成中です…" : "まだ合成結果がありません。"}
        </span>
      )}
      <NodePanel forceDialog open={inspectorOpen} title="合成の設定・入力" onClose={onInspectorClose} returnFocus={returnInspectorFocus}><div className="comp-inspector nodrag">
      {(() => {
        // Honest timecode ruler: only real durations (probed metadata or configured still
        // seconds). Hidden while any visual clip's duration is unknown - never estimated.
        const timeline = ordered.filter((u) => u.media !== "audio");
        const durs = timeline.map((u) => visualDur(u));
        if (!timeline.length || !durs.every((d) => typeof d === "number" && (d as number) > 0)) return null;
        const total = durs.reduce((a, b) => (a ?? 0) + (b ?? 0), 0) ?? 0;
        if (total <= 0) return null;
        const step = [0.5, 1, 2, 5, 10, 15, 30, 60].find((v) => total / v <= 12) ?? 120;
        const fmt = (sec: number) => `${Math.floor(sec / 60)}:${(sec % 60).toFixed(sec % 1 ? 1 : 0).padStart(sec % 1 ? 4 : 2, "0")}`;
        const ticks: number[] = [];
        for (let t = 0; t <= total + 1e-6; t += step) ticks.push(t);
        // Playhead: composed output maps onto the whole ruler; a single-source stage
        // preview maps onto only that clip's own segment (never implying combined playback).
        let playheadFrac: number | null = null;
        if (stage && stagePos && stagePos.d > 0) {
          if (own) {
            playheadFrac = Math.min(1, stagePos.t / Math.max(1e-6, total));
          } else {
            const si = timeline.findIndex((u) => u.id === stage.id);
            if (si >= 0) {
              const before = durs.slice(0, si).reduce((a, b) => (a ?? 0) + (b ?? 0), 0) ?? 0;
              const segDur = (durs[si] ?? 0) as number;
              playheadFrac = (before + Math.min(stagePos.t, segDur)) / total;
            }
          }
        }
        return (
          <div className="comp-ruler">
            {ticks.map((t, i) => <span key={t} className={`comp-ruler-tick${i === ticks.length - 1 ? " end" : ""}`} style={{ left: `${(t / total) * 100}%` }}>{fmt(t)}</span>)}
            {playheadFrac !== null && <span className="comp-playhead" style={{ left: `${playheadFrac * 100}%` }} aria-hidden />}
          </div>
        );
      })()}
      <details className="comp-options nodrag"><summary>合成の設定</summary><div className="comp-def-row nodrag">
        <label title="画像クリップ1枚あたりの表示時間（全体設定）">画像
          <span>3秒（現在対応）</span>
          {params.imageDurationSeconds !== undefined && params.imageDurationSeconds !== 3 && <span role="status" className="err-line">保存済みの値: {String(params.imageDurationSeconds)}秒（現在未対応） <button disabled={disabled} className="btn btn-sm nodrag" onClick={() => setSeconds("imageDurationSeconds", 3)}>3秒に変更</button></span>}
        </label>
        <label title="テキスト（タイトルカード）1件あたりの表示時間（全体設定）">テキスト
          <span>3秒（現在対応）</span>
          {params.textDurationSeconds !== undefined && params.textDurationSeconds !== 3 && <span role="status" className="err-line">保存済みの値: {String(params.textDurationSeconds)}秒（現在未対応） <button disabled={disabled} className="btn btn-sm nodrag" onClick={() => setSeconds("textDurationSeconds", 3)}>3秒に変更</button></span>}
        </label>
        <label title="同時: すべての音声を先頭からミックス（映像の合計時間に合わせる） / 順次: 音声クリップを順番に連結">音声
          <OptionMenu key={context} disabled={disabled} title="合成の音声モード" value={audioMode} onChange={(e) => nodeCallbacks.onParamChange(id, "audioMode", e.target.value, context,modelId)}>
            <option value="simultaneous">同時にミックス</option>
            <option value="sequential">順番に連結</option>
          </OptionMenu>
        </label>
        <button disabled={disabled} className="comp-reload nodrag" title="各クリップの実際の長さを読み直します" onClick={() => { setMediaDur({}); probedUrl.current = {}; setProbeNonce((n) => n + 1); }}>
          <RefreshCw size={11} /> 再読み込み
        </button>
      </div></details>
      <div className="comp-tracks">
        {tracks.map((t) => (
          <div key={t.label} className="comp-track">
            <span className="comp-track-label">{t.label}</span>
            <div className="comp-track-items">
              {t.items.map((u) => {
                const excluded = u.kind === "preview" || (u.kind === "upload" && !u.url);
                return (
                <details key={u.id} aria-label={`${nodeIdentity(u.id,u.label)} クリップ設定`} className={`comp-chip${u.stale ? " stale" : ""}${u.media === "audio" ? " audio" : ""}`} title={`${u.label}${u.stale ? "（要再生成）" : ""}${excluded ? "（合成に含まれません）" : ""}`}>
                  <summary className="comp-clip-summary"><span className="comp-clip-color"/><span>{nodeIdentity(u.id,u.label)}{u.stale?"・要再生成":""}{excluded?"・対象外":""}</span><small>{u.media==="audio"?(mediaDur[u.id]!==undefined?`${Math.round(mediaDur[u.id]*10)/10}秒`:probeState[u.id]==="unavailable"?"長さ不明":"確認中"):(visualDur(u)!==undefined?`${Math.round(visualDur(u)!*10)/10}秒`:"長さ不明")}</small></summary>
                  <div className="comp-clip-controls">
                  {u.media === "audio" ? (
                    <>
                      <span className="chip-row">
                        <button className="comp-move nodrag" aria-label="前へ" disabled={disabled||ordered.findIndex((x) => x.id === u.id) === 0} onClick={() => move(u.id, -1)}><ChevronLeft size={11} /></button>
                        <span className="comp-chip-label">{u.text ? u.text.slice(0, 24) : u.label}{u.stale ? "・要再生成" : ""}{excluded ? "・合成に含まれません" : ""}{mediaDur[u.id] !== undefined ? `・${Math.round(mediaDur[u.id] * 10) / 10}秒` : probeState[u.id] === "loading" ? "・長さを確認中" : probeState[u.id] === "unavailable" ? "・長さ不明" : ""}</span>
                        <button className="comp-move nodrag" aria-label="後ろへ" disabled={disabled||ordered.findIndex((x) => x.id === u.id) === ordered.length - 1} onClick={() => move(u.id, 1)}><ChevronRight size={11} /></button>
                      </span>
                      <span className="chip-row">
                        {u.url ? <TrackAudioControl url={u.url} volume={Math.max(0, Math.min(1, volumes[u.id] ?? 1))} muted={!!muted[u.id]} /> : null}
                        {u.url ? (
                          <>
                            <button disabled={disabled} className="comp-move nodrag" aria-label={muted[u.id] ? "ミュート解除" : "ミュート"} onClick={() => setMuted(u.id, !muted[u.id])}>{muted[u.id] ? <VolumeX size={11} /> : <Volume2 size={11} />}</button>
                            <input disabled={disabled} className="nodrag" type="range" min={0} max={100} value={Math.round((volumes[u.id] ?? 1) * 100)} title={`音量 ${Math.round((volumes[u.id] ?? 1) * 100)}%`}
                              onChange={(e) => setVolume(u.id, Number(e.target.value) / 100)} />
                          </>
                        ) : null}
                      </span>
                    </>
                  ) : (
                    <>
                      <button className="comp-move nodrag" aria-label="前へ" disabled={disabled||ordered.findIndex((x) => x.id === u.id) === 0} onClick={() => move(u.id, -1)}><ChevronLeft size={11} /></button>
                      {u.media === "video" && u.url ? <video className="comp-thumb" src={u.url} muted playsInline preload="metadata" /> : null}
                      {u.media === "image" && u.url ? <img className="comp-thumb" src={u.url} alt="" /> : null}
                      {u.media !== "video" && u.media !== "image" ? <span className="comp-thumb text-swatch">{(u.text ?? u.label).slice(0, 2)}</span> : null}
                      {u.media === "video" && u.url ? (
                        <>
                          <button disabled={disabled} className="comp-move nodrag" aria-label={muted[u.id] ? "ミュート解除" : "ミュート"} title="動画の音声" onClick={() => setMuted(u.id, !muted[u.id])}>{muted[u.id] ? <VolumeX size={11} /> : <Volume2 size={11} />}</button>
                          <input disabled={disabled} className="nodrag" type="range" min={0} max={100} value={Math.round((volumes[u.id] ?? 1) * 100)} style={{ width: 52 }} title={`音量 ${Math.round((volumes[u.id] ?? 1) * 100)}%`}
                            onChange={(e) => setVolume(u.id, Number(e.target.value) / 100)} />
                        </>
                      ) : null}
                      <span className="comp-chip-label">{u.text ? u.text.slice(0, 24) : u.label}{u.stale ? "・要再生成" : ""}{excluded ? "・合成に含まれません" : ""}{(() => { const d = visualDur(u); return d !== undefined ? `・${Math.round(d * 10) / 10}秒` : probeState[u.id] === "loading" ? "・長さを確認中" : probeState[u.id] === "unavailable" ? "・長さ不明" : ""; })()}</span>
                      <button className="comp-move nodrag" aria-label="後ろへ" disabled={disabled||ordered.findIndex((x) => x.id === u.id) === ordered.length - 1} onClick={() => move(u.id, 1)}><ChevronRight size={11} /></button>
                    </>
                  )}
                  </div>
                </details>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <p className="muted" style={{ fontSize: 10, margin: "2px 8px 6px", lineHeight: 1.5 }}>
        {own
          ? "このノードの合成済み出力です。順序・秒数・音量を変更すると「要再生成」になり、再実行で作り直します。"
          : "表示は上流の最初の映像・画像です（合成前の参考・個別再生）。実行すると、映像は順番に連結、テキストはタイトルカード、音声は上の設定どおりに合成されます（無料のローカル合成）。"}
      </p>
      {extras}</div></NodePanel>
      {ordered.some((u) => u.url && probeState[u.id] === "unavailable") ? (
        <p className="muted" role="status" style={{ fontSize: 10, margin: "2px 8px 6px", lineHeight: 1.5 }}>
          {ordered.filter((u) => u.url && probeState[u.id] === "unavailable").map((u) => u.label).join("、")}: 長さ不明。メディアを読み込めません。再読み込みで確認できます。
        </p>
      ) : null}
    </div>
  );
}

function placeholder(kind: string): string {
  switch (kind) {
    case "image": return "画像を説明してください…（編集モデルもここ）";
    case "video": return "動画を説明してください…";
    case "voice": return "読み上げる文章を入力…";
    case "sfx": return "効果音を説明してください…";
    case "bgm": return "曲の雰囲気を説明してください…";
    case "llm": return "指示を入力…";
    case "text": return "テキストを入力…";
    case "preview": return "合成メモ（任意）…";
    default: return "";
  }
}

export const nodeTypes = { studio: StudioNode };
