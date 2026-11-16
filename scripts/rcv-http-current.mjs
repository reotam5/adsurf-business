import postgres from 'postgres';
import {randomUUID,randomBytes} from 'node:crypto';
const db=postgres(process.env.DATABASE_URL,{max:2});
const base=process.env.RCV_TEST_API_URL??'http://adsurf-rcv-test-api:3100';
const email=`rcv-${randomUUID()}@example.invalid`;
const password=randomBytes(24).toString('base64url'); // disposable isolated mock account, never logged/stored by test
async function call(path,body,cookie){const r=await fetch(base+path,{method:body?'POST':'GET',headers:{origin:'http://localhost:5173','content-type':'application/json',...(cookie?{cookie}:{})},...(body?{body:JSON.stringify(body)}:{})});const data=await r.json();if(!r.ok)throw new Error(`${path} ${r.status} ${JSON.stringify(data)}`);return {data,cookie:r.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ')};}
const signup=await call('/api/auth/sign-up/email',{name:'RCV isolated HTTP',email,password});
const uid=signup.data.user.id;
await db`UPDATE "user" SET email_verified=true WHERE id=${uid}`; // synthetic email verification fixture, no outbound mail
await db`INSERT INTO studio_billing_customers(user_id,stripe_test_customer_id) VALUES(${uid},'cus_mock_rcv')`;
// Synthetic grant in isolated DB only, follows normal lots+ledger consistency.
await db`INSERT INTO studio_billing_ledger(user_id,idempotency_key,entry_type,amount,lot,ref_type,ref_id) VALUES(${uid},${randomUUID()},'adjustment_manual',100,'pack','test_fixture',${uid})`;
await db`INSERT INTO studio_billing_lots(user_id,lot,balance) VALUES(${uid},'pack',100)`;
const auth=await call('/api/auth/sign-in/email',{email,password});
if(!auth.cookie)throw new Error('normal sign-in returned no cookie');
const node={id:'llm-http',type:'studio',position:{x:100,y:100},data:{kind:'llm',label:'RCV HTTP proof',modelId:'deepseek-v4-1-flash',prompt:process.env.RCV_TEST_PROMPT??'[slow193] RCV authenticated HTTP original answer'}};
const w=await call('/api/studio/workflows',{name:'RCV HTTP proof',graph:{nodes:[node],edges:[]}},auth.cookie);
const wf=w.data.workflow.id;
const quote=await call(`/api/studio/workflows/${wf}/nodes/llm-http/quote`,{},auth.cookie);
const started=await call(`/api/studio/workflows/${wf}/nodes/llm-http/run`,{quoteId:quote.data.quote.id,idempotencyKey:randomUUID()},auth.cookie);
const run=started.data.run.id; await import('node:fs').then(fs=>fs.writeFileSync('/tmp/rcv-proof-session.json',JSON.stringify({cookie:auth.cookie,wf,run,uid}),{mode:0o600}));
console.log('HTTP_ENQUEUED',JSON.stringify({wf,run,quote:quote.data.quote.id}));
for(let i=0;i<300;i++){
 try{
 const read=await call(`/api/studio/runs/${run}`,null,auth.cookie);
 if(read.data.run.status==='succeeded'){
 const history=await call(`/api/studio/workflows/${wf}/nodes/llm-http/runs`,null,auth.cookie);
 console.log('HTTP_SUCCEEDED',JSON.stringify({run:read.data.run,versions:history.data.runs.length}));
 break;
 }
 if(['failed','recovery_required'].includes(read.data.run.status))throw new Error(JSON.stringify(read.data.run));
 }catch(e){if(i>295)throw e;}
 await new Promise(r=>setTimeout(r,1000));
}
await db.end();
