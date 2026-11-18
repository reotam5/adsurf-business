// COMPILE ONLY. Pre-existing base-view unsoundness remains explicit. Never run.
import type {Sql,TransactionSql} from 'postgres';
import type {PgSession} from 'drizzle-orm/pg-core/session';
import type {PostgresJsSession,PostgresJsQueryResultHKT} from 'drizzle-orm/postgres-js/session';
type Schema=Record<string,never>;
declare const scoped:PostgresJsSession<TransactionSql,Schema,Schema>;
const base:PgSession<PostgresJsQueryResultHKT,Schema,Schema>=scoped;
// Base signature cannot retain the receiver refinement. Not an endorsed execution path.
const advertised:Promise<number>=base.transaction(async()=>1);
void advertised;
