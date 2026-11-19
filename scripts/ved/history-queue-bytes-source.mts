import assert from 'node:assert/strict';
import {VedPendingActions,VedHistoryBackpressureError} from '../../packages/opencut-core/src/platform/history-client.ts';
const q=new VedPendingActions();const data='漢'.repeat(1_000_000); // 3MB UTF8, not 1MB JS length.
for(let i=0;i<5;i++)q.enqueue({actionId:`large-${i}`,kind:'edit',label:'Large fixture',afterFragments:[{scope:'metadata',value:{data}}]},{data});
assert.equal(q.count,5);assert.ok(q.byteSize>30_000_000 && q.byteSize<32*1024*1024);
const before=q.byteSize;const first=q.peek()!;
assert.equal(q.canAdmit(10*1024*1024),false); // host preflight rejects before mutating.
assert.throws(()=>q.enqueue({actionId:'over-byte-budget',kind:'edit',label:'Large fixture',afterFragments:[{scope:'metadata',value:{data}}]},{data}),VedHistoryBackpressureError);
assert.equal(q.count,5);assert.equal(q.byteSize,before);assert.deepEqual(q.peek(),first);
console.log(`PASS independent 32MiB UTF8 aggregate branch at count5<8 (${before} bytes); failed admission preserves every pending candidate and preflight reports blocked before host mutation. Client queue source only.`);
