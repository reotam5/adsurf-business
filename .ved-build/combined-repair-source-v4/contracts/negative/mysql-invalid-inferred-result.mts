import { mysqlTable,int } from 'drizzle-orm/mysql-core';
import { QueryBuilder } from 'drizzle-orm/mysql-core/query-builders/query-builder';
import type { MySqlSelectWithout } from 'drizzle-orm/mysql-core/query-builders/select.types';
import { sql } from 'drizzle-orm';
const table=mysqlTable('fixture_mysql',{id:int('id').notNull()});
const initial=new QueryBuilder().select({id:table.id}).from(table);
const consumed=initial.where(sql`true`);
const wrong: {id:string}[] = consumed['_']['result'];
