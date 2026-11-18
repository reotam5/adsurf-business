'use strict';
const fs=require('node:fs'),cp=require('node:child_process'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const R='/work/compiler-product',cwd=process.cwd(),argv=process.argv.slice(2),H=b=>crypto.createHash('sha256').update(b).digest('hex');
for(const a of JSON.parse(fs.readFileSync('/case/packaging/build-script-source-pins.json'))){const b=fs.readFileSync(R+'/'+a.path);assert.equal(H(b),a.sha256);assert.equal(b.length,a.bytes);}
const allowed=(cwd===R+'/apps/web'&&JSON.stringify(argv)==='["run","build:ved","--prefix","../.."]')||(cwd===R&&JSON.stringify(argv)==='["run","build","-w","opencut-core"]');
fs.appendFileSync('/case/output/compiler/packaging-npm-requests.jsonl',JSON.stringify({cwd,argv,allowed})+'\n');
if(!allowed)process.exit(86);
const p=cp.spawn('/usr/local/bin/node',['/case/npm/bin/npm-cli.js',...argv],{cwd,env:process.env,stdio:'inherit'});p.on('error',()=>process.exit(87));p.on('exit',(code,signal)=>process.exit(signal?88:code));
