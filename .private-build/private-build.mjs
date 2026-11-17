// SOURCE ONLY. Invoked only by a separately reviewed outer wrapper.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [source,out,cache,pinFile]=process.argv.slice(2);
if(!source||!out||!cache||!pinFile)throw Error('build_args');
if(process.env.VITE_API_URL!=='')throw Error('controlled_api_url_required');
const pins=JSON.parse(fs.readFileSync(pinFile,'utf8'));
for(const x of pins)for(const [p,h]of [[x.entry,x.entrySha256],[x.package,x.packageSha256]])if(createHash('sha256').update(fs.readFileSync(p)).digest('hex')!==h)throw Error('build_dependency_drift');
const vitePin=pins.find(x=>x.name==='vite'),reactPin=pins.find(x=>x.name==='@vitejs/plugin-react');
const {build}=await import(pathToFileURL(vitePin.entry).href);
const {default:react}=await import(pathToFileURL(reactPin.entry).href);
await build({root:path.join(source,'apps/web'),configFile:false,envFile:false,cacheDir:cache,plugins:[react()],define:{'import.meta.env.VITE_API_URL':JSON.stringify('')},resolve:{alias:[{find:/^opencut-wasm$/,replacement:path.join(source,'apps/web/src/editor/video-edit-wasm-init.ts')}]},build:{outDir:out,emptyOutDir:false,write:true,sourcemap:false},logLevel:'error'});
console.log('PRIVATE_WEB_BUILD_DONE');
