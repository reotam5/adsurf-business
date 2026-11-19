// Pure bounded PCM transport. The shared timeline mixer owns edit semantics;
// this only averages the final mastered channels and encodes fixed mono16k.
export interface TranscriptionPcmBuffer {sampleRate:number;length:number;numberOfChannels:number;getChannelData(channel:number):Float32Array;}
export function mono16kWavStream(buffer:TranscriptionPcmBuffer|null,options:{durationSeconds:number;maxBytes:number;signal?:AbortSignal}):{stream:ReadableStream<Uint8Array>;byteLength:number}{
 if(!Number.isFinite(options.durationSeconds)||options.durationSeconds<=0||options.durationSeconds>1800||!Number.isSafeInteger(options.maxBytes)||options.maxBytes<44||options.maxBytes>64*1024*1024)throw new Error("Invalid transcription PCM bound");
 const length=buffer?.length??Math.ceil(options.durationSeconds*16000);
 if(!Number.isSafeInteger(length)||length<=0||length<Math.floor(options.durationSeconds*16000)-1||length>Math.ceil(options.durationSeconds*16000)||buffer&&(buffer.sampleRate!==16000||!Number.isSafeInteger(buffer.numberOfChannels)||buffer.numberOfChannels<1||buffer.numberOfChannels>2))throw new Error("Unexpected transcription mixer output");
 const byteLength=44+length*2;if(byteLength>options.maxBytes)throw new Error("Transcription PCM output exceeds bound");
 const channels=buffer?Array.from({length:buffer.numberOfChannels},(_,index)=>buffer.getChannelData(index)):[];
 if(channels.some(channel=>channel.length!==length))throw new Error("Truncated transcription PCM channel");
 let offset=-1;
 const stream=new ReadableStream<Uint8Array>({
  pull(controller){
   if(options.signal?.aborted){controller.error(new DOMException("Transcription audio canceled","AbortError"));return;}
   if(offset===-1){const bytes=new Uint8Array(44),view=new DataView(bytes.buffer);const text=(at:number,value:string)=>{for(let i=0;i<value.length;i++)bytes[at+i]=value.charCodeAt(i);};text(0,"RIFF");view.setUint32(4,byteLength-8,true);text(8,"WAVE");text(12,"fmt ");view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,16000,true);view.setUint32(28,32000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);text(36,"data");view.setUint32(40,length*2,true);offset=0;controller.enqueue(bytes);return;}
   if(offset>=length){controller.close();return;}
   const count=Math.min(8192,length-offset);const bytes=new Uint8Array(count*2);const view=new DataView(bytes.buffer);
   for(let i=0;i<count;i++){let value=0;for(const channel of channels){const sample=channel[offset+i];if(!Number.isFinite(sample)){controller.error(new Error("Nonfinite transcription sample"));return;}value+=sample/channels.length;}value=Math.max(-1,Math.min(1,value));view.setInt16(i*2,Math.round(value*(value<0?32768:32767)),true);}
   offset+=count;controller.enqueue(bytes);
  },cancel(){offset=length;},
 });return {stream,byteLength};
}
