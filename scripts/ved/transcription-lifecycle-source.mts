import assert from 'node:assert/strict';
import {TranscriptionService} from '../../packages/opencut-core/src/services/transcription/service.ts';
class FakeWorker extends EventTarget {
 messages:any[]=[];terminated=false;
 postMessage(message:any){this.messages.push(message);}
 terminate(){this.terminated=true;}
 reply(data:any){this.dispatchEvent(new MessageEvent('message',{data}));}
}
const workers:FakeWorker[]=[];const service=new TranscriptionService(()=>{const worker=new FakeWorker();workers.push(worker);return worker as any});
const audioData=new Float32Array(160);
const initializing=service.transcribe({audioData,language:'ja'});await assert.rejects(()=>service.transcribe({audioData,language:'en'}),/already running/);
service.cancel();await assert.rejects(()=>initializing,(error:any)=>error.name==='AbortError');assert.equal(workers[0].terminated,true);
workers[0].reply({type:'init-complete'});assert.equal(workers[0].messages.length,1);
const ja=service.transcribe({audioData,language:'ja'});const second=workers[1];second.reply({type:'init-complete'});await Promise.resolve();assert.equal(second.messages[1].language,'ja');
service.cancel();await assert.rejects(()=>ja,(error:any)=>error.name==='AbortError');second.reply({type:'transcribe-complete',text:'late',segments:[]});
const en=service.transcribe({audioData,language:'en'});const third=workers[2];third.reply({type:'init-complete'});await Promise.resolve();assert.equal(third.messages[1].language,'en');third.reply({type:'transcribe-complete',text:'original English',segments:[{text:'original English',start:0,end:1}]});assert.equal((await en).text,'original English');
const auto=service.transcribe({audioData});assert.equal(third.messages.at(-1).language,'auto');third.reply({type:'transcribe-complete',text:'日本語',segments:[]});assert.equal((await auto).text,'日本語');
service.terminate();assert.equal(third.terminated,true);
console.log('PASS actual transcription service lifecycle with explicit fake Worker: exclusive request admission, init/run cancellation rejects, terminated late replies ignored, next request independent, JA/EN/auto forwarded. No model download/run and no ASR accuracy/runtime acceptance.');
