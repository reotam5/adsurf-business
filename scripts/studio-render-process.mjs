// No account credentials enter this process. Media is served inside its namespace.
import {readFile,stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createServer} from 'node:http';
import {renderMedia,selectComposition} from '@remotion/renderer';
const [jobPath]=process.argv.slice(2);
if(!jobPath)throw new Error('Render job path required');
const {serveUrl,browserExecutable,inputProps,output,mediaFiles}=JSON.parse(await readFile(jobPath,'utf8'));
let server;
try{
 if(mediaFiles){server=createServer(async(req,res)=>{const item=mediaFiles[req.url??''];if(!item){res.writeHead(404);res.end();return}try{const size=(await stat(item.file)).size,range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);res.setHeader('Content-Type',item.type);res.setHeader('Accept-Ranges','bytes');res.setHeader('Access-Control-Allow-Origin','*');if(range){const start=Number(range[1]),end=range[2]?Math.min(Number(range[2]),size-1):size-1;if(start>end||start>=size){res.writeHead(416);res.end();return}res.writeHead(206,{'Content-Range':`bytes ${start}-${end}/${size}`,'Content-Length':end-start+1});createReadStream(item.file,{start,end}).pipe(res)}else{res.writeHead(200,{'Content-Length':size});createReadStream(item.file).pipe(res)}}catch{res.writeHead(500);res.end()}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${server.address().port}`;inputProps.sources=Object.fromEntries(Object.entries(inputProps.sources).map(([id,url])=>[id,origin+url]));inputProps.audioSources=Object.fromEntries(Object.entries(inputProps.audioSources??{}).map(([id,url])=>[id,origin+url]));if(inputProps.musicUrl)inputProps.musicUrl=origin+inputProps.musicUrl}
 const composition=await selectComposition({serveUrl,id:'AdSurf',inputProps,browserExecutable,timeoutInMilliseconds:60000});
 await renderMedia({serveUrl,composition,inputProps,codec:'h264',outputLocation:output,browserExecutable,concurrency:1,timeoutInMilliseconds:60000});
}finally{if(server)await new Promise(resolve=>server.close(resolve))}
