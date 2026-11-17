// Identical seed/preload/env path, with one diagnostic sibling invocation only.
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
const seed=spawnSync(process.execPath,['/fixture/seed-synthetic.mjs'],{encoding:'utf8',env:process.env,timeout:90000,maxBuffer:262144});
if(seed.status!==0)throw Error('Synthetic seed failed: '+seed.stdout+seed.stderr);
const r=spawnSync(process.execPath,['--import','/fixture/mock-readonly-preload.mjs','/fixture/recovery-exception-diagnostic.mjs'],{encoding:'utf8',env:process.env,timeout:90000,maxBuffer:262144});
let provider;
try {provider=JSON.parse(fs.readFileSync(process.env.DEL_PROVIDER_RECEIPT_FILE??'/tmp/del-provider-receipt.json','utf8'));}catch(error){provider={receiptError:String(error?.message??error)};}
console.log(JSON.stringify({type:'private_synthetic_recovery_carrier_v1',acceptance:false,childStatus:r.status,childSignal:r.signal,childError:r.error?.message,stdout:r.stdout,stderr:r.stderr,provider}));
process.exitCode=1; // Stop harness before any recovery acceptance or generation2.
