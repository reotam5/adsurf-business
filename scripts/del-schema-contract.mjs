// Source proposal only. No network, database or environment access.
export const DEL_SCHEMA = Object.freeze({
  id: "account-deletion-folded-v1",
  sha256: "e7975f6ad5f58e6c1e229fdf15a792388497d6a176a7c50a73b6b3a8b2efa74b",
  version: 1,
  file: "20261115-account-deletion-v1.sql",
  journal: "studio_del_schema_installs",
});

export const REQUIRED_TABLES = Object.freeze([
  "studio_account_deletion_schema",
  "studio_account_deletion_requests",
  "studio_workflow_attribution_anchors",
  "studio_attribution_anchor_attestation",
  "studio_deletion_operator_actions",
  "studio_retention_categories",
  "studio_account_deletion_retained_records",
  "studio_account_deletion_financial_holds",
  "studio_billing_auxiliary_operations",
  "studio_account_payment_cleanup",
]);

export function decideInstall(journal, presentObjects) {
  if (journal !== null) {
    if (journal.length !== 1 || journal[0].id !== DEL_SCHEMA.id || journal[0].sha256 !== DEL_SCHEMA.sha256)
      throw new Error("DEL journal identity mismatch");
    return "verify";
  }

  if (presentObjects.length) throw new Error("Unknown DEL schema; explicit reconciliation required");
  return "install";
}

export function requireReady(rows) {
  if (rows.length !== 1 || rows[0].ready !== true) throw new Error("DEL schema verification failed");
}
