// SOURCE PROPOSAL ONLY. Import is inert; CLI requires an explicit apply gate.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { DEL_SCHEMA, REQUIRED_TABLES, decideInstall, requireReady } from "./del-schema-contract.mjs";

const READY_SQL = `/* DEL_READY */ SELECT
 (SELECT count(*)=1 AND bool_and(singleton AND version=1) FROM public.studio_account_deletion_schema)
 AND NOT EXISTS(SELECT 1 FROM unnest($1::text[]) AS required(name) WHERE to_regclass('public.'||name) IS NULL)
 AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='studio_value_storage_deletions' AND column_name='source' AND is_nullable='NO' AND data_type='text')
 AND (SELECT count(*)=7 FROM information_schema.columns WHERE table_schema='public' AND table_name='studio_account_payment_cleanup' AND column_name IN ('phase','cursor','work','lease_owner','lease_expires_at','attempts','next_attempt_at'))
 AND EXISTS(SELECT 1 FROM public.studio_attribution_anchor_attestation a JOIN pg_proc p ON p.proname=a.function_name JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE a.function_name='del_anchor_capture_v1' AND n.nspname='public' AND p.pronargs=0 AND a.body_md5=md5(pg_get_functiondef(p.oid)))
 AND EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.studio_workflows'::regclass AND t.tgname='studio_workflows_anchor_write' AND t.tgfoid='public.del_anchor_capture_v1()'::regprocedure AND t.tgenabled='O' AND NOT t.tgisinternal AND t.tgtype=29 AND t.tgqual IS NULL AND t.tgnargs=0 AND octet_length(t.tgargs)=0)
 AND to_regclass('public.studio_deletion_operator_queue') IS NOT NULL
 AND to_regprocedure('public.studio_deletion_operator_act(text,text,text,text,text,text)') IS NOT NULL
 AS ready`;

// Complete column/default/constraint/index shape for DEL tables, and exact
// function/view/trigger definitions. Stored atomically by this checksum-bound
// installer, then compared on every known-journal path. Not merely object names.
const ATTEST_SQL = `/* DEL_ATTEST */ SELECT jsonb_build_object(
 'columns',(SELECT jsonb_agg(to_jsonb(x) ORDER BY x.table_name,x.ordinal_position) FROM
   (SELECT table_name,column_name,ordinal_position,data_type,udt_name,is_nullable,column_default FROM information_schema.columns
    WHERE table_schema='public' AND (table_name=ANY($1::text[]) OR (table_name='studio_value_storage_deletions' AND column_name='source'))) x),
 'constraints',(SELECT jsonb_agg(jsonb_build_array(c.relname,k.conname,pg_get_constraintdef(k.oid)) ORDER BY c.relname,k.conname)
    FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[])),
 'indexes',(SELECT jsonb_agg(jsonb_build_array(tablename,indexname,indexdef) ORDER BY tablename,indexname) FROM pg_indexes WHERE schemaname='public' AND tablename=ANY($1::text[])),
 'functions',(SELECT jsonb_agg(pg_get_functiondef(p.oid) ORDER BY p.proname) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.oid IN ('public.del_anchor_capture_v1()'::regprocedure,'public.studio_deletion_operator_act(text,text,text,text,text,text)'::regprocedure)),
 'operator_acl',(SELECT to_jsonb(p.proacl) FROM pg_proc p WHERE p.oid='public.studio_deletion_operator_act(text,text,text,text,text,text)'::regprocedure),
 'view',pg_get_viewdef('public.studio_deletion_operator_queue'::regclass,true),
 'trigger',(SELECT jsonb_build_array(pg_get_triggerdef(t.oid),t.tgenabled,t.tgtype,t.tgqual,t.tgnargs,encode(t.tgargs,'hex')) FROM pg_trigger t WHERE t.tgrelid='public.studio_workflows'::regclass AND t.tgname='studio_workflows_anchor_write')
 )::text AS snapshot`;

