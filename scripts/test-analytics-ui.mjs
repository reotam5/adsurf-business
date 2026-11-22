// TRK #58: UI fixtures for analytics/ad conversion tracking. No real vendor scripts,
// auth, Stripe requests, or AI calls. Vendor script URLs are intercepted and counted;
// the Google/Meta/TikTok queues stay stubs so every event is inspectable.
// Start the built frontend on loopback, then: node scripts/test-analytics-ui.mjs
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
const base=process.env.TRK_BASE_URL??'http://127.0.0.1:4176';
if(!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw Error('Loopback frontend required');
const out=process.env.TRK_EVIDENCE_DIR??'/tmp/trk-evidence';await mkdir(out,{recursive:true});
const CONFIG={googleAnalyticsId:'G-TRKTEST1',microsoftClarityId:'trkclarity1',metaPixelId:'1234567890',tiktokPixelId:'TTTRKTEST1',googleAdsId:'AW-TRKADS1'};
const packs=[{key:'pack_small',name:'Small',credits:350,currency:'usd',priceMinor:1999,available:true}];
const offers={currency:'usd',taxInclusive:false,plans:[{key:'plan_intro',name:'Starter',published:true,storageQuotaBytes:2**30,monthlyChargeMinor:2700,annualChargeMinor:25200,annualMonthlyEquivalentMinor:2100,monthlyCredits:600,annualMonthlyCredits:650,monthlyAvailable:true,annualAvailable:true}],packs};
const catalog={purchasesEnabled:true,planChangesEnabled:false,planChangeUnavailable:'disabled',packs:packs.map(p=>({...p,nameJa:p.name,priceUsdCents:p.priceMinor})),plans:offers.plans.map(p=>({key:p.key,nameJa:p.name,creditsPerMonth:p.monthlyCredits,storageQuotaBytes:p.storageQuotaBytes,currency:'usd',available:true,intervals:{}}))};
const mkSession=(createdAt)=>({user:{id:'trk-fixture-user',name:'TRK fixture',email:'trk@example.invalid',emailVerified:true,createdAt},session:{id:'trk-fixture-session',userId:'trk-fixture-user',expiresAt:'2099-01-01T00:00:00.000Z',token:'local-only-not-auth'}});
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH??'/usr/bin/google-chrome',args:['--no-sandbox']});
async function setup(lang,width,{config=CONFIG,signedIn=true,createdAt=new Date().toISOString()}={}){
 const ctx=await browser.newContext({viewport:{width,height:900},locale:lang==='ja'?'ja-JP':'en-US'});
 await ctx.addInitScript(lang=>{localStorage.setItem('adsurf-lang',lang);localStorage.setItem('adsurf-theme-preference','light')},lang);
 const page=await ctx.newPage();page.setDefaultTimeout(15000);
 const state={vendor:[],checkoutBodies:[],errors:[],unknown:[],signedIn};
 page.on('pageerror',e=>state.errors.push(String(e)));
 await page.route('**/*',async route=>{
  const u=new URL(route.request().url());
  const reply=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(/googletagmanager\.com|clarity\.ms|connect\.facebook\.net|analytics\.tiktok\.com/.test(u.hostname)){state.vendor.push(u.href);return route.fulfill({contentType:'application/javascript',body:'/*trk stub*/'});}
  if(u.hostname==='js.stripe.com')return route.fulfill({contentType:'application/javascript',body:`window.Stripe=function(){return {initEmbeddedCheckout:async function(){return {mount:function(el){const f=document.createElement('iframe');f.title='Stripe local fixture';el.appendChild(f)},destroy:function(){}}}}};`});
  if(u.pathname.startsWith('/api/')){
   if(u.pathname==='/api/studio/analytics-config')return reply(config??{});
   if(u.pathname==='/api/auth/get-session')return reply(state.signedIn?mkSession(createdAt):null);
   if(u.pathname==='/api/studio/billing/public-offers')return reply(offers);
   if(u.pathname==='/api/me')return reply({isAdmin:true,user:{id:'trk-fixture-user'}});
   if(u.pathname==='/api/studio/onboarding/timezone')return reply({enabled:false});
   if(u.pathname==='/api/studio/onboarding/survey')return reply({completed:true,answers:null,completedAt:null});
   if(u.pathname==='/api/studio/billing/balance')return reply({balance:{balance:1200,canGenerate:true},plan:{planKey:'plan_intro',activeUntil:'2099-01-01T00:00:00.000Z'}});
   if(u.pathname==='/api/studio/billing/catalog')return reply(catalog);
   if(u.pathname==='/api/studio/billing/checkout/reconcile-pending')return reply({recover:{checked:0,fulfilled:0,newlyGranted:0,pending:0,expired:0,unverified:0,remaining:0,processing:0}});
   if(u.pathname==='/api/studio/billing/checkout'){state.checkoutBodies.push(JSON.parse(route.request().postData()??'{}'));return reply({checkout:{id:'cs_test_trk',clientSecret:'cs_test_trk_secret',publishableKey:'pk_test_local',url:null}});}
   if(u.pathname==='/api/studio/admin/integrations')return reply({integrations:[
    {name:'google-analytics-id',label:'Google Analytics 測定ID',configured:true,source:'admin',maskedSuffix:'KTEST1',updatedAt:'2026-11-22T00:00:00.000Z'},
    {name:'ga-measurement-api-secret',label:'GA Measurement Protocol APIシークレット',configured:true,source:'admin',maskedSuffix:'CRET',updatedAt:'2026-11-22T00:00:00.000Z'},
    {name:'microsoft-clarity-id',label:'Microsoft Clarity プロジェクトID',configured:true,source:'environment',maskedSuffix:'RITY1',updatedAt:null},
    {name:'meta-pixel-id',label:'Meta ピクセルID',configured:false,source:null,maskedSuffix:null,updatedAt:null},
    {name:'meta-capi-access-token',label:'Meta Conversions API アクセストークン',configured:false,source:null,maskedSuffix:null,updatedAt:null},
    {name:'tiktok-pixel-id',label:'TikTok ピクセルID',configured:false,source:null,maskedSuffix:null,updatedAt:null},
    {name:'tiktok-access-token',label:'TikTok Events API アクセストークン',configured:false,source:null,maskedSuffix:null,updatedAt:null},
    {name:'google-ads-id',label:'Google Ads コンバージョンID (AW-)',configured:true,source:'admin',maskedSuffix:'KADS1',updatedAt:'2026-11-22T00:00:00.000Z'}]});
   if(u.pathname==='/api/studio/admin/settings')return reply({usageRewardPercent:10,admins:[{id:'a1',email:'trk@example.invalid',name:'TRK fixture'}]});
   state.unknown.push(u.pathname);return reply({});
  }
  if(u.origin!==new URL(base).origin)return route.abort();
  return route.continue();
 });
 return{ctx,page,state};
}
const dl=(page)=>page.evaluate(()=>(window.dataLayer??[]).map(a=>Array.from(a)));
const fbq=(page)=>page.evaluate(()=>(window.fbq?.queue??[]).map(a=>Array.from(a)));
const ttq=(page)=>page.evaluate(()=>(window.ttq??[]).filter(a=>Array.isArray(a)));
const scriptCount=(page,marker)=>page.evaluate(m=>document.querySelectorAll(`script[src*="${m}"]`).length,marker);

