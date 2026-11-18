'use strict';
// SOURCE ONLY. Transport-cache formatting, not npm/Arborist/manifest selection.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const cacache=require('/case/npm/node_modules/cacache');const H=b=>crypto.createHash('sha256').update(b).digest('hex');
const retained=['cache-control','content-encoding','content-language','content-type','date','etag','expires','last-modified','link','location','pragma','vary'];
async function main(){assert(process.getuid()===1000);const pins=JSON.parse(fs.readFileSync('/case/input/lock-generation/input-pins.json'));assert.equal(process.version,pins.nodeVersion);assert.equal(JSON.parse(fs.readFileSync('/case/npm/package.json')).version,pins.npmVersion);
const plan=JSON.parse(fs.readFileSync('/case/input/lock-generation/packument-plan.json')),receipt=JSON.parse(fs.readFileSync('/case/captured/receipt.json'));assert.equal(receipt.status,'FULL_PACKUMENT_BYTES_CAPTURED_NOT_RESOLVED_OR_ADOPTED');assert.equal(receipt.planSHA256,H(fs.readFileSync('/case/input/lock-generation/packument-plan.json')));assert.equal(receipt.rows.length,plan.rows.length);
const cache='/case/output/files';fs.mkdirSync(cache,{recursive:false});
for(let i=0;i<plan.rows.length;i++){const j=plan.rows[i],r=receipt.rows[i];assert.equal(r.ordinal,j.ordinal);assert.equal(r.name,j.name);assert.equal(r.url,j.url);assert.equal(r.httpStatus,200);const b=fs.readFileSync('/case/captured/'+j.ordinal+'.json');assert(b.length===r.bytes&&H(b)===r.sha256);const d=JSON.parse(b);assert.equal(d.name,j.name);assert(d.versions&&d['dist-tags']);
// Native make-fetch-happen entry shape from exact npm10source. No invented version/manifest data.
const headers={};for(const n of retained)if(r.responseHeaders[n]!==undefined)headers[n]=r.responseHeaders[n];
await cacache.put(cache+'/_cacache','make-fetch-happen:request-cache:'+r.url,b,{metadata:{time:r.capturedAtUnixMilliseconds,url:r.url,reqHeaders:r.requestHeaders,resHeaders:headers,options:{compress:true}}});}
const files=[];function walk(d){for(const n of fs.readdirSync(d).sort()){const f=path.join(d,n),s=fs.lstatSync(f);assert(!s.isSymbolicLink());if(s.isDirectory())walk(f);else{assert(s.isFile()&&s.nlink===1);const b=fs.readFileSync(f);files.push({path:path.relative(cache,f),bytes:b.length,sha256:H(b)});}}}walk(cache);
fs.writeFileSync('/case/output/cache-pins.json',JSON.stringify({format:'NATIVE_NPM10_PACKUMENT_CACHE_V1',registry:'https://registry.npmjs.org/',fullMetadata:true,noTarballs:true,sourceReceiptSHA256:H(fs.readFileSync('/case/captured/receipt.json')),files},null,2));}
main().catch(e=>{fs.writeFileSync('/case/output/cache-failure-receipt.json',JSON.stringify({status:'CACHE_MATERIALIZATION_STOPPED_NO_GENERATION_CONTINUATION',failure:{name:e.name,message:e.message}},null,2));console.error(e.stack);process.exitCode=1;});
