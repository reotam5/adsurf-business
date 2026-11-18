# MgpstrProcessor semantic declaration review v2

2026-11-18. Source-only preparation, not accepted repair, not typechecked or adopted. No compiler, product/library JavaScript, model, network inference, install, build or shared checkout write performed.

## Conclusion

A narrowly scoped one-declaration candidate is prepared, but cannot yet be called qualified. The actual JavaScript has incompatible method substitution: Processor token decoding takes token batches and returns string[], while MgpstrProcessor batch_decode takes exactly three logits tensors and returns generated_text/scores/three prediction arrays. The existing inheritance promise is false. A semantic declaration correction must stop advertising substitutability instead of widening or suppressing the conflict.

The candidate projects the inherited instance surface without batch_decode, explicitly restores its callable signature, preserves constructor arguments and static fields, omits stale prototype/factory statics, and declares the real specialized from_pretrained result. It retains the subclass's original tuple/structured decoder declaration byte-for-byte. Runtime code and base Processor declarations are unchanged. This is a declaration description of the specialized runtime surface, not a runtime mixin or replacement class.

Independent source review plus later contained typecheck and contract controls are still required. A second, pre-existing AutoProcessor hole is explicitly not repaired by this one-file candidate. Do not promote a future clean compiler exit into whole-package type soundness.

## Bound evidence

- Actual terminal artifact SHA256 cc2d29e3b8b169d656183033a0de721d8fee3e73061232e42f74f2041b9fc1dd. Its retained core stdout contains the one TS2416 dependency diagnostic.
- All 15 original dependency source files in this packet were independently byte-hashed against allInstalledFiles in that accepted terminal inventory. All match; exact paths/hashes/sizes are in source-bindings.json. This includes source and declarations for base, subclass, callable, automatic dispatcher, export barrel and pipelines.
- Original installed package is Transformers3.8.1. No runtime dependency version change is proposed.
- Local product source search found its only direct Transformers import in packages/opencut-core/src/services/transcription/worker.ts. It imports pipeline and ASR types and calls automatic-speech-recognition; no direct Mgpstr or AutoProcessor call was found in that retained source. This is historical retained source context and must be rebound to the current full product vector before execution/adoption.

## Contract analysis

| Surface | Actual source / declaration fact | Candidate treatment |
| --- | --- | --- |
| Base decoder | Delegates token batches to tokenizer, returns string[] | Unchanged, no widened unions or fake overload |
| Mgpstr decoder | Destructures three logits tensors, decodes char/BPE/wordpiece and fuses predictions | Original tuple input and structured result retained |
| Remaining instance members | Config/components/template; image/tokenizer/feature extractor getters; chat template, decode and _call | Omit excludes only batch_decode; other public members retained |
| Callable instance | Callable constructor returns closure delegating to closure._call, with new.target.prototype | Restored explicitly using Parameters<Processor>/ReturnType<Processor>; plain Omit loses this |
| Construction | Subclass has no constructor; inherited config/components/chat_template arguments | ConstructorParameters<typeof Processor> forwarded in ambient constructor type |
| Static fields | classes, uses_processor_config, uses_chat_template_file inherited; image/tokenizer classes specialized | Mapped static members retained; own specialized fields unchanged |
| Prototype | Actual chain remains Mgpstr -> Processor despite incompatible decoder | Projected prototype describes safe inherited view; no claim Mgpstr is assignable to Processor |
| Specialized factory | Runtime override calls super.from_pretrained with this constructor, loads extra tokenizers, replaces components and returns that object | Explicit Promise<MgpstrProcessor>; preserves original base factory parameters |
| Base factory | Processor.from_pretrained constructs new this; its published direct base result is Processor | Unchanged; no generalized factory redesign |
| Further subclasses | new.target and this can produce a further subclass | Construction/inherited callable surface kept; factory promises Mgpstr, not exact derived type, a safe loss of precision |
| Generic call signature | Existing inherited (...args:any[])=>any is broad in published Callable | Preserved, not claimed newly type-safe; no new any or unknown assertion used to mask decoder |

The projected base identifier exists only inside .d.ts. It is not an exported runtime symbol and requires no JavaScript file. Declaration maps retain upstream source mapping and will not describe the additional projection accurately; provenance must identify the reviewed overlay instead of treating it as pristine generated upstream output. A patch lifecycle/packaging mechanism is not supplied or adopted here.

## Why the naive variants are rejected

- Omit<Processor,'batch_decode'> alone drops the instance call signature.
- Intersecting with typeof Processor retains its old constructor signature, prototype and factory result, reintroducing the false ordinary-Processor claim.
- Returning string[] from specialized batch_decode lies about its runtime object result.
- Adding a base-input overload to the specialized method advertises inputs that runtime does not accept.
- Broadening Processor.batch_decode globally to any or a union weakens unaffected callers and does not preserve its ordinary return guarantee.
- skipLibCheck, expected-error on the dependency declaration, ambient augmentation, package exclusion and internal application subpath imports are not semantic repairs.
- Upstream PR1785 renames runtime batch_decode to decode_logits. That changes the existing public runtime API and is not a declaration-only backport.

