import "./env.js";
import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import Stripe from "stripe";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "node:crypto";
import rawBody from "fastify-raw-body";
import { and, desc, eq, sql } from "drizzle-orm";
import { auth } from "./auth.js";
import { db } from "./db/index.js";
import { projects, assets, notebooks, briefs, shots, generations, creditLedger, jobs, billingSettings, assemblies, onboardingResponses } from "./db/schema.js";

const app = Fastify({ logger: true, bodyLimit: 12 * 1024 * 1024 });
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const bucket = process.env.R2_BUCKET;
const s3 = process.env.R2_ENDPOINT ? new S3Client({ region: "auto", endpoint: process.env.R2_ENDPOINT, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! } }) : null;
const apiOrigin = process.env.WEB_URL ?? "http://localhost:5173";
const costRate={kieCreditUsd:Number(process.env.KIE_CREDIT_USD??0.005),usdToJpy:Number(process.env.USD_TO_JPY_RATE??180),creditYen:Number(process.env.APP_CREDIT_YEN??0.5),margin:Number(process.env.COST_MARGIN_MULTIPLIER??2.5),version:process.env.PRICE_CARD_VERSION??"2026-10-v1"};
const billKieCredits=(n:number)=>Math.ceil(n*costRate.kieCreditUsd*costRate.usdToJpy/costRate.creditYen*costRate.margin);
const kieVideoDuration=(seconds:number)=>seconds<=4?4:seconds<=6?6:seconds<=8?8:10;
function japaneseVideoFailure(message:string){if(/credits insufficient/i.test(message))return "動画生成サービス側の利用残高が不足しています。管理者がKieの利用残高を追加した後、再生成してください。クレジットは返還しました。";if(/duration is not within the range|duration.*allowed options/i.test(message))return "シーンの尺が動画モデルの対応範囲外でした。シーン尺を修正してから再生成してください。クレジットは返還しました。";return "動画生成に失敗しました。クレジットを返還しました。時間をおいて再生成してください。";}
await app.register(cors, { origin: [apiOrigin, "http://localhost:5173"], credentials: true });
await app.register(multipart, { limits: { fileSize: 12 * 1024 * 1024, files: 8 } });
await app.register(rawBody, { field: "rawBody", global: false, runFirst: true });

app.all("/api/auth/*", async (request, reply) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const response = await auth.handler(new Request(url, { method: request.method, headers: new Headers(request.headers as Record<string, string>), body: ["GET", "HEAD"].includes(request.method) ? undefined : JSON.stringify(request.body) }));
  reply.status(response.status);
  response.headers.forEach((v, k) => reply.header(k, v));
  return reply.send(response.body ? await response.text() : null);
});
app.get("/api/health", async () => ({ ok: true, app: "adsurf-api" }));

