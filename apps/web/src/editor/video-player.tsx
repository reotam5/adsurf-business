import { useEffect, useRef, useState, type ReactNode } from "react";
import { Play, Pause, Volume2, VolumeX, Maximize, Download } from "lucide-react";
import { formatClock } from "./audio-player";
import { useTranslation } from "react-i18next";

// Controls reflect only the actual loaded video, never a planned composition.
export function VideoPlayer({url,downloadUrl,volume=1,muted=false,onPosition,overlay=false,mediaAction,onSurfaceClick}:{url:string;downloadUrl?:string|null;volume?:number;muted?:boolean;onPosition?:(p:{t:number;d:number})=>void;overlay?:boolean;mediaAction?:ReactNode;onSurfaceClick?:()=>void}) {
  const { t } = useTranslation();
  const video=useRef<HTMLVideoElement>(null);
  const box=useRef<HTMLDivElement>(null);
  // PRV: optional surface click (large preview). Guarded by press position so a
  // press that turns into a node drag never fires it.
  const surfaceDown=useRef<{x:number;y:number}|null>(null);
  const generation=useRef(0);
  const live=useRef(false);
  const [playing,setPlaying]=useState(false);
  const [time,setTime]=useState(0);
  const [duration,setDuration]=useState(0);
  const [error,setError]=useState(false);
  const [fullscreenError,setFullscreenError]=useState(false);
  const [quiet,setQuiet]=useState(muted);
  const [level,setLevel]=useState(volume);
  useEffect(()=>{
    const el=video.current;live.current=true;generation.current++;if(el)el.src=url;
    setTime(0);setDuration(0);setPlaying(false);setError(false);setFullscreenError(false);onPosition?.({t:0,d:0});
    return ()=>{live.current=false;generation.current++;if(el){el.pause();el.removeAttribute("src");el.load();}};
  },[url]);
  const current=(el:HTMLVideoElement|null)=>live.current&&el!==null&&el===video.current;
  const retry=()=>{const el=video.current;if(!current(el)||!el)return;generation.current++;el.pause();setTime(0);setDuration(0);setPlaying(false);setError(false);onPosition?.({t:0,d:0});el.removeAttribute("src");el.load();el.src=url;el.load();};
  useEffect(()=>{setQuiet(muted);setLevel(volume);if(video.current){video.current.muted=muted;video.current.volume=volume;}},[muted,volume,url]);
  const update=()=>{const v=video.current;if(!current(v)||!v)return;const d=Number.isFinite(v.duration)?v.duration:0;setTime(v.currentTime);setDuration(d);onPosition?.({t:v.currentTime,d});};
  const toggle=()=>{const v=video.current;if(!current(v)||!v)return;const token=++generation.current;if(v.paused){setError(false);void v.play().catch(()=>{if(current(v)&&generation.current===token)setError(true);});}else v.pause();};
  return <div ref={box} className={`vid-player nodrag${overlay?" vid-overlay":""}${mediaAction?" vid-with-action":""}`}>
    <video key={url} ref={video} src={url} playsInline disableRemotePlayback preload="metadata" muted={quiet} data-surface-click={onSurfaceClick?"":undefined} onPointerDown={e=>{if(onSurfaceClick)surfaceDown.current={x:e.clientX,y:e.clientY};}} onClick={e=>{if(!onSurfaceClick)return;const p=surfaceDown.current;surfaceDown.current=null;if(p&&Math.hypot(e.clientX-p.x,e.clientY-p.y)>6)return;onSurfaceClick();}} onVolumeChange={e=>{if(!current(e.currentTarget))return;setQuiet(e.currentTarget.muted);setLevel(e.currentTarget.volume);}} onLoadedMetadata={e=>{if(!current(e.currentTarget))return;e.currentTarget.volume=volume;setError(false);update();}} onTimeUpdate={e=>{if(current(e.currentTarget))update();}} onPlay={e=>{if(current(e.currentTarget))setPlaying(true);}} onPause={e=>{if(current(e.currentTarget))setPlaying(false);}} onEnded={e=>{if(current(e.currentTarget))setPlaying(false);}} onError={e=>{if(current(e.currentTarget)){setPlaying(false);setError(true);}}}/>
    {mediaAction&&<div className="vid-media-action">{mediaAction}</div>}
    {overlay&&<><a className="vid-overlay-download" href={downloadUrl??url} download target="_blank" rel="noreferrer" aria-label={t("動画をダウンロード")}><Download size={14}/></a><button className="vid-overlay-speaker" aria-label={quiet ? t("動画のミュート解除") : t("動画をミュート")} onClick={()=>{if(video.current)video.current.muted=!quiet;}}>{quiet?<VolumeX size={14}/>:<Volume2 size={14}/>}</button></>}
    <div className="vid-controls">
      <button aria-label={playing ? t("動画を一時停止") : t("動画を再生")} onClick={toggle}>{playing?<Pause size={13}/>:<Play size={13}/>}</button>
      <span className="vid-time">{formatClock(time)} / {formatClock(duration)}</span>
      <input aria-label={t("動画の再生位置")} title={t("再生位置")} type="range" min={0} max={duration||1} step={0.01} value={Math.min(time,duration||1)} disabled={!duration} onChange={e=>{if(video.current){video.current.currentTime=Number(e.target.value);update();}}}/>
      <button aria-label={quiet ? t("動画のミュート解除") : t("動画をミュート")} onClick={()=>{if(video.current)video.current.muted=!quiet;}}>{quiet?<VolumeX size={13}/>:<Volume2 size={13}/>}</button>
      <input className="vid-volume" aria-label={t("動画の再生音量")} type="range" min={0} max={1} step={0.01} value={level} onChange={e=>{if(video.current)video.current.volume=Number(e.target.value);}}/>
      <a tabIndex={overlay?-1:undefined} aria-hidden={overlay?true:undefined} href={downloadUrl ?? url} download target="_blank" rel="noreferrer" aria-label={t("動画をダウンロード")}><Download size={13}/></a>
      <button aria-label={t("動画を全画面表示")} onClick={()=>{const el=video.current;const token=generation.current;const target=box.current;if(target?.requestFullscreen)void target.requestFullscreen().catch(()=>{if(current(el)&&generation.current===token)setFullscreenError(true);});else if(current(el))setFullscreenError(true);}}><Maximize size={13}/></button>
    </div>
    {fullscreenError&&<div className="vid-error" role="status">{t("全画面表示を開始できませんでした。")}</div>}
    {error&&<div className="vid-error" role="status">{t("動画を再生できません。再試行するか、ダウンロードして確認してください。")}<button onClick={retry}>{t("再試行")}</button></div>}
  </div>;
}
