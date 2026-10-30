import {S3Client,GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import {getSignedUrl} from '@aws-sdk/s3-request-presigner';
import {createHash,randomUUID} from 'node:crypto';
import {lookup} from 'node:dns/promises';
import {request as httpsRequest} from 'node:https';
import {isIP} from 'node:net';
import {and,eq} from 'drizzle-orm';
import sharp from 'sharp';
import {db} from '../db/index.js';
import {assets,generations} from '../db/schema.js';
import {StudioError,type Revision} from './domain.js';
export const studioS3=()=>{if(!process.env.R2_ENDPOINT||!process.env.R2_BUCKET)throw new Error('Studio media storage unavailable');return new S3Client({region:'auto',endpoint:process.env.R2_ENDPOINT,credentials:{accessKeyId:process.env.R2_ACCESS_KEY_ID!,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY!}})};
export async function resolveProjectImage(userId:string,projectId:string,assetId:string){
 const [a]=await db.select().from(assets).where(and(eq(assets.id,assetId),eq(assets.userId,userId),eq(assets.projectId,projectId)));
 if(!a||!['image/jpeg','image/png','image/webp'].includes(a.contentType)||a.sizeBytes>30*1024*1024)throw new StudioError(400,'Choose a supported project image under 30MB');
 const s3=studioS3();const object=await s3.send(new GetObjectCommand({Bucket:process.env.R2_BUCKET,Key:a.objectKey}));
 if(!object.Body)throw new Error('Source image could not be read');const bytes=Buffer.from(await object.Body.transformToByteArray());
 await sharp(bytes,{limitInputPixels:50_000_000}).metadata();
 return {url:await getSignedUrl(s3,new GetObjectCommand({Bucket:process.env.R2_BUCKET,Key:a.objectKey}),{expiresIn:3600}),sha256:createHash('sha256').update(bytes).digest('hex')};
}
function privateAddress(address:string){
 if(isIP(address)===6)return address==='::1'||address==='::'||/^(fc|fd|fe80)/i.test(address)||address.startsWith('::ffff:');
 const parts=address.split('.').map(Number);return parts[0]===0||parts[0]===10||parts[0]===127||parts[0]>=224||parts[0]===169&&parts[1]===254||parts[0]===172&&parts[1]>=16&&parts[1]<=31||parts[0]===192&&parts[1]===168||parts[0]===100&&parts[1]>=64&&parts[1]<=127;
}
// Generated URLs are untrusted. No redirects and no local/reserved destinations.
export async function fetchProviderOutput(url:string,maxBytes:number){
 const parsed=new URL(url);if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.port&&parsed.port!=='443')throw new Error('Unsafe provider output URL');
 const resolved=await lookup(parsed.hostname,{all:true});if(!resolved.length||resolved.some(a=>privateAddress(a.address)))throw new Error('Private provider output URL blocked');
 return new Promise<Buffer>((resolve,reject)=>{
  const chosen=resolved[0];
  const req=httpsRequest(parsed,{method:'GET',lookup:((_hostname:any,_options:any,callback:any)=>_options?.all?callback(null,[chosen]):callback(null,chosen.address,chosen.family)) as any},res=>{
   if(res.statusCode!==200){res.resume();reject(new Error('Provider output could not be downloaded'));return}
   if(Number(res.headers['content-length'])>maxBytes){res.destroy();reject(new Error('Provider output too large'));return}
   const chunks:Buffer[]=[];let size=0;
   res.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>maxBytes){res.destroy(new Error('Provider output too large'));return}chunks.push(chunk)});
   res.on('end',()=>resolve(Buffer.concat(chunks)));res.on('error',reject);
  });
  req.setTimeout(120000,()=>req.destroy(new Error('Provider download timed out')));req.on('error',reject);req.end();
 });
}
export async function ingestStudioImage(userId:string,projectId:string,url:string){
 const input=await fetchProviderOutput(url,30*1024*1024);return storeStudioImage(userId,projectId,input)}
export async function storeStudioImage(userId:string,projectId:string,input:Buffer,fileName?:string){
 if(input.length>12*1024*1024)throw new StudioError(413,"Image must be under 12MB");const meta=await sharp(input,{limitInputPixels:50_000_000}).metadata();if(!["jpeg","png","webp"].includes(meta.format??""))throw new StudioError(415,"Choose a JPEG, PNG or WebP image");
 const image=await sharp(input,{limitInputPixels:50_000_000}).rotate().png().toBuffer();
 const id=randomUUID(),key=`studio/${userId}/${projectId}/${id}.png`;await studioS3().send(new PutObjectCommand({Bucket:process.env.R2_BUCKET,Key:key,Body:image,ContentType:'image/png'}));
 const [asset]=await db.insert(assets).values({id,userId,projectId,objectKey:key,fileName:fileName?fileName.replace(/[^\p{L}\p{N} ._-]/gu,"").slice(0,180)+".png":`studio-${id.slice(0,8)}.png`,contentType:'image/png',sizeBytes:image.length}).returning();return asset;
}
export async function getSceneObjectKey(userId:string,projectId:string,revision:Revision){
 if(revision.content.assetId){const [a]=await db.select().from(assets).where(and(eq(assets.id,revision.content.assetId),eq(assets.userId,userId),eq(assets.projectId,projectId)));if(!a?.contentType.startsWith('video/'))throw new Error('Scene video not found');return a.objectKey}
 if(revision.content.generationId){const [g]=await db.select().from(generations).where(and(eq(generations.id,revision.content.generationId),eq(generations.userId,userId),eq(generations.projectId,projectId)));if(g?.state!=='complete'||!g.outputKey)throw new Error('Completed scene video not found');return g.outputKey}
 throw new Error('Scene has no video');
}

export async function ingestStudioVideo(userId:string,projectId:string,url:string){
 const input=await fetchProviderOutput(url,150*1024*1024);
 // Output is probed before being trusted for preview, trims or render. No shell.
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {execFile}=await import('node:child_process');const {promisify}=await import('node:util');
 const temp=await mkdtemp(join(tmpdir(),'studio-probe-'));
 try{const file=join(temp,'video.mp4');await writeFile(file,input);const {stdout}=await promisify(execFile)('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height','-of','json',file],{timeout:30000,maxBuffer:1024*1024});const info=JSON.parse(stdout),duration=Number(info.format?.duration),stream=info.streams?.find((s:any)=>s.codec_type==='video');if(!stream||!Number.isFinite(duration)||duration<=0||duration>600||stream.width>4096||stream.height>4096)throw new Error('Unsupported generated video');const id=randomUUID(),key=`studio/${userId}/${projectId}/${id}.mp4`;await studioS3().send(new PutObjectCommand({Bucket:process.env.R2_BUCKET,Key:key,Body:input,ContentType:'video/mp4'}));const [asset]=await db.insert(assets).values({id,userId,projectId,objectKey:key,fileName:`scene-${id.slice(0,8)}.mp4`,contentType:'video/mp4',sizeBytes:input.length}).returning();return {asset,duration}}finally{await rm(temp,{recursive:true,force:true})}
}