async function signedIn(req: any, reply: any) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user) { reply.code(401).send({ error: "ログインが必要です" }); return null; }
  return session.user;
}
async function balance(userId: string) {
  const rows = await db.select({ total: sql<number>`coalesce(sum(${creditLedger.amount}), 0)` }).from(creditLedger).where(eq(creditLedger.userId, userId));
  return Number(rows[0]?.total ?? 0);
}
function paymentMethodId(value:any):string|null{return typeof value==="string"?value:value?.id??null}
async function paymentMethodFromInvoice(invoiceId:string){if(!stripe)return null;const payments=await stripe.invoicePayments.list({invoice:invoiceId,limit:10});for(const payment of payments.data){if(payment.status!=="paid")continue;if(payment.payment.type==="payment_intent"&&payment.payment.payment_intent){const intent=typeof payment.payment.payment_intent==="string"?await stripe.paymentIntents.retrieve(payment.payment.payment_intent):payment.payment.payment_intent;const id=paymentMethodId(intent.payment_method);if(id)return id}if(payment.payment.type==="charge"&&payment.payment.charge){const charge=typeof payment.payment.charge==="string"?await stripe.charges.retrieve(payment.payment.charge):payment.payment.charge;const id=paymentMethodId(charge.payment_method);if(id)return id}}return null}
async function subscriptionPaymentMethod(subscription:any){if(!stripe)return null;const current=await stripe.subscriptions.retrieve(subscription.id,{expand:["latest_invoice"]});const invoice=current.latest_invoice;const invoiceId=typeof invoice==="string"?invoice:invoice?.id;if(invoiceId){const paidInvoiceMethod=await paymentMethodFromInvoice(invoiceId);if(paidInvoiceMethod)return paidInvoiceMethod}return paymentMethodId(current.default_payment_method??subscription.default_payment_method)}
async function ensureCustomerDefaultPaymentMethod(customerId:string,paymentMethod:any){if(!stripe)return false;const methodId=paymentMethodId(paymentMethod);if(!methodId)return false;const customer=await stripe.customers.retrieve(customerId);if(customer.deleted)return false;if(paymentMethodId(customer.invoice_settings.default_payment_method)===methodId)return true;await stripe.customers.update(customerId,{invoice_settings:{default_payment_method:methodId}});return true}
async function currentPlanForUser(userId:string,syncCustomerPaymentMethod=false){if(!stripe)return null;const [settings]=await db.select().from(billingSettings).where(eq(billingSettings.userId,userId));if(!settings?.stripeCustomerId)return null;try{const result=await stripe.subscriptions.list({customer:settings.stripeCustomerId,status:"all",limit:20});const candidates=result.data.filter(s=>["active","trialing","past_due"].includes(s.status)).map(subscription=>({subscription,plan:planCatalog.find(p=>p.priceId&&subscription.items.data.some(i=>i.price.id===p.priceId))})).filter(x=>x.plan);candidates.sort((a,b)=>((status:string)=>status==="active"?0:status==="trialing"?1:2)(a.subscription.status)-((status:string)=>status==="active"?0:status==="trialing"?1:2)(b.subscription.status));const match=candidates[0];if(!match?.plan)return null;const subscription=match.subscription as any;const periodEnd=subscription.current_period_end??subscription.items.data[0]?.current_period_end??subscription.cancel_at??null;const cancelAtPeriodEnd=Boolean(subscription.cancel_at_period_end||(subscription.cancel_at&&subscription.cancel_at>Date.now()/1000));let hasPaymentMethod=!!paymentMethodId(subscription.default_payment_method);if(syncCustomerPaymentMethod){try{const customer=await stripe.customers.retrieve(settings.stripeCustomerId);if(!customer.deleted){hasPaymentMethod=!!customer.invoice_settings.default_payment_method;if(!hasPaymentMethod){const methodId=await subscriptionPaymentMethod(subscription);if(methodId)hasPaymentMethod=await ensureCustomerDefaultPaymentMethod(settings.stripeCustomerId,methodId)}}}catch(e){app.log.warn({err:e,userId},"failed to sync subscription payment method to customer")}}return{key:match.plan.key,name:match.plan.name,status:match.subscription.status,statusLabel:cancelAtPeriodEnd?"解約予定":match.subscription.status==="active"?"有効":match.subscription.status==="trialing"?"トライアル中":"お支払い確認中",periodEnd,cancelAtPeriodEnd,hasPaymentMethod,hasAccess:["active","trialing"].includes(match.subscription.status)}}catch(e){app.log.warn({err:e,userId},"failed to read Stripe subscription");return null}}
async function signedInAndSubscribed(req:any,reply:any){const user=await signedIn(req,reply);if(!user)return null;const plan=await currentPlanForUser(user.id);if(!plan?.hasAccess){reply.code(402).send({error:"動画制作を始めるには、月額プランのご契約が必要です。",code:"SUBSCRIPTION_REQUIRED"});return null}return user}

async function autoRecharge(userId:string,settings:any){
  if(!stripe||!settings?.autoReloadEnabled||!settings.stripeCustomerId||!settings.reloadPriceId)return false;
  try{await currentPlanForUser(userId,true);const customer=await stripe.customers.retrieve(settings.stripeCustomerId);if(customer.deleted||!customer.invoice_settings.default_payment_method)return false;const price=await stripe.prices.retrieve(settings.reloadPriceId);const pack=packCatalog.find(p=>p.priceId===price.id);if(!pack||!price.unit_amount)return false;const hour=Math.floor(Date.now()/3600000);await stripe.paymentIntents.create({amount:price.unit_amount,currency:price.currency,customer:settings.stripeCustomerId,payment_method:String(customer.invoice_settings.default_payment_method),confirm:true,off_session:true,metadata:{userId,credits:String(pack.credits),productKey:pack.key,automaticReload:"true"},description:"AdSurf クレジット自動チャージ"},{idempotencyKey:`adsurf-auto-reload:${userId}:${hour}`});return true;}catch(e){app.log.warn({err:e,userId},"automatic credit reload failed");await db.update(billingSettings).set({autoReloadEnabled:false,updatedAt:new Date()}).where(eq(billingSettings.userId,userId));return false;}
}

