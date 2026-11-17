// Private synthetic diagnostic only. Never substitute for public-entry acceptance.
// Importing the product sibling leaves its public argv guard false. No injection,
// retry, or second pass is allowed, even if this pass partially changes fixtures.
import fs from 'node:fs';
const report={type:'private_synthetic_recovery_exception_v1',acceptance:false,invocations:0,release:process.env.STUDIO_RELEASE_ID};
let code=1;
try {
 const {runRecoveryOnlyPass}=await import('/app/apps/api/dist/recovery-only.js');
 report.invocations++;
 report.summary=await runRecoveryOnlyPass();
 report.outcome='returned';
} catch(error) {
 const text=value=>typeof value==='string'?value.slice(0,16384):undefined;
 report.outcome='threw';
 report.exception={name:text(error?.name),message:text(error?.message),stack:text(error?.stack),code:text(error?.code),severity:text(error?.severity),table_name:text(error?.table_name),column_name:text(error?.column_name),constraint_name:text(error?.constraint_name)};
} finally {
 try {const {sql}=await import('/app/apps/api/dist/db/index.js');await sql.end({timeout:2});report.poolClosed=true;}catch(error){report.poolClosed=false;report.closeError=String(error?.message??error).slice(0,2048);}
 fs.writeSync(1,JSON.stringify(report)+'\n');
 process.exitCode=code; // Always diagnostic failure, never acceptance or generation2.
}
