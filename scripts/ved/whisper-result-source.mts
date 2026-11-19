import assert from "node:assert/strict";
import {parseWhisperCliResult} from "../../packages/opencut-core/src/platform/whisper-result.js";
const source={model:{multilingual:true},params:{language:"auto",translate:false},result:{language:"ja"},transcription:[{text:"こんにちは",offsets:{from:0,to:1200}}]};
const result=parseWhisperCliResult(source,"auto",2);assert.equal(result.detectedLanguage,"ja");assert.equal(result.requestedLanguage,"auto");assert.equal(result.segments[0].end,1.2);
assert.throws(()=>parseWhisperCliResult({...source,params:{language:"auto",translate:true}},"auto",2));assert.throws(()=>parseWhisperCliResult(source,"en",2));assert.throws(()=>parseWhisperCliResult(source,"auto",1));assert.throws(()=>parseWhisperCliResult({...source,model:{multilingual:false}},"auto",2));assert.throws(()=>parseWhisperCliResult({...source,result:{}},"auto",2));
console.log("WHISPER_RESULT_ACTUAL_SOURCE_SYNTHETIC_PASS: verified-source JSON shape, original-language task, multilingual identity, ms-to-seconds, requested/detected distinction, mismatch/bounds rejection; fake output, no model/binary execution");
