import fs from 'node:fs';import {randomUUID}from'node:crypto';
const {cookie}=JSON.parse(fs.readFileSync('/tmp/rcv-proof-session.json','utf8'));const base='http://rcv-current-api:3100';
async function call(path,body){const r=await fetch(base+path,{method:body?'POST':'GET',headers:{origin:'http://localhost:5173','content-type':'application/json',cookie},...(body?{body:JSON.stringify(body)}:{})});const d=await r.json();if(!r.ok)throw Error(path+' '+r.status+' '+JSON.stringify(d));return d;}
if(process.argv[2]==='enqueue'){
 const prompt=process.argv[3];const node={id:'llm-http',type:'studio',position:{x:100,y:100},data:{kind:'llm',label:'Current RCV proof',modelId:'deepseek-v4-1-flash',prompt}};
 const wf=(await call('/api/studio/workflows',{name:'Current RCV proof '+prompt,graph:{nodes:[node],edges:[]}})).workflow.id;
 const quote=(await call(`/api/studio/workflows/${wf}/nodes/llm-http/quote`,{})).quote;
 const run=(await call(`/api/studio/workflows/${wf}/nodes/llm-http/run`,{quoteId:quote.id,idempotencyKey:randomUUID()})).run.id;
 const state={wf,run,quote:quote.id,prompt};fs.writeFileSync('/tmp/rcv-last-case.json',JSON.stringify(state));console.log('CASE_ENQUEUED',JSON.stringify(state));
}else if(process.argv[2]==='read'){
 const {run}=JSON.parse(fs.readFileSync('/tmp/rcv-last-case.json'));console.log('CASE_READ',JSON.stringify((await call('/api/studio/runs/'+run)).run));
}
