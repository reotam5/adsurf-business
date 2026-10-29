import {chromium} from 'playwright';import {spawn} from 'node:child_process';import {once} from 'node:events';import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';
const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','apps/web','--host','127.0.0.1'],{stdio:['ignore','pipe','pipe']});
const id='00000000-0000-4000-8000-000000000001';
try{for(let i=0;i<50;i++){try{if((await fetch('http://127.0.0.1:5173')).ok)break}catch{}await new Promise(r=>setTimeout(r,200))}
 const browser=await chromium.launch({headless:true,channel:'chrome'});try{for(const width of [1440,390]){
 const page=await browser.newPage({viewport:{width,height:1050}});let uploaded=false,submissions=0;const content={title:'朝の一杯を、特別に。',description:'手でカップを包み、立ちのぼる湯気を見つめる。忙しい朝にひと息つく瞬間を、言葉に頼らず伝える。',prompt:''};const story={id:'story',kind:'story',label:content.title,currentVersion:1,approvedVersion:1,content,dependencies:{},revisions:[{version:1,content}],status:'approved',staleReasons:[],affectedNodeIds:[]};const propContent={title:'カフェのカップ',description:'同じカップと色を、絵コンテと各シーンへ引き継ぎます。',prompt:''};const prop={id:'prop',kind:'prop',label:propContent.title,currentVersion:1,approvedVersion:null,content:propContent,dependencies:{story:1},revisions:[{version:1,content:propContent}],status:'draft',staleReasons:[],affectedNodeIds:[]};let state={revision:2,nodes:[story,prop],messages:[{id:'fixture',role:'assistant',text:'テストプロジェクトです。承認済みのストーリーに合わせて、カップの参照画像を追加してください。'}]};
 await page.route('**/fixture-coffee.png',route=>route.fulfill({contentType:'image/png',body:readFileSync('/downloads/adsurf-studio-real-media-frame.png')}));
 await page.route('**/api/**',route=>{const path=new URL(route.request().url()).pathname;
 if(path.endsWith('/media')){if(route.request().method()==='POST'){uploaded=true;return route.fulfill({status:201,json:{asset:{id}}})}return route.fulfill({json:{assets:uploaded?[{id,fileName:'coffee-reference.png',contentType:'image/png',url:'/fixture-coffee.png'}]:[]}})}
 if(path.endsWith('/tasks'))return route.fulfill({json:{tasks:[]}});
 if(path.endsWith('/quotes'))return route.fulfill({json:{kind:'image',quoteToken:'fixture-only-not-live',appCredits:104}});
 if(path.endsWith('/images')){submissions++;return route.fulfill({json:{taskId:'fixture'}})}
 if(path.endsWith('/commands')){const op=route.request().postDataJSON().operation;prop.content=op.content;prop.currentVersion++;prop.dependencies=Object.fromEntries(op.dependencyIds.map(id=>[id,1]));state.revision++;return route.fulfill({json:state})}
 return route.fulfill({json:state})});
 await page.goto('http://127.0.0.1:5173/studio-fixture.html');await page.getByRole('button',{name:'2 素材'}).click();await page.getByRole('button',{name:/カフェのカップ/}).click();
 await page.locator('input[type=file]').setInputFiles({name:'coffee-reference.png',mimeType:'image/png',buffer:readFileSync('/downloads/adsurf-studio-real-media-frame.png')});await page.getByRole('button',{name:'画像を選択: coffee-reference.png'}).waitFor();assert.equal(submissions,0);
 await page.getByRole('button',{name:'新しいバージョンを保存'}).click();await page.getByRole('button',{name:'画像を生成',exact:true}).waitFor();assert.equal(prop.content.assetId,id);
 await page.screenshot({path:`/downloads/adsurf-studio-resources-${width}.png`,fullPage:true});assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth),true);
 await page.getByRole('button',{name:'画像を生成',exact:true}).click();await page.getByRole('dialog').waitFor();assert.equal(submissions,0);await page.screenshot({path:`/downloads/adsurf-studio-credit-check-${width}.png`,fullPage:false});await page.getByRole('button',{name:'戻る',exact:true}).click();assert.equal(submissions,0);
 console.log(`PASS ${width}: image upload/selection/save, visible reference version, no automatic spend, quote cancellation`);await page.close();
 }}finally{await browser.close()}
}finally{if(server.exitCode===null){server.kill('SIGTERM');await once(server,'exit')}}
