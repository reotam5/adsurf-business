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
 const ctx=await browser.newContext({viewport:{width,height:900},locale:lang==='ja'?'ja-JP':'en-US',...(record?{recordVideo:{dir:out,size:{width,height:900}}}:{})});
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
const lang=process.env.SLC_CAPTURE_LANG??'en',width=Number(process.env.SLC_CAPTURE_WIDTH??390),size=width>700?'desktop':'phone';
const {ctx,page,state}=await setup(lang,width,true);
await ctx.addInitScript(()=>{addEventListener('DOMContentLoaded',()=>{const e=document.createElement('div');e.id='slc-evidence-caption';e.style.cssText='all:initial;position:fixed;top:0;left:0;right:0;z-index:999999;background:#101010;color:#fff;font:12px/1.4 monospace;padding:8px 12px;box-sizing:border-box;pointer-events:none';e.textContent='Verification fixture. No live prices or charges.';document.body.appendChild(e);});});
async function scene(label,ms=1500){await page.evaluate(label=>{document.getElementById('slc-evidence-caption').textContent='Local UI fixture | '+label+' | No live prices or charges';},`${lang.toUpperCase()} ${size}: ${label}`);await page.screenshot({path:path.join(out,`frame-${lang}-${size}-${label.replaceAll(/[^a-z0-9]+/gi,'-')}.png`),fullPage:false});await page.waitForTimeout(ms);}
async function releaseOffers(){for(let i=0;i<100&&!state.pendingOffers.length;i++)await page.waitForTimeout(10);assert(state.pendingOffers.length);for(const route of state.pendingOffers.splice(0))await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(offers)});}
try{
 state.offerMode='loading';await page.goto(base+'/#pricing',{waitUntil:'domcontentloaded'});let area=page.locator('.land-offer-slots');await area.getByText(/Loading current|読み込み中/).waitFor();await area.locator('.land-offer-row').first().scrollIntoViewIfNeeded();await scene('Pricing loading');
 await releaseOffers();await area.getByText(/US\$27\b/).waitFor();await scene('Published pricing',2100);await area.locator('.land-offer-row').last().scrollIntoViewIfNeeded();await scene('Published pricing continued',1600);
 state.offerMode='error';await page.reload({waitUntil:'domcontentloaded'});await area.getByText(/could not be verified|確認できません/).waitFor();await area.locator('.land-offer-row').first().scrollIntoViewIfNeeded();await scene('Pricing error and retry');state.offerMode='ready';await area.getByRole('button').click();await area.getByText(/US\$27\b/).waitFor();await scene('Pricing retry recovered',1000);
 state.offerMode='loading';await page.goto(base+'/legal/tokusho',{waitUntil:'domcontentloaded'});area=page.locator('.legal-public-prices');await area.getByText(/Loading current|読み込み中/).waitFor();await area.scrollIntoViewIfNeeded();await scene('Tokusho loading');await releaseOffers();await area.getByText(/US\$27\b/).waitFor();await scene('Tokusho published plans and packs',2500);
 await page.goto(base+'/legal/terms',{waitUntil:'domcontentloaded'});const refund=page.locator('p').filter({hasText:lang==='ja'?'サブスクリプションの返金申請':'Subscription refund requests'});await refund.waitFor();await refund.scrollIntoViewIfNeeded();await scene('Simple refund wording',2000);
 state.signedIn=true;await page.goto(base+'/billing',{waitUntil:'domcontentloaded'});await page.locator('.pack-card .pack-cta').first().click();const dialog=page.getByRole('dialog');await dialog.getByRole('status').waitFor();await scene('Checkout loading',2200);await page.waitForFunction(()=>typeof window.__slcStripeRelease==='function');await page.evaluate(()=>window.__slcStripeRelease());await dialog.getByRole('status').waitFor({state:'detached'});await scene('Checkout iframe ready',1800);await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
 await page.evaluate(()=>{window.__slcStripeError=true});await page.locator('.pack-card .pack-cta').first().click();await dialog.getByRole('alert').waitFor();await scene('Checkout error and retry',1800);await page.evaluate(()=>{window.__slcStripeError=false;window.__slcStripeRelease=null});await dialog.getByRole('alert').getByRole('button').click();await dialog.getByRole('status').waitFor();await scene('Checkout retry loading',1400);await page.waitForFunction(()=>typeof window.__slcStripeRelease==='function');await page.evaluate(()=>window.__slcStripeRelease());await dialog.getByRole('status').waitFor({state:'detached'});await scene('Checkout retry ready',1400);await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});assert.equal(state.errors.length,0,JSON.stringify(state.errors));assert.equal(state.unknown.length,0,JSON.stringify(state.unknown));console.log(JSON.stringify({lang,width,candidate:'2b1326717a8b786f230720052f8d2f419e08607f',ok:true}));
}finally{const video=page.video();await ctx.close();if(video)await video.saveAs(path.join(out,`flow-${lang}-${size}.webm`));await browser.close();}
