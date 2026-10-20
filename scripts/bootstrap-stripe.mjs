import "dotenv/config";
import Stripe from "stripe";
import { readFile, writeFile, chmod } from "node:fs/promises";

if(!process.env.STRIPE_SECRET_KEY)throw new Error("STRIPE_SECRET_KEY is missing");
if(!process.env.APP_URL)throw new Error("APP_URL is missing");
const stripe=new Stripe(process.env.STRIPE_SECRET_KEY);
const products=[
 {key:"starter",name:"AdSurf Starter",description:"月間4,000クレジット",amount:2980,credits:4000,interval:"month"},
 {key:"growth",name:"AdSurf Growth",description:"月間12,000クレジット",amount:7980,credits:12000,interval:"month"},
 {key:"studio",name:"AdSurf Studio",description:"月間32,000クレジット",amount:19800,credits:32000,interval:"month"},
 {key:"credits_2000",name:"AdSurf クレジット 2,000",description:"AdSurfで使える2,000クレジット",amount:1000,credits:2000},
 {key:"credits_6000",name:"AdSurf クレジット 6,000",description:"AdSurfで使える6,000クレジット",amount:3000,credits:6000},
 {key:"credits_20000",name:"AdSurf クレジット 20,000",description:"AdSurfで使える20,000クレジット",amount:10000,credits:20000},
];
const vars={starter:"STRIPE_PRICE_STARTER_MONTHLY",growth:"STRIPE_PRICE_GROWTH_MONTHLY",studio:"STRIPE_PRICE_STUDIO_MONTHLY",credits_2000:"STRIPE_PRICE_CREDITS_2000",credits_6000:"STRIPE_PRICE_CREDITS_6000",credits_20000:"STRIPE_PRICE_CREDITS_20000"};
let current={...process.env};const lines=[];
for(const item of products){let priceId=current[vars[item.key]];if(priceId){const price=await stripe.prices.retrieve(priceId);await stripe.prices.update(priceId,{tax_behavior:"inclusive"});const productId=typeof price.product==="string"?price.product:price.product.id;await stripe.products.update(productId,{name:item.name,description:item.description,tax_code:"txcd_10103001",metadata:{adsurf_product_key:item.key,app:"adsurf-business"}});continue;}const product=await stripe.products.create({name:item.name,description:item.description,tax_code:"txcd_10103001",metadata:{adsurf_product_key:item.key,app:"adsurf-business"}},{idempotencyKey:`adsurf-business-product-${item.key}-v1`});const price=await stripe.prices.create({product:product.id,currency:"jpy",unit_amount:item.amount,tax_behavior:"inclusive",...(item.interval?{recurring:{interval:item.interval}}:{}),metadata:{adsurf_product_key:item.key,credits:String(item.credits)}},{idempotencyKey:`adsurf-business-price-${item.key}-v1`});current[vars[item.key]]=price.id;lines.push(`${vars[item.key]}=${price.id}`);}
let webhookSecret=current.STRIPE_WEBHOOK_SECRET;if(!webhookSecret){const endpoint=await stripe.webhookEndpoints.create({url:`${current.APP_URL.replace(/\/$/,"")}/api/billing/webhook`,enabled_events:["checkout.session.completed","payment_intent.succeeded","invoice.paid","invoice.payment_failed"],description:"AdSurf Business billing events"},{idempotencyKey:"adsurf-business-webhook-v1"});webhookSecret=endpoint.secret;lines.push(`STRIPE_WEBHOOK_SECRET=${webhookSecret}`);}
if(lines.length){let text=await readFile(".env","utf8");for(const line of lines){const key=line.slice(0,line.indexOf("="));const re=new RegExp(`^${key}=.*$`,"m");text=re.test(text)?text.replace(re,line):`${text.trimEnd()}\n${line}\n`;}await writeFile(".env",text,{mode:0o600});await chmod(".env",0o600);}
console.log(JSON.stringify({createdOrConfigured:products.length,webhookReady:true,mode:current.STRIPE_SECRET_KEY.startsWith("sk_test_")?"test":"live"}));
