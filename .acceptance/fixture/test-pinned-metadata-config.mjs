// Focused test of actual transpiled selected transport, no auth/recovery call.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const {selectMetadataTransport,createCloneMetadataFetch}=await import(pathToFileURL(process.argv[2]));
const env={NODE_ENV:'development',STUDIO_MCP_CLONE:'1',STUDIO_STRIPE_MOCK_LOCAL:'1',STUDIO_MCP_CLONE_CIMD_CLIENT_ID:'https://del-fixture.invalid/client.json',STUDIO_MCP_CLONE_CIMD_REDIRECT_URI:'https://del-fixture.invalid/callback'};
let productionCalls=0,networkCalls=0;
const production=()=>{productionCalls++;throw Error('production forbidden')};
globalThis.fetch=()=>{networkCalls++;throw Error('network forbidden')};
const transport=selectMetadataTransport(env,production);
const response=await transport(env.STUDIO_MCP_CLONE_CIMD_CLIENT_ID);assert.equal(response.status,200);
const doc=await response.json();assert.equal(doc.client_id,env.STUDIO_MCP_CLONE_CIMD_CLIENT_ID);assert.deepEqual(doc.redirect_uris,[env.STUDIO_MCP_CLONE_CIMD_REDIRECT_URI]);
assert.equal((await transport('https://other.invalid/client.json')).status,400);
assert.equal((await transport(env.STUDIO_MCP_CLONE_CIMD_CLIENT_ID,{method:'POST'})).status,400);
for(const patch of [{STUDIO_MCP_CLONE_CIMD_CLIENT_ID:''},{STUDIO_MCP_CLONE_CIMD_REDIRECT_URI:''},{STUDIO_MCP_CLONE_CIMD_CLIENT_ID:'https://example.com/client.json'},{STUDIO_MCP_CLONE_CIMD_CLIENT_ID:'http://del-fixture.invalid/client.json'},{STUDIO_MCP_CLONE_CIMD_CLIENT_ID:'https://del-fixture.invalid/'},{STUDIO_MCP_CLONE_CIMD_REDIRECT_URI:'https://example.com/callback'}])assert.throws(()=>selectMetadataTransport({...env,...patch},production),error=>error.code==='clone_cimd_config_invalid');
for(const patch of [{NODE_ENV:'production'},{STUDIO_MCP_CLONE:'0'},{STUDIO_STRIPE_MOCK_LOCAL:'0'}])assert.equal(selectMetadataTransport({...env,...patch},production),production);
assert.equal(productionCalls,0);assert.equal(networkCalls,0);
console.log(JSON.stringify({configAccepted:true,pinnedDocument:true,urlDeny:true,methodDeny:true,invalidConfigNegatives:6,gateClosedIdentityChecks:3,productionCalls,networkCalls,recoveryInvocations:0}));
