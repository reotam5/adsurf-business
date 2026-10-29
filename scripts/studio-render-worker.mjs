import '../apps/api/dist/env.js';
import {pathToFileURL} from 'node:url';
import {writeLimitedBody,runBoundedRender,probeAudioDuration} from './studio-render-utils.mjs';
import {createReadStream} from 'node:fs';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,readFile,rm,stat} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';import path from 'node:path';
import {and,eq,lt} from 'drizzle-orm';
import {db} from '../apps/api/dist/db/index.js';
import {studioTasks,studioProjects,assets} from '../apps/api/dist/db/schema.js';
import {GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import {studioS3,getSceneObjectKey} from '../apps/api/dist/studio/media.js';
import {getNode,current,compositionSchema} from '../apps/api/dist/studio/domain.js';
export async function renderTick(){
 if(process.env.STUDIO_RENDER_ENABLED!=='true')return;
 await db.update(studioTasks).set({state:'failed',error:'Render worker interrupted. Original edit is preserved; request a new export.',updatedAt:new Date()}).where(and(eq(studioTasks.kind,'export'),eq(studioTasks.state,'rendering'),lt(studioTasks.updatedAt,new Date(Date.now()-60*60*1000))));
 const task=await db.transaction(async tx=>{const [task]=await tx.select().from(studioTasks).where(and(eq(studioTasks.kind,'export'),eq(studioTasks.state,'queued'))).orderBy(studioTasks.createdAt).limit(1).for('update',{skipLocked:true});if(!task)return null;await tx.update(studioTasks).set({state:'rendering',updatedAt:new Date()}).where(eq(studioTasks.id,task.id));return task});
 if(!task)return;const temp=await mkdtemp(path.join(tmpdir(),'adsurf-render-'));let server;
 try{
  const input=task.input;const timeline=compositionSchema.parse(input.timeline);if(!timeline?.segments?.length||timeline.segments.length>80||timeline.width>1920||timeline.height>1920||timeline.fps>30||Math.max(...timeline.segments.map(s=>s.start+s.duration))>180)throw new Error('Export exceeds current renderer limits (1920px, 30fps, 180sec)');const s3=studioS3(),media=new Map();let totalBytes=0;
  const download=async(key,name,type)=>{const object=await s3.send(new GetObjectCommand({Bucket:process.env.R2_BUCKET,Key:key}),{abortSignal:AbortSignal.timeout(120000)});if(!object.Body||Number(object.ContentLength)>250*1024*1024)throw new Error('Render source exceeds limit');const file=path.join(temp,name);const size=await writeLimitedBody(object.Body,file,Math.min(250*1024*1024,750*1024*1024-totalBytes));totalBytes+=size;media.set('/'+name,{file,type});return '/'+name};
  const refs={};for(const seg of timeline.segments){const node=getNode(input.document,seg.clipNodeId),revision=node.revisions.find(r=>r.version===seg.clipVersion);if(!revision)throw new Error('Scene version missing');const refId=`${seg.clipNodeId}:${seg.clipVersion}`;if(refs[refId])continue;const key=await getSceneObjectKey(task.userId,task.projectId,revision);refs[`${seg.clipNodeId}:${seg.clipVersion}`]=await download(key,`${randomUUID()}.mp4`,'video/mp4')}
  const audioRefs={};for(const layer of timeline.audioLayers??[]){if(!layer.rightsConfirmed)throw new Error('Audio rights unconfirmed');if(audioRefs[layer.assetId])continue;const [a]=await db.select().from(assets).where(and(eq(assets.id,layer.assetId),eq(assets.projectId,task.projectId),eq(assets.userId,task.userId)));if(!a?.contentType.startsWith('audio/'))throw new Error('Audio layer source missing');audioRefs[layer.assetId]=await download(a.objectKey,`${randomUUID()}.audio`,a.contentType)}
  const audioDurations={};for(const [assetId,url] of Object.entries(audioRefs))audioDurations[assetId]=await probeAudioDuration(media.get(url).file);for(const layer of timeline.audioLayers??[])if(layer.trimStart+layer.duration>audioDurations[layer.assetId]+.05)throw new Error('Audio layer extends beyond source duration');
  let musicPath;
  if(timeline.music){if(!timeline.music.rightsConfirmed)throw new Error('Music rights unconfirmed');const [a]=await db.select().from(assets).where(and(eq(assets.id,timeline.music.assetId),eq(assets.projectId,task.projectId),eq(assets.userId,task.userId)));if(!a?.contentType.startsWith('audio/'))throw new Error('Music source missing');musicPath=await download(a.objectKey,'music',a.contentType);await probeAudioDuration(media.get(musicPath).file)}
  server=createServer(async(req,res)=>{const item=media.get(req.url??'');if(!item){res.writeHead(404);res.end();return}try{const size=(await stat(item.file)).size;const range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);res.setHeader('Content-Type',item.type);res.setHeader('Accept-Ranges','bytes');res.setHeader('Access-Control-Allow-Origin','*');if(range){const start=Number(range[1]),end=range[2]?Math.min(Number(range[2]),size-1):size-1;if(start>end||start>=size){res.writeHead(416);res.end();return}res.writeHead(206,{'Content-Range':`bytes ${start}-${end}/${size}`,'Content-Length':end-start+1});createReadStream(item.file,{start,end}).pipe(res)}else{res.writeHead(200,{'Content-Length':size});createReadStream(item.file).pipe(res)}}catch{res.writeHead(500);res.end()}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${server.address().port}`;
  const props={timeline,audioSources:Object.fromEntries(Object.entries(audioRefs).map(([id,p])=>[id,origin+p])),sources:Object.fromEntries(Object.entries(refs).map(([id,p])=>[id,origin+p])),...(musicPath?{musicUrl:origin+musicPath}:{})};
  const serveUrl=path.resolve(process.env.STUDIO_RENDER_BUNDLE??'studio-render-bundle');const browserExecutable=process.env.CHROMIUM_PATH??'/usr/bin/chromium';
  const output=path.join(temp,'export.mp4'),job=path.join(temp,'render-job.json');await writeFile(job,JSON.stringify({serveUrl,browserExecutable,inputProps:props,output}));
  const safeEnv=Object.fromEntries(['PATH','HOME','LANG','LC_ALL','TMPDIR','FONTCONFIG_PATH'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  await runBoundedRender(path.resolve('scripts/studio-render-process.mjs'),job,{env:safeEnv});
  const outputSize=(await stat(output)).size;if(outputSize>250*1024*1024)throw new Error('Export file exceeds 250MB');const bytes=await readFile(output);const objectKey=`studio-exports/${task.userId}/${task.projectId}/${task.id}.mp4`;await s3.send(new PutObjectCommand({Bucket:process.env.R2_BUCKET,Key:objectKey,Body:bytes,ContentType:'video/mp4'}),{abortSignal:AbortSignal.timeout(120000)});
  await db.update(studioTasks).set({state:'complete',output:{objectKey,sizeBytes:outputSize,compositionNodeId:input.compositionNodeId,compositionVersion:input.compositionVersion},updatedAt:new Date()}).where(eq(studioTasks.id,task.id));
 }catch(e){await db.update(studioTasks).set({state:'failed',error:String(e.message??e).slice(0,800),updatedAt:new Date()}).where(eq(studioTasks.id,task.id))}
 finally{if(server)await new Promise(resolve=>server.close(resolve));await rm(temp,{recursive:true,force:true})}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){while(true){try{await renderTick()}catch(e){console.error('Export worker error',e)}await new Promise(r=>setTimeout(r,2000))}}

