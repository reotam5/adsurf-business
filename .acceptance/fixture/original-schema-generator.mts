import {generateDrizzleJson,generateMigration} from 'drizzle-kit/api';
import * as legacy from './apps/api/src/db/schema.ts';
import * as billing from './apps/api/src/db/node-billing-schema.ts';
import * as studio from './apps/api/src/db/node-studio-schema.ts';
import * as oauth from './apps/api/src/db/oauth-plugin-schema.ts';
import * as consent from './apps/api/src/db/oauth-consent-schema.ts';
import fs from 'node:fs';
const empty=generateDrizzleJson({});const current=generateDrizzleJson({...legacy,...billing,...studio,...oauth,...consent});
const sql=await generateMigration(empty,current);fs.writeFileSync('../evidence/shipped-drizzle-schema.sql',sql.join('\n'));console.log(JSON.stringify({statements:sql.length,tables:Object.keys(current.tables).length}));