app.get("/api/me", async (req, reply) => { const u = await signedIn(req, reply); if (!u) return; const [survey]=await db.select().from(onboardingResponses).where(eq(onboardingResponses.userId,u.id));const currentPlan=await currentPlanForUser(u.id);return { user: u, credits: await balance(u.id), onboarding:survey??null, onboardingComplete:!!survey?.completedAt, currentPlan, hasActivePlan:!!currentPlan?.hasAccess }; });
app.put("/api/onboarding",async(req:any,reply)=>{const u=await signedIn(req,reply);if(!u)return;const body=req.body as any;const fields:any={discoverySource:["search","social","youtube","referral","ads","other"],aiVideoExperience:["none","tried","regular","professional"],businessType:["food","beauty","retail","travel","education","other"]};const field=String(body.field??"");const value=String(body.value??"");if(!fields[field]||!fields[field].includes(value))return reply.code(400).send({error:"回答を選択してください"});const [old]=await db.select().from(onboardingResponses).where(eq(onboardingResponses.userId,u.id));const next={discoverySource:old?.discoverySource??null,aiVideoExperience:old?.aiVideoExperience??null,businessType:old?.businessType??null,[field]:value};const complete=!!(next.discoverySource&&next.aiVideoExperience&&next.businessType);const [saved]=await db.insert(onboardingResponses).values({userId:u.id,...next,completedAt:complete?(old?.completedAt??new Date()):null,updatedAt:new Date()}).onConflictDoUpdate({target:onboardingResponses.userId,set:{...next,completedAt:complete?(old?.completedAt??new Date()):null,updatedAt:new Date()}}).returning();return{onboarding:saved,onboardingComplete:complete};});
app.get("/api/projects", async (req, reply) => { const u = await signedInAndSubscribed(req, reply); if (!u) return; return db.select().from(projects).where(eq(projects.userId, u.id)).orderBy(desc(projects.updatedAt)); });
app.post("/api/projects", async (req, reply) => {
  const u = await signedInAndSubscribed(req, reply); if (!u) return;
  const b = req.body as Record<string, any>;
  if (!b.name || !b.style || !b.format || ![15, 30, 45, 60].includes(Number(b.targetDuration))) return reply.code(400).send({ error: "入力内容を確認してください" });
  const [p] = await db.insert(projects).values({ userId: u.id, name: String(b.name).slice(0,120), businessUrl: b.businessUrl || null, mapsUrl: b.mapsUrl || null, productDescription: b.productDescription || null, style: String(b.style), format: String(b.format), targetDuration: Number(b.targetDuration), notes: b.notes || null }).returning();
  await db.insert(notebooks).values({ projectId: p.id });
  return reply.code(201).send(p);
});
app.get("/api/projects/:id", async (req: any, reply) => {
  const u = await signedInAndSubscribed(req, reply); if (!u) return;
  const [p] = await db.select().from(projects).where(and(eq(projects.id, req.params.id),eq(projects.userId,u.id)));
  if (!p) return reply.code(404).send({ error: "プロジェクトが見つかりません" });
  const [notebook] = await db.select().from(notebooks).where(eq(notebooks.projectId,p.id));
  const [brief] = await db.select().from(briefs).where(eq(briefs.projectId,p.id)).orderBy(desc(briefs.version)).limit(1);
  const rawShots = brief ? await db.select().from(shots).where(eq(shots.briefId,brief.id)).orderBy(shots.sequence) : [];
  const clipList = await Promise.all(rawShots.map(async shot=>{const [generation]=shot.activeGenerationId?await db.select().from(generations).where(eq(generations.id,shot.activeGenerationId)).limit(1):await db.select().from(generations).where(eq(generations.shotId,shot.id)).orderBy(desc(generations.createdAt)).limit(1);return{...shot,generation:generation?{id:generation.id,state:generation.state,errorMessage:generation.errorMessage}:null};}));
  const exports = await db.select().from(assemblies).where(eq(assemblies.projectId,p.id)).orderBy(desc(assemblies.createdAt));
  return { project:p, notebook, brief, shots:clipList, assemblies:exports, credits:await balance(u.id) };
});
app.put("/api/projects/:id",async(req:any,reply)=>{const u=await signedInAndSubscribed(req,reply);if(!u)return;const [p]=await db.select().from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id)));if(!p)return reply.code(404).send({error:"プロジェクトが見つかりません"});const b=req.body as any;const [updated]=await db.update(projects).set({name:String(b.name??p.name).slice(0,120),productDescription:b.productDescription??p.productDescription,businessUrl:b.businessUrl??p.businessUrl,mapsUrl:b.mapsUrl??p.mapsUrl,style:b.style??p.style,format:b.format??p.format,targetDuration:[15,30,45,60].includes(Number(b.targetDuration))?Number(b.targetDuration):p.targetDuration,notes:b.notes??p.notes,updatedAt:new Date()}).where(eq(projects.id,p.id)).returning();return updated;});
app.put("/api/projects/:id/shots/:shotId",async(req:any,reply)=>{const u=await signedInAndSubscribed(req,reply);if(!u)return;const [p]=await db.select().from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id)));if(!p)return reply.code(404).send({error:"プロジェクトが見つかりません"});const [s]=await db.select().from(shots).where(and(eq(shots.id,req.params.shotId),eq(shots.projectId,p.id)));if(!s)return reply.code(404).send({error:"シーンが見つかりません"});const b=req.body as any;const [updated]=await db.update(shots).set({prompt:String(b.prompt??s.prompt),updatedAt:new Date()}).where(eq(shots.id,s.id)).returning();return updated;});
app.get("/api/generations/:id/url",async(req:any,reply)=>{const u=await signedInAndSubscribed(req,reply);if(!u)return;const [g]=await db.select().from(generations).where(and(eq(generations.id,req.params.id),eq(generations.userId,u.id)));if(!g?.outputKey||!s3||!bucket)return reply.code(404).send({error:"動画が見つかりません"});return{url:await getSignedUrl(s3,new GetObjectCommand({Bucket:bucket,Key:g.outputKey}),{expiresIn:600})};});
app.get("/api/assemblies/:id/url",async(req:any,reply)=>{const u=await signedInAndSubscribed(req,reply);if(!u)return;const {assemblies}=await import("./db/schema.js");const [a]=await db.select().from(assemblies).where(and(eq(assemblies.id,req.params.id),eq(assemblies.userId,u.id)));if(!a?.outputKey||!s3||!bucket)return reply.code(404).send({error:"完成動画が見つかりません"});return{url:await getSignedUrl(s3,new GetObjectCommand({Bucket:bucket,Key:a.outputKey}),{expiresIn:600})};});
app.post("/api/projects/:id/assets", async (req: any, reply) => {
  const u = await signedInAndSubscribed(req, reply); if (!u) return;
  if (!s3 || !bucket) return reply.code(503).send({ error:"ファイル保存が未設定です" });
  const [p] = await db.select().from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id)));
  if (!p) return reply.code(404).send({error:"プロジェクトが見つかりません"});
  const part = await req.file(); if (!part) return reply.code(400).send({error:"ファイルを選択してください"});
  if(!part.mimetype.startsWith("image/"))return reply.code(415).send({error:"画像ファイルを選択してください"});
  const data = await part.toBuffer(); const key = `users/${u.id}/${p.id}/${randomUUID()}`;
  await s3.send(new PutObjectCommand({ Bucket:bucket, Key:key, Body:data, ContentType:part.mimetype }));
  const [asset] = await db.insert(assets).values({ userId:u.id, projectId:p.id, objectKey:key, fileName:part.filename, contentType:part.mimetype, sizeBytes:data.length }).returning();
  return reply.code(201).send(asset);
});
app.get("/api/assets/:id/url", async (req:any, reply) => {
  const u=await signedInAndSubscribed(req,reply); if(!u)return;
  const [a]=await db.select().from(assets).where(and(eq(assets.id,req.params.id),eq(assets.userId,u.id)));
  if(!a||!s3||!bucket)return reply.code(404).send({error:"ファイルが見つかりません"});
  return {url:await getSignedUrl(s3,new GetObjectCommand({Bucket:bucket,Key:a.objectKey}),{expiresIn:600})};
});

