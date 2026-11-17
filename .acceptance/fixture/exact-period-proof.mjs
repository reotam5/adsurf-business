import assert from 'node:assert/strict';
export function expectedPeriod(fixture){
 const period=fixture?.invoice?.lines?.data?.[0]?.period;
 assert.ok(Number.isSafeInteger(period?.start)&&period.start>0,'invalid expected period start');
 assert.ok(Number.isSafeInteger(period?.end)&&period.end>period.start,'invalid expected period end');
 return period;
}
export function assertExactPeriod(rows,subscriptionId){
 assert.equal(rows.length,1);
 assert.equal(rows[0].stripe_subscription_id,subscriptionId);
 assert.equal(rows[0].start_matches,true);
 assert.equal(rows[0].end_matches,true);
}