// sql is a transaction-local async (statement, parameters) adapter, not a pool.
// Caller owns BEGIN/ROLLBACK/COMMIT. Exported for inert protocol tests.
export async function installInTransaction(sql, expectedDatabase, raw) {
  if (!expectedDatabase || createHash("sha256").update(raw).digest("hex") !== DEL_SCHEMA.sha256)
    throw new Error("DEL source or database identity missing/mismatched");
  const text = raw.toString("utf8");
  if ((text.match(/^BEGIN;$/gm) || []).length !== 1 || (text.match(/^COMMIT;$/gm) || []).length !== 1)
    throw new Error("Unexpected DEL transaction envelope");
  await sql("SET LOCAL statement_timeout='120s'");
  await sql("SET LOCAL lock_timeout='15s'");
  await sql("SELECT pg_advisory_xact_lock(72762426)");
  const identity = await sql("/* DEL_DATABASE */ SELECT current_database() AS name");
  if (identity.length !== 1 || identity[0].name !== expectedDatabase) throw new Error("Database identity mismatch");
  // Retain established VED and BIL prerequisites. Never mutate their journals.
  const prerequisites = await sql(`/* DEL_PREREQUISITES */ SELECT
    EXISTS(SELECT 1 FROM public.studio_ved_schema_installs WHERE id='ved-bootstrap-v24' AND sha256='120bd417a04ba6e3fa7ce89f70c7cac4b613f3b41899ff199a9396e3927bbff0')
    AND EXISTS(SELECT 1 FROM public.studio_bil_schema_installs WHERE id='residual-route-prep-v5' AND sha256='483e9623d481effb44dcc407cb7e62b37707ffa9afa6653389371efabdf7f1fd') AS ready`);
  requireReady(prerequisites);
  const journalExists = await sql(
    "/* DEL_JOURNAL_EXISTS */ SELECT to_regclass('public.studio_del_schema_installs') IS NOT NULL AS present",
  );
  if (journalExists.length !== 1) throw new Error("DEL journal inventory failed");
  const journal = journalExists[0].present
    ? await sql("/* DEL_JOURNAL */ SELECT id,sha256,snapshot FROM public.studio_del_schema_installs")
    : null;
  // Finite release-critical inventory. Indexes/constraints are attested below
  // by their owning table, not accepted through wildcard name matching.
  const objects =
    await sql(`/* DEL_OBJECTS */ SELECT c.relname::text AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f') AND
      (starts_with(c.relname,'studio_account_deletion_') OR starts_with(c.relname,'studio_del_')
       OR starts_with(c.relname,'studio_account_payment_cleanup') OR starts_with(c.relname,'studio_workflow_attribution_')
       OR starts_with(c.relname,'studio_attribution_anchor_') OR starts_with(c.relname,'studio_deletion_operator_')
       OR starts_with(c.relname,'studio_retention_categories') OR starts_with(c.relname,'studio_billing_auxiliary_'))
    UNION ALL SELECT p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND (starts_with(p.proname,'del_anchor_capture_') OR starts_with(p.proname,'studio_deletion_operator_'))
    UNION ALL SELECT tgname FROM pg_trigger WHERE tgrelid='public.studio_workflows'::regclass AND starts_with(tgname,'studio_workflows_anchor_')`);
  const allowedObjects = new Set([
    ...REQUIRED_TABLES,
    "studio_deletion_operator_queue",
    "studio_del_schema_installs",
    "del_anchor_capture_v1()",
    "studio_deletion_operator_act(p_queue text, p_target text, p_action text, p_operator text, p_note text, p_outcome text)",
    "studio_workflows_anchor_write",
  ]);
  if (journal !== null && objects.some((o) => !allowedObjects.has(o.name)))
    throw new Error("Unexpected DEL release-critical object");
  if (journal === null) {
    const sourceColumn = await sql(
      "SELECT 1 AS present FROM information_schema.columns WHERE table_schema='public' AND table_name='studio_value_storage_deletions' AND column_name='source'",
    );
    if (sourceColumn.length) throw new Error("Unknown DEL source column");
  }

  const decision = decideInstall(journal, objects);
  if (decision === "verify") {
    requireReady(await sql(READY_SQL, [REQUIRED_TABLES]));
    const current = await sql(ATTEST_SQL, [REQUIRED_TABLES]);
    if (current.length !== 1 || !journal[0].snapshot || current[0].snapshot !== journal[0].snapshot)
      throw new Error("DEL installed object attestation mismatch");
    return "DEL_SCHEMA_ALREADY_INSTALLED";
  }

  // Strip only the verified outer envelope; preserve accepted SQL/caps unchanged.
  await sql(text.replace(/^BEGIN;\r?\n/m, "").replace(/^COMMIT;\r?\n?$/m, ""));
  requireReady(await sql(READY_SQL, [REQUIRED_TABLES]));
  const attestation = await sql(ATTEST_SQL, [REQUIRED_TABLES]);
  if (attestation.length !== 1 || !attestation[0].snapshot) throw new Error("DEL attestation missing");
  await sql(
    "CREATE TABLE public.studio_del_schema_installs(id text PRIMARY KEY,sha256 char(64) NOT NULL,snapshot text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())",
  );
  await sql("INSERT INTO public.studio_del_schema_installs(id,sha256,snapshot) VALUES ($1,$2,$3)", [
    DEL_SCHEMA.id,
    DEL_SCHEMA.sha256,
    attestation[0].snapshot,
  ]);
  return "DEL_SCHEMA_INSTALLED";
}

async function main() {
  const args = process.argv.slice(2);
  if (
    args.length !== 1 ||
    !args[0].startsWith("--database=") ||
    process.env.STUDIO_DEL_SCHEMA_APPLY !== "1" ||
    !process.env.DATABASE_URL
  )
    throw new Error("Explicit DEL apply flag, exact database and DATABASE_URL required");
  const expected = args[0].slice("--database=".length);
  if (!expected) throw new Error("Database identity missing");
  const raw = await readFile(
    new URL(`../apps/api/src/node-billing/release-migrations/${DEL_SCHEMA.file}`, import.meta.url),
  );
  const { default: postgres } = await import("postgres");
  const db = postgres(process.env.DATABASE_URL, { max: 1, connect_timeout: 10 });
  try {
    const result = await db.begin((sql) => installInTransaction((q, p = []) => sql.unsafe(q, p), expected, raw));
    // Success is printed only after COMMIT resolves.
    console.log(result);
  } finally {
    await db.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    console.error("DEL_SCHEMA_INSTALL_FAILED");
    process.exitCode = 1;
  });
}
