import {chromium} from 'playwright';import {spawn} from 'node:child_process';import {once} from 'node:events';import assert from 'node:assert/strict';
const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','apps/web','--host','127.0.0.1'],{stdio:['ignore','pipe','pipe']});
try{
 for(let i=0;i<50;i++){try{if((await fetch('http://127.0.0.1:5173')).ok)break}catch{}await new Promise(r=>setTimeout(r,200))}
 const browser=await chromium.launch({headless:true,channel:'chrome'});try{
  for(const width of [1440,390]){
   const page=await browser.newPage({viewport:{width,height:1000}});let state={revision:0,nodes:[],messages:[]};let failed=false;let sends=0;
   await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());const body=route.request().postDataJSON();
    if(url.pathname.endsWith('/quotes'))return route.fulfill({json:{kind:'assistant',quoteToken:'fixture',appCredits:9}});
    if(url.pathname.endsWith('/assistant')){sends++;return route.fulfill({status:503,json:{error:'Fixture AI offline. Your draft is preserved.'}})}
    if(url.pathname.endsWith('/commands')){
     if(failed)return route.fulfill({status:409,json:{error:'Fixture conflict. Your edit is preserved.'}});
     const op=body.operation;state.revision++;
     if(op.action==='save'){
      let n=state.nodes.find(n=>n.id===op.id);const r={version:(n?.currentVersion??0)+1,content:op.content,createdAt:new Date().toISOString()};
      if(!n){n={id:'story',kind:op.kind,currentVersion:1,approvedVersion:null,revisions:[],dependencies:{},status:'draft',staleReasons:[],affectedNodeIds:[]};state.nodes.push(n)}
      n.label=op.content.title;n.content=op.content;n.currentVersion=r.version;n.revisions.push(r);
     }
    }
    return route.fulfill({json:state});
   });
   await page.goto('http://127.0.0.1:5173/studio-fixture.html');await page.getByText('アイデアを、一本の広告に。').waitFor();
   const input=page.getByRole('textbox',{name:'制作アシスタントへのメッセージ'});
   await input.fill('Coffee shop: show the morning ritual, no speech.');await page.getByRole('button',{name:'送信',exact:true}).click();await page.getByRole('button',{name:'この料金で開始'}).click();await page.getByRole('alert').waitFor();assert.equal(await input.inputValue(),'Coffee shop: show the morning ritual, no speech.');assert.equal(sends,1);
   await page.reload();await input.waitFor();assert.equal(await input.inputValue(),'Coffee shop: show the morning ritual, no speech.');
   await page.getByRole('button',{name:'追加',exact:true}).click();await page.getByLabel('タイトル',{exact:true}).fill('Morning ritual');await page.getByLabel('ストーリー',{exact:true}).fill('Show a hand pouring coffee, steam, a satisfied smile.');await page.getByRole('button',{name:'保存',exact:true}).click();await page.getByRole('button',{name:'このバージョンを承認'}).waitFor();assert.equal(state.nodes.length,1);
   await page.getByLabel('タイトル',{exact:true}).fill('Unsaved ending');failed=true;await page.getByRole('button',{name:'新しいバージョンを保存'}).click();await page.getByRole('alert').waitFor();assert.equal(await page.getByLabel('タイトル',{exact:true}).inputValue(),'Unsaved ending');assert.equal(state.nodes[0].currentVersion,1);
   await page.screenshot({path:`/downloads/adsurf-studio-interaction-${width}.png`,fullPage:true});assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth),true);
   console.log(`PASS ${width}: chat failure/reload draft, single send, story save, conflict edit preserved, no horizontal overflow`);await page.close();
  }
 }finally{await browser.close()}
}finally{if(server.exitCode===null){server.kill('SIGTERM');await once(server,'exit')}}