// Scenario A: fully configured. Signed-out landing first (signed-in visitors are
// redirected off '/'), then sign in as a brand-new user for signup/checkout.
{
 const{ctx,page,state}=await setup('en',1440,{signedIn:false});
 try{
  await page.goto(base+'/?gclid=gclidTRK1&fbclid=fbclidTRK2&ttclid=ttclidTRK3',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.__adsurfGoogleAnalyticsId==='G-TRKTEST1'&&window.__adsurfClarityProjectId==='trkclarity1'&&window.__adsurfMetaPixelId==='1234567890'&&window.__adsurfTiktokPixelId==='TTTRKTEST1');
  assert.equal(await scriptCount(page,'googletagmanager.com/gtag/js?id=G-TRKTEST1'),1,'gtag injected exactly once');
  assert.equal(await scriptCount(page,'clarity.ms/tag/trkclarity1'),1,'clarity injected exactly once');
  assert.equal(await scriptCount(page,'connect.facebook.net'),1,'fbevents injected exactly once');
  assert.equal(await scriptCount(page,'analytics.tiktok.com'),1,'tiktok pixel injected exactly once');
  assert(state.vendor.some(u=>u.includes('id=G-TRKTEST1'))&&state.vendor.some(u=>u.includes('clarity.ms/tag/trkclarity1'))&&state.vendor.some(u=>u.includes('fbevents.js'))&&state.vendor.some(u=>u.includes('sdkid=TTTRKTEST1')),'vendor requests fired');
  let layer=await dl(page);
  assert(layer.some(a=>a[0]==='config'&&a[1]==='G-TRKTEST1'&&a[2]?.send_page_view===false),'gtag config with send_page_view disabled');
  assert(layer.some(a=>a[0]==='config'&&a[1]==='AW-TRKADS1'),'Google Ads AW- tag configured on same gtag');
  assert(layer.filter(a=>a[0]==='event'&&a[1]==='page_view'&&a[2]?.page_path==='/').length===1,'one page_view for /');
  // SPA navigation fires a page_view for the new path, without re-firing for /.
  await page.locator('a[href="/legal/terms"]').first().click();
  await page.waitForFunction(()=>(window.dataLayer??[]).some(a=>a[0]==='event'&&a[1]==='page_view'&&a[2]?.page_path==='/legal/terms'));
  layer=await dl(page);
  assert.equal(layer.filter(a=>a[0]==='event'&&a[1]==='page_view'&&a[2]?.page_path==='/').length,1,'no duplicate page_view for /');
  assert.equal(layer.filter(a=>a[0]==='event'&&a[1]==='sign_up').length,0,'no sign_up while signed out');
  // Sign in as a brand-new account: sign_up fires exactly once per destination.
  state.signedIn=true;
  await page.goto(base+'/billing',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>(window.dataLayer??[]).some(a=>a[0]==='event'&&a[1]==='sign_up'));
  assert((await fbq(page)).some(a=>a[0]==='track'&&a[1]==='CompleteRegistration'),'Meta CompleteRegistration');
  assert((await ttq(page)).some(a=>a[0]==='track'&&a[1]==='CompleteRegistration'),'TikTok CompleteRegistration');
  assert.equal((await dl(page)).filter(a=>a[0]==='event'&&a[1]==='sign_up').length,1,'sign_up fired exactly once');
  // Checkout start: attribution rides the POST body, begin_checkout fires.
  await page.locator('.pack-card .pack-cta').first().click();
  await page.waitForFunction(()=>(window.dataLayer??[]).some(a=>a[0]==='event'&&a[1]==='begin_checkout'));
  assert.equal(state.checkoutBodies.length,1);
  const body=state.checkoutBodies[0];
  assert.equal(body.item,'pack_small');
  assert.deepEqual(body.attribution,{gclid:'gclidTRK1',fbclid:'fbclidTRK2',ttclid:'ttclidTRK3'},'click IDs attached to checkout POST');
  const layer3=await dl(page);
  assert(layer3.some(a=>a[0]==='event'&&a[1]==='begin_checkout'&&a[2]?.items?.[0]?.item_id==='pack_small'),'GA4 begin_checkout');
  assert((await fbq(page)).some(a=>a[0]==='track'&&a[1]==='InitiateCheckout'&&a[2]?.content_ids?.[0]==='pack_small'),'Meta InitiateCheckout');
  assert((await ttq(page)).some(a=>a[0]==='track'&&a[1]==='InitiateCheckout'&&a[2]?.content_id==='pack_small'),'TikTok InitiateCheckout');
  assert.equal(state.errors.length,0,JSON.stringify(state.errors));
  console.log('A configured-flow pass:',state.vendor.length,'vendor requests,',layer3.length,'dataLayer entries');
 }finally{await ctx.close();}
}
// Scenario B: nothing configured -> fully inert, and checkout carries no attribution.
{
 const{ctx,page,state}=await setup('en',1440,{config:{googleAnalyticsId:null,microsoftClarityId:null,metaPixelId:null,tiktokPixelId:null,googleAdsId:null}});
 try{
  await page.goto(base+'/billing',{waitUntil:'domcontentloaded'});
  await page.locator('.pack-card .pack-cta').first().waitFor();
  await page.waitForTimeout(1200);
  assert.equal(state.vendor.length,0,'zero vendor requests when unconfigured: '+JSON.stringify(state.vendor));
  assert.equal(await page.evaluate(()=>typeof window.dataLayer),'undefined');
  assert.equal(await page.evaluate(()=>document.querySelectorAll('script[src*="googletagmanager"],script[src*="clarity.ms"],script[src*="facebook.net"],script[src*="tiktok.com"]').length),0,'no vendor scripts in DOM');
  await page.locator('.pack-card .pack-cta').first().click();
  await page.waitForFunction(()=>document.querySelector('iframe[title="Stripe local fixture"]')!==null);
  assert.equal(state.checkoutBodies.length,1);
  assert.ok(!('attribution' in state.checkoutBodies[0]),'no attribution key without click IDs');
  assert.equal(state.errors.length,0,JSON.stringify(state.errors));
  console.log('B zero-config inert pass');
 }finally{await ctx.close();}
}
// Scenario C: returning user (account 2 days old) -> no sign_up event.
{
 const{ctx,page,state}=await setup('en',1440,{createdAt:new Date(Date.now()-2*24*60*60*1000).toISOString()});
 try{
  await page.goto(base+'/',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.__adsurfGoogleAnalyticsId==='G-TRKTEST1');
  await page.waitForTimeout(800);
  assert.equal((await dl(page)).filter(a=>a[0]==='event'&&a[1]==='sign_up').length,0,'no sign_up for returning user');
  assert.equal((await fbq(page)).filter(a=>a[0]==='track'&&a[1]==='CompleteRegistration').length,0);
  console.log('C returning-user pass');
 }finally{await ctx.close();}
}
// Screenshots: admin integrations card, JA/EN, desktop/mobile.
for(const lang of ['ja','en'])for(const width of [1440,390]){
 const{ctx,page}=await setup(lang,width);
 try{
  await page.goto(base+'/admin',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:lang==='ja'?'設定':'Settings',exact:true}).click();
  const card=page.locator('section').filter({hasText:lang==='ja'?'広告・アナリティクス連携':'Ads & analytics integrations'}).first();
  await card.waitFor();
  await card.getByText('…KTEST1').waitFor();
  await page.waitForTimeout(300);
  await card.screenshot({path:path.join(out,`admin-integrations-${lang}-${width>700?'desktop':'phone'}.png`)});
  console.log('screenshot admin-integrations',lang,width);
 }finally{await ctx.close();}
}
await browser.close();
console.log('ANALYTICS_UI_FIXTURES_PASS');
