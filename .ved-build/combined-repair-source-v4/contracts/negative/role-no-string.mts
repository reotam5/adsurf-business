import {PgRole} from 'drizzle-orm/pg-core/roles';
declare const pg:PgRole;
const wrong:string=pg.createRole;
