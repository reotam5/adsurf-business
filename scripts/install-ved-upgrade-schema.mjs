import postgres from "postgres";
import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

// Production VED incremental upgrade installer (issue #36). Applies pending
// apps/api/src/node-studio/ved-migrations/00NN_*.sql beyond the journaled set,
// in filename order, inside ONE advisory-locked transaction, and journals each
// file's sha256 into public.studio_ved_schema_migrations, the journal the API
// startup gate (ved-schema-readiness.ts) requires. Idempotent: a fully
// journaled run applies nothing. A checksum divergence between the journal
// and the on-disk files, or a journaled name no longer present, refuses the
// run. The 0001-0006 bootstrap set is never replayed here; the bootstrap
// journal row in studio_ved_schema_installs must already exist and match.
const expectedDatabase = process.argv.find((a) => a.startsWith("--database="))?.slice(11);

if (process.env.STUDIO_VED_UPGRADE_APPLY !== "1" || !expectedDatabase) {
  throw new Error("Set STUDIO_VED_UPGRADE_APPLY=1 and pass --database=<exact database name>.");
}

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

const BOOTSTRAP_SHA256 = "120bd417a04ba6e3fa7ce89f70c7cac4b613f3b41899ff199a9396e3927bbff0";

const BOOTSTRAP_FILES = new Set([
  "0001_ved_video_edit.sql",
  "0002_ved_render_fencing.sql",
  "0003_ved_render_lifetime.sql",
  "0004_ved_attempt_claim_token.sql",
  "0005_ved_fonts.sql",
  "0006_ved_font_acquire_attempts.sql",
]);

const migrationsDir = new URL("../apps/api/src/node-studio/ved-migrations/", import.meta.url);

const names = (await readdir(migrationsDir))
  .filter((name) => /^00\d\d_.+\.sql$/.test(name) && !BOOTSTRAP_FILES.has(name))
  .sort();

if (!names.length) throw new Error("No VED upgrade migrations found; refusing an empty inventory.");

const upgrades = await Promise.all(
  names.map(async (name) => {
    const raw = await readFile(new URL(name, migrationsDir), "utf8");
    return {
      name,
      hash: createHash("sha256").update(raw).digest("hex"),
      sql: raw.replace(/^\s*(?:BEGIN|COMMIT)\s*;\s*$/gim, ""),
    };
  }),
);

const connection = postgres(process.env.DATABASE_URL, { max: 1 });

try {
  await connection.begin(async (sql) => {
    await sql`SET LOCAL lock_timeout = '5s'`;
    await sql`SET LOCAL statement_timeout = '120s'`;
    await sql`SELECT pg_advisory_xact_lock(72762424)`;
    const [{ name }] = await sql`SELECT current_database() AS name`;
    if (name !== expectedDatabase) throw new Error("Database identity mismatch. Nothing applied.");
    const bootstrap = await sql`SELECT sha256 FROM studio_ved_schema_installs WHERE id = 'ved-bootstrap-v24'`;
    if (bootstrap.length !== 1 || bootstrap[0].sha256 !== BOOTSTRAP_SHA256) {
      throw new Error("VED bootstrap journal missing or mismatched; run the reviewed bootstrap first.");
    }

    await sql`CREATE TABLE IF NOT EXISTS studio_ved_schema_migrations (name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`;
    const journaled = await sql`SELECT name, sha256 FROM studio_ved_schema_migrations`;
    const byName = new Map(upgrades.map((upgrade) => [upgrade.name, upgrade]));
    for (const row of journaled) {
      const upgrade = byName.get(row.name);
      if (!upgrade) throw new Error(`Journaled VED migration ${row.name} is no longer present. Refusing.`);
      if (upgrade.hash !== row.sha256) throw new Error(`VED migration ${row.name} checksum divergence. Refusing.`);
    }

    const done = new Set(journaled.map((row) => row.name));
    const pending = upgrades.filter((upgrade) => !done.has(upgrade.name));
    if (!pending.length) {
      console.log("VED_UPGRADE_ALREADY_INSTALLED");
      return;
    }

    for (const upgrade of pending) {
      await sql.unsafe(upgrade.sql);
      await sql`INSERT INTO studio_ved_schema_migrations (name, sha256) VALUES (${upgrade.name}, ${upgrade.hash})`;
      console.log(`VED_UPGRADE_APPLIED ${upgrade.name}`);
    }

    console.log("VED_UPGRADE_INSTALLED");
  });
} finally {
  await connection.end();
}
