'use strict';
// Metadata/type resolution only. Never imports a product module or emits code.
const fs=require('fs'),path=require('path'),crypto=require('crypto');const H=b=>crypto.createHash('sha256').update(b).digest('hex');
function probe(R,image,pins){
 const pinMap=new Map(pins.files.map(p=>[path.resolve(image,p.path),p]));const readPinned=f=>{const real=fs.realpathSync(f),pin=pinMap.get(real);if(!pin)throw Error('resolution metadata outside selected pins '+real);const b=fs.readFileSync(real);if(b.length!==pin.bytes||H(b)!==pin.sha256)throw Error('resolution pin drift '+real);return{real,pin,b};};
 const ts=require(path.join(image,'node_modules/typescript/lib/typescript.js'));const configPath=R+'/packages/opencut-core/tsconfig.json';const raw=ts.readConfigFile(configPath,ts.sys.readFile);if(raw.error)throw Error('core config read error');const cfg=ts.parseJsonConfigFileContent(raw.config,ts.sys,path.dirname(configPath));if(cfg.errors.length)throw Error('core config parse error');const lock=JSON.parse(fs.readFileSync(R+'/package-lock.json')).packages;const rows=[];
 for(const name of ['date-fns','lucide-react','react-day-picker','zod','zustand']){
  const relative='packages/opencut-core/node_modules/'+name,expectedRoot=path.join(image,relative),manifest=readPinned(R+'/'+relative+'/package.json'),pkg=JSON.parse(manifest.b);if(manifest.real!==path.join(expectedRoot,'package.json')||pkg.version!==lock[relative].version)throw Error('nested manifest route/version mismatch '+name);
  const from=R+'/packages/opencut-core/src/components/ui/calendar.tsx';const got=ts.resolveModuleName(name,from,cfg.options,ts.sys,undefined,undefined,ts.ModuleKind.ESNext).resolvedModule;if(!got)throw Error('nested type resolution missing '+name);const decl=readPinned(got.resolvedFileName);if(!decl.real.startsWith(expectedRoot+'/'))throw Error('nested resolution fell back outside exact workspace package '+name);if(got.packageId?.version!==pkg.version)throw Error('resolved package version mismatch '+name);
  rows.push({name,containingFile:from,resolutionMode:'ESNext',resolvedFile:got.resolvedFileName,realpath:decl.real,declarationSHA256:decl.pin.sha256,declarationBytes:decl.pin.bytes,manifestRealpath:manifest.real,manifestSHA256:manifest.pin.sha256,lockVersion:lock[relative].version,installedVersion:pkg.version,packageId:got.packageId});
 }
 return{status:'NESTED_CORE_TYPE_RESOLUTION_VERIFIED',compilerVersion:ts.version,configPath,rows};
}
module.exports={probe};
