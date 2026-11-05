// Server-recorded acquisition facts, NOT a license or reuse authorization.
export type AcquisitionKind = 'direct_upload' | 'generation' | 'workflow_copy';
export type AssetProvenanceRow = {
  source: string; runId: string | null; workflowId: string | null;
  acquisitionKind?: string | null; acquisitionRecordedAt?: Date | null;
  copiedFromAssetId?: string | null; copiedViaWorkflowId?: string | null;
};
export type AssetAcquisition = AcquisitionKind | 'legacy_unknown' | 'invalid';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function classifyAssetAcquisition(row:AssetProvenanceRow):AssetAcquisition{
  if(row.acquisitionKind==null)return 'legacy_unknown';
  if(!(row.acquisitionRecordedAt instanceof Date)||!Number.isFinite(row.acquisitionRecordedAt.getTime()))return 'invalid';
  if(row.acquisitionKind==='workflow_copy')return row.source==='upload'&&row.runId===null&&row.workflowId===null&&row.copiedFromAssetId&&UUID.test(row.copiedFromAssetId)&&row.copiedViaWorkflowId&&UUID.test(row.copiedViaWorkflowId)?'workflow_copy':'invalid';
  if(row.copiedFromAssetId!=null||row.copiedViaWorkflowId!=null)return 'invalid';
  if(row.acquisitionKind==='direct_upload')return row.source==='upload'&&row.runId===null&&row.workflowId===null?'direct_upload':'invalid';
  if(row.acquisitionKind==='generation')return row.source==='generated'&&!!row.runId&&UUID.test(row.runId)&&!!row.workflowId&&UUID.test(row.workflowId)?'generation':'invalid';
  return 'invalid';
}
export function uploadAcquisition(now:Date){return {acquisitionKind:'direct_upload' as const,acquisitionRecordedAt:now,copiedFromAssetId:null,copiedViaWorkflowId:null};}
export function generationAcquisition(now:Date){return {acquisitionKind:'generation' as const,acquisitionRecordedAt:now,copiedFromAssetId:null,copiedViaWorkflowId:null};}
export function workflowCopyAcquisition(assetId:string,workflowId:string,now:Date){
  if(!UUID.test(assetId)||!UUID.test(workflowId))throw Error('invalid copy lineage');
  return {acquisitionKind:'workflow_copy' as const,acquisitionRecordedAt:now,copiedFromAssetId:assetId,copiedViaWorkflowId:workflowId};
}
// Conservative new-library eligibility only. Existing workflow access semantics
// must not be broadened or retroactively revoked by this helper.
export function acquisitionEligibleForLibrary(row:AssetProvenanceRow):boolean{
  const kind=classifyAssetAcquisition(row);return kind==='direct_upload'||kind==='generation';
}
