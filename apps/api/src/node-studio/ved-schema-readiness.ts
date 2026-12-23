// Read-only exact supported VED migration attestation, never applies schema.
import { sql } from "drizzle-orm";
import { StudioError } from "./types.js";
const BOOTSTRAP_SHA256 = "120bd417a04ba6e3fa7ce89f70c7cac4b613f3b41899ff199a9396e3927bbff0";

const UPGRADES: Record<string, string> = {
  "0007_ved_history.sql": "d90c55a8e41e28728b975319f29cefe767bb11eac4510d6999161aa09d31f61e",
  "0008_sound_favorites.sql": "3075b2394f1c0863e81c38981c13dece8c0133aeccb17ad9c9ebd672d3d14843",
  "0009_ved_transcription.sql": "17047abd5d11cdfccb8c8ec12a15f635e3a7fdb506ed9a23745c82e6e4bfe43c",
};

export async function assertVedIncrementalSchemaReady(tx: any): Promise<void> {
  try {
    const [tables] = await tx.execute(sql`SELECT
   to_regclass('public.studio_ved_schema_installs') AS bootstrap,
   to_regclass('public.studio_ved_schema_migrations') AS journal,
   to_regclass('public.studio_ved_history_states') AS history_states,
   to_regclass('public.studio_ved_history_actions') AS history_actions,
   to_regclass('public.studio_ved_history_holds') AS history_holds,
   to_regclass('public.studio_sound_favorites') AS favorites,
   to_regclass('public.studio_ved_transcription_jobs') AS jobs,
   to_regclass('public.studio_ved_transcription_pins') AS pins`);
    if (!tables || Object.values(tables).some((value) => !value)) throw new Error("Missing VED schema");
    const [bootstrap] = await tx.execute(
      sql`SELECT sha256 FROM studio_ved_schema_installs WHERE id='ved-bootstrap-v24'`,
    );
    if (bootstrap?.sha256 !== BOOTSTRAP_SHA256) throw new Error("Unsupported VED bootstrap");
    const rows = await tx.execute(sql`SELECT name,sha256 FROM studio_ved_schema_migrations ORDER BY name`);
    if (rows.length !== Object.keys(UPGRADES).length || rows.some((row: any) => UPGRADES[row.name] !== row.sha256))
      throw new Error("Unsupported VED migrations");
  } catch {
    throw new StudioError(503, "ved_schema_unavailable", "動画編集の更新を準備中です。変更は保存されていません。");
  }
}
