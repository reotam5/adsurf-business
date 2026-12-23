// Node-owned server render lifecycle (HIS v14 area 3 + arch C). The node -
// not the temporary editor overlay - owns at most ONE active render, keyed
// by workflowId:nodeId. The job record lives module-level, so closing the
// overlay stops only the local poll; the server job continues and the next
// open ATTACHES to the same record. States are honest end to end:
//   queued/running/cancel_requested   - server in flight
//   succeeded_published               - run published to the node output
//   completed_not_selected            - render succeeded but the document/
//     context moved on; the run stays in history, shown output untouched
//   publish_failed                    - render succeeded, publication failed
//     (retry via retryVedRenderPublish WITHOUT re-rendering)
//   failed/canceled                   - server terminal (server spelling)
//   poll_unreachable                  - local polling gave up; the job may
//     still complete and lands in history naturally. NEVER reported as a
//     server failure.
import { vedEntity, type VedProjectRef } from "./video-edit-entity.js";

export type VedRenderState =
  | "queued"
  | "running"
  | "cancel_requested"
  | "succeeded_published"
  | "completed_not_selected"
  | "publish_failed"
  | "failed"
  | "canceled"
  | "poll_unreachable";

export interface VedRenderJob {
  key: string;
  jobId: string;
  /** Authoritative version the SERVER queued (from the queue response). */
  projectVersion: number;
  /** modelPickerContext at queue time; publication re-reads the CURRENT
   *  value and refuses to switch output when it moved. */
  queueContext: string;
  status: VedRenderState;
  error?: string;
  outputRunId?: string | null;
  params: VedRenderParams;
}

export interface VedRenderParams {
  format: "mp4" | "webm";
  quality: "low" | "medium" | "high";
  includeAudio: boolean;
  fps?: number;
}

interface InternalJob extends VedRenderJob {
  listeners: Set<(job: VedRenderJob) => void>;
  /** Poll-loop generation (HIS v15): every loop start bumps this; a loop
   *  whose generation no longer matches stops touching the job. This IS
   *  the loop's abort/lifecycle cleanup - a replaced or superseded loop
   *  can never mutate the record after its generation ends. */
  pollGeneration: number;
}

const jobs = new Map<string, InternalJob>();

const TERMINAL_SERVER = new Set(["succeeded", "failed", "canceled", "cancelled"]);
// poll_unreachable is LIVE_LOCAL (HIS v15): the job is unknown-but-may-be-
// live, so a later click must ATTACH (or explicitly resume), never start a
// second job. Only a terminal state frees the key for a new render.
const LIVE_LOCAL = new Set<VedRenderState>(["queued", "running", "cancel_requested", "poll_unreachable"]);
const POLL_MS = 2500;
const MAX_CONSECUTIVE_POLL_FAILURES = 10;
const MAX_POLL_MS = 60 * 60 * 1000; // local bound only; never a server verdict

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function notify(job: InternalJob): void {
  const snapshot: VedRenderJob = { ...job };
  for (const listener of job.listeners) listener(snapshot);
}

export function getVedRenderJob(key: string): VedRenderJob | null {
  const job = jobs.get(key);
  return job ? { ...job } : null;
}

export function vedRenderJobKey(reference: VedProjectRef): string {
  return `${reference.workflowId}:${reference.nodeId}`;
}

export function subscribeVedRenderJob(key: string, listener: (job: VedRenderJob) => void): () => void {
  let job: InternalJob | undefined = jobs.get(key);
  if (!job) {
    // Placeholder so listeners attached before a render starts still fire.
    job = {
      key,
      jobId: "",
      projectVersion: 0,
      queueContext: "",
      status: "queued",
      params: { format: "mp4", quality: "medium", includeAudio: true },
      listeners: new Set(),
      pollGeneration: 0,
    };
    jobs.set(key, job);
  }

  const owned: InternalJob = job;
  owned.listeners.add(listener);
  listener({ ...owned });
  return () => {
    owned.listeners.delete(listener);
  };
}

export interface VedRenderHooks {
  /** Current modelPickerContext, read at CALL time (never closure-captured). */
  getCurrentContext: () => string;
  /** Current persisted project version, read at CALL time (null when the
   *  entity cannot be read - treated as moved-on, never as matching). */
  getCurrentVersion: () => Promise<number | null>;
  publishRun: (outputRunId: string) => Promise<boolean>;
  runVisible: (outputRunId: string) => Promise<boolean>;
}

