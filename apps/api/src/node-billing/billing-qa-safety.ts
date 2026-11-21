export type BillingQaTarget = { database: string; password: string; systemIdentifier: string; url: URL };

export function readBillingQaTarget(env: Record<string, string | undefined>): BillingQaTarget {
  if (env.ADSURF_BILLING_QA_DISPOSABLE !== "1") throw new Error("Disposable QA runner marker missing");
  const token = env.ADSURF_BILLING_QA_DB_TOKEN ?? "";
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("Disposable QA database token is invalid");
  const database = `adsurf_billing_qa_${token.slice(0, 16)}`;
  const systemIdentifier = env.ADSURF_BILLING_QA_SYSTEM_IDENTIFIER ?? "";
  if (!/^[0-9]{10,30}$/.test(systemIdentifier)) throw new Error("Disposable QA Postgres system identifier is missing");
  let url: URL;
  try { url = new URL(env.DATABASE_URL ?? ""); } catch { throw new Error("Disposable QA DATABASE_URL is invalid"); }
  if (url.protocol !== "postgres:" || url.hostname !== "127.0.0.1" || !url.port
      || url.username !== "test" || url.password !== token || url.pathname !== `/${database}`
      || url.search || url.hash) throw new Error("Only the runner's loopback disposable Postgres URL is accepted");
  if (env.ADSURF_BILLING_QA_DATABASE !== database) throw new Error("Disposable QA database name does not match its runner token");
  return { database, password: token, systemIdentifier, url };
}

export function assertBillingQaDatabaseIdentity(identity: any, target: BillingQaTarget): void {
  if (identity?.database !== target.database || identity?.username !== "test"
      || String(identity?.system_identifier ?? "") !== target.systemIdentifier) {
    throw new Error("Disposable Postgres container identity check failed before schema setup");
  }
}

export function assertBillingQaSchemaEmpty(relationCount: number): void {
  if (!Number.isSafeInteger(relationCount) || relationCount !== 0) {
    throw new Error("Disposable QA schema must be empty; refusing all DDL");
  }
}
