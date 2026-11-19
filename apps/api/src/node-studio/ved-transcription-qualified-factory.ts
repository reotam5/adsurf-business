import {db} from "../db/index.js";
import {assertVedIncrementalSchemaReady} from "./ved-schema-readiness.js";
// No production caller/timer/listener installed. A reviewed empty registry
// returns undefined BEFORE touching native filesystem/daemon/model. This is
// the sole composition factory; it cannot approve arbitrary DI booleans.
import {resolveQualifiedVedTranscriptionImage} from "./ved-transcription-image-qualification.js";
export async function openReviewedVedTranscriptionEngine(input:Parameters<typeof resolveQualifiedVedTranscriptionImage>[0],host:{root:string;daemonSocket:string;daemonId:string;modelDirectory:string}){
 const image=resolveQualifiedVedTranscriptionImage(input);if(!image)return undefined;
 await assertVedIncrementalSchemaReady(db);
 const [{DockerTranscriptionSupervisor},{createContainedCompositionStage},{createFixedClaimAsrStaging},{createQualifiedTranscriptionEngine}]=await Promise.all([import("./ved-transcription-supervisor.js"),import("./ved-transcription-composition.js"),import("./ved-transcription-staging.js"),import("./ved-transcription-engine.js")]);
 const platform=process.platform==="linux"?(process.arch==="arm64"?"linux/arm64":process.arch==="x64"?"linux/amd64":null):null;
 if(platform!==image.platform)throw new Error("Reviewed transcription platform differs from host");
 // Both claim namespaces share exactly one native-exclusive private root and
 // daemon capability. Their image/resource limits come from the reviewed row,
 // not the host config or immutable job snapshot.
 const common={root:host.root,daemonSocket:host.daemonSocket,daemonId:host.daemonId,modelDirectory:host.modelDirectory,qualificationId:image.qualificationId,modelIdentity:image.modelIdentity,cpus:image.cpus,pids:image.pids};
 const asr=await DockerTranscriptionSupervisor.open({...common,stage:"asr",imageDigest:image.imageDigest,memoryBytes:image.memoryBytes,maxRunSeconds:image.maxRunSeconds});
 const composer=await DockerTranscriptionSupervisor.open({...common,stage:"composer",imageDigest:image.composerImageDigest,memoryBytes:image.composerMemoryBytes,maxRunSeconds:image.composerMaxRunSeconds});
 const composition=createContainedCompositionStage(image,composer,asr);const staging=createFixedClaimAsrStaging(image,asr);
 const engine=createQualifiedTranscriptionEngine(image,asr,composition,staging);
 return {engine,runtime:{qualificationId:image.qualificationId,modelIdentity:image.modelIdentity,multilingual:true as const,sampleRate:16000 as const,maxDurationSeconds:image.maxDurationSeconds,maxRunSeconds:image.maxRunSeconds}};
}

// Registration is inert until an application explicitly asks for one bounded
// tick. No interval/listener/service is installed here, on import or otherwise.
export async function prepareReviewedVedTranscriptionWorker(input:Parameters<typeof resolveQualifiedVedTranscriptionImage>[0],host:Parameters<typeof openReviewedVedTranscriptionEngine>[1]){
 const qualified=await openReviewedVedTranscriptionEngine(input,host);if(!qualified)return undefined;
 const {tickVedTranscriptionWorker}=await import("./ved-transcription-worker.js");
 return Object.freeze({runtime:Object.freeze(qualified.runtime),async tick(deps:import("./app/deps.js").StudioAppDeps):Promise<boolean>{
  // Supply only this resolver's runtime. Do not use a caller's qualification
  // object as an authority upgrade for worker claim or bridge invocation.
  return tickVedTranscriptionWorker({...deps,vedTranscriptionRuntime:qualified.runtime},qualified.engine);
 }});
}