// Meeting jobs are durable. The worker owns orchestration and writes a versioned notebook and shot plan.
app.post("/api/projects/:id/meeting", async (req:any,reply)=>{
  const u=await signedInAndSubscribed(req,reply);if(!u)return;
  const [p]=await db.select().from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id)));
  if(!p)return reply.code(404).send({error:"プロジェクトが見つかりません"});
  if(p.status==="planning")return reply.code(409).send({error:"企画ミーティングはすでに進行中です"});
  const current=await balance(u.id);const meetingCost=1000;if(current<meetingCost)return reply.code(402).send({error:"企画ミーティングには1,000クレジットが必要です。プランまたはクレジットパックをご購入ください。",required:meetingCost,balance:current});
  const [j]=await db.insert(jobs).values({projectId:p.id,userId:u.id,type:"meeting",payload:{creditsReserved:meetingCost}}).returning();
  await db.insert(creditLedger).values({userId:u.id,projectId:p.id,amount:-meetingCost,kind:"meeting_reserve",description:"AI企画ミーティング",idempotencyKey:`meeting:${j.id}`});
  await db.update(projects).set({status:"planning",updatedAt:new Date()}).where(eq(projects.id,p.id));
  return reply.code(202).send({job:j});
});
app.get("/api/projects/:id/jobs", async (req:any,reply)=>{const u=await signedInAndSubscribed(req,reply);if(!u)return;return db.select().from(jobs).where(and(eq(jobs.projectId,req.params.id),eq(jobs.userId,u.id))).orderBy(desc(jobs.createdAt));});
app.post("/api/projects/:id/shots/:shotId/generate", async (req:any,reply)=>{
  const u=await signedInAndSubscribed(req,reply);if(!u)return;
  const [owned]=await db.select({id:projects.id}).from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id)));if(!owned)return reply.code(404).send({error:"プロジェクトが見つかりません"});
  const [s]=await db.select().from(shots).where(eq(shots.id,req.params.shotId)); if(!s||s.projectId!==req.params.id)return reply.code(404).send({error:"ショットが見つかりません"});
  if(s.state==="queued"||s.state==="generating")return reply.code(409).send({error:"このシーンはすでに生成中です"});
  if(s.duration>10)return reply.code(400).send({error:"シーンの尺が10秒を超えています。企画を更新してから再生成してください。"});
  const note=String((req.body as any)?.notes??"").slice(0,2000);
  // Provider output uses 4/6/8/10-second choices; only the final user-requested assembly trims to the planned scene duration.
  const reservation=Math.max(100,kieVideoDuration(s.duration)*100);
  const available=await balance(u.id);if(available<reservation){const [settings]=await db.select().from(billingSettings).where(eq(billingSettings.userId,u.id));const reloaded=available<(settings?.reloadThreshold??0)?await autoRecharge(u.id,settings):false;return reply.code(402).send({error:reloaded?"クレジットを自動チャージしています。決済が反映された後、もう一度お試しください。":"クレジットが不足しています。クレジットを追加してから再生成してください。",required:reservation,balance:available,autoReloadStarted:reloaded});}
  const genId=randomUUID();
  const [g]=await db.insert(generations).values({id:genId,projectId:s.projectId,shotId:s.id,userId:u.id,model:process.env.KIE_VIDEO_MODEL??"gemini-omni-video",prompt:note?`${s.prompt}\n\n今回の変更指示（このショットのみ）：${note}`:s.prompt,editNote:note||null,creditsReserved:reservation,priceCardVersion:costRate.version}).returning();
  await db.insert(creditLedger).values({userId:u.id,projectId:s.projectId,generationId:g.id,amount:-reservation,kind:"generation_reserve",description:"動画生成の仮引当",idempotencyKey:`reserve:${g.id}`});
  await db.insert(jobs).values({projectId:s.projectId,userId:u.id,type:"video",payload:{generationId:g.id}});
  await db.update(shots).set({state:"queued",updatedAt:new Date()}).where(eq(shots.id,s.id));
  return reply.code(202).send({generation:g});
});
app.post("/api/projects/:id/assemble",async(req:any,reply)=>{
  const u=await signedInAndSubscribed(req,reply);if(!u)return;
  const [p]=await db.select().from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id)));
  if(!p)return reply.code(404).send({error:"プロジェクトが見つかりません"});
  const list=await db.select().from(shots).where(eq(shots.projectId,p.id));if(!list.length||list.some(s=>s.state!=="complete"))return reply.code(409).send({error:"最終動画を作る前に、すべてのシーン動画を完成させてください"});
  const [a]=await db.insert(assemblies).values({projectId:p.id,userId:u.id,state:"queued"}).returning();
  const [j]=await db.insert(jobs).values({projectId:p.id,userId:u.id,type:"assemble",payload:{explicitDownloadRequest:true,assemblyId:a.id}}).returning();
  return reply.code(202).send({job:j});
});

