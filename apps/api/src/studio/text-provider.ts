import {reserveTestCall,settleTestCall} from "./test-budget.js";
import {StudioError} from './domain.js';
export type TextRequest={instructions:string;text:string;images:{url:string}[];maxTokens:number};
// Only reviewed model/routes may be added. A known name with an incompatible
// API must not silently fall back to the old Responses adapter.
export function compileTextRequest(model:string,input:TextRequest){
 if(!['claude-sonnet-5','gpt-5-6-sol'].includes(model))throw new StudioError(503,'This text model has no verified bounded adapter');
 if(!Number.isInteger(input.maxTokens)||input.maxTokens<128||input.maxTokens>8192)throw new StudioError(400,'Invalid output token limit');
 if(input.images.length>8)throw new StudioError(400,'Too many source images');
 if(Buffer.byteLength(input.instructions+input.text,'utf8')>120000)throw new StudioError(400,'Production context exceeds the reviewed input budget');
 if(model==='gpt-5-6-sol'){
  const images=input.images.map(i=>{const u=new URL(i.url);if(u.protocol!=='https:')throw new StudioError(400,'Image reference must use HTTPS');return {type:'input_image',image_url:u.href}});
  // Kie documents no output-limit field here. Reserve against the entire
  // 272K context on both sides, using the higher cache-write input price.
  return {url:'https://api.kie.ai/codex/v1/responses',payload:{model,stream:false,reasoning:{effort:'low'},input:[{role:'user',content:[{type:'input_text',text:input.instructions+'\n\n'+input.text},...images]}]}};
 }
 const blocks=input.images.map(i=>{const u=new URL(i.url);if(u.protocol!=='https:')throw new StudioError(400,'Image reference must use HTTPS');return {type:'image',source:{type:'url',url:u.href}}});
 // Messages image blocks follow the upstream primary vision contract. Kie proxy
 // compatibility remains an explicit live-validation gate, not a proven fact.
 return {url:'https://api.kie.ai/claude/v1/messages',payload:{model,stream:false,thinkingFlag:false,max_tokens:input.maxTokens,messages:[{role:'user',content:blocks.length?[{type:'text',text:input.instructions+'\n\n'+input.text},...blocks]:input.instructions+'\n\n'+input.text}]}};
}
export async function requestText(key:string,model:string,input:TextRequest,fetcher:typeof fetch=fetch){
 const request=compileTextRequest(model,input);const config=process.env.STUDIO_TEXT_CALL_CAP_VERIFIED==='true'?Number(process.env.STUDIO_TEXT_CALL_MAX_MICROUSD):NaN;
 const spending=await reserveTestCall('text',model,config);const r=await fetcher(request.url,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify(request.payload),signal:AbortSignal.timeout(120000)});const body:any=await r.json().catch(()=>null);
 if(!r.ok||!body||body.error||body.code&&Number(body.code)!==200)throw new Error(`Text provider response rejected (HTTP ${r.status}, code ${String(body?.code??body?.error?.type??'none').slice(0,80)}, message ${String(body?.msg??body?.error?.message??'unavailable').replace(/https?:\/\/\S+/g,'[url]').slice(0,300)}). Reconcile before retrying.`);
 const result=body.data??body;const credits=Number(result.credits_consumed??body.credits_consumed);
 if(!Number.isFinite(credits)||credits<0)throw new Error('Text provider usage could not be verified');
 await settleTestCall(spending,credits);
 const text=(model==='gpt-5-6-sol'?(result.output??[]).filter((x:any)=>x.type==='message').flatMap((x:any)=>x.content??[]).map((x:any)=>({...x,type:x.type==='output_text'?'text':x.type})):result.content??[]).filter((c:any)=>c.type==='text').map((c:any)=>c.text).join('');if(!text.trim())throw new Error('Text provider returned no text');
 const outputTokens=Number(result.usage?.output_tokens);if(!Number.isFinite(outputTokens)||outputTokens>(model==='gpt-5-6-sol'?272000:input.maxTokens))throw new Error('Output token enforcement could not be verified');
 if(model==='gpt-5-6-sol'&&result.status!=='completed')throw new Error('Text provider response incomplete');
 return {text,credits,usage:result.usage,stopReason:result.stop_reason};
}
