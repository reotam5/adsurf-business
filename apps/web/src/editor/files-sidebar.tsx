import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { AudioLines, FileImage, Film, MoreHorizontal, Plus, Search, X } from 'lucide-react';
import { FILE_LIBRARY_DRAG_TYPE, fileLibraryDragData } from './files-library-contract';
import type { FileLibraryAsset, FileLibraryLoader } from './files-library-contract';
import { useFilesLibrary } from './use-files-library';
import './files-sidebar.css';

export type FilesSidebarProps = {
  contextKey: string; loadPage: FileLibraryLoader; active: boolean;
  onClose: () => void; onSelect?: (asset: FileLibraryAsset) => void;
  onDragAsset?: (asset: FileLibraryAsset | null) => void;
  onUpload?: () => void; uploadDisabledReason?: string;
  onHomeMenu?: () => void;
  generatedDropsEnabled?: boolean;
  reuseEnabled?: boolean;
};
// Sibling of the canvas in a flex row, NOT a modal or canvas overlay.
export function FilesSidebar({ contextKey, loadPage, active, onClose, onSelect, onDragAsset, onUpload, uploadDisabledReason, onHomeMenu, generatedDropsEnabled = false, reuseEnabled = false }: FilesSidebarProps) {
  const library=useFilesLibrary({contextKey,loadPage,active});
  const [searchOpen,setSearchOpen]=useState(false);
  const [search,setSearch]=useState('');
  const [failedPreviews,setFailedPreviews]=useState<Set<string>>(()=>new Set());
  const searchInput=useRef<HTMLInputElement>(null);
  const [clock,setClock]=useState(Date.now);
  useEffect(()=>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    const schedule=()=>{
      const now=Date.now();setClock(now);
      const times=library.assets.flatMap(a=>[Date.parse(a.previewExpiresAt),a.expiresAt?Date.parse(a.expiresAt):Infinity]).filter(t=>Number.isFinite(t)&&t>now);
      if(times.length)timer=setTimeout(schedule,Math.max(1,Math.min(60_000,Math.min(...times)-now+1)));
    };
    schedule();return ()=>clearTimeout(timer);
  },[library.assets]);
  if(!active)return null;
  const visible=library.assets.filter(a=>a.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
  const startDrag=(event:DragEvent<HTMLButtonElement>,asset:FileLibraryAsset)=>{
    const raw=!reuseEnabled||(asset.source==='generated'&&!generatedDropsEnabled)?null:fileLibraryDragData(asset,contextKey);
    if(!raw){event.preventDefault();return;}
    event.dataTransfer.clearData();event.dataTransfer.setData(FILE_LIBRARY_DRAG_TYPE,raw);event.dataTransfer.effectAllowed='copy';
    onDragAsset?.(asset);
  };
  return <aside className="flow-files" aria-label="Files" onKeyDown={event=>{if(event.key==='Delete'||event.key==='Backspace')event.stopPropagation();}}>
    <header className="flow-files-heading"><h2>Files</h2><div>
      <button type="button" aria-label="Search files" aria-expanded={searchOpen} onClick={()=>{setSearchOpen(v=>!v);setTimeout(()=>searchInput.current?.focus(),0);}}><Search size={15}/></button>
      <button type="button" aria-label="Close Files" onClick={onClose}><X size={15}/></button>
    </div></header>
    {searchOpen&&<div className="flow-files-search"><Search size={14}/><input ref={searchInput} aria-label="Search loaded files" placeholder="Search files" value={search} onChange={e=>setSearch(e.target.value)}/>{search&&<button type="button" aria-label="Clear search" onClick={()=>setSearch('')}><X size={13}/></button>}</div>}
    <div className="flow-files-home"><span>Home</span><div>
      <button type="button" aria-label="Upload file" title={uploadDisabledReason??'Upload file'} disabled={!onUpload||!!uploadDisabledReason} onClick={onUpload}><Plus size={15}/></button>
      <button type="button" aria-label="Home menu" disabled={!onHomeMenu} title={!onHomeMenu?'No folder actions available':'Home menu'} onClick={onHomeMenu}><MoreHorizontal size={15}/></button>
    </div></div>
    <div className="flow-files-owner" aria-label="Showing your own files"><span>+ Owner</span></div>
    {!reuseEnabled&&<p className="flow-files-status" role="status">表示のみ。入力としての再利用は確認中です。</p>}
    {searchOpen&&<p className="flow-files-status">読み込み済みのファイルだけを検索します。</p>}
      {library.assets.some(a=>failedPreviews.has(a.id+':'+a.previewUrl))&&<div className="flow-files-status" role="status">プレビューを読み込めません。<button type="button" onClick={()=>void library.reload()}>Refresh files</button></div>}
    <div className="flow-files-list" aria-busy={library.loading}>
      {library.error&&<div className="flow-files-status" role="alert"><p>{library.error}</p><button type="button" onClick={()=>void library.reload()}>Refresh files</button></div>}
      {!library.loading&&!library.error&&!visible.length&&<p className="flow-files-status">{search?'No matching loaded files':'No files yet'}</p>}
      {visible.map(asset=>{
        const failed=failedPreviews.has(asset.id+':'+asset.previewUrl);
        const expired=Date.parse(asset.previewExpiresAt)<=clock || (asset.expiresAt!==null&&Date.parse(asset.expiresAt)<=clock);
        const ready=reuseEnabled&&(asset.source!=='generated'||generatedDropsEnabled)&&!!fileLibraryDragData(asset,contextKey);
        const reason=failed?'プレビューを読み込めません。ファイル一覧を更新してください。':!reuseEnabled?'Files are view-only while input reuse is being verified':expired?'Preview expired. Refresh files.':asset.source==='generated'&&!generatedDropsEnabled?'Generated file reuse is not yet available':asset.unavailableReason??asset.name;
        return <button type="button" key={asset.id} className="flow-files-row" draggable={ready} aria-disabled={!ready} title={reason}
          onDragStart={e=>startDrag(e,asset)} onDragEnd={()=>onDragAsset?.(null)} onClick={()=>{if(ready)onSelect?.(asset);}}>
          <span className="flow-files-thumb">{asset.kind==='image'&&!expired&&!failed?<img src={asset.previewUrl} alt="" loading="lazy" draggable={false} onError={()=>setFailedPreviews(previous=>new Set([...previous,asset.id+':'+asset.previewUrl]))}/>:asset.kind==='video'?<Film size={15}/>:asset.kind==='audio'?<AudioLines size={15}/>:<FileImage size={15}/>}</span>
          <span className="flow-files-name">{asset.name}</span>{(!ready||failed)&&<span className="flow-files-unavailable" aria-label={expired?'Preview expired. Refresh files.':'Not available as current input'}>!</span>}
        </button>;
      })}
      {library.assets.some(a=>Date.parse(a.previewExpiresAt)<=clock || (a.expiresAt!==null&&Date.parse(a.expiresAt)<=clock))&&<div className="flow-files-status" role="status">Preview expired. <button type="button" onClick={()=>void library.reload()}>Refresh files</button></div>}
      {library.loading&&<p className="flow-files-status" role="status">Loading files...</p>}
      {library.nextCursor&&!library.loading&&!library.error&&<button type="button" className="flow-files-more" onClick={()=>void library.loadMore()}>Load more</button>}
    </div>
  </aside>;
}
