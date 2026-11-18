'use strict';
// Finite dual-identity comparison only. No product imports or broad normalization.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const H=b=>crypto.createHash('sha256').update(b).digest('hex');
module.exports=function(actual,readActual,controls=__dirname){
 const strict=JSON.parse(fs.readFileSync(path.join(controls,'strict-v9-reference.json'))),normal=JSON.parse(fs.readFileSync(path.join(controls,'normal-v4-reference.json'))),six=JSON.parse(fs.readFileSync(path.join(controls,'finite-six-union-permutations.json')));
 assert.equal(strict.vectorSHA256,'44e247122317f3b2cea337f3413da6e0e9f93a9777d92651b880e6a9439c0721');assert.equal(normal.vectorSHA256,'07f61dde58ad10789419b08353f68616b6b85e4d1a86af7f53749122ef1b62f7');
 const got=new Map(actual.map(a=>[a.path,a])),s=new Map(strict.files.map(a=>[a.path,a])),n=new Map(normal.files.map(a=>[a.path,a]));assert.equal(got.size,1318);assert.equal(actual.length,1318);assert.deepEqual(actual,normal.files);assert.equal(H(JSON.stringify(actual)),normal.vectorSHA256);
 const sixPaths=new Set(six.files.map(a=>a.path));assert.equal(sixPaths.size,6);const result={status:'FINITE_NORMAL_EXACT_AND_SIX_PINNED_PERMUTATIONS_MATCH_NOT_STRICT_BYTE_IDENTITY',normalVectorSHA256:normal.vectorSHA256,strictVectorSHA256:strict.vectorSHA256,strictNonSixIdentical:0,six:[]};
 for(const [rel,a]of got){if(!sixPaths.has(rel)){assert.deepEqual(a,s.get(rel));result.strictNonSixIdentical++;}}
 assert.equal(result.strictNonSixIdentical,1312);
 for(const row of six.files){
  assert(!path.isAbsolute(row.path)&&!row.path.split('/').includes('..'));assert.deepEqual(row.strict,s.get(row.path));assert.deepEqual(row.normal,n.get(row.path));
  const before=fs.readFileSync(path.join(controls,'strict-six',row.path)),after=fs.readFileSync(path.join(controls,'normal-six',row.path)),emitted=readActual(row.path);
  for(const [b,pin]of [[before,row.strict],[after,row.normal]]){assert.equal(b.length,pin.bytes);assert.equal(H(b),pin.sha256);}assert.deepEqual(emitted,after);
  const bl=before.toString('utf8').split('\n'),al=after.toString('utf8').split('\n');assert.equal(bl.length,al.length);let changed=0;
  for(let i=0;i<bl.length;i++)if(bl[i]!==al[i]){const line=row.changedLines.find(x=>x.line===i+1);assert(line);assert.equal(bl[i],line.strictLine);assert.equal(al[i],line.normalLine);changed++;for(const u of line.unions){assert.deepEqual([...u.strictMembers].sort(),[...u.normalMembers].sort());assert.equal(new Set(u.strictMembers).size,u.strictMembers.length);}}
  assert.equal(changed,row.changedLines.length);result.six.push({path:row.path,strictSHA256:H(before),normalSHA256:H(after),actualSHA256:H(emitted),changedLines:changed});
 }
 return result;
};
