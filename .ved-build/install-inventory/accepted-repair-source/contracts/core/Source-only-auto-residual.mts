// PRE-EXISTING RESIDUAL WITNESS, compile-only. Never execute or fetch a model.
// Current AutoProcessor declaration permits these assignments even though
// config can select MgpstrProcessor through the exported processors barrel.
import {AutoProcessor, Processor} from '@huggingface/transformers';
const configSelected:Promise<Processor> = AutoProcessor.from_pretrained('synthetic-source-only');
async function ordinaryView(){
 const value = await configSelected;
 const advertisedStrings:string[] = value.batch_decode([[1,2,3]]);
 return advertisedStrings;
}
// A broader truthful factory union must reject the un-narrowed base assignment.
