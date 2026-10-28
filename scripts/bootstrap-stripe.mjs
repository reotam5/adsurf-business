import "dotenv/config";
import Stripe from "stripe";
import { readFile, writeFile, chmod } from "node:fs/promises";

if(!process.env.STRIPE_SECRET_KEY)throw new Error("STRIPE_SECRET_KEY is missing");
if(!process.env.APP_URL)throw new Error("APP_URL is missing");
const stripe=new Stripe(process.env.STRIPE_SECRET_KEY);
const products=[
 {key:"starter",name:"AdSurf ライト",description:"月間8,000クレジット",amount:3980,credits:8000,interval:"month"},
 {key:"growth",name:"AdSurf スタンダード",description:"月間22,000クレジット",amount:9980,credits:22000,interval:"month"},
 {key:"studio",name:"AdSurf プロ",description:"月間56,000クレジット",amount:24800,credits:56000,interval:"month"},
 {key:"credits_2000",name:"AdSurf 追加クレジット 2,000",description:"AdSurfで使える2,000クレジット",amount:1300,credits:2000},
 {key:"credits_6500",name:"AdSurf 追加クレジット 6,500",description:"AdSurfで使える6,500クレジット",amount:4200,credits:6500},
 {key:"credits_24000",name:"AdSurf 追加クレジット 24,000",description:"AdSurfで使える24,000クレジット",amount:14800,credits:24000},
];
const vars={starter:"STRIPE_PRICE_STARTER_MONTHLY",growth:"STRIPE_PRICE_GROWTH_MONTHLY",studio:"STRIPE_PRICE_STUDIO_MONTHLY",credits_2000:"STRIPE_PRICE_CREDITS_2000",credits_6500:"STRIPE_PRICE_CREDITS_6000",credits_24000:"STRIPE_PRICE_CREDITS_20000"};
let current={...process.env};const lines=[];
for(const item of products){let priceId=current[vars[item.key]];if(priceId){const price=await stripe.prices.retrieve(priceId);const productId=typeof price.product==="string"?price.product:price.product.id;await stripe.products.update(productId,{name:item.name,description:item.description,tax_code:"txcd_10103001",metadata:{adsurf_product_key:item.key,app:"adsurf-business"}});const matches=price.unit_amount===item.amount&&price.currency==="jpy"&&(price.recurring?.interval??null)===(item.interval??null)&&price.metadata?.credits===String(item.credits);if(!matches){const replacement=await stripe.prices.create({product:productId,currency:"jpy",unit_amount:item.amount,tax_behavior:"inclusive",...(item.interval?{recurring:{interval:item.interval}}:{}),metadata:{adsurf_product_key:item.key,credits:String(item.credits)}},{idempotencyKey:`adsurf-business-price-${item.key}-${item.amount}-${item.credits}`});await stripe.prices.update(priceId,{active:false});current[vars[item.key]]=replacement.id;lines.push(`${vars[item.key]}=${replacement.id}`);}else await stripe.prices.update(priceId,{tax_behavior:"inclusive",metadata:{...price.metadata,adsurf_product_key:item.key,credits:String(item.credits)}});continue;}const product=await stripe.products.create({name:item.name,description:item.description,tax_code:"txcd_10103001",metadata:{adsurf_product_key:item.key,app:"adsurf-business"}},{idempotencyKey:`adsurf-business-product-${item.key}-v1`});const price=await stripe.prices.create({product:product.id,currency:"jpy",unit_amount:item.amount,tax_behavior:"inclusive",...(item.interval?{recurring:{interval:item.interval}}:{}),metadata:{adsurf_product_key:item.key,credits:String(item.credits)}},{idempotencyKey:`adsurf-business-price-${item.key}-${item.amount}-${item.credits}`});current[vars[item.key]]=price.id;lines.push(`${vars[item.key]}=${price.id}`);}
let webhookSecret=current.STRIPE_WEBHOOK_SECRET;if(!webhookSecret){const endpoint=await stripe.webhookEndpoints.create({url:`${current.APP_URL.replace(/\/$/,"")}/api/billing/webhook`,enabled_events:["checkout.session.completed","payment_intent.succeeded","invoice.paid","invoice.payment_failed"],description:"AdSurf Business billing events"},{idempotencyKey:"adsurf-business-webhook-v1"});webhookSecret=endpoint.secret;lines.push(`STRIPE_WEBHOOK_SECRET=${webhookSecret}`);}
if(lines.length){let text=await readFile(".env","utf8");for(const line of lines){const key=line.slice(0,line.indexOf("="));const re=new RegExp(`^${key}=.*$`,"m");text=re.test(text)?text.replace(re,line):`${text.trimEnd()}\n${line}\n`;}await writeFile(".env",text,{mode:0o600});await chmod(".env",0o600);}
console.log(JSON.stringify({createdOrConfigured:products.length,webhookReady:true,mode:current.STRIPE_SECRET_KEY.startsWith("sk_test_")?"test":"live"}));
