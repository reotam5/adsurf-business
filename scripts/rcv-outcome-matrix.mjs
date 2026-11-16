import assert from 'node:assert/strict';
import {kieChatCompletion,KieRejected}from'../apps/api/dist/node-studio/providers/kie.js';
import{ProviderCompletedNonpublishable}from'../apps/api/dist/node-studio/providers/provider.js';
process.env.KIE_API_KEY='isolated-mock-not-a-real-key';
for(const id of ['mock-chat','deepseek-v4-1-flash']){
 for(const status of [408,500,502,503,504,524]){
  globalThis.fetch=async()=>new Response(JSON.stringify({error:{message:'synthetic gateway timeout'}}),{status});
  await assert.rejects(()=>kieChatCompletion('https://mock.invalid',id,'fixture'),e=>!(e instanceof KieRejected));
 }
 for(const status of [400,401,402,429]){
  globalThis.fetch=async()=>new Response(JSON.stringify({error:{message:'synthetic refusal'}}),{status});
  await assert.rejects(()=>kieChatCompletion('https://mock.invalid',id,'fixture'),e=>e instanceof KieRejected);
 }
}
const usage={prompt_tokens:128,completion_tokens:32,prompt_tokens_details:{cached_tokens:0}};
globalThis.fetch=async()=>new Response(JSON.stringify({choices:[{message:{content:'private partial'},finish_reason:'length'}],usage}),{status:200});
await assert.rejects(()=>kieChatCompletion('https://mock.invalid','mock-chat','fixture'),e=>e instanceof ProviderCompletedNonpublishable&&e.partialText==='private partial'&&e.usage.inputTokens===128);
globalThis.fetch=async()=>new Response(JSON.stringify({status:'incomplete',output:[{type:'message',role:'assistant',status:'incomplete',content:[{type:'output_text',text:'private partial'}]}],usage}),{status:200});
await assert.rejects(()=>kieChatCompletion('https://mock.invalid','deepseek-v4-1-flash','fixture'),e=>e instanceof ProviderCompletedNonpublishable&&e.partialText==='private partial'&&e.usage.outputTokens===32);
console.log('HTTP_OUTCOME_MATRIX_PASS: 12 ambiguous HTTP statuses never KieRejected; 8 documented refusal statuses rejected; both protocol nonpublishable partial+usage retained');process.exit(0);
