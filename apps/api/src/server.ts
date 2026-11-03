import "./env.js";
import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import Stripe from "stripe";
import { makeSignature } from "better-auth/crypto";
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import rawBody from "fastify-raw-body";
import sharp from "sharp";
import { load } from "cheerio";
import { chromium } from "playwright-core";
import { extractFromHtml } from "@extractus/article-extractor";
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, max, or, sql } from "drizzle-orm";
import { auth } from "./auth.js";
import { db } from "./db/index.js";
import { users, sessions, projects, assets, notebooks, briefs, shots, generations, creditLedger, jobs, billingSettings, assemblies, onboardingResponses } from "./db/schema.js";
import { deleteManagedSecret, getManagedSecret, getManagedSecretStatus, isManagedSecretName, managedSecretDefinitions, saveManagedSecret } from "./admin-secrets.js";
import { getAvailableCreditBalance, reserveCredits, settleReservedCredits } from "./credit-reservations.js";
import { registerChatRoutes } from "./chat.js";

const app = Fastify({ logger: true, bodyLimit: 12 * 1024 * 1024 });
const activeChatRequests = new Set<string>();
const reconcilingChatRequests = new Set<string>();
const isDevEnvironment = process.env.NODE_ENV === "development";
const managedStripeKey = await getManagedSecret("stripe-live-secret-key").catch(() => null);
// Hard guard: dev/staging must never initialize the live Stripe client, even if live keys are present.
const configuredStripeKey = isDevEnvironment
  ? undefined
  : managedStripeKey?.startsWith("sk_live_") || managedStripeKey?.startsWith("rk_live_")
    ? managedStripeKey
    : process.env.STRIPE_SECRET_KEY;
let stripe: Stripe | null = configuredStripeKey ? new Stripe(configuredStripeKey) : null;
type StripeMode = "live" | "test";
type StripeCatalogItem = { key: string; name: string; price: number; credits: number; priceId?: string };
const testStripeClients = new Map<string, Stripe>();
async function stripeForMode(mode: StripeMode): Promise<Stripe | null> {
  if (mode === "live") return stripe;
  const key = await getManagedSecret("stripe-test-secret-key");
  if (!key || (!key.startsWith("sk_test_") && !key.startsWith("rk_test_"))) return null;
  let client = testStripeClients.get(key);
  if (!client) { client = new Stripe(key); testStripeClients.set(key, client); }
  return client;
}
async function stripeModeForUser(userId: string): Promise<StripeMode> {
  // Hard guard: dev/staging always uses Stripe test mode, regardless of stored settings.
  if (isDevEnvironment) return "test";
  const [settings] = await db.select({ stripeMode: billingSettings.stripeMode }).from(billingSettings).where(eq(billingSettings.userId, userId));
  return settings?.stripeMode === "test" ? "test" : "live";
}
function stripeCustomerIdForMode(settings: any, mode: StripeMode) {
  return mode === "test" ? settings?.stripeTestCustomerId ?? null : settings?.stripeCustomerId ?? null;
}
const bucket = process.env.R2_BUCKET;
const s3 = process.env.R2_ENDPOINT ? new S3Client({ region: "auto", endpoint: process.env.R2_ENDPOINT, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! } }) : null;
const apiOrigin = process.env.WEB_URL ?? "http://localhost:5173";
const costRate={kieCreditUsd:Number(process.env.KIE_CREDIT_USD??0.005),usdToJpy:Number(process.env.USD_TO_JPY_RATE??180),creditYen:Number(process.env.APP_CREDIT_YEN??0.5),margin:Number(process.env.COST_MARGIN_MULTIPLIER??2.5),version:process.env.PRICE_CARD_VERSION??"2026-10-v1"};
const billKieCredits=(n:number)=>Math.ceil(n*costRate.kieCreditUsd*costRate.usdToJpy/costRate.creditYen*costRate.margin-1e-9);
const configuredVideoModel=()=>String(process.env.KIE_VIDEO_MODEL??"bytedance/seedance-2-5")==="bytedance/seedance-2-mini"?"bytedance/seedance-2-5":String(process.env.KIE_VIDEO_MODEL??"bytedance/seedance-2-5");
const generationEstimate=(duration:number,resolution="480p")=>{const model=configuredVideoModel();const seedanceRate=resolution==="1080p"?158:resolution==="720p"?63:28;const providerCreditsPerSecond=model==="grok-imagine-video-1-5-preview"?2.4:model==="vidu-q4/reference-to-video"?15.2:model==="wan/2-7-r2v"?16:model==="kling-3.0-omni/reference-to-video"?18:model==="wan/3-0-video"?8:model==="kling-4.0/reference-to-video"?28.5:model==="bytedance/seedance-2-5"?seedanceRate:41;return billKieCredits(providerCreditsPerSecond*duration);};
function japaneseVideoFailure(message:string){if(/prompt cannot exceed 3072 characters|prompt.{0,20}(too long|exceed|length)/i.test(message))return "動画モデルの文字数上限を超えました。企画を短くして再生成してください。クレジットは返還しました。";if(/credits insufficient/i.test(message))return "動画生成サービス側の利用残高が不足しています。管理者がKieの利用残高を追加した後、再生成してください。クレジットは返還しました。";if(/duration is not within the range|duration.*allowed options/i.test(message))return "動画の尺がモデルの対応範囲外でした。尺を修正してから再生成してください。クレジットは返還しました。";return "動画生成に失敗しました。クレジットを返還しました。時間をおいて再生成してください。";}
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

// Local review shortcut for projects copied into the development database.
// It is deliberately unavailable outside development and to non-loopback clients.
app.get("/api/dev/open-project/:id", async (request: any, reply) => {
  const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.ip);
  if (process.env.NODE_ENV !== "development" || !loopback) return reply.code(404).send({ error: "Not Found" });
  const [project] = await db.select({ id: projects.id, userId: projects.userId }).from(projects).where(eq(projects.id, request.params.id));
  if (!project) return reply.code(404).send({ error: "プロジェクトが見つかりません" });

  const context = await auth.$context;
  const session = await context.internalAdapter.createSession(project.userId);
  const cookie = context.authCookies.sessionToken;
  const signedToken = `${session.token}.${await makeSignature(session.token, context.secret)}`;
  const attributes = [
    "Path=/",
    "HttpOnly",
    `SameSite=${cookie.attributes.sameSite ?? "Lax"}`,
    `Max-Age=${Math.max(0, Math.floor((session.expiresAt.getTime() - Date.now()) / 1000))}`,
    ...(cookie.attributes.secure ? ["Secure"] : []),
  ];
  reply.header("Set-Cookie", `${cookie.name}=${encodeURIComponent(signedToken)}; ${attributes.join("; ")}`);
  const tab = ["chat", "overview", "video"].includes(String(request.query?.tab)) ? String(request.query.tab) : "chat";
  return reply.redirect(`http://localhost:5173/projects/${project.id}?tab=${tab}`);
});

