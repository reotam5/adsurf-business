import{z}from'zod';
export const assetReviewSchema=z.object({passed:z.boolean(),identity:z.boolean(),coverage:z.boolean(),layout:z.boolean(),geometry:z.boolean(),issues:z.array(z.object({code:z.string().min(1).max(80),evidence:z.string().min(1).max(1000),repair:z.string().min(1).max(1500)})).max(12)}).strict();
export type AssetReview=z.infer<typeof assetReviewSchema>;
export function qualityDecision(review:AssetReview,repairs:number,maxRepairs=1){
 if(review.passed&&review.identity&&review.coverage&&review.layout&&review.geometry&&!review.issues.length)return{state:'ready-for-owner-review' as const};
 if(repairs>=maxRepairs)return{state:'quality-blocked' as const,reason:'Bounded repair attempts exhausted; failed output preserved, never approved'};
 if(!review.issues.length)return{state:'quality-blocked' as const,reason:'Reviewer did not provide actionable evidence'};
 return{state:'repair' as const,instructions:review.issues.map(i=>`${i.code}: ${i.evidence}\nRequired repair: ${i.repair}`).join('\n')};
}
export async function runAssetQualityLoop(input:{candidateId:string;maxRepairs:number;checkpoint:any;save:(state:any)=>Promise<void>;review:(candidateId:string,step:string)=>Promise<AssetReview>;repair:(candidateId:string,instructions:string,step:string)=>Promise<string>;validateReview?:(candidateId:string,review:AssetReview)=>Promise<AssetReview>}){
 const state=input.checkpoint;state.originalCandidateId??=input.candidateId;state.candidateId??=input.candidateId;state.repairs??=0;state.reviews??=[];state.rawReviews??=[];
 for(;;){const reviewStep=`asset-review-${state.repairs}`;let review=state.reviews[state.repairs];if(!review){state.phase='inspecting';await input.save(state);review=assetReviewSchema.parse(await input.review(state.candidateId,reviewStep));state.rawReviews[state.repairs]=structuredClone(review);state.reviews[state.repairs]=review;await input.save(state)}
  if(input.validateReview){state.rawReviews[state.repairs]??=structuredClone(review);review=await input.validateReview(state.candidateId,review);state.reviews[state.repairs]=review;await input.save(state)}
  const decision=qualityDecision(review,state.repairs,input.maxRepairs);state.decision=decision;
  if(decision.state!=='repair'){state.phase=decision.state;await input.save(state);return state}
  state.phase='repairing';await input.save(state);const repaired=await input.repair(state.candidateId,decision.instructions,`asset-repair-${state.repairs+1}`);state.candidateId=repaired;state.repairs++;await input.save(state);
 }
}
