import { createRequire as __wkfCreateRequire } from "node:module";
if (typeof require === "undefined") globalThis.require = __wkfCreateRequire(import.meta.url);
import { CorruptedEventLogError, EntityConflictError, FatalError, HookNotFoundError, MaxEventsExceededError, RUN_ERROR_CODES, ReplayDivergenceError, RunExpiredError, WorkflowRunNotFoundError, WorkflowRuntimeError, WorkflowWorldError, globalSingleton } from "./@ai-sdk/workflow+[2...].mjs";
import { ErrorType, HookResilientResumeMaterialized, ReplayPayloadCache, StepDeliveryDecision, StepDeliveryReason, StepDeliveryTimeoutSeconds, StepDispatchPrologue, StepId, StepName, WorkflowConsecutiveFenceRefusals, WorkflowDeliveryExitReason, WorkflowDeliveryHandoff, WorkflowDynamic, WorkflowDynamicSourceHash, WorkflowErrorCode, WorkflowErrorMessage, WorkflowErrorName, WorkflowHooksCreated, WorkflowNoopDelivery, WorkflowReenqueueCount, WorkflowReenqueueRecovery, WorkflowReenqueueSkippedTooOld, WorkflowRunStatus, WorkflowStartedAt, WorkflowStepsCreated, WorkflowSuperseded, WorkflowTurbo, WorkflowWaitsCreated, absorbSkippedSlotReport, bindActiveTraceContext, buildWorkflowSuspensionMessage, classifyRunError, dehydrateRunError, findEventSlotGap, getMaxInlineSteps, getMaxQueueDeliveries, getOpenWaitClockSkewMs, getReplayDivergenceMaxRetries, getRunAheadDepth, getStepFunction, getWorkflowQueueName, isOptimisticBackgroundStartEnabled, isOptimisticInlineStartExplicitlyDisabled, isQueueSendFailure, isRetryableWorldError, isSlotGapCheckEnabled, isTurboEnabled, isWorldContractError, loadWorkflowRunEvents, maxEventSlot, memoizeEncryptionKey, mergeReportedEvents, once, parseWorkflowName, queueMessage, republishOwedForceClaimVictimWakes, resolveRunEncryptionKey, resolveRunStartHook, rootRunIdFrom, runtimeLogger, settleEventSlotGap, slotSnapshotParams } from "./@ai-sdk/workflow+[3...].mjs";
import { decodeTime, eventIdToSlot, isSealedNoopEvent, isTerminalRunEventType, isTerminalWorkflowRunStatus, slotToEventId } from "./ulid+workflow__world+zod.mjs";
import { COMPUTE_INSTANCE_ID, computeStepLatencyTracking, dispatchRunCompletedHooks, dispatchRunFailedHooks, formatErrorCauseChain, getErrorName, getErrorStack, getNearDueWaitWindowSeconds, handleReplayBudgetExhausted, maybeWarnApproachingEventLimit, normalizeUnknownError, readDynamicWorkflowMetadata, remapErrorStack, resumeTimingForMessage, runIdCreatedAt, setErrorStack, useQuickJSVm } from "./@workflow/core+[...].mjs";
import { ackRefusedStartHookCandidate, admitsTurboStart, clampMaxEvents, compileDynamicWorkflowBundle, compileWorkflowBundle, getMaxInlineDurationMs, getRetentionDecision, getWorkflowSetupErrorCode, guardDeploymentAffinity, handOffToRunOrchestrator, hasRecordedTerminalRunEvent, isWorldValidationFailure, observeOutOfBandWriters, recordAcceptedStartHookCandidate, recordFatalRunError, replayWorkflow, resolveWorkflowCodeForRun, resumeWorkflow, serializationBlockerLogMetadata, settlePhase, startSuspensionHookWrites } from "./workflow__core2.mjs";
import { ReplayRecoveryReporter } from "./workflow__core3.mjs";
import { InBandWriter, LiveLogFeed, OrchestratorSupersededError, RESILIENT_START_SNAPSHOT, analyzeLogSteps, awaitsExternalWork, chainTimersBeforeCompletion, dueWaits, executeStep, failStepForExhaustedDeliveries, failStepForExhaustedRetries, getOrchestratorFeedPollIntervalMs, getOrchestratorLingerMs, getOrchestratorPollIntervalMs, getOrchestratorReadTimeoutMs, invocationResends, mayRunBeforeItsStart, nearDueTimerIdempotencyKey, nextTimerAt, openWaits, ownedWaitChains, passesResendGate, readWithDeadline, rearmsCoalescableTimer, requireLoadSnapshot, retryOutlivesMessage, runStepSingleFlight, schedulesWaitTimer, sendNearDueTimerOnce, sendStepDispatchMessages, stepCreationOf, stepDispatchMessage, stepMessageRetentionSeconds, stepsToReenqueue, waitCreatorMessageId, waitTimerMessage, waitTimersToArm, withRetryCreator } from "./workflow__core9.mjs";
import { creationBatchBytes, planStepsAndWaits } from "./workflow__core6.mjs";
import { types } from "node:util";
import assert from "node:assert/strict";
// ../../node_modules/@workflow/core/dist/runtime/spec9/consume-after-commit.js
function consumeOwnResolvingWrite(log, result) {
	if (result.hasMore === true) return { type: "reload" };
	const own = result.event;
	if (!own) return { type: "reload" };
	const reported = (result.events ?? []).filter((event) => event.eventId !== own.eventId);
	return {
		type: "merged",
		added: mergeReportedEvents(log, [...reported, own])
	};
}
// ../../node_modules/@workflow/core/dist/runtime/spec9/consumed-position.js
const MAX_ENTRIES = 1e4;
const positionsByWorld = /* @__PURE__ */ new WeakMap();
function positionsFor(world) {
	let positions = positionsByWorld.get(world);
	if (!positions) {
		positions = /* @__PURE__ */ new Map();
		positionsByWorld.set(world, positions);
	}
	return positions;
}
function recordConsumedPosition(world, runId, position) {
	const positions = positionsFor(world);
	positions.delete(runId);
	positions.set(runId, position);
	if (positions.size > MAX_ENTRIES) {
		const oldest = positions.keys().next().value;
		if (oldest !== void 0) positions.delete(oldest);
	}
}
function hasConsumedPosition(world, runId) {
	return positionsFor(world).has(runId);
}
function forgetConsumedPosition(world, runId) {
	positionsFor(world).delete(runId);
}
/**
* Whether a delivery for `runId` whose log tail is at `tailSlot` has nothing
* to do.
*/
function isNoopDelivery(params) {
	const recorded = positionsFor(params.world).get(params.runId);
	if (!recorded || params.tailSlot === void 0) return false;
	if (params.tailSlot !== recorded.slot) return false;
	return recorded.nextTimerAtMs === void 0 || recorded.nextTimerAtMs > params.nowMs;
}
/**
* How long before the function's max duration the orchestrator stops
* starting inline steps (`WORKFLOW_INLINE_STEP_DEADLINE_MARGIN_MS`, default
* {@link DEFAULT_INLINE_STEP_DEADLINE_MARGIN_MS}). A step created inside the
* margin is handed to the queue instead, so the platform does not cut a body
* off at the deadline; a body killed that way is retried and counts as a
* platform re-execution.
*/
function getInlineStepDeadlineMarginMs(env = process.env) {
	const raw = env.WORKFLOW_INLINE_STEP_DEADLINE_MARGIN_MS;
	if (raw === void 0 || raw === "") return 6e4;
	const value = Number(raw);
	return Number.isFinite(value) && value >= 0 ? value : 6e4;
}
/** Whether an inline step may still start at `nowMs`. */
function mayStartInlineStep(params) {
	if (params.deadlineMs === void 0) return true;
	return params.nowMs < params.deadlineMs - params.marginMs;
}
// ../../node_modules/@workflow/core/dist/runtime/spec9/fence-refusals.js
/**
* Consecutive in-band fence refusals per run in this process, so that a run
* whose every pass is refused is reported at warn level instead of only at
* info on each pass.
*
* One refusal is expected (an overlap the queue let through, or the World
* sealing a slow writer's own position). Many in a row point at a World-side
* fault or a pathological write latency: each pass asks for a redelivery of
* its message, and nothing else surfaces the loop until the delivery cap
* fails the run (on a World that counts such a redelivery as an attempt).
* Bounded: the oldest run is
* forgotten past {@link MAX_TRACKED_RUNS}.
*/
const refusals = /* @__PURE__ */ new Map();
const MAX_TRACKED_RUNS = 1e3;
/** Records one refusal of `runId`'s delivery; returns the run's streak. */
function noteFenceRefusal(runId) {
	const count = (refusals.get(runId) ?? 0) + 1;
	refusals.delete(runId);
	refusals.set(runId, count);
	if (refusals.size > MAX_TRACKED_RUNS) {
		const oldest = refusals.keys().next().value;
		if (oldest !== void 0) refusals.delete(oldest);
	}
	return count;
}
/** Ends `runId`'s streak: one of its deliveries finished without a refusal. */
function clearFenceRefusals(runId) {
	refusals.delete(runId);
}
/**
* Whether a streak of `count` refusals is logged at warn: at the threshold,
* then at every power of two above it, so a long loop logs O(log n) lines.
*/
function warnsOnFenceRefusal(count) {
	if (count < 3) return false;
	return count === 3 || (count & count - 1) === 0;
}
// ../../node_modules/@workflow/core/dist/runtime/spec9/run-ahead.js
/**
* Stops a delivery that ran ahead of its writes: a speculative write failed
* a check before anything else was written. The delivery is redelivered and
* decides from the log.
*/
var RunAheadStopError = class extends Error {
	reason;
	constructor(reason) {
		super(`Run-ahead stopped: ${reason}`);
		this.reason = reason;
		this.name = "RunAheadStopError";
	}
	static is(value) {
		return value instanceof Error && value.name === "RunAheadStopError";
	}
};
/**
* Why `event`, seen below a speculative write, would have made the boundary
* of `context` path-changing, or `undefined` when it is inert there (or is
* the delivery's own). See `runtime/out-of-band-observation.ts` for the
* writers and why each is or is not path-changing.
*/
function runAheadHazard(event, context, isOwn) {
	if (isOwn(event)) return void 0;
	const id = event.correlationId;
	switch (event.eventType) {
		case "hook_received":
		case "hook_disposed":
		case "hook_conflict": return id !== void 0 && context.sensitiveHookIds.has(id) ? `${event.eventType} for a hook the workflow may be waiting on` : void 0;
		case "step_started":
		case "step_completed":
		case "step_failed":
		case "step_retrying": return id !== void 0 && context.selfStepIds.has(id) ? void 0 : `${event.eventType} of a step this delivery does not run`;
		case "wait_completed": return "wait_completed written by another writer";
		default: return;
	}
}
/**
* Whether an event another writer placed below a run-ahead's speculative
* events may still join the retained session that consumed them, fed after
* them. True only where the event's position cannot move a decision on the
* node:vm engine (see `../out-of-band-observation.ts`): a hook event for a
* hook no boundary of the run-ahead was sensitive to (buffered as an unarmed
* delivery, it orders nothing and leaves the clock alone), an attribute
* write, or a sealed position. Anything else sends the session to a cold
* replay of the corrected log.
*/
function admitBelowSpeculation(event, sensitiveHookIds) {
	switch (event.eventType) {
		case "hook_received":
		case "hook_disposed":
		case "hook_conflict": return event.correlationId !== void 0 && !sensitiveHookIds.has(event.correlationId);
		case "attr_set":
		case "noop": return true;
		default: return false;
	}
}
/** The context of a boundary from its suspension's queue. */
function runAheadContextFor(input) {
	const sensitiveHookIds = /* @__PURE__ */ new Set();
	for (const hook of input.hookItems) {
		if (hook.disposed) continue;
		if (hook.isSystem || input.observedHookIds === void 0 || input.observedHookIds.has(hook.correlationId)) sensitiveHookIds.add(hook.correlationId);
	}
	return {
		sensitiveHookIds,
		selfStepIds: input.selfStepIds
	};
}
const disabled = globalSingleton("@workflow/core//runAheadDisabledWorlds", 1, () => ({ worlds: /* @__PURE__ */ new WeakSet() }));
/**
* Whether run-ahead is off for `world` in this process: one of its in-band
* writes came back with a time other than the `occurredAt` the orchestrator
* sent, so a workflow that ran ahead of it would read a `Date.now()` replay
* never reproduces.
*/
function isRunAheadDisabledFor(world) {
	return disabled.worlds.has(world);
}
function disableRunAheadFor(world) {
	disabled.worlds.add(world);
}
// ../../node_modules/@workflow/core/dist/runtime/spec9/step-delivery.js
/**
* Whether a delivery must read the run's full log before deciding.
*
* Only the first delivery of a message that marks neither a retry nor a
* re-send may skip the read. Any other delivery may follow a committed
* outcome whose response was lost, an invocation that died mid-body, or an
* early redelivery, and only the log can tell those apart. A re-sent message
* (`stepResent`) was sent from a log that may be older than the step's
* progress: its first delivery may come after the step's outcome. A queue
* that cannot report a delivery count gives `undefined`, which is treated as
* "possibly a redelivery".
*/
function stepDeliveryNeedsLogRead(params) {
	return params.deliveryCount !== 1 || (params.stepAttempt ?? 1) > 1 || params.stepResent === true;
}
/**
* The decision for a delivery that may skip the log read
* ({@link stepDeliveryNeedsLogRead} returned false): the message's own attempt.
*/
function firstDeliveryDecision(stepAttempt) {
	return {
		action: "run",
		attempt: stepAttempt ?? 1
	};
}
/**
* The decision for a delivery that read the run's full log. The rows of the
* table, in order:
*
* | Log shows | Decision |
* |---|---|
* | a terminal event for the step | ack, no body |
* | a terminal run event | ack, no body |
* | the latest `step_retrying`'s `retryAfter` not reached | redeliver after the rest |
* | attempt above `maxRetries + 1` | `step_failed`, ack |
* | otherwise | `step_started` with attempt = starts + 1, run the body |
*
* Attempt is the number of `step_started` events for the step plus one. With
* one live owner per step that count is exact, so a `maxRetries: 0` step
* that already started once is failed instead of run again: at most once per
* live owner. A duplicate delivery after a lease expiry is a second owner: if
* it reads the log before the first `step_started` lands, both run the body.
*/
function decideStepDelivery(params) {
	const { events, stepId, maxRetries, nowMs } = params;
	let starts = 0;
	let firstStartedAt;
	let lastStepEvent;
	let lastRetrying;
	for (const event of events) {
		if (isTerminalRunEventType(event.eventType)) return {
			action: "ack",
			reason: "run-terminal"
		};
		if (event.correlationId !== stepId) continue;
		switch (event.eventType) {
			case "step_completed":
			case "step_failed": return {
				action: "ack",
				reason: "step-terminal"
			};
			case "step_started":
				starts++;
				firstStartedAt ??= new Date(event.createdAt);
				lastStepEvent = event;
				break;
			case "step_retrying":
				lastRetrying = event;
				lastStepEvent = event;
		}
	}
	if (lastStepEvent !== void 0 && lastStepEvent === lastRetrying) {
		const retryAfter = lastRetrying.eventType === "step_retrying" ? lastRetrying.eventData.retryAfter : void 0;
		const retryAtMs = retryAfter ? new Date(retryAfter).getTime() : void 0;
		if (retryAtMs !== void 0 && retryAtMs > nowMs) return {
			action: "redeliver",
			timeoutSeconds: Math.max(1, Math.ceil((retryAtMs - nowMs) / 1e3)),
			reason: "retry-after"
		};
	}
	const attempt = starts + 1;
	if (attempt > maxRetries + 1) return {
		action: "fail",
		attempt,
		reason: "max-retries"
	};
	return firstStartedAt ? {
		action: "run",
		attempt,
		firstStartedAt
	} : {
		action: "run",
		attempt
	};
}
/**
* How long a background step's log may show no activity before a step
* message past the delivery cap is taken to be stuck (see
* {@link stepDeliveryStalled}). Far longer than the gaps a healthy step
* leaves between its writes: a World redelivers a failed or deferred
* delivery within minutes, a step body runs at most for its function's
* deadline, and its start is written before the body runs. A World keeps
* redelivering a failing step message at least this long
* (`QUEUE_MIN_STEP_REDELIVERY_SPAN_MS`), so a stuck step is reached.
*/
const STEP_DELIVERY_STALL_WINDOW_MS = 36e5;
/**
* Whether a step message delivered past the delivery cap is stuck: none of
* its deliveries got as far as writing anything for a long while. True when
* the step's last event (its creation, start or retry) is older than
* `windowMs`, and no `step_retrying` names a `retryAfter` later than
* `windowMs` ago (a retry that is pending, or whose time just came).
*
* A delivery that throws before it writes (its input cannot be read, say)
* leaves the log as it was, so its message is redelivered until it expires
* with the run still running. One that runs the body writes `step_started`
* first, and one that is deferred (a retry not yet due, a throttled start)
* follows a recent write or a pending `retryAfter`.
*/
function stepDeliveryStalled(params) {
	const { events, stepId, nowMs } = params;
	const sinceMs = nowMs - (params.windowMs ?? STEP_DELIVERY_STALL_WINDOW_MS);
	let lastActivityMs;
	const note = (ms) => {
		if (Number.isFinite(ms) && (lastActivityMs === void 0 || ms > lastActivityMs)) lastActivityMs = ms;
	};
	for (const event of events) {
		if (event.correlationId !== stepId) continue;
		switch (event.eventType) {
			case "step_created":
			case "step_started":
				note(new Date(event.createdAt).getTime());
				break;
			case "step_retrying": {
				note(new Date(event.createdAt).getTime());
				const retryAfter = event.eventData.retryAfter;
				if (retryAfter) note(new Date(retryAfter).getTime());
				break;
			}
		}
	}
	return lastActivityMs === void 0 || lastActivityMs < sinceMs;
}
// ../../node_modules/@workflow/core/dist/runtime/spec9/step-handler.js
/**
* Handles one delivery of a background step's queue message.
*
* The step invocation never replays the workflow and never continues the
* run. It:
*
* 1. decides from the delivery (and, on any delivery but a plain first one,
*    from the run's full log) whether to run the body, using the table in
*    `orchestrator/step-delivery.ts`;
* 2. writes `step_started`, runs the body once it committed, and writes the
*    outcome, all out-of-band (`inBand: false`). Under the opt-in
*    `WORKFLOW_OPTIMISTIC_BACKGROUND_START`, a plain first delivery of a step
*    that allows retries starts its body while `step_started` is in flight,
*    and its outcome is written only once that start committed;
* 3. wakes the run's orchestrator with an unkeyed message.
*
* Its result is queue control, per the World's `createQueueHandler`
* contract: `undefined` acknowledges the message, `{ timeoutSeconds }`
* delivers the same message again after the delay. The message is
* acknowledged only once a terminal step event or a terminal run is
* committed, so a retry stays on this message until the step ends.
*/
async function handleStepMessage(ctx) {
	const { world, runId, workflowName, payload, meta, span } = ctx;
	const { stepId, stepName } = payload;
	const runIdentity = await resolveRunIdentity(ctx);
	if (runIdentity === "terminal") return void 0;
	const wakeCtx = {
		...ctx,
		specVersion: runIdentity.specVersion
	};
	span?.setAttributes(StepDispatchPrologue(payload.runContext ? "run_context" : "runs_get"));
	if (!await ctx.guardDeployment({
		runId,
		deploymentId: runIdentity.deploymentId,
		specVersion: runIdentity.specVersion
	})) return;
	const maxRetries = getStepFunction(stepName)?.maxRetries ?? 3;
	const { log, decision, pastCap } = await readDeliveryDecision(ctx, maxRetries);
	if (pastCap) return failPastDeliveryCap({
		ctx,
		wakeCtx,
		attempt: pastCap.attempt,
		deliveries: pastCap.deliveries,
		maxDeliveries: pastCap.maxDeliveries,
		runSpecVersion: runIdentity.specVersion
	});
	span?.setAttributes({
		...StepId(stepId),
		...StepName(stepName),
		...StepDeliveryDecision(decision.action),
		..."reason" in decision ? StepDeliveryReason(decision.reason) : {},
		...decision.action === "redeliver" ? StepDeliveryTimeoutSeconds(decision.timeoutSeconds) : {}
	});
	runtimeLogger.debug("Step delivery decision", {
		workflowRunId: runId,
		stepId,
		deliveryCount: meta.deliveryCount,
		decision: decision.action,
		..."reason" in decision ? { reason: decision.reason } : {}
	});
	const createEvent = (data, params) => world.events.create(runId, data, {
		...params,
		inBand: false,
		...ctx.requestId ? { requestId: ctx.requestId } : {}
	});
	const getEncryptionKey = memoizeEncryptionKey(world, runId);
	switch (decision.action) {
		case "ack":
			if (decision.reason === "step-terminal") await wakeOrchestrator(wakeCtx);
			return;
		case "redeliver": return { timeoutSeconds: decision.timeoutSeconds };
		case "fail":
			if ((await failStepForExhaustedRetries({
				createEvent,
				workflowRunId: runId,
				stepId,
				stepName,
				attempt: decision.attempt,
				maxRetries,
				encryptionKey: await getEncryptionKey(),
				runSpecVersion: runIdentity.specVersion
			})).type !== "gone") await wakeOrchestrator(wakeCtx);
			return;
	}
	const input = await resolveStepInput(ctx, log);
	const stepCreatedAt = resolveStepCreatedAt(ctx, log);
	const retentionSeconds = stepMessageRetentionSeconds(maxRetries);
	const result = await runStepSingleFlight(runId, stepId, () => executeStep({
		world,
		createEvent,
		workflowRunId: runId,
		workflowDeploymentId: runIdentity.deploymentId,
		workflowName,
		workflowStartedAt: runIdentity.startedAt ?? Date.now(),
		rootRunId: runIdentity.rootRunId ?? runId,
		requestId: ctx.requestId,
		stepId,
		stepName,
		runSpecVersion: runIdentity.specVersion,
		attempt: decision.attempt,
		...decision.firstStartedAt ? { firstStartedAt: decision.firstStartedAt } : {},
		input,
		...stepCreatedAt !== void 0 ? { stepCreatedAt } : {},
		forceOptimisticStart: log === void 0 && isOptimisticBackgroundStartEnabled(),
		retryOutlivesMessage: (retryAtMs) => retryOutlivesMessage({
			messageCreatedAt: meta.createdAt,
			retentionSeconds,
			retryAtMs
		}),
		...ctx.resumeTracking ? { resumeTracking: ctx.resumeTracking } : {}
	}));
	switch (result.type) {
		case "gone": return;
		case "throttled": return { timeoutSeconds: result.timeoutSeconds };
		case "retry":
			await wakeOrchestrator(wakeCtx);
			return { timeoutSeconds: result.timeoutSeconds };
		case "completed":
		case "failed":
			await wakeOrchestrator(wakeCtx);
			return;
	}
}
/**
* The delivery's decision (`step-delivery.ts`), and the log when it read
* one. `pastCap` is set when the step is to be failed for its message's
* deliveries instead.
*
* A step message is not failed by the run's delivery cap: it is redelivered
* on purpose while the step retries in place. Past the cap, a delivery reads
* the log first, and fails the step if no delivery got it started for a
* long while (see `stepDeliveryStalled`): every one of them threw before it
* wrote anything.
*/
async function readDeliveryDecision(ctx, maxRetries) {
	const { runId, payload, meta } = ctx;
	const { stepId, stepName } = payload;
	const maxDeliveries = getMaxQueueDeliveries();
	const deliveries = meta.attempt;
	const pastDeliveryCap = deliveries !== void 0 && deliveries > maxDeliveries;
	if (pastDeliveryCap) warnPastDeliveryCap({
		runId,
		stepId,
		stepName,
		attempt: deliveries,
		maxDeliveries
	});
	if (!pastDeliveryCap && !stepDeliveryNeedsLogRead({
		deliveryCount: meta.deliveryCount,
		stepAttempt: payload.stepAttempt,
		stepResent: payload.stepResent
	})) return {
		log: void 0,
		decision: firstDeliveryDecision(payload.stepAttempt)
	};
	const log = (await loadWorkflowRunEvents(runId, void 0, { specVersion: 9 })).events;
	const nowMs = Date.now();
	const decision = decideStepDelivery({
		events: log,
		stepId,
		maxRetries,
		nowMs
	});
	if (pastDeliveryCap && decision.action === "run" && stepDeliveryStalled({
		events: log,
		stepId,
		nowMs
	})) return {
		log,
		decision,
		pastCap: {
			attempt: decision.attempt,
			deliveries,
			maxDeliveries
		}
	};
	return {
		log,
		decision
	};
}
/**
* Fails a step whose message was delivered past the delivery cap without any
* delivery getting it started (see `stepDeliveryStalled`), out-of-band, and
* wakes the run's orchestrator so the workflow sees the failure. Resolves
* `undefined`: the message is acknowledged.
*/
async function failPastDeliveryCap(params) {
	const { ctx, wakeCtx } = params;
	const { world, runId, span } = ctx;
	const { stepId, stepName } = ctx.payload;
	span?.setAttributes({
		...StepId(stepId),
		...StepName(stepName),
		...StepDeliveryDecision("fail"),
		...StepDeliveryReason("max-deliveries")
	});
	if ((await failStepForExhaustedDeliveries({
		createEvent: (data, eventParams) => world.events.create(runId, data, {
			...eventParams,
			inBand: false,
			...ctx.requestId ? { requestId: ctx.requestId } : {}
		}),
		workflowRunId: runId,
		stepId,
		stepName,
		attempt: params.attempt,
		deliveries: params.deliveries,
		maxDeliveries: params.maxDeliveries,
		encryptionKey: await memoizeEncryptionKey(world, runId)(),
		runSpecVersion: params.runSpecVersion
	})).type !== "gone") await wakeOrchestrator(wakeCtx);
}
/**
* Warns that a step message is delivered past the delivery cap, at the first
* delivery past it and then at every power of two past it, so a step whose
* deliveries keep failing shows up without a line per delivery.
*/
function warnPastDeliveryCap(params) {
	const past = params.attempt - params.maxDeliveries;
	if ((past & past - 1) !== 0) return;
	runtimeLogger.warn("Step message delivered past max deliveries", {
		workflowRunId: params.runId,
		stepId: params.stepId,
		stepName: params.stepName,
		attempt: params.attempt,
		maxDeliveries: params.maxDeliveries
	});
}
/**
* Wakes the run's orchestrator after an out-of-band write. No idempotency
* key: a key could be absorbed by a delivery that is already exiting and lose
* the wakeup, while a duplicate wake only costs a cheap delivery.
*
* A background step's outcome wakes it this way too, without reading the
* run's log first: the orchestrator decides from its own load what the
* outcome lets the run do. A fan-out's completions then send one wake each,
* which a World that coalesces an orchestrator's messages folds into the
* delivery that holds the run, and which a delivery that finds nothing new
* since its last consumed position acknowledges without a replay (see
* `consumed-position.ts`).
*
* `specVersion` is the run's: the wake carries it, so a World that reads the
* run's spec off the payload (world-vercel keys and continues spec 9 runs'
* messages differently) never has to guess.
*/
async function wakeOrchestrator(ctx) {
	await queueMessage(ctx.world, getWorkflowQueueName(ctx.workflowName, ctx.namespace), {
		runId: ctx.runId,
		traceCarrier: await ctx.nextTraceCarrier(),
		requestedAt: /* @__PURE__ */ new Date()
	}, { specVersion: ctx.specVersion });
}
async function resolveRunIdentity(ctx) {
	if (ctx.payload.runContext) return ctx.payload.runContext;
	const run = ctx.prefetchedRun ?? await ctx.world.runs.get(ctx.runId, { resolveData: "none" });
	if (run.status !== "running") {
		runtimeLogger.debug("Run already finished, skipping background step", {
			workflowRunId: ctx.runId,
			status: run.status
		});
		return "terminal";
	}
	return {
		deploymentId: run.deploymentId,
		specVersion: run.specVersion ?? 1,
		...run.startedAt ? { startedAt: +run.startedAt } : {},
		rootRunId: rootRunIdFrom(run.attributes, ctx.runId)
	};
}
/**
* When the step's `step_created` was committed, for its first attempt's
* `step_started`: carried on the message, or read from the log when this
* delivery loaded it anyway (a message from an older runtime). Never read
* for this alone.
*/
function resolveStepCreatedAt(ctx, log) {
	if (ctx.payload.stepCreatedAt !== void 0) return ctx.payload.stepCreatedAt;
	const created = log?.find((event) => event.correlationId === ctx.payload.stepId && event.eventType === "step_created");
	const ms = created ? new Date(created.createdAt).getTime() : void 0;
	return ms !== void 0 && Number.isFinite(ms) ? ms : void 0;
}
/**
* The step's serialized input: carried on the message when it is small,
* otherwise read from the step's `step_created` event.
*/
async function resolveStepInput(ctx, log) {
	if (ctx.payload.stepInput) return ctx.payload.stepInput.input;
	let eventId = ctx.payload.stepCreatedEventId;
	if (eventId === void 0) eventId = (log ?? (await loadWorkflowRunEvents(ctx.runId, void 0, { specVersion: 9 })).events).find((event) => event.correlationId === ctx.payload.stepId && stepCreationOf(event) !== void 0)?.eventId;
	if (eventId === void 0) throw new Error(`Step "${ctx.payload.stepId}" of run "${ctx.runId}" has no creation event`);
	const created = await ctx.world.events.get(ctx.runId, eventId, {
		resolveData: "all",
		specVersion: 9
	});
	const input = created.eventType === "step_created" || created.eventType === "step_started" && stepCreationOf(created) !== void 0 ? created.eventData?.input : void 0;
	if (input === void 0) throw new Error(`Event "${eventId}" of run "${ctx.runId}" is not the creation of "${ctx.payload.stepId}"`);
	return input;
}
// ../../node_modules/@workflow/core/dist/runtime/spec9/suspension-handler.js
/**
* Writes a suspension's pending hook, attribute, step and wait events. The
* live spec 9 orchestrator passes only hooks and attributes (it writes steps
* and waits itself, with their execution mode); the end-of-run drain passes
* everything, and steps written here are never queued or run.
*
* Every write is issued concurrently: hook creations and disposals (in code
* order per token, then abort deliveries), step and wait events (batched where
* the World supports it), and attribute events.
*
* Hooks are not written ahead of the steps created alongside them. A step
* started in the same suspension as a hook can therefore run before that hook
* is registered; a workflow that needs the hook registered first (say, a step
* that hands the token to something that resumes it at once) awaits
* `hook.getConflict()` before calling the step.
*/
async function handleSuspension({ suspension, world, run, span, requestId, eventLog, replayRecoveryReporter, forceClaimVictimWakes, writeEvent, terminalDrain }) {
	const runId = run.runId;
	const owedVictimWakes = republishOwedForceClaimVictimWakes(world, runId, eventLog?.events, { alreadyWoken: forceClaimVictimWakes });
	const reporter = replayRecoveryReporter ?? ReplayRecoveryReporter.inert();
	const createEvent = (data, params) => reporter.withEventCreate(params, (p) => writeEvent ? writeEvent(data, p) : world.events.create(runId, data, p));
	const createGuarded = async (data, params) => {
		if (!eventLog) return createEvent(data, params);
		const log = eventLog;
		const result = await createEvent(data, {
			...params,
			...slotSnapshotParams(log.events)
		});
		if (typeof params?.sinceCursor === "string") {
			if (log.cursor === params.sinceCursor && result.events !== void 0 && result.hasMore !== true) {
				mergeReportedEvents(log.events, result.events);
				log.cursor = result.cursor ?? log.cursor;
			}
			return result;
		}
		const report = absorbSkippedSlotReport(log.events, result);
		if (report.truncated) runtimeLogger.debug("Dropped a truncated skipped-slot report", {
			workflowRunId: runId,
			eventType: data.eventType,
			eventId: result.event?.eventId,
			offered: report.offered
		});
		else if (report.added > 0) runtimeLogger.debug("Suspension write skipped occupied slots", {
			workflowRunId: runId,
			eventType: data.eventType,
			eventId: result.event?.eventId,
			reported: report.added
		});
		return result;
	};
	const stepItems = suspension.items.filter((item) => item.type === "step");
	const allHookItems = suspension.items.filter((item) => item.type === "hook" && !(terminalDrain && item.isSystem && !item.hasCreatedEvent && !item.abortRequested));
	const waitItems = suspension.items.filter((item) => item.type === "wait");
	const attributeItems = suspension.items.filter((item) => item.type === "attribute");
	const hooksNeedingCreation = allHookItems.filter((item) => !item.hasCreatedEvent);
	const hookWrites = await startSuspensionHookWrites({
		suspension,
		world,
		run,
		runId,
		requestId,
		allHookItems,
		hooksNeedingCreation,
		eventLog,
		forceClaimVictimWakes,
		createGuarded,
		eventSpecVersion: 9,
		terminalDrain
	});
	const { dehydrateInput, blockers, hookConflictCorrelationIds, awaitedHookCorrelationIds, hookOp } = hookWrites;
	let hookCreationMs = 0;
	const stepsNeedingCreation = new Set(stepItems.filter((queueItem) => !queueItem.hasCreatedEvent).map((queueItem) => queueItem.correlationId));
	const ops = [];
	if (hookOp) ops.push(hookOp);
	for (const queueItem of stepItems) {
		if (!stepsNeedingCreation.has(queueItem.correlationId)) continue;
		ops.push((async () => {
			let dehydratedInput;
			try {
				dehydratedInput = await dehydrateInput({
					args: queueItem.args,
					closureVars: queueItem.closureVars,
					thisVal: queueItem.thisVal
				}, {
					source: "step_input",
					correlationId: queueItem.correlationId
				});
			} catch (err) {
				throw err;
			}
			try {
				await createGuarded({
					eventType: "step_created",
					specVersion: 9,
					correlationId: queueItem.correlationId,
					eventData: {
						stepName: queueItem.stepName,
						workflowName: run.workflowName,
						input: dehydratedInput,
						inline: false
					}
				}, { requestId });
			} catch (err) {
				if (EntityConflictError.is(err) || RunExpiredError.is(err)) runtimeLogger.info("Step not recorded by the drain, continuing", {
					workflowRunId: runId,
					correlationId: queueItem.correlationId,
					message: err.message
				});
				else throw err;
			}
		})());
	}
	for (const queueItem of waitItems) {
		if (queueItem.hasCreatedEvent) continue;
		ops.push((async () => {
			try {
				await createGuarded({
					eventType: "wait_created",
					specVersion: 9,
					correlationId: queueItem.correlationId,
					eventData: { resumeAt: queueItem.resumeAt }
				}, { requestId });
			} catch (err) {
				if (EntityConflictError.is(err) || RunExpiredError.is(err)) runtimeLogger.info("Wait not recorded by the drain, continuing", {
					workflowRunId: runId,
					correlationId: queueItem.correlationId,
					message: err.message
				});
				else throw err;
			}
		})());
	}
	for (const queueItem of attributeItems) ops.push((async () => {
		try {
			await createGuarded({
				eventType: "attr_set",
				specVersion: 9,
				correlationId: queueItem.correlationId,
				eventData: {
					changes: queueItem.changes,
					writer: { type: "workflow" },
					...queueItem.allowReservedAttributes ? { allowReservedAttributes: true } : {}
				}
			}, { requestId });
		} catch (err) {
			if (EntityConflictError.is(err)) runtimeLogger.info("Workflow attribute event already exists, continuing", {
				workflowRunId: runId,
				correlationId: queueItem.correlationId,
				message: err.message
			});
			else if (isWorldValidationFailure(err)) {
				const fatal = new FatalError(`setAttributes failed World validation: ${err instanceof Error ? err.message : String(err)}`);
				fatal.cause = err;
				throw fatal;
			} else throw err;
		}
	})());
	const nonHookOpsSettled = Promise.allSettled(ops.filter((op) => op !== hookOp)).then(() => Date.now());
	try {
		await settlePhase(ops);
	} finally {
		await owedVictimWakes;
	}
	const hookGroupsWindow = hookWrites.hookGroupsWindow();
	if (hookGroupsWindow?.endMs !== void 0) {
		const blockedFromMs = Math.max(hookGroupsWindow.startMs, await nonHookOpsSettled);
		hookCreationMs += Math.max(0, hookGroupsWindow.endMs - blockedFromMs);
	}
	span?.setAttributes({
		...WorkflowRunStatus("workflow_suspended"),
		...WorkflowStepsCreated(stepItems.length),
		...WorkflowHooksCreated(hooksNeedingCreation.length),
		...WorkflowWaitsCreated(waitItems.length)
	});
	return {
		hookConflictCorrelationIds,
		awaitedHookCorrelationIds,
		hookCreationMs,
		serializationBlockerCount: blockers.count,
		serializationBlockers: blockers.sample
	};
}
/**
* The end-of-run drain of the spec 9 orchestrator (see `PendingQueueDrain`):
* the queued items are written like any suspension's, through the
* orchestrator's in-band writer.
*/
function pendingQueueDrain(world, writeEvent) {
	return async (suspension, run) => {
		await handleSuspension({
			suspension,
			world,
			run,
			writeEvent,
			terminalDrain: true
		});
	};
}
// ../../node_modules/@workflow/core/dist/runtime/spec9/delivery.js
/**
* The spec 9 (single-orchestrator) delivery: one writer per run, enforced by
* the World's in-band fence. See `../delivery.ts`.
*/
/**
* Apply the optional client-side event-limit override.
* `WORKFLOW_MAX_EVENTS_OVERRIDE`, when set to a positive integer, clamps the
* server-supplied per-run event ceiling to a smaller value so enforcement can
* be exercised without a server-side change. Clamp-down only: it never raises
* the server's limit, and it takes effect even when the server returns none.
* Unset ⇒ server value passes through unchanged.
*/
/**
* `promise`, with a handler attached so a rejection nobody else observes (a
* step spec that ends up not run) does not surface as unhandled. Whoever
* awaits it still sees the rejection.
*/
function observed(promise) {
	promise.catch(() => {});
	return promise;
}
/**
* The `run_created` a turbo delivery holds without loading the log: what
* `start()` wrote at the first position, rebuilt from the run input the
* message carries. Replay consumes `run_created` structurally, so only its
* identity and creation data matter.
*/
function turboRunCreatedEvent(runId, input) {
	return {
		eventId: slotToEventId(1),
		runId,
		eventType: "run_created",
		specVersion: input.specVersion ?? 9,
		createdAt: new Date(runIdCreatedAt(runId) ?? Date.now()),
		eventData: {
			deploymentId: input.deploymentId,
			workflowName: input.workflowName,
			input: input.input,
			...input.executionContext ? { executionContext: input.executionContext } : {},
			...input.attributes ? { attributes: input.attributes } : {}
		}
	};
}
/** The executor's view of a `step_started` a creation batch committed. */
function startedFromBatch(started) {
	return started ? {
		startedAt: new Date(started.event.createdAt),
		postSentAtMs: started.postSentAtMs,
		completedAtMs: started.completedAtMs
	} : void 0;
}
/**
* Runs one delivery of a spec 9 run's queue message.
*
* A delivery that must end before the run's work does (its deadline, a
* stream flush, the replay budget, a wait or write it cannot read yet)
* continues the run in a fresh delivery by handing its message off
* (`{ timeoutSeconds: 0 }`, see `Queue.createQueueHandler`): every World
* delivers the same message again at once and does not count the handed-off
* delivery toward `attempt`. A new message would not do on world-vercel: a
* message the orchestrator sent itself while it holds the run would be
* coalesced into its own delivery and run again in this same invocation.
*/
async function runSpec9Delivery(delivery) {
	const continuation = { handoff: false };
	const result = await runDelivery(delivery, continuation);
	if (continuation.exit !== void 0 || continuation.handoff) {
		delivery.span?.setAttributes({
			...continuation.exit !== void 0 ? WorkflowDeliveryExitReason(continuation.exit.split(":", 1)[0] ?? continuation.exit) : {},
			...WorkflowDeliveryHandoff(continuation.handoff)
		});
		runtimeLogger.debug("Spec 9 delivery ended early", {
			workflowRunId: delivery.message.runId,
			exit: continuation.exit,
			handoff: continuation.handoff,
			deliveryCount: delivery.metadata.deliveryCount,
			attempt: delivery.metadata.attempt,
			messageId: delivery.metadata.messageId,
			requestId: delivery.requestId
		});
	}
	return continuation.handoff && result === void 0 ? { timeoutSeconds: 0 } : result;
}
async function runDelivery(delivery, continuation) {
	const { workflowCode, namespace, metadata, world, span, runLogger, workflowName, requestId, nextTraceCarrier, replayBudget, prefetchedRun, runSpecVersion } = delivery;
	let { resumeTracking } = delivery;
	const { runId, stepId: incomingStepId, stepName: incomingStepName, deploymentMismatchRetryCount, runInput, hookInput, stepInput, stepAttempt, stepResent, stepCreatedEventId, stepCreatedAt, runContext, hookResumeTiming, waitContinuation, completeWaits, recovery } = delivery.message;
	const wakeUpWaits = new Set(completeWaits ?? []);
	const creatorMessageId = metadata.messageId;
	const creatorDeliveryCount = metadata.deliveryCount === void 0 ? void 0 : Math.min(metadata.deliveryCount, metadata.attempt);
	const mayHoldCoalescedTimer = metadata.deliveryCount !== 1;
	const recoveryDelivery = recovery === true && !incomingStepId;
	const resendGate = passesResendGate({
		deliveryCount: metadata.deliveryCount,
		recovery: recoveryDelivery
	});
	const resends = invocationResends({
		runId,
		messageId: creatorMessageId,
		invocationStartedAt: metadata.invocationStartedAt
	});
	/** What this delivery re-sent and left alone, for its span. */
	const resendCounts = {
		sent: 0,
		tooOld: 0
	};
	const reportResends = () => span?.setAttributes({
		...WorkflowReenqueueCount(resendCounts.sent),
		...WorkflowReenqueueSkippedTooOld(resendCounts.tooOld),
		...recoveryDelivery ? WorkflowReenqueueRecovery(true) : {}
	});
	/**
	* The steps of `events` whose message this delivery sends again (see
	* `stepsToReenqueue`): none unless it passes the gate, and none its
	* invocation already re-sent or found too old.
	*/
	const stepResends = (events) => {
		if (!resendGate) return /* @__PURE__ */ new Set();
		const decided = stepsToReenqueue({
			events,
			deliveryCount: metadata.deliveryCount,
			nowMs: Date.now(),
			recovery: recoveryDelivery,
			exclude: { has: (id) => resends.sent.has(id) || resends.tooOld.has(id) }
		});
		for (const id of decided.tooOld) resends.tooOld.add(id);
		resendCounts.tooOld += decided.tooOld.length;
		if (decided.tooOld.length > 0) runtimeLogger.info("Not re-sending step messages whose last send is past the re-send age bound", {
			workflowRunId: runId,
			correlationIds: decided.tooOld.slice(0, 10),
			count: decided.tooOld.length
		});
		resends.swept = true;
		reportResends();
		return new Set(decided.resend);
	};
	/** Records that this delivery is sending `correlationId`'s message again. */
	const noteResent = (correlationId) => {
		resends.sent.add(correlationId);
		resendCounts.sent++;
		reportResends();
	};
	const invocationStartTime = metadata.invocationStartedAt ?? Date.now();
	const noInlineReplayAfterMs = await getMaxInlineDurationMs(world, invocationStartTime);
	let loopIteration = 0;
	const forceClaimVictimWakes = /* @__PURE__ */ new Set();
	const divergences = [];
	let replayRecoveryReporter = ReplayRecoveryReporter.inert();
	let runAheadRestarts = 0;
	let compiledWorkflowScripts;
	let compiledWorkflowName;
	const startWorkflowCompile = await bindActiveTraceContext((workflow) => {
		if (!workflow || useQuickJSVm(workflow)) return;
		if (readDynamicWorkflowMetadata(workflow.executionContext)) return;
		if (compiledWorkflowName !== workflow.workflowName) {
			compiledWorkflowName = workflow.workflowName;
			compiledWorkflowScripts = compileWorkflowBundle(workflowCode, workflow.workflowName);
			compiledWorkflowScripts.catch(() => {});
		}
		return compiledWorkflowScripts;
	});
	const encryptionKey = once(() => {
		const result = resolveRunEncryptionKey(world, runId);
		result.catch(() => {});
		return result;
	});
	let replayPayloadCache;
	const startReplayPayloadCache = (workflow) => {
		if (!workflow || useQuickJSVm(workflow)) return;
		if (!replayPayloadCache) replayPayloadCache = new ReplayPayloadCache(encryptionKey.value);
		return replayPayloadCache;
	};
	const prepareReplayEvent = (event) => {
		if (event.eventType === "run_created") {
			startReplayPayloadCache(event.eventData);
			startWorkflowCompile(event.eventData);
		}
		replayPayloadCache?.prepareEvent(event);
	};
	/**
	* What this delivery's own committed writes owe the queue and it has not
	* sent yet: the message of each background step whose `step_created` it
	* committed, and of each inline step whose retry it moved to the
	* background with a committed `step_retrying`, by step. Filled from the
	* writer's accepted events and emptied as the messages go out, so a
	* delivery that ends early (a fence refusal, a run-ahead restart) sends
	* exactly these (see `sendUnsentMessages`).
	*/
	const unsentStepMessages = /* @__PURE__ */ new Map();
	/** Steps whose message this delivery sent. */
	const sentStepMessages = /* @__PURE__ */ new Set();
	/** The `wait_created` this delivery committed, by wait, until it completes. */
	const ownOpenWaits = /* @__PURE__ */ new Map();
	/** Each step's creation this delivery committed, by step. */
	const ownCreationEventIds = /* @__PURE__ */ new Map();
	/** Waits whose timer message this delivery sent. */
	const timedWaits = /* @__PURE__ */ new Set();
	/**
	* Waits whose `wait_completed` this delivery committed: their chains are
	* this delivery's to arm (see `ownedWaitChains`). Filled from the writer's
	* accepted events, so the QuickJS engine's completions count too.
	*/
	const completedWaits = /* @__PURE__ */ new Set();
	const noteCommitted = (event) => {
		const id = event.correlationId;
		if (!id) return;
		const creation = stepCreationOf(event);
		if (creation && !ownCreationEventIds.has(id)) ownCreationEventIds.set(id, event.eventId);
		if (event.eventType === "step_created" && creation && !creation.inline) unsentStepMessages.set(id, {
			correlationId: id,
			stepName: creation.stepName,
			stepCreatedEventId: event.eventId,
			stepCreatedAt: new Date(event.createdAt),
			input: event.eventData.input
		});
		else if (event.eventType === "step_retrying") {
			const data = event.eventData;
			if (data.stepName === void 0) return;
			unsentStepMessages.set(id, {
				correlationId: id,
				stepName: data.stepName,
				stepAttempt: (data.attempt ?? 1) + 1,
				...data.retryAfter !== void 0 ? { retryAfter: new Date(data.retryAfter) } : {}
			});
		} else if (event.eventType === "step_completed" || event.eventType === "step_failed") unsentStepMessages.delete(id);
		else if (event.eventType === "wait_created") ownOpenWaits.set(id, event);
		else if (event.eventType === "wait_completed") {
			ownOpenWaits.delete(id);
			completedWaits.add(id);
		}
	};
	const noteStepMessageSent = (correlationId) => {
		unsentStepMessages.delete(correlationId);
		sentStepMessages.add(correlationId);
	};
	const newWriter = () => {
		const created = new InBandWriter(world, runId);
		created.onAccepted = noteCommitted;
		return created;
	};
	let writer = newWriter();
	/**
	* Sends what {@link unsentStepMessages} and the delivery's wait timers
	* still owe. Registered by each orchestrator pass once the run is known.
	*/
	let sendUnsentMessages;
	/**
	* Sends the timers a handoff owes (`armCreatedWaitTimers`). Registered
	* with {@link sendUnsentMessages}.
	*/
	let sendHandoffTimers;
	let turbo = isTurboEnabled() && runInput !== void 0 && admitsTurboStart(runInput) && metadata.attempt === 1 && (metadata.deliveryCount ?? 1) === 1 && !incomingStepId && !hookInput && !waitContinuation;
	span?.setAttributes(WorkflowTurbo(turbo));
	/**
	* Turbo only: settles once the backgrounded `run_started`
	* landed, and rejects with its error if it failed. Every
	* in-band write queues behind `run_started` in `writer`,
	* which stops for good if it fails. Writes made outside the
	* writer (an optimistic step body's stream and attribute
	* writes, an out-of-band `run_failed`) wait on this.
	* `undefined` outside turbo, where `run_started` is awaited.
	*/
	let runReadyBarrier;
	/** Turbo only: the backgrounded `run_started` write. */
	let turboRunStarted;
	/**
	* Turbo only: the backgrounded `run_started`, once it
	* committed and until it joined the log.
	*/
	let turboStartLanded;
	/** Turbo only: the backgrounded `run_started` failed. */
	let turboStartFailure;
	/**
	* Whether turbo still starts inline step bodies before
	* their start commits. Ends for the rest of the delivery
	* once a suspension has a hook or a wait; an explicit
	* `WORKFLOW_OPTIMISTIC_INLINE_START=0` keeps it off.
	*/
	let turboOptimistic = turbo && !isOptimisticInlineStartExplicitlyDisabled();
	const awaitRunReady = async () => {
		await runReadyBarrier?.catch(() => {});
	};
	let log;
	/**
	* The slot snapshot for a write: how much of the log the
	* decision behind it was made against. Understating is safe
	* (the World reports a wider span), so it is taken from
	* whatever is loaded.
	*/
	const slotSnapshot = () => log ? slotSnapshotParams(speculativeSlots.size === 0 && speculativeEvents.size === 0 ? log.events : log.events.filter((event) => {
		if (speculativeEvents.has(event)) return false;
		const slot = eventIdToSlot(event.eventId);
		return slot === null || !speculativeSlots.has(slot);
	})) : {};
	/**
	* The events speculative writes placed in the log at
	* their predicted slots, until their writes confirm them
	* there, or a repair replaces them.
	*/
	const speculativeEvents = /* @__PURE__ */ new Set();
	/**
	* The responses of speculative writes that settled once a
	* repair was due, which the repair rebuilds the log from.
	*/
	const repairWrites = [];
	/**
	* Run-ahead: slots of the speculative step outcomes in the
	* log, handed to the workflow before their writes commit
	* (see `writeOutcomeAhead`). A write never names one as
	* held: it may still turn out to be another writer's.
	*/
	const speculativeSlots = /* @__PURE__ */ new Set();
	/**
	* Run-ahead: a speculative write committed somewhere other
	* than where the workflow consumed it. Benign (only events
	* the boundary's classification calls inert can have pushed
	* it), but the log and the retained VM hold the wrong
	* position for it, so the delivery reloads the log and
	* replays fresh once its speculative writes settle. Writes
	* are not folded into the log meanwhile.
	*/
	let runAheadRepair = false;
	let logBehind = false;
	const ownSlots = /* @__PURE__ */ new Set();
	let passConsumedSlot = 0;
	/**
	* Folds an accepted in-band write into the loaded log: its
	* skipped-slot report, then its own event, in position
	* order. Nothing out-of-band can sit between the two except
	* what the report names, so the log stays a prefix of the
	* run's log, and the next replay needs no read for this
	* delivery's own writes. A truncated or incomplete report
	* is not merged; the gap check before the next replay then
	* reloads.
	*/
	const absorbWrite = (result) => {
		const landed = turboStartLanded;
		if (landed && landed !== result) {
			turboStartLanded = void 0;
			absorbWrite(landed);
		} else if (landed) turboStartLanded = void 0;
		if (!log || !result.event) return;
		if (runAheadRepair) {
			repairWrites.push(result);
			return;
		}
		if (result.hasMore) {
			logBehind = true;
			return;
		}
		const own = result.event;
		const report = (result.events ?? []).filter((event) => event.eventId !== own.eventId);
		const below = Math.max(maxEventSlot(log.events) ?? 0, maxEventSlot(report) ?? 0);
		const ownSlot = eventIdToSlot(own.eventId);
		if (ownSlot !== null && ownSlot > below + 1) {
			logBehind = true;
			return;
		}
		if (ownSlot !== null) ownSlots.add(ownSlot);
		for (const event of report) prepareReplayEvent(event);
		prepareReplayEvent(own);
		mergeReportedEvents(log.events, [...report, own]);
	};
	/** A write's events, with their payloads prepared for replay. */
	const preparedResult = (result) => {
		for (const event of result.events ?? []) prepareReplayEvent(event);
		if (result.event) prepareReplayEvent(result.event);
		return result;
	};
	/**
	* The in-band writer, folding each accepted write into the log. The log
	* position a caller already named (`createEvent`) is not computed again:
	* that is a scan of the whole log.
	*/
	const writeInBand = async (data, params) => {
		const result = await writer.create(data, params?.eventCount !== void 0 ? params : {
			...slotSnapshot(),
			...params
		});
		absorbWrite(result);
		return result;
	};
	const createEvent = async (data, params) => replayRecoveryReporter.withEventCreate({
		...slotSnapshot(),
		resolveData: "skip-step-inputs",
		...params
	}, (p) => writeInBand(data, p));
	/**
	* Full load: replaces the log and adopts its fence snapshot. The read and
	* the adoption run in the writer's queue (`exclusive`): an inline body's
	* write in flight beside the read would otherwise be counted by the
	* snapshot and again by its own response.
	*/
	const fullLoad = async () => {
		const loaded = await writer.exclusive(async () => {
			const read = await loadWorkflowRunEvents(runId, void 0, { specVersion: 9 });
			writer.adoptSnapshot(requireLoadSnapshot(runId, read));
			return read;
		});
		for (const event of loaded.events) prepareReplayEvent(event);
		logBehind = false;
		log = {
			events: loaded.events,
			cursor: loaded.cursor
		};
		return log;
	};
	/**
	* Incremental load from the log's cursor. Merged in slot
	* order, since the log may already hold this delivery's
	* own writes above the cursor.
	*
	* The read runs under a deadline and is sent again when it
	* runs out (see `readWithDeadline`): this delivery is the
	* run's only orchestrator, so a read held anywhere between
	* the World and the process would hold the run, while the
	* events it waits for may already be in the live feed. A
	* timed-out attempt is dropped before anything is merged,
	* so the retry reads the same position into the same log.
	*/
	const loadAfter = async () => {
		logBehind = false;
		if (!log || log.cursor === null) return fullLoad();
		const cursor = log.cursor;
		const page = await readWithDeadline((signal) => loadWorkflowRunEvents(runId, cursor, {
			signal,
			specVersion: 9
		}), {
			timeoutMs: getOrchestratorReadTimeoutMs(),
			label: "Incremental event log read",
			runId
		});
		for (const event of page.events) prepareReplayEvent(event);
		mergeReportedEvents(log.events, page.events);
		log.cursor = page.cursor ?? log.cursor;
		return log;
	};
	let workflowRun;
	let maxEventsLimit = clampMaxEvents(void 0);
	let workflowStartedAt = -1;
	let invocationStartedClean;
	let runStartedReceivedAtMs;
	let preStepBlockingMs = 0;
	const recordWorkflowSetupFailure = async (err) => {
		const errorCode = getWorkflowSetupErrorCode(err);
		if (!errorCode) return false;
		if (runReadyBarrier) await runReadyBarrier;
		await recordFatalRunError({
			world,
			workflowRun,
			runId,
			workflowName,
			requestId,
			err,
			errorCode,
			logMessage: "Fatal runtime error during workflow setup"
		});
		return true;
	};
	const replayMessage = async () => ({
		runId,
		traceCarrier: await nextTraceCarrier(),
		requestedAt: /* @__PURE__ */ new Date()
	});
	/**
	* Wakes this run's orchestrator once this delivery ends, after
	* `delaySeconds`. With no delay and nothing but a plain wake to carry,
	* this delivery hands its message off instead (see
	* {@link runSpec9Delivery}).
	*/
	const wakeSelf = async (extra, delaySeconds, idempotencyKey) => {
		const delayed = delaySeconds !== void 0 && delaySeconds > 0;
		if (!delayed && extra === void 0) {
			await sendHandoffTimers?.();
			continuation.handoff = true;
			return;
		}
		await queueMessage(world, getWorkflowQueueName(workflowName, namespace), {
			...await replayMessage(),
			...extra
		}, {
			specVersion: runSpecVersion,
			...delayed ? { delaySeconds } : {},
			...idempotencyKey !== void 0 ? { idempotencyKey } : {}
		});
	};
	const guardDeployment = async (run, reenqueuePayload, beforeStop, writeEvent) => {
		const { outcome, spanAttributes } = await guardDeploymentAffinity({
			world,
			run,
			workflowName,
			requestId,
			retryCount: deploymentMismatchRetryCount,
			beforeStop,
			writeEvent,
			isDeploymentUnavailableError: world.isDeploymentUnavailableError,
			reenqueue: async ({ deploymentId, specVersion, deploymentMismatchRetryCount: retryCount, delaySeconds }) => {
				const payload = await reenqueuePayload();
				await queueMessage(world, getWorkflowQueueName(workflowName, namespace), {
					...payload,
					deploymentMismatchRetryCount: retryCount
				}, {
					deploymentId,
					specVersion: specVersion ?? runSpecVersion,
					delaySeconds,
					...payload.stepId !== void 0 && payload.stepName !== void 0 ? { retentionSeconds: stepMessageRetentionSeconds(getStepFunction(payload.stepName)?.maxRetries ?? 3) } : {}
				});
			}
		});
		if (spanAttributes) span?.setAttributes(spanAttributes);
		return outcome;
	};
	const hopResumeAtMs = waitContinuation?.resumeAtMs;
	if (waitContinuation && hopResumeAtMs !== void 0) {
		let run = prefetchedRun;
		try {
			run ??= await world.runs.get(runId, { resolveData: "none" });
		} catch (err) {
			if (!WorkflowRunNotFoundError.is(err)) throw err;
		}
		if (!run || isTerminalWorkflowRunStatus(run.status)) return void 0;
		const now = Date.now();
		const next = waitTimerMessage({
			correlationId: waitContinuation.correlationId,
			resumeAtMs: hopResumeAtMs,
			seconds: Math.max(0, Math.ceil((hopResumeAtMs - now) / 1e3)),
			nowMs: now,
			attempt: waitContinuation.attempt,
			afterHopAtMs: waitContinuation.hopAtMs
		});
		runtimeLogger.debug("Wait timer hop; sending the next hop", {
			workflowRunId: runId,
			correlationId: waitContinuation.correlationId,
			delaySeconds: next.delaySeconds,
			intermediate: next.waitContinuation.resumeAtMs !== void 0
		});
		span?.setAttributes(WorkflowNoopDelivery(true));
		await wakeSelf({ waitContinuation: next.waitContinuation }, next.delaySeconds, next.idempotencyKey);
		return;
	}
	if (incomingStepId && incomingStepName) {
		const stepResumeTracking = resumeTracking;
		resumeTracking = void 0;
		try {
			return await handleStepMessage({
				world,
				runId,
				workflowName,
				namespace,
				requestId,
				payload: {
					stepId: incomingStepId,
					stepName: incomingStepName,
					stepAttempt,
					stepResent,
					stepInput,
					stepCreatedEventId,
					stepCreatedAt,
					runContext
				},
				prefetchedRun,
				meta: metadata,
				resumeTracking: stepResumeTracking,
				span,
				nextTraceCarrier,
				guardDeployment: async (run) => await guardDeployment(run, async () => ({
					...await replayMessage(),
					stepId: incomingStepId,
					stepName: incomingStepName,
					...stepAttempt ? { stepAttempt } : {},
					...stepResent ? { stepResent } : {},
					...stepInput ? { stepInput } : {},
					...stepCreatedEventId ? { stepCreatedEventId } : {},
					...stepCreatedAt !== void 0 ? { stepCreatedAt } : {},
					...runContext ? { runContext } : {},
					...hookResumeTiming ? { hookResumeTiming } : {}
				})) === "continue"
			});
		} catch (err) {
			const errorCode = getWorkflowSetupErrorCode(err);
			if (!errorCode) throw err;
			await recordFatalRunError({
				world,
				workflowRun,
				runId,
				workflowName,
				requestId,
				err,
				errorCode,
				logMessage: "Fatal error while preparing background workflow step"
			});
			return;
		}
	}
	if ((!resendGate || resends.swept) && !runInput && !hookInput && !waitContinuation && wakeUpWaits.size === 0 && hasConsumedPosition(world, runId)) {
		const tailId = (await world.events.list({
			runId,
			pagination: {
				sortOrder: "desc",
				limit: 1
			},
			resolveData: "none",
			specVersion: 9
		})).data[0]?.eventId;
		const tailSlot = tailId === void 0 ? void 0 : eventIdToSlot(tailId) ?? void 0;
		if (isNoopDelivery({
			world,
			runId,
			tailSlot,
			nowMs: Date.now()
		})) {
			span?.setAttributes(WorkflowNoopDelivery(true));
			runtimeLogger.debug("Nothing new since the last consumed position; acknowledging without a replay", {
				workflowRunId: runId,
				tailSlot
			});
			return;
		}
	}
	while (true) try {
		const result = await orchestrate();
		clearFenceRefusals(runId);
		return result;
	} catch (caught) {
		const err = turboStartFailure ? turboStartFailure.error : caught;
		if (OrchestratorSupersededError.is(err) || writer.isSuperseded) {
			forgetConsumedPosition(world, runId);
			runtimeLogger.info("Orchestrator write refused by the in-band fence; sending the messages its own writes owe and redelivering the message", {
				workflowRunId: runId,
				loopIteration,
				unsentStepMessages: unsentStepMessages.size,
				expectedSeqInBand: writer.expectedSeqInBand
			});
			span?.setAttributes(WorkflowSuperseded(true));
			const consecutiveRefusals = noteFenceRefusal(runId);
			if (warnsOnFenceRefusal(consecutiveRefusals)) {
				const refusal = writer.stopCause;
				runtimeLogger.warn("Orchestrator writes of this run keep being refused by the in-band fence", {
					workflowRunId: runId,
					consecutiveRefusals,
					deliveryCount: creatorDeliveryCount,
					expectedSeqInBand: writer.expectedSeqInBand,
					refusalSeq: refusal?.seq,
					refusalSeqInBand: refusal?.seqInBand
				});
				span?.setAttributes(WorkflowConsecutiveFenceRefusals(consecutiveRefusals));
			}
			continuation.exit = `superseded:${err?.message?.slice(0, 200)}`;
			await sendUnsentMessages?.();
			continuation.handoff = false;
			return { timeoutSeconds: 1 };
		}
		if (!turboStartFailure && (RunAheadStopError.is(err) || RunAheadStopError.is(writer.stopCause))) {
			forgetConsumedPosition(world, runId);
			await writer.idle();
			const reason = RunAheadStopError.is(err) ? err.reason : writer.stopCause.reason;
			await sendUnsentMessages?.();
			if (runAheadRestarts >= 1) {
				runtimeLogger.info("Run-ahead stopped again after a restart in place; handing the run to the next delivery", {
					workflowRunId: runId,
					reason,
					runAheadRestarts
				});
				continuation.exit = `run-ahead-stop-handoff:${reason}`;
				continuation.handoff = true;
				return;
			}
			runAheadRestarts++;
			runtimeLogger.info("Run-ahead stopped before writing from a speculative state; continuing in place from a fresh load", {
				workflowRunId: runId,
				reason,
				runAheadRestarts
			});
			continuation.exit = `run-ahead-restart:${reason}`;
			restartInPlace();
			continue;
		}
		if (turboStartFailure) {
			if (ackRefusedStartHookCandidate(err, runInput, runId, span)) return;
			if (EntityConflictError.is(err) || RunExpiredError.is(err)) {
				runtimeLogger.info("Run already finished during setup, skipping", {
					workflowRunId: runId,
					message: err.message
				});
				return;
			}
			runReadyBarrier = void 0;
			if (await recordWorkflowSetupFailure(err)) return;
		}
		throw err;
	}
	/**
	* Resets the delivery for a fresh orchestrator pass in this same delivery
	* after run-ahead stopped it: a fresh writer, which adopts the count of
	* the next full load, no log and no speculative state, no turbo, and no
	* run-ahead for the rest of the delivery. What it already sent stays sent
	* (`sentStepMessages`, `timedWaits`).
	*/
	function restartInPlace() {
		writer = newWriter();
		log = void 0;
		speculativeEvents.clear();
		speculativeSlots.clear();
		repairWrites.length = 0;
		runAheadRepair = false;
		logBehind = false;
		passConsumedSlot = 0;
		turbo = false;
		turboOptimistic = false;
		turboStartLanded = void 0;
		turboRunStarted = void 0;
		runReadyBarrier = void 0;
		sendUnsentMessages = void 0;
		sendHandoffTimers = void 0;
	}
	/**
	* `run_started` for this delivery. On a first delivery
	* it carries the creation data from `runInput`, so a
	* World that never saw `run_created` creates the run
	* from it (resilient start).
	*/
	function runStartedRequest() {
		return {
			eventType: "run_started",
			specVersion: runInput?.specVersion ?? 9,
			...runInput ? { eventData: {
				input: runInput.input,
				deploymentId: runInput.deploymentId,
				workflowName: runInput.workflowName,
				executionContext: runInput.executionContext,
				attributes: runInput.attributes,
				allowReservedAttributes: runInput.allowReservedAttributes,
				dynamicWorkflowCode: runInput.dynamicWorkflowCode,
				dynamicWorkflowCodeRef: runInput.dynamicWorkflowCodeRef,
				encryptionPublicKey: runInput.encryptionPublicKey,
				startHook: runInput.startHook
			} } : {}
		};
	}
	/**
	* Turbo setup: writes `run_started` in the background and
	* returns the run synthesized from `runInput`. The log is
	* empty, and the fence count is the one right after the
	* run's creation, which is what a load would have found.
	*/
	function startTurbo(input) {
		writer.adoptSnapshot({
			seq: 1,
			seqInBand: 1
		});
		log = {
			events: [turboRunCreatedEvent(runId, input)],
			cursor: null
		};
		span?.addEvent("workflow.run_started.create.start", { "workflow.run_started.skip_preload": true });
		const started = writer.createRequired(runStartedRequest(), {
			requestId,
			skipPreload: true,
			resolveData: "skip-step-inputs"
		});
		turboRunStarted = started;
		runReadyBarrier = started.then((result) => {
			turboStartLanded = result;
			const limit = clampMaxEvents(result.maxEvents);
			if (limit !== void 0) maxEventsLimit = limit;
		}, (error) => {
			turboStartFailure = { error };
			throw error;
		});
		runReadyBarrier.catch(() => {});
		const now = /* @__PURE__ */ new Date();
		return {
			runId,
			status: "running",
			deploymentId: input.deploymentId,
			workflowName: input.workflowName,
			specVersion: input.specVersion,
			executionContext: input.executionContext,
			input: input.input,
			...input.dynamicWorkflowCode ? { dynamicWorkflowCode: input.dynamicWorkflowCode } : {},
			attributes: input.attributes ?? {},
			startedAt: now,
			createdAt: now,
			updatedAt: now
		};
	}
	async function orchestrate() {
		let run;
		if (turbo && runInput) {
			run = startTurbo(runInput);
			try {
				startWorkflowCompile(runInput);
				startReplayPayloadCache(runInput);
				for (const event of log?.events ?? []) prepareReplayEvent(event);
			} catch (err) {
				if (!await recordWorkflowSetupFailure(err)) throw err;
				return;
			}
			runStartedReceivedAtMs = +run.startedAt;
			if (resumeTracking) resumeTracking.setupSource = "run_started";
			if (await guardDeployment(run, replayMessage, awaitRunReady, writeInBand) !== "continue") return;
		} else {
			const [loadOutcome, runOutcome] = await Promise.allSettled([fullLoad(), prefetchedRun ?? world.runs.get(runId, { resolveData: "none" })]);
			run = runOutcome.status === "fulfilled" ? runOutcome.value : void 0;
			if (!run) {
				if (!runInput) throw runOutcome.status === "rejected" ? runOutcome.reason : new WorkflowRuntimeError(`Workflow run "${runId}" not found`);
				log = {
					events: [],
					cursor: null
				};
				if (!writer.hasSnapshot) writer.adoptSnapshot(RESILIENT_START_SNAPSHOT);
			} else if (loadOutcome.status === "rejected") {
				workflowRun ??= run;
				if (await recordWorkflowSetupFailure(loadOutcome.reason)) return;
				throw loadOutcome.reason;
			}
			if (run && isTerminalWorkflowRunStatus(run.status)) {
				runtimeLogger.info("Workflow already completed or failed, skipping", {
					workflowRunId: runId,
					status: run.status
				});
				return;
			}
			if (run && await handOffToRunOrchestrator({
				world,
				message: delivery.message,
				metadata,
				run,
				singleOrchestrator: true
			})) return;
			assert(log, "The event log is loaded before setup");
			if (run && await guardDeployment(run, async () => ({
				...await replayMessage(),
				...hookInput ? { hookInput } : {},
				...hookResumeTiming ? { hookResumeTiming } : {}
			}), void 0, writeInBand) !== "continue") return;
			if (!log.events.some((event) => event.eventType === "run_started")) {
				try {
					startWorkflowCompile(runInput);
					startReplayPayloadCache(runInput);
					span?.addEvent("workflow.run_started.create.start", { "workflow.run_started.skip_preload": false });
					const started = await createEvent(runStartedRequest(), { requestId });
					recordAcceptedStartHookCandidate(runInput, started.run ?? { runId }, span);
					run = started.run ?? run;
					maxEventsLimit = clampMaxEvents(started.maxEvents);
					runStartedReceivedAtMs = Date.now();
					if (resumeTracking) resumeTracking.setupSource = "run_started";
				} catch (err) {
					if (ackRefusedStartHookCandidate(err, runInput, runId, span)) return;
					if (EntityConflictError.is(err) || RunExpiredError.is(err)) {
						runtimeLogger.info("Run already finished during setup, skipping", {
							workflowRunId: runId,
							message: err.message
						});
						return;
					}
					if (!await recordWorkflowSetupFailure(err)) throw err;
					return;
				}
				await fullLoad();
			} else {
				try {
					recordAcceptedStartHookCandidate(runInput, run ?? { runId }, span, "run_load");
				} catch (err) {
					if (!await recordWorkflowSetupFailure(err)) throw err;
					return;
				}
				if (resumeTracking) resumeTracking.setupSource = "event_load";
			}
		}
		assert(run, "Workflow run must be loaded before replay");
		assert(log, "The event log is loaded before replay");
		invocationStartedClean = log.events.every((e) => e.eventType === "run_created" || e.eventType === "run_started" || e.eventType === "attr_set" || isSealedNoopEvent(e));
		const runCreated = log.events.find((event) => event.eventType === "run_created");
		let runInputValue;
		try {
			runInputValue = runCreated ? runCreated.eventData.input : turbo && runInput ? runInput.input : (await world.runs.get(runId, { resolveData: "all" })).input;
		} catch (err) {
			if (!await recordWorkflowSetupFailure(err)) throw err;
			return;
		}
		const runStarted = log.events.find((event) => event.eventType === "run_started");
		workflowRun = {
			...run,
			input: runInputValue,
			status: "running",
			output: void 0,
			error: void 0,
			completedAt: void 0,
			startedAt: run.startedAt ?? runStarted?.createdAt ?? /* @__PURE__ */ new Date()
		};
		workflowStartedAt = +workflowRun.startedAt;
		startWorkflowCompile(workflowRun);
		const runForMessages = workflowRun;
		sendUnsentMessages = () => sendOwedMessages(runForMessages);
		sendHandoffTimers = armCreatedWaitTimers;
		span?.setAttributes({
			...WorkflowRunStatus("running"),
			...WorkflowStartedAt(workflowStartedAt)
		});
		if (hookInput && !log.events.some((event) => event.eventType === "hook_received" && event.resumeId === hookInput.resumeId)) {
			let occurredAt;
			try {
				occurredAt = new Date(decodeTime(hookInput.resumeId));
			} catch {
				occurredAt = void 0;
			}
			try {
				await createEvent({
					eventType: "hook_received",
					specVersion: 9,
					correlationId: hookInput.hookId,
					eventData: {
						token: hookInput.token,
						payload: hookInput.payload
					}
				}, {
					requestId,
					occurredAt,
					resumeId: hookInput.resumeId,
					resumePayloadDigest: hookInput.payloadDigest
				});
				span?.setAttributes(HookResilientResumeMaterialized(true));
			} catch (err) {
				if (HookNotFoundError.is(err) || RunExpiredError.is(err)) return;
				throw err;
			}
			await loadAfter();
		}
		let resolvedWorkflowCode;
		try {
			resolvedWorkflowCode = await resolveWorkflowCodeForRun(workflowCode, workflowRun, () => encryptionKey.value, world, async () => {});
		} catch (err) {
			if (!await recordWorkflowSetupFailure(err)) throw err;
			return;
		}
		const effectiveWorkflowCode = resolvedWorkflowCode.code;
		const dynamicWorkflowMetadata = resolvedWorkflowCode.dynamicWorkflow;
		if (dynamicWorkflowMetadata) {
			span?.setAttributes({
				...WorkflowDynamic(true),
				...WorkflowDynamicSourceHash(dynamicWorkflowMetadata.sourceHash)
			});
			runLogger.info("Executing stored dynamic workflow code", { sourceHash: dynamicWorkflowMetadata.sourceHash });
		}
		const dynamicWorkflowScripts = dynamicWorkflowMetadata && !useQuickJSVm(workflowRun) ? compileDynamicWorkflowBundle(effectiveWorkflowCode, workflowRun.workflowName) : void 0;
		if (useQuickJSVm(workflowRun)) {
			const { runWorkflowWithQuickJS } = await import("./_19.mjs");
			try {
				const quickjsResult = await runWorkflowWithQuickJS({
					workflowCode: effectiveWorkflowCode,
					workflowName,
					workflowRun,
					preloadedEvents: log.events,
					preloadedEventsComplete: true,
					preloadedCursor: log.cursor,
					runInput,
					parentSpan: span,
					maxEventsLimit,
					namespace,
					nextTraceCarrier,
					waitContinuation,
					deliveryAttempt: creatorDeliveryCount,
					armsNearDueWaits: mayHoldCoalescedTimer,
					ownerMessageId: creatorMessageId,
					stepResends,
					onStepResent: noteResent,
					recovery: recoveryDelivery,
					lingerDeadlineMs: invocationStartTime + noInlineReplayAfterMs - getInlineStepDeadlineMarginMs(),
					continueInNextDelivery: () => {
						continuation.exit = "quickjs-continue";
						return wakeSelf();
					},
					requestId,
					writer,
					onStepMessageSent: noteStepMessageSent,
					onWaitTimerSent: (correlationId) => timedWaits.add(correlationId),
					completedWaits,
					...wakeUpWaits.size > 0 ? { wakeUpWaits } : {},
					...turboRunStarted && runReadyBarrier ? { turbo: {
						runStarted: turboRunStarted,
						runReadyBarrier,
						optimistic: turboOptimistic
					} } : {}
				});
				if (quickjsResult?.timeoutSeconds !== void 0) await wakeSelf(void 0, quickjsResult.timeoutSeconds);
				return;
			} catch (err) {
				if (OrchestratorSupersededError.is(err) || turboStartFailure || isRetryableWorldError(err) || isQueueSendFailure(err)) throw err;
				return await failRun(err, effectiveWorkflowCode);
			}
		}
		let session = null;
		const continuedHookIds = /* @__PURE__ */ new Set();
		const inFlight = /* @__PURE__ */ new Map();
		const ranInline = /* @__PURE__ */ new Set();
		const retriedInBackground = /* @__PURE__ */ new Map();
		/**
		* Whether only this delivery writes the events of step `id`
		* (or, given `event`, whether this delivery wrote it): a
		* step whose body it started, until a retry moves the step
		* to its own message. After that, only the events of the
		* attempts it ran are its own. The run-ahead gate, the
		* hazard check and the live feed's echo filter all decide
		* from this.
		*/
		const isSelfWrittenStep = (id, event) => {
			if (!ranInline.has(id)) return false;
			const movedAt = retriedInBackground.get(id);
			if (movedAt === void 0) return true;
			const attempt = event?.eventData?.attempt;
			return typeof attempt === "number" && attempt <= movedAt;
		};
		/** The steps whose events only this delivery writes. */
		const selfWrittenStepIds = () => [...ranInline].filter((id) => isSelfWrittenStep(id));
		/**
		* Whether a live-feed event is this delivery's own write
		* echoed back, so it brings the workflow nothing new: a
		* slot its own write was answered with, an event of one of
		* its inline steps (only this delivery writes those, until
		* a retry moves the step to its own message), or one
		* already in the log.
		*/
		const isOwnEvent = (event) => {
			const slot = eventIdToSlot(event.eventId);
			if (slot !== null && ownSlots.has(slot)) return true;
			if (turbo && (event.eventType === "run_created" || event.eventType === "run_started")) return true;
			if (event.eventType.startsWith("step_") && event.correlationId !== void 0 && isSelfWrittenStep(event.correlationId, event)) return true;
			return log?.events.some((e) => e.eventId === event.eventId) ?? false;
		};
		const settledInline = [];
		const creationsInFlight = /* @__PURE__ */ new Set();
		const creationBatchesQueuing = /* @__PURE__ */ new Set();
		let trailingCreationFailure;
		/**
		* Tracks a creation batch or step dispatch that settles
		* in the background of the delivery: in
		* `creationsInFlight` until it settles, its failure kept
		* in `trailingCreationFailure`.
		*/
		const trackInFlightCreation = (work) => {
			const inFlightCreation = work.then(() => {}, (error) => {
				trailingCreationFailure ??= error;
				notifyProgress();
			});
			creationsInFlight.add(inFlightCreation);
			inFlightCreation.then(() => creationsInFlight.delete(inFlightCreation));
		};
		let throttledSeconds;
		const pendingAbsorbs = [];
		const pendingFeedEvents = [];
		let liveFeed;
		let pendingStreamOps = false;
		let progressDirty = false;
		let progressWaiter;
		const notifyProgress = () => {
			progressDirty = true;
			const waiter = progressWaiter;
			progressWaiter = void 0;
			waiter?.();
		};
		/** Folds buffered feed events and inline writes into the log. */
		const flushPending = () => {
			if (!log) return;
			if (turboStartLanded) absorbWrite(turboStartLanded);
			if (pendingFeedEvents.length > 0) {
				const events = pendingFeedEvents.splice(0).filter((event) => {
					const slot = eventIdToSlot(event.eventId);
					if (slot !== null) writer.observeSlot(slot);
					checkRunAheadHazard(event, "live feed");
					if (slot !== null && speculativeSlots.has(slot)) {
						const own = speculationsBySlot.get(slot);
						if (own && (own.event.eventType !== event.eventType || own.event.correlationId !== event.correlationId)) markRunAheadRepair("feed");
						return false;
					}
					return !runAheadRepair;
				});
				for (const event of events) prepareReplayEvent(event);
				mergeReportedEvents(log.events, events);
			}
			if (pendingAbsorbs.length > 0) {
				const results = pendingAbsorbs.splice(0);
				results.sort((a, b) => (eventIdToSlot(a.event?.eventId ?? "") ?? 0) - (eventIdToSlot(b.event?.eventId ?? "") ?? 0));
				for (const result of results) absorbWrite(result);
			}
		};
		/** Waits for the next settle, feed event or due timer. */
		const waitForProgress = async () => {
			if (progressDirty) {
				progressDirty = false;
				return;
			}
			const timer = log ? nextTimerAt(log.events) : {};
			const delayMs = timer.nextTimerAtMs === void 0 ? void 0 : Math.max(0, timer.nextTimerAtMs - Date.now());
			let handle;
			await new Promise((resolve) => {
				progressWaiter = resolve;
				if (delayMs !== void 0) handle = setTimeout(resolve, delayMs);
			});
			if (handle) clearTimeout(handle);
			progressWaiter = void 0;
			progressDirty = false;
		};
		/** Starts the live feed from the loaded log, once. */
		const ensureLiveFeed = () => {
			if (liveFeed || !log) return;
			liveFeed = new LiveLogFeed(world, runId, {
				afterSlot: maxEventSlot(log.events) ?? 0,
				cursor: log.cursor,
				pollIntervalMs: getOrchestratorPollIntervalMs(),
				feedPollIntervalMs: getOrchestratorFeedPollIntervalMs(),
				onEvents: (events) => {
					pendingFeedEvents.push(...events);
					notifyProgress();
				},
				onFeedDown: notifyProgress
			});
			liveFeed.start();
		};
		/** Lets every running inline body settle; stops the feed. */
		const drainInline = async () => {
			while (inFlight.size > 0) await Promise.allSettled([...inFlight.values()]);
			while (creationsInFlight.size > 0) await Promise.allSettled([...creationsInFlight]);
			await settleRunAhead();
			liveFeed?.stop();
			liveFeed = void 0;
			if (trailingCreationFailure !== void 0) throw trailingCreationFailure;
		};
		/**
		* Whether the log holds an event above what the latest
		* pass consumed that this delivery did not write.
		*/
		const hasUnconsumedForeignEvent = (events) => events.some((event) => {
			const slot = eventIdToSlot(event.eventId);
			return slot !== null && slot > passConsumedSlot && !ownSlots.has(slot) && !speculativeSlots.has(slot) && event.eventType !== "noop";
		});
		const runAheadDepth = isRunAheadDisabledFor(world) || runAheadRestarts > 0 ? 0 : getRunAheadDepth();
		/**
		* Steps whose speculative outcome is in flight: the steps
		* the workflow has moved past without a confirmed write.
		* `runAheadDepth` bounds them.
		*/
		const unconfirmedOutcomes = () => new Set([...speculationsBySlot.values()].flatMap((s) => (s.event.eventType === "step_completed" || s.event.eventType === "step_failed") && s.event.correlationId ? [s.event.correlationId] : []));
		/**
		* Whether the delivery may run ahead: of the outcomes of
		* `stepIds` within the depth, or (without ids) start new
		* steps ahead of their creation's commit while the
		* outcomes in flight are within it.
		*/
		const withinRunAheadDepth = (stepIds = []) => {
			if (runAheadRepair || runAheadFailure !== void 0 || writer.isStopped) return false;
			const steps = unconfirmedOutcomes();
			for (const id of stepIds) steps.add(id);
			return steps.size <= runAheadDepth;
		};
		const speculationsBySlot = /* @__PURE__ */ new Map();
		/** Set when a speculative write failed; the delivery stops. */
		let runAheadFailure;
		/**
		* The classifications under which speculative writes are
		* in flight: what may and may not land below them.
		*/
		const runAheadContexts = /* @__PURE__ */ new Set();
		/**
		* For each speculative event whose write committed at
		* another slot, the id it committed under.
		*/
		const repairAliases = /* @__PURE__ */ new Map();
		/**
		* Hooks some boundary of the current run-ahead was
		* sensitive to: an event of one of them below a
		* speculative write is not admitted into a retained
		* session on repair.
		*/
		const runAheadSensitiveHookIds = /* @__PURE__ */ new Set();
		/** Handed to the next resume of the retained session. */
		let pendingRebase;
		const noteRunAheadContext = (context) => {
			runAheadContexts.add(context);
			for (const id of context.sensitiveHookIds) runAheadSensitiveHookIds.add(id);
		};
		const runAheadStats = {
			runAhead: 0,
			drained: 0,
			depthCap: 0,
			failureStops: 0,
			hazardStops: 0,
			/**
			* Repairs: another writer took a slot a speculative
			* write was placed at, so its events are re-placed.
			* Counted once per repair, by what found it first.
			*/
			repairs: 0,
			repairsByCause: {
				feed: 0,
				outcome: 0,
				creation: 0
			},
			/** Wall time spent repairing, in milliseconds. */
			repairMs: 0,
			/** Repairs whose retained session survived them. */
			repairsRetained: 0,
			/** Repairs that had to read the log after all. */
			repairReads: 0
		};
		const markRunAheadRepair = (cause) => {
			if (runAheadRepair) return;
			runAheadRepair = true;
			runAheadStats.repairs++;
			runAheadStats.repairsByCause[cause]++;
			recordRunAheadSpan();
		};
		const outOfBandBoundaries = {
			inert: 0,
			observedHook: 0,
			unknownHook: 0,
			abortSignal: 0,
			externalStep: 0,
			waitDue: 0
		};
		const recordRunAheadSpan = () => {
			span?.setAttributes({
				"workflow.out_of_band.inert_boundaries": outOfBandBoundaries.inert,
				"workflow.out_of_band.observed_hook_boundaries": outOfBandBoundaries.observedHook,
				"workflow.out_of_band.unknown_hook_boundaries": outOfBandBoundaries.unknownHook,
				"workflow.out_of_band.abort_signal_boundaries": outOfBandBoundaries.abortSignal,
				"workflow.out_of_band.external_step_boundaries": outOfBandBoundaries.externalStep,
				"workflow.out_of_band.wait_due_boundaries": outOfBandBoundaries.waitDue,
				"workflow.run_ahead.depth": runAheadDepth,
				"workflow.run_ahead.boundaries": runAheadStats.runAhead,
				"workflow.run_ahead.drained_boundaries": runAheadStats.drained,
				"workflow.run_ahead.depth_cap_steps": runAheadStats.depthCap,
				"workflow.run_ahead.failure_stops": runAheadStats.failureStops,
				"workflow.run_ahead.hazard_stops": runAheadStats.hazardStops,
				"workflow.run_ahead.repairs": runAheadStats.repairs,
				"workflow.run_ahead.repairs.feed": runAheadStats.repairsByCause.feed,
				"workflow.run_ahead.repairs.outcome": runAheadStats.repairsByCause.outcome,
				"workflow.run_ahead.repairs.creation": runAheadStats.repairsByCause.creation,
				"workflow.run_ahead.repair_ms": runAheadStats.repairMs,
				"workflow.run_ahead.repairs_retained": runAheadStats.repairsRetained,
				"workflow.run_ahead.repair_reads": runAheadStats.repairReads
			});
		};
		/**
		* Stops the delivery on an event that lands below an
		* unconfirmed speculative write and would have made the
		* boundary it ran ahead of path-changing. The
		* classification and the in-band fence rule this out, so
		* it detects a classification gap rather than recovering
		* from one, and it is loud. The writer stops the
		* delivery's further decisions; writes that committed
		* together with the one that reported the event (a
		* coalesced run-ahead group) are already in the log, and
		* the cold replay that follows reads them.
		*/
		function checkRunAheadHazard(event, source) {
			if (speculationsBySlot.size === 0) return;
			const sensitiveHookIds = /* @__PURE__ */ new Set();
			const selfStepIds = new Set(selfWrittenStepIds());
			for (const context of runAheadContexts) {
				for (const id of context.sensitiveHookIds) sensitiveHookIds.add(id);
				for (const id of context.selfStepIds) if (!retriedInBackground.has(id)) selfStepIds.add(id);
			}
			const reason = runAheadHazard(event, {
				sensitiveHookIds,
				selfStepIds
			}, (below) => isOwnOrKnownEvent(below) || below.eventType.startsWith("step_") && below.correlationId !== void 0 && isSelfWrittenStep(below.correlationId, below));
			if (!reason) return;
			runAheadStats.hazardStops++;
			recordRunAheadSpan();
			runLogger.error("Run-ahead stopped: an event that could change the workflow landed below a speculative write", {
				possibleLogCorruption: true,
				reason,
				source,
				eventType: event.eventType,
				eventId: event.eventId,
				correlationId: event.correlationId,
				speculativeSlots: [...speculativeSlots]
			});
			const stop = new RunAheadStopError(reason);
			writer.stopDecisions(stop, mayStillWriteAfterHazard);
			runAheadFailure ??= stop;
			notifyProgress();
		}
		/**
		* Steps whose `step_started` committed in a speculative
		* creation batch (the others are in the log).
		*/
		const committedStarts = /* @__PURE__ */ new Set();
		/**
		* What a delivery stopped by a hazard may still write:
		* the outcome of a step whose start committed. Anything
		* else is a decision made from the speculative view.
		*/
		function mayStillWriteAfterHazard(events) {
			return events.every((event) => {
				if (event.eventType !== "step_completed" && event.eventType !== "step_failed" && event.eventType !== "step_retrying") return false;
				const id = event.correlationId;
				if (id === void 0) return false;
				if (committedStarts.has(id)) return true;
				const committedStart = (e) => e?.eventType === "step_started" && e.correlationId === id && !speculativeEvents.has(e);
				return (log?.events.some(committedStart) ?? false) || pendingAbsorbs.some((r) => committedStart(r.event)) || repairWrites.some((r) => committedStart(r.event));
			});
		}
		/**
		* Whether `event` is this delivery's own write, or one the
		* log already holds: neither can change the workflow.
		*/
		function isOwnOrKnownEvent(event) {
			const slot = eventIdToSlot(event.eventId);
			if (slot !== null && speculativeSlots.has(slot)) {
				const own = speculationsBySlot.get(slot)?.event;
				return own !== void 0 && own.eventType === event.eventType && own.correlationId === event.correlationId;
			}
			if (slot !== null && ownSlots.has(slot)) return true;
			return log?.events.some((e) => e.eventId === event.eventId) ?? false;
		}
		/** Waits for every speculative write in flight to settle. */
		async function settleRunAhead() {
			while (speculationsBySlot.size > 0) await Promise.allSettled([...speculationsBySlot.values()].map((s) => s.settled));
		}
		/**
		* Drains run-ahead before a decision that must not be
		* taken from a speculative view: every speculative write
		* settles, and a failure stops the delivery. Returns
		* whether the log must be reloaded first.
		*/
		async function drainRunAhead() {
			await settleRunAhead();
			if (runAheadFailure !== void 0) throw runAheadFailure;
			writer.assertActive();
			runAheadContexts.clear();
			return runAheadRepair ? "repair" : "clean";
		}
		/** Replaces a repaired run-ahead's log with the World's. */
		/**
		* Puts a repaired run-ahead's log right. Its speculative
		* events leave the log, and the responses of its writes
		* take their place: each write's committed event, and the
		* skipped-slot report of whatever another writer placed
		* below it. A write names only confirmed positions (see
		* `slotSnapshot`), so the reports cover every slot the
		* speculative events were predicted at, and the log is
		* rebuilt without reading it again. Only a report that
		* came back incomplete, or a hole left after the merge,
		* sends it to a read. The writer's count is unaffected: it
		* tracked what each write allocated.
		*
		* The retained session survives when all the other writer
		* placed below its speculative events is inert to it (see
		* `admitBelowSpeculation`): its next resume takes the
		* corrected log as a rebase rather than a cold replay.
		*/
		async function repairRunAhead() {
			const startedAt = Date.now();
			await writer.idle();
			await settleRunAhead();
			runAheadRepair = false;
			speculativeSlots.clear();
			assert(log, "The event log is loaded to repair run-ahead");
			if (speculativeEvents.size > 0) {
				for (let i = log.events.length - 1; i >= 0; i--) if (speculativeEvents.has(log.events[i])) log.events.splice(i, 1);
			}
			speculativeEvents.clear();
			const writes = [...repairWrites.splice(0), ...pendingAbsorbs.splice(0)];
			let complete = true;
			for (const write of writes) {
				if (write.hasMore) {
					complete = false;
					continue;
				}
				const merged = [...write.events ?? [], ...write.event ? [write.event] : []];
				for (const event of merged) prepareReplayEvent(event);
				if (write.event) {
					const slot = eventIdToSlot(write.event.eventId);
					if (slot !== null) ownSlots.add(slot);
				}
				mergeReportedEvents(log.events, merged);
			}
			const readLog = !complete || findEventSlotGap(log.events) !== void 0;
			if (readLog) {
				runAheadStats.repairReads++;
				await loadAfter();
			}
			if (session) {
				const sensitive = new Set(runAheadSensitiveHookIds);
				pendingRebase = {
					aliases: new Map(repairAliases),
					admitBelow: (event) => admitBelowSpeculation(event, sensitive)
				};
			}
			runtimeLogger.debug("Run-ahead repaired", {
				workflowRunId: runId,
				writes: writes.length,
				readLog,
				rebased: pendingRebase !== void 0
			});
			repairAliases.clear();
			runAheadSensitiveHookIds.clear();
			runAheadStats.repairMs += Date.now() - startedAt;
			recordRunAheadSpan();
		}
		/**
		* Writes an inline step's outcome ahead: returns at once
		* with the event the workflow consumes, at the slot the
		* write takes unless another writer appends first, and
		* with the time the World records for it (`occurredAt`).
		* The commit is checked before any later write is sent.
		*/
		function writeOutcomeAhead(data, params, context) {
			const occurredAt = /* @__PURE__ */ new Date();
			const slot = writer.predictNextSlot();
			const event = {
				...data,
				runId,
				eventId: slotToEventId(slot),
				createdAt: occurredAt
			};
			speculativeSlots.add(slot);
			speculativeEvents.add(event);
			noteRunAheadContext(context);
			const settled = writer.createAhead(data, {
				...params,
				...slotSnapshot(),
				resolveData: "skip-step-inputs",
				occurredAt
			}, (result) => {
				const committed = result.event;
				for (const below of result.events ?? []) checkRunAheadHazard(below, "skipped-slot report");
				if (!committed || +new Date(committed.createdAt) !== +occurredAt) {
					disableRunAheadFor(world);
					throw new RunAheadStopError("the World does not record an in-band write at its occurredAt");
				}
				if (eventIdToSlot(committed.eventId) !== slot) {
					repairAliases.set(event.eventId, committed.eventId);
					markRunAheadRepair("outcome");
				}
			}).then((result) => {
				speculativeSlots.delete(slot);
				speculationsBySlot.delete(slot);
				if (!runAheadRepair) {
					speculativeEvents.delete(event);
					pendingAbsorbs.push(result);
				} else repairWrites.push(result);
				notifyProgress();
			}, (error) => {
				speculationsBySlot.delete(slot);
				if (runAheadFailure === void 0) {
					runAheadStats.failureStops++;
					recordRunAheadSpan();
				}
				runAheadFailure ??= error;
				notifyProgress();
			});
			speculationsBySlot.set(slot, {
				event,
				settled
			});
			return { event };
		}
		/**
		* Writes a boundary's step creations (each new inline
		* step's `step_created` and first `step_started`, one
		* batch) ahead: their events join the log at the slots
		* they take unless another writer appends first, and the
		* bodies start at once. The commit is checked as an
		* outcome's is (see {@link writeOutcomeAhead}).
		*/
		function writeCreationAhead(events, context) {
			assert(log, "The event log is loaded to run ahead");
			const occurredAt = /* @__PURE__ */ new Date();
			const first = writer.predictNextSlot();
			const speculative = events.map((data, index) => ({
				...data,
				runId,
				eventId: slotToEventId(first + index),
				createdAt: occurredAt
			}));
			noteRunAheadContext(context);
			const postSentAtMs = Date.now();
			const verifyCreation = (result) => {
				for (const below of result.events ?? []) checkRunAheadHazard(below, "skipped-slot report");
				result.results.forEach((item, index) => {
					if (item.error === void 0 && item.event.eventType === "step_started" && item.event.correlationId) committedStarts.add(item.event.correlationId);
					if (item.error !== void 0) throw new RunAheadStopError(`a speculative ${events[index]?.eventType} was refused (${item.status}: ${item.message})`);
					if (+new Date(item.event.createdAt) !== +occurredAt) {
						disableRunAheadFor(world);
						throw new RunAheadStopError("the World does not record an in-band write at its occurredAt");
					}
					if (eventIdToSlot(item.event.eventId) !== first + index) {
						const predicted = speculative[index];
						if (predicted) repairAliases.set(predicted.eventId, item.event.eventId);
						markRunAheadRepair("creation");
					}
				});
			};
			const settled = writer.createBatchAhead(events.map((event) => ({
				event,
				occurredAt,
				...event.eventType === "step_started" ? { computeInstanceId: COMPUTE_INSTANCE_ID } : {}
			})), {
				...slotSnapshot(),
				...requestId ? { requestId } : {}
			}, verifyCreation).then((result) => {
				speculative.forEach((_, index) => {
					speculativeSlots.delete(first + index);
					speculationsBySlot.delete(first + index);
				});
				{
					const items = [];
					let firstItem = true;
					for (const item of result.results) {
						if (item.error !== void 0) continue;
						items.push({
							event: item.event,
							...firstItem ? {
								events: result.events,
								hasMore: result.hasMore
							} : {}
						});
						firstItem = false;
					}
					if (!runAheadRepair) {
						for (const event of speculative) speculativeEvents.delete(event);
						pendingAbsorbs.push(...items);
					} else repairWrites.push(...items);
				}
				notifyProgress();
			}, (error) => {
				speculative.forEach((_, index) => {
					speculationsBySlot.delete(first + index);
				});
				if (runAheadFailure === void 0) {
					runAheadStats.failureStops++;
					recordRunAheadSpan();
				}
				runAheadFailure ??= error;
				notifyProgress();
			});
			const starts = /* @__PURE__ */ new Map();
			speculative.forEach((event, index) => {
				speculativeSlots.add(first + index);
				speculativeEvents.add(event);
				speculationsBySlot.set(first + index, {
					event,
					settled
				});
				prepareReplayEvent(event);
				if (event.eventType === "step_started" && event.correlationId) starts.set(event.correlationId, {
					event,
					postSentAtMs,
					completedAtMs: postSentAtMs
				});
			});
			mergeReportedEvents(log.events, speculative);
			return starts;
		}
		const inlineDeadlineMs = invocationStartTime + noInlineReplayAfterMs;
		const inlineMarginMs = getInlineStepDeadlineMarginMs();
		/**
		* Keeps a delivery that has nothing left to run live
		* while the run waits on work done elsewhere (see
		* `getOrchestratorLingerMs`). Resolves `true` once
		* another writer appended an event or a wait fell due,
		* so the caller runs another pass, and `false` when the
		* time ran out without either, or the live feed is not
		* (or stops being) live: lingering on the tail poll
		* alone holds the invocation for a poll's latency.
		*/
		const lingerForExternalWork = async () => {
			const lingerMs = getOrchestratorLingerMs();
			if (lingerMs <= 0 || !world.events.subscribe || !log || !awaitsExternalWork(log.events)) return false;
			const untilMs = Math.min(Date.now() + lingerMs, inlineDeadlineMs - inlineMarginMs);
			if (untilMs <= Date.now()) return false;
			ensureLiveFeed();
			if (!liveFeed?.isLive) {
				runtimeLogger.debug("Not lingering: live event feed is down", { workflowRunId: runId });
				return false;
			}
			const startedAtMs = Date.now();
			replayBudget.pause();
			try {
				while (true) {
					const remainingMs = untilMs - Date.now();
					if (remainingMs <= 0) break;
					let handle;
					await Promise.race([waitForProgress(), new Promise((resolve) => {
						handle = setTimeout(resolve, remainingMs);
					})]);
					clearTimeout(handle);
					progressWaiter = void 0;
					if (pendingFeedEvents.some((event) => !isOwnEvent(event)) || dueWaits(log.events, Date.now(), wakeUpWaits).length > 0) {
						runtimeLogger.debug("Lingering delivery resumed", {
							workflowRunId: runId,
							lingeredMs: Date.now() - startedAtMs
						});
						return true;
					}
					if (!liveFeed?.isLive) {
						runtimeLogger.debug("Lingering delivery ended: live event feed went down", {
							workflowRunId: runId,
							lingeredMs: Date.now() - startedAtMs
						});
						return false;
					}
				}
			} finally {
				replayBudget.resume();
			}
			runtimeLogger.debug("Lingering delivery found no new work", {
				workflowRunId: runId,
				lingeredMs: Date.now() - startedAtMs
			});
			return false;
		};
		try {
			while (true) {
				loopIteration++;
				assert(log, "The event log is loaded in the loop");
				if (replayBudget.isExhausted()) {
					await handleReplayBudgetExhausted({
						runId,
						workflowName,
						requestId,
						attempt: metadata.attempt,
						limitMs: replayBudget.configuredLimitMs,
						slotSnapshot: slotSnapshot(),
						runSpecVersion: run.specVersion,
						writeEvent: (data, params) => writeInBand(data, params)
					});
					return;
				}
				if (Date.now() >= inlineDeadlineMs) {
					runtimeLogger.info("Invocation deadline reached, handing the run to the next delivery", {
						workflowRunId: runId,
						loopIteration,
						elapsedMs: Date.now() - invocationStartTime
					});
					continuation.exit = "deadline";
					await wakeSelf();
					return;
				}
				let replayStart = 0;
				try {
					if (runAheadRepair) {
						await settleRunAhead();
						if (runAheadFailure !== void 0) throw runAheadFailure;
						await repairRunAhead();
					}
					flushPending();
					if (logBehind) await loadAfter();
					assert(log, "The event log is loaded in the loop");
					if (hasRecordedTerminalRunEvent(log.events, runId)) {
						forgetConsumedPosition(world, runId);
						return;
					}
					const due = dueWaits(log.events, Date.now(), wakeUpWaits);
					if (due.length > 0) {
						for (const next of chainTimersBeforeCompletion({
							openWaits: openWaits(log.events),
							completing: due.map((wait) => wait.correlationId)
						})) if (!timedWaits.has(next.correlationId)) await sendWaitTimer(next);
					}
					for (const wait of due) {
						wakeUpWaits.delete(wait.correlationId);
						const completed = await createEvent({
							eventType: "wait_completed",
							specVersion: 9,
							correlationId: wait.correlationId,
							eventData: { resumeAt: wait.resumeAt }
						}, { requestId });
						if (consumeOwnResolvingWrite(log.events, preparedResult(completed)).type === "reload") {
							session = null;
							await fullLoad();
						}
					}
					assert(log, "The event log is loaded in the loop");
					if (due.length > 0) await armTimers(log.events, "other-chains");
					if (isSlotGapCheckEnabled()) {
						if (speculationsBySlot.size > 0 && findEventSlotGap(log.events) !== void 0) {
							if (await drainRunAhead() === "repair") await repairRunAhead();
							await writer.idle();
							flushPending();
						}
						const settled = await settleEventSlotGap(runId, {
							events: log.events,
							cursor: log.cursor
						}, { specVersion: 9 });
						if (settled.log.events !== log.events) session = null;
						log = {
							events: settled.log.events,
							cursor: settled.log.cursor
						};
						if (settled.gap !== void 0) throw new CorruptedEventLogError(`Event log for run ${runId} has a hole at slot ${settled.gap.firstMissingSlot}: ${settled.gap.missingCount} of the ${settled.gap.maxSlot} slots up to the log's maximum hold no event.`);
					}
					if (hasRecordedTerminalRunEvent(log.events, runId)) {
						forgetConsumedPosition(world, runId);
						return;
					}
					if (maxEventsLimit !== void 0) {
						const workflowEventCount = log.events.reduce((n, e) => isSealedNoopEvent(e) ? n : n + 1, 0);
						if (workflowEventCount >= maxEventsLimit) throw new MaxEventsExceededError(workflowEventCount, maxEventsLimit);
						maybeWarnApproachingEventLimit({
							runId,
							workflowName,
							eventCount: workflowEventCount,
							limit: maxEventsLimit,
							isQuickJS: false
						});
					}
					runtimeLogger.debug("Starting workflow execution", {
						workflowRunId: runId,
						loopIteration,
						eventCount: log.events.length,
						executionMode: session ? "retained" : "replay"
					});
					replayStart = Date.now();
					if (resumeTracking) resumeTracking.replayStartedAtMs ??= replayStart;
					const replayPayloadCache = startReplayPayloadCache(workflowRun);
					assert(replayPayloadCache, "Node workflow replay requires payload preparation");
					const payloadPrewarm = replayPayloadCache.prewarm(workflowRun, log.events);
					passConsumedSlot = maxEventSlot(log.events) ?? 0;
					const rebase = pendingRebase;
					pendingRebase = void 0;
					let workflowResult = session ? await resumeWorkflow(session, log.events, rebase) : { type: "replay" };
					if (rebase && workflowResult.type !== "replay") {
						runAheadStats.repairsRetained++;
						recordRunAheadSpan();
					}
					const servedByRetained = session !== null && workflowResult.type !== "replay";
					if (workflowResult.type === "replay") {
						session = null;
						const compiled = startWorkflowCompile(workflowRun);
						assert(compiled || dynamicWorkflowScripts, "Node workflow replay requires compiled scripts");
						workflowResult = await replayWorkflow({
							workflowCode: effectiveWorkflowCode,
							workflowRun,
							events: log.events,
							encryptionKey: await encryptionKey.value,
							replayPayloadCache,
							...compiled ?? dynamicWorkflowScripts ? { compiledWorkflowScripts: await (compiled ?? dynamicWorkflowScripts) } : {},
							worldCapabilities: world.capabilities,
							drainPendingQueue: pendingQueueDrain(world, (data, params) => writeInBand(data, params)),
							startHook: resolveRunStartHook({
								events: log.events,
								workflowRun,
								runInput
							})
						});
					}
					await payloadPrewarm;
					if (workflowResult.type === "completed") {
						replayRecoveryReporter.activate();
						let completed;
						try {
							completed = await createEvent({
								eventType: "run_completed",
								specVersion: 9,
								eventData: { output: workflowResult.output }
							}, { requestId });
						} catch (err) {
							if (EntityConflictError.is(err) || RunExpiredError.is(err)) {
								runtimeLogger.info("Tried completing workflow run, but run has already finished.", {
									workflowRunId: runId,
									message: err.message
								});
								return;
							}
							throw err;
						}
						forgetConsumedPosition(world, runId);
						const recordedStatus = completed.run?.status;
						if (recordedStatus !== void 0 && recordedStatus !== "completed") {
							runtimeLogger.info("Run reached another terminal state first; not dispatching completion hooks", {
								workflowRunId: runId,
								status: recordedStatus
							});
							return;
						}
						dispatchRunCompletedHooks(runId, workflowName);
						span?.setAttributes({ ...WorkflowRunStatus("completed") });
						return;
					}
					replayRecoveryReporter.activate();
					const suspension = workflowResult.suspension;
					session = workflowResult.session;
					if (resumeTracking && suspension.stepCount > 0) resumeTracking.nextStepEncounteredAtMs ??= Date.now();
					const suspensionMessage = buildWorkflowSuspensionMessage(suspension.stepCount, suspension.hookCount, suspension.waitCount);
					if (suspensionMessage) runtimeLogger.debug(suspensionMessage);
					const outcome = await handleOrchestratorSuspension(suspension, workflowRun, log, Date.now() - replayStart, servedByRetained);
					if (outcome.type === "return") return outcome.result;
					if (outcome.type === "reload-full") {
						await settleRunAhead();
						if (runAheadFailure !== void 0) throw runAheadFailure;
						if (runAheadRepair) await repairRunAhead();
						else {
							session = null;
							await fullLoad();
						}
					} else if (outcome.type === "reload") {
						if (!outcome.retainSession) session = null;
						await loadAfter();
					} else if (!outcome.retainSession) session = null;
				} catch (err) {
					if (OrchestratorSupersededError.is(err) || writer.isSuperseded || turboStartFailure || RunAheadStopError.is(err) || RunAheadStopError.is(writer.stopCause) || runAheadFailure !== void 0) throw err;
					if (isRetryableWorldError(err) || isQueueSendFailure(err)) {
						runLogger.warn("Transient world error during replay; redelivering via queue instead of failing the run", {
							errorName: err instanceof Error ? err.name : "UnknownError",
							errorMessage: err instanceof Error ? err.message : String(err),
							deliveryAttempt: metadata.attempt
						});
						throw err;
					}
					if (ReplayDivergenceError.is(err)) {
						const recovery = recordDivergence(err);
						if (recovery.type === "fail") return await failRun(recovery.error, effectiveWorkflowCode, recovery.divergenceCount, recovery.logFields);
						await settleRunAhead();
						if (runAheadFailure !== void 0) throw runAheadFailure;
						if (runAheadRepair) await repairRunAhead();
						session = null;
						pendingRebase = void 0;
						await fullLoad();
						continue;
					}
					if (replayStart > 0) replayRecoveryReporter.activate();
					return await failRun(err, effectiveWorkflowCode);
				}
			}
		} finally {
			await drainInline();
		}
		/**
		* Writes one suspension's decisions and runs what it
		* runs inline. Returns how the loop continues.
		*/
		async function handleOrchestratorSuspension(suspension, run, loaded, replayDurationMs, retained) {
			const compression = (run.specVersion ?? 0) >= 5;
			const hasAttributes = suspension.attributeCount > 0;
			const replayedEvents = loaded.events.slice();
			const otherItems = suspension.items.filter((item) => item.type !== "step" && item.type !== "wait");
			const hookAwaitingConflict = suspension.items.some((item) => item.type === "hook" && !item.hasCreatedEvent && item.hasConflictAwaiter === true);
			if (runAheadFailure !== void 0) throw runAheadFailure;
			writer.assertActive();
			const gateRunnable = analyzeLogSteps(replayedEvents).filter((step) => step.runnableInline && !ranInline.has(step.correlationId));
			const gateMayInline = !hookAwaitingConflict && mayStartInlineStep({
				nowMs: Date.now(),
				deadlineMs: inlineDeadlineMs,
				marginMs: inlineMarginMs
			});
			const gateSlots = gateMayInline ? Math.max(0, getMaxInlineSteps() - gateRunnable.length - inFlight.size) : 0;
			const gateNewSteps = suspension.items.flatMap((item) => item.type === "step" && !item.hasCreatedEvent ? [item.correlationId] : []);
			const selfStepIds = /* @__PURE__ */ new Set([
				...selfWrittenStepIds(),
				...gateRunnable.map((step) => step.correlationId),
				...gateNewSteps.slice(0, gateSlots)
			]);
			const schedulesInline = gateMayInline && (gateRunnable.length > 0 || gateSlots > 0 && gateNewSteps.length > 0);
			const waitWindowEndMs = inlineDeadlineMs + getOpenWaitClockSkewMs();
			const observation = observeOutOfBandWriters({
				items: suspension.items,
				observedHookIds: suspension.observedHookIds,
				selfExecutedStepIds: selfStepIds,
				waitDue: openWaits(replayedEvents).some((wait) => wait.resumeAtMs <= waitWindowEndMs) || suspension.items.some((item) => item.type === "wait" && +new Date(item.resumeAt) <= waitWindowEndMs)
			});
			let boundaryRunAhead;
			if (schedulesInline) {
				if (observation.inert) outOfBandBoundaries.inert++;
				else {
					if (observation.observedHookCount > 0) outOfBandBoundaries.observedHook++;
					if (observation.unknownHookCount > 0) outOfBandBoundaries.unknownHook++;
					if (observation.abortSignalHookCount > 0) outOfBandBoundaries.abortSignal++;
					if (observation.externalStepCount > 0) outOfBandBoundaries.externalStep++;
					if (observation.waitDue) outOfBandBoundaries.waitDue++;
				}
				if (runAheadDepth > 0 && observation.inert) {
					runAheadStats.runAhead++;
					boundaryRunAhead = runAheadContextFor({
						observation,
						hookItems: suspension.items.flatMap((item) => item.type === "hook" ? [item] : []),
						observedHookIds: suspension.observedHookIds,
						selfStepIds
					});
				} else if (runAheadDepth > 0) runAheadStats.drained++;
				recordRunAheadSpan();
			}
			if (!observation.inert && (speculationsBySlot.size > 0 || runAheadRepair)) {
				if (await drainRunAhead() === "repair") {
					await repairRunAhead();
					return {
						type: "continue",
						retainSession: false
					};
				}
				flushPending();
				if (log && hasUnconsumedForeignEvent(log.events)) return {
					type: "continue",
					retainSession: true
				};
			}
			let hookResult;
			if (otherItems.length > 0) try {
				hookResult = await handleSuspension({
					suspension: Object.assign(Object.create(Object.getPrototypeOf(suspension)), suspension, {
						items: otherItems,
						steps: otherItems
					}),
					world,
					run,
					span,
					requestId,
					eventLog: loaded,
					replayRecoveryReporter,
					forceClaimVictimWakes,
					writeEvent: (data, params) => writeInBand(data, params)
				});
			} catch (suspensionError) {
				if (OrchestratorSupersededError.is(suspensionError) || !FatalError.is(suspensionError)) throw suspensionError;
				return {
					type: "return",
					result: await failRun(suspensionError, effectiveWorkflowCode)
				};
			}
			if (hookResult && hookResult.hookConflictCorrelationIds.length > 0) {
				const fresh = hookResult.hookConflictCorrelationIds.filter((id) => !continuedHookIds.has(id));
				if (fresh.length > 0) {
					for (const id of fresh) continuedHookIds.add(id);
					return {
						type: "continue",
						retainSession: true
					};
				}
				continuation.exit = "hook-conflict";
				await wakeSelf();
				return {
					type: "return",
					result: void 0
				};
			}
			if (hasAttributes) return {
				type: "reload",
				retainSession: true
			};
			if (hookResult && hookResult.awaitedHookCorrelationIds.length > 0) {
				const fresh = hookResult.awaitedHookCorrelationIds.filter((id) => !continuedHookIds.has(id));
				if (fresh.length > 0) {
					for (const id of fresh) continuedHookIds.add(id);
					return {
						type: "continue",
						retainSession: true
					};
				}
			}
			const logSteps = analyzeLogSteps(replayedEvents);
			const runnableInline = logSteps.filter((step) => step.runnableInline && !ranInline.has(step.correlationId));
			const mayInline = !hookAwaitingConflict && mayStartInlineStep({
				nowMs: Date.now(),
				deadlineMs: inlineDeadlineMs,
				marginMs: inlineMarginMs
			});
			const inlineSlots = mayInline ? Math.max(0, getMaxInlineSteps() - runnableInline.length - inFlight.size) : 0;
			if (turboOptimistic && suspension.items.some((item) => item.type !== "step" && item.type !== "attribute")) turboOptimistic = false;
			let deferAbsorbs = false;
			const plan = await planStepsAndWaits({
				suspension,
				run,
				writer,
				onCommitted: (result) => {
					if (deferAbsorbs) pendingAbsorbs.push(result);
					else absorbWrite(result);
				},
				eventCount: () => slotSnapshot().eventCount,
				encryptionKey: await encryptionKey.value,
				compression,
				creatorMessageId,
				inlineSlots,
				requestId
			});
			const startsAhead = plan.steps.every((step) => mayRunBeforeItsStart(step.stepName));
			const optimisticCreation = turboOptimistic && mayInline && startsAhead && plan.steps.length > 0 && plan.failedCount === 0 && plan.waitCount === 0 && plan.steps.every((step) => step.inline);
			let created;
			let newInline;
			let creationGate;
			if (boundaryRunAhead !== void 0 && mayInline && startsAhead && writer.supportsBatch && plan.steps.length > 0 && plan.failedCount === 0 && plan.waitCount === 0 && plan.steps.every((step) => step.inline) && plan.events.length <= 16 && plan.events.reduce((sum, event) => sum + creationBatchBytes(event), 0) <= 524288 && withinRunAheadDepth(plan.steps.slice(1).map((step) => step.correlationId)) && boundaryRunAhead) {
				const starts = writeCreationAhead(plan.events, boundaryRunAhead);
				created = {
					createdSteps: [],
					failedStepCorrelationIds: /* @__PURE__ */ new Set(),
					createdWaits: [],
					serializationBlockerCount: plan.serializationBlockerCount,
					serializationBlockers: plan.serializationBlockers
				};
				newInline = plan.steps.map((step) => {
					const started = starts.get(step.correlationId);
					return started ? {
						...step,
						started
					} : step;
				});
			} else if (optimisticCreation) {
				deferAbsorbs = true;
				creationGate = plan.commit().then((result) => {
					if (result.createdSteps.length < plan.steps.length) throw new WorkflowWorldError("A step_created of an inline step started ahead of its commit was not committed", { status: 503 });
					return new Map(result.createdSteps.map((step) => [step.correlationId, step]));
				});
				creationGate.catch(() => {});
				const inFlightCreation = creationGate.then(() => {}, () => {});
				creationsInFlight.add(inFlightCreation);
				inFlightCreation.then(() => creationsInFlight.delete(inFlightCreation));
				created = {
					createdSteps: [],
					failedStepCorrelationIds: /* @__PURE__ */ new Set(),
					createdWaits: [],
					serializationBlockerCount: plan.serializationBlockerCount,
					serializationBlockers: plan.serializationBlockers
				};
				newInline = plan.steps;
			} else if (writer.supportsBatch && plan.events.length > 16 && plan.failedCount === 0 && plan.waitCount === 0) {
				const chunks = plan.commitInChunks((batch) => trackInFlightCreation(enqueueStepMessages(run, batch.createdSteps.flatMap((step) => step.inline ? [] : [{
					correlationId: step.correlationId,
					stepName: step.stepName,
					stepCreatedEventId: step.event?.eventId,
					...step.event ? { stepCreatedAt: new Date(step.event.createdAt) } : {},
					input: step.input
				}]))));
				creationBatchesQueuing.add(chunks.queued);
				chunks.queued.then(() => creationBatchesQueuing.delete(chunks.queued));
				created = await chunks.first;
				deferAbsorbs = true;
				newInline = created.createdSteps.filter((step) => step.inline);
				trackInFlightCreation(chunks.rest);
			} else {
				await armWaitsBeforeCreation(plan.events);
				created = await plan.commit();
				newInline = created.createdSteps.filter((step) => step.inline);
			}
			if (created.failedStepCorrelationIds.size > 0) return {
				type: "reload",
				retainSession: false
			};
			const serializationBlockerCount = created.serializationBlockerCount + (hookResult?.serializationBlockerCount ?? 0);
			const retention = getRetentionDecision({
				suspension,
				serializationBlockerCount,
				invocationContinuation: true
			});
			const retain = retention.retain;
			if (!retention.retain) runtimeLogger.debug("Retained VM not kept", {
				workflowRunId: runId,
				workflowVmRetentionReason: retention.reason,
				...serializationBlockerCount > 0 ? serializationBlockerLogMetadata([...created.serializationBlockers, ...hookResult?.serializationBlockers ?? []].slice(0, 5), serializationBlockerCount) : {}
			});
			const reenqueue = stepResends(replayedEvents);
			const toEnqueue = [];
			for (const step of created.createdSteps) {
				if (step.inline) continue;
				toEnqueue.push({
					correlationId: step.correlationId,
					stepName: step.stepName,
					stepCreatedEventId: step.event?.eventId,
					...step.event ? { stepCreatedAt: new Date(step.event.createdAt) } : {},
					input: step.input
				});
			}
			for (const step of logSteps) {
				if (!reenqueue.has(step.correlationId)) continue;
				if (sentStepMessages.has(step.correlationId)) continue;
				noteResent(step.correlationId);
				toEnqueue.push({
					correlationId: step.correlationId,
					stepName: step.stepName,
					resent: true,
					stepCreatedEventId: step.createdEventId,
					...step.createdAt ? { stepCreatedAt: step.createdAt } : {},
					...step.inline || step.starts > 0 ? { stepAttempt: step.starts + 1 } : {}
				});
			}
			const willRunInline = mayInline && (newInline.length > 0 || runnableInline.length > 0);
			let dispatchedTiming;
			if (!willRunInline && toEnqueue.length > 0) {
				dispatchedTiming = resumeTimingForMessage(resumeTracking);
				if (dispatchedTiming) resumeTracking = void 0;
			}
			const inlineToRun = [];
			if (mayInline) {
				for (const step of newInline) {
					const started = startedFromBatch(step.started);
					const gate = creationGate;
					inlineToRun.push({
						correlationId: step.correlationId,
						stepName: step.stepName,
						input: step.input,
						attempt: 1,
						...started ? { started } : {},
						...step.startRefusal ? { startRefusal: step.startRefusal } : {},
						...gate ? { startAfter: observed(gate.then((steps) => {
							const committed = steps.get(step.correlationId);
							if (committed?.startRefusal) throw committed.startRefusal;
							return startedFromBatch(committed?.started);
						})) } : {}
					});
				}
				for (const step of runnableInline) {
					if (step.starts > 0) runtimeLogger.debug("Re-running an open inline step", {
						workflowRunId: runId,
						correlationId: step.correlationId,
						starts: step.starts,
						messageId: metadata.messageId,
						deliveryCount: metadata.deliveryCount,
						attempt: metadata.attempt,
						requestId,
						loopIteration
					});
					const createdEvent = replayedEvents.find((event) => event.eventId === step.createdEventId);
					const loadedInput = createdEvent?.eventType === "step_created" || createdEvent?.eventType === "step_started" ? createdEvent.eventData?.input : void 0;
					inlineToRun.push({
						correlationId: step.correlationId,
						stepName: step.stepName,
						createdEventId: step.createdEventId,
						...loadedInput !== void 0 ? { input: loadedInput } : {},
						attempt: step.starts + 1,
						...step.firstStartedAt ? { firstStartedAt: step.firstStartedAt } : {}
					});
				}
			}
			const dispatching = enqueueStepMessages(run, toEnqueue, void 0, dispatchedTiming);
			if (inlineToRun.length > 0 && toEnqueue.length > 0) trackInFlightCreation(dispatching);
			else await dispatching;
			if (inlineToRun.length > 0) {
				const latencyTracking = computeStepLatencyTracking({
					events: replayedEvents,
					invocationStartedClean: invocationStartedClean === true,
					runCreatedAtMs: runIdCreatedAt(runId) ?? (turbo ? void 0 : +run.createdAt),
					runStartedReceivedAtMs,
					replayMs: replayDurationMs,
					preStepBlockingMs,
					preStepBlockingBeforeAttrMs: void 0,
					suspensionHasWaits: suspension.waitCount > 0,
					suspensionCreatedHooks: suspension.hookCount > 0,
					turbo,
					retained
				});
				preStepBlockingMs += hookResult?.hookCreationMs ?? 0;
				const ran = await runInlineSteps(run, inlineToRun, latencyTracking, boundaryRunAhead);
				return ran.type === "continue" ? {
					type: "continue",
					retainSession: retain
				} : ran;
			}
			if (inFlight.size > 0 || settledInline.length > 0) {
				const progressed = await awaitInlineProgress(run);
				return progressed.type === "continue" ? {
					type: "continue",
					retainSession: retain
				} : progressed;
			}
			while (creationsInFlight.size > 0) await Promise.allSettled([...creationsInFlight]);
			if (trailingCreationFailure !== void 0) throw trailingCreationFailure;
			flushPending();
			const wroteSomething = created.createdSteps.length > 0 || created.createdWaits.length > 0 || hookResult !== void 0 && otherItems.length > 0;
			if (speculationsBySlot.size > 0 || runAheadRepair) {
				if (await drainRunAhead() === "repair") {
					await repairRunAhead();
					return {
						type: "continue",
						retainSession: false
					};
				}
				flushPending();
			}
			if (wroteSomething) await loadAfter();
			assert(log, "The event log is loaded on suspend");
			if (log.events.some((event) => {
				const slot = eventIdToSlot(event.eventId);
				return slot !== null && slot > passConsumedSlot && !ownSlots.has(slot) && event.eventType !== "noop";
			})) return {
				type: "continue",
				retainSession: false
			};
			if (await lingerForExternalWork()) return {
				type: "continue",
				retainSession: retain
			};
			await armNearDueTimers(log.events);
			await armTimers(log.events);
			recordConsumedPosition(world, runId, {
				slot: maxEventSlot(log.events) ?? 0,
				...nextTimerAt(log.events)
			});
			return {
				type: "return",
				result: void 0
			};
		}
		/**
		* Starts inline steps as background work of this
		* delivery, then waits for the next progress.
		*/
		async function runInlineSteps(run, steps, latencyTracking, runAhead) {
			assert(log, "The event log is loaded for inline steps");
			const optimistic = turboOptimistic || runAhead !== void 0;
			ensureLiveFeed();
			const tracking = resumeTracking;
			resumeTracking = void 0;
			const stepEncryptionKey = await encryptionKey.value;
			let first = true;
			for (const step of steps) {
				if (ranInline.has(step.correlationId)) continue;
				ranInline.add(step.correlationId);
				const isFirst = first;
				first = false;
				const tracked = (async () => {
					const input = step.input ?? await readStepInput(step.createdEventId);
					return runStepSingleFlight(runId, step.correlationId, () => executeStep({
						world,
						createEvent: async (data, params) => {
							if (data.eventType === "step_retrying") retriedInBackground.set(step.correlationId, data.eventData.attempt ?? step.attempt);
							if (data.eventType === "step_completed" || data.eventType === "step_failed" || data.eventType === "step_retrying") while (creationBatchesQueuing.size > 0) await Promise.all([...creationBatchesQueuing]);
							if (runAhead && (data.eventType === "step_completed" || data.eventType === "step_failed")) {
								if (!withinRunAheadDepth([step.correlationId])) {
									runAheadStats.depthCap++;
									recordRunAheadSpan();
									while (!withinRunAheadDepth([step.correlationId]) && !runAheadRepair && runAheadFailure === void 0 && !writer.isStopped && speculationsBySlot.size > 0) await Promise.race([...speculationsBySlot.values()].map((s) => s.settled));
								}
								if (withinRunAheadDepth([step.correlationId])) return writeOutcomeAhead(data, params, runAhead);
							}
							const result = await writer.create(withRetryCreator(data, creatorMessageId), {
								...params,
								...slotSnapshot(),
								resolveData: "skip-step-inputs"
							});
							pendingAbsorbs.push(result);
							return result;
						},
						workflowRunId: runId,
						workflowDeploymentId: run.deploymentId,
						workflowName,
						workflowStartedAt,
						rootRunId: rootRunIdFrom(run.attributes, runId),
						requestId,
						stepId: step.correlationId,
						stepName: step.stepName,
						encryptionKey: stepEncryptionKey,
						runSpecVersion: run.specVersion,
						attempt: step.attempt,
						...step.firstStartedAt ? { firstStartedAt: step.firstStartedAt } : {},
						input,
						...step.started ? { started: step.started } : {},
						...step.startRefusal ? { startRefusal: step.startRefusal } : {},
						forceOptimisticStart: optimistic && step.attempt === 1,
						...runReadyBarrier ? { runReadyBarrier } : {},
						...step.startAfter ? { startAfter: step.startAfter } : {},
						beforeBody: () => writer.assertActive(),
						retryOutlivesMessage: (retryAtMs) => retryOutlivesMessage({
							messageCreatedAt: /* @__PURE__ */ new Date(),
							retentionSeconds: stepMessageRetentionSeconds(getStepFunction(step.stepName)?.maxRetries ?? 3),
							retryAtMs
						}),
						...tracking ? { resumeTracking: tracking } : {},
						...isFirst && latencyTracking ? { latencyTracking } : {}
					}), "debug");
				})().then((value) => {
					settledInline.push({
						spec: step,
						outcome: {
							status: "fulfilled",
							value
						}
					});
				}, (reason) => {
					settledInline.push({
						spec: step,
						outcome: {
							status: "rejected",
							reason
						}
					});
				});
				inFlight.set(step.correlationId, tracked.finally(() => {
					inFlight.delete(step.correlationId);
					notifyProgress();
				}));
			}
			return awaitInlineProgress(run);
		}
		/**
		* Waits for an inline body to settle, a live-feed event
		* or the next due timer, then takes in what settled.
		*/
		async function awaitInlineProgress(run) {
			if (log) await armTimers(log.events);
			replayBudget.pause();
			try {
				while (true) {
					await waitForProgress();
					if (settledInline.length > 0) break;
					if (runAheadFailure !== void 0) break;
					if (pendingFeedEvents.some((e) => !isOwnEvent(e))) break;
					if (log && dueWaits(log.events, Date.now()).length > 0) break;
					if (inFlight.size === 0) break;
				}
				while (creationsInFlight.size > 0) await Promise.allSettled([...creationsInFlight]);
				if (trailingCreationFailure !== void 0) throw trailingCreationFailure;
			} finally {
				replayBudget.resume();
			}
			flushPending();
			if (runAheadFailure !== void 0) throw runAheadFailure;
			const settled = settledInline.splice(0);
			const failures = settled.flatMap((item) => item.outcome.status === "rejected" ? [item.outcome.reason] : []);
			if (failures.length > 0) throw failures.find((reason) => OrchestratorSupersededError.is(reason)) ?? failures[0];
			let reload = false;
			for (const item of settled) {
				const step = item.spec;
				const result = item.outcome.value;
				if (result.type === "gone") {
					forgetConsumedPosition(world, runId);
					return {
						type: "return",
						result: void 0
					};
				}
				if (result.type === "throttled") {
					throttledSeconds = Math.max(throttledSeconds ?? 0, result.timeoutSeconds);
					continue;
				}
				if (result.type === "retry") {
					if (!retriedInBackground.has(step.correlationId)) retriedInBackground.set(step.correlationId, step.attempt);
					await enqueueStepMessages(run, [{
						correlationId: step.correlationId,
						stepName: step.stepName,
						stepAttempt: step.attempt + 1,
						...step.createdEventId ? { stepCreatedEventId: step.createdEventId } : {},
						...step.input ? { input: step.input } : {}
					}], result.timeoutSeconds);
					continue;
				}
				if (result.type === "completed" && result.hasPendingOps) pendingStreamOps = true;
				assert(log, "The event log is loaded after inline steps");
				if (runAheadRepair) reload = true;
				else if (consumeOwnResolvingWrite(log.events, preparedResult(result.result)).type === "reload") reload = true;
			}
			if (throttledSeconds !== void 0) {
				if (inFlight.size > 0) return awaitInlineProgress(run);
				return {
					type: "return",
					result: { timeoutSeconds: throttledSeconds }
				};
			}
			if (pendingStreamOps && inFlight.size === 0) {
				continuation.exit = "pending-stream-ops";
				await wakeSelf();
				return {
					type: "return",
					result: void 0
				};
			}
			return reload ? { type: "reload-full" } : {
				type: "continue",
				retainSession: true
			};
		}
		/**
		* Reads a step's input from its creation: its
		* `step_created`, or the first `step_started` of a step
		* created inline.
		*/
		async function readStepInput(createdEventId) {
			if (createdEventId === void 0) throw new WorkflowRuntimeError("An inline step has neither an input nor a creation event");
			const created = await world.events.get(runId, createdEventId, {
				resolveData: "all",
				specVersion: 9
			});
			const input = created.eventType === "step_created" || created.eventType === "step_started" && stepCreationOf(created) !== void 0 ? created.eventData?.input : void 0;
			if (input === void 0) throw new WorkflowRuntimeError(`Event "${createdEventId}" is not a step's creation`);
			return input;
		}
		/**
		* Enqueues background step messages (see
		* `stepDispatchMessage`), in parallel queue batches (see
		* `sendStepDispatchMessages`). The steps count as sent only
		* once every batch went out.
		*/
		async function enqueueStepMessages(run, steps, delaySeconds, hookResumeTiming) {
			if (steps.length === 0) return;
			const traceCarrier = await nextTraceCarrier();
			await sendStepDispatchMessages(world, getWorkflowQueueName(workflowName, namespace), steps, (step, index) => stepDispatchMessage({
				run,
				step,
				traceCarrier,
				delaySeconds,
				...index === 0 && hookResumeTiming ? { hookResumeTiming } : {}
			}));
			for (const step of steps) noteStepMessageSent(step.correlationId);
		}
		/** The open waits of `events` whose timer this delivery may arm. */
		function ownedOpenWaits(events) {
			if (recoveryDelivery) return openWaits(events);
			const timerFor = waitContinuation?.correlationId;
			const ownedChains = ownedWaitChains({
				events,
				messageId: creatorMessageId,
				completedWaits,
				timerFor,
				redelivery: creatorDeliveryCount !== 1
			});
			return openWaits(events).filter((wait) => schedulesWaitTimer({
				wait: wait.event,
				correlationId: wait.correlationId,
				timerFor,
				ownedChains
			}));
		}
		/**
		* Arms the timer of the earliest open wait of each chain this delivery
		* owns, and of the wait a timer delivery is for (`waitTimersToArm`),
		* once per wait: a delivery that waits on inline bodies arms timers
		* early, and its suspend would otherwise send them again. With
		* `'other-chains'`, only the chains of other messages: those this
		* delivery owns because it completed one of their waits.
		*/
		async function armTimers(events, scope = "all") {
			const owned = ownedOpenWaits(events).filter((wait) => scope === "all" || wait.event !== void 0 && waitCreatorMessageId(wait.event) !== creatorMessageId);
			for (const wait of waitTimersToArm(owned, creatorMessageId, waitContinuation?.correlationId)) if (!timedWaits.has(wait.correlationId)) await sendWaitTimer(wait);
		}
		/**
		* Sends, before this delivery commits the `wait_created` events in
		* `creating`, the timer of its own chain's earliest open wait when that
		* is one of them. Otherwise only a later delivery of this message would
		* know the timer is owed (`ownedWaitChains`): a delivery that commits the
		* creation and fails before the send, and whose redelivery the queue
		* coalesces into a delivery of another message, would leave the wait
		* with no timer. Sent first, the timer is out before the creation
		* commits; if the commit then fails, the stray timer finds no wait, or
		* finds the wait the redelivery created and re-arms it, under that
		* wait's key. A wait already due gets none: whichever delivery comes
		* next completes it, and arms the next timer of its chain before that
		* completion commits (`chainTimersBeforeCompletion`).
		*/
		async function armWaitsBeforeCreation(creating) {
			const now = Date.now();
			const created = creating.flatMap((request) => {
				if (request.eventType !== "wait_created" || !request.correlationId) return [];
				const resumeAtMs = +new Date(request.eventData.resumeAt);
				return resumeAtMs > now ? [{
					correlationId: request.correlationId,
					resumeAtMs
				}] : [];
			});
			if (created.length === 0) return;
			const ownChain = openWaits(knownEvents()).filter((wait) => waitCreatorMessageId(wait.event) === creatorMessageId);
			for (const wait of waitTimersToArm([...ownChain, ...created], creatorMessageId, void 0)) {
				if ("event" in wait) continue;
				if (!timedWaits.has(wait.correlationId)) await sendWaitTimer(wait);
			}
		}
		/**
		* The loaded log, plus the `wait_created` events this delivery committed
		* that it has not absorbed yet.
		*/
		function knownEvents() {
			return [...log?.events ?? [], ...[...ownOpenWaits.values()].filter((wait) => !log?.events.some((event) => event.eventId === wait.eventId))];
		}
		/**
		* Arms, before a handoff, the timer of each chain of this delivery's
		* message whose earliest open wait this delivery created and sent no
		* timer for. A World may continue a handed-off run on a new message
		* (one close to its expiry), and that message's deliveries do not own
		* this message's chain, so the delivery that created the wait is the
		* last one that knows its timer is owed. A wait an earlier delivery of
		* the message created got its timer from that delivery, so nothing is
		* sent twice.
		*/
		async function armCreatedWaitTimers() {
			if (ownOpenWaits.size === 0) return;
			const events = [...log?.events ?? [], ...[...ownOpenWaits.values()].filter((wait) => !log?.events.some((event) => event.eventId === wait.eventId))];
			const ownChain = openWaits(events).filter((wait) => (waitCreatorMessageId(wait.event) ?? creatorMessageId) === creatorMessageId);
			for (const wait of waitTimersToArm(ownChain, creatorMessageId, void 0)) if (ownOpenWaits.has(wait.correlationId) && !timedWaits.has(wait.correlationId)) await sendWaitTimer(wait);
		}
		/**
		* Arms the timer of every open wait due within the near-due window
		* (`getNearDueWaitWindowSeconds`), whatever chain it is in, once per
		* wait, on a delivery that may hold a timer the queue coalesced into it
		* a little before its wait was due (`mayHoldCoalescedTimer`). Each
		* re-arm carries `nearDueTimerIdempotencyKey`, so the re-arms of one
		* wait from deliveries within the same second are one message.
		*/
		async function armNearDueTimers(events) {
			if (!mayHoldCoalescedTimer) return;
			const horizonMs = Date.now() + getNearDueWaitWindowSeconds() * 1e3;
			for (const wait of openWaits(events)) {
				if (wait.resumeAtMs > horizonMs) continue;
				if (!timedWaits.has(wait.correlationId)) await sendWaitTimer(wait, { nearDue: true });
			}
		}
		/** Sends the timer message of one wait (see `waitTimerMessage`). */
		async function sendWaitTimer(wait, options = {}) {
			timedWaits.add(wait.correlationId);
			const now = Date.now();
			const attempt = waitContinuation?.correlationId === wait.correlationId ? waitContinuation.attempt + 1 : 0;
			const timer = waitTimerMessage({
				correlationId: wait.correlationId,
				resumeAtMs: wait.resumeAtMs,
				seconds: Math.max(0, Math.ceil((wait.resumeAtMs - now) / 1e3)),
				nowMs: now,
				attempt
			});
			try {
				const send = (idempotencyKey) => wakeSelf({ waitContinuation: timer.waitContinuation }, timer.delaySeconds, idempotencyKey);
				if (options.nearDue || rearmsCoalescableTimer({
					mayHoldCoalescedTimer,
					intermediate: timer.waitContinuation.resumeAtMs !== void 0,
					attempt
				})) {
					const key = nearDueTimerIdempotencyKey({
						correlationId: wait.correlationId,
						resumeAtMs: wait.resumeAtMs,
						nowMs: now
					});
					await sendNearDueTimerOnce(key, () => send(key));
				} else await send(timer.idempotencyKey);
			} catch (error) {
				timedWaits.delete(wait.correlationId);
				throw error;
			}
		}
		/**
		* Sends what this delivery's writes owe the queue and it has not sent:
		* the step messages in `unsentStepMessages`, plus, on a delivery that
		* is not its message's first, the ones the re-send rule sends again for
		* a delivery that died before it got them out (see `stepsToReenqueue`);
		* and the timers of the wait chains it owns that have none from it yet
		* (`armTimers`). A step message keeps its idempotency key, so one
		* already sent is deduped.
		*/
		async function sendOwedMessages(run) {
			const owed = new Map(unsentStepMessages);
			if (log) {
				const reenqueue = stepResends(log.events);
				for (const step of analyzeLogSteps(log.events)) {
					const id = step.correlationId;
					if (!reenqueue.has(id) || owed.has(id) || sentStepMessages.has(id)) continue;
					noteResent(id);
					owed.set(id, {
						correlationId: id,
						stepName: step.stepName,
						resent: true,
						stepCreatedEventId: step.createdEventId,
						...step.createdAt ? { stepCreatedAt: step.createdAt } : {},
						...step.inline || step.starts > 0 ? { stepAttempt: step.starts + 1 } : {}
					});
				}
			}
			const now = Date.now();
			const immediate = [];
			for (const { retryAfter, ...step } of owed.values()) {
				const spec = {
					...step,
					stepCreatedEventId: step.stepCreatedEventId ?? ownCreationEventIds.get(step.correlationId) ?? log?.events.find((event) => event.correlationId === step.correlationId && stepCreationOf(event) !== void 0)?.eventId
				};
				const delaySeconds = retryAfter === void 0 ? 0 : Math.max(0, Math.ceil((+retryAfter - now) / 1e3));
				if (delaySeconds > 0) await enqueueStepMessages(run, [spec], delaySeconds);
				else immediate.push(spec);
			}
			await enqueueStepMessages(run, immediate);
			await armTimers([...log?.events ?? [], ...[...ownOpenWaits.values()].filter((wait) => !log?.events.some((event) => event.eventId === wait.eventId))]);
		}
		/**
		* Records a replay divergence. While the recovery budget lasts the
		* delivery replays again from a fresh load (`recover`), and the first
		* natural write of a replay that gets past it reports the count.
		*/
		function recordDivergence(err) {
			const priorDivergenceEventId = divergences.at(-1);
			const isRecoveryReplay = divergences.length > 0;
			divergences.push(err.eventId);
			const divergenceCount = divergences.length;
			const maxRecoveryReplays = getReplayDivergenceMaxRetries();
			const divergenceEventIds = divergences.slice(-(maxRecoveryReplays + 1));
			const logFields = {
				errorCode: RUN_ERROR_CODES.REPLAY_DIVERGENCE,
				divergenceEventId: err.eventId,
				priorDivergenceEventId,
				divergenceEventIds,
				divergenceCount,
				maxRecoveryReplays,
				loopIteration,
				deliveryAttempt: metadata.attempt,
				eventLogLength: log?.events.length,
				eventLogLastEventId: log?.events.at(-1)?.eventId,
				isRecoveryReplay,
				hasHookInput: hookInput !== void 0,
				hasWaitContinuation: waitContinuation !== void 0
			};
			if (divergenceCount <= maxRecoveryReplays) {
				runLogger.warn("Workflow replay diverged; replaying again from a fresh load before declaring the event log corrupted", {
					...logFields,
					errorMessage: err.message
				});
				replayRecoveryReporter = new ReplayRecoveryReporter(divergenceCount);
				return { type: "recover" };
			}
			return {
				type: "fail",
				divergenceCount,
				logFields,
				error: new CorruptedEventLogError(`Workflow replay diverged ${divergenceCount} times after ${maxRecoveryReplays} recovery replays; latest divergent event was ${err.eventId}; divergent event ids: ${divergenceEventIds.join(", ")}. Last divergence: ${err.message}`, { cause: err })
			};
		}
	}
	/** Records `run_failed` for an error the run cannot survive. */
	async function failRun(terminalError, effectiveWorkflowCode, replayDivergenceCount, extraLogFields = {}) {
		if (terminalError instanceof Error) span?.recordException?.(terminalError);
		const normalizedError = await normalizeUnknownError(terminalError);
		const errorName = normalizedError.name || getErrorName(terminalError);
		const errorMessage = normalizedError.message;
		let errorStack = normalizedError.stack || getErrorStack(terminalError);
		if (errorStack) {
			const filename = parseWorkflowName(workflowName)?.moduleSpecifier || workflowName;
			errorStack = remapErrorStack(errorStack, filename, effectiveWorkflowCode);
		}
		const errorCode = classifyRunError(terminalError);
		runtimeLogger.error("Error while running workflow", {
			...extraLogFields,
			workflowRunId: runId,
			errorCode,
			errorName,
			errorMessage,
			errorStack,
			errorCause: formatErrorCauseChain(terminalError) || void 0
		});
		if (types.isNativeError(terminalError) && errorStack) setErrorStack(terminalError, errorStack);
		let failureKey;
		let dehydratedError;
		let failedResult;
		try {
			failureKey = await encryptionKey.value;
			dehydratedError = await dehydrateRunError(terminalError, runId, failureKey, globalThis, (workflowRun?.specVersion ?? 0) >= 5);
			failedResult = await createEvent({
				eventType: "run_failed",
				specVersion: 9,
				eventData: {
					error: dehydratedError,
					errorCode
				}
			}, {
				requestId,
				...replayDivergenceCount !== void 0 ? { replayDivergenceCount } : {}
			});
		} catch (failErr) {
			if (EntityConflictError.is(failErr) || RunExpiredError.is(failErr)) {
				runtimeLogger.info("Tried failing workflow run, but run has already finished.", {
					workflowRunId: runId,
					message: failErr instanceof Error ? failErr.message : String(failErr)
				});
				return;
			}
			if (isWorldContractError(failErr)) {
				runtimeLogger.error("Fatal world contract error while recording workflow failure", {
					workflowRunId: runId,
					errorCode: RUN_ERROR_CODES.WORLD_CONTRACT_ERROR,
					error: failErr instanceof Error ? failErr.message : String(failErr)
				});
				return;
			}
			throw failErr;
		}
		forgetConsumedPosition(world, runId);
		const recordedStatus = failedResult?.run?.status;
		if (recordedStatus !== void 0 && recordedStatus !== "failed") return;
		dispatchRunFailedHooks(runId, workflowName, dehydratedError, failureKey, errorCode);
		span?.setAttributes({
			...WorkflowRunStatus("failed"),
			...WorkflowErrorCode(errorCode),
			...WorkflowErrorName(errorName),
			...WorkflowErrorMessage(errorMessage),
			...ErrorType(errorName)
		});
	}
}
/** The spec 9 orchestrator, for the shared entrypoint. */
const spec9Orchestrator = {
	countsTowardMaxDeliveries: (message) => message.stepId === void 0,
	async writeMaxDeliveriesFailure(world, runId, eventData, requestId) {
		const loaded = await loadWorkflowRunEvents(runId, void 0, { specVersion: 9 });
		const writer = new InBandWriter(world, runId);
		writer.adoptSnapshot(requireLoadSnapshot(runId, loaded));
		try {
			await writer.create({
				eventType: "run_failed",
				specVersion: 9,
				eventData
			}, {
				requestId,
				...slotSnapshotParams(loaded.events)
			});
		} catch (err) {
			if (OrchestratorSupersededError.is(err)) return "superseded";
			throw err;
		}
		return "written";
	},
	runDelivery: runSpec9Delivery
};
export { runSpec9Delivery, spec9Orchestrator };
