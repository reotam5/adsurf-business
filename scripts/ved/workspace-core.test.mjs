import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createWorkspaceCoreResolver } from './workspace-core.mjs';
let n=0;
const root=mkdtempSync(join(tmpdir(),'core-build-'));
const core=join(root,'packages/opencut-core');
const pkg={name:'opencut-core',type:'module',exports:{'./*':{types:'./dist/*.d.ts',import:'./dist/*.js'},'./*.js':{types:'./dist/*.d.ts',import:'./dist/*.js'},'./package.json':'./package.json'}};
function test(name, f){ f(); n++; console.log('PASS',name); }
try {
 mkdirSync(join(core,'dist/platform'),{recursive:true});
 mkdirSync(join(core,'fonts/bundled'),{recursive:true});mkdirSync(join(core,'fonts/atlas'));
 writeFileSync(join(core,'package.json'),JSON.stringify(pkg));writeFileSync(join(core,'dist/platform/editor-catalog.js'),'candidate');writeFileSync(join(core,'fonts/bundled/a.ttf'),'font');writeFileSync(join(core,'LICENSE-OPENCUT'),'license');
 mkdirSync(join(root,'node_modules/opencut-core/dist/platform'),{recursive:true});writeFileSync(join(root,'node_modules/opencut-core/dist/platform/editor-catalog.js'),'RELEASE DECOY');
 const r=createWorkspaceCoreResolver(root);
 mkdirSync(join(root,'scripts/ved'),{recursive:true});
 writeFileSync(join(root,'scripts/ved/workspace-core.mjs'),readFileSync(new URL('./workspace-core.mjs',import.meta.url)));
 const adapters=await import(pathToFileURL(join(root,'scripts/ved/workspace-core.mjs')).href);
 let filter, callback;
 adapters.workspaceCoreEsbuildPlugin().setup({onResolve(o,cb){filter=o.filter;callback=cb;}});
 test('esbuild adapter exact namespace',()=>assert.ok(filter.test('opencut-core/platform/editor-catalog')&&!filter.test('opencut-core-extra/a')&&!filter.test('opencut-wasm')));
 test('esbuild adapter candidate',()=>assert.equal(callback({path:'opencut-core/platform/editor-catalog.js'}).path,join(core,'dist/platform/editor-catalog.js')));
 const vp=adapters.workspaceCoreVitePlugin();
 test('vite adapter pre/candidate',()=>assert.ok(vp.enforce==='pre'&&vp.resolveId('opencut-core/platform/editor-catalog')===join(core,'dist/platform/editor-catalog.js')));
 test('vite adapter other dependency untouched',()=>assert.equal(vp.resolveId('react'),null));

 for(const spec of ['opencut-core/platform/editor-catalog','opencut-core/platform/editor-catalog.js'])test(spec,()=>assert.equal(readFileSync(r.resolveCore(spec),'utf8'),'candidate'));
 test('package export',()=>assert.equal(r.resolveCore('opencut-core/package.json'),join(core,'package.json')));
 for(const spec of ['react','opencut-core-extra/a','opencut-wasm'])test('other dependency '+spec,()=>assert.equal(r.resolveCore(spec),null));
 for(const spec of ['opencut-core','opencut-core/','opencut-core/../secret','opencut-core/a/../../secret','opencut-core/%2e%2e/a','opencut-core/a?raw','opencut-core/a\\b','opencut-core/missing'])test('reject '+spec,()=>assert.throws(()=>r.resolveCore(spec)));
 test('asset local',()=>assert.equal(r.asset('fonts/bundled'),join(core,'fonts/bundled')));
 test('asset whitelist',()=>assert.throws(()=>r.asset('../secret')));
 symlinkSync('/outside',join(core,'dist/escape.js'));test('symlink escape',()=>assert.throws(()=>r.resolveCore('opencut-core/escape')));
 symlinkSync(join(core,'dist/platform/editor-catalog.js'),join(core,'dist/inside.js'));test('symlink inside rejected',()=>assert.throws(()=>r.resolveCore('opencut-core/inside')));
 symlinkSync('/outside',join(core,'fonts/bundled/escape'));test('asset nested symlink',()=>assert.throws(()=>r.asset('fonts/bundled')));
 writeFileSync(join(core,'package.json'),JSON.stringify({...pkg,exports:{...pkg.exports,'./*':'./bad/*'}}));test('unknown export map no fallback',()=>assert.throws(()=>createWorkspaceCoreResolver(root)));
 writeFileSync(join(core,'package.json'),JSON.stringify({...pkg,name:'wrong'}));test('wrong package identity',()=>assert.throws(()=>createWorkspaceCoreResolver(root)));
 console.log('TOTAL',n,'FAILS 0');
} finally {rmSync(root,{recursive:true,force:true});}
// Both real build entrypoints are wired to this helper, not to a validation-only flag.
const helperURL=new URL('./workspace-core.mjs',import.meta.url);
const renderURL=new URL('../../apps/api/src/ved-render/build-render-bundle.mjs',import.meta.url);
const viteURL=new URL('../../apps/web/vite.config.ts',import.meta.url);
const render=readFileSync(renderURL,'utf8'),vite=readFileSync(viteURL,'utf8');
test('render relative helper path',()=>assert.equal(new URL('../../../../scripts/ved/workspace-core.mjs',renderURL).href,helperURL.href));
test('vite relative helper path',()=>assert.equal(new URL('../../scripts/ved/workspace-core.mjs',viteURL).href,helperURL.href));
test('render plugin and local assets wired',()=>assert.ok(render.includes('plugins: [wasmAlias, workspaceCoreEsbuildPlugin()]')&&render.includes('core.asset("fonts/bundled")')&&render.includes('core.asset("fonts/atlas")')&&render.includes('core.asset("LICENSE-OPENCUT")')&&!render.includes('createRequire')));
test('vite plugin wired',()=>assert.ok(vite.includes('plugins: [workspaceCoreVitePlugin(), react()]')));
test('existing wasm alias unchanged',()=>assert.ok(render.includes('filter: /^opencut-wasm$/')&&vite.includes('find: /^opencut-wasm$/')));
console.log('FINAL TOTAL',n,'FAILS 0');
