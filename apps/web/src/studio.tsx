import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowUp, Check, ChevronRight, Clock3, Film, ImagePlus, LoaderCircle, MessageSquareText, Plus, RotateCcw, Sparkles, X } from "lucide-react";
import "./studio.css";
const StudioEditor=lazy(()=>import("./studio-editor").then(m=>({default:m.StudioEditor})));

type Kind="story"|"character-face"|"character-outfit"|"character-sheet"|"prop"|"location"|"storyboard"|"clip"|"composition";
type Content={title:string;description:string;prompt:string;assetId?:string;generationId?:string;duration?:number;overlayText?:string;composition?:any};
type StudioNode={id:string;kind:Kind;label:string;currentVersion:number;approvedVersion:number|null;content:Content;dependencies:Record<string,number>;revisions:{version:number;content:Content;createdAt:string}[];status:string;staleReasons:string[];affectedNodeIds:string[]};
type StudioState={revision:number;nodes:StudioNode[];messages:{id:string;role:string;text:string;proposals?:any[];baseRevision?:number}[]};
const labels:Record<Kind,string>={story:"ストーリー",'character-face':"顔",'character-outfit':"衣装",'character-sheet':"キャラクターシート",prop:"小道具",location:"ロケーション",storyboard:"ストーリーボード",clip:"シーン動画",composition:"編集"};
const stages=[{id:"story",label:"ストーリー",description:"広告の伝え方を決めましょう。選んだ後も、いつでも変更できます。",kinds:["story"]},{id:"resources",label:"素材",description:"登場人物・衣装・小道具・場所。ストーリーに必要なものだけを用意します。",kinds:["character-face","character-outfit","character-sheet","prop","location"]},{id:"storyboard",label:"絵コンテ",description:"承認済みの素材を使って、シーンごとの構図と動きを確認します。",kinds:["storyboard"]},{id:"clips",label:"シーン動画",description:"シーンごとに生成・確認。ひとつの変更で、他の動画を作り直す必要はありません。",kinds:["clip"]},{id:"edit",label:"編集",description:"完成形から調整。テキスト・タイミング・音楽を個別に編集できます。",kinds:["composition"]}];
async function request(path:string,options:RequestInit={}){const r=await fetch(path,{credentials:"include",...options,headers:{...(options.body?{"Content-Type":"application/json"}:{}),...options.headers}});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error??"読み込めませんでした。もう一度お試しください。");return d}
const draftKey=(id:string)=>`adsurf:studio:draft:${id}`;
function readDraft(id:string){try{return localStorage.getItem(draftKey(id))??""}catch{return ""}}
function keepDraft(id:string,value:string){try{localStorage.setItem(draftKey(id),value)}catch{}}
export function Studio({project}:{project:any}){
 const id=project.project.id;const [state,setState]=useState<StudioState|null>(null);const [stage,setStage]=useState("story");const [error,setError]=useState("");const [busy,setBusy]=useState(false);const lock=useRef(false);const [selected,setSelected]=useState<string|null>(null);const [creating,setCreating]=useState<Kind|null>(null);const [chat,setChat]=useState(()=>readDraft(id));const [chatOpen,setChatOpen]=useState(true);const [chatBusy,setChatBusy]=useState(false);const [pendingText,setPendingText]=useState("");const chatInput=useRef<HTMLTextAreaElement>(null);const chatLock=useRef(false);
 const load=async()=>{try{const d=await request(`/api/projects/${id}/studio`);setState(d);setError("")}catch(e:any){setError(e.message)}};
 useEffect(()=>{setState(null);setSelected(null);setChat(readDraft(id));void load()},[id]);
 const command=async(operation:any)=>{if(lock.current||!state)return;lock.current=true;setBusy(true);setError("");try{const d=await request(`/api/projects/${id}/studio/commands`,{method:"POST",body:JSON.stringify({expectedRevision:state.revision,requestId:crypto.randomUUID(),operation})});setState(d);return d}catch(e:any){setError(e.message);throw e}finally{lock.current=false;setBusy(false)}};
 const sendChat=async()=>{
  const message=chat.trim();if(!message||chatLock.current||!state)return;
  chatLock.current=true;setChatBusy(true);setError("");
  const pendingKey=`adsurf:studio:pending:${id}`;
  try{
   let pending:any;try{pending=JSON.parse(localStorage.getItem(pendingKey)??"null")}catch{}
   const requestId=pending?.message===message?pending.requestId:crypto.randomUUID();
   localStorage.setItem(pendingKey,JSON.stringify({message,requestId}));setPendingText(message);
   const result=await request(`/api/projects/${id}/studio/assistant`,{method:"POST",body:JSON.stringify({requestId,expectedRevision:state.revision,message})});
   // Task is durable. Reload can safely resume this exact task without re-spend.
   localStorage.setItem(pendingKey,JSON.stringify({message,requestId,taskId:result.taskId}));
   await watchTask(result.taskId,message,pendingKey);
  }catch(e:any){setError(e.message);setPendingText("")}finally{chatLock.current=false;setChatBusy(false)}
 };
 const watchTask=async(taskId:string,message:string,pendingKey:string)=>{
  for(let i=0;i<70;i++){
   const {task}=await request(`/api/projects/${id}/studio/tasks/${taskId}`);
   if(task.state==="complete"){await load();setChat(value=>value===message?"":value);keepDraft(id,"");localStorage.removeItem(pendingKey);setPendingText("");return}
   if(task.state==="failed"){localStorage.removeItem(pendingKey);throw new Error(task.error??"応答を作れませんでした。入力内容は残っています。")}
   await new Promise(r=>setTimeout(r,2000));
  }
  throw new Error("応答に時間がかかっています。内容は保存されています。画面を開き直すと再開できます。");
 };
 useEffect(()=>{const key=`adsurf:studio:pending:${id}`;let pending:any;try{pending=JSON.parse(localStorage.getItem(key)??"null")}catch{}if(pending?.taskId&&!chatLock.current){chatLock.current=true;setChatBusy(true);setPendingText(pending.message);void watchTask(pending.taskId,pending.message,key).catch(e=>setError(e.message)).finally(()=>{chatLock.current=false;setChatBusy(false)})}},[id]);
 const applyProposal=async(proposal:any,messageId:string,proposalIndex:number)=>{try{const d=await command({action:"save",proposalMessageId:messageId,proposalIndex,...(proposal.id?{id:proposal.id}:{}),kind:proposal.kind,content:proposal.content,dependencyIds:proposal.dependencyIds});if(d){const n=d.nodes.find((n:any)=>n.id===proposal.id)??d.nodes.at(-1);setStage(stages.find(s=>s.kinds.includes(n.kind))?.id??"story");setSelected(n.id)}}catch{}};
 const activeStage=stages.find(s=>s.id===stage)!;const nodes=state?.nodes.filter(n=>activeStage.kinds.includes(n.kind))??[];const node=state?.nodes.find(n=>n.id===selected);const assets=project.assets??[];
 const open=(n:StudioNode)=>{setCreating(null);setSelected(n.id)};
 const add=()=>{setSelected(null);setCreating(activeStage.kinds[0] as Kind)};
 const firstCut=async()=>{const ids=state?.nodes.filter(n=>n.kind==="clip"&&n.status==="approved").map(n=>n.id)??[];try{const d=await command({action:"first-cut",clipIds:ids,width:1080,height:1920});if(d)setSelected(d.nodes.at(-1).id)}catch{}};
 return <div className="studio-root">
  <div className="studio-top"><div><span className="studio-kicker">AD STUDIO</span><h2>アイデアを、一本の広告に。</h2></div><button className="secondary-button studio-chat-toggle" onClick={()=>setChatOpen(!chatOpen)}><MessageSquareText size={16}/> アシスタント</button></div>
  <nav className="studio-stages" aria-label="制作のステップ">{stages.map((s,i)=>{const all=state?.nodes.filter(n=>s.kinds.includes(n.kind))??[];const done=all.length>0&&all.every(n=>n.status==="approved");return <button key={s.id} className={stage===s.id?"active":""} onClick={()=>{setStage(s.id);setSelected(null);setCreating(null)}}><span>{done?<Check size={13}/>:i+1}</span>{s.label}{i<4&&<ChevronRight size={12}/>}</button>})}</nav>
  {error&&<div className="studio-error" role="alert">{error}<button onClick={()=>void load()}>最新の状態を読み込む</button><span>編集中の内容は、この画面に残っています。</span></div>}
  <div className={`studio-workspace ${chatOpen?"with-chat":""}`}>
   <main className="studio-main" aria-busy={busy}>
    {!state?<div className="studio-loading"><LoaderCircle className="spin"/> 制作データを読み込み中</div>:<>
     <header className="studio-section-head"><div><h3>{activeStage.label}</h3><p>{activeStage.description}</p></div><button className="secondary-button" onClick={add}><Plus size={15}/> 追加</button></header>
     {stage==="edit"&&!nodes.length&&<div className="studio-empty"><Film size={30}/><h3>最初の編集を、ここから。</h3><p>承認したシーン動画から、タイミングとテキストを含む編集を作ります。編集中の内容は上書きしません。</p><button className="primary-button" disabled={busy||!state.nodes.some(n=>n.kind==="clip"&&n.status==="approved")} onClick={()=>void firstCut()}><Sparkles size={16}/> ファーストカットを作成</button></div>}
     {stage!=="edit"&&!nodes.length&&!creating&&<div className="studio-empty"><Sparkles size={30}/><h3>{stage==="story"?"どんな商品・お店の広告ですか？":`${activeStage.label}を準備しましょう`}</h3><p>{stage==="story"?"商品のリンクや説明から始められます。アシスタントと相談しながら、方向性を選びましょう。":"前のステップに戻っても、作った素材や動画は残ります。"}</p><button className="primary-button" onClick={()=>{if(stage==="story"){setChatOpen(true);chatInput.current?.focus();chatInput.current?.scrollIntoView({block:"center",behavior:"smooth"})}else add()}}><Sparkles size={16}/> {stage==="story"?"商品について伝える":"追加する"}</button></div>}
     <div className="studio-node-grid">{nodes.map(n=>{const media=assets.find((a:any)=>a.id===n.content.assetId);return <button key={n.id} className={`studio-node-card ${selected===n.id?"selected":""}`} onClick={()=>open(n)}>{media?.url&&media.contentType?.startsWith("image/")?<img src={media.url} alt={n.label}/>:<div className="studio-card-art">{n.kind==="clip"||n.kind==="composition"?<Film size={28}/>:<ImagePlus size={28}/>}</div>}<div className="studio-card-copy"><span className={`studio-status ${n.status}`}>{n.status==="approved"?"承認済み":n.status==="needs-review"?"変更の確認が必要":"確認待ち"} · v{n.currentVersion}</span><h4>{n.label}</h4><p>{n.content.description||labels[n.kind]}</p></div></button>})}</div>
     {(creating||node)&&<NodeEditor key={`${selected??creating}:${node?.currentVersion??0}`} node={node} kind={creating??node!.kind} nodes={state.nodes} assets={assets} videos={project.videoGallery??[]} busy={busy} close={()=>{setSelected(null);setCreating(null)}} save={async(kind,content,dependencyIds)=>{try{const d=await command({action:"save",...(node?{id:node.id}:{}),kind,content,dependencyIds});if(d){setCreating(null);setSelected(node?.id??d.nodes.at(-1).id)}}catch{throw new Error("Save failed")}}} approve={async()=>{try{await command({action:"approve",id:node!.id})}catch{}}} restore={async version=>{try{await command({action:"restore",id:node!.id,version})}catch{}}}/>}
    </>}
   </main>
   {chatOpen&&<aside className="studio-assistant"><header><div><Sparkles size={17}/><b>制作アシスタント</b></div><button className="icon-button" aria-label="アシスタントを閉じる" onClick={()=>setChatOpen(false)}><X size={16}/></button></header><div className="studio-chat-messages"><div className="studio-assistant-bubble">リンクや商品の説明、変えたいことを教えてください。どのステップからでも相談できます。</div>{state?.messages.map(m=><div className={`studio-message ${m.role}`} key={m.id}>{m.text}{m.proposals?.map((p:any,i:number)=><div className="studio-proposal" key={i}><b>{p.content.title}</b><p>{p.content.description}</p><small>{p.reason}</small><button className="secondary-button" disabled={busy} onClick={()=>void applyProposal(p,m.id,i)}>{p.id?"変更を確認して保存":"この案を使う"}</button></div>)}</div>)}{pendingText&&<div className="studio-message user">{pendingText}</div>}{chatBusy&&<div className="studio-thinking" role="status"><LoaderCircle size={14} className="spin"/> アイデアと構成を考えています…</div>}</div><div className="studio-chat-composer"><textarea ref={chatInput} aria-label="制作アシスタントへのメッセージ" placeholder="商品リンク、アイデア、変えたいこと…" value={chat} onChange={e=>{setChat(e.target.value);keepDraft(id,e.target.value)}} rows={3} onKeyDown={e=>{if(e.key==="Enter"&&(e.metaKey||e.ctrlKey)&&!e.nativeEvent.isComposing){e.preventDefault();void sendChat()}}}/><div><small>送信前の内容は自動保存されます</small><button className="studio-send" disabled={chatBusy||!chat.trim()||!state} onClick={()=>void sendChat()} aria-label="送信"><ArrowUp size={17}/></button></div><p className="studio-development-note">画像・動画の生成は、内容と料金を確認してから。会話だけで勝手に生成しません。</p></div></aside>}
  </div>
 </div>
}
function NodeEditor({node,kind,nodes,assets,videos,busy,close,save,approve,restore}:{node?:StudioNode;kind:Kind;nodes:StudioNode[];assets:any[];videos:any[];busy:boolean;close:()=>void;save:(kind:Kind,content:Content,dependencies:string[])=>Promise<void>;approve:()=>Promise<void>;restore:(v:number)=>Promise<void>}){
 const editorKey=`adsurf:studio:node:${node?.id??kind}:${node?.currentVersion??0}`;
 const [type,setType]=useState(kind),[content,setContent]=useState<Content>(()=>{try{const stored=JSON.parse(sessionStorage.getItem(editorKey)??"null");if(stored)return stored}catch{}return node?.content??{title:"",description:"",prompt:""}}),[deps,setDeps]=useState(Object.keys(node?.dependencies??{}));const [history,setHistory]=useState(false);const [dirty,setDirty]=useState(false);
 useEffect(()=>{if(dirty)try{sessionStorage.setItem(editorKey,JSON.stringify(content))}catch{}},[content,dirty,editorKey]);
 const update=(key:keyof Content,value:any)=>{setDirty(true);setContent(c=>({...c,[key]:value}))};
 const resources=["character-face","character-outfit","character-sheet","prop","location"];
 return <section className="studio-inspector"><header><div><span className="studio-kicker">{node?`VERSION ${node.currentVersion}`:"NEW ITEM"}</span><h3>{node?node.label:`${labels[kind]}を追加`}</h3></div><button className="icon-button" onClick={close} aria-label="閉じる"><X size={18}/></button></header>
  {node?.staleReasons.length?<div className="studio-impact"><b>元の内容が変更されています</b>{node.staleReasons.map((r,i)=><p key={i}>{r}</p>)}<small>既存の画像・動画はそのまま保存されています。内容と参照素材を確認し、新しいバージョンとして保存してください。</small></div>:null}
  {type==="composition"&&content.composition&&<Suspense fallback={<p>編集画面を読み込み中…</p>}><StudioEditor initial={content.composition} sources={Object.fromEntries(nodes.filter(n=>n.kind==="clip").flatMap(n=>n.revisions.map(r=>[`${n.id}:${r.version}`,assets.find(a=>a.id===r.content.assetId)?.url??(r.content.generationId?`/api/generations/${r.content.generationId}/file?preview=1`:"")])))} assets={assets} busy={busy} onSave={async timeline=>{await save(type,{...content,composition:timeline},deps);setContent(c=>({...c,composition:timeline}));setDirty(false)}}/></Suspense>}
  <div className="studio-edit-fields">
   {!node&&resources.includes(kind)&&<label>素材の種類<select value={type} onChange={e=>setType(e.target.value as Kind)}>{resources.map(k=><option value={k} key={k}>{labels[k as Kind]}</option>)}</select></label>}
   <label>タイトル<input value={content.title} maxLength={240} onChange={e=>update("title",e.target.value)} placeholder="例：朝の一杯が変わる"/></label>
   <label>{type==="story"?"ストーリー":"内容・演出"}<textarea rows={5} value={content.description} onChange={e=>update("description",e.target.value)} placeholder={type==="story"?"フック、伝えたいこと、最後のアクション…":"見た目、動き、雰囲気…"}/></label>
   {type!=="story"&&type!=="composition"&&<label>参照する素材<select value={content.assetId??""} onChange={e=>update("assetId",e.target.value||undefined)}><option value="">素材を選択</option>{assets.filter(a=>a.contentType?.startsWith(type==="clip"?"video/":"image/")).map(a=><option key={a.id} value={a.id}>{a.fileName}</option>)}</select></label>}
   {type==="clip"&&<><label>生成済みの動画<select value={content.generationId??""} onChange={e=>update("generationId",e.target.value||undefined)}><option value="">動画を選択</option>{videos.filter(v=>v.kind!=="assembly").map(v=><option key={v.id} value={v.id}>{v.title??`動画 ${v.id.slice(0,8)}`}</option>)}</select></label><label>長さ（秒）<input type="number" min="0.1" max="600" step="0.1" value={content.duration??5} onChange={e=>update("duration",Number(e.target.value))}/></label><label>画面に表示するテキスト<input value={content.overlayText??""} onChange={e=>update("overlayText",e.target.value)}/></label></>}
   {type!=="composition"&&<details><summary>生成プロンプト・参照関係</summary><label>生成プロンプト<textarea rows={4} value={content.prompt} onChange={e=>update("prompt",e.target.value)}/></label><fieldset><legend>この内容の元になるもの</legend>{nodes.filter(n=>n.id!==node?.id&&!node?.affectedNodeIds.includes(n.id)).map(n=><label className="studio-dependency" key={n.id}><input type="checkbox" checked={deps.includes(n.id)} onChange={e=>{setDirty(true);setDeps(d=>e.target.checked?[...d,n.id]:d.filter(id=>id!==n.id))}}/>{n.label} <small>v{n.currentVersion}</small></label>)}</fieldset></details>}
  </div>
  {node?.affectedNodeIds.length?<p className="studio-impact-summary">変更すると、関連する{node.affectedNodeIds.length}件に確認マークが付きます。自動で再生成・課金されることはありません。</p>:null}
  <footer><button className="primary-button" disabled={busy||!content.title.trim()} onClick={()=>void save(type,content,deps).then(()=>{setDirty(false);sessionStorage.removeItem(editorKey)}).catch(()=>{})}>{busy?<LoaderCircle size={15} className="spin"/>:<Check size={15}/>} {node?"新しいバージョンを保存":"保存"}</button>{node&&<button className="secondary-button" disabled={busy||dirty||node.status!=="draft"} onClick={()=>void approve()}>このバージョンを承認</button>}{dirty&&<small>承認する前に保存してください</small>}{node&&<button className="text-button" onClick={()=>setHistory(!history)}><Clock3 size={14}/> 履歴</button>}</footer>
  {history&&node&&<div className="studio-history">{node.revisions.slice().reverse().map(r=><div key={r.version}><div><b>v{r.version} · {r.content.title}</b><p>{r.content.description.slice(0,120)}</p></div><button className="secondary-button" disabled={busy||r.version===node.currentVersion} onClick={()=>void restore(r.version)}><RotateCcw size={13}/> 復元</button></div>)}</div>}
 </section>
}