async function signedIn(req: any, reply: any) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session?.user) { reply.code(401).send({ error: "ログインが必要です" }); return null; }
  return session.user;
}
const adminEmails = new Set((process.env.ADMIN_EMAILS ?? "reotamai5@gmail.com").split(",").map((email) => email.trim().toLowerCase()).filter(Boolean));
function isAdminUser(user: any) { return adminEmails.has(String(user?.email ?? "").trim().toLowerCase()); }
async function signedInAdmin(req: any, reply: any) {
  const user = await signedIn(req, reply);
  if (!user) return null;
  if (!isAdminUser(user)) { reply.code(403).send({ error: "管理者権限がありません" }); return null; }
  return user;
}
async function balance(userId: string) {
  return getAvailableCreditBalance(userId);
}
function paymentMethodId(value:any):string|null{return typeof value==="string"?value:value?.id??null}
async function billingContext(userId:string, settingsOverride?:any){
  let settings=settingsOverride;
  if(!settings){[settings]=await db.select().from(billingSettings).where(eq(billingSettings.userId,userId));}
  const mode:StripeMode=isDevEnvironment?"test":settings?.stripeMode==="test"?"test":"live";
  const client=await stripeForMode(mode);
  if(!client)return null;
  const catalog=await catalogsForMode(mode,client);
  const publishableKey=await getManagedSecret(mode==="test"?"stripe-test-publishable-key":"stripe-publishable-key");
  return{mode,stripe:client,planCatalog:catalog.plans,packCatalog:catalog.packs,publishableKey,settings,customerId:stripeCustomerIdForMode(settings,mode)};
}
async function paymentMethodFromInvoice(invoiceId:string,client:Stripe){const payments=await client.invoicePayments.list({invoice:invoiceId,limit:10});for(const payment of payments.data){if(payment.status!=="paid")continue;if(payment.payment.type==="payment_intent"&&payment.payment.payment_intent){const intent=typeof payment.payment.payment_intent==="string"?await client.paymentIntents.retrieve(payment.payment.payment_intent):payment.payment.payment_intent;const id=paymentMethodId(intent.payment_method);if(id)return id}if(payment.payment.type==="charge"&&payment.payment.charge){const charge=typeof payment.payment.charge==="string"?await client.charges.retrieve(payment.payment.charge):payment.payment.charge;const id=paymentMethodId(charge.payment_method);if(id)return id}}return null}
async function subscriptionPaymentMethod(subscription:any,client:Stripe){const current=await client.subscriptions.retrieve(subscription.id,{expand:["latest_invoice"]});const invoice=current.latest_invoice;const invoiceId=typeof invoice==="string"?invoice:invoice?.id;if(invoiceId){const paidInvoiceMethod=await paymentMethodFromInvoice(invoiceId,client);if(paidInvoiceMethod)return paidInvoiceMethod}return paymentMethodId(current.default_payment_method??subscription.default_payment_method)}
async function cancelLegacyPlanTrials(customerId:string,keepSubscriptionId:string,client:Stripe,plans:StripeCatalogItem[]){const trials=await client.subscriptions.list({customer:customerId,status:"trialing",limit:100});for(const trial of trials.data){if(trial.id===keepSubscriptionId||!trial.items.data.some(item=>plans.some(plan=>plan.priceId===item.price.id)))continue;try{await client.subscriptions.cancel(trial.id)}catch(error){app.log.warn({err:error,customerId,subscriptionId:trial.id},"failed to cancel legacy plan trial after paid subscription")}}}
async function ensureCustomerDefaultPaymentMethod(customerId:string,paymentMethod:any,client:Stripe){const methodId=paymentMethodId(paymentMethod);if(!methodId)return false;const customer=await client.customers.retrieve(customerId);if(customer.deleted)return false;if(paymentMethodId(customer.invoice_settings.default_payment_method)===methodId)return true;await client.customers.update(customerId,{invoice_settings:{default_payment_method:methodId}});return true}
function stripeReferenceId(value:any):string|null{return typeof value==="string"?value:value?.id??null}
async function subscriptionSchedule(subscription:any,client:Stripe){const reference=subscription.schedule;if(!reference)return null;if(typeof reference!=="string")return reference;return client.subscriptionSchedules.retrieve(reference)}
function pendingPlanFromSchedule(schedule:any,periodEnd:number|null,plans:StripeCatalogItem[]){if(!schedule||schedule.status!=="active"||!periodEnd)return null;const phase=(schedule.phases??[]).find((candidate:any)=>Number(candidate.start_date)>=periodEnd-1);if(!phase)return null;const phasePriceIds=(phase.items??[]).map((item:any)=>stripeReferenceId(item.price??item.plan)).filter(Boolean);const plan=plans.find((candidate:any)=>candidate.priceId&&phasePriceIds.includes(candidate.priceId));if(!plan)return null;return{key:plan.key,name:plan.name,monthlyCredits:plan.credits,price:plan.price,effectiveAt:Number(phase.start_date)}}
const CHAT_TRIAL_DURATION_MS=7*24*60*60*1000;
function chatTrialFromStart(startedAt:Date|null|undefined,now=Date.now()){if(!startedAt)return{active:false,startedAt:null,endsAt:null,daysRemaining:0};const start=startedAt.getTime();const end=start+CHAT_TRIAL_DURATION_MS;return{active:now<end,startedAt:new Date(start).toISOString(),endsAt:new Date(end).toISOString(),daysRemaining:Math.max(0,Math.ceil((end-now)/(24*60*60*1000)))}}
async function chatTrialForUser(userId:string){const [survey]=await db.select({completedAt:onboardingResponses.completedAt}).from(onboardingResponses).where(eq(onboardingResponses.userId,userId));return chatTrialFromStart(survey?.completedAt)}
async function currentPlanForUser(userId:string,syncCustomerPaymentMethod=false,includePendingPlan=false){
  const context=await billingContext(userId);
  if(!context||!context.customerId)return null;
  const {stripe:client,planCatalog:plans,settings,customerId}=context;
  try{
    const result=await client.subscriptions.list({customer:customerId,status:"all",limit:20});
    const candidates=result.data.filter(s=>["active","trialing","past_due"].includes(s.status)).map(subscription=>({subscription,plan:plans.find(p=>p.priceId&&subscription.items.data.some(i=>i.price.id===p.priceId))})).filter(x=>x.plan);
    candidates.sort((a,b)=>((status:string)=>status==="active"?0:status==="trialing"?1:2)(a.subscription.status)-((status:string)=>status==="active"?0:status==="trialing"?1:2)(b.subscription.status));
    const match=candidates[0];if(!match?.plan)return null;
    const subscription=match.subscription as any;
    const periodEnd=subscription.current_period_end??subscription.items.data[0]?.current_period_end??subscription.cancel_at??null;
    const cancelAtPeriodEnd=Boolean(subscription.cancel_at_period_end||(subscription.cancel_at&&subscription.cancel_at>Date.now()/1000));
    let hasPaymentMethod=!!paymentMethodId(subscription.default_payment_method);
    if(syncCustomerPaymentMethod){try{const customer=await client.customers.retrieve(customerId);if(!customer.deleted){hasPaymentMethod=!!customer.invoice_settings.default_payment_method;if(!hasPaymentMethod){const methodId=await subscriptionPaymentMethod(subscription,client);if(methodId)hasPaymentMethod=await ensureCustomerDefaultPaymentMethod(customerId,methodId,client)}}}catch(e){app.log.warn({err:e,userId},"failed to sync subscription payment method to customer")}}
    let pendingPlan=null;if(includePendingPlan){try{pendingPlan=pendingPlanFromSchedule(await subscriptionSchedule(subscription,client),periodEnd?Number(periodEnd):null,plans)}catch(e){app.log.warn({err:e,userId},"failed to read scheduled plan change")}}
    const hasAccess=match.subscription.status==="active";
    return{key:match.plan.key,name:match.plan.name,monthlyCredits:match.plan.credits,status:match.subscription.status,statusLabel:cancelAtPeriodEnd?"解約予定":match.subscription.status==="active"?"有効":match.subscription.status==="trialing"?"トライアル中":"お支払い確認中",periodEnd,cancelAtPeriodEnd,hasPaymentMethod,hasAccess,...(includePendingPlan?{pendingPlan}:{})};
  }catch(e){app.log.warn({err:e,userId,mode:context.mode},"failed to read Stripe subscription");return null;}
}
const aiInfluencerIds=["mio","nana","hina","ren","sora","yui","kai","mei"];
function planFeatureLimits(planKey:unknown){const key=String(planKey??"starter");const aiInfluencerCount=key==="starter"?1:key==="growth"?4:aiInfluencerIds.length;return{maxProjects:key==="starter"?3:key==="growth"?30:null,aiInfluencerCount,aiInfluencerIds:aiInfluencerIds.slice(0,aiInfluencerCount),canLandscape:key!=="starter"}}
async function signedInAndSubscribed(req:any,reply:any){const user=await signedIn(req,reply);if(!user)return null;if(process.env.NODE_ENV==="development"){req.adsurfPlanKey="studio";req.adsurfHasPlan=true;return user}const plan=await currentPlanForUser(user.id);req.adsurfPlanKey=plan?.key??"starter";req.adsurfHasPlan=!!plan?.hasAccess;if(!plan?.hasAccess){reply.code(402).send({error:"動画生成には月額プランの登録が必要です。",code:"VIDEO_SUBSCRIPTION_REQUIRED"});return null}return user}
export async function signedInForProjectAccess(req:any,reply:any){const user=await signedIn(req,reply);if(!user)return null;if(process.env.NODE_ENV==="development"||isAdminUser(user)){req.adsurfPlanKey="studio";req.adsurfHasPlan=true;return user}const plan=await currentPlanForUser(user.id);req.adsurfPlanKey=plan?.key??"starter";req.adsurfHasPlan=!!plan?.hasAccess;if(plan?.hasAccess)return user;const trial=await chatTrialForUser(user.id);if(!trial.active){reply.code(402).send({error:"無料お試し期間が終了しました。チャットを続けるには月額プランを選んでください。",code:"CHAT_TRIAL_EXPIRED"});return null}req.adsurfChatTrial=trial;return user}

async function autoRecharge(userId:string,settings:any){
  const context=await billingContext(userId,settings);
  if(!context||!context.customerId||!settings?.autoReloadEnabled||!settings?.autoReloadArmed||!settings.reloadPriceId)return false;
  const {stripe:client,packCatalog:packs,mode,customerId}=context;
  if(mode==="test")return false;
  try{await currentPlanForUser(userId,true);const customer=await client.customers.retrieve(customerId);if(customer.deleted||!customer.invoice_settings.default_payment_method)return false;const price=await client.prices.retrieve(settings.reloadPriceId);const pack=packs.find(p=>p.priceId===price.id);if(!pack||!price.unit_amount)return false;const hour=Math.floor(Date.now()/3600000);await client.paymentIntents.create({amount:price.unit_amount,currency:price.currency,customer:customerId,payment_method:String(customer.invoice_settings.default_payment_method),confirm:true,off_session:true,metadata:{userId,credits:String(pack.credits),productKey:pack.key,automaticReload:"true",stripeMode:mode},description:"AdSurf クレジット自動チャージ"},{idempotencyKey:`adsurf-auto-reload:${userId}:${hour}`});return true;}catch(e){app.log.warn({err:e,userId},"automatic credit reload failed");await db.update(billingSettings).set({autoReloadEnabled:false,updatedAt:new Date()}).where(eq(billingSettings.userId,userId));return false;}
}

export async function reserveUserCredits(input:any){
  const result=await reserveCredits(input);
  const [settings]=await db.select().from(billingSettings).where(eq(billingSettings.userId,input.userId));
  if(!settings?.autoReloadEnabled||!settings?.autoReloadArmed||Number(input.amount??0)<=0)return result;
  const shouldReload=Number(result.balance??0)<Number(settings.reloadThreshold??0);
  if(!shouldReload)return result;
  const autoReloadStarted=await autoRecharge(input.userId,settings);
  return{...result,autoReloadStarted};
}
export function insufficientCreditResponse(result:any){
  return{error:result.autoReloadStarted?"自動チャージを開始しました。決済が反映されたら、もう一度操作してください。":"クレジットが不足しています。パックを追加して操作を続けられます。",code:"INSUFFICIENT_CREDITS",required:Number(result.required??0),balance:Number(result.balance??0),autoReloadStarted:!!result.autoReloadStarted};
}
function billingReturnUrl(returnPath:any,fallbackPath:string,params:Record<string,string>){
  const origin=new URL(apiOrigin).origin;
  let target=new URL(fallbackPath,origin);
  if(typeof returnPath==="string"&&returnPath.startsWith("/")&&!returnPath.startsWith("//")&&!returnPath.includes("\\")&&returnPath.length<=2048){
    try{const candidate=new URL(returnPath,origin);if(candidate.origin===origin)target=candidate;}catch{}
  }
  for(const [key,value] of Object.entries(params))target.searchParams.set(key,value);
  return target.toString();
}

