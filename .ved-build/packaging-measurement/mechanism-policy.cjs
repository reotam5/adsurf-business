'use strict';
const assert=require('node:assert/strict');
// Replaced only by the exact pinned single-line production helper function.
__BUDGET_FUNCTION__
let checks=0;
for(const [count,depth]of [[0,0],[1,1],[1001,1],[50000,128]]){cleanupBudget(count,depth);checks++;}
for(const [count,depth]of [[50001,1],[1,129],[-1,0],[0,-1],[NaN,0]]){assert.throws(()=>cleanupBudget(count,depth));checks++;}
process.stdout.write(JSON.stringify({status:'EXACT_PRODUCTION_BOUNDARY_PREDICATES_ONLY',checks,noFilesystemExhaustion:true})+'\n');
