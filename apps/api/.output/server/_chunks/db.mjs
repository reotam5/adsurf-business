import { createRequire as __wkfCreateRequire } from "node:module";
if (typeof require === "undefined") globalThis.require = __wkfCreateRequire(import.meta.url);
import { drizzle, src_default } from "../_libs/drizzle-orm+postgres.mjs";
import { schema_exports } from "./schema.mjs";
// src/db/index.ts
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const sql = src_default(url, {
	max: 10,
	idle_timeout: 20,
	connect_timeout: 15
});
const db = drizzle(sql, { schema: schema_exports });
export { db, sql };
