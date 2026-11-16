import assert from 'node:assert/strict';
import {kieChatCompletion} from '../../apps/api/dist/node-studio/providers/kie.js';
process.env.KIE_API_KEY='isolated-mock-not-a-real-key';
let body;
globalThis.fetch=async url=>{assert.ok(String(url).startsWith('https://mock.invalid/'));return new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}})};
body={choices:[{message:{content:'full final answer'},finish_reason:'stop'}]};
assert.equal((await kieChatCompletion('https://mock.invalid','mock-chat','fixture')).text,'full final answer');
for(const reason of ['length','content_filter','tool_calls',undefined]){
 body={choices:[{message:{content:'partial answer'},finish_reason:reason}]};
 await assert.rejects(()=>kieChatCompletion('https://mock.invalid','mock-chat','fixture'));
}
body={status:'completed',output:[{type:'reasoning',summary:[]},{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'final only'}]}]};
assert.equal((await kieChatCompletion('https://mock.invalid','deepseek-v4-1-flash','fixture')).text,'final only');
body={status:'incomplete',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'partial'}]}]};
await assert.rejects(()=>kieChatCompletion('https://mock.invalid','deepseek-v4-1-flash','fixture'));
console.log('PROVIDER_TERMINAL_MATRIX_PASS: completed chat, 4 nonterminal chat denials, final-only Responses, incomplete denial');
process.exit(0);
