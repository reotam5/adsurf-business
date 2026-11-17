import assert from 'node:assert/strict';import {protectMethods} from './recursive-deny.mjs';
let denied=0,mutated=0;const sessions={create:async()=>{mutated++}};const subscriptions={retrieve:async()=>{mutated++}};const factory=()=>({checkout:{sessions},subscriptions});
protectMethods(factory(),p=>p.join('.')==='subscriptions.retrieve'?async id=>{assert.equal(id,'fixture');return {id}}:null,()=>{denied++;throw Error('denied')});
await assert.rejects(factory().checkout.sessions.create({}));assert.equal(denied,1);assert.equal(mutated,0);assert.deepEqual(await factory().subscriptions.retrieve('fixture'),{id:'fixture'});console.log('recursive shared nested method denial PASS');
