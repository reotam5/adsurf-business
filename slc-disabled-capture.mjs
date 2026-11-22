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
try{for(const lang of ['ja','en'])for(const width of [1440,375]){
 const {ctx,page,state}=await setup(lang,width);state.offerMode='loading';state.offers={...offers,plans:offers.plans.map(p=>({...p,monthlyChargeMinor:p.monthlyChargeMinor+99,annualChargeMinor:p.annualChargeMinor+99,annualMonthlyEquivalentMinor:Math.round((p.annualChargeMinor+99)/12),monthlyAvailable:false,annualAvailable:false}))};
 await page.goto(base);const area=page.locator('.land-offer-slots');await area.getByText(/Loading current|読み込み中/).waitFor();await page.evaluate(()=>document.fonts.ready);const before=await area.boundingBox();await capture(page,`disabled-loading-pricing-${lang}-${width}`,page.locator('#pricing'));
 for(let i=0;i<100&&!state.pendingOffers.length;i++)await page.waitForTimeout(10);assert(state.pendingOffers.length);for(const route of state.pendingOffers.splice(0))await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(state.offers)});await area.getByText(/US\$27\b/).waitFor();await page.evaluate(()=>document.fonts.ready);const after=await area.boundingBox();assert(Math.abs(before.height-after.height)<=1);await capture(page,`disabled-pricing-${lang}-${width}`,page.locator('#pricing'));console.log(JSON.stringify({lang,width,before:before.height,after:after.height}));await ctx.close();
}}finally{await browser.close();}
