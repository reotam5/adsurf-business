import postgres from "postgres";
import { readFile } from "node:fs/promises";

// This migrator is additive and revamp-only. It never runs legacy data rewrites.
// Production refuses this entrypoint even if supplied a database URL by mistake.
if (process.env.NODE_ENV !== "development" || process.env.STUDIO_STAGING !== "1") {
  throw new Error("Node Studio schema changes require the explicit staging environment");
}

const url = process.env.DATABASE_URL;

if (!url) throw new Error("DATABASE_URL is required");

const connection = postgres(url, { max: 1 });

try {
  await connection.begin(async (sql) => {
    await sql`SELECT pg_advisory_xact_lock(72762401)`;
    for (const path of [
      "scripts/studio-signup-schema.sql",
      "apps/api/src/node-billing/migration.sql",
      "apps/api/src/node-studio/migration.sql",
      "apps/api/src/db/rcv-claim-migration.sql",
    ]) {
      const migration = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
      if (/(?:^|;)\s*(?:DROP|TRUNCATE|DELETE|UPDATE)\b/i.test(migration.replace(/--[^\n]*/g, ""))) {
        throw new Error(`Destructive or data-changing statement refused in ${path}`);
      }

      await sql.unsafe(migration);
    }
  });
  console.log("STUDIO_ADDITIVE_SCHEMA_DONE");
} finally {
  await connection.end();
}
