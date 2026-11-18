import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {resolveQualifiedVedTranscriptionImage,qualifiedVedTranscriptionRequest} from "../../apps/api/src/node-studio/ved-transcription-image-qualification.js";
const selfManifest=Buffer.from(JSON.stringify({qualificationId:"self-asserted",modelIdentity:"self-asserted",qualified:true}));
const forged={qualificationId:"self-asserted",actualImageDigest:"sha256:"+"1".repeat(64),actualComposerImageDigest:"sha256:"+"2".repeat(64),composerManifestBytes:selfManifest,composerQualificationReportBytes:Buffer.from("self-asserted composer"),platform:"linux/arm64",manifestBytes:selfManifest,qualificationReportBytes:Buffer.from("all tests passed")};
assert.equal(resolveQualifiedVedTranscriptionImage(forged),undefined);
assert.equal(resolveQualifiedVedTranscriptionImage({...forged,manifestBytes:Buffer.alloc(16*1024+1)}),undefined);
assert.throws(()=>qualifiedVedTranscriptionRequest({qualificationId:"self-asserted",manifestSha256:createHash("sha256").update(selfManifest).digest("hex")} as never,"en"),/No reviewed/);
console.log("TRANSCRIPTION_IMAGE_TRUST_SOURCE_PASS: empty host-reviewed registry refuses self-manifest/self-report/self-hash and forged structural runtime; no approved row/image/model/download/runtime");
