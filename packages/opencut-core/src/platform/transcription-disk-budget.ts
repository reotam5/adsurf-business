import {VED_MAX_MEDIA_BYTES,VED_MAX_TOTAL_INPUT_BYTES,VED_MAX_FONT_BYTES,VED_MAX_FONT_CACHE_BYTES} from "./ved-render-bounds.js";
// Immutable per-job peak ledger. Scratch is measured/approved release input,
// never a guessed fixed8GiBfree floor. No disk allocation or runtime in here.
export function transcriptionDiskBudget(input:{mediaBytes:number[];fontBytes:number[];durationSeconds:number;profileScratchBytes:number}){
 const sum=(values:number[],each:number)=>{let total=0;for(const value of values){if(!Number.isSafeInteger(value)||value<=0||value>each)throw new Error("Transcription input disk bound invalid");total+=value;if(!Number.isSafeInteger(total))throw new Error("Transcription disk sum overflow");}return total;};
 const media=sum(input.mediaBytes,VED_MAX_MEDIA_BYTES),fonts=sum(input.fontBytes,VED_MAX_FONT_BYTES);
 if(media>VED_MAX_TOTAL_INPUT_BYTES||fonts>VED_MAX_FONT_CACHE_BYTES||!Number.isFinite(input.durationSeconds)||input.durationSeconds<=0||input.durationSeconds>1800||!Number.isSafeInteger(input.profileScratchBytes)||input.profileScratchBytes<0)throw new Error("Transcription aggregate disk bound invalid");
 const wavBytes=44+Math.ceil(input.durationSeconds*16000)*2;
 const profileBytes=media+fonts+input.profileScratchBytes; // OPFS duplicates + measured browser/cache overhead
 const peakBytes=media+fonts+profileBytes+wavBytes*3+2*1024*1024+16*1024;
 if(!Number.isSafeInteger(peakBytes))throw new Error("Transcription disk peak overflow");
 return Object.freeze({mediaBytes:media,fontBytes:fonts,wavBytes,profileBytes,peakBytes});
}
