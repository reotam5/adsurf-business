import assert from 'node:assert/strict';import { chromium } from 'playwright';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','apps/web','--host','127.0.0.1'],{stdio:['ignore','pipe','pipe']});
try{
 for(let i=0;i<60;i++){try{if((await fetch('http://127.0.0.1:5173')).ok)break}catch{}await new Promise(r=>setTimeout(r,200))}
 const browser=await chromium.launch({headless:true,channel:'chrome'});
 try{
  for(const width of [1440,390]){
   const page=await browser.newPage({viewport:{width,height:1100}});
   await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    let data={};
    if(path.includes('/studio'))data={revision:0,nodes:[],messages:[]};
    else if(path.includes('/auth/get-session'))data={user:{id:'test',name:'Fixture user',email:'fixture@example.test',emailVerified:true},session:{id:'session'}};
    else if(path==='/api/me')data={user:{id:'test',name:'Fixture user'},balance:0,onboardingComplete:true,hasActivePlan:true};
    else if(path==='/api/projects')data=[{id:'00000000-0000-4000-8000-000000000001',name:'Morning coffee',style:'Natural',format:'Product',targetDuration:15}];
    else if(path.startsWith('/api/projects/'))data={project:{id:'00000000-0000-4000-8000-000000000001',name:'Morning coffee',style:'Natural',format:'Product',targetDuration:15},assets:[],shots:[],videoGallery:[],notebook:{projectContext:{}}};
    await route.fulfill({json:data});
   });
   await page.goto('http://127.0.0.1:5173/studio-fixture.html');
   await page.getByText('アイデアを、一本の広告に。').waitFor({timeout:15000});
   assert.equal(await page.locator('.studio-stages').isVisible(),false);assert.equal(await page.getByRole('button',{name:'追加',exact:true}).isVisible(),false);assert.equal(await page.getByLabel('制作アシスタントへのメッセージ').isVisible(),true);await page.screenshot({path:`/downloads/adsurf-studio-chat-led-${width}.png`,fullPage:true});await page.getByRole('button',{name:'素材・履歴を確認',exact:true}).click();assert.equal(await page.locator('.studio-stages').isVisible(),true);await page.getByRole('button',{name:'制作チャットに戻る',exact:true}).click();assert.equal(await page.locator('.studio-stages').isVisible(),false);
   console.log(width,await page.evaluate(()=>({bodyWidth:document.body.scrollWidth,viewport:innerWidth,text:document.body.innerText.slice(-1200)})));
   await page.close();
  }
 }finally{await browser.close()}
}finally{if(server.exitCode===null){server.kill('SIGTERM');await once(server,'exit')}}
