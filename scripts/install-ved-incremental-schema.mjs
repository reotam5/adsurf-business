import postgres from 'postgres';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

// Additive VED upgrades. The historical bootstrap/checksum is immutable.
// Default is a read-only readiness check. Applying requires all three gates.
const database=process.argv.find(a=>a.startsWith('--database='))?.slice(11);
const apply=process.argv.includes('--apply');
if(!database || !process.env.DATABASE_URL) throw new Error('DATABASE_URL and --database=<exact name> are required.');
if(apply && process.env.STUDIO_VED_SCHEMA_APPLY!=='1') throw new Error('Applying requires STUDIO_VED_SCHEMA_APPLY=1 and --apply.');
const directory=new URL('../apps/api/src/node-studio/ved-migrations/',import.meta.url);
const bootstrap=['0001_ved_video_edit.sql','0002_ved_render_fencing.sql','0003_ved_render_lifetime.sql','0004_ved_attempt_claim_token.sql','0005_ved_fonts.sql','0006_ved_font_acquire_attempts.sql'];
const upgrades=['0007_ved_history.sql','0008_sound_favorites.sql','0009_ved_transcription.sql'];
const hash=text=>createHash('sha256').update(text).digest('hex');
async function load(name){const raw=await readFile(new URL(name,directory),'utf8');return {name,sha256:hash(raw),sql:raw.replace(/^\s*(?:BEGIN|COMMIT)\s*;\s*$/gmi,'')};}
const historical=await Promise.all(bootstrap.map(load));
const bootstrapHash=hash(JSON.stringify(historical.map(m=>[m.name,m.sha256])));
const migrations=await Promise.all(upgrades.map(load));
const db=postgres(process.env.DATABASE_URL,{max:1});
try {
 await db.begin(async sql=>{
  await sql`SET LOCAL lock_timeout = '5s'`;
  await sql`SET LOCAL statement_timeout = '120s'`;
  const [{name}]=await sql`SELECT current_database() AS name`;
  if(name!==database) throw new Error('Database identity mismatch. Nothing applied.');
  if(apply) await sql`SELECT pg_advisory_xact_lock(72762424)`;
  const [tables]=await sql`SELECT to_regclass('public.studio_ved_schema_installs') AS bootstrap, to_regclass('public.studio_ved_schema_migrations') AS upgrades`;
  if(!tables.bootstrap) throw new Error('VED bootstrap is absent. For a fresh install, run the guarded immutable bootstrap first, then this incremental installer.');
  const [prior]=await sql`SELECT sha256 FROM studio_ved_schema_installs WHERE id='ved-bootstrap-v24'`;
  if(!prior || prior.sha256!==bootstrapHash) throw new Error('VED bootstrap checksum is missing or differs. Reconcile without replaying old migrations.');
  if(!tables.upgrades && !apply) throw new Error('VED incremental schema is not installed (0007/0008). No changes made.');
  if(apply) await sql`CREATE TABLE IF NOT EXISTS studio_ved_schema_migrations (name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`;
  const rows=await sql`SELECT name,sha256 FROM studio_ved_schema_migrations ORDER BY name`;
  const known=new Map(migrations.map(m=>[m.name,m]));
  for(const row of rows){const migration=known.get(row.name);if(!migration || migration.sha256!==row.sha256) throw new Error('Incremental migration checksum or supported-version mismatch. Nothing applied.');}
  const [present]=await sql`SELECT to_regclass('public.studio_ved_history_states') AS history_states,to_regclass('public.studio_ved_history_actions') AS history_actions,to_regclass('public.studio_ved_history_holds') AS history_holds,to_regclass('public.studio_sound_favorites') AS favorites,to_regclass('public.studio_ved_transcription_jobs') AS transcription_jobs,to_regclass('public.studio_ved_transcription_pins') AS transcription_pins`;
  if(!rows.some(row=>row.name==='0007_ved_history.sql') && (present.history_states || present.history_actions || present.history_holds)) throw new Error('Unjournaled history tables exist. Reconcile, do not claim or replay them.');
  if(!rows.some(row=>row.name==='0008_sound_favorites.sql') && present.favorites) throw new Error('Unjournaled favorites table exists. Reconcile, do not claim or replay it.');
  if(!rows.some(row=>row.name==='0009_ved_transcription.sql') && (present.transcription_jobs || present.transcription_pins)) throw new Error('Unjournaled transcription tables exist. Reconcile, do not claim or replay them.');
  for(const migration of migrations){
   if(rows.some(row=>row.name===migration.name)) continue;
   if(!apply) throw new Error(`VED migration ${migration.name} is pending. No changes made.`);
   await sql.unsafe(migration.sql);
   await sql`INSERT INTO studio_ved_schema_migrations (name,sha256) VALUES (${migration.name},${migration.sha256})`;
  }
  const [state]=await sql`SELECT to_regclass('public.studio_ved_history_states') AS history_states,to_regclass('public.studio_ved_history_actions') AS history_actions,to_regclass('public.studio_ved_history_holds') AS history_holds,to_regclass('public.studio_sound_favorites') AS favorites,to_regclass('public.studio_ved_transcription_jobs') AS transcription_jobs,to_regclass('public.studio_ved_transcription_pins') AS transcription_pins`;
  if(Object.values(state).some(value=>!value)) throw new Error('VED schema readiness failed: required table missing.');
  console.log(apply?'VED_INCREMENTAL_SCHEMA_READY':'VED_INCREMENTAL_SCHEMA_CHECK_READY');
 });
} finally {await db.end();}
