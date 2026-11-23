// UI-only fixtures. No real auth, Stripe requests, charges, or AI calls.
// Start the built frontend on loopback, then: node scripts/test-slim-launch-ui.mjs
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
const base=process.env.SLC_BASE_URL??'http://127.0.0.1:4175';
if(!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw Error('Loopback frontend required');
const out=process.env.SLC_EVIDENCE_DIR??'/tmp/slc-evidence';await mkdir(out,{recursive:true});
const keys=['plan_intro','plan_mid','plan_pro'],names=['Starter','Pro','Max'];
const packs=[350,900,1800].map((credits,i)=>({key:['pack_small','pack_medium','pack_large'][i],name:['Small','Medium','Large'][i],credits,currency:'usd',priceMinor:[1999,4999,9999][i],available:true}));
const offers={currency:'usd',taxInclusive:false,plans:keys.map((key,i)=>({key,name:names[i],published:true,storageQuotaBytes:[1,10,100][i]*2**30,monthlyChargeMinor:[2700,5100,10300][i],annualChargeMinor:[25200,49200,97200][i],annualMonthlyEquivalentMinor:[2100,4100,8100][i],monthlyCredits:[600,1200,2400][i],annualMonthlyCredits:[650,1250,2450][i],monthlyAvailable:true,annualAvailable:true})),packs};
const unpublished={...offers,plans:offers.plans.map(p=>({...p,published:false,monthlyChargeMinor:null,annualChargeMinor:null,annualMonthlyEquivalentMinor:null,monthlyCredits:null,annualMonthlyCredits:null,monthlyAvailable:false,annualAvailable:false}))};
const session={user:{id:'slc-fixture',name:'Local UI fixture',email:'fixture@example.invalid',emailVerified:true},session:{id:'slc-fixture-session',userId:'slc-fixture',expiresAt:'2099-01-01T00:00:00.000Z',token:'local-only-not-auth'}};
const catalog={purchasesEnabled:true,planChangesEnabled:false,planChangeUnavailable:'disabled',packs:packs.map(p=>({...p,nameJa:p.name,priceUsdCents:p.priceMinor})),plans:offers.plans.map(p=>({key:p.key,nameJa:p.name,creditsPerMonth:p.monthlyCredits,storageQuotaBytes:p.storageQuotaBytes,currency:'usd',available:true,intervals:Object.fromEntries(['month','year'].map(interval=>[interval,{saleId:'fixture-sale',currency:'usd',interval,amountMinor:interval==='month'?p.monthlyChargeMinor:p.annualChargeMinor,monthlyEquivalentMinor:interval==='month'?p.monthlyChargeMinor:p.annualMonthlyEquivalentMinor,compareMonthlyMinor:null,monthlyCredits:p.monthlyCredits,available:true,imageExample:{model:'Seedream 4',settings:'1K',count:5},videoExample:{model:'Runway',settings:'720p',count:2}}]))}))};
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH??'/usr/bin/google-chrome',args:['--no-sandbox']});
const results=[];
async function setup(lang,width,record=false){
 const ctx=await browser.newContext({viewport:{width,height:900},locale:lang==='ja'?'ja-JP':'en-US',...(record?{recordVideo:{dir:out,size:{width:width>700?1280:width,height:900}}}:{})});
 await ctx.addInitScript(lang=>{localStorage.setItem('adsurf-lang',lang);localStorage.setItem('adsurf-theme-preference','light')},lang);
 const page=await ctx.newPage();page.setDefaultTimeout(15000);
 const state={signedIn:false,offers,offerMode:'ready',stripeMode:'loading',pendingOffers:[],offerReads:0,unknown:[],errors:[]};
 page.on('pageerror',e=>state.errors.push(String(e)));
 await page.route('**/*',async route=>{
  const u=new URL(route.request().url());
  const reply=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(u.hostname==='js.stripe.com')return route.fulfill({contentType:'application/javascript',body:`window.Stripe=function(){return {initEmbeddedCheckout:async function(){if(window.__slcStripeError)throw new Error('fixture failure');await new Promise(r=>{window.__slcStripeRelease=r});let f;return {mount:function(el){f=document.createElement('iframe');f.title='Stripe local fixture';f.style.height='280px';f.srcdoc='<html><body style="font:16px sans-serif;padding:20px"><h2>Local checkout fixture</h2><p>No payment is processed.</p></body></html>';el.appendChild(f)},destroy:function(){f?.remove()}}}}};`});
  if(u.pathname.startsWith('/api/')){
   if(u.pathname==='/api/auth/get-session')return reply(state.signedIn?session:null);
   if(u.pathname==='/api/studio/billing/public-offers'){
    state.offerReads++;if(state.offerMode==='loading'){state.pendingOffers.push(route);return;}
    if(state.offerMode==='error')return reply({error:{message:'Fixture unavailable'}},503);
    return reply(state.offers);
   }
   if(u.pathname==='/api/me')return reply({isAdmin:false,user:{id:'slc-fixture'}});
   if(u.pathname==='/api/studio/onboarding/timezone')return reply({enabled:false});
   if(u.pathname==='/api/studio/analytics-config')return reply({googleAnalyticsId:null,microsoftClarityId:null,metaPixelId:null,tiktokPixelId:null,googleAdsId:null});
   if(u.pathname==='/api/studio/onboarding/survey')return reply({completed:true,answers:null,completedAt:null});
   if(u.pathname==='/api/studio/billing/balance')return reply({balance:{balance:1200,canGenerate:true},plan:{planKey:'plan_mid',activeUntil:'2099-01-01T00:00:00.000Z'}});
   if(u.pathname==='/api/studio/billing/catalog')return reply(catalog);
   if(u.pathname==='/api/studio/billing/checkout/reconcile-pending')return reply({recover:{checked:0,fulfilled:0,newlyGranted:0,pending:0,expired:0,unverified:0,remaining:0,processing:0}});
   if(u.pathname==='/api/studio/billing/checkout')return reply({checkout:{id:'cs_test_fixture',clientSecret:'cs_test_fixture_secret_local',publishableKey:'pk_test_local_fixture',url:null}});
   state.unknown.push(u.pathname);return reply({error:{message:'Unexpected fixture request'}},500);
  }
  if(u.origin!==new URL(base).origin)return route.abort();
  return route.continue();
 });
 return{ctx,page,state};
}
async function capture(page,name,locator){
 const target=locator??page;await target.screenshot({path:path.join(out,name+'.png'),...(locator?{}:{fullPage:true})});
}
try{
 for(const lang of ['ja','en'])for(const width of [1440,390]){
  const size=width>700?'desktop':'phone',env=await setup(lang,width,true),{ctx,page,state}=env;
  try{
   await page.goto(base,{waitUntil:'domcontentloaded'});await page.locator('#pricing').getByText(/US\$27\b/).waitFor();
   const prices=await page.locator('#pricing').innerText();assert(prices.includes('US$252'));assert(!prices.includes('US$19/'));await page.locator('#pricing').scrollIntoViewIfNeeded();
   await capture(page,`landing-${lang}-${size}`);await capture(page,`pricing-${lang}-${size}`,page.locator('#pricing'));
   await page.goto(base+'/legal/tokusho',{waitUntil:'domcontentloaded'});const row=page.locator('tr').filter({has:page.locator('th',{hasText:lang==='ja'?'販売価格':'Prices'})});await row.getByText(/US\$27\b/).waitFor();
   const legalPrices=await row.innerText();for(const p of offers.plans){assert(legalPrices.includes(`US$${(p.monthlyChargeMinor/100).toFixed(2).replace(/\.00$/,'')}`));assert(legalPrices.includes(`US$${(p.annualChargeMinor/100).toFixed(2).replace(/\.00$/,'')}`));}
   assert(!legalPrices.includes('US$25/'));assert((await page.locator('body').innerText()).includes(lang==='ja'?'個別に確認':'reviewed individually'));
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Tokusho must fit viewport');await capture(page,`tokusho-${lang}-${size}`);
   await page.goto(base+'/legal/terms',{waitUntil:'domcontentloaded'});const refund=page.locator('p').filter({hasText:lang==='ja'?'サブスクリプションの返金申請':'Subscription refund requests'});await refund.waitFor();await refund.scrollIntoViewIfNeeded();
   assert(!/paused|administrator|一時停止|管理者/.test(await refund.innerText()));await capture(page,`terms-${lang}-${size}`);
   state.signedIn=true;await page.goto(base+'/billing',{waitUntil:'domcontentloaded'});await page.locator('.pack-card .pack-cta').first().click();const dialog=page.getByRole('dialog'),loading=dialog.getByRole('status');await loading.waitFor();
   assert((await loading.innerText()).includes(lang==='ja'?'お支払いを準備しています':'Preparing checkout'));assert.equal(await dialog.getAttribute('aria-busy'),'true');await page.screenshot({path:path.join(out,`checkout-loading-${lang}-${size}.png`),fullPage:false});
   await page.waitForFunction(()=>typeof window.__slcStripeRelease==='function');await page.evaluate(()=>window.__slcStripeRelease());await page.locator('iframe[title="Stripe local fixture"]').waitFor();await loading.waitFor({state:'detached'});assert.equal(await dialog.getAttribute('aria-busy'),'false');
   await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
   await page.evaluate(()=>{window.__slcStripeError=true});await page.locator('.pack-card .pack-cta').first().click();await dialog.getByRole('alert').waitFor();assert.equal(await dialog.getByRole('status').count(),0);assert.equal(await dialog.getAttribute('aria-busy'),'false');
   await page.evaluate(()=>{window.__slcStripeError=false;window.__slcStripeRelease=null});await dialog.getByRole('alert').getByRole('button').click();await dialog.getByRole('status').waitFor();await page.waitForFunction(()=>typeof window.__slcStripeRelease==='function');await page.evaluate(()=>window.__slcStripeRelease());await dialog.getByRole('status').waitFor({state:'detached'});await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
   assert.equal(state.errors.length,0,JSON.stringify(state.errors));assert.equal(state.unknown.length,0,JSON.stringify(state.unknown));results.push({lang,width,ok:true,checks:'published prices match, simple refund copy, loading to ready, error to retry, Escape, no unexpected API or JS errors'});
  }finally{const video=page.video();await ctx.close();if(video)await video.saveAs(path.join(out,`flow-${lang}-${size}.webm`));}
 }
 for(const lang of ['ja','en'])for(const width of [1440,1280,1100,1060,761,760,390,375,320])for(const purchaseAvailable of [true,false]){
  const {ctx,page,state}=await setup(lang,width);state.offerMode='loading';state.offers=purchaseAvailable?offers:{...offers,plans:offers.plans.map(p=>({...p,monthlyChargeMinor:p.monthlyChargeMinor+99,annualChargeMinor:p.annualChargeMinor+99,annualMonthlyEquivalentMinor:Math.round((p.annualChargeMinor+99)/12),monthlyAvailable:false,annualAvailable:false}))};
  try{for(const dest of ['/','/legal/tokusho']){
   await page.goto(base+dest,{waitUntil:'domcontentloaded'});const area=page.locator(dest==='/'?'.land-offer-slots':'.legal-public-prices');await area.getByText(/Loading current|読み込み中/).waitFor();await page.evaluate(()=>document.fonts.ready);
   const before=await area.boundingBox();for(let i=0;i<100&&!state.pendingOffers.length;i++)await page.waitForTimeout(10);assert(state.pendingOffers.length);
   for(const route of state.pendingOffers.splice(0))await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(state.offers)});
   await area.getByText(/US\$27\b/).waitFor();await page.evaluate(()=>document.fonts.ready);const after=await area.boundingBox();assert(Math.abs(before.height-after.height)<=1,`${lang} ${width} ${dest}: loading layout shifted by ${after.height-before.height}px`);
   if(dest==='/'){assert.equal(await page.locator('#pricing .land-ptag').last().innerText(),'/04 INCLUDED');assert.deepEqual(await area.locator('h3').allTextContents(),names);}
  }results.push({lang,width,purchaseAvailable,ok:true,checks:'loading and loaded heights match within 1px; fixed INCLUDED ordinal; plan-name headings'});}finally{await ctx.close();}
 }
 for(const lang of ['ja','en'])for(const mode of ['unpublished','error','malformed','loading']){
  const {ctx,page,state}=await setup(lang,390);state.offerMode=mode==='error'||mode==='loading'?mode:'ready';state.offers=mode==='unpublished'?unpublished:mode==='malformed'?{...offers,plans:[]}:offers;
  try{for(const dest of ['/','/legal/tokusho']){state.offerMode=mode==='error'||mode==='loading'?mode:'ready';state.offers=mode==='unpublished'?unpublished:mode==='malformed'?{...offers,plans:[]}:offers;await page.goto(base+dest,{waitUntil:'domcontentloaded'});const surface=dest==='/'?page.locator('#pricing'):page.locator('tr').filter({has:page.locator('th',{hasText:lang==='ja'?'販売価格':'Prices'})});await surface.getByText(mode==='loading'?/Loading current|読み込み中/:mode==='unpublished'?/No plans|公開中のプラン/:/could not be verified|確認できません/).waitFor();assert(!/US\$27|US\$25|US\$19\//.test(await surface.innerText()));await capture(page,`${mode}-${dest==='/'?'pricing':'tokusho'}-${lang}`,surface);if(mode!=='loading'){const reads=state.offerReads;state.offerMode='ready';state.offers=offers;await surface.getByRole('button',{name:lang==='ja'?'もう一度読み込む':'Try again'}).click();await surface.getByText(/US\$27\b/).waitFor();assert.equal(state.offerReads,reads+1,'Retry must refetch the public endpoint');}}results.push({lang,mode,ok:true});}finally{await ctx.close();}
 }
 await writeFile(path.join(out,'results.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2));
}finally{await browser.close();}
