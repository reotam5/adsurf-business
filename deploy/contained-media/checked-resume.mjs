import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { putComposeBytes, deleteObject, objectAbsent } from "./dist/node-studio/storage.js";
import { ComposeSupervisorClient } from "./dist/node-studio/compose-supervisor-client.js";
const [run, lease, owner, actor, old] = process.argv.slice(2),
  sql = postgres(process.env.DATABASE_URL);

const dbURL = new URL(process.env.DATABASE_URL);

if (dbURL.hostname !== "dev-db" || dbURL.pathname !== "/adsurf") throw Error("DEV DB pin mismatch");

const host = await new ComposeSupervisorClient(process.env.STUDIO_COMPOSE_SUPERVISOR_SOCKET).status(run, lease);

if (host.state !== "succeeded_unfetched" || host.quiescent !== true) throw Error("exact host result not quiescent");

const key = "studio-compose-canary/" + randomUUID();

await putComposeBytes(key, Buffer.from("operator-canary"), "text/plain", AbortSignal.timeout(10000));

await deleteObject(key, AbortSignal.timeout(10000));

if (!(await objectAbsent(key, AbortSignal.timeout(10000)))) throw Error("canary absent unconfirmed");

await sql.begin(async (tx) => {
  const rows =
    await tx`update studio_node_runs set compose_put_limit=6,compose_resume_count=1,compose_paused=false,compose_put_next_at=now(),compose_owner_heartbeat=now()-interval '5 minute',error_message='保存処理を再開しています。' where id=${run} and kie_task_id=${lease} and compose_owner_token=${owner} and status='running' and compose_paused and compose_host_quiescent and compose_resume_count=0 and compose_put_attempts=5 and compose_put_limit=5 returning id`;
  if (rows.length !== 1) throw Error("resume owner/lease CAS lost");
  await tx`insert into studio_compose_run_actions(id,run_id,original_run_id,action,actor,old_api_incarnation)values(${randomUUID()},${run},${run},'single_extension_to_six',${actor},${old})`;
  await tx`update studio_compose_run_alerts set resolved_at=now() where run_id=${run}`;
});

console.log("CHECKED_WRAPPER_RESUMED", run);

await sql.end();

process.exit(0);