async function settlePublish(job: InternalJob, outputRunId: string | null, hooks: VedRenderHooks): Promise<void> {
  if (!outputRunId) {
    job.status = "publish_failed";
    job.error = "render succeeded without a published run reference";
    notify(job);
    return;
  }

  job.outputRunId = outputRunId;
  // Identity fence (HIS arch C): publication reads CURRENT context and
  // version. A document that moved on keeps its shown output; the run is
  // still recorded in history as completed-not-selected.
  let currentVersion: number | null = null;
  try {
    currentVersion = await hooks.getCurrentVersion();
  } catch {
    currentVersion = null;
  }

  if (hooks.getCurrentContext() !== job.queueContext || currentVersion !== job.projectVersion) {
    job.status = "completed_not_selected";
    notify(job);
    return;
  }

  let published = false;
  try {
    published = (await hooks.runVisible(outputRunId)) && (await hooks.publishRun(outputRunId));
  } catch (error) {
    job.status = "publish_failed";
    job.error = error instanceof Error ? error.message : String(error);
    notify(job);
    return;
  }

  // Post-await identity re-check (HIS v15): the pre-check alone cannot
  // bound staleness - context/version may have moved DURING runVisible/
  // publishRun. Re-read CURRENT identity after those awaits and classify
  // exactly: moved-on is completed_not_selected (never a failure label),
  // a same-identity refusal is publish_failed.
  let postVersion: number | null = null;
  try {
    postVersion = await hooks.getCurrentVersion();
  } catch {
    postVersion = null;
  }

  const movedOn = hooks.getCurrentContext() !== job.queueContext || postVersion !== job.projectVersion;
  if (!published) {
    if (movedOn) {
      job.status = "completed_not_selected";
    } else {
      job.status = "publish_failed";
      job.error = "the rendered run could not be published to the node output";
    }

    notify(job);
    return;
  }

  job.status = "succeeded_published";
  notify(job);
}

/** Retry ONLY the publication step of a publish_failed job - no re-render. */
export async function retryVedRenderPublish(key: string, hooks: VedRenderHooks): Promise<void> {
  const job = jobs.get(key);
  if (!job || job.status !== "publish_failed" || !job.outputRunId) return;
  job.status = "running";
  job.error = undefined;
  notify(job);
  await settlePublish(job, job.outputRunId, hooks);
}

/** The bounded poll loop, generation-guarded (HIS v15): every generation
 *  check after EVERY await is the loop's abort/lifecycle cleanup - a loop
 *  whose job was replaced or whose resume superseded it stops here. */
function runPollLoop(job: InternalJob, reference: VedProjectRef, hooks: VedRenderHooks): void {
  const generation = ++job.pollGeneration;
  const alive = (): boolean => generation === job.pollGeneration && jobs.get(job.key) === job;
  void (async () => {
    const startedAt = Date.now();
    let pollFailures = 0;
    for (;;) {
      await sleep(POLL_MS);
      if (!alive()) return;
      if (Date.now() - startedAt > MAX_POLL_MS || pollFailures >= MAX_CONSECUTIVE_POLL_FAILURES) {
        job.status = "poll_unreachable"; // honest unknown, NOT a server failure
        notify(job);
        return;
      }

      let status: Awaited<ReturnType<typeof vedEntity.renderStatus>>;
      try {
        status = await vedEntity.renderStatus(reference, job.jobId);
        pollFailures = 0;
      } catch {
        pollFailures++;
        continue;
      }

      if (!alive()) return;
      const serverStatus = status.status === "cancelled" ? "canceled" : status.status;
      if (
        serverStatus === "running" ||
        serverStatus === "cancel_requested" ||
        serverStatus === "queued" ||
        serverStatus === "leased"
      ) {
        if (job.status !== "cancel_requested")
          job.status = serverStatus === "leased" ? "running" : (serverStatus as VedRenderState);
        notify(job);
        continue;
      }

      if (!TERMINAL_SERVER.has(status.status)) continue;
      // Terminal guard (HIS v15): a cancel/settle that landed while this
      // poll was in flight owns the record - never overwrite a terminal
      // state with a late poll result.
      if (!LIVE_LOCAL.has(job.status) || job.status === "poll_unreachable") return;
      if (status.status !== "succeeded") {
        job.status = status.status === "cancelled" ? "canceled" : (status.status as VedRenderState);
        job.error = status.errorMessage ?? status.errorCode ?? undefined;
        notify(job);
        return;
      }

      // User canceled but the server finished first: the run is real and
      // lands in history, but auto-publishing over an explicit cancel
      // would switch the user's output against their intent.
      if (job.status === "cancel_requested") {
        job.outputRunId = status.outputRunId ?? null;
        job.status = "completed_not_selected";
        notify(job);
        return;
      }

      await settlePublish(job, status.outputRunId ?? null, hooks);
      return;
    }
  })();
}

