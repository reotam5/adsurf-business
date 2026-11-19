// UI, REST and MCP share this exact owned-job contract. No model/network code.
import {TRANSCRIPTION_LANGUAGES} from "../transcription/supported-languages.js";
import type {TranscriptionLanguage} from "../transcription/types.js";
export const VED_TRANSCRIPTION_LANGUAGES:readonly string[]=["auto",...TRANSCRIPTION_LANGUAGES.map(language=>language.code)];
export type VedTranscriptionLanguage=TranscriptionLanguage;
export type VedTranscriptionJobStatus="queued"|"running"|"cancel_requested"|"succeeded"|"failed"|"canceled";
export type VedTranscriptionResult={text:string;segments:Array<{text:string;start:number;end:number}>;requestedLanguage:VedTranscriptionLanguage;detectedLanguage:string|null};
export type VedTranscriptionJob={jobId:string;status:VedTranscriptionJobStatus;inputVersion:number;inputEditRevision:string;sceneId:string;requestedLanguage:VedTranscriptionLanguage;result:VedTranscriptionResult|null;resultDisposition:"pending"|"applied"|"discarded";errorCode:string|null;errorMessage:string|null;createdAt:string;finishedAt:string|null};
export function parseVedTranscriptionLanguage(value:unknown):VedTranscriptionLanguage {
 if(value===undefined)return "auto";
 if(!VED_TRANSCRIPTION_LANGUAGES.includes(value as VedTranscriptionLanguage))throw new Error("Unsupported transcription language");
 return value as VedTranscriptionLanguage;
}
export function validateVedTranscriptionResult(value:unknown,maxDurationSeconds:number):value is VedTranscriptionResult {
 if(!Number.isFinite(maxDurationSeconds) || maxDurationSeconds<=0)return false;
 const result=value as VedTranscriptionResult;
 if(!result || typeof result.text!=="string" || result.text.length>2_000_000 || !Array.isArray(result.segments) || result.segments.length>10_000 || !VED_TRANSCRIPTION_LANGUAGES.includes(result.requestedLanguage) || !(result.detectedLanguage===null || typeof result.detectedLanguage==="string"&&result.detectedLanguage.length<=32))return false;
 if(new TextEncoder().encode(JSON.stringify(result)).byteLength>2_000_000)return false;
 let prior=0;
 for(const segment of result.segments){if(!segment || typeof segment.text!=="string" || segment.text.length>10_000 || !Number.isFinite(segment.start) || !Number.isFinite(segment.end) || segment.start<prior || segment.end<segment.start || segment.end>maxDurationSeconds+0.05)return false;prior=segment.start;}
 return true;
}
function srtTime(seconds:number):string {
 const ms=Math.round(seconds*1000),hours=Math.floor(ms/3600000),minutes=Math.floor(ms/60000)%60,secs=Math.floor(ms/1000)%60;
 return `${String(hours).padStart(2,"0")}:${String(minutes).padStart(2,"0")}:${String(secs).padStart(2,"0")},${String(ms%1000).padStart(3,"0")}`;
}
export function transcriptionResultToSubtitleOp(result:VedTranscriptionResult):{op:"subtitle.import";format:"srt";content:string} {
 const content=result.segments.filter(segment=>segment.text.trim() && segment.end>segment.start).map((segment,index)=>`${index+1}\n${srtTime(segment.start)} --> ${srtTime(segment.end)}\n${segment.text.replace(/[\r\n]+/g," ").trim()}\n`).join("\n");
 if(!content)throw new Error("No nonempty timed captions to insert");
 return {op:"subtitle.import",format:"srt",content};
}
