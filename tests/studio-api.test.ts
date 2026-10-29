import {test,after,before} from 'node:test';import assert from 'node:assert/strict';import Fastify from 'fastify';import postgres from 'postgres';import {randomUUID} from 'node:crypto';
const sql=postgres(process.env.DATABASE_URL!,{max:1});const project=randomUUID(),otherProject=randomUUID();let app:any;
before(async()=>{
 await sql.unsafe(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY);CREATE TABLE IF NOT EXISTS projects(id uuid PRIMARY KEY,user_id text NOT NULL REFERENCES "user"(id),name text NOT NULL,product_description text,business_url text);CREATE TABLE IF NOT EXISTS assets(id uuid PRIMARY KEY,project_id uuid NOT NULL,user_id text NOT NULL,content_type text);CREATE TABLE IF NOT EXISTS generations(id uuid PRIMARY KEY,project_id uuid NOT NULL,user_id text NOT NULL,state text,output_key text);`);
 await sql.unsafe(`
CREATE TABLE IF NOT EXISTS studio_projects (project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,revision integer NOT NULL DEFAULT 0,document jsonb NOT NULL,updated_at timestamp NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS studio_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,request_id uuid NOT NULL,revision integer NOT NULL,action text NOT NULL,created_at timestamp NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS studio_event_request_idx ON studio_events(project_id,request_id);
CREATE TABLE IF NOT EXISTS studio_tasks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,request_id uuid NOT NULL,base_revision integer NOT NULL,kind text NOT NULL,state text NOT NULL DEFAULT 'queued',input jsonb NOT NULL,output jsonb,error text,provider_credits text,created_at timestamp NOT NULL DEFAULT now(),updated_at timestamp NOT NULL DEFAULT now());
CREATE TABLE credit_ledger(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id text NOT NULL,project_id uuid,generation_id uuid,amount integer NOT NULL,kind text NOT NULL,description text,credit_bucket text,expires_at timestamp,reservation_key text,idempotency_key text UNIQUE,created_at timestamp NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS studio_task_request_idx ON studio_tasks(project_id,request_id);
`);
 await sql`INSERT INTO "user" (id) VALUES ('fixture-owner'),('fixture-other') ON CONFLICT DO NOTHING`;await sql`INSERT INTO projects(id,user_id,name) VALUES(${project},'fixture-owner','Fixture'),(${otherProject},'fixture-other','Other')`;
 const {registerStudioRoutes}=await import('../apps/api/src/studio/routes.ts');app=Fastify();registerStudioRoutes(app,async(req)=>req.headers['x-user']==='fixture-other'?{id:'fixture-other'}:{id:'fixture-owner'});await app.ready();
});
after(async()=>{await app?.close();await sql.end();const {sql:dbSql}=await import('../apps/api/src/db/index.ts');await dbSql.end()});
const call=(operation:any,expectedRevision:number,requestId=randomUUID())=>app.inject({method:'POST',url:`/api/projects/${project}/studio/commands`,payload:{requestId,expectedRevision,operation}});
test('transactional idempotency, concurrency, tenant ownership and media validation',async()=>{
 const req=randomUUID(),op={action:'save',kind:'story',content:{title:'First story',description:'Visual story',prompt:''},dependencyIds:[]};
 const first=await call(op,0,req);assert.equal(first.statusCode,200);assert.equal(first.json().revision,1);assert.equal(first.json().nodes.length,1);
 const retry=await call(op,0,req);assert.equal(retry.statusCode,200);assert.equal(retry.json().replayed,true);assert.equal(retry.json().nodes.length,1);
 const results=await Promise.all([call({...op,content:{...op.content,title:'A'}},1),call({...op,content:{...op.content,title:'B'}},1)]);assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409]);
 const denied=await app.inject({method:'GET',url:`/api/projects/${otherProject}/studio`});assert.equal(denied.statusCode,404);
 const foreignId=randomUUID();await sql`INSERT INTO assets(id,project_id,user_id,content_type) VALUES(${foreignId},${otherProject},'fixture-other','image/png')`;
 const media=await call({action:'save',kind:'prop',content:{title:'Foreign',description:'',prompt:'',assetId:foreignId},dependencyIds:[]},2);assert.equal(media.statusCode,400);
 const state=(await app.inject({method:'GET',url:`/api/projects/${project}/studio`})).json();assert.equal(state.revision,2);assert.equal(state.nodes.length,2);
 const off=await app.inject({method:'POST',url:`/api/projects/${project}/studio/assistant`,payload:{requestId:randomUUID(),expectedRevision:2,message:'Help',quoteToken:'disabled-fixture'}});assert.equal(off.statusCode,503);assert.equal(off.json().code,'STUDIO_AI_DISABLED');
});

test('quote approval binds request and message, atomically reserves once, and caps settlement',async()=>{
 const project2=randomUUID();await sql`INSERT INTO projects(id,user_id,name) VALUES(${project2},'fixture-owner','Billing fixture')`;await sql`INSERT INTO credit_ledger(user_id,amount,kind,credit_bucket) VALUES('fixture-owner',1000,'fixture','pack')`;
 process.env.STUDIO_QUOTE_SECRET='fixture-test-signing-secret-012345678901234567';
 const card={version:'fixture',verifiedAt:new Date().toISOString(),sourceUrls:['https://fixture.test'],assistantMaxProviderCredits:2,imageProviderCredits:20,promptAuthorMaxProviderCredits:3,videoProviderCreditsPerSecond:10,providerCreditUsd:.005,usdToJpy:180,appCreditYen:.5,marginMultiplier:2.5,expiresAt:new Date(Date.now()+3600000).toISOString()};process.env.STUDIO_PRICE_CARD=JSON.stringify(card);process.env.STUDIO_AI_ENABLED='true';
 const requestId=randomUUID(),message='Create a visual story';const base=`/api/projects/${project2}/studio`;
 const price=await app.inject({method:'POST',url:base+'/quotes',payload:{kind:'assistant',revision:0,requestId,message}});assert.equal(price.statusCode,200);assert.equal(price.json().appCredits,9);
 const payload={requestId,expectedRevision:0,message,quoteToken:price.json().quoteToken};
 const tampered=await app.inject({method:'POST',url:base+'/assistant',payload:{...payload,message:'A different paid request'}});assert.equal(tampered.statusCode,409);
 const first=await app.inject({method:'POST',url:base+'/assistant',payload});assert.equal(first.statusCode,202);const again=await app.inject({method:'POST',url:base+'/assistant',payload});assert.equal(again.json().taskId,first.json().taskId);
 const [balance]=await sql`SELECT sum(amount)::int AS balance FROM credit_ledger WHERE user_id='fixture-owner'`;assert.equal(balance.balance,991);
 const [stored]=await sql`SELECT * FROM studio_tasks WHERE id=${first.json().taskId}`;const {settleStudioTask}=await import('../apps/api/src/studio/billing.ts');const task={...stored,userId:stored.user_id,projectId:stored.project_id} as any;
 const settlement=await settleStudioTask(task,20);assert.equal(settlement.chargeAmount,9);assert.equal(settlement.overrun,true);await settleStudioTask(task,20);const [after]=await sql`SELECT sum(amount)::int AS balance FROM credit_ledger WHERE user_id='fixture-owner'`;assert.equal(after.balance,991);
 assert.equal((await app.inject({method:'POST',url:base+'/quotes',headers:{'x-user':'fixture-other'},payload:{kind:'assistant',revision:0,requestId:randomUUID(),message}})).statusCode,404);
 process.env.STUDIO_AI_ENABLED='false';
});

test('assistant and manual typed editor commands apply the same timeline with ownership and validation',async()=>{
 const [state]=await sql`SELECT document,revision FROM studio_projects WHERE project_id=${project}`;const doc=state.document;const clip={id:'source-clip',kind:'clip',label:'Clip',currentVersion:1,approvedVersion:1,revisions:[{version:1,content:{title:'Clip',description:'',prompt:'',duration:4},dependencies:{},origin:'manual',createdAt:new Date().toISOString()}]};const composition={width:480,height:854,fps:30,segments:[{id:'seg',clipNodeId:clip.id,clipVersion:1,start:0,trimStart:0,duration:4,volume:0,transition:'cut'}],overlays:[],music:null};doc.nodes.push(clip,{id:'edit',kind:'composition',label:'Edit',currentVersion:1,approvedVersion:1,revisions:[{version:1,content:{title:'Edit',description:'',prompt:'',composition},dependencies:{[clip.id]:1},origin:'manual',createdAt:new Date().toISOString()}]});await sql`UPDATE studio_projects SET document=${sql.json(doc)} WHERE project_id=${project}`;
 const result=await call({action:'save',id:'edit',kind:'composition',content:{title:'Edit',description:'',prompt:'',composition},dependencyIds:[clip.id],editorActions:[{type:'split',id:'seg',time:2,newId:'seg2'},{type:'clip-volume',id:'seg2',volume:.25},{type:'add-text',id:'overlay',text:'Coffee time',start:0,duration:2}]},Number(state.revision));assert.equal(result.statusCode,200);const edit=result.json().nodes.find((n:any)=>n.id==='edit').content.composition;assert.equal(edit.segments.length,2);assert.equal(edit.segments[1].volume,.25);assert.equal(edit.overlays[0].text,'Coffee time');assert.equal(edit.segments[1].trimStart,2);
 const bad=await call({action:'save',id:'edit',kind:'composition',content:{title:'Edit',description:'',prompt:'',composition:edit},dependencyIds:[clip.id],editorActions:[{type:'clip-update',id:'seg2',duration:100}]},Number(state.revision)+1);assert.equal(bad.statusCode,400);
 const inserted=await call({action:'save',id:'edit',kind:'composition',content:{title:'Edit',description:'',prompt:'',composition:edit},dependencyIds:[clip.id],editorActions:[{type:'insert-clip',id:'inserted',clipNodeId:clip.id,clipVersion:1,duration:2,targetStart:0}]},Number(state.revision)+1);assert.equal(inserted.statusCode,200);assert.equal(inserted.json().nodes.find((n:any)=>n.id==='edit').content.composition.segments.length,3);
 const foreign=await call({action:'save',id:'edit',kind:'composition',content:{title:'Edit',description:'',prompt:'',composition:edit},dependencyIds:[clip.id],editorActions:[{type:'insert-clip',id:'foreign',clipNodeId:'not-in-this-project',clipVersion:1,duration:2,targetStart:0}]},Number(state.revision)+2);assert.notEqual(foreign.statusCode,200);
});
