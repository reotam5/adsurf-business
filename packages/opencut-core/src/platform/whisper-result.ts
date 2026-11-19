import {validateVedTranscriptionResult,type VedTranscriptionLanguage,type VedTranscriptionResult} from "./transcription-jobs.js";
// whisper.cpp output_json source uses offsets.from/to in milliseconds,
// result.language from whisper_full_lang_id, and params.translate explicitly.
// Frozen adapter packaging must verify this schema against its pinned binary.
export function parseWhisperCliResult(raw:unknown,requestedLanguage:VedTranscriptionLanguage,maxDurationSeconds:number):VedTranscriptionResult {
 const source=raw as {model?:{multilingual?:unknown};params?:{language?:unknown;translate?:unknown};result?:{language?:unknown};transcription?:Array<{text?:unknown;offsets?:{from?:unknown;to?:unknown}}>};
 if(!source||source.model?.multilingual!==true||source.params?.translate!==false||source.params?.language!==requestedLanguage||!Array.isArray(source.transcription))throw new Error("Unqualified whisper JSON identity/task schema");
 const detectedLanguage=source.result?.language;
 if(typeof detectedLanguage!=="string"||!detectedLanguage||detectedLanguage.length>32)throw new Error("Missing detected language evidence");
 const segments=source.transcription.map(segment=>{
  if(typeof segment.text!=="string"||typeof segment.offsets?.from!=="number"||typeof segment.offsets?.to!=="number")throw new Error("Invalid whisper segment schema");
  return {text:segment.text.trim(),start:segment.offsets.from/1000,end:segment.offsets.to/1000};
 });
 const result={text:segments.map(segment=>segment.text).join(" "),segments,requestedLanguage,detectedLanguage};
 if(!validateVedTranscriptionResult(result,maxDurationSeconds))throw new Error("Whisper result exceeds the pinned transcription bound");
 return result;
}
