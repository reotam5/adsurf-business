import type {VedLocalCaptionResult,VedLocalLanguage,VedLocalProgress,VedLocalTranscriptionHost} from 'opencut-core/platform/local-transcription-host.js';
import {TranscriptionService} from 'opencut-core/services/transcription/service.js';
import {createTimelineAudioBuffer} from 'opencut-core/media/audio.js';
import {TICKS_PER_SECOND} from 'opencut-core/wasm/index.js';
import type {EditorCore} from 'opencut-core/core/index.js';
export interface LocalCaptionSnapshot {version:number;editRevision:string;sceneId:string;sessionId:string;historyHead:number;historyCursor:number;}
export interface LocalCaptionContext {editor:EditorCore;snapshot:LocalCaptionSnapshot;}
export function localCaptionSrt(result:VedLocalCaptionResult):string {
 const stamp=(seconds:number)=>{const ms=Math.round(seconds*1000);return `${Math.floor(ms/3600000).toString().padStart(2,'0')}:${Math.floor(ms/60000)%60 < 10?'0':''}${Math.floor(ms/60000)%60}:${Math.floor(ms/1000)%60 < 10?'0':''}${Math.floor(ms/1000)%60},${(ms%1000).toString().padStart(3,'0')}`;};
 return result.segments.map((s,i)=>`${i+1}\n${stamp(s.start)} --> ${stamp(s.end)}\n${s.text.replace(/[\r\n]+/g,' ').trim()}\n`).join('\n');
}
/** The shell owns history locks and CAS persistence. The controller owns the
 * cancellable worker, ephemeral result identity and bounded local audio. */
export function trimLocalAudioEdges(samples:Float32Array,rate=16000):{samples:Float32Array;offsetSeconds:number}{
 if(!Number.isSafeInteger(rate)||rate<=0||!samples.length)throw new Error('local_caption_no_audio');
 let power=0;for(const value of samples){if(!Number.isFinite(value))throw new Error('local_caption_invalid_audio');power+=value*value;}
 const overall=Math.sqrt(power/samples.length);if(overall<1e-5)throw new Error('local_caption_no_audio');
 const window=Math.max(1,Math.round(rate*.02)),threshold=Math.max(1e-5,overall*.02);
 let first=-1,last=0;
 for(let start=0;start<samples.length;start+=window){let energy=0;const end=Math.min(samples.length,start+window);for(let i=start;i<end;i++)energy+=samples[i]*samples[i];if(Math.sqrt(energy/(end-start))>=threshold){if(first<0)first=start;last=end;}}
 if(first<0)throw new Error('local_caption_no_audio');
 const pad=Math.round(rate*.1),start=Math.max(0,first-pad),end=Math.min(samples.length,last+pad);
 return {samples:samples.subarray(start,end),offsetSeconds:start/rate};
}
export function createLocalCaptionController(cfg:{
 capture<T>(run:(context:LocalCaptionContext)=>Promise<T>):Promise<T>;
 apply(snapshot:LocalCaptionSnapshot,content:string,actionId:string):Promise<void>;
 alive():boolean;
}):VedLocalTranscriptionHost & {dispose():void} {
 const service=new TranscriptionService(()=>new Worker(new URL('./video-edit-local-transcription-worker.ts',import.meta.url),{type:'module'}));
 let generation=0,busy=false,disposed=false;
 let draft:{result:VedLocalCaptionResult;snapshot:LocalCaptionSnapshot;actionId:string}|null=null;
 const cancel=()=>{generation++;busy=false;draft=null;service.cancel();};
 const live=(g:number)=>!disposed&&cfg.alive()&&generation===g;
 return {
  async start(language:VedLocalLanguage,onProgress?:(p:VedLocalProgress)=>void){
   if(disposed||!cfg.alive())throw new Error('Local captions session closed');
   if(busy)throw new Error('Local captions are already running');
   cancel();busy=true;const g=generation;
   const assertLive=()=>{if(!live(g))throw new DOMException('Cancelled','AbortError');};
   try{
    onProgress?.({phase:'preparing'});
    let snapshot!:LocalCaptionSnapshot,durationSeconds=0,inputOffsetSeconds=0;
    const samples=await cfg.capture(async context=>{
     assertLive();snapshot={...context.snapshot};const editor=context.editor;
     const duration=editor.timeline.getTotalDuration();durationSeconds=duration/TICKS_PER_SECOND;
     // Initial local mode deliberately bounds peak mixed-PCM/inference work.
     if(!Number.isFinite(durationSeconds)||durationSeconds<1||durationSeconds>300)throw new Error('local_caption_duration_bound');
     const audioContext=new AudioContext({sampleRate:16000});
     try{
      const mixed=await createTimelineAudioBuffer({tracks:editor.scenes.getActiveScene().tracks,mediaAssets:editor.media.getAssets(),duration,sampleRate:16000,audioContext,onCancel:()=>!live(g)});
      assertLive();if(!mixed)throw new Error('local_caption_no_audio');
      if(mixed.sampleRate!==16000||mixed.length>16000*300)throw new Error('local_caption_duration_bound');
      const mono=new Float32Array(mixed.length);
      for(let c=0;c<mixed.numberOfChannels;c++){const channel=mixed.getChannelData(c);for(let i=0;i<mono.length;i++)mono[i]+=channel[i]/mixed.numberOfChannels;}
      let power=0;for(let i=0;i<mono.length;i++){if(!Number.isFinite(mono[i]))throw new Error('local_caption_invalid_audio');power+=mono[i]*mono[i];}
      if(Math.sqrt(power/Math.max(1,mono.length))<1e-5)throw new Error('local_caption_no_audio');
      const window=trimLocalAudioEdges(mono);inputOffsetSeconds=window.offsetSeconds;return window.samples;
     }finally{await audioContext.close();}
    });
    assertLive();
    const result=await service.transcribe({audioData:samples,language,modelId:'whisper-small',onProgress:p=>{if(live(g))onProgress?.({phase:p.status==='loading-model'?'loading-model':'transcribing',percent:p.progress});}});
    assertLive();
    const segments=result.segments.map(s=>({text:s.text.replace(/[\r\n]+/g,' ').trim(),start:Math.max(0,s.start+inputOffsetSeconds),end:Math.min(durationSeconds,s.end+inputOffsetSeconds)})).filter(s=>s.text&&Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.end>s.start);
    if(!segments.length||segments.length>2000)throw new Error('local_caption_no_result');
    let end=0;for(const s of segments){if(s.start<end-.02)throw new Error('local_caption_invalid_timestamps');end=s.end;}
    const value:VedLocalCaptionResult=Object.freeze({id:crypto.randomUUID(),language,model:'whisper-small-q4',text:segments.map(s=>s.text).join(' '),segments:Object.freeze(segments.map(s=>Object.freeze(s))),inputVersion:snapshot.version,durationSeconds});
    draft={result:value,snapshot,actionId:crypto.randomUUID()};return value;
   }finally{if(generation===g){busy=false;service.terminate();}}
  },
  cancel,
  discard:cancel,
  async apply(result){
   if(disposed||!cfg.alive()||busy||!draft||draft.result!==result)throw new Error('local_caption_result_unavailable');
   busy=true;const current=draft,g=generation;
   try{await cfg.apply(current.snapshot,localCaptionSrt(current.result),current.actionId);if(live(g))draft=null;}
   finally{if(generation===g)busy=false;}
  },
  dispose(){disposed=true;cancel();},
 };
}