const planCatalog=[{key:"starter",name:"Starter",price:2980,credits:4000,priceId:process.env.STRIPE_PRICE_STARTER_MONTHLY},{key:"growth",name:"Growth",price:7980,credits:12000,priceId:process.env.STRIPE_PRICE_GROWTH_MONTHLY},{key:"studio",name:"Studio",price:19800,credits:32000,priceId:process.env.STRIPE_PRICE_STUDIO_MONTHLY}];
const packCatalog=[{key:"credits_2000",price:1000,credits:2000,priceId:process.env.STRIPE_PRICE_CREDITS_2000},{key:"credits_6000",price:3000,credits:6000,priceId:process.env.STRIPE_PRICE_CREDITS_6000},{key:"credits_20000",price:10000,credits:20000,priceId:process.env.STRIPE_PRICE_CREDITS_20000}];
app.get("/api/billing/plans", async(req:any,reply)=>{const u=await signedIn(req,reply);if(!u)return;const [settings]=await db.select().from(billingSettings).where(eq(billingSettings.userId,u.id));const currentPlan=await currentPlanForUser(u.id,true);const hasPaymentMethod=!!currentPlan?.hasPaymentMethod;return{currency:"jpy",balance:await balance(u.id),currentPlan,plans:planCatalog.map(({priceId,...p})=>({...p,available:!!priceId})),packs:packCatalog.map(({priceId,...p})=>({...p,available:!!priceId})),settings:{autoReloadEnabled:settings?.autoReloadEnabled??false,reloadThreshold:settings?.reloadThreshold??500,hasPaymentMethod}};});
app.post("/api/billing/checkout",async(req:any,reply)=>{
  const u=await signedIn(req,reply);if(!u)return;
  if(!stripe)return reply.code(503).send({error:"決済設定がありません"});
  const body=req.body as any;const plan=planCatalog.find(x=>x.key===body.key);const pack=packCatalog.find(x=>x.key===body.key);const item=plan??pack;if(pack&&!(await currentPlanForUser(u.id,true))?.hasAccess)return reply.code(402).send({error:"クレジットパックの購入には月額プランの契約が必要です。",code:"SUBSCRIPTION_REQUIRED"});if(!item?.priceId)return reply.code(400).send({error:"この商品はまだ決済準備中です"});
  const [settings]=await db.select().from(billingSettings).where(eq(billingSettings.userId,u.id));let customerId=settings?.stripeCustomerId;
  if(!customerId){const customer=await stripe.customers.create({email:u.email,name:u.name,metadata:{userId:u.id}});customerId=customer.id;await db.insert(billingSettings).values({userId:u.id,stripeCustomerId:customerId}).onConflictDoUpdate({target:billingSettings.userId,set:{stripeCustomerId:customerId,updatedAt:new Date()}});}
  const shared={customer:customerId,locale:"ja" as const,line_items:[{price:item.priceId,quantity:1}],success_url:`${apiOrigin}/billing?success=1`,cancel_url:`${apiOrigin}/billing?cancel=1`,client_reference_id:u.id,metadata:{userId:u.id,credits:String(item.credits),productKey:item.key}};const session=plan?await stripe.checkout.sessions.create({...shared,mode:"subscription",subscription_data:{metadata:{userId:u.id}}}):await stripe.checkout.sessions.create({...shared,mode:"payment",payment_intent_data:{metadata:{userId:u.id,credits:String(item.credits),productKey:item.key}}});
  return {url:session.url};
});
app.post("/api/billing/payment-method",async(req:any,reply)=>{const u=await signedIn(req,reply);if(!u)return;if(!(await currentPlanForUser(u.id))?.hasAccess)return reply.code(402).send({error:"お支払い方法の登録は月額プランの契約後にご利用いただけます。"});if(!stripe)return reply.code(503).send({error:"決済設定がありません"});let [settings]=await db.select().from(billingSettings).where(eq(billingSettings.userId,u.id));if(!settings?.stripeCustomerId){const c=await stripe.customers.create({email:u.email,name:u.name,metadata:{userId:u.id}});[settings]=await db.insert(billingSettings).values({userId:u.id,stripeCustomerId:c.id}).onConflictDoUpdate({target:billingSettings.userId,set:{stripeCustomerId:c.id,updatedAt:new Date()}}).returning();}try{const params={mode:"setup" as const,currency:"jpy" as const,locale:"ja" as const,customer:settings.stripeCustomerId!,success_url:`${apiOrigin}/billing?card=ready`,cancel_url:`${apiOrigin}/billing`,client_reference_id:u.id,metadata:{userId:u.id},managed_payments:{enabled:false}};const s=await stripe.checkout.sessions.create(params as Stripe.Checkout.SessionCreateParams);return{url:s.url};}catch(e:any){app.log.error({err:e,userId:u.id},"failed to create payment method setup session");return reply.code(502).send({error:"Stripeでカード登録ページを開けませんでした。時間をおいてもう一度お試しください。"});}});
app.put("/api/billing/auto-reload",async(req:any,reply)=>{const u=await signedIn(req,reply);if(!u)return;if(!(await currentPlanForUser(u.id,true))?.hasAccess)return reply.code(402).send({error:"自動チャージは月額プランの契約後にご利用いただけます。"});if(!stripe)return reply.code(503).send({error:"決済設定がありません"});const b=req.body as any;const enabled=Boolean(b.enabled);const threshold=Math.max(0,Math.min(Number(b.threshold)||5000,100000));const pack=packCatalog.find(x=>x.key===b.packKey)??packCatalog[0];const [settings]=await db.select().from(billingSettings).where(eq(billingSettings.userId,u.id));if(enabled){if(!settings?.stripeCustomerId)return reply.code(409).send({error:"自動チャージの前に、お支払い方法を登録してください"});const customer=await stripe.customers.retrieve(settings.stripeCustomerId);const defaultPm=customer.deleted?null:customer.invoice_settings.default_payment_method;if(!defaultPm)return reply.code(409).send({error:"自動チャージの前に、Stripeでお支払い方法を登録してください"});if(!pack.priceId)return reply.code(503).send({error:"クレジットパックがまだ決済準備中です"});}await db.insert(billingSettings).values({userId:u.id,autoReloadEnabled:enabled,reloadThreshold:threshold,reloadPriceId:pack.priceId??null}).onConflictDoUpdate({target:billingSettings.userId,set:{autoReloadEnabled:enabled,reloadThreshold:threshold,reloadPriceId:pack.priceId??null,updatedAt:new Date()}});return{enabled,threshold,packKey:pack.key};});
app.post("/api/billing/portal",async(req:any,reply)=>{const u=await signedIn(req,reply);if(!u)return;if(!stripe)return reply.code(503).send({error:"決済設定がありません"});const [settings]=await db.select().from(billingSettings).where(eq(billingSettings.userId,u.id));if(!settings?.stripeCustomerId)return reply.code(404).send({error:"契約情報がありません"});const s=await stripe.billingPortal.sessions.create({customer:settings.stripeCustomerId,return_url:`${apiOrigin}/billing`,locale:"ja"});return{url:s.url};});
app.post("/api/billing/webhook",{config:{rawBody:true}},async(req:any,reply)=>{
  if(!stripe||!process.env.STRIPE_WEBHOOK_SECRET)return reply.code(503).send();
  const signature=req.headers["stripe-signature"];
  try {
    const event=stripe.webhooks.constructEvent((req as any).rawBody,signature,process.env.STRIPE_WEBHOOK_SECRET);
    if(event.type==="checkout.session.completed"){
      const session=event.data.object as Stripe.Checkout.Session;
      const uid=session.metadata?.userId??session.client_reference_id;
      if(uid&&session.mode==="setup"&&session.setup_intent&&session.customer){
        const si=await stripe.setupIntents.retrieve(String(session.setup_intent));
        if(si.payment_method){
          await stripe.customers.update(String(session.customer),{invoice_settings:{default_payment_method:String(si.payment_method)}});
          await db.insert(billingSettings).values({userId:uid,stripeCustomerId:String(session.customer)}).onConflictDoUpdate({target:billingSettings.userId,set:{stripeCustomerId:String(session.customer),updatedAt:new Date()}});
        }
      }
      if(session.mode==="subscription"&&session.subscription&&session.customer){
        try { const methodId=await subscriptionPaymentMethod({id:String(session.subscription)});if(methodId)await ensureCustomerDefaultPaymentMethod(String(session.customer),methodId); }
        catch(e){app.log.warn({err:e,sessionId:session.id},"failed to copy subscription card to customer");}
      }
    }
    if(event.type==="invoice.paid"){
      const invoice=event.data.object as Stripe.Invoice;
      const subRef=(invoice as any).subscription??(invoice as any).parent?.subscription_details?.subscription;
      const subscriptionId=typeof subRef==="string"?subRef:subRef?.id??null;
      if(subscriptionId){
        const sub=await stripe.subscriptions.retrieve(subscriptionId);
        const invoiceCustomer=typeof invoice.customer==="string"?invoice.customer:invoice.customer?.id;
        if(invoiceCustomer){
          try { const methodId=await paymentMethodFromInvoice(String(invoice.id))??paymentMethodId(sub.default_payment_method);if(methodId)await ensureCustomerDefaultPaymentMethod(invoiceCustomer,methodId); }
          catch(e){app.log.warn({err:e,invoiceId:invoice.id},"failed to copy subscription card to customer");}
        }
        const uid=sub.metadata.userId;const price=sub.items.data[0]?.price.id;const plan=planCatalog.find(x=>x.priceId===price);
        if(uid&&plan)await db.insert(creditLedger).values({userId:uid,amount:plan.credits,kind:"monthly_grant",description:`${plan.name} 月間クレジット`,idempotencyKey:`invoice:${invoice.id}`}).onConflictDoNothing();
      }
    }
    if(event.type==="payment_intent.succeeded"){
      const pi=event.data.object as Stripe.PaymentIntent;const uid=pi.metadata.userId;const amount=Number(pi.metadata.credits??0);
      if(uid&&amount>0)await db.insert(creditLedger).values({userId:uid,amount,kind:pi.metadata.automaticReload==="true"?"auto_reload":"purchase",description:pi.metadata.automaticReload==="true"?"クレジット自動チャージ":"クレジットパック購入",idempotencyKey:`payment-intent:${pi.id}`}).onConflictDoNothing();
    }
    if(event.type==="invoice.payment_failed"){
      const invoice=event.data.object as Stripe.Invoice;const cust=typeof invoice.customer==="string"?invoice.customer:null;
      if(cust){const [settings]=await db.select().from(billingSettings).where(eq(billingSettings.stripeCustomerId,cust));if(settings)await db.update(billingSettings).set({autoReloadEnabled:false,updatedAt:new Date()}).where(eq(billingSettings.userId,settings.userId));}
    }
    return{received:true};
  } catch(e:any) { app.log.error({err:e},"stripe webhook failed");return reply.code(400).send({error:"Webhook署名を確認できません"}); }
});

