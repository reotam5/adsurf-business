import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { AudioLines, FileImage, Film, MoreHorizontal, Plus, Search, X } from 'lucide-react';
import { FILE_LIBRARY_DRAG_TYPE, fileLibraryDragData } from './files-library-contract';
import type { FileLibraryAsset, FileLibraryLoader } from './files-library-contract';
import { useFilesLibrary } from './use-files-library';
import { useTranslation } from 'react-i18next';
import './files-sidebar.css';

export type FilesSidebarProps = {
  contextKey: string; loadPage: FileLibraryLoader; active: boolean;
  onClose: () => void; onSelect?: (asset: FileLibraryAsset) => void;
  onSaveAsset?: (asset: FileLibraryAsset) => void;
  onDragAsset?: (asset: FileLibraryAsset | null) => void;
  onUpload?: () => void; uploadDisabledReason?: string;
  onHomeMenu?: () => void;
  generatedDropsEnabled?: boolean;
  reuseEnabled?: boolean;
};
// Sibling of the canvas in a flex row, NOT a modal or canvas overlay.
export function FilesSidebar({ contextKey, loadPage, active, onClose, onSelect, onSaveAsset, onDragAsset, onUpload, uploadDisabledReason, onHomeMenu, generatedDropsEnabled = false, reuseEnabled = false }: FilesSidebarProps) {
  const { t } = useTranslation();
  const library=useFilesLibrary({contextKey,loadPage,active});
  const [searchOpen,setSearchOpen]=useState(false);
  const [draggingId,setDraggingId]=useState<string|null>(null);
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
    setDraggingId(asset.id);onDragAsset?.(asset);
  };
  return <aside className="flow-files" aria-label={t("ファイル")} onKeyDown={event=>{if(event.key==='Delete'||event.key==='Backspace')event.stopPropagation();}}>
    <header className="flow-files-heading"><h2>{t("ファイル")}</h2><div>
      <button type="button" aria-label={t("ファイルを検索")} aria-expanded={searchOpen} onClick={()=>{setSearchOpen(v=>!v);setTimeout(()=>searchInput.current?.focus(),0);}}><Search size={15}/></button>
      <button type="button" aria-label={t("ファイルを閉じる")} onClick={onClose}><X size={15}/></button>
    </div></header>
    {searchOpen&&<div className="flow-files-search"><Search size={14}/><input ref={searchInput} aria-label={t("読み込み済みファイルを検索")} placeholder={t("ファイルを検索")} value={search} onChange={e=>setSearch(e.target.value)}/>{search&&<button type="button" aria-label={t("検索をクリア")} onClick={()=>setSearch('')}><X size={13}/></button>}</div>}
    <div className="flow-files-home"><span>{t("ホーム")}</span><div>
      <button type="button" aria-label="Upload file" title={uploadDisabledReason??'Upload file'} disabled={!onUpload||!!uploadDisabledReason} onClick={onUpload}><Plus size={15}/></button>
      <button type="button" aria-label="Home menu" disabled={!onHomeMenu} title={!onHomeMenu?'No folder actions available':'Home menu'} onClick={onHomeMenu}><MoreHorizontal size={15}/></button>
    </div></div>
    <div className="flow-files-owner" aria-label={t("自分のファイル")}><span>{t("自分のファイル")}</span></div>
    {!reuseEnabled&&<p className="flow-files-status" role="status">{t("表示のみ。入力としての再利用は確認中です。")}</p>}
    {searchOpen&&<p className="flow-files-status">{t("読み込み済みのファイルだけを検索します。")}</p>}
      {library.assets.some(a=>failedPreviews.has(a.id+':'+a.previewUrl))&&<div className="flow-files-status" role="status">{t("プレビューを読み込めません。")}<button type="button" onClick={()=>void library.reload()}>{t("一覧を更新")}</button></div>}
    <div className="flow-files-list" aria-busy={library.loading}>
      {library.error&&<div className="flow-files-status" role="alert"><p>{library.error}</p><button type="button" onClick={()=>void library.reload()}>{t("一覧を更新")}</button></div>}
      {!library.loading&&!library.error&&!visible.length&&<p className="flow-files-status">{search ? t('一致するファイルはありません') : t('ファイルはありません')}</p>}
      {visible.map(asset=>{
        const failed=failedPreviews.has(asset.id+':'+asset.previewUrl);
        const expired=Date.parse(asset.previewExpiresAt)<=clock || (asset.expiresAt!==null&&Date.parse(asset.expiresAt)<=clock);
        const ready=reuseEnabled&&(asset.source!=='generated'||generatedDropsEnabled)&&!!fileLibraryDragData(asset,contextKey);
        const reason=failed ? t('プレビューを読み込めません。ファイル一覧を更新してください。') : !reuseEnabled ? t('再利用は現在確認中です') : expired ? t('プレビュー期限切れです。 一覧を更新.') : asset.source==='generated'&&!generatedDropsEnabled ? t('生成ファイルの再利用は現在確認中です') : asset.unavailableReason ?? asset.name;
        return <button type="button" key={asset.id} className={`flow-files-row${draggingId===asset.id?" is-dragging":""}`} draggable={ready} aria-disabled={!ready} title={reason}
          onDragStart={e=>startDrag(e,asset)} onDragEnd={()=>{setDraggingId(null);onDragAsset?.(null);}} onClick={()=>{if(ready)onSelect?.(asset);}}>
          <span className="flow-files-thumb">{asset.kind==='image'&&!expired&&!failed?<img src={asset.previewUrl} alt="" loading="lazy" draggable={false} onError={()=>setFailedPreviews(previous=>new Set([...previous,asset.id+':'+asset.previewUrl]))}/>:asset.kind==='video'?<Film size={15}/>:asset.kind==='audio'?<AudioLines size={15}/>:<FileImage size={15}/>}</span>
          <span className="flow-files-name">{asset.name}</span>{!ready&&!failed&&!expired&&asset.source==='generated'&&onSaveAsset?<button type="button" className="flow-files-save" title={t('ファイルに保存して入力として使えるようにします')} onClick={e=>{e.stopPropagation();onSaveAsset(asset);}}>{t('保存')}</button>:(!ready||failed)&&<span className="flow-files-unavailable" aria-label={expired ? t('プレビュー期限切れです。 一覧を更新.') : t('現在の入力には利用できません')}>!</span>}
        </button>;
      })}
      {library.assets.some(a=>Date.parse(a.previewExpiresAt)<=clock || (a.expiresAt!==null&&Date.parse(a.expiresAt)<=clock))&&<div className="flow-files-status" role="status">{t("プレビュー期限切れです。")} <button type="button" onClick={()=>void library.reload()}>{t("一覧を更新")}</button></div>}
      {library.loading&&<p className="flow-files-status" role="status">{t('読み込み中…')}</p>}
      {library.nextCursor&&!library.loading&&!library.error&&<button type="button" className="flow-files-more" onClick={()=>void library.loadMore()}>{t("さらに読み込む")}</button>}
    </div>
  </aside>;
}