app.get("/api/me", async (req, reply) => { const u = await signedIn(req, reply); if (!u) return; const [survey]=await db.select().from(onboardingResponses).where(eq(onboardingResponses.userId,u.id));const currentPlan=await currentPlanForUser(u.id);const chatTrial=chatTrialFromStart(survey?.completedAt);const isAdmin=isAdminUser(u);const hasActivePlan=process.env.NODE_ENV==="development"||!!currentPlan?.hasAccess;return { user: u, credits: await balance(u.id), onboarding:survey??null, onboardingComplete:!!survey?.completedAt, currentPlan, chatTrial, hasActivePlan, hasProjectAccess:hasActivePlan||chatTrial.active||isAdmin, isAdmin }; });
app.get("/api/analytics-config", async () => {
  const [googleAnalyticsId, microsoftClarityId] = await Promise.all([
    getManagedSecret("google-analytics-id"),
    getManagedSecret("microsoft-clarity-id"),
  ]);
  return {
    googleAnalyticsId: googleAnalyticsId && /^G-[A-Z0-9]{6,16}$/i.test(googleAnalyticsId) ? googleAnalyticsId : null,
    microsoftClarityId: microsoftClarityId && /^[A-Z0-9-]{8,64}$/i.test(microsoftClarityId) ? microsoftClarityId : null,
  };
});
app.get("/api/admin/integrations", async (req, reply) => {
  const user = await signedInAdmin(req, reply); if (!user) return;
  const integrations = await Promise.all((Object.keys(managedSecretDefinitions) as Array<keyof typeof managedSecretDefinitions>).map((name) => getManagedSecretStatus(name)));
  return { integrations };
});
app.get("/api/admin/stripe-mode", async (req, reply) => {
  const user = await signedInAdmin(req, reply); if (!user) return;
  const mode = await stripeModeForUser(user.id);
  const [secretKey, publishableKey, webhookSecret] = await Promise.all([
    getManagedSecret("stripe-test-secret-key"), getManagedSecret("stripe-test-publishable-key"), getManagedSecret("stripe-test-webhook-secret"),
  ]);
  return { mode, testReady: Boolean(secretKey && publishableKey && webhookSecret) };
});
app.put("/api/admin/stripe-mode", async (req: any, reply) => {
  const user = await signedInAdmin(req, reply); if (!user) return;
  const mode: StripeMode = req.body?.mode === "test" ? "test" : req.body?.mode === "live" ? "live" : "" as any;
  if (!mode) return reply.code(400).send({ error: "Stripeの決済モードを選択してください。" });
  if (isDevEnvironment && mode === "live") return reply.code(409).send({ error: "この環境ではStripeライブモードは無効です。テストモードのみ利用できます。" });
  if (mode === "test") {
    const [secretKey, publishableKey, webhookSecret] = await Promise.all([
      getManagedSecret("stripe-test-secret-key"), getManagedSecret("stripe-test-publishable-key"), getManagedSecret("stripe-test-webhook-secret"),
    ]);
    if (!secretKey || !secretKey.startsWith("sk_test_") && !secretKey.startsWith("rk_test_")) return reply.code(409).send({ error: "Stripeテスト用シークレットキーを管理者設定に登録してください。" });
    if (!publishableKey?.startsWith("pk_test_")) return reply.code(409).send({ error: "Stripeテスト用公開可能キーを管理者設定に登録してください。" });
    if (!webhookSecret?.startsWith("whsec_")) return reply.code(409).send({ error: "StripeテストモードのWebhook署名シークレットを管理者設定に登録してください。" });
    const client = await stripeForMode("test");
    if (!client) return reply.code(409).send({ error: "Stripeテスト用シークレットキーを確認できませんでした。" });
    try { await catalogsForMode("test", client); }
    catch (error) { req.log.warn({ err: error }, "failed to prepare Stripe test catalog"); return reply.code(409).send({ error: "Stripeテスト用キーに商品・価格の読み書き権限がありません。キーの権限を確認してください。" }); }
  }
  await db.insert(billingSettings).values({ userId: user.id, stripeMode: mode }).onConflictDoUpdate({ target: billingSettings.userId, set: { stripeMode: mode, updatedAt: new Date() } });
  req.log.info({ mode, userId: user.id }, "admin Stripe checkout mode changed");
  return { mode, testReady: mode === "test" };
});
function adminSafeError(value: unknown) {
  return String(value ?? "").slice(0, 1200)
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/\b(sk|pk|rk)_(live|test)_[A-Za-z0-9_-]{8,}\b/g, "[redacted key]")
    .replace(/((?:api[_-]?key|secret|token|password)\s*[:=]\s*)[^\s,;]+/gi, "$1[redacted]");
}
app.get("/api/admin/accounts", async (req: any, reply) => {
  const admin = await signedInAdmin(req, reply); if (!admin) return;
  const page = Math.max(1, Math.min(100000, Math.floor(Number(req.query?.page) || 1)));
  const pageSize = Math.max(5, Math.min(50, Math.floor(Number(req.query?.pageSize) || 20)));
  const search = String(req.query?.search ?? "").trim().slice(0, 120);
  const where = search ? or(ilike(users.name, `%${search}%`), ilike(users.email, `%${search}%`)) : undefined;
  const [totalRow] = await db.select({ total: count() }).from(users).where(where);
  const accountRows = await db.select({ id: users.id, name: users.name, email: users.email, createdAt: users.createdAt })
    .from(users).where(where).orderBy(desc(users.createdAt)).limit(pageSize).offset((page - 1) * pageSize);
  const ids = accountRows.map((account) => account.id);
  if (!ids.length) return { accounts: [], page, pageSize, total: Number(totalRow?.total ?? 0) };

  const usageKinds = sql`'generation', 'generation_reserve', 'generation_settlement', 'generation_refund', 'generation_duration_adjustment', 'chat_reserve', 'chat_settlement', 'chat_refund', 'assembly', 'assembly_audio_reserve', 'assembly_audio_settlement', 'assembly_audio_refund', 'meeting_settlement', 'reference_image_refund', 'music', 'sfx', 'voice'`;
  const usageFor = (window?: "day" | "week" | "month") => {
    const cutoff = window === "day" ? sql`now() - interval '24 hours'`
      : window === "week" ? sql`now() - interval '7 days'`
      : window === "month" ? sql`now() - interval '30 days'`
      : null;
    return sql<number>`greatest(0, -coalesce(sum(case when ${creditLedger.kind} in (${usageKinds}) ${cutoff ? sql`and ${creditLedger.createdAt} >= ${cutoff}` : sql``} then ${creditLedger.amount} else 0 end), 0))`;
  };
  const [balances, usage, lastActive, projectStats, generationStats, generationErrors, jobErrors, assemblyErrors, ledgerRows] = await Promise.all([
    db.select({ userId: creditLedger.userId, balance: sql<number>`
      coalesce(sum(${creditLedger.amount}) filter (where coalesce(${creditLedger.creditBucket}, 'pack') = 'pack'), 0)
      + coalesce(sum(${creditLedger.amount}) filter (where ${creditLedger.creditBucket} = 'monthly' and ${creditLedger.expiresAt} > now()), 0)
    ` }).from(creditLedger).where(inArray(creditLedger.userId, ids)).groupBy(creditLedger.userId),
    db.select({ userId: creditLedger.userId, lifetime: usageFor(), day: usageFor("day"), week: usageFor("week"), month: usageFor("month") }).from(creditLedger).where(inArray(creditLedger.userId, ids)).groupBy(creditLedger.userId),
    db.select({ userId: sessions.userId, lastActiveAt: max(sessions.updatedAt) }).from(sessions).where(inArray(sessions.userId, ids)).groupBy(sessions.userId),
    db.select({ userId: projects.userId, total: count() }).from(projects).where(inArray(projects.userId, ids)).groupBy(projects.userId),
    db.select({ userId: generations.userId, total: count(), completed: sql<number>`count(*) filter (where ${generations.state} = 'complete')`, failed: sql<number>`count(*) filter (where ${generations.state} = 'failed')` }).from(generations).where(inArray(generations.userId, ids)).groupBy(generations.userId),
    db.select({ userId: generations.userId, projectName: projects.name, state: generations.state, message: generations.errorMessage, occurredAt: generations.updatedAt }).from(generations).leftJoin(projects, eq(generations.projectId, projects.id)).where(and(inArray(generations.userId, ids), eq(generations.state, "failed"), isNotNull(generations.errorMessage))).orderBy(desc(generations.updatedAt)).limit(pageSize * 8),
    db.select({ userId: jobs.userId, projectName: projects.name, state: jobs.state, message: jobs.lastError, occurredAt: jobs.updatedAt, type: jobs.type }).from(jobs).leftJoin(projects, eq(jobs.projectId, projects.id)).where(and(inArray(jobs.userId, ids), isNotNull(jobs.lastError))).orderBy(desc(jobs.updatedAt)).limit(pageSize * 8),
    db.select({ userId: assemblies.userId, projectName: projects.name, state: assemblies.state, message: assemblies.errorMessage, occurredAt: assemblies.updatedAt }).from(assemblies).leftJoin(projects, eq(assemblies.projectId, projects.id)).where(and(inArray(assemblies.userId, ids), isNotNull(assemblies.errorMessage))).orderBy(desc(assemblies.updatedAt)).limit(pageSize * 8),
    db.select({ userId: creditLedger.userId, amount: creditLedger.amount, kind: creditLedger.kind, description: creditLedger.description, createdAt: creditLedger.createdAt }).from(creditLedger).where(inArray(creditLedger.userId, ids)).orderBy(desc(creditLedger.createdAt)).limit(pageSize * 8),
  ]);
  const byUser = <T extends { userId: string }>(rows: T[]) => new Map(rows.map((row) => [row.userId, row]));
  const balanceByUser = byUser(balances), usageByUser = byUser(usage), activeByUser = byUser(lastActive), projectsByUser = byUser(projectStats), generationsByUser = byUser(generationStats);
  const errors = [...generationErrors.map((row) => ({ ...row, source: "動画生成" })), ...jobErrors.map((row) => ({ ...row, source: `処理ジョブ${row.type ? `（${row.type}）` : ""}` })), ...assemblyErrors.map((row) => ({ ...row, source: "動画の音声合成" }))];
  const errorsByUser = new Map<string, any[]>();
  for (const row of errors) {
    if (!row.message) continue;
    const items = errorsByUser.get(row.userId) ?? [];
    items.push({ source: row.source, state: row.state, projectName: row.projectName ?? null, message: adminSafeError(row.message), occurredAt: row.occurredAt });
    errorsByUser.set(row.userId, items);
  }
  for (const items of errorsByUser.values()) items.sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime());
  const ledgerByUser = new Map<string, any[]>();
  for (const row of ledgerRows) { const items = ledgerByUser.get(row.userId) ?? []; if (items.length < 8) items.push(row); ledgerByUser.set(row.userId, items); }
  const accounts = await Promise.all(accountRows.map(async (account) => {
    let currentPlan = null;
    try { currentPlan = await currentPlanForUser(account.id); } catch (error) { app.log.warn({ err: error, userId: account.id }, "admin account plan lookup failed"); }
    const stats = generationsByUser.get(account.id) as any;
    const accountErrors = errorsByUser.get(account.id) ?? [];
    return {
      ...account,
      balance: Number((balanceByUser.get(account.id) as any)?.balance ?? 0),
      usage: Object.fromEntries(Object.entries(usageByUser.get(account.id) ?? {}).filter(([key]) => key !== "userId").map(([key, value]) => [key, Number(value ?? 0)])),
      lastActiveAt: activeByUser.get(account.id)?.lastActiveAt ?? null,
      plan: currentPlan,
      stats: { projects: Number((projectsByUser.get(account.id) as any)?.total ?? 0), generations: Number(stats?.total ?? 0), completedGenerations: Number(stats?.completed ?? 0), failedGenerations: Number(stats?.failed ?? 0), recentErrorCount: accountErrors.length },
      recentErrors: accountErrors.slice(0, 5),
      recentCredits: ledgerByUser.get(account.id) ?? [],
    };
  }));
  return { accounts, page, pageSize, total: Number(totalRow?.total ?? 0) };
});
app.post("/api/admin/accounts/:id/credits", async (req: any, reply) => {
  const admin = await signedInAdmin(req, reply); if (!admin) return;
  const amount = Number(req.body?.amount);
  if (!Number.isInteger(amount) || amount < 1 || amount > 1_000_000) return reply.code(400).send({ error: "追加するクレジットは1〜1,000,000の整数で入力してください" });
  const reason = String(req.body?.reason ?? "管理者によるクレジット追加").trim().slice(0, 200) || "管理者によるクレジット追加";
  const userId = String(req.params.id);
  const result = await db.transaction(async (tx) => {
    const [target] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    if (!target) return null;
    await tx.insert(creditLedger).values({ userId, amount, kind: "admin_grant", creditBucket: "pack", description: reason, idempotencyKey: `admin-grant:${randomUUID()}` });
    const [row] = await tx.select({ balance: sql<number>`
      coalesce(sum(${creditLedger.amount}) filter (where coalesce(${creditLedger.creditBucket}, 'pack') = 'pack'), 0)
      + coalesce(sum(${creditLedger.amount}) filter (where ${creditLedger.creditBucket} = 'monthly' and ${creditLedger.expiresAt} > now()), 0)
    ` }).from(creditLedger).where(eq(creditLedger.userId, userId));
    return Number(row?.balance ?? 0);
  });
  if (result === null) return reply.code(404).send({ error: "アカウントが見つかりません" });
  req.log.info({ adminUserId: admin.id, targetUserId: userId, amount, reason }, "admin granted account credits");
  return { userId, balance: result };
});
app.put("/api/admin/integrations/:name", async (req: any, reply) => {
  const user = await signedInAdmin(req, reply); if (!user) return;
  const name = String(req.params.name);
  if (!isManagedSecretName(name)) return reply.code(404).send({ error: "このAPIキーは管理できません" });
  const value = typeof req.body?.value === "string" ? req.body.value.trim() : "";
  const isAnalyticsId = name === "google-analytics-id" || name === "microsoft-clarity-id";
  if ((!isAnalyticsId && value.length < 8) || value.length > 4096) return reply.code(400).send({ error: "APIキーを入力してください" });
  if (name === "stripe-publishable-key" && !/^pk_live_[A-Za-z0-9]+$/.test(value)) return reply.code(400).send({ error: "Stripeの本番用公開可能キー（pk_live_で始まるキー）を入力してください" });
  if (name === "stripe-test-secret-key" && !/^(sk|rk)_test_[A-Za-z0-9]+$/.test(value)) return reply.code(400).send({ error: "Stripeのテスト用シークレットキー（sk_test_ または rk_test_）を入力してください" });
  if (name === "stripe-test-publishable-key" && !/^pk_test_[A-Za-z0-9]+$/.test(value)) return reply.code(400).send({ error: "Stripeのテスト用公開可能キー（pk_test_で始まるキー）を入力してください" });
  if (name === "stripe-test-webhook-secret" && !/^whsec_[A-Za-z0-9]+$/.test(value)) return reply.code(400).send({ error: "StripeテストモードのWebhook署名シークレット（whsec_で始まる値）を入力してください" });
  if (name === "google-analytics-id" && !/^G-[A-Z0-9]{6,16}$/i.test(value)) return reply.code(400).send({ error: "Google Analytics測定IDをG-XXXXXXXXXX形式で入力してください" });
  if (name === "microsoft-clarity-id" && !/^[A-Z0-9-]{8,64}$/i.test(value)) return reply.code(400).send({ error: "Microsoft ClarityのプロジェクトIDを入力してください" });
  let nextStripe: Stripe | null = null;
  if (name === "stripe-live-secret-key") {
    if (!value.startsWith("sk_live_") && !value.startsWith("rk_live_")) return reply.code(400).send({ error: "Stripeの本番用キー（sk_live_ または rk_live_ で始まるキー）を入力してください" });
    nextStripe = new Stripe(value);
    try {
      const livePriceId = [process.env.STRIPE_PRICE_STARTER_MONTHLY, process.env.STRIPE_PRICE_GROWTH_MONTHLY, process.env.STRIPE_PRICE_STUDIO_MONTHLY].find(Boolean);
      if (!livePriceId) return reply.code(503).send({ error: "AdSurfの本番価格が設定されていません。管理者にお問い合わせください。" });
      const price = await nextStripe.prices.retrieve(livePriceId);
      if (!price.livemode) return reply.code(400).send({ error: "Stripeの本番用キーを確認できませんでした。" });
      if (stripe) {
        const activePrice = await stripe.prices.retrieve(livePriceId);
        if (activePrice.product !== price.product && (typeof activePrice.product === "string" ? activePrice.product : activePrice.product.id) !== (typeof price.product === "string" ? price.product : price.product.id)) {
          return reply.code(400).send({ error: "別のStripeアカウントのキーです。現在の決済アカウント用キーを入力してください。" });
        }
      }
    }
    catch { return reply.code(400).send({ error: "Stripeキーを確認できませんでした。AdSurfの本番価格を読み取れるキーか確認してください。" }); }
  }
  if (name === "stripe-test-secret-key") {
    const client = new Stripe(value);
    try { await client.products.list({ limit: 1 }); }
    catch { return reply.code(400).send({ error: "Stripeテスト用キーを確認できませんでした。Stripeテストモードのシークレットキーか確認してください。" }); }
  }
  await saveManagedSecret(name, value, user.id);
  if (nextStripe) stripe = nextStripe;
  req.log.info({ name }, "admin integration key updated");
  return { integration: await getManagedSecretStatus(name) };
});
app.delete("/api/admin/integrations/:name", async (req: any, reply) => {
  const user = await signedInAdmin(req, reply); if (!user) return;
  const name = String(req.params.name);
  if (!isManagedSecretName(name)) return reply.code(404).send({ error: "このAPIキーは管理できません" });
  if (!isDevEnvironment && name.startsWith("stripe-test-") && await stripeModeForUser(user.id) === "test") await db.update(billingSettings).set({ stripeMode: "live", updatedAt: new Date() }).where(eq(billingSettings.userId, user.id));
  await deleteManagedSecret(name);
  req.log.info({ name }, "admin integration key deleted");
  return { integration: await getManagedSecretStatus(name) };
});
app.put("/api/onboarding",async(req:any,reply)=>{const u=await signedIn(req,reply);if(!u)return;const body=req.body as any;const fields:any={discoverySource:["search","social","youtube","referral","ads","other"],aiVideoExperience:["none","tried","regular","professional"],businessType:["food","beauty","retail","travel","education","other"]};const field=String(body.field??"");const value=String(body.value??"");if(!fields[field]||!fields[field].includes(value))return reply.code(400).send({error:"回答を選択してください"});const [old]=await db.select().from(onboardingResponses).where(eq(onboardingResponses.userId,u.id));const next={discoverySource:old?.discoverySource??null,aiVideoExperience:old?.aiVideoExperience??null,businessType:old?.businessType??null,[field]:value};const complete=!!(next.discoverySource&&next.aiVideoExperience&&next.businessType);const [saved]=await db.insert(onboardingResponses).values({userId:u.id,...next,completedAt:complete?(old?.completedAt??new Date()):null,updatedAt:new Date()}).onConflictDoUpdate({target:onboardingResponses.userId,set:{...next,completedAt:complete?(old?.completedAt??new Date()):null,updatedAt:new Date()}}).returning();return{onboarding:saved,onboardingComplete:complete};});
app.get("/api/projects", async (req, reply) => { const u = await signedIn(req, reply); if (!u) return; return db.select({id:projects.id,name:projects.name,status:projects.status,style:projects.style,format:projects.format,targetDuration:projects.targetDuration,updatedAt:projects.updatedAt}).from(projects).where(eq(projects.userId, u.id)).orderBy(desc(projects.updatedAt)); });
app.post("/api/projects", async (req:any, reply:any) => {
  const u = await signedInForProjectAccess(req, reply); if (!u) return;
  const b = req.body as Record<string, any>;
  const targetDuration=Number(b.targetDuration??0);if (!b.name || !(targetDuration===0 || Number.isInteger(targetDuration)&&targetDuration>=4&&targetDuration<=15)) return reply.code(400).send({ error: "動画の長さは4〜15秒で指定してください" });
  const projectLimit=req.adsurfHasPlan?planFeatureLimits(req.adsurfPlanKey).maxProjects:1;
  if(projectLimit!==null){const ownedProjects=await db.select({id:projects.id}).from(projects).where(eq(projects.userId,u.id));if(ownedProjects.length>=projectLimit)return reply.code(403).send({error:`このプランで同時に管理できるプロジェクトは${projectLimit}件までです。既存のプロジェクトを削除するか、プランを変更してください。`,code:"PLAN_PROJECT_LIMIT",limit:projectLimit,count:ownedProjects.length});}
  const [p] = await db.insert(projects).values({ userId: u.id, name: String(b.name).slice(0,120), businessUrl: b.businessUrl || null, mapsUrl: null, productDescription: b.productDescription || null, style: String(b.style??""), format: String(b.format??""), targetDuration, notes: b.notes || null }).returning();
  await db.insert(notebooks).values({ projectId: p.id });
  return reply.code(201).send(p);
});
function isGenericProjectName(value:unknown){return /^新しい動画プロジェクト(?:\s*#?\d+)?$/.test(String(value??"").trim());}
function normalizeWebsiteUrl(value:unknown){try{const url=new URL(String(value??"").trim());url.hash="";for(const key of [...url.searchParams.keys()])if(/^(utm_.+|gclid|dclid|fbclid|gbraid|wbraid|msclkid|twclid|ttclid|tw_(source|adid|campaign|kwdid)|gad_(source|campaignid)|_ga|_gl|srsltid|mc_cid|mc_eid)$/i.test(key))url.searchParams.delete(key);url.searchParams.sort();url.pathname=url.pathname.replace(/\/+$/,"")||"/";return url.toString().replace(/\/$/,"");}catch{return String(value??"").trim().replace(/[?#].*$/,"").replace(/\/+$/,"");}}
function websiteExtractionMatches(context:any,value:unknown){const website=context?.websiteExtraction;if(Number(website?.extractorVersion??0)<5)return false;const target=normalizeWebsiteUrl(value);return !!target&&[website.requestedUrl,website.url].some((candidate:any)=>normalizeWebsiteUrl(candidate)===target);}
function projectNameFromWebsite(context:any){const title=String(context?.websiteExtraction?.product?.title??"").replace(/\s+/g," ").trim();return title&&title!=="商品"?title.slice(0,120):null;}

app.put("/api/projects/:id",async(req:any,reply)=>{const u=await signedInForProjectAccess(req,reply);if(!u)return;const [p]=await db.select().from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id)));if(!p)return reply.code(404).send({error:"プロジェクトが見つかりません"});const b=req.body as any;const [updated]=await db.update(projects).set({name:String(b.name??p.name).slice(0,120),productDescription:b.productDescription??p.productDescription,businessUrl:b.businessUrl??p.businessUrl,mapsUrl:b.mapsUrl??p.mapsUrl,style:b.style??p.style,format:b.format??p.format,targetDuration:Number.isInteger(Number(b.targetDuration))&&Number(b.targetDuration)>=4&&Number(b.targetDuration)<=15?Number(b.targetDuration):p.targetDuration,notes:b.notes??p.notes,updatedAt:new Date()}).where(eq(projects.id,p.id)).returning();return updated;});
app.delete("/api/projects/:id",async(req:any,reply)=>{const u=await signedInForProjectAccess(req,reply);if(!u)return;const [p]=await db.select().from(projects).where(and(eq(projects.id,req.params.id),eq(projects.userId,u.id)));if(!p)return reply.code(404).send({error:"プロジェクトが見つかりません"});const [activeJob]=await db.select({id:jobs.id}).from(jobs).where(and(eq(jobs.projectId,p.id),inArray(jobs.state,["queued","running"]))).limit(1);const [activeGeneration]=await db.select({id:generations.id}).from(generations).where(and(eq(generations.projectId,p.id),inArray(generations.state,["queued","generating"]))).limit(1);if(activeJob||activeGeneration)return reply.code(409).send({error:"動画や企画の処理中は削除できません。完了後にもう一度お試しください。"});const projectAssets=await db.select({objectKey:assets.objectKey}).from(assets).where(eq(assets.projectId,p.id));const projectGenerations=await db.select({outputKey:generations.outputKey,visualOutputKey:generations.visualOutputKey,voOutputKey:generations.voOutputKey,onCameraAudioKey:generations.onCameraAudioKey,thumbnailKey:generations.thumbnailKey}).from(generations).where(eq(generations.projectId,p.id));const projectAssemblies=await db.select({outputKey:assemblies.outputKey}).from(assemblies).where(eq(assemblies.projectId,p.id));const objectKeys=new Set<string>([...projectAssets.map((x:any)=>x.objectKey),...projectGenerations.flatMap((x:any)=>[x.outputKey,x.visualOutputKey,x.voOutputKey,x.onCameraAudioKey,x.thumbnailKey]),...projectAssemblies.map((x:any)=>x.outputKey)].filter((key:any):key is string=>typeof key==="string"&&key.length>0));if(s3&&bucket&&objectKeys.size){const results=await Promise.allSettled([...objectKeys].map(Key=>s3.send(new DeleteObjectCommand({Bucket:bucket,Key}))));const failed=results.filter(result=>result.status==="rejected").length;if(failed)app.log.warn({projectId:p.id,failedObjectDeletes:failed},"some project files could not be removed from object storage");}await db.delete(projects).where(and(eq(projects.id,p.id),eq(projects.userId,u.id)));return{success:true};});
const planCatalog=[{key:"starter",name:"ライト",price:3980,credits:8000,priceId:process.env.STRIPE_PRICE_STARTER_MONTHLY},{key:"growth",name:"スタンダード",price:9980,credits:22000,priceId:process.env.STRIPE_PRICE_GROWTH_MONTHLY},{key:"studio",name:"プロ",price:24800,credits:56000,priceId:process.env.STRIPE_PRICE_STUDIO_MONTHLY}];
const packCatalog=[{key:"credits_2000",price:1300,credits:2000,priceId:process.env.STRIPE_PRICE_CREDITS_2000},{key:"credits_6500",price:4200,credits:6500,priceId:process.env.STRIPE_PRICE_CREDITS_6000},{key:"credits_24000",price:14800,credits:24000,priceId:process.env.STRIPE_PRICE_CREDITS_20000}];
const testCatalogs=new Map<Stripe,Promise<{plans:StripeCatalogItem[];packs:StripeCatalogItem[]}>>();
async function catalogsForMode(mode:StripeMode,client:Stripe){
  if(mode==="live")return{plans:planCatalog,packs:packCatalog};
  let pending=testCatalogs.get(client);
  if(!pending){
    pending=(async()=>{
      const definitions=[
        {key:"plan_starter",name:"ライト",amount:3980,credits:8000,kind:"plan" as const},
        {key:"plan_growth",name:"スタンダード",amount:9980,credits:22000,kind:"plan" as const},
        {key:"plan_studio",name:"プロ",amount:24800,credits:56000,kind:"plan" as const},
        {key:"pack_credits_2000",name:"クレジット 2,000",amount:1300,credits:2000,kind:"pack" as const},
        {key:"pack_credits_6500",name:"クレジット 6,500",amount:4200,credits:6500,kind:"pack" as const},
        {key:"pack_credits_24000",name:"クレジット 24,000",amount:14800,credits:24000,kind:"pack" as const},
      ];
      const products=await client.products.list({active:true,limit:100});
      const plans:StripeCatalogItem[]=[];const packs:StripeCatalogItem[]=[];
      for(const item of definitions){
        let product=products.data.find(p=>p.metadata.adsurf_catalog_key===item.key)||products.data.find(p=>p.name===`AdSurf ${item.name}`);
        if(!product)product=await client.products.create({name:`AdSurf ${item.name}`,metadata:{adsurf_catalog_key:item.key}});
        const prices=await client.prices.list({product:product.id,active:true,limit:100});
        let price=prices.data.find(p=>p.unit_amount===item.amount&&p.currency==="jpy"&&(item.kind==="plan"?p.recurring?.interval==="month":!p.recurring));
        if(!price)price=await client.prices.create({product:product.id,currency:"jpy",unit_amount:item.amount,...(item.kind==="plan"?{recurring:{interval:"month" as const}}:{})});
        const target=item.kind==="plan"?plans:packs;
        target.push({key:item.kind==="plan"?item.key.replace("plan_",""):item.key.replace("pack_",""),name:item.name,price:item.amount,credits:item.credits,priceId:price.id});
      }
      return{plans,packs};
    })().catch(error=>{testCatalogs.delete(client);throw error});
    testCatalogs.set(client,pending);
  }
  return pending;
}
const adSurfPortalConfigurations=new Map<Stripe,Promise<string>>();
async function adSurfPortalConfiguration(client:Stripe,plans:StripeCatalogItem[]){
  let pending=adSurfPortalConfigurations.get(client);
  if(!pending){
    pending=(async()=>{const productsById=new Map<string,string[]>();for(const plan of plans){if(!plan.priceId)continue;const price=await client.prices.retrieve(plan.priceId);const productId=stripeReferenceId(price.product);if(productId)productsById.set(productId,[...(productsById.get(productId)??[]),plan.priceId])}const products=[...productsById].map(([product,prices])=>({product,prices}));const params:Stripe.BillingPortal.ConfigurationCreateParams={name:"AdSurf managed plan changes",default_return_url:`${apiOrigin}/billing`,metadata:{adsurf_managed:"renewal_downgrades_v1"},features:{customer_update:{enabled:false,allowed_updates:[]},invoice_history:{enabled:true},payment_method_update:{enabled:true},subscription_cancel:{enabled:true,mode:"at_period_end",proration_behavior:"none",cancellation_reason:{enabled:false,options:["too_expensive","missing_features","switched_service","unused","other"]}},subscription_update:{enabled:products.length>0,default_allowed_updates:["price"],proration_behavior:"always_invoice",products,schedule_at_period_end:{conditions:[{type:"decreasing_item_amount"}]}}}};const configurations=await client.billingPortal.configurations.list({limit:100});const existing=configurations.data.find(configuration=>configuration.metadata?.adsurf_managed==="renewal_downgrades_v1");const saved=existing?await client.billingPortal.configurations.update(existing.id,{...params,active:true}):await client.billingPortal.configurations.create(params);return saved.id})().catch(error=>{adSurfPortalConfigurations.delete(client);throw error});
    adSurfPortalConfigurations.set(client,pending);
  }
  return pending;
}
async function activeStripePlanSubscription(userId:string){
  const context=await billingContext(userId);if(!context||!context.customerId)return null;
  const {settings,stripe:client,planCatalog:plans,customerId}=context;
  const result=await client.subscriptions.list({customer:customerId,status:"all",limit:20});
  const candidates=result.data.filter(s=>["active","trialing","past_due"].includes(s.status)).map(subscription=>({subscription,plan:plans.find(p=>p.priceId&&subscription.items.data.some(i=>i.price.id===p.priceId))})).filter(x=>x.plan);
  candidates.sort((a,b)=>((status:string)=>status==="active"?0:status==="trialing"?1:2)(a.subscription.status)-((status:string)=>status==="active"?0:status==="trialing"?1:2)(b.subscription.status));
  const match=candidates[0];if(!match?.plan)return null;const subscription=match.subscription as any;const periodEnd=Number(subscription.current_period_end??subscription.items.data[0]?.current_period_end??subscription.cancel_at??0)||null;const schedule=await subscriptionSchedule(subscription,client);
  return{settings,customerId,stripe:client,planCatalog:plans,subscription,plan:match.plan,periodEnd,schedule,pendingPlan:pendingPlanFromSchedule(schedule,periodEnd,plans)};
}
function scheduleDiscountInputs(discounts:any[]|null|undefined){return(discounts??[]).map((discount:any)=>{const id=stripeReferenceId(discount);return id?{discount:id}:null}).filter(Boolean)}
function scheduleItemInputs(items:any[],targetPlan?:any,currentPlan?:any){return(items??[]).map((item:any)=>{const originalPrice=stripeReferenceId(item.price??item.plan);const price=targetPlan&&currentPlan&&originalPrice===currentPlan.priceId?targetPlan.priceId:originalPrice;if(!price)return null;const input:any={price,...(item.quantity!==null&&item.quantity!==undefined?{quantity:item.quantity}:{})};const discounts=scheduleDiscountInputs(item.discounts);if(discounts.length)input.discounts=discounts;const taxRates=(item.tax_rates??[]).map(stripeReferenceId).filter(Boolean);if(taxRates.length)input.tax_rates=taxRates;if(item.metadata&&Object.keys(item.metadata).length)input.metadata=item.metadata;return input}).filter(Boolean)}
function schedulePhaseInputs(phase:any,periodEnd:number,current:any,target:any){const currentItems=scheduleItemInputs(phase.items);const targetItems=scheduleItemInputs(phase.items,target,current.plan);if(!currentItems.length||!targetItems.length)throw new Error("現在のプラン内容を予約に引き継げませんでした");const base:any={proration_behavior:"none"};if(phase.collection_method)base.collection_method=phase.collection_method;if(phase.default_payment_method)base.default_payment_method=stripeReferenceId(phase.default_payment_method);if(phase.default_tax_rates?.length)base.default_tax_rates=phase.default_tax_rates.map(stripeReferenceId).filter(Boolean);const discounts=scheduleDiscountInputs(phase.discounts);if(discounts.length)base.discounts=discounts;if(phase.automatic_tax)base.automatic_tax={enabled:Boolean(phase.automatic_tax.enabled)};if(phase.billing_cycle_anchor)base.billing_cycle_anchor=phase.billing_cycle_anchor;if(phase.description)base.description=phase.description;if(phase.metadata&&Object.keys(phase.metadata).length)base.metadata=phase.metadata;if(phase.on_behalf_of)base.on_behalf_of=stripeReferenceId(phase.on_behalf_of);if(phase.transfer_data){base.transfer_data={destination:stripeReferenceId(phase.transfer_data.destination),...(phase.transfer_data.amount_percent!==null&&phase.transfer_data.amount_percent!==undefined?{amount_percent:phase.transfer_data.amount_percent}:{})}}if(phase.invoice_settings?.days_until_due)base.invoice_settings={days_until_due:phase.invoice_settings.days_until_due};return[{...base,items:currentItems,start_date:Number(phase.start_date),end_date:periodEnd},{...base,items:targetItems,start_date:periodEnd,duration:{interval:"month",interval_count:1}}]}
async function scheduleDowngrade(current:any,target:any){const client:Stripe=current.stripe;const periodEnd=Number(current.periodEnd??0);if(!periodEnd||periodEnd<=Math.floor(Date.now()/1000))throw new Error("次回更新日を確認できませんでした。料金ページを再読み込みしてください。");let schedule=current.schedule;if(!schedule)schedule=await client.subscriptionSchedules.create({from_subscription:current.subscription.id});const now=Math.floor(Date.now()/1000);const phase=(schedule.phases??[]).find((candidate:any)=>Number(candidate.start_date)<=now&&Number(candidate.end_date??periodEnd)>=now)??schedule.phases?.[0];if(!phase)throw new Error("現在の契約内容を確認できませんでした。");const phases=schedulePhaseInputs(phase,periodEnd,current,target);await client.subscriptionSchedules.update(schedule.id,{end_behavior:"release",proration_behavior:"none",phases});}
async function releasePlanSchedule(current:any){if(!current.schedule)return;const client:Stripe=current.stripe;if(current.schedule.status==="active"||current.schedule.status==="not_started")await client.subscriptionSchedules.release(current.schedule.id)}
async function grantPlanChangeCredits(invoice:any,subscription:any,userId:string,newPlan:any,plans:StripeCatalogItem[]){if(invoice.billing_reason!=="subscription_update")return;const periodStart=Number(subscription.current_period_start??subscription.items.data[0]?.current_period_start??0);const periodEnd=Number(subscription.current_period_end??subscription.items.data[0]?.current_period_end??0);if(periodEnd<=periodStart)return;const prorations=(invoice.lines?.data??[]).filter((line:any)=>Boolean(line.parent?.subscription_item_details?.proration));const oldPlan=prorations.filter((line:any)=>line.amount<0).map((line:any)=>plans.find(p=>p.priceId===line.pricing?.price_details?.price)).find(Boolean);const fraction=Math.max(0,Math.min(1,(periodEnd-Number(invoice.created??Date.now()/1000))/(periodEnd-periodStart)));const additionalCredits=oldPlan?Math.floor(Math.max(0,newPlan.credits-oldPlan.credits)*fraction):0;if(additionalCredits>0)await db.insert(creditLedger).values({userId,amount:additionalCredits,kind:"monthly_grant",creditBucket:"monthly",expiresAt:new Date(periodEnd*1000),description:`${newPlan.name} プラン変更分クレジット`,idempotencyKey:`invoice:${invoice.id}`}).onConflictDoNothing();}
app.get("/api/billing/plans", async(req:any,reply)=>{
  const u=await signedIn(req,reply);if(!u)return;
  const context=await billingContext(u.id);if(!context)return reply.code(503).send({error:"決済設定がありません"});
  const {settings,planCatalog:plans,packCatalog:packs,mode}=context;
  const currentPlan=await currentPlanForUser(u.id,true,true);const chatTrial=await chatTrialForUser(u.id);const hasPaymentMethod=!!currentPlan?.hasPaymentMethod;
  const reloadPack=mode==="live"?packs.find(p=>p.priceId===settings?.reloadPriceId):null;
  return{currency:"jpy",balance:await balance(u.id),currentPlan,chatTrial,stripeMode:mode,plans:plans.map(({priceId,...p})=>({...p,estimatedVideos10s:Math.floor(p.credits/generationEstimate(10,"480p")),available:!!priceId})),packs:packs.map(({priceId,...p})=>({...p,available:!!priceId})),settings:{autoReloadEnabled:mode==="live"&&(settings?.autoReloadEnabled??false),autoReloadArmed:mode==="live"&&(settings?.autoReloadArmed??false),reloadThreshold:settings?.reloadThreshold??500,packKey:reloadPack?.key??"credits_2000",hasPaymentMethod,autoReloadAvailable:mode==="live"}};
});
app.post("/api/billing/plan-change-preview",async(req:any,reply)=>{
  const u=await signedIn(req,reply);if(!u)return;const context=await billingContext(u.id);if(!context)return reply.code(503).send({error:"決済設定がありません"});
  const target=context.planCatalog.find(x=>x.key===req.body?.key);if(!target?.priceId)return reply.code(400).send({error:"このプランはまだ決済準備中です"});const current=await activeStripePlanSubscription(u.id);if(!current)return reply.code(409).send({error:"有効な月額プランが見つかりません。料金ページを再読み込みしてください。"});
  const currentPlan={key:current.plan.key,name:current.plan.name,credits:current.plan.credits};const targetPlan={key:target.key,name:target.name,price:target.price,credits:target.credits};const prorationDate=Math.floor(Date.now()/1000);
  if(current.plan.key===target.key&&current.pendingPlan)return{currentPlan,targetPlan,amountDueNow:0,accountCredit:0,periodEnd:current.periodEnd,prorationDate,cancelScheduledChange:true};if(current.plan.key===target.key)return reply.code(409).send({error:"すでに選択中のプランです"});if(current.pendingPlan?.key===target.key)return reply.code(409).send({error:"このプランへの変更はすでに次回更新日に予約されています。"});if(target.credits<current.plan.credits)return{currentPlan,targetPlan,amountDueNow:0,accountCredit:0,periodEnd:current.periodEnd,prorationDate,effectiveAtPeriodEnd:true};
  const item=current.subscription.items.data.find((i:any)=>i.price.id===current.plan.priceId);if(!item)return reply.code(409).send({error:"現在の契約内容を確認できませんでした。"});try{const preview=await current.stripe.invoices.createPreview({customer:current.customerId,subscription:current.subscription.id,subscription_details:{items:[{id:item.id,price:target.priceId}],proration_behavior:"always_invoice",proration_date:prorationDate}});const lines=preview.lines.data.filter((line:any)=>Boolean(line.parent?.subscription_item_details?.proration));const amount=lines.reduce((sum:number,line:any)=>sum+line.amount,0);return{currentPlan,targetPlan,amountDueNow:Math.max(0,amount),accountCredit:Math.max(0,-amount),periodEnd:current.periodEnd,prorationDate};}catch(e:any){req.log.error({err:e,userId:u.id,targetPlan:target.key},"failed to preview plan change");return reply.code(502).send({error:"プラン変更時の差額を計算できませんでした。時間をおいて再度お試しください。"});}
});
app.post("/api/billing/plan-change",async(req:any,reply)=>{
  const u=await signedIn(req,reply);if(!u)return;const context=await billingContext(u.id);if(!context)return reply.code(503).send({error:"決済設定がありません"});const target=context.planCatalog.find(x=>x.key===req.body?.key);if(!target?.priceId)return reply.code(400).send({error:"このプランはまだ決済準備中です"});const current=await activeStripePlanSubscription(u.id);if(!current)return reply.code(409).send({error:"有効な月額プランが見つかりません。料金ページを再読み込みしてください。"});
  if(current.plan.key===target.key&&current.pendingPlan){try{await releasePlanSchedule(current);return{updated:true,canceledScheduledChange:true}}catch(e:any){req.log.error({err:e,userId:u.id},"failed to cancel scheduled plan change");return reply.code(502).send({error:"プラン変更予約を取り消せませんでした。時間をおいてもう一度お試しください。"});}}
  if(current.plan.key===target.key)return reply.code(409).send({error:"すでに選択中のプランです"});if(current.pendingPlan?.key===target.key)return reply.code(409).send({error:"このプランへの変更はすでに次回更新日に予約されています。"});const prorationDate=Number(req.body?.prorationDate);const now=Math.floor(Date.now()/1000);if(!Number.isInteger(prorationDate)||Math.abs(now-prorationDate)>15*60)return reply.code(400).send({error:"確認画面の有効期限が切れました。もう一度プランを選んでください。"});
  if(target.credits<current.plan.credits){try{await scheduleDowngrade(current,target);return{updated:true,scheduled:true,effectiveAt:current.periodEnd}}catch(e:any){req.log.error({err:e,userId:u.id,targetPlan:target.key},"failed to schedule downgrade");return reply.code(502).send({error:"次回更新日のプラン変更を予約できませんでした。プランは変更されていません。時間をおいてもう一度お試しください。"});}}
  const item=current.subscription.items.data.find((i:any)=>i.price.id===current.plan.priceId);if(!item)return reply.code(409).send({error:"現在の契約内容を確認できませんでした。"});try{await releasePlanSchedule(current);const updated=await current.stripe.subscriptions.update(current.subscription.id,{items:[{id:item.id,price:target.priceId}],cancel_at_period_end:false,proration_behavior:"always_invoice",proration_date:prorationDate,payment_behavior:"pending_if_incomplete",expand:["latest_invoice.payment_intent"]},{idempotencyKey:`plan-change:${u.id}:${target.key}:${prorationDate}`});const latest=updated.latest_invoice;const invoice=typeof latest==="string"?await current.stripe.invoices.retrieve(latest):latest;if(updated.pending_update){if(invoice?.hosted_invoice_url)return{url:invoice.hosted_invoice_url,pending:true};return reply.code(409).send({error:"プラン変更の決済を完了できませんでした。カード情報を確認してから再度お試しください。"});}if(invoice&&typeof invoice!=="string"&&invoice.status==="paid")await grantPlanChangeCredits(invoice,updated,u.id,target,current.planCatalog);return{updated:true};}catch(e:any){req.log.error({err:e,userId:u.id,targetPlan:target.key},"failed to change subscription plan");return reply.code(502).send({error:"プラン変更の決済を完了できませんでした。プランは変更されていません。時間をおいて再度お試しください。"});}
});
app.post("/api/billing/checkout",async(req:any,reply)=>{
  const u=await signedIn(req,reply);if(!u)return;const context=await billingContext(u.id);if(!context)return reply.code(503).send({error:"決済設定がありません"});
  const {stripe:client,planCatalog:plans,packCatalog:packs,publishableKey,mode}=context;const body=req.body as any;const plan=plans.find(x=>x.key===body.key);const pack=packs.find(x=>x.key===body.key);const item=plan??pack;
  const existingPlan=await currentPlanForUser(u.id);if(plan&&existingPlan&&existingPlan.status!=="trialing")return reply.code(409).send({error:"現在のプランを変更する場合は、料金ページから変更内容を確認してください。",code:"PLAN_CHANGE_REQUIRED"});if(pack&&!existingPlan?.hasAccess)return reply.code(402).send({error:"クレジットパックの購入には月額プランの契約が必要です。",code:"SUBSCRIPTION_REQUIRED"});if(!item?.priceId)return reply.code(400).send({error:"この商品はまだ決済準備中です"});
  let customerId=context.customerId;const customerField=mode==="test"?"stripeTestCustomerId":"stripeCustomerId";
  if(!customerId){const customer=await client.customers.create({email:u.email,name:u.name,metadata:{userId:u.id,stripeMode:mode}});customerId=customer.id;await db.insert(billingSettings).values({userId:u.id,[customerField]:customerId,stripeMode:mode}).onConflictDoUpdate({target:billingSettings.userId,set:{[customerField]:customerId,updatedAt:new Date()}});}
  const successUrl=body.returnPath?billingReturnUrl(body.returnPath,"/billing",plan?{subscriptionResult:"success"}:{creditResult:"success"}):billingReturnUrl(undefined,"/billing",{success:"1"});const cancelUrl=body.returnPath?billingReturnUrl(body.returnPath,"/billing",plan?{subscriptionResult:"cancel"}:{creditResult:"cancel"}):billingReturnUrl(undefined,"/billing",{cancel:"1"});const returnUrlBase=body.returnPath?billingReturnUrl(body.returnPath,"/billing",{}):billingReturnUrl(undefined,"/billing",{});const returnUrl=`${returnUrlBase}${returnUrlBase.includes("?")?"&":"?"}checkout_session_id={CHECKOUT_SESSION_ID}`;
  const metadata={userId:u.id,credits:String(item.credits),productKey:item.key,source:body.returnPath?"credit-shortage":"billing",stripeMode:mode};const common={customer:customerId,locale:"ja" as const,line_items:[{price:item.priceId,quantity:1}],client_reference_id:u.id,metadata};
  try{
    if(publishableKey){const session=plan?await client.checkout.sessions.create({...common,mode:"subscription",ui_mode:"embedded",return_url:returnUrl,redirect_on_completion:"if_required",managed_payments:{enabled:false},subscription_data:{metadata:{userId:u.id,stripeMode:mode}}} as Stripe.Checkout.SessionCreateParams):await client.checkout.sessions.create({...common,mode:"payment",ui_mode:"embedded",return_url:returnUrl,redirect_on_completion:"if_required",managed_payments:{enabled:false},payment_intent_data:{metadata:{userId:u.id,credits:String(item.credits),productKey:item.key,stripeMode:mode}}} as Stripe.Checkout.SessionCreateParams);if(!session.client_secret)return reply.code(502).send({error:"Stripeの埋め込み決済を開始できませんでした。時間をおいてもう一度お試しください。"});return{clientSecret:session.client_secret,publishableKey,completionUrl:successUrl};}
    const shared={...common,success_url:successUrl,cancel_url:cancelUrl,managed_payments:{enabled:false}};const session=plan?await client.checkout.sessions.create({...shared,mode:"subscription",subscription_data:{metadata:{userId:u.id,stripeMode:mode}}} as Stripe.Checkout.SessionCreateParams):await client.checkout.sessions.create({...shared,mode:"payment",payment_intent_data:{metadata:{userId:u.id,credits:String(item.credits),productKey:item.key,stripeMode:mode}}} as Stripe.Checkout.SessionCreateParams);return{url:session.url};
  }catch(e:any){req.log.error({err:e,userId:u.id,mode},"failed to create Stripe checkout session");return reply.code(502).send({error:"Stripeの決済を開始できませんでした。設定と商品価格を確認して、もう一度お試しください。"});}
});
app.get("/api/billing/checkout-session",async(req:any,reply)=>{
  const u=await signedIn(req,reply);if(!u)return;const sessionId=String(req.query?.session_id??"");if(!/^cs_(?:live|test)_[A-Za-z0-9]+$/.test(sessionId))return reply.code(400).send({error:"決済セッションを確認できませんでした。"});
  const mode:StripeMode=sessionId.startsWith("cs_test_")?"test":"live";if(mode==="test"&&!isAdminUser(u))return reply.code(404).send({error:"決済セッションが見つかりません。"});const client=await stripeForMode(mode);if(!client)return reply.code(503).send({error:"決済設定がありません"});
  try{const session=await client.checkout.sessions.retrieve(sessionId);if(session.client_reference_id!==u.id&&session.metadata?.userId!==u.id)return reply.code(404).send({error:"決済セッションが見つかりません。"});return{status:session.status,paymentStatus:session.payment_status,mode:session.mode,productKey:session.metadata?.productKey??null,source:session.metadata?.source??null,stripeMode:mode};}catch(e:any){req.log.warn({err:e,userId:u.id,mode},"failed to retrieve embedded checkout session");return reply.code(404).send({error:"決済セッションが見つかりません。"});}
});
app.post("/api/billing/payment-method",async(req:any,reply)=>{
  const u=await signedIn(req,reply);if(!u)return;if(!(await currentPlanForUser(u.id))?.hasAccess)return reply.code(402).send({error:"お支払い方法の登録は月額プランの契約後にご利用いただけます。"});const context=await billingContext(u.id);if(!context)return reply.code(503).send({error:"決済設定がありません"});const {stripe:client,mode,publishableKey}=context;let settings=context.settings;let customerId=context.customerId;const customerField=mode==="test"?"stripeTestCustomerId":"stripeCustomerId";
  if(!customerId){const customer=await client.customers.create({email:u.email,name:u.name,metadata:{userId:u.id,stripeMode:mode}});customerId=customer.id;[settings]=await db.insert(billingSettings).values({userId:u.id,[customerField]:customerId,stripeMode:mode}).onConflictDoUpdate({target:billingSettings.userId,set:{[customerField]:customerId,updatedAt:new Date()}}).returning();}
  try{const isCreditShortage=!!req.body?.returnPath;const completionUrl=isCreditShortage?billingReturnUrl(req.body.returnPath,"/billing",{creditCard:"ready"}):billingReturnUrl(undefined,"/billing",{card:"ready"});const returnUrlBase=isCreditShortage?billingReturnUrl(req.body.returnPath,"/billing",{}):billingReturnUrl(undefined,"/billing",{});const metadata={userId:u.id,source:isCreditShortage?"credit-shortage":"billing",stripeMode:mode};if(publishableKey){const returnUrl=`${returnUrlBase}${returnUrlBase.includes("?")?"&":"?"}checkout_session_id={CHECKOUT_SESSION_ID}`;const session=await client.checkout.sessions.create({mode:"setup",currency:"jpy",locale:"ja",customer:customerId,client_reference_id:u.id,metadata,ui_mode:"embedded",return_url:returnUrl,redirect_on_completion:"if_required",managed_payments:{enabled:false}} as Stripe.Checkout.SessionCreateParams);if(!session.client_secret)return reply.code(502).send({error:"Stripeの埋め込み決済を開始できませんでした。時間をおいてもう一度お試しください。"});return{clientSecret:session.client_secret,publishableKey,completionUrl};}const params={mode:"setup" as const,currency:"jpy" as const,locale:"ja" as const,customer:customerId,success_url:completionUrl,cancel_url:isCreditShortage?billingReturnUrl(req.body.returnPath,"/billing",{creditCard:"cancel"}):billingReturnUrl(undefined,"/billing",{}),client_reference_id:u.id,metadata,managed_payments:{enabled:false}};const session=await client.checkout.sessions.create(params as Stripe.Checkout.SessionCreateParams);return{url:session.url};}catch(e:any){req.log.error({err:e,userId:u.id,mode},"failed to create payment method setup session");return reply.code(502).send({error:"Stripeでカード登録ページを開けませんでした。時間をおいてもう一度お試しください。"});}
});
app.put("/api/billing/auto-reload",async(req:any,reply)=>{
  const u=await signedIn(req,reply);if(!u)return;if(!(await currentPlanForUser(u.id,true))?.hasAccess)return reply.code(402).send({error:"自動チャージは月額プランの契約後にご利用いただけます。"});const context=await billingContext(u.id);if(!context)return reply.code(503).send({error:"決済設定がありません"});const {stripe:client,packCatalog:packs,mode,settings,customerId}=context;const b=req.body as any;const enabled=Boolean(b.enabled);if(enabled&&mode==="test")return reply.code(409).send({error:"テストモードでは自動チャージを設定できません。"});const armAfterPurchase=enabled&&b.armAfterPurchase===true;const armed=enabled&&!armAfterPurchase;const threshold=Math.max(0,Math.min(Number(b.threshold)||5000,100000));const pack=packs.find(x=>x.key===b.packKey)??packs[0];if(enabled){if(!customerId)return reply.code(409).send({error:"自動チャージの前に、お支払い方法を登録してください"});const customer=await client.customers.retrieve(customerId);const defaultPm=customer.deleted?null:customer.invoice_settings.default_payment_method;if(!defaultPm)return reply.code(409).send({error:"自動チャージの前に、Stripeでお支払い方法を登録してください"});if(!pack?.priceId)return reply.code(503).send({error:"クレジットパックがまだ決済準備中です"});}await db.insert(billingSettings).values({userId:u.id,autoReloadEnabled:enabled,autoReloadArmed:armed,reloadThreshold:threshold,reloadPriceId:enabled?pack?.priceId??null:settings?.reloadPriceId??null}).onConflictDoUpdate({target:billingSettings.userId,set:{autoReloadEnabled:enabled,autoReloadArmed:armed,reloadThreshold:threshold,reloadPriceId:enabled?pack?.priceId??null:settings?.reloadPriceId??null,updatedAt:new Date()}});return{enabled,armed,threshold,packKey:pack?.key??"credits_2000"};
});
app.post("/api/billing/portal",async(req:any,reply)=>{
  const u=await signedIn(req,reply);if(!u)return;const context=await billingContext(u.id);if(!context)return reply.code(503).send({error:"決済設定がありません"});if(!context.customerId)return reply.code(404).send({error:"契約情報がありません"});try{const configuration=await adSurfPortalConfiguration(context.stripe,context.planCatalog);const session=await context.stripe.billingPortal.sessions.create({customer:context.customerId,configuration,return_url:`${apiOrigin}/billing`,locale:"ja"});return{url:session.url};}catch(e:any){req.log.error({err:e,userId:u.id,mode:context.mode},"failed to create managed billing portal session");return reply.code(502).send({error:"契約管理ページを開けませんでした。料金ページからプラン変更をお試しください。"});}
});
app.post("/api/billing/webhook",{config:{rawBody:true}},async(req:any,reply)=>{
  const signature=req.headers["stripe-signature"];const raw=(req as any).rawBody;const secrets:{mode:StripeMode;value:string}[]=[];if(process.env.STRIPE_WEBHOOK_SECRET)secrets.push({mode:"live",value:process.env.STRIPE_WEBHOOK_SECRET});const testWebhookSecret=await getManagedSecret("stripe-test-webhook-secret");if(testWebhookSecret)secrets.push({mode:"test",value:testWebhookSecret});if(!secrets.length)return reply.code(503).send();
  let event:Stripe.Event|null=null;let eventMode:StripeMode="live";let verifyError:any;
  for(const candidate of secrets){const client=await stripeForMode(candidate.mode);if(!client)continue;try{const verified=client.webhooks.constructEvent(raw,signature,candidate.value);if(Boolean(verified.livemode)!==(candidate.mode==="live"))continue;event=verified;eventMode=candidate.mode;break;}catch(error){verifyError=error;}}
  if(!event){app.log.warn({err:verifyError},"Stripe webhook signature did not match a configured mode");return reply.code(400).send({error:"Webhook署名を確認できません"});}
  const client=await stripeForMode(eventMode);if(!client)return reply.code(503).send();const catalogs=await catalogsForMode(eventMode,client);const plans=catalogs.plans;const packs=catalogs.packs;
  try{
    if(event.type==="checkout.session.completed"){
      const session=event.data.object as Stripe.Checkout.Session;const uid=session.metadata?.userId??session.client_reference_id;const customerId=typeof session.customer==="string"?session.customer:session.customer?.id;
      if(uid&&session.mode==="setup"&&session.setup_intent&&customerId){const setupIntent=await client.setupIntents.retrieve(String(session.setup_intent));if(setupIntent.payment_method){await client.customers.update(customerId,{invoice_settings:{default_payment_method:String(setupIntent.payment_method)}});const customerField=eventMode==="test"?"stripeTestCustomerId":"stripeCustomerId";await db.insert(billingSettings).values({userId:uid,[customerField]:customerId,...(eventMode==="test"?{stripeMode:eventMode}:{})}).onConflictDoUpdate({target:billingSettings.userId,set:{[customerField]:customerId,updatedAt:new Date()}});}}
      if(session.mode==="subscription"&&session.subscription&&customerId){try{const subscription=await client.subscriptions.retrieve(String(session.subscription));await cancelLegacyPlanTrials(customerId,subscription.id,client,plans);const methodId=await subscriptionPaymentMethod(subscription,client);if(methodId)await ensureCustomerDefaultPaymentMethod(customerId,methodId,client);}catch(error){app.log.warn({err:error,sessionId:session.id,mode:eventMode},"failed to copy subscription card to customer");}}
    }
    if(event.type==="invoice.paid"){
      const invoice=event.data.object as Stripe.Invoice;const subscriptionRef=(invoice as any).subscription??(invoice as any).parent?.subscription_details?.subscription;const subscriptionId=typeof subscriptionRef==="string"?subscriptionRef:subscriptionRef?.id??null;
      if(subscriptionId){const subscription:any=await client.subscriptions.retrieve(subscriptionId);const invoiceCustomer=typeof invoice.customer==="string"?invoice.customer:invoice.customer?.id;if(invoiceCustomer){try{const methodId=await paymentMethodFromInvoice(String(invoice.id),client)??paymentMethodId(subscription.default_payment_method);if(methodId)await ensureCustomerDefaultPaymentMethod(invoiceCustomer,methodId,client);}catch(error){app.log.warn({err:error,invoiceId:invoice.id},"failed to copy subscription card to customer");}}
        const uid=subscription.metadata.userId;const price=subscription.items.data[0]?.price.id;const plan=plans.find(x=>x.priceId===price);const periodEnd=Number(subscription.current_period_end??subscription.items.data[0]?.current_period_end??Math.floor(Date.now()/1000)+30*24*60*60);const expiresAt=new Date(periodEnd*1000);if(uid&&plan&&subscription.status==="active"&&(invoice.billing_reason==="subscription_create"||invoice.billing_reason==="subscription_cycle"))await db.insert(creditLedger).values({userId:uid,amount:plan.credits,kind:"monthly_grant",creditBucket:"monthly",expiresAt,description:`${plan.name} 月間クレジット`,idempotencyKey:`invoice:${invoice.id}`}).onConflictDoNothing();if(uid&&plan&&subscription.status==="active")await grantPlanChangeCredits(invoice,subscription,uid,plan,plans);
      }
    }
    if(event.type==="payment_intent.succeeded"){
      const intent=event.data.object as Stripe.PaymentIntent;const uid=intent.metadata.userId;const amount=Number(intent.metadata.credits??0);if(uid&&amount>0){const automatic=intent.metadata.automaticReload==="true";await db.insert(creditLedger).values({userId:uid,amount,kind:automatic?"auto_reload":"purchase",creditBucket:"pack",description:automatic?"クレジット自動チャージ":"クレジットパック購入",idempotencyKey:`payment-intent:${intent.id}`}).onConflictDoNothing();if(eventMode==="live"&&!automatic&&packs.some(pack=>pack.key===intent.metadata.productKey))await db.update(billingSettings).set({autoReloadArmed:true,updatedAt:new Date()}).where(and(eq(billingSettings.userId,uid),eq(billingSettings.autoReloadEnabled,true)));}
    }
    if(event.type==="invoice.payment_failed"){
      const invoice=event.data.object as Stripe.Invoice;const customerId=typeof invoice.customer==="string"?invoice.customer:invoice.customer?.id;if(eventMode==="live"&&customerId){const [settings]=await db.select().from(billingSettings).where(eq(billingSettings.stripeCustomerId,customerId));if(settings)await db.update(billingSettings).set({autoReloadEnabled:false,updatedAt:new Date()}).where(eq(billingSettings.userId,settings.userId));}
    }
    return{received:true};
  }catch(error:any){app.log.error({err:error,eventType:event.type,mode:eventMode},"Stripe webhook handling failed");return reply.code(500).send({error:"Webhookの処理に失敗しました"});}
});

const port=Number(process.env.PORT??process.env.API_PORT??3100);

await registerChatRoutes(app, { signedInForProjectAccess, s3, bucket });
export { app };
if (process.argv[1] && process.argv[1].endsWith("server.js")) await app.listen({port,host:"0.0.0.0"});
