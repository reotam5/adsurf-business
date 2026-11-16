import postgres from 'postgres';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

// Production-safe VED bootstrap. Existing app rows are never rewritten. The
// historical VED migrations are applied atomically only to a fresh VED schema.
// A checksum journal makes reruns a no-op; untracked partial installs stop.
const expectedDatabase = process.argv.find(a => a.startsWith('--database='))?.slice(11);
if (process.env.STUDIO_VED_SCHEMA_APPLY !== '1' || !expectedDatabase) {
  throw new Error('Set STUDIO_VED_SCHEMA_APPLY=1 and pass --database=<exact database name>.');
}
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const files = [
  '0001_ved_video_edit.sql','0002_ved_render_fencing.sql',
  '0003_ved_render_lifetime.sql','0004_ved_attempt_claim_token.sql',
  '0005_ved_fonts.sql','0006_ved_font_acquire_attempts.sql',
];
const migrations = await Promise.all(files.map(async name => {
  const raw = await readFile(new URL(`../apps/api/src/node-studio/ved-migrations/${name}`, import.meta.url), 'utf8');
  return {name, hash:createHash('sha256').update(raw).digest('hex'), sql:raw.replace(/^\s*(?:BEGIN|COMMIT)\s*;\s*$/gmi,'')};
}));
const hash=createHash('sha256').update(JSON.stringify(migrations.map(m=>[m.name,m.hash]))).digest('hex');
const connection=postgres(process.env.DATABASE_URL,{max:1});
try {
  await connection.begin(async sql => {
    await sql`SET LOCAL lock_timeout = '5s'`;
    await sql`SET LOCAL statement_timeout = '120s'`;
    await sql`SELECT pg_advisory_xact_lock(72762424)`;
    const [{name}]=await sql`SELECT current_database() AS name`;
    if(name!==expectedDatabase) throw new Error('Database identity mismatch. Nothing applied.');
    await sql`SET LOCAL lock_timeout = '5s'`;
    await sql`SET LOCAL statement_timeout = '120s'`;
    await sql`CREATE TABLE IF NOT EXISTS studio_ved_schema_installs (id text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`;
    const prior=await sql`SELECT sha256 FROM studio_ved_schema_installs WHERE id='ved-bootstrap-v24'`;
    if(prior.length){
      if(prior[0].sha256!==hash) throw new Error('Recorded VED schema checksum differs. No migration rerun.');
      console.log('VED_SCHEMA_ALREADY_INSTALLED'); return;
    }
    const [state]=await sql`SELECT to_regclass('public.studio_video_edit_projects') AS projects, to_regclass('public.studio_ved_render_jobs') AS jobs, to_regclass('public.studio_ved_font_contents') AS fonts, to_regclass('public.studio_ved_object_attempts') AS attempts, to_regclass('public.studio_ved_render_capabilities') AS capabilities, to_regclass('public.studio_ved_font_refs') AS font_refs, to_regclass('public.studio_ved_font_job_pins') AS job_pins, to_regclass('public.studio_ved_font_publication_pins') AS publication_pins, to_regclass('public.studio_ved_font_acquire_attempts') AS font_attempts`;
    if(Object.values(state).some(Boolean)) throw new Error('Untracked VED schema exists. Refusing historical migration replay; reconcile existing schema first.');
    // Intermediate drops affect only the tables created in this transaction.
    // No pre-existing VED tables or their rows can reach this branch.
    for(const migration of migrations) await sql.unsafe(migration.sql);
    await sql`INSERT INTO studio_ved_schema_installs (id,sha256) VALUES ('ved-bootstrap-v24',${hash})`;
    console.log('VED_SCHEMA_INSTALLED');
  });
} finally {await connection.end();}
