// SOURCE-ONLY contract fixture. Stage product-local and typecheck only after review.
// Never execute: construction/factory/call expressions describe contracts, not model probes.
import { MgpstrProcessor, Processor, Tensor, AutoProcessor, pipeline,
    type AutomaticSpeechRecognitionPipeline, type AutomaticSpeechRecognitionOutput
} from '@huggingface/transformers';
type Assert<T extends true> = T;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Not<T extends boolean> = T extends true ? false : true;
type IsAny<T> = 0 extends (1 & T) ? true : false;
type Extends<A,B> = [A] extends [B] ? true : false;
type Surface = Omit<Processor, 'batch_decode'>;
type R = {generated_text:string[]; scores:number[]; char_preds:string[]; bpe_preds:string[]; wp_preds:string[]};
type M = MgpstrProcessor;
type DecodeInput = Assert<Equal<Parameters<M['batch_decode']>, [[Tensor,Tensor,Tensor]]>>;
type DecodeOutput = Assert<Equal<ReturnType<M['batch_decode']>, R>>;
type DecodeNotAny = Assert<Not<IsAny<ReturnType<M['batch_decode']>>>>;
type BaseOutputUnchanged = Assert<Equal<ReturnType<Processor['batch_decode']>, string[]>>;
type NotBaseSubtype = Assert<Not<Extends<M,Processor>>>;
type NotBaseConstructor = Assert<Not<Extends<typeof MgpstrProcessor, typeof Processor>>>;
type NoInstanceKeyLost = Assert<Equal<Exclude<keyof Processor, keyof M>, never>>;
type InheritedSurfaceForward = Assert<Extends<M,Surface>>;
type ConstructorArgs = Assert<Equal<ConstructorParameters<typeof MgpstrProcessor>,ConstructorParameters<typeof Processor>>>;
type FactoryArgs = Assert<Equal<Parameters<typeof MgpstrProcessor.from_pretrained>,Parameters<typeof Processor.from_pretrained>>>;
type FactoryResult = Assert<Equal<Awaited<ReturnType<typeof MgpstrProcessor.from_pretrained>>,M>>;
type CallArgs = Assert<Equal<Parameters<M>,Parameters<Processor>>>;
type CallResult = Assert<Equal<ReturnType<M>,ReturnType<Processor>>>;
type StaticKeysNotLost = Assert<Equal<Exclude<keyof typeof Processor,keyof typeof MgpstrProcessor>,never>>;
type StaticClasses = Assert<Equal<typeof MgpstrProcessor.classes,typeof Processor.classes>>;
type StaticConfig = Assert<Equal<typeof MgpstrProcessor.uses_processor_config,typeof Processor.uses_processor_config>>;
type StaticTemplate = Assert<Equal<typeof MgpstrProcessor.uses_chat_template_file,typeof Processor.uses_chat_template_file>>;
declare const tensors: [Tensor,Tensor,Tensor];
declare const args: ConstructorParameters<typeof Processor>;
const mgp = new MgpstrProcessor(...args);
const result:R = mgp.batch_decode(tensors);
const inherited:Surface = mgp;
const callableResult:ReturnType<Processor> = mgp(tensors[0]);
const loaded:Promise<M> = MgpstrProcessor.from_pretrained('synthetic-source-only');
class Derived extends MgpstrProcessor {}
const derived:R = new Derived(...args).batch_decode(tensors);
// Base factory signature is intentionally unchanged; no specialized-input overload added.
const ordinary:Promise<Processor> = Processor.from_pretrained('synthetic-source-only');
// Actual VED root-package import/ASR result contract stays present.
const asrFactory = () => pipeline('automatic-speech-recognition','synthetic-source-only',{dtype:'q4',device:'auto'});
declare const asr:AutomaticSpeechRecognitionPipeline;
const asrCall = asr(new Float32Array(),{task:'transcribe',return_timestamps:true});
type AsrResult = Assert<Extends<Awaited<typeof asrCall>,AutomaticSpeechRecognitionOutput | AutomaticSpeechRecognitionOutput[]>>;
// AutoProcessor contract is deliberately assessed in the separate residual witness.
void AutoProcessor;
