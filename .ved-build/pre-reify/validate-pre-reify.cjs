'use strict';
// Preparation only. This program has not been invoked.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const stage = path.resolve(__dirname, 'stage');
const npmRoot = '/case/npm';
const output = '/case/output';
assert.equal(__dirname, '/case/input');
assert.equal(process.env.HOME, '/home/validator');
assert.equal(process.env.TMPDIR, '/tmp');
assert.equal(process.env.npm_config_cache, '/case/cache');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const pins = JSON.parse(fs.readFileSync(path.join(__dirname, 'pins.json'), 'utf8'));
function vector(root) {
  const files = [];
  function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      assert.notEqual(name, 'node_modules', 'installed dependency directory prohibited');
      const p = path.join(dir, name), st = fs.lstatSync(p);
      assert(!st.isSymbolicLink(), 'stage symlink prohibited');
      if (st.isDirectory()) walk(p);
      else { assert(st.isFile()); files.push({path:path.relative(root,p),bytes:st.size,sha256:sha(fs.readFileSync(p))}); }
    }
  }
  walk(root); return files;
}
(async () => {
  assert.equal(process.version, 'v22.23.5');
  assert.equal(process.platform,'linux');assert.equal(process.arch,'x64');
  assert.equal(JSON.parse(fs.readFileSync(path.join(npmRoot,'package.json'),'utf8')).version, '10.9.9');
  for (const row of pins.npmSource) assert.equal(sha(fs.readFileSync(path.join(npmRoot,row.path))),row.sha256,row.path);
  assert.equal(sha(fs.readFileSync(path.join(stage,'package-lock.json'))),'df6eee3d7809561bf26f91fad95d041f82f4155462e5058a951e41c4d8486485');
  const before = vector(stage); assert.deepEqual(before,pins.stageBefore);
  const Arborist = require(path.join(npmRoot,'node_modules/@npmcli/arborist'));
  const validateLockfile = require(path.join(npmRoot,'lib/utils/validate-lockfile.js'));
  Arborist.prototype.reify = async () => { throw new Error('reify is prohibited by this validator'); };
  const options = { path:stage,packageLock:true,save:false,ignoreScripts:true,audit:false,fund:false,offline:true,cache:'/case/cache',installStrategy:'hoisted',installLinks:false,legacyPeerDeps:false,strictPeerDeps:false,includeWorkspaceRoot:false,workspacesEnabled:true,omit:[],include:[],force:false };
  function graph(tree) {
    return [...tree.inventory.values()].map(n=>({path:n.location,name:n.name,version:n.version,resolved:n.resolved??null,integrity:n.integrity??null,isLink:n.isLink,target:n.target?.location??null,dev:n.dev,optional:n.optional,devOptional:n.devOptional,peer:n.peer,extraneous:n.extraneous,package:n.package,edges:[...n.edgesOut].map(([name,e])=>({name,type:e.type,raw:e.rawSpec,spec:e.spec,to:e.to?.location??null,valid:e.valid,error:e.error??null,override:e.overrides?.value??null})).sort((a,b)=>a.name.localeCompare(b.name))})).sort((a,b)=>a.path.localeCompare(b.path));
  }
  const arb = new Arborist(options);
  let result;
  try {
    await arb.loadVirtual();
    const virtualInventory = new Map(arb.virtualTree.inventory);
    fs.writeFileSync(path.join(output,'virtual-graph.json'),JSON.stringify(graph(arb.virtualTree),null,2));
    await arb.buildIdealTree();
    fs.writeFileSync(path.join(output,'ideal-graph.json'),JSON.stringify(graph(arb.idealTree),null,2));
    const errors = validateLockfile(virtualInventory,arb.idealTree.inventory);
    const changes = [];
    for (const key of new Set([...virtualInventory.keys(),...arb.idealTree.inventory.keys()])) {
      const a=virtualInventory.get(key),b=arb.idealTree.inventory.get(key);
      if(!a||!b||a.version!==b.version) changes.push({path:key,before:a?.version??null,after:b?.version??null});
    }
    const targets=[...arb.idealTree.inventory.values()].filter(n=>n.name==='@types/dom-webcodecs').map(n=>({path:n.location,version:n.version,incoming:[...n.edgesIn].map(e=>({from:e.from.location,raw:e.rawSpec,spec:e.spec,valid:e.valid,override:e.overrides?.value??null}))}));
    assert.equal(errors.length,0,JSON.stringify(errors)); assert.equal(changes.length,0,JSON.stringify(changes));
    assert.equal(targets.length,1);assert.equal(targets[0].version,'0.1.19');assert.equal(targets[0].incoming.length,2);
    for(const e of targets[0].incoming){assert.equal(e.valid,true);assert.equal(e.spec,'0.1.19');}
    result={status:'PRE_REIFY_GATE_PASS_ONLY',options,virtualCount:virtualInventory.size,idealCount:arb.idealTree.inventory.size,errors,changes,targets};
  } catch(error) {
    result={status:'BLOCKED_NOT_INSTALL_ADMISSION',options,error:{name:error.name,code:error.code??null,message:error.message},partialIdealAvailable:!!arb.idealTree};
    if(arb.idealTree) {
      try {
        const partial=graph(arb.idealTree);
        fs.writeFileSync(path.join(output,'partial-ideal-graph.json'),JSON.stringify(partial,null,2));
        result.partialIdealExported=true;
        result.partialTargets=partial.filter(n=>n.name==='@types/dom-webcodecs');
      } catch(partialError) {result.partialIdealExported=false;result.partialExportErrorCode=partialError.code??'PARTIAL_GRAPH_UNAVAILABLE';}
    }
  }
  const after=vector(stage);assert.deepEqual(after,before,'stage mutation detected');
  result.stageBefore=before;result.stageAfter=after;result.stageUnchanged=true;result.nodeModulesAbsent=true;result.installInvoked=false;result.compilerInvoked=false;
  fs.writeFileSync(path.join(output,'actual-result.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result,null,2));if(result.status!=='PRE_REIFY_GATE_PASS_ONLY')process.exitCode=2;
})().catch(error=>{console.error(error);process.exitCode=3;});
