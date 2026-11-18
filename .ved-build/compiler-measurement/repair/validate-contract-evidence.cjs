'use strict';
// SOURCE ONLY. Validates already captured compiler evidence; never invokes TypeScript or model code.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const Q=__dirname,sites=JSON.parse(fs.readFileSync(Q+'/contracts/negative-sites.json')).sites;
function parse(raw,cwd){assert(!raw.includes('\x1b'));let current=null;const out=[];for(const line of raw.replace(/\r\n/g,'\n').split('\n')){const m=/^(.*?)\((\d+),(\d+)\): error TS(\d+): (.*)$/.exec(line);if(m){current={path:path.resolve(cwd,m[1]),line:+m[2],column:+m[3],code:+m[4],message:m[5]};out.push(current);}else if(!line)continue;else if(current&&/^\s/.test(line))current.message+='\n'+line;else throw Error('unparsed/global/prerequisite diagnostic output');}assert.equal(out.length,(raw.match(/error TS\d+:/g)||[]).length);return out;}
function check(row,staging){assert(!row.signal&&!row.error&&!row.stderr.trim(),'process failure/stderr is not an expected type failure');assert(row.effectiveConfig.noEmit===true&&row.effectiveConfig.skipLibCheck===false&&row.effectiveConfig.strict===true);assert(row.effectiveConfig.noCheck!==true);assert.equal(row.readsetExit,0);assert(!row.readsetStderr.trim());assert(row.readset.length>0&&row.readset.every(x=>x.sha256&&x.pinMatched===true),'every actual canonical read must bind to fresh staged/install/declaration/type compiler pins');
 const bun=row.readset.filter(x=>x.path.includes('/node_modules/bun-types/'));assert(bun.every(x=>x.path.endsWith('/node_modules/bun-types/sqlite.d.ts')),'broad Bun globals/types file entered actual readset');const needsSqlite=row.readset.some(x=>/\/(?:auth-sqlite|sqlite-no-function-binding|sqlite-no-Bun-global)\.mts$/.test(x.path));if(needsSqlite)assert.equal(bun.length,1,'required authentic narrow sqlite declaration absent or duplicated in actual readset');
 const compatibility=['workflow-dom-baseline-positive','workflow-dom-with-public-positive','workflow-dom-baseline-negative','negative-workflow-no-global-augmentation'].includes(row.name);
 if(compatibility){
  assert.deepEqual(row.effectiveConfig.types,['node'],'dedicated authentic Node type environment');
  assert(row.effectiveConfig.lib.includes('esnext.float16')&&row.effectiveConfig.lib.includes('dom'),'dedicated authentic Float16 and DOM libraries');
  const has=suffix=>row.readset.some(x=>x.path.endsWith(suffix));
  assert(has('/node_modules/@types/node/web-globals/fetch.d.ts')&&has('/lib/lib.esnext.float16.d.ts')&&has('/.qualification/contracts/workflow-dom-isolation.mts'),'pinned ambient branch/lib and absolute DOM witness required');
  const withWorkflow=row.name==='workflow-dom-with-public-positive'||row.name==='negative-workflow-no-global-augmentation';
  const workflowReads=row.readset.filter(x=>x.path.includes('/node_modules/@workflow/'));
  if(withWorkflow){assert(has('/.qualification/contracts/workflow-duplex.mts')&&has('/node_modules/@workflow/core/dist/serialization.d.ts')&&has('/node_modules/@workflow/core/dist/serialization/types.d.ts')&&has('/node_modules/@workflow/core/dist/encryption.d.ts')&&has('/node_modules/devalue/types/types.d.ts'),'full authentic public Workflow/devalue graph required');}
  else assert.equal(workflowReads.length,0,'baseline must not load Workflow declarations');
 }
 const standaloneSqlite=['positive-web-sqlite-standalone','negative-web-sqlite-no-Bun-global','negative-web-sqlite-no-function-binding'].includes(row.name);
 if(standaloneSqlite){
  assert.deepEqual(row.effectiveConfig.types,['node'],'standalone authentic Node declaration host');
  assert(row.effectiveConfig.module==='esnext'&&row.effectiveConfig.moduleResolution==='bundler'&&row.effectiveConfig.lib.includes('dom'),'same nested web compiler/Bundler/DOM environment');
  const has=suffix=>row.readset.some(x=>x.path.endsWith(suffix));
  for(const suffix of ['/node_modules/@types/node/index.d.ts','/node_modules/@types/node/sqlite.d.ts','/node_modules/@types/node/buffer.d.ts','/node_modules/@types/node/globals.d.ts','/lib/lib.esnext.disposable.d.ts','/lib/lib.esnext.float16.d.ts','/node_modules/@better-auth/core/dist/types/init-options.d.mts','/.qualification/contracts/auth-sqlite.mts'])assert(has(suffix),'missing pinned authentic standalone prerequisite '+suffix);
  assert.equal(bun.length,1,'exactly one authentic narrow SQLite Bun declaration');
  assert(!row.readset.some(x=>x.path.includes('/node_modules/@types/jsdom/')||x.path.includes('/node_modules/fabric/')||x.path.endsWith('/.qualification/contracts/fabric-known-surface.mts')),'standalone SQLite must not rely on Fabric/jsdom ambient prerequisites');
 }
 const diagnostics=parse(row.stdout,row.cwd);const expected=row.negativeFiles.flatMap(relative=>sites.filter(s=>s.path===relative));assert(row.negativeFiles.every(f=>expected.some(s=>s.path===f)),'uncatalogued negative source');
 const destination=s=>s.path.startsWith('core/')?path.join(staging,'.qualification/mgpstr',s.path.slice(5)):path.join(staging,'.qualification/contracts',s.path);
 const matched=new Map(expected.map(s=>[s,[]]));
 for(const d of diagnostics){const matches=expected.filter(s=>destination(s)===d.path&&s.line===d.line&&s.intendedCodes.includes(d.code)&&new RegExp(s.messagePattern,'i').test(d.message));assert(matches.length===1,'unexpected/prerequisite/dependency/site/code/message diagnostic '+JSON.stringify(d));matched.get(matches[0]).push(d);}
 for(const[s,ds]of matched){assert(ds.length>=(s.minimumDiagnostics??s.requiredDiagnostics)&&ds.length<=(s.maximumDiagnostics??s.requiredDiagnostics),'missing/extra intended negative at '+s.path+':'+s.line);assert.equal(new Set(ds.map(d=>d.column)).size,ds.length,'duplicated diagnostic column');}
 assert.equal(row.exit,expected.length?2:0);assert.equal(diagnostics.length===0,expected.length===0);return{status:'CAPTURED_CONTRACT_EVIDENCE_MATCHES_SOURCE_INTENT_NOT_RUNTIME_ACCEPTANCE',negativeSites:expected.length,diagnostics:diagnostics.length,bunReadset:bun};}
module.exports={parse,check};
