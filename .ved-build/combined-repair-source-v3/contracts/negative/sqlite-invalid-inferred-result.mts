import { sqliteTable,integer } from 'drizzle-orm/sqlite-core';
import { QueryBuilder } from 'drizzle-orm/sqlite-core/query-builders/query-builder';
import type { SQLiteSelectWithout } from 'drizzle-orm/sqlite-core/query-builders/select.types';
import { sql } from 'drizzle-orm';
const table=sqliteTable('fixture_sqlite',{id:integer('id').notNull()});
const initial=new QueryBuilder().select({id:table.id}).from(table);
const consumed=initial.where(sql`true`);
const wrong: {id:string}[] = consumed['_']['result'];