## Remaining automatic factory boundary

AutoProcessor source imports the processors export barrel and indexes it using processor_class from configuration. That barrel exports MgpstrProcessor. Therefore AutoProcessor.from_pretrained can return the specialized object although its published declaration promises Processor. This was already unsound before the candidate; removing the explicit subclass inheritance error does not fix it.

A broader truthful boundary would return Promise<Processor | MgpstrProcessor>, require narrowing before batch_decode, and review all pipeline processor properties/constructors and automatic factory consumers. Blindly unioning the base class itself is not the same correction. Pipeline declarations currently expose Processor and their implementations trust task/model pairing; several call its base decoder, including Moonshine ASR. A union change needs explicit task/model contract review, not local casts to force old callers to pass. No broader delta is included or recommended for immediate adoption.

The currently requested qualification scope is the supported Whisper path plus this local declaration correction. Keep the automatic-factory limitation visible; do not call it whole-package repair. A broader union redesign is outside this packet unless actual usage changes.

## v2 factory-to-worker linkage delta

worker-linkage.mts supplements the initial separately declared ASR contract. It infers an awaited pipeline factory result using the actual worker factory expression with dtype:q4/device:auto and the exact typed progress callback/map accounting/WorkerResponse notification. There is no worker double cast or new cast. It asserts the inferred factory result is non-any and assignable to AutomaticSpeechRecognitionPipeline, then calls that inferred object with the actual chunk/stride constants, task:transcribe, language auto handling and return_timestamps:true. The actual array-vs-single result narrowing and segment extraction follow, with additional non-any/result-type assertions. Type imports include the actual WorkerResponse and TranscriptionSegment, so the callback remains linked to product message contracts. Actual worker/audio/types originals and extraction metadata are included. Only the cancellation early return is omitted in this compile-only wrapper. The fixture is never executed and must use the actual core compiler options; no stricter/different indexed-access setting is silently substituted. Source rebind and finite compiler review remain required.

DQA direction relayed by parent accepts the local candidate for finite testing with deliberate breaking assignability and existing automatic-factory/pipeline limitation. Broader redesign is not needed for the currently supported Whisper path unless usage evidence changes. This is test preparation, not compiler or runtime acceptance. The original ASR fixture alone and the original worker double cast are explicitly not evidence of inferred factory linkage.

## Prepared validation controls, not executed

contracts.mts asserts specialized input/output and non-any result, unchanged base result, all inherited instance keys, callable args/result, constructor args, static keys/fields, specialized factory args/result, construction of a further subclass, loss of false base assignability, root package import and ordinary ASR call/result types.

negative-contracts.mts contains nine invalid sites with no suppression comments: base instance assignment, base constructor assignment, string[] result assignment, token-id input, single Tensor input, short and long tuples, unsupported decode-options argument, and passing a tensor tuple to the base decoder. A later finite validator must require every expected site to fail and no unexpected positive-site or dependency diagnostic. A zero-error negative test is failure, not success.

Source-only-auto-residual.mts is a witness of the remaining AutoProcessor declaration promise, not a valid model execution. It must never be run. If the broader union option is chosen, that witness should stop assigning to Processor without narrowing.

Later execution must be separately admitted, using actual accepted Node/TypeScript/dependency/source pins and no product runtime/model calls. Suggested phases: baseline diagnostics, candidate overlay hash/readback in an isolated copy, positive/negative compile contracts with skipLibCheck:false and no emit, full ordinary core compiler/build and dependent readsets, before/after complete vectors, ownership cleanup. No failed-emitted dist becomes ordinary runtime dist. Exact negative diagnostics need actual compiler measurement before freezing a diagnostic manifest; no diagnostic identities were invented in this packet.

## External source notes

1. https://github.com/huggingface/transformers.js/issues/1448 - upstream issue reproduces the incompatible decoder declaration, closed status does not prove a released repair. Fetched in this review.
2. https://github.com/huggingface/transformers.js/pull/1785 - currently open, proposes runtime rename to decode_logits and test updates. Fetched in this review. Not a type-only repair.
3. https://www.typescriptlang.org/docs/handbook/utility-types.html - Omit works on properties; Parameters, ConstructorParameters and ReturnType project signatures, with overload limitations. Fetched in this review.
4. https://www.typescriptlang.org/docs/handbook/mixins.html - constructor/static/instance sides need separate modeling; source used as design context, not proof this unrun declaration compiles. Fetched in this review.

The decisive evidence is the exact accepted dependency source bytes, not external workaround comments. No external suggestion supplied authority to install, patch or execute.
