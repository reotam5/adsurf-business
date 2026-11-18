'use strict';
// Source-only guard for normal hook subprocess npm commands. Unknown commands stop before npm loads.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const H=b=>crypto.createHash('sha256').update(b).digest('hex'),Q='/case/input',O='/case/output',argv=process.argv.slice(2),cwd=process.cwd();let allowed=false,reason='UNSUPPORTED_NESTED_NPM_FAIL_CLOSED';
const target='/work/product/node_modules/@huggingface/transformers/node_modules/sharp';
if(cwd===target&&argv.length===2&&argv[0]==='run'&&argv[1]==='build'){
 const group=JSON.parse(fs.readFileSync(Q+'/registry-source-custody.json')).find(g=>g.lockPaths.includes('node_modules/@huggingface/transformers/node_modules/sharp'));
 const files=['package.json','install/build.js'];allowed=files.every(name=>{const pin=group.files.find(r=>r.path===name),file=target+'/'+name;return pin&&fs.existsSync(file)&&!fs.lstatSync(file).isSymbolicLink()&&H(fs.readFileSync(file))===pin.sha256;});
 reason=allowed?'REVIEWED_SHARP_RUN_BUILD_EXACT_SOURCE':'SHARP_SOURCE_DRIFT';
}
fs.appendFileSync(O+'/nested-npm-requests.jsonl',JSON.stringify({atUnixMilliseconds:Date.now(),pid:process.pid,cwd,argv,allowed,reason})+'\n');
if(!allowed){process.stderr.write('Nested npm request blocked before npm load; required fallback is not qualified.\n');process.exitCode=86;}
else{
 // Remains in the existing lifecycle process group, never detached from its deadline.
 const p=cp.spawn('/usr/local/bin/node',['/case/npm/bin/npm-cli.js',...argv],{cwd,env:process.env,stdio:'inherit'});p.on('error',e=>{process.stderr.write(e.message+'\n');process.exitCode=87;});p.on('exit',(code,signal)=>{process.exitCode=signal?88:code;});
}
