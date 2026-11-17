// Test-only preload for the ACTUAL candidate direct entry. No source edits.
// New packaging, not prior executed proof. HIS must qualify it in Docker.
import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';
if(process.env.DEL_SYNTHETIC_BOOTSTRAP!=='1'||process.env.NODE_ENV!=='development'||process.env.STUDIO_MCP_CLONE!=='1'||process.env.STUDIO_STRIPE_MOCK_LOCAL!=='1')throw Error('synthetic preload gate');
const fixture=JSON.parse(fs.readFileSync(process.env.DEL_MOCK_FIXTURE_FILE??'/tmp/del-recovery-fixture.json','utf8'));let reads=0,denied=0;
globalThis.fetch=async()=>{denied++;throw Error('synthetic external fetch forbidden')};
const {getLocalMockStripe}=await import(pathToFileURL(path.join(process.env.CANDIDATE_API_ROOT??process.cwd(),'dist/node-billing/stripe-mock.js')));
const client=getLocalMockStripe();
const {protectMethods}=await import('/fixture/recursive-deny.mjs');
const deny=()=>{denied++;throw Error('synthetic provider method forbidden')};
protectMethods(client,keys=>keys.join('.')==='subscriptions.retrieve'?async id=>{if(id!==fixture.sub)return deny();reads++;return structuredClone(fixture.subscription)}:null,deny);
// Fresh outer wrappers share the protected sessions object. This selftest is
// bounded and must deny before it can reach the mock mutation implementation.
let blocked=false;
try{await getLocalMockStripe().checkout.sessions.create({});}catch{blocked=true;}
if(!blocked||denied!==1)throw Error('nested provider deny selftest failed');
denied=0;
process.on('exit',()=>fs.writeFileSync(process.env.DEL_PROVIDER_RECEIPT_FILE??'/tmp/del-provider-receipt.json',JSON.stringify({subscriptionReads:reads,forbiddenCalls:denied})));
