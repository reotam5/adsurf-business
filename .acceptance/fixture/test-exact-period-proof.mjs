import assert from 'node:assert/strict';
import {expectedPeriod,assertExactPeriod} from './exact-period-proof.mjs';
const fixture=(start,end)=>({invoice:{lines:{data:[{period:{start,end}}]}}});
assert.deepEqual(expectedPeriod(fixture(1700000000,1702592000)),{start:1700000000,end:1702592000});
for(const pair of [[null,1702592000],['1700000000',1702592000],[NaN,1702592000],[1.1,3],[0,4],[5,5],[6,5],[Number.MAX_SAFE_INTEGER+1,Number.MAX_SAFE_INTEGER+2]])assert.throws(()=>expectedPeriod(fixture(...pair)));
const row={stripe_subscription_id:'sub_synthetic',start_matches:true,end_matches:true};
assertExactPeriod([row],'sub_synthetic');
for(const rows of [[],[row,row],[{...row,stripe_subscription_id:'wrong'}],[{...row,start_matches:false}],[{...row,end_matches:false}],[{...row,start_matches:'true'}],[{...row,end_matches:1}],[{...row,end_matches:null}]])assert.throws(()=>assertExactPeriod(rows,'sub_synthetic'));
console.log(JSON.stringify({validExpectedPeriod:true,invalidExpectedPeriodNegatives:8,exactProofAccepted:true,missingDuplicateIdentityMismatchTypeNegatives:8,dbCalls:0,dateParsing:false}));
