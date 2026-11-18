// All expressions below MUST produce diagnostics with the local candidate.
// No expect-error or ignore directives. Later validator must match each failed site.
import {MgpstrProcessor,Processor,Tensor} from '@huggingface/transformers';
declare const m:MgpstrProcessor;
declare const t:Tensor;
declare const ids:number[][];
const badBase:Processor=m;
const badConstructor:typeof Processor=MgpstrProcessor;
const badStrings:string[]=m.batch_decode([t,t,t]);
m.batch_decode(ids);
m.batch_decode(t);
m.batch_decode([t,t]);
m.batch_decode([t,t,t,t]);
m.batch_decode([t,t,t], {skip_special_tokens:true});
Processor.prototype.batch_decode([t,t,t]);
