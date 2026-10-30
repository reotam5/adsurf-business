import{Annotation,StateGraph,START,END}from'@langchain/langgraph';
import type{BaseCheckpointSaver}from'@langchain/langgraph-checkpoint';
import{z}from'zod';
export const creativeReviewSchema=z.object({stories:z.array(z.object({index:z.number().int().min(0),distinctHook:z.number().int().min(1).max(5),visualReadability:z.number().int().min(1).max(5),productRelevance:z.number().int().min(1).max(5),feasibility:z.number().int().min(1).max(5),evidence:z.string().min(20).max(1800),fix:z.string().max(1200)}).strict()).min(2).max(3)}).strict();
export type CreativeReview=z.infer<typeof creativeReviewSchema>;
const State=Annotation.Root({brief:Annotation<string>,candidate:Annotation<any>,review:Annotation<CreativeReview>,revisions:Annotation<number>,approvedForReview:Annotation<boolean>});
export function passesCreativeReview(review:CreativeReview,count:number){return review.stories.length===count&&new Set(review.stories.map(s=>s.index)).size===count&&review.stories.every(s=>s.index<count&&s.distinctHook>=4&&s.visualReadability>=4&&s.productRelevance>=4&&s.feasibility>=4)}
// Framework owns the graph loop/checkpoints. The application owns tool authority,
// provider accounting and uncertain-submission recovery. No tools spend here.
export function buildCreativeGraph(tools:{draft:(brief:string,step:string,feedback?:CreativeReview,previousCandidate?:any)=>Promise<any>;critique:(candidate:any,step:string)=>Promise<CreativeReview>},checkpointer:BaseCheckpointSaver,maxRevisions=1){
 return new StateGraph(State)
 .addNode('draft',async s=>({candidate:await tools.draft(s.brief,'draft'),revisions:0}))
 .addNode('critique',async s=>{const review=creativeReviewSchema.parse(await tools.critique(s.candidate,`critique-${s.revisions}`));return{review,approvedForReview:passesCreativeReview(review,s.candidate.proposals?.length??0)}})
 .addNode('revise',async s=>({candidate:await tools.draft(s.brief,'revision',s.review,s.candidate),revisions:s.revisions+1}))
 .addEdge(START,'draft').addEdge('draft','critique')
 .addConditionalEdges('critique',s=>s.approvedForReview||s.revisions>=maxRevisions?'done':'revise',{done:END,revise:'revise'})
 .addEdge('revise','critique').compile({checkpointer});
}
