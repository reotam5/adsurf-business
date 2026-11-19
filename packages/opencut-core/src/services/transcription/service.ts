import type {TranscriptionLanguage,TranscriptionResult,TranscriptionProgress,TranscriptionModelId} from "../../transcription/types.js";
import {DEFAULT_TRANSCRIPTION_MODEL,TRANSCRIPTION_MODELS} from "../../transcription/models.js";
import type {WorkerMessage,WorkerResponse} from "./worker.js";
type ProgressCallback=(progress:TranscriptionProgress)=>void;
export class TranscriptionService {
 private worker:Worker|null=null;
 private model:TranscriptionModelId|null=null;
 private busy=false;
 private generation=0;
 private rejectPending:((error:Error)=>void)|null=null;
 constructor(private createWorker:()=>Worker=()=>new Worker(new URL("./worker.js",import.meta.url),{type:"module"})){}
 private request<T>(message:WorkerMessage,read:(response:WorkerResponse)=>T|undefined,onProgress?:ProgressCallback):Promise<T>{
  const worker=this.worker;if(!worker)return Promise.reject(new Error("Transcription worker unavailable"));
  const generation=this.generation;
  return new Promise((resolve,reject)=>{
   const cleanup=()=>{worker.removeEventListener("message",onMessage);worker.removeEventListener("error",onError);if(this.rejectPending===fail)this.rejectPending=null;};
   const fail=(error:Error)=>{cleanup();reject(error);};
   const onError=(event:ErrorEvent)=>fail(new Error(event.message || "Transcription worker failed"));
   const onMessage=(event:MessageEvent<WorkerResponse>)=>{
    if(generation!==this.generation || worker!==this.worker)return;
    const response=event.data;
    if(response.type==="init-error" || response.type==="transcribe-error"){fail(new Error(response.error));return;}
    if(response.type==="cancelled"){fail(new DOMException("Transcription cancelled","AbortError"));return;}
    if(response.type==="init-progress")onProgress?.({status:"loading-model",progress:response.progress});
    if(response.type==="transcribe-progress")onProgress?.({status:"transcribing",progress:response.progress});
    const result=read(response);if(result!==undefined){cleanup();resolve(result);}
   };
   this.rejectPending=fail;worker.addEventListener("message",onMessage);worker.addEventListener("error",onError);
   worker.postMessage(message);
  });
 }
 async transcribe({audioData,language="auto",modelId=DEFAULT_TRANSCRIPTION_MODEL,onProgress}:{audioData:Float32Array;language?:TranscriptionLanguage;modelId?:TranscriptionModelId;onProgress?:ProgressCallback}):Promise<TranscriptionResult>{
  if(this.busy)throw new Error("A transcription is already running");
  this.busy=true;const generation=this.generation;
  try {
   if(!this.worker || this.model!==modelId){
    this.worker?.terminate();this.worker=this.createWorker();this.model=null;
    const model=TRANSCRIPTION_MODELS.find(entry=>entry.id===modelId);if(!model)throw new Error("Unknown transcription model");
    await this.request({type:"init",modelId:model.huggingFaceId},response=>response.type==="init-complete"?true:undefined,onProgress);
    if(generation!==this.generation)throw new DOMException("Transcription cancelled","AbortError");
    this.model=modelId;
   }
   return await this.request({type:"transcribe",audio:audioData,language},response=>response.type==="transcribe-complete"?{text:response.text,segments:response.segments,language}:undefined,onProgress);
  } finally {if(generation===this.generation)this.busy=false;}
 }
 cancel():void {
  this.generation++;this.busy=false;
  this.rejectPending?.(new DOMException("Transcription cancelled","AbortError"));this.rejectPending=null;
  this.worker?.terminate();this.worker=null;this.model=null;
 }
 terminate():void{this.cancel();}
}
export const transcriptionService=new TranscriptionService();
