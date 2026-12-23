import postgres from "postgres";
import { randomUUID } from "node:crypto";
const dbURL = new URL(process.env.DATABASE_URL);

if (dbURL.hostname !== "dev-db" || dbURL.pathname !== "/adsurf") throw Error("DEV DB pin mismatch");

const sql = postgres(process.env.DATABASE_URL),
  [op, runId, actor, oldIncarnation, expectedLease, expectedOwner] = process.argv.slice(2);

if (op === "list") {
  console.log(
    "OBJECT_CLEANUP_ALERTS",
    JSON.stringify(
      await sql`select q.*,a.run_id,a.object_key,a.sweep_passes,a.sweep_failures from studio_compose_operator_alerts q join studio_compose_object_attempts a on a.id=q.attempt_id where q.resolved_at is null order by q.created_at`,
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify(
      await sql`select a.run_id,a.original_run_id,CASE WHEN a.run_id IS NULL THEN 'deleted_run' ELSE 'live_run' END AS run_reference,a.kind,a.created_at,r.kie_task_id,r.compose_owner_token,r.status,r.compose_put_attempts,r.compose_put_limit,r.compose_paused,r.compose_host_quiescent from studio_compose_run_alerts a left join studio_node_runs r on r.id=a.run_id where a.resolved_at is null order by a.created_at`,
      null,
      2,
    ),
  );
} else if (op === "close-terminal") {
  if (!actor?.trim() || !oldIncarnation?.trim()) throw Error("operator and explicit resolution reason required");
  const [r] = await sql`select status,kie_task_id,compose_owner_token from studio_node_runs where id=${runId}`;
  if (
    !r ||
    r.kie_task_id !== expectedLease ||
    r.compose_owner_token !== expectedOwner ||
    !["failed", "succeeded"].includes(r.status)
  )
    throw Error("not terminal");
  const { ComposeSupervisorClient } = await import("./dist/node-studio/compose-supervisor-client.js");
  const host = await new ComposeSupervisorClient(process.env.STUDIO_COMPOSE_SUPERVISOR_SOCKET).status(
    runId,
    r.kie_task_id,
  );
  if (
    host.quiescent !== true ||
    !["failed", "succeeded_unfetched", "failed_acked", "succeeded_unfetched_acked"].includes(host.state)
  )
    throw Error("host terminal/quiescence unconfirmed");
  await sql.begin(async (tx) => {
    const rows =
      await tx`update studio_node_runs set compose_paused=false where id=${runId} and status=${r.status} and kie_task_id=${r.kie_task_id} and compose_owner_token=${r.compose_owner_token} returning id`;
    if (rows.length !== 1) throw Error("terminal owner/lease changed");
    await tx`insert into studio_compose_run_actions(id,run_id,original_run_id,action,actor,old_api_incarnation,resolution_reason)values(${randomUUID()},${runId},${runId},'close_terminal',${actor},'',${oldIncarnation})`;
    await tx`update studio_compose_run_alerts set resolved_at=now() where run_id=${runId}`;
  });
  console.log("AUDITED_TERMINAL_ALERT_CLOSE", runId);
} else throw Error("use list; resume only through checked host wrapper");

await sql.end();

process.exit(0);
