import {reserveTestCall,settleTestCall} from "./test-budget.js";
import {requestText} from "./text-provider.js";
import { z } from "zod";
import { StudioError } from "./domain.js";
import type { ImageGenerator, PromptAuthor } from "./prompt-pipeline.js";
const safeUrl=z.string().url().refine(s=>s.startsWith("https://"),"Provider media requires HTTPS");
export class KiePromptAuthor implements PromptAuthor {
 constructor(private key:string,readonly model:string,private fetcher:typeof fetch=fetch,private onCredits?:(credits:number)=>Promise<void>){}
 async author(input:Parameters<PromptAuthor["author"]>[0]){
  const result=await requestText(this.key,this.model,{instructions:input.system,text:JSON.stringify({creativeTemplate:input.template,task:input.instructions,images:input.images.map(i=>({assetId:i.assetId,role:i.role}))}),images:input.images,maxTokens:4096},this.fetcher);
  if(this.onCredits)await this.onCredits(result.credits);
  return result.text;
 }

}
export class KieImageGenerator implements ImageGenerator {
 readonly model="nano-banana-pro";
 constructor(private key:string,private fetcher:typeof fetch=fetch){}
 async generate(input:Parameters<ImageGenerator["generate"]>[0]){
  if(input.images.length>8)throw new StudioError(400,"This image model supports at most eight references");
  if(input.prompt.length>20000)throw new StudioError(400,"Authored image prompt is too long");
  await reserveTestCall('image',this.model,90000);
  const response=await this.fetcher("https://api.kie.ai/api/v1/jobs/createTask",{method:"POST",headers:{Authorization:`Bearer ${this.key}`,"Content-Type":"application/json"},body:JSON.stringify({model:this.model,input:{prompt:input.prompt,image_input:input.images.map(i=>safeUrl.parse(i.url)),aspect_ratio:input.aspectRatio,resolution:"1K",output_format:"png"}}),signal:AbortSignal.timeout(90000)});
  const body:any=await response.json().catch(()=>null);if(!response.ok||Number(body?.code)!==200||!body?.data?.taskId)throw new Error("Image provider did not confirm a task. Do not automatically resubmit.");return {taskId:String(body.data.taskId)};
 }
}
export type SceneVideoInput={prompt:string;references:{url:string;role:string}[];duration:number;aspectRatio:"9:16"|"16:9";speechRequested:boolean};
export function compileSceneVideo(input:SceneVideoInput){
 if(input.references.length>9)throw new StudioError(400,"Seedance 2 supports at most nine image references");
 if(!Number.isInteger(input.duration)||input.duration<4||input.duration>15)throw new StudioError(400,"Choose a supported scene duration between 4 and 15 seconds");
 if(input.prompt.length>19000)throw new StudioError(400,"Scene prompt is too long");
 return {model:"bytedance/seedance-2",input:{prompt:`${input.prompt}\n${input.speechRequested?"Only the explicitly requested speech, no extra narration.":"No spoken dialogue, no narration, no singing, no lip movement suggesting speech. The action must read visually. No baked-in captions or ad text."}`,reference_image_urls:input.references.map(r=>safeUrl.parse(r.url)),generate_audio:input.speechRequested,resolution:"480p",aspect_ratio:input.aspectRatio,duration:input.duration,web_search:false}};
}
export async function queryKieTask(key:string,taskId:string,fetcher:typeof fetch=fetch){
 const r=await fetcher(`https://api.kie.ai/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`,{headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(30000)});const body:any=await r.json().catch(()=>null);
 if(!r.ok||Number(body?.code)!==200||!body.data)throw new Error("Provider task status could not be verified");
 const data=body.data;let result:any={};if(data.resultJson){try{result=typeof data.resultJson==="string"?JSON.parse(data.resultJson):data.resultJson}catch{throw new Error("Provider output metadata is invalid")}}
 return {state:String(data.state),urls:z.array(safeUrl).max(10).parse(result.resultUrls??[]),credits:Number(data.creditsConsumed??NaN),error:String(data.failMsg??"").slice(0,500)};
}
