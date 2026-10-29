import {settleReservedCredits} from '../credit-reservations.js';
import type {studioTasks} from '../db/schema.js';
// The customer never pays more app credits than the accepted quote. Provider
// overrun is surfaced operationally, not silently turned into customer debt.
export async function settleStudioTask(task:typeof studioTasks.$inferSelect,providerCredits:number){
 const billing=(task.input as any)?.billing;if(!billing)throw new Error('Studio task has no approved quote/reservation');
 const quote=billing.quote;const reserved=Number(quote.appCredits),cap=Number(quote.providerCreditCap);
 if(!Number.isFinite(providerCredits)||providerCredits<0||cap<=0||reserved<=0)throw new Error('Unverifiable studio charge');
 const chargeAmount=Math.min(reserved,Math.ceil(providerCredits/cap*reserved));
 await settleReservedCredits({userId:task.userId,projectId:task.projectId,reservationKey:billing.reservationKey,chargeAmount,kind:'studio_settle',description:providerCredits>cap?'Studio task settled at approved cap; provider overrun requires review':'Studio task actual cost settlement',idempotencyKey:`studio-settle:${task.id}`});
 return {chargeAmount,overrun:providerCredits>cap};
}
