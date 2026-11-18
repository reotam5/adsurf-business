import { singlestoreTable,int } from 'drizzle-orm/singlestore-core';
import { QueryBuilder } from 'drizzle-orm/singlestore-core/query-builders/query-builder';
import type { SingleStoreSelectWithout } from 'drizzle-orm/singlestore-core/query-builders/select.types';
import { sql } from 'drizzle-orm';
const table=singlestoreTable('fixture_singlestore',{id:int('id').notNull()});
const initial=new QueryBuilder().select({id:table.id}).from(table);
const consumed=initial.where(sql`true`);
const wrong: {id:string}[] = consumed['_']['result'];
