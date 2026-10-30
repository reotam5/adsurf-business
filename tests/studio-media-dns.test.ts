import{test}from'node:test';import assert from'node:assert/strict';
// Node's modern auto-family selection asks lookup for an array. Returning a
// scalar address in this branch causes Invalid IP address: undefined.
import{pinnedLookup}from'../apps/api/src/studio/provider-dns.ts';
test('pinned DNS preserves checked address for scalar and all-address lookups',()=>{const chosen={address:'203.0.113.9',family:4};const lookup=pinnedLookup(chosen);lookup('example.test',{},(err:any,address:any,family:any)=>{assert.equal(err,null);assert.equal(address,chosen.address);assert.equal(family,4)});lookup('example.test',{all:true},(err:any,addresses:any)=>{assert.equal(err,null);assert.deepEqual(addresses,[chosen])})});
