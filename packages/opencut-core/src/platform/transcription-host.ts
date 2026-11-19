import type {VedTranscriptionJob,VedTranscriptionLanguage} from "./transcription-jobs.js";
export interface VedTranscriptionHost {
 local?: import('./local-transcription-host.js').VedLocalTranscriptionHost;
 list():Promise<VedTranscriptionJob[]>;
 start(language:VedTranscriptionLanguage):Promise<VedTranscriptionJob>;
 cancel(jobId:string):Promise<VedTranscriptionJob>;
 discard(jobId:string):Promise<VedTranscriptionJob>;
 apply(jobId:string):Promise<void>;
}
let host:VedTranscriptionHost|null=null;
const listeners=new Set<()=>void>();
export const getVedTranscriptionHost=()=>host;
export const subscribeVedTranscriptionHost=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
export function installVedTranscriptionHost(value:VedTranscriptionHost):()=>void {
 host=value;for(const listener of listeners)listener();
 return()=>{if(host!==value)return;host=null;for(const listener of listeners)listener();};
}
