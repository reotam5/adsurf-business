// Test-only preload for the ACTUAL candidate direct entry. No source edits.
// New packaging, not prior executed proof. HIS must qualify it in Docker.
import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';
if(process.env.DEL_SYNTHETIC_BOOTSTRAP!=='1'||process.env.NODE_ENV!=='development'||process.env.STUDIO_MCP_CLONE!=='1'||process.env.STUDIO_STRIPE_MOCK_LOCAL!=='1')throw Error('synthetic preload gate');
const fixture=JSON.parse(fs.readFileSync(process.env.DEL_MOCK_FIXTURE_FILE??'/tmp/del-recovery-fixture.json','utf8'));let reads=0,denied=0;
globalThis.fetch=async()=>{denied++;throw Error('synthetic external fetch forbidden')};
const {getLocalMockStripe}=await import(pathToFileURL(path.join(process.env.CANDIDATE_API_ROOT??process.cwd(),'dist/node-billing/stripe-mock.js')));
const client=getLocalMockStripe();
for(const [key,value] of Object.entries(client)){
 if(key==='subscriptions')continue;
 if(value&&typeof value==='object')for(const method of Object.keys(value))value[method]=async()=>{denied++;throw Error('synthetic provider method forbidden')};
}
for(const method of Object.keys(client.subscriptions))client.subscriptions[method]=async()=>{denied++;throw Error('synthetic provider mutation forbidden')};
client.subscriptions.retrieve=async id=>{if(id!==fixture.sub){denied++;throw Error('synthetic subscription mismatch')}reads++;return structuredClone(fixture.subscription)};
process.on('exit',()=>fs.writeFileSync(process.env.DEL_PROVIDER_RECEIPT_FILE??'/tmp/del-provider-receipt.json',JSON.stringify({subscriptionReads:reads,forbiddenCalls:denied})));
