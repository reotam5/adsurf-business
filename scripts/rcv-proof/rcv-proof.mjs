import postgres from 'postgres';
import {randomUUID} from 'node:crypto';
const sql=postgres(process.env.DATABASE_URL,{max:3});
const cmd=process.argv[2];
if(cmd==='fixture'){
 const user='rcv-isolated-user';
 await sql`INSERT INTO "user"(id,name,email,email_verified) VALUES(${user},'RCV mock','rcv@example.invalid',true) ON CONFLICT DO NOTHING`;
 const wf=randomUUID(),run=randomUUID(),quote=randomUUID(),ticket=randomUUID();
 const node={id:'llm-1',type:'studio',position:{x:0,y:0},data:{kind:'llm',label:'Recovery proof',modelId:'deepseek-v4-1-flash',prompt:'mock recovery proof'}};
 await sql`INSERT INTO studio_workflows(id,owner_id,name,graph) VALUES(${wf},${user},'RCV isolated mock',${sql.json({nodes:[node],edges:[]})})`;
 await sql`INSERT INTO studio_billing_quotes(id,user_id,workflow_id,node_id,model_id,kie_credits,credits,expires_at) VALUES(${quote},${user},${wf},'llm-1','deepseek-v4-1-flash',0,0,now()+interval '1 hour')`;
 await sql`INSERT INTO studio_billing_tickets(id,quote_id,user_id,idempotency_key) VALUES(${ticket},${quote},${user},${ticket})`;
 await sql`INSERT INTO studio_node_runs(id,workflow_id,node_id,user_id,node_type,model_id,quote_id,ticket_id,status,billing_status,idempotency_key,request_snapshot) VALUES(${run},${wf},'llm-1',${user},'llm','deepseek-v4-1-flash',${quote},${ticket},'queued','authorized',${run},${sql.json({endpoint:'mock://chat',providerId:'deepseek-v4-1-flash',prompt:'mock recovery proof',images:[]})})`;
 console.log(run);
}else if(cmd==='read'){
 console.log(JSON.stringify(await sql`SELECT id,status,billing_status,credits_charged,usage_pending,claimed_by,claim_expires_at,output FROM studio_node_runs WHERE id::text=${process.argv[3]}`));
}else if(cmd==='expire'){
 await sql`UPDATE studio_node_runs SET claim_expires_at=now()-interval '1 second' WHERE id::text=${process.argv[3]}`;
}else if(cmd==='receiptlock'){
 const [row]=await sql`SELECT ticket_id FROM studio_node_runs WHERE id::text=${process.argv[3]}`;
 await sql.begin(async tx=>{await tx`SELECT id FROM studio_billing_tickets WHERE id=${row.ticket_id} FOR UPDATE`;console.log('LOCKED');await tx`SELECT pg_sleep(45)`;});
}else if(cmd==='recfixtures'){
 const [wf]=await sql`SELECT id,owner_id FROM studio_workflows LIMIT 1`;
 for(const mode of ['none','ambiguous']){
 const id=randomUUID();await sql`INSERT INTO studio_node_runs(id,workflow_id,node_id,user_id,node_type,model_id,status,billing_status,usage_pending,idempotency_key,updated_at) VALUES(${id},${wf.id},${mode},${wf.owner_id},'llm','deepseek-v4-1-flash','failed','reconcile',${mode==='ambiguous'},${id},now()-interval '2 minutes')`;
 console.log(mode,id);
 }
}else if(cmd==='recadvance'){
 await sql`UPDATE studio_node_runs SET updated_at=now()-interval '2 minutes',reconcile_next_at=now()-interval '1 second' WHERE billing_status='reconcile'`;
}else if(cmd==='recread'){
 console.log(JSON.stringify(await sql`SELECT node_id,billing_status,reconcile_attempts,reconcile_blocked,reconcile_reason FROM studio_node_runs WHERE node_id IN ('none','ambiguous')`));
}
await sql.end();
