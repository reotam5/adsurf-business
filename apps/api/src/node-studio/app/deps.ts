// Dependency bundle for the shared application layer. The server entrypoint
// (node-studio-server.ts) already constructs every one of these today for the
// route registrations; the SAME instances are handed to the layer, so HTTP and
// MCP share billing state, rate-limit state, storage quota accounting and the
// runner - never parallel copies.
import type { BillingService } from "../billing-service.js";
import type { ContainedMediaProbe } from "../media-metadata.js";
import type { ContainedMediaConverter } from "../media-convert.js";

export type StudioAppDeps = {
  // Set only by a qualified contained ASR worker deployment. Absence fails
  // start503 before enqueue; never downloads/selects a model implicitly.
  vedTranscriptionRuntime?: {qualificationId:string;modelIdentity:string;multilingual:true;sampleRate:16000;maxDurationSeconds:number;maxRunSeconds:number};
  billing: BillingService;
  // Cash checkout capability for sale DTOs (node-billing owns the policy/env
  // facts). Absent = fail closed unavailable. Same contract as NodeStudioDeps.
  saleCapability?: () => { enabled: boolean; note?: string | null };
  mediaProbe?: ContainedMediaProbe;
  mediaConverter?: ContainedMediaConverter;
};
