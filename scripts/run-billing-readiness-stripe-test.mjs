// Guarded local Stripe TEST-mode pass. Reads one env file without sourcing it in a
// shell, accepts only test-mode Stripe keys, forwards only those three values, and
// delegates database isolation/cleanup to run-billing-readiness-test.sh.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envPath = process.env.ADSURF_STRIPE_TEST_ENV_FILE;
if (!envPath) {
  console.error("Set ADSURF_STRIPE_TEST_ENV_FILE to the local env file containing Stripe TEST credentials.");
  process.exit(2);
}
const source = dotenv.parse(readFileSync(envPath));
const secret = source.STRIPE_TEST_SECRET_KEY ?? source.STRIPE_SECRET_KEY;
const publishable = source.STRIPE_TEST_PUBLISHABLE_KEY ?? source.STRIPE_PUBLISHABLE_KEY;
const webhook = source.STRIPE_TEST_WEBHOOK_SECRET ?? source.STRIPE_WEBHOOK_SECRET;
if (!secret?.startsWith("sk_test_") || !publishable?.startsWith("pk_test_") || !webhook?.startsWith("whsec_")) {
  console.error("The selected env file must contain Stripe TEST secret, publishable, and webhook keys; no tests were run.");
  process.exit(2);
}

const childEnv = {};
for (const name of ["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "LANG", "LC_ALL"]) {
  if (process.env[name]) childEnv[name] = process.env[name];
}
Object.assign(childEnv, {
  ADSURF_BILLING_QA_STRIPE_TEST: "1",
  STRIPE_TEST_SECRET_KEY: secret,
  STRIPE_TEST_PUBLISHABLE_KEY: publishable,
  STRIPE_TEST_WEBHOOK_SECRET: webhook,
});
if (process.env.ADSURF_BILLING_QA_INTERACTIVE === "1") {
  childEnv.ADSURF_BILLING_QA_INTERACTIVE = "1";
}
if (process.env.ADSURF_BILLING_QA_CLOCK_ONLY === "1") {
  childEnv.ADSURF_BILLING_QA_CLOCK_ONLY = "1";
}

console.log("Running disposable billing checks with Stripe TEST-only credentials; no live credentials are passed.");
const child = spawn("bash", [path.join(repoRoot, "scripts/run-billing-readiness-test.sh")], { cwd: repoRoot, env: childEnv, stdio: "inherit" });
child.on("error", (error) => { console.error(`Could not start billing TEST runner: ${error.message}`); process.exitCode = 2; });
child.on("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