app.post("/api/kie/video-callback",async(req:any,reply)=>{
  const body=req.body as any; const taskId=body?.data?.taskId??body?.taskId; if(!taskId)return reply.code(400).send({ok:false});
  const [g]=await db.select().from(generations).where(eq(generations.providerTaskId,String(taskId))); if(!g)return {ok:true};
  if(body?.data?.state==="fail"||body?.data?.failCode){await db.update(generations).set({state:"failed",errorMessage:japaneseVideoFailure(String(body.data.failMsg??"")),updatedAt:new Date()}).where(eq(generations.id,g.id));await db.update(shots).set({state:"failed",updatedAt:new Date()}).where(eq(shots.id,g.shotId));await db.insert(creditLedger).values({userId:g.userId,projectId:g.projectId,generationId:g.id,amount:g.creditsReserved,kind:"generation_refund",description:"失敗した動画生成のクレジット返還",idempotencyKey:`refund:${g.id}`}).onConflictDoNothing();return{ok:true};}
  const result=body?.data?.resultJson?JSON.parse(body.data.resultJson):body?.data;
  const outputUrl=result?.resultUrls?.[0]??result?.videoUrl??result?.url;
  if(outputUrl&&s3&&bucket){try{const res=await fetch(outputUrl);if(!res.ok)throw new Error("出力動画を取得できません");const bytes=Buffer.from(await res.arrayBuffer());const key=`generated/${g.userId}/${g.projectId}/${g.id}.mp4`;await s3.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:bytes,ContentType:"video/mp4"}));const providerCredits=Number(body?.data?.creditsConsumed??0);const providerUsd=providerCredits*costRate.kieCreditUsd;await db.update(generations).set({state:"complete",outputKey:key,providerCostUsd:String(providerUsd),priceCardVersion:costRate.version,updatedAt:new Date()}).where(eq(generations.id,g.id));await db.insert(creditLedger).values({userId:g.userId,projectId:g.projectId,generationId:g.id,amount:g.creditsReserved-billKieCredits(providerCredits),kind:"generation_settlement",description:`動画生成の実費精算（Kie ${providerCredits.toFixed(2)} credits）`,idempotencyKey:`settle:${g.id}`}).onConflictDoNothing();await db.update(shots).set({state:"complete",activeGenerationId:g.id,updatedAt:new Date()}).where(eq(shots.id,g.shotId));}catch(e:any){app.log.error(e);await db.update(generations).set({state:"failed",errorMessage:"生成動画を保存できませんでした",updatedAt:new Date()}).where(eq(generations.id,g.id));await db.insert(creditLedger).values({userId:g.userId,projectId:g.projectId,generationId:g.id,amount:g.creditsReserved,kind:"generation_refund",description:"保存できなかった動画生成のクレジット返還",idempotencyKey:`refund:${g.id}`}).onConflictDoNothing();}}
  else if(body?.code&&body.code!==200){await db.update(generations).set({state:"failed",errorMessage:"動画生成に失敗しました",updatedAt:new Date()}).where(eq(generations.id,g.id));}
  return {ok:true};
});

const port=Number(process.env.PORT??process.env.API_PORT??3100);
await app.listen({port,host:"0.0.0.0"});
