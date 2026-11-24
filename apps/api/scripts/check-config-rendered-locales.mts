// Offline production-component regression. No API requests or generation.
// Run: node --import tsx apps/api/scripts/check-config-rendered-locales.mts
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {chromium} from 'playwright';
process.env.DATABASE_URL ??= 'postgres://unused:unused@127.0.0.1:1/unused';
const {STUDIO_MODELS}=await import('../src/node-studio/catalog.js');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const locale=JSON.parse(fs.readFileSync(path.join(root,'apps/web/src/config-locales.json'),'utf8'));
const server=await createServer({root,configFile:path.join(root,'apps/web/vite.config.ts'),server:{port:0,host:'127.0.0.1'},plugins:[{name:'locale-test-catalog',configureServer(s){s.middlewares.use('/__config-locale-catalog',(_req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(STUDIO_MODELS));});}}]});
await server.listen();
const address=server.httpServer!.address() as {port:number};
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
try {
  const page=await browser.newPage({viewport:{width:800,height:1100}});
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route(url=>url.pathname.startsWith('/api/'),route=>route.fulfill({status:200,body:'[]',contentType:'application/json'}));
  await page.goto(`http://127.0.0.1:${address.port}/scripts/fixtures/config-locales.html`);
  await page.waitForFunction(()=>typeof (window as any).renderLocaleNode==='function');
  let renders=0;
  for(const model of STUDIO_MODELS) for(const lang of ['en','ja']) {
    await page.evaluate(async({id,lang})=>(window as any).renderLocaleNode(id,lang),{id:model.id,lang});
    await page.locator('.renameable-node-title').waitFor();
    const header=await page.locator('.renameable-node-title').innerText();
    if(lang==='en'){const text=await page.locator('.anode').innerText();assert(!/[\u3040-\u30ff\u3400-\u9fff]/u.test(text),`${model.id}: untranslated node text ${text}`);}
    if(lang==='ja')assert.equal(header,locale.ja[model.label]??model.label,`${model.id}: Japanese catalog name changed`);
    renders++;
    if(model.id==='qwen2-1'){
      const more=page.locator('.anode-strip-more');if(await more.count()){await more.click();await page.getByRole('menuitem',{name:lang==='en'?'Show settings':'設定を表示',exact:true}).click();}
      assert((await page.locator('.anode-strip').innerText()).includes(lang==='en'?'Aspect ratio':'画像比率'));
    }
    if(process.env.LBL_SCREENSHOTS&&['topaz/image-upscale','qwen2-1'].includes(model.id))await page.screenshot({path:path.join(process.env.LBL_SCREENSHOTS,model.id.replaceAll('/','-')+'-'+lang+'.png')});
  }
  for(const lang of ['en','ja']) {
    await page.evaluate(async(lang)=>(window as any).renderLocaleNode('topaz/image-upscale',lang,'My custom 日本語 title'),lang);
    assert.equal(await page.locator('.renameable-node-title').innerText(),'My custom 日本語 title');
  }
  for(const lang of ['en','ja']) {
    await page.evaluate(async(lang)=>(window as any).renderLocaleNode('topaz/image-upscale',lang,'Topaz 画像アップスケール · 2'),lang);
    assert.equal(await page.locator('.renameable-node-title').innerText(),(lang==='en'?'Topaz image upscale':'Topaz 画像アップスケール')+' · 2');
  }
  assert.deepEqual(errors,[]);
  console.log(`ok: ${renders} production StudioNode EN/JA renders; authored names preserved`);
} finally {await browser.close();await server.close();}