/** Resume (recover) polling of a poll_unreachable job: the SAME server job
 *  is re-polled - never a second render, never a new queue request. */
export function resumeVedRender(reference: VedProjectRef, hooks: VedRenderHooks): VedRenderJob | null {
  const key = `${reference.workflowId}:${reference.nodeId}`;
  const job = jobs.get(key);
  if (!job || !job.jobId || job.status !== "poll_unreachable") return job ? { ...job } : null;
  job.status = "running";
  notify(job);
  runPollLoop(job, reference, hooks);
  return { ...job };
}

/** Queue (or attach to) the node's one active render. */
export async function startVedRender({
  reference,
  params,
  hooks,
}: {
  reference: VedProjectRef;
  params: VedRenderParams;
  hooks: VedRenderHooks;
}): Promise<VedRenderJob> {
  const key = `${reference.workflowId}:${reference.nodeId}`;
  const existing = jobs.get(key);
  // Admission covers the IN-FLIGHT queue request too (HIS v15): a job
  // record with an empty jobId is the first request's admission token -
  // a second click attaches to it instead of queueing a duplicate render.
  // A poll_unreachable record is RESUMED (same server job re-polled), not
  // re-queued.
  if (existing && LIVE_LOCAL.has(existing.status)) {
    if (existing.status === "poll_unreachable" && existing.jobId) {
      return resumeVedRender(reference, hooks) ?? { ...existing };
    }

    return { ...existing };
  }

  const job: InternalJob = {
    key,
    jobId: "",
    projectVersion: 0,
    queueContext: hooks.getCurrentContext(),
    status: "queued",
    params,
    listeners: existing?.listeners ?? new Set(),
    pollGeneration: 0,
  };
  jobs.set(key, job);
  notify(job);

  try {
    const queued = await vedEntity.render(reference, {
      format: params.format,
      quality: params.quality,
      includeAudio: params.includeAudio,
      ...(params.fps != null ? { fps: params.fps } : {}),
    });
    job.jobId = queued.jobId;
    job.projectVersion = queued.projectVersion; // authoritative server version
  } catch (error) {
    job.status = "failed";
    job.error = error instanceof Error ? error.message : String(error);
    notify(job);
    return { ...job };
  }

  notify(job);

  runPollLoop(job, reference, hooks);
  return { ...job };
}

/** User cancel: requests the server cancel and keeps polling - the server
 *  owns the terminal transition (canceled, or succeeded when the render
 *  won the race). Never aborts the local poll: a local stop is not a
 *  server verdict. A failed cancel REQUEST leaves the job live; the poll
 *  still settles it honestly and the error is surfaced. */
export async function cancelVedRender(reference: VedProjectRef): Promise<void> {
  const key = `${reference.workflowId}:${reference.nodeId}`;
  const job = jobs.get(key);
  if (!job || !job.jobId || !LIVE_LOCAL.has(job.status)) return;
  try {
    await vedEntity.cancelRender(reference, job.jobId);
    // Race guard (HIS v15): the poll may have settled the job to a
    // terminal state while the cancel request was in flight - a terminal
    // state is never overwritten by the cancel acknowledgement.
    if (LIVE_LOCAL.has(job.status) && jobs.get(key) === job) {
      job.status = "cancel_requested";
    }
  } catch (error) {
    job.error = error instanceof Error ? error.message : String(error);
  }

  notify(job);
}
