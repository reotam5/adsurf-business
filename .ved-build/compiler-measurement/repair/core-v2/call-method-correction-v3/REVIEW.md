# Mgpstr own-method projection correction v3

Source only, unrun, not adopted. No compiler, JavaScript, model, process, database or shared-checkout execution. This packet replaces only the local core-v2 declaration overlay bytes, not the diagnostic catalogue or contract expectations.

## Actual cause

Actual positive-core.stdout from the supplied sqlitev3 terminal packet contains sole TS2425 at declaration line71. The old overlay is byte-matched to that run's actual overlay-evidence after vector, not assumed from an earlier draft. Its SHA256 is d703fa224579fb1e51399a79a811a8d29e181fd1216691853f5bd43081decb4e.

Omit<Processor,'batch_decode'> retains _call through a mapped property. Although the original Processor declared a method, the projected base exposes that member as a property. Mgpstr's unchanged own _call method then collides with the mapped property under TypeScript's property-versus-method override check. This is a projection artifact, not evidence the actual runtime method is a property or that the specialized decoder must be widened.

## Narrow correction

Exclude '_call' alongside 'batch_decode' from the projected inherited surface. The specialized class already declares its exact own _call(images:any,text?:any):Promise<any> below. No replacement overload, base-property cast, suppression or widened output is needed. The comment is updated to describe the two omitted own overrides.

The published Mgpstr instance retains its own _call signature. Its callable closure still has the explicit original Processor call signature. Constructor args, preserved static fields, projected prototype, specialized from_pretrained result, specialized tuple decoder/structured output, and deliberate non-assignability to ordinary Processor are unchanged. The internal projected base loses _call only where the subclass immediately supplies the real method. No runtime source changes.

## Verification boundary

Review actual before/after diff and hashes; then HIS may incorporate this target into a separately admitted exact overlay/contract run. Existing positive-core, negative-core and worker factory-linkage fixtures must stay unchanged. Their exact method/callable/member/constructor/static/factory/decoder and inferred ASR factory checks should expose any regression. No catalogue edit or weakening of contracts to accept TS2425 is proposed. Do not claim positive-core now passes until an actual compiler result exists.

Current source/runtime/Node/compiler/dependency vectors must be rebound by HIS's sole-writer process. Ordinary clean core build/dist and bridge application/browser validation remain later gates. Node/web positive success from the supplied finite measurement does not qualify this unrun correction or general native/runtime loadability. The deliberate Mgpstr-vs-Processor assignability change and existing AutoProcessor/pipeline limitation remain as already reviewed; supported Whisper-path scope is unchanged.
