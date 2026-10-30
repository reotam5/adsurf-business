import { Fragment, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, ArrowUpRight, ChevronDown, ChevronUp, Clock3, Clapperboard, Download, Gauge, Globe, ImagePlus, LoaderCircle, Paperclip, RectangleHorizontal, Share2, Smartphone, Sparkles, X } from "lucide-react";
import { t } from "./i18n";
import {useCreationJourney} from "./creation-journey";
import { PlanUpgradeDialog } from "./plan-upgrade-dialog";

type Props={project:any;hasActivePlan:boolean;onGenerate:(resolution:string)=>Promise<void>;onCredits:(detail?:any)=>void;onProjectUpdated?:()=>void};
type VideoResolution="480p"|"720p"|"1080p";
const validVideoResolution=(value:any):VideoResolution=>["480p","720p","1080p"].includes(String(value))?String(value) as VideoResolution:"480p";
const displayAudioTags=(value:any)=>{const text=String(value??"").trim();if(!text)return "";return /^(?:\s*\[[^\]]+\]\s*)+$/.test(text)?text:`[${text.replace(/[\[\]]/g,"").trim()}]`};
const renderAudioScript=(value:string)=>value.split(/(\[[^\]]+\])/g).filter(Boolean).map((part,index)=>part.startsWith("[")&&part.endsWith("]")?<span className="scene-audio-tag" key={index}>{part}</span>:<Fragment key={index}>{part}</Fragment>);
type Message={role:"user"|"assistant";text:string;createdAt?:string;assetIds?:string[];assetPreviews?:string[];requestId?:string;retryable?:boolean;planSnapshot?:any;videoGenerationId?:string;videoReviewForGenerationId?:string};
type PendingChat={requestId:string;text:string;assetIds:string[];createdAt:string;partialText:string;startedAt:number};
type StagedAttachment={file:File;previewUrl:string};
const pendingChatKey=(id:string)=>`adsurf:pending-chat:${id}`;
const readPendingChat=(id:string):PendingChat|null=>{try{const value=JSON.parse(localStorage.getItem(pendingChatKey(id))??"null");return value&&typeof value.requestId==="string"?value:null}catch{return null}};
const savePendingChat=(id:string,value:PendingChat|null)=>{try{if(value)localStorage.setItem(pendingChatKey(id),JSON.stringify(value));else localStorage.removeItem(pendingChatKey(id))}catch{}};
const planSnapshotFromProject=(project:any)=>{
 if(!project?.brief||!Array.isArray(project.shots)||!project.shots.length)return null;
 const content=project.brief.content??{};
 return{
  brief:{id:project.brief.id,version:project.brief.version,content:{summary:content.summary,hook:content.hook,videoReferenceSelection:content.videoReferenceSelection}},
  shots:project.shots.map((shot:any)=>({id:shot.id,sequence:shot.sequence,title:shot.title,shotType:shot.shotType,duration:shot.duration,dialogue:shot.dialogue,voLine:shot.voLine,onCameraLine:shot.onCameraLine,audioScript:shot.audioScript,voiceDirection:shot.voiceDirection,sfxPrompt:shot.sfxPrompt,onScreenText:shot.onScreenText,cameraAngle:shot.cameraAngle,cameraMove:shot.cameraMove,visualDirection:shot.visualDirection,rollPlan:shot.rollPlan,audioDirection:shot.audioDirection,hookDialogue:shot.hookDialogue})),
  project:{targetDuration:project.project?.targetDuration},
  notebook:{projectContext:{aspectRatio:project.notebook?.projectContext?.aspectRatio}}
 };
};
const attachCurrentPlanSnapshot=(messages:Message[],project:any,context:any)=>{
 const snapshot=planSnapshotFromProject(project);if(!snapshot)return messages;
 const planRequestId=String(context?.planUpdatedRequestId??context?.planCreatedRequestId??"");
 if(messages.some(message=>message.role==="assistant"&&message.planSnapshot&&(planRequestId?message.requestId===planRequestId:message.planSnapshot.brief?.id===snapshot.brief.id&&message.planSnapshot.brief?.version===snapshot.brief.version)))return messages;
 let target=planRequestId?messages.findIndex(message=>message.role==="assistant"&&message.requestId===planRequestId):-1;
 if(target<0)for(let i=messages.length-1;i>=0;i--)if(messages[i].role==="assistant"&&/企画|広告動画|plan/i.test(messages[i].text)){target=i;break}
 if(target<0)for(let i=messages.length-1;i>=0;i--)if(messages[i].role==="assistant"){target=i;break}
 if(target<0)return messages;
 return messages.map((message,index)=>index===target?{...message,planSnapshot:snapshot}:message);
};
const ChatMarkdown=lazy(()=>import("./chat-markdown"));
function ChatVideoGeneration({generation,aspectRatio}:{generation:any;aspectRatio?:string}){
 const [url,setUrl]=useState("");
 const [loading,setLoading]=useState(false);
 const [loadError,setLoadError]=useState("");
 const [previewRetry,setPreviewRetry]=useState(0);
 const [mediaReady,setMediaReady]=useState(false);
 const [downloading,setDownloading]=useState(false);
 const [downloadError,setDownloadError]=useState("");
 const [shareOpen,setShareOpen]=useState(false);
 const [shareFile,setShareFile]=useState<File|null>(null);
 const [shareLoading,setShareLoading]=useState(false);
 const [shareError,setShareError]=useState("");
 const shareFileRef=useRef<File|null>(null);
 useEffect(()=>{setUrl("");setLoadError("");setMediaReady(false);shareFileRef.current=null;setShareFile(null);if(generation?.state!=="complete")return;setLoading(false);setUrl(`/api/generations/${encodeURIComponent(generation.id)}/file?preview=1&retry=${previewRetry}`);const timer=window.setTimeout(()=>setLoadError("動画の読み込みに時間がかかっています。再読み込みするか、ダウンロードして確認できます。"),20000);return()=>window.clearTimeout(timer)},[generation?.id,generation?.state,previewRetry]);
 useEffect(()=>{if(mediaReady)setLoadError("")},[mediaReady]);
 useEffect(()=>{if(!shareOpen)return;const onKey=(event:KeyboardEvent)=>{if(event.key==="Escape")setShareOpen(false)};document.addEventListener("keydown",onKey);return()=>document.removeEventListener("keydown",onKey)},[shareOpen]);
 const fetchVideoFile=async()=>{if(shareFileRef.current)return shareFileRef.current;const response=await fetch(`/api/generations/${generation.id}/file`,{credentials:"include",cache:"no-store"});if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error??t("chat.video.fileError"))}const blob=await response.blob();const file=new File([blob],`adsurf-video-${String(generation.id).slice(0,8)}.mp4`,{type:blob.type||"video/mp4"});shareFileRef.current=file;setShareFile(file);return file};
 const downloadVideo=async()=>{if(downloading)return;setDownloading(true);setDownloadError("");try{const file=await fetchVideoFile();const objectUrl=URL.createObjectURL(file);const anchor=document.createElement("a");anchor.href=objectUrl;anchor.download=file.name;anchor.style.display="none";document.body.appendChild(anchor);anchor.click();anchor.remove();window.setTimeout(()=>URL.revokeObjectURL(objectUrl),60000)}catch(error:any){setDownloadError(error.message??t("chat.video.downloadError"))}finally{setDownloading(false)}};
 const openShare=()=>{setShareOpen(true);setShareError("");if(shareFileRef.current){setShareFile(shareFileRef.current);return}if(typeof navigator==="undefined"||typeof navigator.share!=="function"){setShareFile(null);return}setShareLoading(true);void fetchVideoFile().catch((error:any)=>setShareError(error.message??t("chat.video.fileError"))).finally(()=>setShareLoading(false))};
 const canShareVideo=!!shareFile&&typeof navigator!=="undefined"&&typeof navigator.share==="function"&&typeof navigator.canShare==="function"&&navigator.canShare({files:[shareFile]});
 const shareToApps=async()=>{if(!shareFile)return;if(!canShareVideo){setShareError(t("chat.video.shareUnsupported"));return}setShareError("");try{await navigator.share({files:[shareFile],title:t("chat.video.shareTitle"),text:t("chat.video.shareText")})}catch(error:any){if(error?.name!=="AbortError")setShareError(t("chat.video.shareError"))}};
 const active=["queued","generating"].includes(String(generation?.state??""));const ratio=String(aspectRatio??"").replace(":"," / ");
 const shareTargets=[{label:"Instagram",href:"https://www.instagram.com/create/select/"},{label:"TikTok",href:"https://www.tiktok.com/upload"},{label:"YouTube",href:"https://www.youtube.com/upload"},{label:"X",href:"https://x.com/compose/post"}];
 return <>
  <article className="chat-video-generation" aria-live="polite">
   {active?<>
    <div className="chat-video-generation-heading"><LoaderCircle size={17} className="spin"/><div><b>{t("chat.ad842390")}</b><span>{generation?.providerState==="saving"?t("chat.video.saving"):generation?.providerState==="selecting_references"?t("chat.e313b117"):generation?.state==="queued"?t("chat.92a27278"):t("chat.164453ec")}</span></div></div>
    <small>{generation?.resolution??"480p"}{t("chat.98f56e19")}</small>
   </>:generation?.state==="complete"?<>
    <div className="chat-video-generation-heading"><Clapperboard size={17}/><div><b>{t("chat.002b2fde")}</b><span>{generation?.resolution??""} {t("chat.6851faa4")}</span></div></div>
    {loading?<div className="chat-video-loading"><LoaderCircle size={16} className="spin"/> {t("chat.7cc6acae")}</div>:url?<video controls playsInline preload="auto" src={url} onLoadedData={()=>{setMediaReady(true);setLoadError("")}} onError={()=>setLoadError("動画を再生できませんでした。再読み込みするか、ダウンロードして確認してください。")} style={ratio?{aspectRatio:ratio}:undefined} aria-label={t("chat.177ff8f4")}/>:<div className="chat-video-load-error">{loadError||t("chat.ea927dda")}</div>}
    {loadError&&!mediaReady&&<div className="chat-video-load-error" role="status">{loadError} <button type="button" className="secondary-button" onClick={()=>setPreviewRetry(value=>value+1)}>再読み込み</button></div>}
    <div className="chat-video-studio-handoff"><a className="primary-button" href={`?tab=studio&importGeneration=${encodeURIComponent(generation.id)}`}>スタジオでこの動画を編集</a><small>完成動画を1本のクリップとして開きます。元の字幕や音声は分離されません。</small></div><div className="chat-video-actions"><button type="button" className="secondary-button" onClick={()=>void downloadVideo()} disabled={downloading}>{downloading?<LoaderCircle size={15} className="spin"/>:<Download size={15}/>}{downloading?t("chat.video.downloadStarting"):t("chat.video.download")}</button><button type="button" className="primary-button" onClick={openShare}><Share2 size={15}/>{t("chat.video.share")}</button></div>
    {downloadError&&<div className="chat-video-action-error" role="alert">{downloadError}</div>}
   </>:generation?.state==="failed"?<div className="chat-video-generation-heading failed"><Clapperboard size={17}/><div><b>{t("chat.1e161a86")}</b><span>{generation?.errorMessage||t("chat.e17ed2a9")}</span></div></div>:null}
  </article>
  {shareOpen&&<div className="video-share-scrim" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)setShareOpen(false)}}><section className="video-share-dialog" role="dialog" aria-modal="true" aria-labelledby="video-share-title"><button type="button" className="image-preview-close" aria-label={t("chat.3da5c185")} onClick={()=>setShareOpen(false)}><X size={19}/></button><div className="video-share-heading"><span className="next-icon"><Share2 size={17}/></span><div><small>{t("chat.video.shareEyebrow")}</small><h2 id="video-share-title">{t("chat.video.shareTitle")}</h2></div></div><p>{t("chat.video.shareDescription")}</p>{typeof navigator!=="undefined"&&typeof navigator.share==="function"&&<button type="button" className="primary-button video-share-native" onClick={()=>void shareToApps()} disabled={shareLoading||!canShareVideo}>{shareLoading?<LoaderCircle size={16} className="spin"/>:<Share2 size={16}/>}{shareLoading?t("chat.video.sharePreparing"):t("chat.video.shareToApps")}</button>}{shareLoading&&<div className="video-share-status" role="status"><LoaderCircle size={14} className="spin"/>{t("chat.video.shareLoading")}</div>}{((typeof navigator==="undefined"||typeof navigator.share!=="function")||!!shareFile&&!canShareVideo)&&!shareLoading&&<div className="video-share-status">{t("chat.video.shareUnsupported")}</div>}{shareError&&<div className="chat-video-action-error" role="alert">{shareError}</div>}<div className="video-share-platforms" aria-label={t("chat.video.platforms")}>{shareTargets.map(target=><a key={target.label} href={target.href} target="_blank" rel="noreferrer"><span><b>{target.label}</b><small>{t("chat.video.openPlatform")}</small></span><ArrowUpRight size={15}/></a>)}</div><div className="video-share-footer"><button type="button" className="secondary-button" onClick={()=>void downloadVideo()} disabled={downloading}>{downloading?<LoaderCircle size={15} className="spin"/>:<Download size={15}/>}{downloading?t("chat.video.downloadStarting"):t("chat.video.download")}</button><button type="button" className="secondary-button" onClick={()=>setShareOpen(false)}>{t("chat.video.close")}</button></div></section></div>}
 </>;
}
type CatalogOption={label:string;description:string;media?:string;voiceId?:string;grokVoiceId?:string;slug?:string};
const creators:CatalogOption[]=[
 {label:t("chat.49d1aba0"),description:t("chat.9a5ee4e3"),media:"/catalog/creator-mio-v4.jpg",voiceId:"EXAVITQu4vr4xnSDxMaL",grokVoiceId:"carina",slug:"mio"},
 {label:t("chat.creator.nana.label"),description:t("chat.creator.nana.description"),media:"/catalog/creator-nana-v1.jpg",voiceId:"EXAVITQu4vr4xnSDxMaL",grokVoiceId:"carina",slug:"nana"},
 {label:t("chat.20fc838c"),description:t("chat.0f29bb9b"),media:"/catalog/creator-hina-v4.jpg",voiceId:"cgSgspJ2msm6clMCkdW9",grokVoiceId:"iris",slug:"hina"},
 {label:t("chat.27c94a11"),description:t("chat.246a4bb3"),media:"/catalog/creator-ren-v4.jpg",voiceId:"iP95p4xoKVk53GoZ742B",grokVoiceId:"castor",slug:"ren"},
 {label:t("chat.22843588"),description:t("chat.bdb9b3a2"),media:"/catalog/creator-sora-v4.jpg",voiceId:"EXAVITQu4vr4xnSDxMaL",grokVoiceId:"carina",slug:"sora"},
 {label:t("chat.12d2f94c"),description:t("chat.eea3a8ca"),media:"/catalog/creator-yui-v4.jpg",voiceId:"cgSgspJ2msm6clMCkdW9",grokVoiceId:"iris",slug:"yui"},
 {label:t("chat.3e5a09cb"),description:t("chat.36db0472"),media:"/catalog/creator-kai-v4.jpg",voiceId:"iP95p4xoKVk53GoZ742B",grokVoiceId:"castor",slug:"kai"},
 {label:t("chat.acb1b5ad"),description:t("chat.365ba577"),media:"/catalog/creator-mei-v4.jpg",voiceId:"iP95p4xoKVk53GoZ742B",grokVoiceId:"castor",slug:"mei"}
];
const hooks:CatalogOption[]=[
 {label:t("chat.ce3efdb3"),description:t("chat.d189742e"),media:"/catalog/options/hook-hit-v1.jpg",slug:"hit"},
 {label:t("chat.92122fad"),description:t("chat.355f3f71"),media:"/catalog/options/hook-spicy-v1.jpg",slug:"spicy"},
 {label:t("chat.059b013f"),description:t("chat.10a79cb1"),media:"/catalog/options/hook-interview-v1.jpg",slug:"interview"},
 {label:t("chat.3ce2fcf7"),description:t("chat.fc894e0a"),media:"/catalog/options/hook-object-mic-v1.jpg",slug:"object-mic"},
 {label:t("chat.1b4cd0a5"),description:t("chat.ae3a6e13"),media:"/catalog/options/hook-camera-bump-v1.jpg",slug:"camera-bump"}
];
const styles:CatalogOption[]=[
 {label:t("chat.cbb83ab8"),description:t("chat.5c586d9c"),media:"/catalog/options/style-ugc-v1.jpg",slug:"ugc"},
 {label:t("chat.2fdcba0c"),description:t("chat.e3b91f14"),media:"/catalog/options/style-live-v1.jpg",slug:"live"},
 {label:t("chat.4ae4cdcf"),description:t("chat.a85b2516"),media:"/catalog/options/style-motion-v1.jpg",slug:"motion"}
];
const formats:CatalogOption[]=[
 {label:t("chat.d3a2b238"),description:t("chat.fd7ff5d2"),media:"/catalog/options/format-howto-v1.jpg",slug:"howto"},
 {label:t("chat.46f98796"),description:t("chat.ae27018a"),media:"/catalog/options/format-review-v1.jpg",slug:"review"},
 {label:t("chat.86679ae2"),description:t("chat.1ad5a56f"),media:"/catalog/options/format-problem-v1.jpg",slug:"problem"},
 {label:t("chat.07e07015"),description:t("chat.dbd6a33c"),media:"/catalog/options/format-unbox-v1.jpg",slug:"unbox"},
 {label:t("chat.9cb8d6ab"),description:t("chat.1586b876"),media:"/catalog/options/format-compare-v1.jpg",slug:"compare"},
 {label:t("chat.755b6b19"),description:t("chat.ba9e71fc"),media:"/catalog/options/format-asmr-v1.jpg",slug:"asmr"}
];
const textOptions:Record<string,CatalogOption[]>={
 length:[t("chat.855b0c09"),t("chat.406e1ddf"),t("chat.785fde11")].map(label=>({label,description:""})),
 ratio:[{label:t("chat.28e645eb"),description:""},{label:t("chat.214d0725"),description:""}],
 pace:[t("chat.4c680780"),t("chat.3d671496"),t("chat.9de8fe43"),t("chat.d8d3ffad")].map(label=>({label,description:""}))
};
const catalogSvg=(group:string,slug:string)=>{
 const palette:Record<string,[string,string,string]>={ugc:["#f2c6b6","#f8eee7","#6e776a"],live:["#d8c8b3","#f4efe7","#69584b"],clay:["#f0a787","#fff0d6","#d7745b"],"2d":["#efb849","#f8eac2","#6b7cae"],"3d":["#92b7c5","#d9eef0","#4d7481"],motion:["#df6848","#f5ebe5","#332e2b"],result:["#f1c14c","#fdf0c9","#534845"],interrupt:["#db6451","#f4ded6","#3c3b55"],problem:["#7e92a5","#e8edf0","#41464d"],texture:["#b96e88","#f3dce5","#5c3e4b"]};
 const [accent,bg,ink]=palette[slug]??["#d98b70","#f8eee7","#574840"];
 const motifs:Record<string,string>={
  result:"<circle cx='150' cy='90' r='44' fill='white' opacity='.85'/><path d='M150 37v-18m0 142v-18m-53-53H79m142 0h-18' stroke='white' stroke-width='6'/>",
  interrupt:"<path d='M52 145L158 37l70 45-108 74z' fill='white' opacity='.78'/><path d='M49 39l27 24m105 52 27 24' stroke='white' stroke-width='7'/>",
  problem:"<rect x='70' y='43' width='160' height='95' rx='14' fill='white' opacity='.8'/><path d='M91 75h116m-116 21h84m-84 21h103' stroke='${ink}' stroke-width='7' opacity='.65'/>",
  texture:"<circle cx='150' cy='90' r='58' fill='white' opacity='.75'/><circle cx='150' cy='90' r='39' fill='${accent}'/><circle cx='150' cy='90' r='17' fill='white' opacity='.6'/>",
  ugc:"<rect x='112' y='24' width='76' height='132' rx='18' fill='none' stroke='white' stroke-width='6'/><circle cx='150' cy='75' r='22' fill='white' opacity='.8'/><path d='M119 137q31-48 62 0' fill='white' opacity='.75'/>",
  live:"<path d='M67 145h166M88 145l35-72h54l35 72' fill='white' opacity='.78'/><circle cx='150' cy='58' r='22' fill='${accent}'/>",
  clay:"<circle cx='150' cy='90' r='55' fill='white' opacity='.8'/><circle cx='131' cy='78' r='15' fill='${accent}'/><circle cx='168' cy='105' r='20' fill='${bg}'/>",
  "2d":"<path d='M49 143l55-91 43 60 36-42 68 73z' fill='white' opacity='.8'/><circle cx='202' cy='48' r='17' fill='${accent}'/>",
  "3d":"<circle cx='150' cy='87' r='53' fill='white' opacity='.75'/><ellipse cx='150' cy='103' rx='38' ry='23' fill='${accent}'/><path d='M122 68q28-25 56 0' fill='none' stroke='${ink}' stroke-width='6' opacity='.5'/>",
  motion:"<rect x='55' y='48' width='168' height='18' rx='9' fill='white'/><rect x='55' y='83' width='112' height='13' rx='6' fill='white' opacity='.7'/><circle cx='191' cy='125' r='27' fill='${accent}'/>",
 };
 const formatMotifs:Record<string,string>={review:"<circle cx='150' cy='58' r='24' fill='white' opacity='.8'/><rect x='121' y='90' width='58' height='65' rx='16' fill='white' opacity='.75'/><path d='M63 140h42m90-80 38 38' stroke='white' stroke-width='7'/>",tour:"<path d='M48 145V68l51-28 51 28v77zm105 0V59l45-22 45 22v86z' fill='white' opacity='.76'/><rect x='83' y='92' width='23' height='53' fill='${accent}'/>",food:"<ellipse cx='150' cy='110' rx='69' ry='38' fill='white' opacity='.85'/><ellipse cx='150' cy='99' rx='45' ry='23' fill='${accent}'/>",unbox:"<path d='M82 73l68-32 68 32-68 34zm0 0v69l68 33v-68m68-34v69l-68 33' fill='white' opacity='.78' stroke='${ink}' stroke-width='3'/>",howto:"<circle cx='89' cy='91' r='30' fill='white' opacity='.8'/><circle cx='211' cy='91' r='30' fill='white' opacity='.65'/><path d='M126 91h48m-14-14 14 14-14 14' stroke='white' stroke-width='7' fill='none'/>","before-after":"<rect x='53' y='43' width='92' height='102' rx='10' fill='white' opacity='.72'/><rect x='155' y='43' width='92' height='102' rx='10' fill='white' opacity='.55'/><path d='M150 42v104' stroke='${ink}' stroke-width='4'/><circle cx='99' cy='94' r='21' fill='${accent}'/><circle cx='201' cy='94' r='32' fill='${accent}'/>",compare:"<rect x='60' y='46' width='78' height='102' rx='10' fill='white' opacity='.78'/><rect x='162' y='46' width='78' height='102' rx='10' fill='white' opacity='.6'/><path d='M77 120h44m-44-17h36m62 17h44m-44-17h36' stroke='${ink}' stroke-width='5'/>","behind-scenes":"<path d='M70 122l60-61 34 34-61 61z' fill='white' opacity='.8'/><circle cx='191' cy='67' r='22' fill='${accent}'/><path d='M49 151h202' stroke='white' stroke-width='8'/>",owner:"<circle cx='119' cy='63' r='24' fill='white' opacity='.8'/><path d='M74 149q45-77 90 0' fill='white' opacity='.72'/><rect x='177' y='82' width='54' height='56' rx='8' fill='${accent}'/>",asmr:"<path d='M54 94q19-52 38 0t38 0 38 0 38 0 40 0' fill='none' stroke='white' stroke-width='8' stroke-linecap='round'/>",trend:"<path d='M58 126q28-82 56 0t56 0 56 0' fill='none' stroke='white' stroke-width='8'/><circle cx='58' cy='126' r='12' fill='${accent}'/>",participation:"<circle cx='91' cy='91' r='31' fill='white' opacity='.75'/><circle cx='209' cy='91' r='31' fill='white' opacity='.58'/><path d='M124 91h52m-14-14 14 14-14 14' stroke='white' stroke-width='7' fill='none'/>",
 };
 const motif=group==="format"?(formatMotifs[slug]??formatMotifs.review):(motifs[slug]??motifs.ugc);
 return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 180"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${bg}"/><stop offset="1" stop-color="${accent}"/></linearGradient></defs><rect width="300" height="180" rx="14" fill="url(#g)"/><circle cx="254" cy="35" r="70" fill="${ink}" opacity=".06"/><g>${motif}</g><circle cx="22" cy="22" r="7" fill="white" opacity=".72"/><path d="M20 18v8l7-4z" fill="${ink}" opacity=".6"/></svg>`;
};
const optionMedia=(group:string,option:CatalogOption,useFallback=false)=>useFallback||!option.media?`data:image/svg+xml,${encodeURIComponent(catalogSvg(group,option.slug??"ugc"))}`:option.media;
function ChatPlanSummary({project,onPreview,revision}:{project:any;onPreview:(asset:any)=>void;revision?:number}){
 const scenes=Array.isArray(project.shots)?project.shots:[];
 const referenceSelection=project.brief?.content?.videoReferenceSelection;
 const selectedReferences=Array.isArray(referenceSelection?.references)?referenceSelection.references:[];
 const selectedReferenceAssets=selectedReferences.map((reference:any)=>({reference,asset:(project.assets??[]).find((asset:any)=>String(asset.id)===String(reference.assetId))})).filter((item:any)=>item.asset?.url);
 const [selectedIndex,setSelectedIndex]=useState(0);
 const activeIndex=Math.min(selectedIndex,Math.max(0,scenes.length-1));
 const scene=scenes[activeIndex];
 const spokenLine=String(scene?.onCameraLine||scene?.voLine||scene?.dialogue||"").trim();
 const audioScript=String(scene?.audioScript??"").trim()||[displayAudioTags(scene?.voiceDirection),spokenLine,displayAudioTags(scene?.sfxPrompt)].filter(Boolean).join(" ");
 return <section className="chat-plan-summary" aria-label={t("chat.9a9df308")}>
  <div className="plan-summary-top"><div><h3>{t("chat.725ef477")}</h3>{revision&&<span className="plan-history-label">{t("chat.7f37f5fc")}{" "}{revision}</span>}<span className="plan-video-meta">{project.notebook?.projectContext?.aspectRatio||"9:16"} ・ {project.project.targetDuration}{t("chat.eb6aaba1")}</span></div></div>
  {project.brief.content?.summary&&<p className="chat-plan-intro">{project.brief.content.summary}</p>}
  {project.brief.content?.hook&&<details className="scene-hook"><summary><span className="scene-hook-label">{t("chat.33849729")}</span><span className="scene-hook-preview">{project.brief.content.hook}</span><ChevronDown size={16}/></summary><div className="scene-hook-expanded"><p>{project.brief.content.hook}</p>{scene?.hookDialogue&&<small>{t("chat.191b141f")}{scene.hookDialogue}</small>}</div></details>}
  {scenes.length>1&&<div className="chat-scene-tabs" role="tablist" aria-label={t("chat.9aa4c55a")}>
   {scenes.map((item:any,index:number)=><button key={item.id} id={`chat-scene-tab-${item.id}`} type="button" role="tab" aria-selected={index===activeIndex} aria-controls={`chat-scene-panel-${item.id}`} className={index===activeIndex?"active":""} onClick={()=>setSelectedIndex(index)}><span className="scene-tab-index">{t("chat.9feee177")}{" "}{index+1}</span><span className="scene-tab-title">{item.title}</span></button>)}
  </div>}
  {scene&&<article className="chat-scene-panel" id={scenes.length>1?`chat-scene-panel-${scene.id}`:undefined} role={scenes.length>1?"tabpanel":undefined} aria-labelledby={scenes.length>1?`chat-scene-tab-${scene.id}`:undefined}>
   {audioScript&&<section className="scene-script"><b>{scene.onCameraLine?t("chat.4bb56f7c"):scene.voLine?t("chat.41695253"):spokenLine?t("chat.8a19003c"):t("chat.991117ba")}</b><p className="scene-audio-script">{renderAudioScript(audioScript)}</p></section>}
   <div className="chat-scene-details">
    {scene.onScreenText&&<section className="scene-onscreen-text"><b>{t("chat.f6cd920d")}</b><p>{scene.onScreenText}</p></section>}
    {(scene.cameraAngle||scene.cameraMove)&&<section className="scene-visual-note"><b>{t("chat.d7fd15e4")}</b><p>{[scene.cameraAngle,scene.cameraMove].filter(Boolean).join("。")}</p></section>}
    {scene.visualDirection&&<section className="scene-visual-note"><b>{t("chat.7c4b6283")}</b><p>{scene.visualDirection}</p></section>}
    {scene.rollPlan&&<section className="scene-roll-note"><b>{t("chat.98dbf6b4")}</b><p>{scene.rollPlan}</p></section>}
    {scene.audioDirection&&<section className="scene-audio-note"><b>{t("chat.42530d45")}</b><p>{scene.audioDirection}</p></section>}
   </div>
  </article>}
  {selectedReferenceAssets.length>0&&<div className="plan-reference-footer" role="group" aria-label={t("chat.7c0b23f5")}><div className="plan-reference-grid">{selectedReferenceAssets.map(({reference,asset}:any)=><figure key={reference.assetId}><button type="button" className="plan-reference-preview" onClick={()=>onPreview({...asset,referenceRole:reference.role,referenceReason:reference.reason})} aria-label={t("chat.876af01c",{v0:reference.role==="product"?t("chat.00492206"):reference.role==="creator"?t("chat.1a359744"):reference.role==="product_demo"?t("chat.ae352c26"):t("chat.6a315767"),v1:reference.reason||asset.fileName})}><img src={asset.url} alt="" loading="lazy"/><figcaption><strong>{reference.role==="product"?t("chat.00492206"):reference.role==="creator"?t("chat.1a359744"):reference.role==="product_demo"?t("chat.ae352c26"):t("chat.6a315767")}</strong><span>{reference.reason||asset.fileName}</span></figcaption></button></figure>)}</div></div>}
 </section>
}
function WebsiteImageTiles({website,assets,onPreview}:{website:any;assets:any[];onPreview:(asset:any)=>void}){
 const ids=Array.isArray(website?.importedImageAssetIds)?website.importedImageAssetIds.map(String):[];const imported=assets.filter((asset:any)=>ids.includes(String(asset.id))&&asset.url);
 if(!imported.length)return null;
 return <div className="chat-attachment-previews website-response-images" aria-label={t("chat.2248dd6a")}>{imported.map((asset:any)=><button key={asset.id} type="button" onClick={()=>onPreview(asset)} aria-label={t("chat.b7b5ce22", {v0: (asset.fileName)})} title={asset.fileName}><img src={asset.url} alt={asset.fileName??t("chat.005d9b40")} loading="lazy"/></button>)}</div>;
}
function WebsiteExtractionDetails({website}:{website:any}){
 const product=website?.product??{};const importedCount=Array.isArray(website?.importedImageAssetIds)?website.importedImageAssetIds.length:0;const candidates=Array.isArray(website?.images)?website.images:[];const productName=product.title??product.name;const description=String(product.description??website?.description??"").trim();const price=product.price?`${product.price}${product.currency?` ${product.currency}`:""}`:"";
 return <article className="chat-message assistant website-extraction-message"><div className="chat-avatar small"><Globe size={14}/></div><details className="website-extraction-details"><summary><span><b>{t("chat.5c35ab0d")}</b><small>{productName||website?.title||website?.url||t("chat.797db746")}</small></span><ChevronDown size={16}/></summary><div className="website-extraction-content">
  {website?.url&&<a className="website-extraction-url" href={website.url} target="_blank" rel="noreferrer">{website.url}</a>}
  <dl>{productName&&<div><dt>{t("chat.f79c775f")}</dt><dd>{productName}</dd></div>}{(product.vendor??product.brand)&&<div><dt>{t("chat.6330bdc0")}</dt><dd>{product.vendor??product.brand}</dd></div>}{(product.productType??product.category)&&<div><dt>{t("chat.3ad78aa3")}</dt><dd>{product.productType??product.category}</dd></div>}{product.selectedVariant&&<div><dt>{t("chat.64004482")}</dt><dd>{typeof product.selectedVariant==="string"?product.selectedVariant:product.selectedVariant.title??JSON.stringify(product.selectedVariant)}</dd></div>}{price&&<div><dt>{t("chat.23577d6a")}</dt><dd>{price}</dd></div>}</dl>
  {description&&<section><b>{t("chat.1c50e890")}</b><p>{description}</p></section>}
  {website?.description&&website.description!==description&&<section><b>{t("chat.a91a4732")}</b><p>{website.description}</p></section>}
  {website?.text&&<section className="website-page-copy"><b>{t("chat.3e9f6af7")}</b><p>{website.text}</p></section>}
  <section className="website-image-summary"><b>{t("chat.8ba657d6")}</b><p>{website?.imageImportSummary??t("chat.c9954122", {v0: (candidates.length)})}</p>{candidates.length>0&&<small>{t("chat.5f01c2db")}{" "}{candidates.length}{t("chat.04d7e6fc")}{importedCount?t("chat.1d487fbf", {v0: (importedCount)}):""}</small>}{website?.imageImportDiagnostics?.length>0&&<ul>{website.imageImportDiagnostics.slice(0,5).map((item:string,index:number)=><li key={`${index}-${item}`}>{item}</li>)}</ul>}</section>
  <details className="website-page-text"><summary>{t("chat.b5c27728")}</summary><p>{website?.text||t("chat.bbe5a62e")}</p></details>
 </div></details></article>;
}
export function ProjectChat({project,hasActivePlan,onGenerate,onCredits,onProjectUpdated}:Props){
 const p=project.project, nb=project.notebook??{}, ctx=nb.projectContext??{};
 const videoGenerations:any[]=Array.isArray(project.videoGenerations)?project.videoGenerations:project.videoGeneration?[project.videoGeneration]:[];
 const completedVideoGenerationIds=videoGenerations.filter(generation=>generation.state==="complete").map(generation=>String(generation.id)).sort().join(",");
 const [recoveredPending,setRecoveredPending]=useState<PendingChat|null>(()=>readPendingChat(p.id));
 const [messages,setMessages]=useState<Message[]>(()=>{const history=Array.isArray(nb.chatMessages)?nb.chatMessages:[];const pending=readPendingChat(p.id);return pending&&!history.some((m:any)=>m.requestId===pending.requestId)?[...history,{role:"user",text:pending.text,assetIds:pending.assetIds,createdAt:pending.createdAt,requestId:pending.requestId}]:history});
 const [draft,setDraft]=useState("");const [stagedAttachments,setStagedAttachments]=useState<StagedAttachment[]>([]);const [busy,setBusy]=useState(()=>!!readPendingChat(p.id));const [status,setStatus]=useState(()=>readPendingChat(p.id)?t("chat.9cd77234"):"");const [streaming,setStreaming]=useState(()=>readPendingChat(p.id)?.partialText??"");const [error,setError]=useState("");const [uploading,setUploading]=useState(false);const [startingGeneration,setStartingGeneration]=useState(false);const [choiceGroup,setChoiceGroup]=useState<string|null>(null);const [optionPreview,setOptionPreview]=useState<{group:string;option:CatalogOption}|null>(null);const [upgradeReason,setUpgradeReason]=useState("");const choiceArea=useRef<HTMLDivElement>(null);const [planCreated,setPlanCreated]=useState(!!project.brief);const [planNeedsRefresh,setPlanNeedsRefresh]=useState(!!ctx.planNeedsRefresh);const [previewAsset,setPreviewAsset]=useState<any>(null);const [videoResolution,setVideoResolution]=useState<VideoResolution>(()=>validVideoResolution(ctx.videoResolution));
 const creationSendLock=useRef(false);
 const creation=useCreationJourney(project,setMessages,text=>{setDraft(text);input.current?.focus()});
 const messageList=useRef<HTMLDivElement>(null);const chatInputDock=useRef<HTMLDivElement>(null);const input=useRef<HTMLTextAreaElement>(null);const fileInput=useRef<HTMLInputElement>(null);const localPreviewUrls=useRef(new Set<string>());const scrollToRequest=useRef<string|null>(null);const anchorTimeout=useRef<number|null>(null);const scrollSpacer=useRef(0);const initialScrollProject=useRef<string|null>(null);const followInitialBottom=useRef(messages.length>0);const activeProjectId=useRef(p.id);
 useEffect(()=>()=>{for(const url of localPreviewUrls.current)URL.revokeObjectURL(url);localPreviewUrls.current.clear()},[]);
 useEffect(()=>{if(!previewAsset)return;const closeOnEscape=(event:KeyboardEvent)=>{if(event.key==="Escape")setPreviewAsset(null)};window.addEventListener("keydown",closeOnEscape);return()=>window.removeEventListener("keydown",closeOnEscape)},[previewAsset]);
 useEffect(()=>{const dock=chatInputDock.current;const page=dock?.closest<HTMLElement>(".detail-page.chat-view");if(!dock||!page||typeof ResizeObserver==="undefined")return;const updateHeight=()=>page.style.setProperty("--chat-input-dock-height",`${Math.ceil(dock.getBoundingClientRect().height)}px`);const observer=new ResizeObserver(updateHeight);observer.observe(dock);updateHeight();return()=>{observer.disconnect();page.style.removeProperty("--chat-input-dock-height")}},[p.id]);
 useEffect(()=>{setPlanNeedsRefresh(!!ctx.planNeedsRefresh)},[p.id,ctx.planNeedsRefresh]);
 useEffect(()=>{if(activeProjectId.current!==p.id){activeProjectId.current=p.id;scrollToRequest.current=null;const pending=readPendingChat(p.id);const history=Array.isArray(nb.chatMessages)?nb.chatMessages:[];const nextMessages=pending&&!history.some((m:any)=>m.requestId===pending.requestId)?[...history,{role:"user",text:pending.text,assetIds:pending.assetIds,createdAt:pending.createdAt,requestId:pending.requestId}]:history;followInitialBottom.current=nextMessages.length>0;setRecoveredPending(pending);setMessages(nextMessages);setBusy(!!pending);setStatus(pending?t("chat.9cd77234"):"");setStreaming(pending?.partialText??"");setDraft("");setStagedAttachments(current=>{for(const item of current){URL.revokeObjectURL(item.previewUrl);localPreviewUrls.current.delete(item.previewUrl)}return []});setChoiceGroup(null);setOptionPreview(null);setPlanCreated(!!project.brief);setVideoResolution(validVideoResolution(ctx.videoResolution))}},[p.id]);
 useEffect(()=>{if(!recoveredPending)return;let active=true;let interval:number|undefined;const recover=async()=>{try{const response=await fetch(`/api/projects/${p.id}/chat`,{credentials:"include",cache:"no-store"});if(!response.ok)return;const data=await response.json();if(!active||!Array.isArray(data.messages))return;const complete=data.messages.find((m:any)=>m.role==="assistant"&&m.requestId===recoveredPending.requestId);if(complete){setMessages(data.messages);savePendingChat(p.id,null);setRecoveredPending(null);setStreaming("");setStatus("");setBusy(false);return}const persistedUser=data.messages.find((m:any)=>m.role==="user"&&m.requestId===recoveredPending.requestId);if(persistedUser)setMessages(data.messages)}catch{}};void recover();interval=window.setInterval(recover,1600);return()=>{active=false;if(interval)window.clearInterval(interval)}},[p.id,recoveredPending?.requestId]);
 useEffect(()=>{if(creation.enabled||!completedVideoGenerationIds)return;let active=true;void fetch(`/api/projects/${p.id}/chat`,{credentials:"include",cache:"no-store"}).then(async response=>response.ok?response.json():null).then(data=>{if(!active||!Array.isArray(data?.messages))return;setMessages(current=>{const requestIds=new Set(data.messages.map((item:any)=>item.requestId).filter(Boolean));const unsavedUsers=current.filter(item=>item.role==="user"&&item.requestId&&!requestIds.has(item.requestId));return unsavedUsers.length?[...data.messages,...unsavedUsers]:data.messages})}).catch(()=>{});return()=>{active=false}},[p.id,completedVideoGenerationIds,creation.enabled]);
 const clearScrollSpacer=()=>{const pane=messageList.current;if(!pane||!scrollSpacer.current)return;const currentPadding=parseFloat(window.getComputedStyle(pane).paddingBottom)||0;pane.style.paddingBottom=`${Math.max(0,currentPadding-scrollSpacer.current)}px`;scrollSpacer.current=0};
 // On first load, show the latest conversation. After a send, anchor the
 // user's message under the sticky app/project headers. If the message is too
 // close to the document end, keep nudging it into place as the reply grows.
 const alignPendingUser=(behavior:ScrollBehavior="auto")=>{
  const pane=messageList.current,requestId=scrollToRequest.current;if(!pane||!requestId)return;
  const message=Array.from(pane.querySelectorAll<HTMLElement>("[data-request-id]")).find(element=>element.dataset.requestId===requestId&&element.classList.contains("user"));if(!message)return;
  const topbar=document.querySelector<HTMLElement>(".topbar"),tabs=document.querySelector<HTMLElement>(".project-tabs");
  const offset=(topbar?.getBoundingClientRect().height??0)+(tabs?.getBoundingClientRect().height??0)+26;
  const desired=Math.max(0,window.scrollY+message.getBoundingClientRect().top-offset);
  const pageHeight=Math.max(document.documentElement.scrollHeight,document.body.scrollHeight);
  const naturalMaxTop=Math.max(0,pageHeight-scrollSpacer.current-window.innerHeight);
  const requiredSpacer=Math.max(0,desired-naturalMaxTop);
  if(Math.abs(requiredSpacer-scrollSpacer.current)>1){const currentPadding=parseFloat(window.getComputedStyle(pane).paddingBottom)||0;const basePadding=Math.max(0,currentPadding-scrollSpacer.current);pane.style.paddingBottom=`${basePadding+requiredSpacer}px`;scrollSpacer.current=requiredSpacer;}
  window.scrollTo({top:Math.min(desired,naturalMaxTop+scrollSpacer.current),behavior});
 };
 useLayoutEffect(()=>{
  const pane=messageList.current;if(!pane)return;let frame=0;
  const syncScroll=()=>{if(scrollToRequest.current){alignPendingUser("auto");return;}if(followInitialBottom.current)window.scrollTo({top:Math.max(document.documentElement.scrollHeight,document.body.scrollHeight),behavior:"auto"})};
  const onPageScroll=()=>{const atBottom=window.scrollY+window.innerHeight>=Math.max(document.documentElement.scrollHeight,document.body.scrollHeight)-90;if(followInitialBottom.current&&!atBottom)followInitialBottom.current=false};
  const cancelAnchor=(event?:Event)=>{if(event?.type==="pointerdown"&&(event as PointerEvent).clientX<document.documentElement.clientWidth-16)return;scrollToRequest.current=null;clearScrollSpacer();if(anchorTimeout.current!==null){window.clearTimeout(anchorTimeout.current);anchorTimeout.current=null}};
  window.addEventListener("scroll",onPageScroll,{passive:true});window.addEventListener("wheel",cancelAnchor,{passive:true});window.addEventListener("touchstart",cancelAnchor,{passive:true});window.addEventListener("pointerdown",cancelAnchor,{passive:true});
  if(initialScrollProject.current!==p.id){initialScrollProject.current=p.id;const history=Array.isArray(nb.chatMessages)?nb.chatMessages:[];followInitialBottom.current=history.length>0||!!readPendingChat(p.id);frame=requestAnimationFrame(()=>{if(followInitialBottom.current)syncScroll();else window.scrollTo({top:0,behavior:"auto"})})}
  const resizeObserver=new ResizeObserver(syncScroll);resizeObserver.observe(pane);
  const mutationObserver=new MutationObserver(syncScroll);mutationObserver.observe(pane,{childList:true,subtree:true,characterData:true});
  return()=>{cancelAnimationFrame(frame);window.removeEventListener("scroll",onPageScroll);window.removeEventListener("wheel",cancelAnchor);window.removeEventListener("touchstart",cancelAnchor);window.removeEventListener("pointerdown",cancelAnchor);resizeObserver.disconnect();mutationObserver.disconnect();clearScrollSpacer();if(anchorTimeout.current!==null){window.clearTimeout(anchorTimeout.current);anchorTimeout.current=null}}
 },[p.id]);
 useLayoutEffect(()=>{if(scrollToRequest.current)alignPendingUser("smooth")},[p.id,messages]);
 useEffect(()=>{
  if(!choiceGroup)return;
  const dismissOutside=(event:PointerEvent)=>{if(optionPreview||upgradeReason)return;if(!choiceArea.current?.contains(event.target as Node))setChoiceGroup(null)};
  const dismissEscape=(event:KeyboardEvent)=>{if(event.key==="Escape"){if(upgradeReason)return;if(optionPreview)setOptionPreview(null);else setChoiceGroup(null)}};
  document.addEventListener("pointerdown",dismissOutside);
  document.addEventListener("keydown",dismissEscape);
  return()=>{document.removeEventListener("pointerdown",dismissOutside);document.removeEventListener("keydown",dismissEscape)};
 },[choiceGroup,optionPreview,upgradeReason]);
 const generationActive=videoGenerations.some(generation=>["queued","generating"].includes(String(generation.state??"")));
 const send=async(text=draft,assetIds:string[]=[],assetPreviews:string[]=[],creatorProfile?:any,retryOfRequestId?:string,optimisticRequest?:{requestId:string;createdAt:string})=>{
  if(!creation.ready){setError('制作データを読み込み中です。少し待ってから送信してください。');return false}
  if(creation.enabled){if(creationSendLock.current)return false;creationSendLock.current=true;setError('');setBusy(true);try{const done=await creation.send(text.trim(),assetIds);if(done)setDraft('');return done}catch(e:any){setError(e.message);setDraft(text);return false}finally{creationSendLock.current=false;setBusy(false)}}
  const clean=text.trim();if(generationActive||(!clean&&!assetIds.length)||(busy&&!optimisticRequest))return;if(anchorTimeout.current!==null){window.clearTimeout(anchorTimeout.current);anchorTimeout.current=null}setDraft("");if(input.current)input.current.style.height="";setError("");setBusy(true);setStatus(t("chat.795c2bfd"));setStreaming("");
  const outgoing=clean||t("chat.d5343772"),requestId=optimisticRequest?.requestId??crypto.randomUUID(),createdAt=optimisticRequest?.createdAt??new Date().toISOString();let pending:PendingChat={requestId,text:outgoing,assetIds,createdAt,partialText:"",startedAt:Date.now()},assistant="",waitingForRecovery=false,requestDispatched=false;followInitialBottom.current=false;scrollToRequest.current=requestId;savePendingChat(p.id,pending);setMessages(old=>{let next=attachCurrentPlanSnapshot(old,project,ctx);if(retryOfRequestId)return next.filter(item=>!(item.role==="assistant"&&item.requestId===retryOfRequestId)).map(item=>item.role==="user"&&item.requestId===retryOfRequestId?{...item,requestId}:item);if(optimisticRequest)return next.map(item=>item.role==="user"&&item.requestId===requestId?{...item,text:outgoing,assetIds,assetPreviews,createdAt}:item);return [...next,{role:"user",text:outgoing,assetIds,assetPreviews,createdAt,requestId}]});
  try{requestDispatched=true;const response=await fetch(`/api/projects/${p.id}/chat`,{method:"POST",credentials:"include",headers:{"content-type":"application/json"},body:JSON.stringify({message:outgoing,assetIds,requestId,videoResolution,...(retryOfRequestId?{retryOfRequestId}:{}),...(creatorProfile?{creatorProfile}:{})})});if(!response.ok){requestDispatched=false;const data=await response.json().catch(()=>({}));if(response.status===402&&data.code==="INSUFFICIENT_CREDITS")onCredits(data);throw new Error(data.error??t("chat.a8001566"))}const reader=response.body?.getReader();if(!reader)throw new Error(t("chat.7856a2f5"));const decoder=new TextDecoder();let buffer="";while(true){const {done,value}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});const events=buffer.split(/\r?\n\r?\n/);buffer=events.pop()??"";for(const event of events){const [nameLine,...dataLines]=event.split(/\r?\n/);const name=nameLine?.startsWith("event:")?nameLine.slice(6).trim():"message";const dataLine=dataLines.find(x=>x.startsWith("data:"));if(!dataLine)continue;let data:any;try{data=JSON.parse(dataLine.slice(5).trim())}catch{continue}if(name==="token"){assistant+=data.text??"";pending={...pending,partialText:assistant};savePendingChat(p.id,pending);setStreaming(assistant);setStatus("")}else if(name==="status"){setStatus(data.text??"")}else if(name==="tool"){setStatus(data.text??t("chat.900dae01"))}else if(name==="done"){if(data.videoCreditsRequired)onCredits(data.creditShortage??{});if(data.videoSubscriptionRequired)setUpgradeReason(t("chat.plan.videoNeedsSubscription"));savePendingChat(p.id,null);setRecoveredPending(null);setMessages(Array.isArray(data.messages)?data.messages.map((item:any)=>item.requestId===requestId&&item.role==="user"?{...item,assetPreviews}:item):old=>[...old,{role:"assistant",text:assistant,createdAt:new Date().toISOString(),requestId}]);if(data.planCreated){setPlanCreated(true);setPlanNeedsRefresh(false)}else if(data.planEditIntent)setPlanNeedsRefresh(true);setStreaming("");setStatus("");await onProjectUpdated?.();if(scrollToRequest.current){requestAnimationFrame(()=>alignPendingUser("auto"));if(anchorTimeout.current!==null)window.clearTimeout(anchorTimeout.current);anchorTimeout.current=window.setTimeout(()=>{scrollToRequest.current=null;anchorTimeout.current=null;clearScrollSpacer()},5000)}}else if(name==="error")throw new Error(data.message??t("chat.6de08555"));}}}
  catch(e:any){if(requestDispatched){try{const response=await fetch(`/api/projects/${p.id}/chat`,{credentials:"include",cache:"no-store"});const data=await response.json();const complete=Array.isArray(data.messages)&&data.messages.find((m:any)=>m.role==="assistant"&&m.requestId===requestId);if(complete){setMessages(data.messages);savePendingChat(p.id,null);setStreaming("");setStatus("")}else{waitingForRecovery=true;setRecoveredPending(pending);setError("");setStatus(t("chat.9cd77234"))}}catch{waitingForRecovery=true;setRecoveredPending(pending);setError("");setStatus(t("chat.9cd77234"))}}else{setError(e.message??t("chat.6de08555"));savePendingChat(p.id,null);setStreaming("");setStatus("");setDraft(text);setMessages(old=>old.filter(item=>item.requestId!==requestId));return false}}
  finally{if(!waitingForRecovery)setBusy(false)}
 };
 const startGeneration=async()=>{if(startingGeneration||generationActive||plannedReferenceCount===0)return;if(!hasActivePlan){setUpgradeReason(t("chat.plan.videoNeedsSubscription"));return}setStartingGeneration(true);setError("");try{await onGenerate(videoResolution)}catch(e:any){setError(e.message??t("chat.0f4b8ef6"));}finally{setStartingGeneration(false)}};
 const stageAttachments=(files:FileList|null)=>{if(!files?.length)return;const added=Array.from(files).filter(file=>file.type.startsWith("image/")).map(file=>{const previewUrl=URL.createObjectURL(file);localPreviewUrls.current.add(previewUrl);return{file,previewUrl}});if(added.length){setStagedAttachments(current=>[...current,...added]);setError("")}if(fileInput.current)fileInput.current.value=""};
 const removeStagedAttachment=(previewUrl:string)=>{URL.revokeObjectURL(previewUrl);localPreviewUrls.current.delete(previewUrl);setStagedAttachments(current=>current.filter(item=>item.previewUrl!==previewUrl))};
 const attachmentSendInFlight=useRef(false);
 const uploadImageFile=async(file:File)=>{const fd=new FormData();fd.append("file",file);const response=await fetch(`/api/projects/${p.id}/assets`,{method:"POST",credentials:"include",body:fd});const result=await response.json();if(!response.ok)throw new Error(result.error??t("chat.e7835e30"));if(!result||typeof result.id!=="string")throw new Error(t("chat.e7835e30"));return result.id as string};
 const sendWithAttachments=async(text=draft)=>{if(generationActive||busy||creation.busy||uploading||attachmentSendInFlight.current)return;const attachments=stagedAttachments;if(!attachments.length){await send(text);return}if(busy)return;attachmentSendInFlight.current=true;const clean=text.trim(),outgoing=clean||t("chat.d5343772"),requestId=crypto.randomUUID(),createdAt=new Date().toISOString(),previews=attachments.map(item=>item.previewUrl),optimisticRequest={requestId,createdAt};if(anchorTimeout.current!==null){window.clearTimeout(anchorTimeout.current);anchorTimeout.current=null}setDraft("");if(input.current)input.current.style.height="";setStagedAttachments([]);setError("");setBusy(true);setUploading(true);setStatus(t("chat.922ddda0"));setStreaming("");followInitialBottom.current=false;scrollToRequest.current=requestId;setMessages(old=>[...attachCurrentPlanSnapshot(old,project,ctx),{role:"user",text:outgoing,assetIds:[],assetPreviews:previews,createdAt,requestId}]);try{const ids:string[]=[];for(const item of attachments)ids.push(await uploadImageFile(item.file));const accepted=await send(text,ids,previews,undefined,undefined,optimisticRequest);if(accepted===false){setStagedAttachments(attachments);setDraft(text)}}catch(e:any){setMessages(old=>old.filter(item=>item.requestId!==requestId));setDraft(text);setStagedAttachments(attachments);setError(e.message??t("chat.e7835e30"));setStatus("");setBusy(false)}finally{attachmentSendInFlight.current=false;setUploading(false)}};
 const ready=!!project.brief||planCreated;const planDataReady=!!project.brief&&Array.isArray(project.shots)&&project.shots.length>0;
 const websiteExtraction=ctx.websiteExtraction;let websiteExtractionAfterIndex=-1;if(websiteExtraction){websiteExtractionAfterIndex=websiteExtraction.readRequestId?messages.findIndex((message:any)=>message.role==="assistant"&&message.requestId===websiteExtraction.readRequestId):-1;if(websiteExtractionAfterIndex<0)for(let i=messages.length-1;i>=0;i--)if(messages[i].role==="assistant"){websiteExtractionAfterIndex=i;break}}
 const plannedReferenceCount=Array.isArray(project.brief?.content?.videoReferenceSelection?.references)?project.brief.content.videoReferenceSelection.references.length:0;
 const planIsOutdated=planNeedsRefresh||!!ctx.planNeedsRefresh||!!project.brief&&!project.brief.content?.videoReferenceSelection;
 const currentPlanRequestId=String(ctx.planUpdatedRequestId??ctx.planCreatedRequestId??"");
 const currentPlanInHistory=messages.some(message=>message.role==="assistant"&&message.planSnapshot&&(currentPlanRequestId?message.requestId===currentPlanRequestId:message.planSnapshot.brief?.id===project.brief?.id&&message.planSnapshot.brief?.version===project.brief?.version));
 const scenePlanIsLatest=!creation.enabled&&planDataReady&&!planIsOutdated&&!busy&&!streaming;
 const videoGenerationBlocks=videoGenerations.map((generation:any)=>{
  const matchedIndex=messages.findIndex(message=>message.videoGenerationId===generation.id);
  const createdAt=Date.parse(String(generation.createdAt??""));
  const firstLaterIndex=Number.isFinite(createdAt)?messages.findIndex(message=>{const timestamp=Date.parse(String(message.createdAt??""));return Number.isFinite(timestamp)&&timestamp>=createdAt}):-1;
  const firstLaterMessage=firstLaterIndex>=0?messages[firstLaterIndex]:null;
  const anchorIndex=matchedIndex>=0?matchedIndex:firstLaterIndex>=0?firstLaterMessage?.role==="assistant"&&!firstLaterMessage.videoReviewForGenerationId?firstLaterIndex:firstLaterIndex-1:messages.length-1;
  const hasReviewPrompt=messages.some(message=>message.videoReviewForGenerationId===generation.id);
  const reviewPrompt=generation.state==="complete"&&!hasReviewPrompt?<article className="chat-message assistant"><div className="chat-avatar small"><Sparkles size={14}/></div><div className="chat-bubble"><p>{t("chat.video.reviewPrompt")}</p></div></article>:null;
  return {id:String(generation.id),anchorIndex,createdAt:Number.isFinite(createdAt)?createdAt:0,content:<Fragment key={`video-generation-${generation.id}`}><article className="chat-message assistant chat-video-message"><div className="chat-avatar small"><Clapperboard size={14}/></div><ChatVideoGeneration generation={generation} aspectRatio={ctx.aspectRatio}/></article>{reviewPrompt}</Fragment>};
 }).sort((a:any,b:any)=>a.createdAt-b.createdAt);
 const planCard=ready&&planDataReady&&!currentPlanInHistory?<ChatPlanSummary project={project} onPreview={setPreviewAsset}/>:null;
 const chatStatus=!creation.enabled&&ready&&!planDataReady?t("chat.ba6f7ad7"):status;
 const choiceGroups=[
  {id:"creator",label:t("chat.1a359744"),options:creators,catalog:true},
  {id:"hook",label:t("chat.1b5ccaf1"),options:hooks,catalog:true},
  {id:"style",label:t("chat.ccc33c63"),options:styles,catalog:true},
  {id:"format",label:t("chat.3026a54a"),options:formats,catalog:true},
  {id:"length",label:t("chat.3634e0c0"),options:textOptions.length},
  {id:"ratio",label:t("chat.03236a2f"),options:textOptions.ratio},
  {id:"pace",label:t("chat.c0324373"),options:textOptions.pace}
 ];
 const planKey=String(project.planKey??"studio");
 const aiInfluencerCount=Number(project.planFeatures?.aiInfluencerCount??creators.length);
 const optionRestriction=(group:string,option:CatalogOption)=>group==="creator"&&creators.findIndex(item=>item.slug===option.slug)>=aiInfluencerCount?t("chat.plan.creatorLocked",{v0:aiInfluencerCount}):group==="ratio"&&planKey==="starter"&&option.label.startsWith("16:9")?t("chat.plan.landscapeLocked"):"";
 const choose=async(group:string,option:CatalogOption)=>{
  if(generationActive||busy||uploading)return;
  const restriction=optionRestriction(group,option);if(restriction){setUpgradeReason(restriction);return;}
  let text="";
  if(group==="creator")text=t("chat.e30fcf25", {v0: (option.label), v1: (option.description)});
  else if(group==="hook")text=t("chat.279bd971", {v0: (option.label), v1: (option.description)});
  else if(group==="style")text=t("chat.af182a5e", {v0: (option.label), v1: (option.description)});
  else if(group==="format")text=t("chat.983ad027", {v0: (option.label), v1: (option.description)});
  else if(group==="pace")text=t("chat.ef8b1821", {v0: (option.label)});
  else if(group==="ratio")text=t("chat.8eef1935", {v0: (option.label.split("（")[0])});
  else text=t("chat.21e1f306",{v0:option.label.replace("秒","")});
  setChoiceGroup(null);setError("");
  if(group!=="creator"){void sendWithAttachments(text);return;}
  if(creation.enabled){setUploading(true);setError('');try{if(!option.media)throw new Error('キャラクター画像がありません');const source=await fetch(option.media);if(!source.ok)throw new Error('キャラクター画像を読み込めません');const image=await source.blob();const fd=new FormData();fd.append('file',new File([image],`${option.slug}-portrait.jpg`,{type:image.type}));const uploaded=await fetch(`/api/projects/${p.id}/studio/media`,{method:'POST',credentials:'include',body:fd});const result=await uploaded.json();if(!uploaded.ok)throw new Error(result.error);await creation.selectCharacter(result.asset.id,option.label,option.slug??'');}catch(e:any){setError(e.message)}finally{setUploading(false)}return;}
  const staged=stagedAttachments,attachmentPreviews=staged.map(item=>item.previewUrl),previews=[...(option.media?[option.media]:[]),...attachmentPreviews],optimisticRequest={requestId:crypto.randomUUID(),createdAt:new Date().toISOString()};followInitialBottom.current=false;scrollToRequest.current=optimisticRequest.requestId;setStagedAttachments([]);
  setMessages(old=>[...attachCurrentPlanSnapshot(old,project,ctx),{role:"user",text,assetIds:[],assetPreviews:previews,createdAt:optimisticRequest.createdAt,requestId:optimisticRequest.requestId}]);
  setBusy(true);setUploading(true);setStatus(t("chat.bd196c99"));
  try{
   const uploadCreatorImage=async(url:string,fileName:string)=>{const response=await fetch(url);if(!response.ok)throw new Error(t("chat.d2d29ac9"));const source=await response.blob();let image=source;let uploadName=fileName;try{const bitmap=await createImageBitmap(source);const canvas=document.createElement("canvas");canvas.width=bitmap.width;canvas.height=bitmap.height;const context=canvas.getContext("2d");if(context){context.drawImage(bitmap,0,0);const compressed=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/jpeg",0.9));if(compressed&&compressed.size<source.size){image=compressed;uploadName=fileName.replace(/\.png$/i,".jpg")}}bitmap.close()}catch{}const form=new FormData();form.append("file",new File([image],uploadName,{type:image===source?(source.type||"image/png"):"image/jpeg"}));const uploaded=await fetch(`/api/projects/${p.id}/assets`,{method:"POST",credentials:"include",body:form});const result=await uploaded.json();if(!uploaded.ok)throw new Error(result.error??t("chat.f1e3ab49"));if(!result||typeof result.id!=="string")throw new Error(t("chat.e7835e30"));return result.id as string};
   if(!option.media)throw new Error(t("chat.10c4ae2f"));
   const imageId=await uploadCreatorImage(option.media,`${option.slug??"creator"}-portrait.png`);
   const stagedIds:string[]=[];for(const item of staged)stagedIds.push(await uploadImageFile(item.file));
   const creatorProfile={id:option.slug,label:option.label,description:option.description,voiceId:option.voiceId,grokVoiceId:option.grokVoiceId,imageAssetIds:[imageId]};
   await send(text,[imageId,...stagedIds],previews,creatorProfile,undefined,optimisticRequest);
  }catch(e:any){setMessages(old=>old.filter(item=>item.requestId!==optimisticRequest.requestId));setStagedAttachments(staged);setError(e.message??t("chat.608d159c"));setStatus("");setBusy(false)}
  finally{setUploading(false)}
 };
 return <div className="production-chat-layout">{creation.dialog}
  <section className="production-chat">
    <div className="chat-messages" ref={messageList}>
    {!messages.length&&<article className="chat-message assistant"><div className="chat-avatar small"><Sparkles size={14}/></div><div className="chat-bubble"><p>{t("chat.f0036b92")}</p></div></article>}
    {videoGenerationBlocks.filter((item:any)=>item.anchorIndex<0).map((item:any)=>item.content)}
    {messages.map((m,i)=><Fragment key={`${m.createdAt??i}-${i}`}>{websiteExtraction&&i===websiteExtractionAfterIndex&&<WebsiteExtractionDetails website={websiteExtraction}/>}<article className={`chat-message ${m.role}`} data-request-id={m.requestId} key={`${m.createdAt??i}-${i}`}>{m.role==="assistant"&&<div className="chat-avatar small"><Sparkles size={14}/></div>}<div className="chat-bubble"><Suspense fallback={<div className="chat-markdown">{m.text}</div>}><ChatMarkdown>{m.text}</ChatMarkdown></Suspense>{websiteExtraction&&m.role==="assistant"&&i===websiteExtractionAfterIndex&&<WebsiteImageTiles website={websiteExtraction} assets={project.assets??[]} onPreview={setPreviewAsset}/>} {(m.assetIds?.length||m.assetPreviews?.length) ? <>{(()=>{const ids=m.assetIds??[];const files=(ids.length?ids.map((id,index)=>({id,url:m.assetPreviews?.[index]??project.assets?.find((asset:any)=>asset.id===id)?.url,type:project.assets?.find((asset:any)=>asset.id===id)?.contentType??(m.assetPreviews?.[index]?.endsWith(".mp3")?"audio/mpeg":"image/jpeg")})):(m.assetPreviews??[]).map((url,index)=>({id:`preview-${index}`,url,type:"image/jpeg"}))).filter((file:any)=>file.url);const images=files.filter((file:any)=>file.type.startsWith("image/"));const audios=files.filter((file:any)=>file.type.startsWith("audio/"));return files.length?<div className="chat-attachment-previews">{images.map((file:any)=><button key={file.id} onClick={()=>setPreviewAsset({url:file.url,fileName:project.assets?.find((asset:any)=>asset.id===file.id)?.fileName??t("chat.9f3f2896")})} aria-label={t("chat.5f22c796")}><img src={file.url} alt={t("chat.9f3f2896")}/></button>)}{audios.map((file:any)=><audio key={file.id} controls preload="none" src={file.url} aria-label={t("chat.7871ca6f")}/> )}</div>:null})()}<small>{t("chat.e8606f76")}{" "}{m.assetIds?.length||m.assetPreviews?.length||0}{t("chat.fcd83476")}</small></> : null}{m.retryable&&<button className="chat-retry" onClick={()=>{const original=messages.find((item:any)=>item.role==="user"&&item.requestId===m.requestId);void send(original?.text??t("chat.9bf5dd61"),original?.assetIds??[],[],undefined,m.requestId)}}>{t("chat.67ca26da")}</button>}</div></article>{!creation.enabled&&m.role==="assistant"&&m.planSnapshot&&<ChatPlanSummary key={`plan-${m.requestId??i}`} project={{...project,...m.planSnapshot}} onPreview={setPreviewAsset} revision={messages.slice(0,i+1).filter(item=>item.role==="assistant"&&item.planSnapshot).length}/>}{videoGenerationBlocks.filter((item:any)=>item.anchorIndex===i).map((item:any)=>item.content)}</Fragment>)}
    {creation.panel}
    {!creation.enabled&&planCard&&<ChatPlanSummary key="current-plan" project={project} onPreview={setPreviewAsset} revision={messages.filter(message=>message.role==="assistant"&&message.planSnapshot).length+1}/>}
    {websiteExtraction&&websiteExtractionAfterIndex<0&&<WebsiteExtractionDetails website={websiteExtraction}/>}
    {!!streaming&&<article className="chat-message assistant"><div className="chat-avatar small"><Sparkles size={14}/></div><div className="chat-bubble"><Suspense fallback={<div className="chat-markdown">{streaming}</div>}><ChatMarkdown>{streaming}</ChatMarkdown></Suspense><i className="chat-cursor"/>{recoveredPending&&<small>{t("chat.9cd77234")}</small>}</div></article>}
    {!!chatStatus&&!streaming&&<div className="chat-status" role="status" aria-live="polite"><LoaderCircle size={14}/>{chatStatus}</div>}
        {error&&<div className="chat-error">{error}</div>}
   </div>
    <div className="chat-input-dock" ref={chatInputDock}>{!creation.enabled&&planIsOutdated&&!busy&&!streaming&&<div className="chat-next-step-hint">{project.brief&&!project.brief.content?.videoReferenceSelection?t("chat.5bbb48c2"):t("chat.0cbeabb9")}</div>}{!creation.enabled&&ready&&!scenePlanIsLatest&&!busy&&!planIsOutdated&&<div className="chat-next-step-hint">{planDataReady?t("chat.33d783eb"):t("chat.022e6b30")}</div>}<div className="chat-choice-area" ref={choiceArea}>
     {choiceGroup&&<div className="chat-choice-panel" role="group" aria-label={t("chat.18721414")}>
      <div className="chat-choice-tabs">{choiceGroups.map(group=><button key={group.id} className={choiceGroup===group.id?"active":""} onClick={()=>setChoiceGroup(group.id)}>{group.label}</button>)}</div>
      <div className={`chat-choice-options ${choiceGroups.find(group=>group.id===choiceGroup)?.catalog?"catalog-grid":`simple-card-grid ${choiceGroup}-options`}`}>{choiceGroups.find(group=>group.id===choiceGroup)?.options.map(option=>{
       const group=choiceGroups.find(item=>item.id===choiceGroup)!;const visual=!!group.catalog;const restriction=optionRestriction(choiceGroup,option);
       return visual?<article className={`chat-catalog-card ${choiceGroup==="hook"?"hook-card":""} ${choiceGroup==="creator"?"creator-card":""} ${restriction?"locked":""}`} key={option.label}>
        <div className="chat-catalog-card-info">
         <span className="catalog-preview"><img src={optionMedia(choiceGroup,option)} alt="" loading="lazy" onError={event=>{event.currentTarget.src=optionMedia(choiceGroup,option,true)}}/></span>
         <span className="catalog-card-copy"><b>{option.label}</b><small>{option.description}</small></span>
        </div>
        <div className="chat-catalog-card-actions"><button type="button" className="chat-catalog-card-details" onClick={()=>setOptionPreview({group:choiceGroup,option})} aria-label={t("chat.option.readDetails",{v0:option.label})}>{t("chat.option.readMore")}</button><button type="button" className="chat-catalog-card-action" onClick={()=>void choose(choiceGroup,option)} disabled={busy||uploading||generationActive} aria-disabled={!!restriction} aria-haspopup={restriction?"dialog":undefined}>{t("chat.afb23001")}</button></div>
       </article>:<article key={option.label} className={`chat-simple-option-card ${restriction?"locked":""}`}><span className="chat-simple-option-card-top"><span className="chat-simple-option-icon">{choiceGroup==="length"?<Clock3 size={18}/>:choiceGroup==="ratio"?(option.label.includes("16:9")?<RectangleHorizontal size={18}/>:<Smartphone size={18}/>):<Gauge size={18}/>}</span></span><span className="chat-simple-option-label">{option.label}</span><button type="button" className="chat-simple-option-action" onClick={()=>void choose(choiceGroup,option)} disabled={busy||uploading||generationActive} aria-disabled={!!restriction} aria-haspopup={restriction?"dialog":undefined}>{t("chat.afb23001")}</button></article>
      })}</div>
     </div>}
     <button className={`chat-choice-toggle ${choiceGroup?"active":""}`} aria-expanded={!!choiceGroup} onClick={()=>setChoiceGroup(choiceGroup?null:"creator")}><Sparkles size={14}/><span>{t("chat.853a0ee6")}</span>{choiceGroup?<ChevronUp size={14}/>:<ChevronDown size={14}/>}</button>
    </div>
    {!!stagedAttachments.length&&<div className="chat-staged-attachments" aria-label={t("chat.e11b8f18")}>{stagedAttachments.map((item,index)=><div className="chat-staged-attachment" key={item.previewUrl}><img src={item.previewUrl} alt={t("chat.69a641bd", {v0: (index+1)})}/><button type="button" aria-label={t("chat.63cef68b", {v0: (index+1)})} onClick={()=>removeStagedAttachment(item.previewUrl)} disabled={busy||uploading}><X size={12}/></button></div>)}</div>}
    <div className="chat-composer"><input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={e=>stageAttachments(e.target.files)}/><button className="chat-attach" title={t("chat.47518e48")} aria-label={t("chat.47518e48")} onClick={()=>fileInput.current?.click()} disabled={busy||uploading}><Paperclip size={18}/></button><textarea ref={input} value={draft} onChange={e=>{setDraft(e.target.value);const el=e.currentTarget;el.style.height="auto";el.style.height=`${Math.min(el.scrollHeight,180)}px`}} onKeyDown={e=>{if(busy||uploading||attachmentSendInFlight.current)return;const composing=e.nativeEvent.isComposing||e.nativeEvent.keyCode===229;if(e.key==="Enter"&&!e.shiftKey&&!composing){e.preventDefault();void sendWithAttachments()}}} placeholder={t("chat.508ba191")} rows={1}/>{scenePlanIsLatest&&<div className="chat-generate-control"><label className="chat-resolution-picker"><span>{t("chat.5d85e74f")}</span><select aria-label={t("chat.93e87766")} value={videoResolution} onChange={e=>setVideoResolution(validVideoResolution(e.target.value))} disabled={busy||uploading||startingGeneration||generationActive}><option value="480p">{t("chat.4e581679")}</option><option value="720p">{t("chat.62bbbdee")}</option><option value="1080p">{t("chat.c49ddb4e")}</option></select></label><button className="chat-generate-button" title={plannedReferenceCount?t("chat.136670a6"):t("chat.daa1132c")} onClick={()=>void startGeneration()} disabled={busy||uploading||startingGeneration||generationActive||plannedReferenceCount===0}><Clapperboard size={15}/>{generationActive?t("chat.c33152e8"):startingGeneration?t("chat.54df2fc6"):t("chat.836e0ce9")}</button></div>}<button className="chat-send" onClick={()=>void sendWithAttachments()} aria-label={t("chat.98e7f157")} disabled={!creation.ready||busy||creation.busy||uploading||generationActive||(!draft.trim()&&!stagedAttachments.length)}>{busy||uploading?<><LoaderCircle size={17} className="spin"/><span style={{fontSize:11}}>{uploading?"画像をアップロード中":"送信中"}</span></>:<ArrowUp size={18}/>}</button></div>
   <div className="chat-composer-foot">{generationActive?<span className="chat-generation-lock" role="status">{t("chat.video.chatLocked")}</span>:<><span><ImagePlus size={12}/> {t("chat.84cb5dc1")}</span><span>{t("chat.e42d16ff")}</span></>}</div></div>
   {optionPreview&&<div className="catalog-details-scrim" onMouseDown={event=>{if(event.target===event.currentTarget)setOptionPreview(null)}}><section className="catalog-details-dialog" role="dialog" aria-modal="true" aria-label={t("chat.option.detailsTitle")}><button type="button" className="image-preview-close" aria-label={t("chat.3da5c185")} onClick={()=>setOptionPreview(null)}><X size={20}/></button><img src={optionMedia(optionPreview.group,optionPreview.option)} alt="" onError={event=>{event.currentTarget.src=optionMedia(optionPreview.group,optionPreview.option,true)}}/><div className="catalog-details-copy"><span>{choiceGroups.find(group=>group.id===optionPreview.group)?.label}</span><h2>{optionPreview.option.label}</h2><p>{optionPreview.option.description}</p></div><button type="button" className="primary-button" disabled={busy||uploading||generationActive} onClick={()=>{const selection=optionPreview;setOptionPreview(null);void choose(selection.group,selection.option)}}>{t("chat.afb23001")}</button></section></div>}
   {previewAsset&&<div className="image-preview-scrim" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setPreviewAsset(null)}}><div className="image-preview-dialog" role="dialog" aria-modal="true" aria-label={t("chat.a62906ed")}><button className="image-preview-close" aria-label={t("chat.3da5c185")} onClick={()=>setPreviewAsset(null)}><X size={20}/></button><img src={previewAsset.url} alt={previewAsset.fileName??t("chat.8532fd25")}/>{previewAsset.referenceRole&&<b className="image-preview-role">{previewAsset.referenceRole==="product"?t("chat.00492206"):previewAsset.referenceRole==="creator"?t("chat.1a359744"):previewAsset.referenceRole==="product_demo"?t("chat.ae352c26"):t("chat.6a315767")}</b>}{previewAsset.referenceReason&&<p className="image-preview-reason">{previewAsset.referenceReason}</p>}<span>{previewAsset.fileName??t("chat.8532fd25")}</span>{previewAsset.attribution&&<a href={previewAsset.attribution.sourceUrl} target="_blank" rel="noreferrer">{t("chat.d6b7df1f")}</a>}</div></div>}
   <PlanUpgradeDialog reason={upgradeReason} onClose={()=>setUpgradeReason("")}/>
  </section>
 </div>;
}
