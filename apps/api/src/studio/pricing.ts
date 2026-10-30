import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {StudioError} from './domain.js';
// A deployment must configure a verified price card. Missing/invalid prices block
// billing rather than falling back to an invented estimate or zero-cost call.
export const priceCardSchema=z.object({version:z.string().min(1),textModel:z.string().min(1).optional(),imageModel:z.string().min(1).optional(),videoModel:z.string().min(1).optional(),verifiedAt:z.string().datetime(),sourceUrls:z.array(z.string().url()).min(1),assistantMaxProviderCredits:z.number().positive(),assetQualityMaxRepairs:z.literal(1).optional(),assetReviewMaxProviderCredits:z.number().positive().optional(),imageProviderCredits:z.number().positive(),promptAuthorMaxProviderCredits:z.number().positive(),videoProviderCreditsPerSecond:z.number().positive().optional(),providerCreditUsd:z.number().positive(),usdToJpy:z.number().positive(),appCreditYen:z.number().positive(),marginMultiplier:z.number().min(1),expiresAt:z.string().datetime()}).strict();
export type PriceCard=z.infer<typeof priceCardSchema>;
export type Quote={version:1;projectId:string;userId:string;kind:'assistant'|'image'|'video';model?:string;promptAuthorModel?:string;requestId:string;messageHash?:string;nodeId?:string;revision:number;duration?:number;aspectRatio?:"9:16"|"16:9";speechRequested?:boolean;assetQuality?:{maxRepairs:1;reviewMaxProviderCredits:number};providerCreditCap:number;appCredits:number;priceCardVersion:string;expiresAt:string;nonce:string};
export function getStudioPriceCard():PriceCard{
 let parsed:unknown;try{parsed=JSON.parse(process.env.STUDIO_PRICE_CARD??'null')}catch{throw new StudioError(503,'料金表を確認中です。確定するまで生成は開始されません。')}
 const result=priceCardSchema.safeParse(parsed);if(!result.success||new Date(result.data.expiresAt).getTime()<=Date.now())throw new StudioError(503,'料金表の確認が必要です。生成はまだ開始されません。');const card=result.data;
 if(!card.textModel||card.textModel!==(process.env.KIE_TEXT_MODEL??'claude-sonnet-5')||card.imageModel!=='nano-banana-pro'||card.videoModel!=='bytedance/seedance-2')throw new StudioError(503,'Model selection and verified rate card do not match');return card;
}
export function quoteCredits(card:PriceCard,kind:Quote['kind'],duration?:number){
 if(kind==='video'&&!card.videoProviderCreditsPerSecond)throw new StudioError(503,'Video pricing is not configured');
 if(kind==='video'&&(!Number.isInteger(duration)||(duration??0)<4||(duration??0)>15))throw new StudioError(400,'Unsupported scene duration');
 const model=kind==='assistant'?(card.textModel??'claude-sonnet-5'):kind==='image'?(card.imageModel??'nano-banana-pro'):(card.videoModel??'bytedance/seedance-2');
 const assetQuality=kind==='image'&&card.assetQualityMaxRepairs===1&&card.assetReviewMaxProviderCredits?{maxRepairs:1 as const,reviewMaxProviderCredits:card.assetReviewMaxProviderCredits}:undefined;
 const providerCreditCap=(assetQuality?card.promptAuthorMaxProviderCredits+card.imageProviderCredits+2*assetQuality.reviewMaxProviderCredits:0)+(kind==='assistant'?card.assistantMaxProviderCredits:card.promptAuthorMaxProviderCredits+(kind==='image'?card.imageProviderCredits:card.videoProviderCreditsPerSecond!*duration!));
 return {...(assetQuality?{assetQuality}:{}),model,promptAuthorModel:card.textModel??'claude-sonnet-5',providerCreditCap,appCredits:Math.ceil(providerCreditCap*card.providerCreditUsd*card.usdToJpy/card.appCreditYen*card.marginMultiplier)};
}
const quoteSchema=z.object({version:z.literal(1),projectId:z.string().uuid(),userId:z.string(),kind:z.enum(['assistant','image','video']),model:z.string().optional(),promptAuthorModel:z.string().optional(),requestId:z.string().uuid(),messageHash:z.string().optional(),nodeId:z.string().optional(),revision:z.number().int().min(0),duration:z.number().optional(),aspectRatio:z.enum(["9:16","16:9"]).optional(),speechRequested:z.boolean().optional(),assetQuality:z.object({maxRepairs:z.literal(1),reviewMaxProviderCredits:z.number().positive()}).strict().optional(),providerCreditCap:z.number().positive(),appCredits:z.number().int().positive(),priceCardVersion:z.string(),expiresAt:z.string().datetime(),nonce:z.string().uuid()}).strict();
export function signQuote(quote:Quote,secret:string){if(secret.length<32)throw new StudioError(503,'Quote signing is not configured');const data=Buffer.from(JSON.stringify(quote)).toString('base64url');return `${data}.${createHmac('sha256',secret).update(data).digest('base64url')}`}
export function verifyQuote(token:string,secret:string,expected:{projectId:string;userId:string;kind:Quote['kind'];requestId:string;messageHash?:string;nodeId?:string;revision:number;duration?:number;aspectRatio?:'9:16'|'16:9';speechRequested?:boolean},card:PriceCard):Quote{
 if(secret.length<32||token.length>8000)throw new StudioError(400,'Invalid quote');const [data,signature,extra]=token.split('.');if(!data||!signature||extra)throw new StudioError(400,'Invalid quote');
 const actual=Buffer.from(signature,'base64url'),correct=createHmac('sha256',secret).update(data).digest();if(actual.length!==correct.length||!timingSafeEqual(actual,correct))throw new StudioError(400,'Invalid quote signature');
 let value:unknown;try{value=JSON.parse(Buffer.from(data,'base64url').toString())}catch{throw new StudioError(400,'Invalid quote')};const parsed=quoteSchema.safeParse(value);if(!parsed.success)throw new StudioError(400,'Invalid quote');const quote=parsed.data;
 if(new Date(quote.expiresAt).getTime()<=Date.now()||quote.priceCardVersion!==card.version)throw new StudioError(409,'料金の有効期限が切れました。もう一度確認してください。');
 for(const key of ['projectId','userId','kind','requestId','messageHash','nodeId','revision','duration','aspectRatio','speechRequested'] as const)if(quote[key]!==expected[key])throw new StudioError(409,'内容が変わりました。新しい料金を確認してください。');
 const costs=quoteCredits(card,quote.kind,quote.duration);if(JSON.stringify(quote.assetQuality)!==JSON.stringify(costs.assetQuality)||quote.appCredits!==costs.appCredits||quote.providerCreditCap!==costs.providerCreditCap||quote.model!==costs.model||quote.promptAuthorModel!==costs.promptAuthorModel)throw new StudioError(409,'料金表が更新されました。もう一度確認してください。');return quote;
}

export const studioMessageHash=(text:string,assetIds:string[]=[])=>createHash("sha256").update(JSON.stringify({message:text.trim(),assetIds})).digest("hex");
