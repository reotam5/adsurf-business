import '../apps/api/dist/env.js';
import {renderMedia,selectComposition} from '@remotion/renderer';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';import path from 'node:path';
import {and,eq,lt} from 'drizzle-orm';
import {db} from '../apps/api/dist/db/index.js';
import {studioTasks,studioProjects,assets} from '../apps/api/dist/db/schema.js';
import {GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import {studioS3,getSceneObjectKey} from '../apps/api/dist/studio/media.js';
import {getNode,current} from '../apps/api/dist/studio/domain.js';
async function tick(){
 if(process.env.STUDIO_RENDER_ENABLED!=='true')return;
 await db.update(studioTasks).set({state:'failed',error:'Render worker interrupted. Original edit is preserved; request a new export.',updatedAt:new Date()}).where(and(eq(studioTasks.kind,'export'),eq(studioTasks.state,'rendering'),lt(studioTasks.updatedAt,new Date(Date.now()-60*60*1000))));
 const task=await db.transaction(async tx=>{const [task]=await tx.select().from(studioTasks).where(and(eq(studioTasks.kind,'export'),eq(studioTasks.state,'queued'))).orderBy(studioTasks.createdAt).limit(1).for('update',{skipLocked:true});if(!task)return null;await tx.update(studioTasks).set({state:'rendering',updatedAt:new Date()}).where(eq(studioTasks.id,task.id));return task});
 if(!task)return;const temp=await mkdtemp(path.join(tmpdir(),'adsurf-render-'));let server;
 try{
  const input=task.input;const timeline=input.timeline;if(!timeline?.segments?.length||timeline.segments.length>80||timeline.width>1920||timeline.height>1920||timeline.fps>30||Math.max(...timeline.segments.map(s=>s.start+s.duration))>180)throw new Error('Export exceeds current renderer limits (1920px, 30fps, 180sec)');const s3=studioS3(),media=new Map();let totalBytes=0;
  const download=async(key,name,type)=>{const object=await s3.send(new GetObjectCommand({Bucket:process.env.R2_BUCKET,Key:key}));if(!object.Body||Number(object.ContentLength)>250*1024*1024)throw new Error('Render source exceeds limit');const bytes=Buffer.from(await object.Body.transformToByteArray());if(bytes.length>250*1024*1024)throw new Error('Render source exceeds limit');totalBytes+=bytes.length;if(totalBytes>750*1024*1024)throw new Error('Combined render sources exceed 750MB');const file=path.join(temp,name);await writeFile(file,bytes);media.set('/'+name,{file,type});return '/'+name};
  const refs={};for(const seg of timeline.segments){const node=getNode(input.document,seg.clipNodeId),revision=node.revisions.find(r=>r.version===seg.clipVersion);if(!revision)throw new Error('Scene version missing');const refId=`${seg.clipNodeId}:${seg.clipVersion}`;if(refs[refId])continue;const key=await getSceneObjectKey(task.userId,task.projectId,revision);refs[`${seg.clipNodeId}:${seg.clipVersion}`]=await download(key,`${randomUUID()}.mp4`,'video/mp4')}
  let musicPath;
  if(timeline.music){if(!timeline.music.rightsConfirmed)throw new Error('Music rights unconfirmed');const [a]=await db.select().from(assets).where(and(eq(assets.id,timeline.music.assetId),eq(assets.projectId,task.projectId),eq(assets.userId,task.userId)));if(!a?.contentType.startsWith('audio/'))throw new Error('Music source missing');musicPath=await download(a.objectKey,'music','audio/mpeg')}
  server=createServer(async(req,res)=>{const item=media.get(req.url??'');if(!item){res.writeHead(404);res.end();return}try{const bytes=await readFile(item.file);const range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);res.setHeader('Content-Type',item.type);res.setHeader('Accept-Ranges','bytes');res.setHeader('Access-Control-Allow-Origin','*');if(range){const start=Number(range[1]),end=range[2]?Math.min(Number(range[2]),bytes.length-1):bytes.length-1;if(start>end||start>=bytes.length){res.writeHead(416);res.end();return}res.writeHead(206,{'Content-Range':`bytes ${start}-${end}/${bytes.length}`,'Content-Length':end-start+1});res.end(bytes.subarray(start,end+1))}else{res.writeHead(200,{'Content-Length':bytes.length});res.end(bytes)}}catch{res.writeHead(500);res.end()}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${server.address().port}`;
  const props={timeline,sources:Object.fromEntries(Object.entries(refs).map(([id,p])=>[id,origin+p])),...(musicPath?{musicUrl:origin+musicPath}:{})};
  const serveUrl=path.resolve(process.env.STUDIO_RENDER_BUNDLE??'studio-render-bundle');const browserExecutable=process.env.CHROMIUM_PATH??'/usr/bin/chromium';
  const composition=await selectComposition({serveUrl,id:'AdSurf',inputProps:props,browserExecutable});const output=path.join(temp,'export.mp4');
  await renderMedia({serveUrl,composition,inputProps:props,codec:'h264',outputLocation:output,browserExecutable,concurrency:1,timeoutInMilliseconds:60000,onProgress:({progress})=>{if(progress===1)console.log('Render complete',task.id)}});
  const bytes=await readFile(output);if(bytes.length>250*1024*1024)throw new Error('Export file exceeds 250MB');const objectKey=`studio-exports/${task.userId}/${task.projectId}/${task.id}.mp4`;await s3.send(new PutObjectCommand({Bucket:process.env.R2_BUCKET,Key:objectKey,Body:bytes,ContentType:'video/mp4'}));
  await db.update(studioTasks).set({state:'complete',output:{objectKey,sizeBytes:bytes.length,compositionNodeId:input.compositionNodeId,compositionVersion:input.compositionVersion},updatedAt:new Date()}).where(eq(studioTasks.id,task.id));
 }catch(e){await db.update(studioTasks).set({state:'failed',error:String(e.message??e).slice(0,800),updatedAt:new Date()}).where(eq(studioTasks.id,task.id))}
 finally{if(server)await new Promise(resolve=>server.close(resolve));await rm(temp,{recursive:true,force:true})}
}
while(true){try{await tick()}catch(e){console.error('Export worker error',e)}await new Promise(r=>setTimeout(r,2000))}
