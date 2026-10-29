import {sandboxCommand} from './studio-render-sandbox.mjs';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {open} from 'node:fs/promises';
export async function writeLimitedBody(body,file,maxBytes){
 const output=await open(file,'wx');let size=0;
 try{for await(const value of body){const bytes=Buffer.from(value);size+=bytes.length;if(size>maxBytes)throw new Error('Render source exceeds byte limit');await output.writeFile(bytes)}return size}
 catch(error){body.destroy?.();throw error}
 finally{await output.close()}
}
export function runBoundedRender(script,job,{timeoutMs=10*60*1000,env=process.env,sandbox}={}){
 return new Promise((resolve,reject)=>{
  // Separate process group lets the deadline stop Chromium/ffmpeg descendants too.
  const spec=sandbox?sandboxCommand({...sandbox,script,job}):{command:process.execPath,args:['--max-old-space-size=768',script,job]};const child=spawn(spec.command,spec.args,{detached:true,stdio:['ignore','ignore','pipe'],env});let errorText='',timedOut=false;
  child.stderr.on('data',chunk=>{errorText=(errorText+chunk.toString()).slice(-4000)});
  const stop=()=>{try{process.kill(-child.pid,'SIGKILL')}catch{}};
  const timer=setTimeout(()=>{timedOut=true;stop()},timeoutMs);
  child.on('error',error=>{clearTimeout(timer);reject(error)});
  child.on('exit',(code,signal)=>{clearTimeout(timer);stop();if(timedOut)reject(new Error('Render deadline exceeded'));else if(code!==0)reject(new Error(`Render process failed (${signal??code}): ${errorText}`));else resolve()});
 });
}

export async function probeAudioDuration(file){const {stdout}=await promisify(execFile)('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type','-of','json',file],{timeout:30000,maxBuffer:1024*1024,env:Object.fromEntries(['PATH','HOME','LANG'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]))});const info=JSON.parse(stdout),duration=Number(info.format?.duration);if(!info.streams?.some(s=>s.codec_type==='audio')||!Number.isFinite(duration)||duration<=0||duration>3600)throw new Error('Unsupported audio source');return duration}
