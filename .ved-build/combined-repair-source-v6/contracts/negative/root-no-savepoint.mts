import type { Sql, TransactionSql } from 'postgres';
import { PostgresJsSession, PostgresJsTransaction, PostgresJsPreparedQuery } from 'drizzle-orm/postgres-js/session';
type Schema = Record<string, never>;
declare const root: PostgresJsSession<Sql, Schema, Schema>;
declare const scoped: PostgresJsSession<TransactionSql, Schema, Schema>;
declare const transaction: PostgresJsTransaction<Schema, Schema>;
root.client.savepoint(async () => 1);
