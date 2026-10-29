import {test,after,before} from 'node:test';import assert from 'node:assert/strict';import Fastify from 'fastify';import postgres from 'postgres';import {randomUUID} from 'node:crypto';
const sql=postgres(process.env.DATABASE_URL!,{max:1});const project=randomUUID(),otherProject=randomUUID();let app:any;
before(async()=>{
 await sql.unsafe(`CREATE TABLE IF NOT EXISTS "user" (id text PRIMARY KEY);CREATE TABLE IF NOT EXISTS projects(id uuid PRIMARY KEY,user_id text NOT NULL REFERENCES "user"(id),name text NOT NULL,product_description text,business_url text);CREATE TABLE IF NOT EXISTS assets(id uuid PRIMARY KEY,project_id uuid NOT NULL,user_id text NOT NULL,content_type text);CREATE TABLE IF NOT EXISTS generations(id uuid PRIMARY KEY,project_id uuid NOT NULL,user_id text NOT NULL,state text,output_key text);`);
 await sql.unsafe(`
CREATE TABLE IF NOT EXISTS studio_projects (project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,revision integer NOT NULL DEFAULT 0,document jsonb NOT NULL,updated_at timestamp NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS studio_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,request_id uuid NOT NULL,revision integer NOT NULL,action text NOT NULL,created_at timestamp NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS studio_event_request_idx ON studio_events(project_id,request_id);
CREATE TABLE IF NOT EXISTS studio_tasks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,request_id uuid NOT NULL,base_revision integer NOT NULL,kind text NOT NULL,state text NOT NULL DEFAULT 'queued',input jsonb NOT NULL,output jsonb,error text,provider_credits text,created_at timestamp NOT NULL DEFAULT now(),updated_at timestamp NOT NULL DEFAULT now());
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
 const off=await app.inject({method:'POST',url:`/api/projects/${project}/studio/assistant`,payload:{requestId:randomUUID(),expectedRevision:2,message:'Help'}});assert.equal(off.statusCode,503);assert.equal(off.json().code,'STUDIO_AI_DISABLED');
});
