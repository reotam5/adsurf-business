import postgres from 'postgres';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const expected=process.argv.find(a=>a.startsWith('--database='))?.slice(11);
if(process.env.STUDIO_BIL_SCHEMA_APPLY!=='1'||!expected||!process.env.DATABASE_URL)throw new Error('Explicit apply flag, exact database and DATABASE_URL required');
const files=['residual-v15.sql','fee-prep-v5.sql'];
const migrations=await Promise.all(files.map(async name=>{const raw=await readFile(new URL(`../apps/api/src/node-billing/release-migrations/${name}`,import.meta.url),'utf8');return {name,hash:createHash('sha256').update(raw).digest('hex'),sql:raw.replace(/^\s*(?:BEGIN|COMMIT)\s*;\s*$/gmi,'')};}));
const hash=createHash('sha256').update(JSON.stringify(migrations.map(m=>[m.name,m.hash]))).digest('hex');
const db=postgres(process.env.DATABASE_URL,{max:1});
try{await db.begin(async sql=>{
 await sql`SET LOCAL lock_timeout='5s'`;await sql`SET LOCAL statement_timeout='120s'`;
 await sql`SELECT pg_advisory_xact_lock(72762425)`;
 const [{name}]=await sql`SELECT current_database() AS name`;if(name!==expected)throw new Error('Database identity mismatch');
 await sql`CREATE TABLE IF NOT EXISTS studio_bil_schema_installs(id text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())`;
 const prior=await sql`SELECT sha256 FROM studio_bil_schema_installs WHERE id='residual-route-prep-v5'`;
 if(prior.length){if(prior[0].sha256!==hash)throw new Error('BIL journal checksum differs');console.log('BIL_SCHEMA_ALREADY_INSTALLED');return;}
 await sql`LOCK TABLE studio_creator_payouts IN ACCESS EXCLUSIVE MODE`;
 const [{count}]=await sql`SELECT count(*)::int AS count FROM studio_creator_payouts`;if(count!==0)throw new Error('Payout rows now exist. Refusing bootstrap without reconciliation.');
 const existing=await sql`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('studio_creator_payout_adjustment_legs','studio_creator_payout_adjustment_backing','studio_creator_payout_settlement_events','studio_creator_payout_settlement_legs','studio_fee_components','studio_fee_obligation_sets','studio_fee_quote_preps')`;
 if(existing.length)throw new Error('Untracked BIL release tables exist');
 const columns=await sql`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='studio_creator_payouts' AND column_name IN ('transfer_route','reservation_seq','destination_country','route_check')`;
 if(columns.length)throw new Error('Untracked BIL route columns exist');
 const checks=await sql`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='studio_creator_payouts'::regclass AND conname='studio_creator_payouts_check'`;
 if(checks.length!==1||!checks[0].definition.includes('(residual_usd_micros = 0)')||checks[0].definition.includes('transfer_route'))throw new Error('Unexpected payout baseline constraint');
 for(const m of migrations)await sql.unsafe(m.sql);
 await sql`INSERT INTO studio_bil_schema_installs(id,sha256) VALUES ('residual-route-prep-v5',${hash})`;
 console.log('BIL_SCHEMA_INSTALLED');
});}finally{await db.end();}
