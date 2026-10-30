import{PostgresSaver}from'@langchain/langgraph-checkpoint-postgres';
import{db}from'../db/index.js';import{studioTasks,studioProviderCalls}from'../db/schema.js';import{eq}from'drizzle-orm';
import{buildCreativeGraph,creativeReviewSchema}from'./creative-orchestration.js';import{KieStudioAssistant,assistantResultSchema}from'./assistant.js';import{requestText}from'./text-provider.js';import{withPaidStep}from'./test-budget.js';
let saver:PostgresSaver|undefined;
export async function creativeSaver(){return saver??=PostgresSaver.fromConnString(process.env.DATABASE_URL!,{schema:'studio_agent'})}
export async function runCreativeStories(task:typeof studioTasks.$inferSelect,key:string,input:any){
 const checkpoint:any=structuredClone(task.output??{});checkpoint.steps??={};
 const model=process.env.KIE_TEXT_MODEL??'gpt-5-6-sol';
 // The outer task is never auto-retried after an uncertain provider boundary.
 // Persist each successful response before graph continuation. Replays reuse it.
 const step=async(name:string,fn:()=>Promise<{value:any;credits:number}>)=>{
  if(checkpoint.steps[name])return checkpoint.steps[name].value;
  const [prior]=await db.select().from(studioProviderCalls).where(eq(studioProviderCalls.id,`${task.id}:text:${name}`));if(prior)throw new Error('Existing creative step needs reconciliation before resume');
  const r=await withPaidStep(name,fn);checkpoint.steps[name]=r;await db.update(studioTasks).set({output:checkpoint,updatedAt:new Date()}).where(eq(studioTasks.id,task.id));return r.value;
 };
 const graph=buildCreativeGraph({draft:async(brief,name,feedback)=>step(name,async()=>{const a=await new KieStudioAssistant(key,model).respond({...input,message:brief+(feedback?'\n独立レビューの改善点をすべて反映して案を作り直してください。批評:'+JSON.stringify(feedback):'')+'\n今回の操作は新しいストーリー案2案だけです。既存の完成動画や編集内容は別の過去制作であり、この新しい案の完成を意味しません。proposalsはkind:storyのみ、productionPlanやeditorActionsはまだ返さないでください。'});if(a.result.proposals.length<2||a.result.proposals.some(p=>p.kind!=='story'||p.dependencyIds.length))throw new Error('Expected two or three new story options');return{value:a.result,credits:a.providerCredits}}),
 critique:async(candidate,name)=>step(name,async()=>{const p=await requestText(key,model,{instructions:'You are a strict independent advertising creative reviewer. Review the supplied story options, not the author intent. Score1..5: distinctHook (genuinely different and not generic montage), visualReadability (hook, product action and payoff understandable without dialogue or text), productRelevance (specific supported benefit, no invented claims), feasibility (15sec9:16, achievable shots and continuity). A4 means clearly production-worthy; do not rubber-stamp. Explain exact visible moments and missing beats. Return JSON only {stories:[{index:0,distinctHook:1,visualReadability:1,productRelevance:1,feasibility:1,evidence:"specific reasoning",fix:"specific fix or empty"}]} for every option.',text:JSON.stringify({brief:input.message,candidate}),images:[],maxTokens:4096});return{value:creativeReviewSchema.parse(JSON.parse(p.text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''))),credits:p.credits}})},await creativeSaver(),1);
 const state=await graph.invoke({brief:input.message,revisions:0},{configurable:{thread_id:`creative:${task.userId}:${task.id}`},recursionLimit:8});
 const candidate=assistantResultSchema.parse(state.candidate);const notes=state.review.stories.map(r=>`案${r.index+1}: 独自性${r.distinctHook}/5・映像伝達${r.visualReadability}/5・商品適合${r.productRelevance}/5・実現性${r.feasibility}/5\n${r.evidence}${r.fix?'\n改善点: '+r.fix:''}`).join('\n\n');
 return{result:{...candidate,message:candidate.message+'\n\n映像・創造性レビュー\n'+notes+(state.approvedForReview?'\n\n比較して、進めたい案を選んでください。まだ素材生成は開始しません。':'\n\n品質基準に届かない案があります。素材生成へ進めず、改善点を確認して修正します。'),proposals:state.approvedForReview?candidate.proposals:[]},providerCredits:Object.values(checkpoint.steps).reduce((n:number,s:any)=>n+s.credits,0),creativeReview:state.review,qualityPassed:state.approvedForReview,steps:checkpoint.steps};
}
