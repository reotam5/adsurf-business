import { AbsoluteFill, Audio, Sequence, Video, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
export type TimelineSegment={id:string;clipNodeId:string;clipVersion:number;start:number;trimStart:number;duration:number;volume:number;speed?:number;audioFadeIn?:number;audioFadeOut?:number;scale?:number;rotation?:number;positionX?:number;positionY?:number;opacity?:number;fit?:"cover"|"contain";transition:"cut"|"fade"};
export type TimelineOverlay={id:string;text:string;start:number;duration:number;x:number;y:number;fontSize:number;color:string};
export type TimelineAudio={id:string;assetId:string;start:number;duration:number;trimStart:number;volume:number;fadeIn:number;fadeOut:number;rightsConfirmed:boolean};
export type Timeline={width:number;height:number;fps:number;segments:TimelineSegment[];overlays:TimelineOverlay[];audioLayers?:TimelineAudio[];music:{assetId:string;volume:number;rightsConfirmed:boolean}|null};
export type StudioCompositionProps={timeline:Timeline;sources:Record<string,string>;musicUrl?:string;audioSources?:Record<string,string>};
export const timelineFrames=(timeline:Timeline)=>Math.max(1,Math.round(Math.max(...timeline.segments.map(s=>s.start+s.duration),0)*timeline.fps));
function Clip({segment,src}:{segment:TimelineSegment;src?:string}){
 const frame=useCurrentFrame(),{fps}=useVideoConfig();
 const fade=segment.transition==="fade"?Math.min(.3,segment.duration/4):0;
 const opacity=fade?interpolate(frame,[0,Math.max(1,Math.round(fade*fps))],[0,1],{extrapolateLeft:"clamp",extrapolateRight:"clamp"}):1;
 return <AbsoluteFill style={{opacity:opacity*(segment.opacity??1),backgroundColor:"#151b17"}}>{src?<Video src={src} startFrom={Math.round(segment.trimStart*fps)} playbackRate={segment.speed??1} volume={()=>{const time=frame/fps;const fadeIn=segment.audioFadeIn??0,fadeOut=segment.audioFadeOut??0;return segment.volume*Math.min(1,fadeIn?Math.max(0,time/fadeIn):1,fadeOut?Math.max(0,(segment.duration-time)/fadeOut):1)}} style={{transform:`translate(${(segment.positionX??0)*100}%,${(segment.positionY??0)*100}%) scale(${segment.scale??1}) rotate(${segment.rotation??0}deg)`,width:"100%",height:"100%",objectFit:segment.fit??"cover"}}/>:<AbsoluteFill style={{background:"linear-gradient(135deg,#344f3d,#c6b990)",justifyContent:"center",alignItems:"center",color:"white",fontSize:45}}>シーンのプレビュー</AbsoluteFill>}</AbsoluteFill>
}
function SoundLayer({layer,src}:{layer:TimelineAudio;src:string}){const frame=useCurrentFrame(),{fps}=useVideoConfig();return <Audio src={src} startFrom={Math.round(layer.trimStart*fps)} volume={()=>layer.volume*Math.min(1,layer.fadeIn?Math.max(0,frame/fps/layer.fadeIn):1,layer.fadeOut?Math.max(0,(layer.duration-frame/fps)/layer.fadeOut):1)}/>}
export function StudioComposition({timeline,sources,musicUrl,audioSources={}}:StudioCompositionProps){
 return <AbsoluteFill style={{backgroundColor:"#111",fontFamily:'"Noto Sans CJK JP", "Noto Sans JP", sans-serif'}}>
  {timeline.segments.map(s=><Sequence key={s.id} from={Math.round(s.start*timeline.fps)} durationInFrames={Math.max(1,Math.round(s.duration*timeline.fps))}><Clip segment={s} src={sources[`${s.clipNodeId}:${s.clipVersion}`]}/></Sequence>)}
  {timeline.overlays.map(o=><Sequence key={o.id} from={Math.round(o.start*timeline.fps)} durationInFrames={Math.max(1,Math.round(o.duration*timeline.fps))}><AbsoluteFill><div style={{position:"absolute",left:`${o.x*100}%`,top:`${o.y*100}%`,transform:"translate(-50%,-50%)",maxWidth:"84%",width:"max-content",boxSizing:"border-box",whiteSpace:"pre-wrap",overflowWrap:"anywhere",textAlign:"center",fontWeight:750,fontSize:o.fontSize,lineHeight:1.5,color:o.color,padding:"12px 22px",borderRadius:12,backgroundColor:"rgba(0,0,0,.48)",textShadow:"0 2px 8px rgba(0,0,0,.25)"}}>{o.text}</div></AbsoluteFill></Sequence>)}
  {timeline.audioLayers?.filter(a=>a.rightsConfirmed&&audioSources[a.assetId]).map(a=><Sequence key={a.id} from={Math.round(a.start*timeline.fps)} durationInFrames={Math.max(1,Math.round(a.duration*timeline.fps))}><SoundLayer layer={a} src={audioSources[a.assetId]}/></Sequence>)}
  {musicUrl&&timeline.music?.rightsConfirmed&&<Audio src={musicUrl} volume={timeline.music.volume}/>}
 </AbsoluteFill>
}
