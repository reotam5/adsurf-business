import { createRequire as __wkfCreateRequire } from "node:module";
if (typeof require === "undefined") globalThis.require = __wkfCreateRequire(import.meta.url);
import { CorruptedEventLogError, EntityConflictError, FatalError, HookNotFoundError, MaxEventsExceededError, PreconditionFailedError, RUN_ERROR_CODES, ReplayDivergenceError, RunExpiredError, SerializationError, WorkflowRuntimeError, WorkflowWorldError } from "./@ai-sdk/workflow+[2...].mjs";
import { ErrorType, FaasInstance, HookResilientResumeMaterialized, HookResumeSetupSource, HttpRequestMethod, HttpResponseStatusCode, HttpRoute, MessagingDestinationName, MessagingMessageId, MessagingOperationType, MessagingSystem, ReplayPayloadCache, StepDispatchPrologue, WorkflowBackstopWakesArmed, WorkflowDeliveryAttempt, WorkflowDeliveryCount, WorkflowDispatchRepublishSkipped, WorkflowDynamic, WorkflowDynamicSourceHash, WorkflowErrorCode, WorkflowErrorMessage, WorkflowErrorName, WorkflowEventsCount, WorkflowHooksCreated, WorkflowInlineDiscardedOutcomes, WorkflowInlineEarlyAdvances, WorkflowInlineRunningAtTerminal, WorkflowInlineSlotsHeldBack, WorkflowName, WorkflowOperation, WorkflowOwnedRecoverySteps, WorkflowReplayLoadSource, WorkflowRouteEntrypointAgeMs, WorkflowRouteHandlerCached, WorkflowRouteInvocationCount, WorkflowRouteModuleBodyInitMs, WorkflowRouteType, WorkflowRunId, WorkflowRunSpecVersion, WorkflowRunStatus, WorkflowStartedAt, WorkflowStepsCreated, WorkflowStepsFailedSerialization, WorkflowSuspension, WorkflowTraceMode, WorkflowTracePropagated, WorkflowTurbo, WorkflowWaitsCreated, absorbSkippedSlotReport, appendEventLog, bindActiveTraceContext, buildInvocationSpanLinks, buildWorkflowSuspensionMessage, classifyRunError, dehydrateRunError, dehydrateStepArguments, dehydrateStepError, findEventSlotGap, getMaxQueueDeliveries, getNextTraceCarrier, getOpenWaitClockSkewMs, getQueueOverhead, getReplayDivergenceMaxRetries, getSpanKind, getStepFunction, getWorkflowQueueName, getWorkflowTraceMode, getWorld, handleHealthCheckMessage, insertEventByEventId, isRetryableWorldError, isSlotGapCheckEnabled, isTurboEnabled, isUsableTraceCarrier, isWorldContractError, loadWorkflowRunEvents, maxEventSlot, memoizeEncryptionKey, mergeReportedEvents, once, parseHealthCheckPayload, parseWorkflowName, preconditionEventDelta, queueMessage, queueMessages, republishOwedForceClaimVictimWakes, resolveRunEncryptionKey, resolveRunSpec, resolveRunStartHook, rootRunIdFrom, runDispatchContext, runtimeLogger, setWorkflowBasePath, settleEventSlotGap, slotSnapshotParams, stepDispatchIdempotencyKey, trace, withHealthCheck, withTraceContext, withWorkflowBaggage, workflowDisplayName } from "./@ai-sdk/workflow+[3...].mjs";
import { WorkflowInvokePayloadSchema, decodeTime, eventIdToSlot, getQueueTopicPrefix, isLegacySpecVersion, isSealedNoopEvent, isTerminalRunEventType, isTerminalWorkflowRunStatus, resolveQueueNamespace } from "./ulid+workflow__world+zod.mjs";
import { COMPUTE_INSTANCE_ID, ReplayBudget, computeStepLatencyTracking, describeError, dispatchRunCompletedHooks, dispatchRunFailedHooks, formatErrorCauseChain, getErrorName, getErrorStack, getWaitContinuationDispatch, handleReplayBudgetExhausted, maybeWarnApproachingEventLimit, normalizeUnknownError, readDynamicWorkflowMetadata, remapErrorStack, resumeTimingForMessage, resumeTrackingFromMessage, runIdCreatedAt, setErrorStack, unserializableStepInputPlaceholder, useQuickJSVm } from "./@workflow/core+[...].mjs";
import { withRunInputs } from "./workflow__core+zod.mjs";
import { ackRefusedStartHookCandidate, admitsTurboStart, clampMaxEvents, compileDynamicWorkflowBundle, compileWorkflowBundle, getMaxInlineDurationMs, getRetentionDecision, getWorkflowSetupErrorCode, guardDeploymentAffinity, handOffToRunOrchestrator, hasRecordedTerminalRunEvent, isWorldValidationFailure, observeOutOfBandWriters, recordAcceptedStartHookCandidate, recordFatalRunError, replayWorkflow, resolveWorkflowCodeForRun, resumeWorkflow, serializationBlockerLogMetadata, settlePhase, startSuspensionHookWrites } from "./workflow__core2.mjs";
import { ReplayRecoveryReporter } from "./workflow__core3.mjs";
import { SPEC8_EVENT_SPEC_VERSION, executeStep, getInlineOwnershipLeaseSeconds, getMaxInlineSteps, getPreconditionMaxInProcessRestarts, getPreconditionMaxReinvocations, getPreconditionReinvokeDelaySeconds, isBatchTransitionsEnabled, isInlineEarlyAdvanceEnabled, isInlineOwnershipEnabled, runStepSingleFlight } from "./workflow__core4.mjs";
import { types } from "node:util";
import assert from "node:assert/strict";
// ../../node_modules/@workflow/core/dist/runtime/spec8/count-step-started-events.js
const ownerOf = (e) => "eventData" in e && e.eventData && "ownerMessageId" in e.eventData && typeof e.eventData.ownerMessageId === "string" ? e.eventData.ownerMessageId : void 0;
/**
* Number of `step_started` events already recorded for a step, used as the
* authoritative attempt count for the maxRetries ceiling (the only bound for
* steps that time out without writing a `step_failed`).
*
* IMPORTANT: the raw (unscoped) count is NOT a reliable attempt number.
* Concurrent invocations racing on the same pending batch (stale replays,
* wake replays, a step message dispatched by a replay that lost the
* create-claim race, ...) can each write a `step_started` for the same
* logical attempt. Worlds without an atomic start guard (world-local) let
* all of them through. Counting those duplicates as "attempts" made the
* maxRetries ceiling fire on healthy runs and fail them with a false
* "exceeded max retries" (see workflow#3069).
*
* Callers therefore scope the count to the starts their ceiling is actually
* about via `scope`:
* - the inline owned-recovery ceiling counts only THIS message's starts
*   (`ownedBy`): each real (re)delivery of the owning message stamps its
*   `ownerMessageId` on the start it writes, while racing invocations stamp
*   their own IDs (or none), so they no longer inflate the count;
* - the background-step ceiling counts the lifecycle attempt total
*   (`totalAttempts`: bare starts plus the largest single owner's starts),
*   so a step that exhausted part of its budget under inline ownership
*   before transitioning to queued/bare retries still trips the combined
*   ceiling, while racers' one-off stamped duplicates don't accumulate, and
*   throttle/too-early redeliveries (which write no start at all) stay
*   excluded as before.
*/
function countStepStartedEvents(events, stepId, scope) {
	if (!events) return 0;
	let bare = 0;
	const byOwner = /* @__PURE__ */ new Map();
	for (const e of events) {
		if (e.eventType !== "step_started" || e.correlationId !== stepId) continue;
		const owner = ownerOf(e);
		if (owner === void 0) bare++;
		else byOwner.set(owner, (byOwner.get(owner) ?? 0) + 1);
	}
	if (scope === void 0) {
		let total = bare;
		for (const count of byOwner.values()) total += count;
		return total;
	}
	if (scope.type === "ownedBy") return byOwner.get(scope.messageId) ?? 0;
	let maxOwner = 0;
	for (const count of byOwner.values()) if (count > maxOwner) maxOwner = count;
	return bare + maxOwner;
}
// ../../node_modules/@workflow/core/dist/runtime/spec8/inline-steps-in-flight.js
/**
* The inline steps one workflow delivery is executing, across passes of its
* replay loop.
*
* The inline loop runs a batch of steps in parallel. Waiting for the whole
* batch before replaying makes parallel branches advance in lockstep: a branch
* whose step settled cannot start its next step until the slowest sibling
* settles. With early advance (`isInlineEarlyAdvanceEnabled`), the loop
* instead replays as soon as one step settles cleanly, and the steps still
* running stay here, owned by this delivery, until a later pass collects them.
*
* Every tracked step is settled before the delivery acknowledges its message,
* since crash recovery of an inline-owned step depends on the owning message
* being redelivered.
*/
var InlineStepsInFlight = class {
	#entries = /* @__PURE__ */ new Map();
	#ids = /* @__PURE__ */ new Set();
	/**
	* Correlation ids of every tracked step, settled or not, until a settlement
	* round takes it. A replay pass must leave these steps alone: one whose
	* execution settled after the pass loaded its log still reads as pending
	* there, owned by this delivery.
	*/
	get ids() {
		return this.#ids;
	}
	get size() {
		return this.#entries.size;
	}
	/** Tracked steps whose execution has not settled yet. */
	get running() {
		let running = 0;
		for (const entry of this.#entries.values()) if (!entry.outcome) running++;
		return running;
	}
	track(step, execution, startSettled) {
		const entry = {
			step,
			done: execution.then((value) => {
				entry.outcome = {
					status: "fulfilled",
					value
				};
			}, (reason) => {
				entry.outcome = {
					status: "rejected",
					reason
				};
			}),
			startSettled: Promise.race([startSettled, execution]).then(() => {}, () => {})
		};
		this.#entries.set(step.correlationId, entry);
		this.#ids.add(step.correlationId);
	}
	/**
	* Wait until at least one tracked step settled. With `allowEarly`, return
	* early when every settled step passes `isClean` and some step is still
	* running; otherwise wait for every tracked step.
	*
	* Before returning early, waits for every running step's claim to settle,
	* so a step this delivery is executing is durably started before the next
	* pass can create a hook or wait and let a concurrent delivery replay.
	*/
	async settle(allowEarly, isClean) {
		if (this.#entries.size === 0) return {
			early: false,
			settled: []
		};
		if (!allowEarly) return {
			early: false,
			settled: await this.settleAll()
		};
		await Promise.race([...this.#entries.values()].map((e) => e.done));
		if (this.#canAdvanceEarly(isClean)) {
			await Promise.all([...this.#entries.values()].map((e) => e.startSettled));
			if (this.#canAdvanceEarly(isClean)) return {
				early: true,
				settled: this.#take((e) => !!e.outcome)
			};
		}
		return {
			early: false,
			settled: await this.settleAll()
		};
	}
	/** Wait for every tracked step and remove them all from tracking. */
	async settleAll() {
		await Promise.all([...this.#entries.values()].map((e) => e.done));
		return this.#take(() => true);
	}
	#canAdvanceEarly(isClean) {
		let settled = 0;
		for (const entry of this.#entries.values()) {
			if (!entry.outcome) continue;
			if (!isClean(entry.outcome)) return false;
			settled++;
		}
		return settled > 0 && settled < this.#entries.size;
	}
	#take(predicate) {
		const taken = [];
		for (const [id, entry] of this.#entries) {
			if (!predicate(entry) || !entry.outcome) continue;
			taken.push({
				step: entry.step,
				outcome: entry.outcome
			});
			this.#entries.delete(id);
			this.#ids.delete(id);
		}
		return taken;
	}
};
// ../../node_modules/@workflow/core/dist/runtime/spec8/open-hook-wait-state.js
/**
* Whether the run has a hook and/or wait that an out-of-band writer could
* append an event for between an inline step's `step_completed` write and
* the next replay, namely an open hook (a `hook_created` not yet
* `hook_disposed`, which a webhook receiver can resolve with
* `hook_received`) or an open wait (a `wait_created` not yet
* `wait_completed`, which the wait timer can resolve with
* `wait_completed`).
*
* Open waits that can fire during this invocation (see
* {@link hasOpenWaitDueBy}) block inline deltas. Open hooks and such waits
* disable turbo's forced optimistic start. Open hooks additionally suppress operator-enabled optimistic start
* until the `step_started` claim succeeds; open waits leave that explicit,
* idempotency-only opt-in alone.
*
* A wait that lost a `Promise.race` against a hook stays open until its timer
* elapses (there is no event that disposes a wait), which is why the
* deadline matters: without it a `sleep('24h')` timeout branch would hold
* every later step boundary of the run on the slow path.
*
* Step-body `attr_set` writes are NOT a concern: they land before the
* step's terminal write and are therefore already inside the returned
* delta.
*/
function openHookAndWaitState(events) {
	const hooks = /* @__PURE__ */ new Set();
	const waits = /* @__PURE__ */ new Map();
	for (const event of events) switch (event.eventType) {
		case "hook_created":
			hooks.add(event.correlationId);
			break;
		case "hook_disposed":
			hooks.delete(event.correlationId);
			break;
		case "wait_created":
			waits.set(event.correlationId, resumeAtMs(event.eventData?.resumeAt));
			break;
		case "wait_completed": waits.delete(event.correlationId);
	}
	let earliestOpenWaitResumeAtMs;
	for (const at of waits.values()) if (earliestOpenWaitResumeAtMs === void 0 || at < earliestOpenWaitResumeAtMs) earliestOpenWaitResumeAtMs = at;
	return {
		openHook: hooks.size > 0,
		openWait: waits.size > 0,
		earliestOpenWaitResumeAtMs
	};
}
/**
* `resumeAt` is a `Date` once the World has parsed the event, but a log
* assembled from a raw wire payload can still carry it as an ISO string or a
* number. Anything that does not yield a finite timestamp is `-Infinity`,
* the "due now" sentinel documented on
* {@link OpenHookAndWaitState.earliestOpenWaitResumeAtMs}.
*/
function resumeAtMs(resumeAt) {
	let ms;
	if (resumeAt instanceof Date) ms = resumeAt.getTime();
	else if (typeof resumeAt === "number") ms = resumeAt;
	else if (typeof resumeAt === "string") ms = new Date(resumeAt).getTime();
	else return -Infinity;
	return Number.isFinite(ms) ? ms : -Infinity;
}
/**
* Whether an open wait is due at or before `deadlineMs` (epoch ms), so its
* `wait_completed`, or the resume invocation carrying it, could arrive while
* the caller is still exposed. A wait whose deadline is already past, or
* cannot be read, is due. A log with no open wait is not.
*
* The runtime passes the end of the invocation's inline window plus a skew
* allowance; the reasoning is on `OPEN_WAIT_CLOCK_SKEW_MS`.
*/
function hasOpenWaitDueBy(state, deadlineMs) {
	return state.earliestOpenWaitResumeAtMs !== void 0 && state.earliestOpenWaitResumeAtMs <= deadlineMs;
}
// ../../node_modules/@workflow/core/dist/runtime/spec8/step-ownership.js
/**
* Inline step ownership helpers for the pending-step dispatch decision table
* in runtime.ts (workflow#2780). Ownership state itself is derived per-replay
* from the event log by the step consumer in step.ts and surfaced on
* StepInvocationQueueItem; these functions interpret that state at dispatch
* time.
*/
/**
* Whether inline step ownership is active for a pending step: created,
* latest `step_started` carries an owner stamp, and no `step_retrying` has
* been observed (from `step_retrying` on, the step is queue-owned by its
* delayed retry handoff / replay requeue, so ownership is permanently
* lapsed for the correlation ID).
*/
function isStepOwnershipActive(step) {
	return step.hasCreatedEvent === true && step.ownerMessageId !== void 0 && step.sawRetrying !== true;
}
/**
* Seconds left on an owned step's liveness lease, anchored at its latest
* `step_started`. 0 means the lease has expired (or the start timestamp is
* missing, the degraded mode for worlds whose events lack usable
* timestamps), in which case dispatch falls back to the immediate enqueue.
*
* The result is clamped to the configured lease: `lastStartedAt` is the
* server-stamped event `createdAt` while `nowMs` is the local clock, so a
* client running behind the server would otherwise compute a remainder
* LONGER than the lease itself, and with the lease tuned to the 900s cap,
* a `delaySeconds` above the queue's per-message maximum, which SQS-backed
* worlds reject outright (the wake replay's enqueue would throw and ride
* the redelivery loop). The clamp makes skew strictly harmless; remaining
* time can never legitimately exceed the full lease anyway.
*/
function stepLeaseRemainingSeconds(step, nowMs) {
	if (step.lastStartedAt === void 0) return 0;
	const leaseSeconds = getInlineOwnershipLeaseSeconds();
	const remainingMs = step.lastStartedAt + leaseSeconds * 1e3 - nowMs;
	return Math.min(leaseSeconds, Math.max(0, Math.ceil(remainingMs / 1e3)));
}
/**
* Idempotency key for the delayed backstop wake of an inline-owned step.
*
* The key is scoped to the current OWNERSHIP EPOCH (the timestamp of the
* latest `step_started`), not just the correlation ID. Within one epoch,
* every wake replay derives the same key, so fan-out stays capped at one
* pending backstop per step. But when owner recovery re-stamps the step
* (queue redelivery of the owning message → new `step_started` → new
* `lastStartedAt`), the key CHANGES. This is load-bearing for liveness:
* queues dedupe an idempotency key for the lifetime of the original
* message (including while a delivery of it is in flight), so a backstop
* that fires during a refreshed lease and tries to re-arm under a fixed key
* would dedupe against ITSELF and be dropped, leaving no escape hatch if
* the recovered owner later dies without further redeliveries. The epoch
* suffix gives the re-arm a fresh key. Pending backstops are bounded by the
* number of ownership epochs, i.e. the queue's redelivery budget for the
* owning message.
*
* The epoch value comes from the persisted event's `createdAt`, so every
* replayer derives the same key. Callers only build backstops when the
* lease has time remaining, which requires `lastStartedAt` to be set.
*
* The key must also never be the step message's own `idempotencyKey`
* (the bare correlation ID): the owner's retry handoff enqueues the step
* under that key with a short backoff, and a pending backstop sharing it
* would absorb the retry, turning a 1s backoff into a full-lease stall.
*/
function backstopIdempotencyKey(step) {
	return `${step.correlationId}:backstop:${step.lastStartedAt}`;
}
/**
* Whether any of the given pending correlation IDs is inline-owned by
* `messageId` per the raw event log: its LATEST `step_started` carries
* `ownerMessageId === messageId` and no `step_retrying` follows it. Used by
* the background-step fast path, which sees raw events (not the replay's
* queueItems), to decide whether to fall through to the main loop so this
* invocation can recover a step it owns instead of returning and leaving it
* to the delayed backstop.
*/
function hasPendingStepOwnedByMessage(events, pendingCorrelationIds, messageId) {
	const latestOwner = /* @__PURE__ */ new Map();
	const sawRetrying = /* @__PURE__ */ new Set();
	for (const e of events) {
		if (e.correlationId === void 0) continue;
		if (e.eventType === "step_started") {
			const owner = "eventData" in e && e.eventData && "ownerMessageId" in e.eventData && typeof e.eventData.ownerMessageId === "string" ? e.eventData.ownerMessageId : void 0;
			latestOwner.set(e.correlationId, owner);
		} else if (e.eventType === "step_retrying") sawRetrying.add(e.correlationId);
	}
	for (const id of pendingCorrelationIds) if (id !== void 0 && !sawRetrying.has(id) && latestOwner.get(id) === messageId) return true;
	return false;
}
// ../../node_modules/@workflow/core/dist/runtime/spec8/suspension-handler.js
/**
* Handles a workflow suspension by processing all pending operations (hooks, steps, waits).
* Creates events for all operations but does NOT queue step messages; returns the pending
* steps so the caller can decide which to execute inline vs queue to background.
*
* Every write is issued concurrently: hook creations and disposals (in code
* order per token, then abort deliveries), step and wait events (batched where
* the World supports it), and attribute events.
*
* Hooks are not written ahead of the steps created alongside them. A step
* started in the same suspension as a hook can therefore run before that hook
* is registered; a workflow that needs the hook registered first (say, a step
* that hands the token to something that resumes it at once) awaits
* `hook.getConflict()` before calling the step. That awaiter also orders the
* steps this suspension DEFERRED (`lazyInlineSteps`) after the registration,
* because the caller continues the workflow over the `hook_created` before it
* runs them — the ordering costs a queue hop only for the steps that overflow
* the inline cap and were therefore created eagerly here.
*/
async function handleSuspension({ suspension, world, run, span, requestId, eventLog, terminalDrain, runReadyBarrier, replayRecoveryReporter, stepDispatch, ownerMessageId, allowDeferredBatchWork, forceClaimVictimWakes, inFlightStepCorrelationIds }) {
	const runId = run.runId;
	const owedVictimWakes = republishOwedForceClaimVictimWakes(world, runId, eventLog?.events, { alreadyWoken: forceClaimVictimWakes });
	const ensureRunReady = async () => {
		if (runReadyBarrier) try {
			await runReadyBarrier;
		} catch {}
	};
	const reporter = replayRecoveryReporter ?? ReplayRecoveryReporter.inert();
	const createEvent = (data, params) => reporter.withEventCreate(params, (p) => world.events.create(runId, data, p));
	let reportedEvents = 0;
	let eventWrites = 0;
	let deltaAbsorbed = false;
	const createGuarded = async (data, params) => {
		eventWrites++;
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
				deltaAbsorbed = true;
			}
			return result;
		}
		const report = absorbSkippedSlotReport(log.events, result);
		reportedEvents += report.added;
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
	const stepItems = suspension.items.filter((item) => item.type === "step" && !inFlightStepCorrelationIds?.has(item.correlationId));
	const allHookItems = suspension.items.filter((item) => item.type === "hook" && !(terminalDrain && item.isSystem && !item.hasCreatedEvent && !item.abortRequested));
	const waitItems = suspension.items.filter((item) => item.type === "wait");
	const attributeItems = suspension.items.filter((item) => item.type === "attribute");
	const hooksNeedingCreation = allHookItems.filter((item) => !item.hasCreatedEvent);
	const hookItemsPerToken = /* @__PURE__ */ new Map();
	for (const item of allHookItems) {
		if (item.hasCreatedEvent && !item.disposed) continue;
		hookItemsPerToken.set(item.token, (hookItemsPerToken.get(item.token) ?? 0) + 1);
	}
	const hasOtherSuspensionWrites = stepItems.some((item) => !item.hasCreatedEvent) || waitItems.some((item) => !item.hasCreatedEvent) || attributeItems.length > 0 || allHookItems.some((item) => item.disposed || item.abortRequested);
	const concurrentHookIneligibility = !eventLog ? "no_event_log" : (run.specVersion ?? 0) < 6 ? "unsupported_spec" : hasOtherSuspensionWrites ? "other_suspension_writes" : hooksNeedingCreation.some((item) => item.force || hookItemsPerToken.get(item.token) !== 1) ? "dependent_hooks" : void 0;
	const concurrentHooks = concurrentHookIneligibility ? [] : hooksNeedingCreation;
	const hookFrontier = concurrentHooks.length > 1 && eventLog ? maxEventSlot(eventLog.events) : void 0;
	const concurrentHookIds = new Set(hookFrontier === void 0 ? [] : concurrentHooks.map((item) => item.correlationId));
	const hookResults = /* @__PURE__ */ new Map();
	const createConcurrentHook = async (data, params) => {
		eventWrites++;
		const result = await createEvent(data, {
			...params,
			resolveData: "all"
		});
		if (data.correlationId) hookResults.set(data.correlationId, result);
		return result;
	};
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
		hookCreateEvent: (queueItem) => concurrentHookIds.has(queueItem.correlationId) ? createConcurrentHook : void 0,
		eventSpecVersion: SPEC8_EVENT_SPEC_VERSION,
		beforeWrites: ensureRunReady,
		terminalDrain
	});
	const { encryptionKey, compression, dehydrateInput, blockers, hookConflictCorrelationIds, awaitedHookCorrelationIds, hookOp } = hookWrites;
	let hookCreationMs = 0;
	const stepsNeedingCreation = new Set(stepItems.filter((queueItem) => !queueItem.hasCreatedEvent).map((queueItem) => queueItem.correlationId));
	const createdStepCorrelationIds = /* @__PURE__ */ new Set();
	const failedStepCorrelationIds = /* @__PURE__ */ new Set();
	/**
	* A step whose arguments fail to serialize is deterministic: every replay
	* re-derives the same unserializable value, so redelivering the
	* orchestrator message can never succeed. Instead of rejecting the whole
	* suspension (which fails the run from the outside, where no user code can
	* observe it), treat it exactly like a step-body failure: write
	* `step_created` with a placeholder input (every World requires the step
	* entity to exist before a terminal step event, and the real input is
	* precisely what refused to serialize) followed by `step_failed` carrying
	* the SerializationError. The next replay rejects the step's promise with
	* it, so a try/catch around the step call observes the error; uncaught, it
	* propagates out of the workflow body and fails the run as a USER_ERROR,
	* without burning queue redeliveries either way.
	*/
	const finalizeUnserializableStep = async (queueItem, error) => {
		runtimeLogger.warn("Step arguments failed to serialize; failing the step so the workflow can observe the error", {
			workflowRunId: runId,
			correlationId: queueItem.correlationId,
			stepName: queueItem.stepName,
			error: error.message
		});
		await ensureRunReady();
		const placeholderInput = await dehydrateStepArguments(unserializableStepInputPlaceholder(), runId, encryptionKey, suspension.globalThis, false, compression);
		try {
			await createGuarded({
				eventType: "step_created",
				specVersion: SPEC8_EVENT_SPEC_VERSION,
				correlationId: queueItem.correlationId,
				eventData: {
					stepName: queueItem.stepName,
					workflowName: run.workflowName,
					input: placeholderInput
				}
			}, { requestId });
		} catch (createErr) {
			if (EntityConflictError.is(createErr)) runtimeLogger.info("Step already exists, continuing", {
				workflowRunId: runId,
				correlationId: queueItem.correlationId,
				message: createErr.message
			});
			else if (RunExpiredError.is(createErr)) return;
			else throw createErr;
		}
		try {
			await createGuarded({
				eventType: "step_failed",
				specVersion: SPEC8_EVENT_SPEC_VERSION,
				correlationId: queueItem.correlationId,
				eventData: {
					stepName: queueItem.stepName,
					error: await dehydrateStepError(error, runId, encryptionKey, [], suspension.globalThis, compression)
				}
			}, { requestId });
		} catch (failErr) {
			if (EntityConflictError.is(failErr) || RunExpiredError.is(failErr)) runtimeLogger.info("Tried failing step, but step or run has already finished.", {
				workflowRunId: runId,
				correlationId: queueItem.correlationId,
				message: failErr.message
			});
			else throw failErr;
		}
		failedStepCorrelationIds.add(queueItem.correlationId);
		lazyInlineCorrelationIds.delete(queueItem.correlationId);
	};
	const hasHookConflictAwaiter = hooksNeedingCreation.some((item) => item.hasConflictAwaiter === true);
	const inlineCandidates = stepItems.filter((item) => stepsNeedingCreation.has(item.correlationId));
	const inlineSlots = Math.max(0, getMaxInlineSteps() - (inFlightStepCorrelationIds?.size ?? 0));
	const lazyInlineCorrelationIds = new Set(inlineCandidates.slice(0, inlineSlots).map((item) => item.correlationId));
	const inlineSlotsHeldBack = Math.min(inlineCandidates.length, getMaxInlineSteps()) - lazyInlineCorrelationIds.size;
	const lazyInlineByCorrelationId = /* @__PURE__ */ new Map();
	const ops = [];
	if (hookOp) ops.push(hookOp);
	const queuedStepCorrelationIds = /* @__PURE__ */ new Set();
	const batchFanoutEligible = isBatchTransitionsEnabled() && typeof world.events.createBatch === "function" && (run.specVersion ?? 0) >= 6 && attributeItems.length === 0;
	/**
	* The fold's collection, in scheduling order (steps in stepItems order,
	* then waits). Step entries are enqueued by their prep promises (input
	* dehydration runs concurrently, so entries are ordered by `order`, not by
	* completion); the single flush op below awaits every prep, sorts, and
	* commits the whole set through `createBatch`.
	*/
	const batchQueue = [];
	const batchPreps = [];
	const inlinePairFoldEligible = batchFanoutEligible && ownerMessageId !== void 0 && !hasHookConflictAwaiter && (lazyInlineCorrelationIds.size >= 2 || lazyInlineCorrelationIds.size === 1 && hooksNeedingCreation.length > 0);
	const inlineClaims = /* @__PURE__ */ new Map();
	let stepDispatchTraceCarrier;
	const getStepDispatchTraceCarrier = () => {
		stepDispatchTraceCarrier ??= stepDispatch?.getTraceCarrier() ?? Promise.resolve({});
		return stepDispatchTraceCarrier;
	};
	let batchOrderCounter = 0;
	for (const queueItem of stepItems) if (stepsNeedingCreation.has(queueItem.correlationId)) {
		const pairFolded = inlinePairFoldEligible && lazyInlineCorrelationIds.has(queueItem.correlationId);
		const stepOrder = batchOrderCounter;
		batchOrderCounter += pairFolded ? 2 : 1;
		const stepOp = (async () => {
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
				if (!SerializationError.is(err)) throw err;
				if (!stepDispatch) throw err;
				await finalizeUnserializableStep(queueItem, err);
				return;
			}
			if (lazyInlineCorrelationIds.has(queueItem.correlationId)) {
				lazyInlineByCorrelationId.set(queueItem.correlationId, {
					correlationId: queueItem.correlationId,
					stepName: queueItem.stepName,
					dehydratedInput
				});
				if (pairFolded) {
					batchQueue.push({
						order: stepOrder,
						kind: "inline-created",
						correlationId: queueItem.correlationId,
						event: {
							eventType: "step_created",
							specVersion: SPEC8_EVENT_SPEC_VERSION,
							correlationId: queueItem.correlationId,
							eventData: {
								stepName: queueItem.stepName,
								workflowName: run.workflowName,
								input: dehydratedInput
							}
						}
					});
					batchQueue.push({
						order: stepOrder + 1,
						kind: "inline-started",
						correlationId: queueItem.correlationId,
						event: {
							eventType: "step_started",
							specVersion: SPEC8_EVENT_SPEC_VERSION,
							correlationId: queueItem.correlationId,
							eventData: {
								stepName: queueItem.stepName,
								...ownerMessageId !== void 0 ? { ownerMessageId } : {}
							}
						}
					});
				}
				return;
			}
			const stepEvent = {
				eventType: "step_created",
				specVersion: SPEC8_EVENT_SPEC_VERSION,
				correlationId: queueItem.correlationId,
				eventData: {
					stepName: queueItem.stepName,
					workflowName: run.workflowName,
					input: dehydratedInput
				}
			};
			if (batchFanoutEligible) {
				batchQueue.push({
					order: stepOrder,
					kind: "step",
					correlationId: queueItem.correlationId,
					stepName: queueItem.stepName,
					event: stepEvent
				});
				return;
			}
			try {
				await ensureRunReady();
				await createGuarded(stepEvent, { requestId });
				createdStepCorrelationIds.add(queueItem.correlationId);
			} catch (err) {
				if (EntityConflictError.is(err)) runtimeLogger.info("Step already exists, continuing", {
					workflowRunId: runId,
					correlationId: queueItem.correlationId,
					message: err.message
				});
				else throw err;
			}
		})();
		ops.push(stepOp);
		if (batchFanoutEligible) batchPreps.push(stepOp.catch(() => {}));
	}
	for (const queueItem of waitItems) if (!queueItem.hasCreatedEvent) {
		const waitEvent = {
			eventType: "wait_created",
			specVersion: SPEC8_EVENT_SPEC_VERSION,
			correlationId: queueItem.correlationId,
			eventData: { resumeAt: queueItem.resumeAt }
		};
		if (batchFanoutEligible) {
			batchQueue.push({
				order: batchOrderCounter++,
				kind: "wait",
				correlationId: queueItem.correlationId,
				event: waitEvent
			});
			continue;
		}
		ops.push((async () => {
			try {
				await ensureRunReady();
				await createGuarded(waitEvent, { requestId });
			} catch (err) {
				if (EntityConflictError.is(err)) runtimeLogger.info("Wait already exists, continuing", {
					workflowRunId: runId,
					correlationId: queueItem.correlationId,
					message: err.message
				});
				else throw err;
			}
		})());
	}
	let deferredBatchWork;
	if (batchFanoutEligible) ops.push((async () => {
		await Promise.all(batchPreps);
		if (batchQueue.length === 0) return;
		const entries = [...batchQueue].sort((a, b) => a.order - b.order);
		await ensureRunReady();
		const commitSingle = async (entry) => {
			try {
				await createGuarded(entry.event, { requestId });
				if (entry.kind === "step") createdStepCorrelationIds.add(entry.correlationId);
			} catch (err) {
				if (EntityConflictError.is(err)) runtimeLogger.info(entry.kind === "step" ? "Step already exists, continuing" : "Wait already exists, continuing", {
					workflowRunId: runId,
					correlationId: entry.correlationId,
					message: err.message
				});
				else throw err;
			}
		};
		if (entries.length === 1) {
			await commitSingle(entries[0]);
			return;
		}
		const expectedFirstSlot = eventLog ? (maxEventSlot(eventLog.events) ?? 0) + 1 : void 0;
		const chunkEntries = (list) => {
			const out = [];
			let current = [];
			for (let index = 0; index < list.length; index++) {
				const entry = list[index];
				const next = list[index + 1];
				const pairLead = entry.kind === "inline-created" && next?.kind === "inline-started" && next.correlationId === entry.correlationId;
				const take = pairLead ? 2 : 1;
				if (current.length > 0 && current.length + take > 16) {
					out.push(current);
					current = [];
				}
				current.push(entry);
				if (pairLead) {
					current.push(next);
					index++;
				}
			}
			if (current.length > 0) out.push(current);
			return out;
		};
		const isPairRow = (entry) => entry.kind === "inline-created" || entry.kind === "inline-started";
		const pairChunks = chunkEntries(entries.filter((entry) => isPairRow(entry)));
		const plainEntries = entries.filter((entry) => !isPairRow(entry));
		const plainChunks = plainEntries.length === 1 ? [plainEntries] : chunkEntries(plainEntries);
		const singleChunk = plainEntries.length === 1 ? plainChunks[0] : void 0;
		const chunks = [...pairChunks, ...plainChunks];
		const publishEagerSteps = stepDispatch !== void 0;
		if (publishEagerSteps) {
			for (const entry of entries) if (entry.kind === "step") queuedStepCorrelationIds.add(entry.correlationId);
		}
		let committedCount = 0;
		let maxCommittedSlot;
		const commitChunk = async (chunk) => {
			const batchPostSentAtMs = Date.now();
			eventWrites++;
			const { results } = await world.events.createBatch(runId, chunk.map((entry) => ({
				event: entry.event,
				...entry.kind === "inline-started" ? { computeInstanceId: COMPUTE_INSTANCE_ID } : {}
			})), { requestId });
			const claimCompletedAtMs = Date.now();
			for (const [index, item] of results.entries()) {
				const entry = chunk[index];
				if (item.error === void 0) {
					if (entry.kind === "step") createdStepCorrelationIds.add(entry.correlationId);
					else if (entry.kind === "inline-started") {
						const dehydrated = lazyInlineByCorrelationId.get(entry.correlationId);
						if (dehydrated === void 0) throw new WorkflowWorldError(`no dehydrated input for pre-claimed step ${entry.correlationId}`, { status: 500 });
						const now = /* @__PURE__ */ new Date();
						const startedStep = item.step?.startedAt ? {
							...item.step,
							startedAt: item.step.startedAt
						} : {
							runId,
							stepId: entry.correlationId,
							stepName: dehydrated.stepName,
							status: "running",
							attempt: 1,
							createdAt: now,
							updatedAt: now,
							startedAt: now
						};
						inlineClaims.set(entry.correlationId, {
							owned: true,
							step: {
								...startedStep,
								input: dehydrated.dehydratedInput
							},
							batchPostSentAtMs,
							claimCompletedAtMs
						});
					}
					continue;
				}
				if (item.status === 409) {
					if (entry.kind === "inline-created" || entry.kind === "inline-started") {
						inlineClaims.set(entry.correlationId, { owned: false });
						runtimeLogger.info("Inline step pre-claim lost, continuing", {
							workflowRunId: runId,
							correlationId: entry.correlationId,
							message: item.message
						});
						continue;
					}
					runtimeLogger.info(entry.kind === "step" ? "Step already exists, continuing" : "Wait already exists, continuing", {
						workflowRunId: runId,
						correlationId: entry.correlationId,
						message: item.message
					});
					continue;
				}
				throw new WorkflowWorldError(`batched ${entry.event.eventType} for ${entry.correlationId} failed: ${item.error}: ${item.message}`, { status: item.status });
			}
			const chunkMaxSlot = maxEventSlot(results.flatMap((item) => item.error === void 0 && item.event ? [item.event] : []));
			committedCount += results.filter((item) => item.error === void 0).length;
			if (chunkMaxSlot !== void 0 && (maxCommittedSlot === void 0 || chunkMaxSlot > maxCommittedSlot)) maxCommittedSlot = chunkMaxSlot;
		};
		const publishChunkSteps = async (chunk) => {
			if (!publishEagerSteps) return;
			const stepEntries = chunk.filter((entry) => entry.kind === "step");
			if (stepEntries.length === 0) return;
			const traceCarrier = await getStepDispatchTraceCarrier();
			await queueMessages(world, stepDispatch.queueName, stepEntries.map((entry) => ({
				message: {
					runId,
					stepId: entry.correlationId,
					stepName: entry.stepName,
					traceCarrier,
					requestedAt: /* @__PURE__ */ new Date(),
					runContext: runDispatchContext(run)
				},
				opts: { idempotencyKey: stepDispatchIdempotencyKey(entry.correlationId, entry.stepName) }
			})));
		};
		const commits = chunks.map((chunk) => chunk === singleChunk ? commitSingle(chunk[0]) : commitChunk(chunk));
		const publishes = chunks.map(async (chunk, index) => {
			await commits[index];
			await publishChunkSteps(chunk);
		});
		const trailing = (async () => {
			const settled = await Promise.allSettled([...commits, ...publishes]);
			if (expectedFirstSlot !== void 0 && maxCommittedSlot !== void 0) {
				const interleaved = maxCommittedSlot - expectedFirstSlot + 1 - committedCount;
				if (interleaved > 0) runtimeLogger.debug("Batched fan-out committed above snapshot", {
					workflowRunId: runId,
					expectedFirstSlot,
					maxCommittedSlot,
					committedCount,
					interleaved
				});
			}
			const failure = settled.find((outcome) => outcome.status === "rejected");
			if (failure) throw failure.reason;
		})();
		const pairCommits = chunks.flatMap((chunk, index) => chunk.some((entry) => entry.kind === "inline-started") ? [commits[index]] : []);
		if (allowDeferredBatchWork) {
			trailing.catch(() => {});
			deferredBatchWork = trailing;
			if (pairCommits.length > 0) try {
				await Promise.all(pairCommits);
			} catch (err) {
				await trailing.catch(() => {});
				throw err;
			}
		} else await trailing;
	})());
	for (const queueItem of attributeItems) ops.push((async () => {
		try {
			await ensureRunReady();
			await createGuarded({
				eventType: "attr_set",
				specVersion: SPEC8_EVENT_SPEC_VERSION,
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
	const reconcileConcurrentHooks = () => {
		if (concurrentHookIneligibility) return concurrentHookIneligibility;
		if (!eventLog || hookFrontier === void 0) return "missing_frontier";
		if (hookResults.size !== concurrentHookIds.size) return "missing_response";
		if (eventWrites !== hookResults.size) return "other_suspension_writes";
		if (maxEventSlot(eventLog.events) !== hookFrontier) return "prefix_changed";
		if (findEventSlotGap(eventLog.events) !== void 0) return "prefix_gap";
		const committed = [];
		for (const item of concurrentHooks) {
			const result = hookResults.get(item.correlationId);
			const event = result.event;
			if (!event) return "missing_event";
			if (result.hasMore === true) return "incomplete_response";
			if (event.runId !== runId || event.correlationId !== item.correlationId || event.eventType !== "hook_created" && event.eventType !== "hook_conflict" || event.eventData.token !== item.token) return "event_mismatch";
			if (event.eventType === "hook_created" && (event.eventData.metadata !== void 0 && !(event.eventData.metadata instanceof Uint8Array) || item.metadata !== void 0 && event.eventData.metadata === void 0)) return "unresolved_metadata";
			const slot = eventIdToSlot(event.eventId);
			if (slot === null) return "non_slot_event";
			committed.push({
				event,
				slot,
				cursor: result.eventCursor
			});
		}
		committed.sort((a, b) => a.slot - b.slot);
		if (!committed.every(({ slot }, index) => slot === hookFrontier + index + 1)) return "nonconsecutive_slots";
		const last = committed.at(-1);
		if (!last?.cursor) return "missing_event_cursor";
		eventLog.events.push(...committed.map(({ event }) => event));
		eventLog.cursor = last.cursor;
	};
	let concurrentHooksCarriedForward = false;
	if (hooksNeedingCreation.length > 1) {
		const fallbackReason = reconcileConcurrentHooks();
		concurrentHooksCarriedForward = fallbackReason === void 0;
		span?.setAttributes({
			"workflow.concurrent_hooks.count": hooksNeedingCreation.length,
			"workflow.concurrent_hooks.carried_forward": concurrentHooksCarriedForward,
			"workflow.concurrent_hooks.fallback_reason": fallbackReason ?? "none"
		});
		runtimeLogger.debug("Reconciled concurrent hook registrations", {
			workflowRunId: runId,
			hookCount: hooksNeedingCreation.length,
			carriedForward: concurrentHooksCarriedForward,
			...fallbackReason ? { fallbackReason } : {}
		});
	}
	const hookGroupsWindow = hookWrites.hookGroupsWindow();
	if (hookGroupsWindow?.endMs !== void 0) {
		const blockedFromMs = Math.max(hookGroupsWindow.startMs, await nonHookOpsSettled);
		hookCreationMs += Math.max(0, hookGroupsWindow.endMs - blockedFromMs);
	}
	const lazyInlineSteps = [];
	for (const correlationId of lazyInlineCorrelationIds) {
		const lazyStep = lazyInlineByCorrelationId.get(correlationId);
		if (lazyStep) lazyInlineSteps.push(lazyStep);
	}
	const now = Date.now();
	let soonestWait;
	for (const queueItem of waitItems) {
		const resumeAtMs = queueItem.resumeAt.getTime();
		const delayMs = Math.max(1e3, resumeAtMs - now);
		const timeoutSeconds = Math.ceil(delayMs / 1e3);
		if (!soonestWait || timeoutSeconds < soonestWait.seconds) soonestWait = {
			seconds: timeoutSeconds,
			correlationId: queueItem.correlationId,
			resumeAtMs
		};
	}
	span?.setAttributes({
		...WorkflowRunStatus("workflow_suspended"),
		...WorkflowStepsCreated(stepItems.length),
		...WorkflowHooksCreated(hooksNeedingCreation.length),
		...WorkflowWaitsCreated(waitItems.length),
		...failedStepCorrelationIds.size > 0 ? WorkflowStepsFailedSerialization(failedStepCorrelationIds.size) : {}
	});
	return {
		pendingSteps: stepItems,
		createdStepCorrelationIds,
		failedStepCorrelationIds,
		queuedStepCorrelationIds,
		inlineSlotsHeldBack,
		lazyInlineSteps,
		inlineClaims,
		deferredBatchWork,
		waitTimeout: hookConflictCorrelationIds.length > 0 ? void 0 : soonestWait,
		hasHookConflict: hookConflictCorrelationIds.length > 0,
		hookConflictCorrelationIds,
		hasAwaitedHookCreation: awaitedHookCorrelationIds.length > 0,
		awaitedHookCorrelationIds,
		eventLogCarriedForward: deltaAbsorbed && eventWrites === 1 || concurrentHooksCarriedForward,
		hasAttributeEvents: attributeItems.length > 0,
		hasHookEvents: hooksNeedingCreation.length > 0,
		hookCreationMs,
		serializationBlockerCount: blockers.count,
		serializationBlockers: blockers.sample,
		reportedEventCount: reportedEvents
	};
}
/**
* The end-of-run drain of the spec 8 orchestrator (see `PendingQueueDrain`):
* the queued items are written like any suspension's. In turbo the writes
* wait on `runReadyBarrier`, the backgrounded `run_started`, so they never
* reach the World before the run exists; a rejected barrier only orders them
* (the write itself surfaces a run that does not exist).
*/
function pendingQueueDrain(world, runReadyBarrier, inFlightStepCorrelationIds) {
	return async (suspension, run) => {
		await handleSuspension({
			suspension,
			world,
			run,
			runReadyBarrier,
			terminalDrain: true,
			inFlightStepCorrelationIds
		});
	};
}
// ../../node_modules/@workflow/core/dist/runtime/spec8/delivery.js
/**
* The spec 8 (and below) delivery: several orchestrator invocations of a run
* may write at once, steps keep entities, and the World's precondition guard
* keeps their writes consistent. See `../delivery.ts`.
*/
/** How many of `ids` are absent from `present`. */
function countMissingIds(ids, present) {
	let missing = 0;
	for (const id of ids) if (!present.has(id)) missing++;
	return missing;
}
function nextEventLogLoad(log) {
	if (log.cursor === null) return { type: "loadAll" };
	return {
		type: "loadAfter",
		events: log.events,
		cursor: log.cursor
	};
}
/**
* An inline step outcome after which the workflow may replay while its
* batch siblings keep running. Outcomes that need the batch's own handling
* (a retry, a throttled claim, unflushed ops, a run that is gone, or a
* rejection) wait for the whole batch, as without early advance.
*/
/** The delayed retries the `retry` outcomes among `settled` ask for. */
function inlineRetries(settled) {
	return settled.flatMap(({ step, outcome }) => outcome.status === "fulfilled" && outcome.value.type === "retry" ? [{
		step,
		delaySeconds: outcome.value.timeoutSeconds
	}] : []);
}
/**
* The rejection a settlement round rethrows: a stale (412) claim when there
* is one, since only that is recovered in-process, otherwise the first.
*/
function roundRejection(outcomes) {
	const rejected = outcomes.filter((outcome) => outcome.status === "rejected");
	return rejected.find((outcome) => PreconditionFailedError.is(outcome.reason)) ?? rejected[0];
}
function isEarlyAdvanceOutcome(outcome) {
	if (outcome.status !== "fulfilled") return false;
	const result = outcome.value;
	return result.type === "completed" && !result.hasPendingOps || result.type === "failed" || result.type === "skipped";
}
/** Runs one delivery of a spec 8 (or older) run's queue message. */
async function runSpec8Delivery(delivery) {
	const inlineStepsInFlight = new InlineStepsInFlight();
	try {
		return await runDelivery(delivery, inlineStepsInFlight);
	} finally {
		await inlineStepsInFlight.settleAll();
	}
}
async function runDelivery(delivery, inlineStepsInFlight) {
	const { workflowCode, namespace, metadata, activity, world, span, runLogger, workflowName, requestId, nextTraceCarrier, replayBudget, prefetchedRun, runSpecVersion } = delivery;
	let { resumeTracking } = delivery;
	const { runId, stepId: incomingStepId, stepName: incomingStepName, replayDivergence, preconditionReinvocations, deploymentMismatchRetryCount, runInput, hookInput, runContext, hookResumeTiming, waitContinuation } = delivery.message;
	const invocationStartTime = Date.now();
	const noInlineReplayAfterMs = await getMaxInlineDurationMs(world, invocationStartTime);
	const openWaitDueDeadlineMs = invocationStartTime + noInlineReplayAfterMs + getOpenWaitClockSkewMs();
	let eventLogFromInlineDelta = false;
	const outOfBandBoundaries = {
		inert: 0,
		observedHook: 0,
		unknownHook: 0,
		abortSignal: 0,
		externalStep: 0,
		waitDue: 0
	};
	let loopIteration = 0;
	const forceClaimVictimWakes = /* @__PURE__ */ new Set();
	const replayRecoveryReporter = replayDivergence ? new ReplayRecoveryReporter(replayDivergence.count) : ReplayRecoveryReporter.inert();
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
	const createEvent = async (data, params) => {
		const sinceCursor = deltaRequestCursor(data, params);
		const withSnapshot = {
			...slotSnapshot(),
			resolveData: "skip-step-inputs",
			...params
		};
		const result = await replayRecoveryReporter.withEventCreate(sinceCursor === void 0 ? withSnapshot : {
			...withSnapshot,
			sinceCursor
		}, (p) => world.events.create(runId, data, p));
		if (sinceCursor !== void 0) absorbCreateDelta(sinceCursor, result);
		return result;
	};
	const traceReplayLoad = (source, load) => trace("workflow.replay.load", async (loadSpan) => {
		let eventsCount = 0;
		loadSpan?.setAttributes({
			...WorkflowRunId(runId),
			...WorkflowReplayLoadSource(source)
		});
		try {
			const result = await load((event) => {
				eventsCount++;
				prepareReplayEvent(event);
			});
			eventsCount = result.events?.length ?? eventsCount;
			return result;
		} finally {
			loadSpan?.setAttributes(WorkflowEventsCount(eventsCount));
		}
	});
	/**
	* The slot snapshot for a write issued from this loop: how
	* much of the run's log the decision behind it was made
	* against.
	*
	* Every write goes through here, including the ones that ask
	* for an inline delta. The two answer different questions and
	* a World is free to serve both: the cursor says where to
	* start listing from, the slot says which events this writer
	* had already decided without. Worlds that treat the delta as
	* the better answer ignore the slot.
	*
	* Taken from whatever is loaded, including the stale
	* `loadAfter` state. Understating is safe: the World reports
	* back a wider span than strictly needed, and
	* `mergeReportedEvents` drops what the log already holds.
	* Overstating is not, so there is no guessing when nothing is
	* loaded at all.
	*/
	const slotSnapshot = () => eventLog.type === "loadAll" ? {} : slotSnapshotParams(eventLog.events);
	/**
	* The cursor to ask for an inline delta against, or
	* undefined to not ask.
	*
	* Turbo is excluded on purpose: it exists to make the first
	* invocation's writes as cheap as possible, and it has no
	* loaded log to extend. Run-terminal writes are excluded
	* because nothing reads the log afterwards, so the delta
	* would be work the World does for no one. A caller that
	* set its own `sinceCursor` (or asked for the `run_started`
	* / `hook_received` preload, which owns the same response
	* fields) keeps what it asked for.
	*/
	const deltaRequestCursor = (data, params) => {
		if (turbo || eventLog.type !== "ready" || params?.sinceCursor !== void 0 || params?.preloadEvents === true || isTerminalRunEventType(data.eventType)) return;
		return eventLog.cursor ?? void 0;
	};
	/**
	* Fold an inline delta returned by `events.create` into the
	* in-memory event log.
	*
	* The delta is what `events.list({ cursor: sentCursor })`
	* would have returned right after the write, so it carries
	* back both our own event and anything another writer
	* appended in band. Absorbing it here means the next reader
	* already has the log and the loop's incremental
	* `events.list` finds nothing left to fetch.
	*
	* Deliberately not `absorbSkippedSlotReport`, even though the
	* `hasMore` half of the two policies coincides. A delta
	* extends the tail and carries a cursor that has to move with
	* it, so it appends without re-sorting and needs the cursor
	* guard below; a skipped-slot report is a window strictly
	* below the write, carries no cursor, and has to be sorted
	* back into place. Sharing an implementation would mean one
	* of them doing the other's work.
	*
	* Declining is always safe (an unabsorbed delta is a delta
	* the next `events.list` returns), so the guards are free to
	* be strict:
	*
	* - `hasMore` means the World truncated the page. Taking it
	*   while advancing the cursor to the page end would be
	*   fine, but taking it and NOT advancing would duplicate,
	*   and the truncated case is rare enough not to special-case.
	* - The cursor must be exactly where it was when the request
	*   went out. Concurrent writes each diff against the cursor
	*   they saw, and `appendUniqueEvents` deliberately does not
	*   re-sort, so absorbing a second delta computed from an
	*   older cursor could append events behind ones already
	*   taken. First response back wins; the rest are dropped.
	*/
	const absorbCreateDelta = (sentCursor, result) => {
		if (eventLog.type !== "ready" || eventLog.cursor !== sentCursor || result.events === void 0 || result.hasMore === true) return;
		appendEventLog(eventLog, {
			events: result.events,
			cursor: result.cursor
		});
	};
	let eventLog = { type: "loadAll" };
	let workflowRun;
	let maxEventsLimit;
	let workflowStartedAt = -1;
	let invocationStartedClean;
	let runStartedReceivedAtMs;
	let preStepBlockingMs = 0;
	let preStepBlockingBeforeAttrMs;
	const turbo = isTurboEnabled() && runInput !== void 0 && admitsTurboStart(runInput) && metadata.attempt === 1 && incomingStepId === void 0 && !replayDivergence;
	span?.setAttributes(WorkflowTurbo(turbo));
	let runReadyBarrier;
	const awaitRunReady = async () => {
		if (runReadyBarrier) try {
			await runReadyBarrier;
		} catch {}
	};
	const recordWorkflowSetupFailure = async (err) => {
		const errorCode = getWorkflowSetupErrorCode(err);
		if (!errorCode) return false;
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
	const inFlightOwnedSteps = /* @__PURE__ */ new Set();
	const assertNoInFlightOwnedSteps = (ackPath) => {
		if (inFlightOwnedSteps.size > 0) runtimeLogger.error("Invariant violation: acking the workflow message while owned inline steps are still executing — crash recovery for these steps is broken", {
			workflowRunId: runId,
			ackPath,
			stepIds: [...inFlightOwnedSteps]
		});
	};
	/**
	* Publish the delayed retry message of each inline step that returned
	* `retry`, keyed on its dispatch key.
	*/
	const publishInlineRetries = async (retries) => {
		if (retries.length === 0) return;
		const run = workflowRun;
		assert(run, "Inline steps ran before the run was loaded");
		const retryTraceCarrier = await nextTraceCarrier();
		await Promise.all(retries.map(({ step, delaySeconds }) => queueMessage(world, getWorkflowQueueName(workflowName, namespace), {
			runId,
			stepId: step.correlationId,
			stepName: step.stepName,
			traceCarrier: retryTraceCarrier,
			requestedAt: /* @__PURE__ */ new Date(),
			runContext: runDispatchContext(run)
		}, {
			delaySeconds,
			idempotencyKey: stepDispatchIdempotencyKey(step.correlationId, step.stepName)
		})));
	};
	const replayMessage = async () => ({
		runId,
		traceCarrier: await nextTraceCarrier(),
		requestedAt: /* @__PURE__ */ new Date(),
		runSpecVersion
	});
	const reinvoke = async (delaySeconds, extraPayload) => {
		const settled = await inlineStepsInFlight.settleAll();
		await publishInlineRetries(inlineRetries(settled));
		let continuationDelaySeconds = delaySeconds;
		for (const { outcome } of settled) if (outcome.status === "fulfilled" && outcome.value.type === "throttled") continuationDelaySeconds = Math.max(continuationDelaySeconds, outcome.value.timeoutSeconds);
		assertNoInFlightOwnedSteps("reinvoke");
		if (!turbo) return { timeoutSeconds: continuationDelaySeconds };
		await queueMessage(world, getWorkflowQueueName(workflowName, namespace), {
			...await replayMessage(),
			...extraPayload
		}, continuationDelaySeconds > 0 ? { delaySeconds: continuationDelaySeconds } : void 0);
	};
	let preconditionRestarts = 0;
	/**
	* Event ids the discarded replay held, kept until the next
	* load resolves so a restart can report what its reload
	* actually found. Without this a 412 only ever tells you that
	* a restart happened, which conflates two distinct
	* situations: a log that grew (expected, the fence did its
	* job) and a log that came back identical, which means client
	* and backend disagree about the count for the same set of
	* events and the restart will re-derive the same snapshot and
	* be rejected again.
	*/
	let preconditionRestartBaseline = null;
	/**
	* Report what a stale-snapshot restart's reload found, once
	* the log this replay will actually consume is in hand.
	*
	* `grew` is the expected case and gives 412 volume a
	* denominator. `unchanged` means the reload disagreed with
	* the rejection, so this replay re-derives the same snapshot
	* and is rejected again until the budget is spent. `shrank`
	* should be impossible: every load path only adds to a run's
	* log.
	*/
	const reportPreconditionRestartReload = (events) => {
		const baseline = preconditionRestartBaseline;
		if (!baseline) return;
		preconditionRestartBaseline = null;
		const reloadedIds = new Set(events.map((event) => event.eventId));
		const added = countMissingIds(reloadedIds, baseline.ids);
		const dropped = countMissingIds(baseline.ids, reloadedIds);
		const outcome = dropped > 0 ? "shrank" : added > 0 ? "grew" : "unchanged";
		runtimeLogger.warn("Restarted replay reloaded its event log after a stale-snapshot rejection", {
			workflowRunId: runId,
			outcome,
			added,
			dropped,
			eventsBefore: baseline.ids.size,
			eventsAfter: reloadedIds.size,
			preconditionRestarts: baseline.restart,
			reason: baseline.reason,
			source: baseline.source,
			loopIteration
		});
	};
	/**
	* Recover from a stale-snapshot rejection by restarting the
	* replay inside this invocation, returning false when the
	* per-invocation budget is spent (the caller then falls back
	* to a fresh invocation).
	*
	* A 412 means the log this replay derived its events from was
	* missing an event the backend had already recorded. The
	* rejected write cannot be retried: correlation ids
	* are positional ordinals of one seeded sequence, so a replay
	* over the corrected log mints a different id for the same
	* logical event, and re-posting this one would persist an
	* event no correct replay ever produces. The whole replay has
	* to be re-derived, which the loop does by discarding its
	* cached log, since `runWorkflow` then builds a fresh VM,
	* seed and correlation-id sequence from the reloaded events.
	*/
	const restartReplayInProcess = (reason, error, { allowDelta = true } = {}) => {
		if (preconditionRestarts >= getPreconditionMaxInProcessRestarts()) return false;
		preconditionRestarts++;
		retainedSession = null;
		const delta = allowDelta && preconditionRestarts === 1 ? preconditionEventDelta(error, runId) : null;
		const usedDelta = delta !== null && eventLog.type !== "loadAll";
		preconditionRestartBaseline = eventLog.type !== "loadAll" ? {
			ids: new Set(eventLog.events.map((event) => event.eventId)),
			restart: preconditionRestarts,
			reason,
			source: usedDelta ? "inline-delta" : "full-reload"
		} : null;
		if (delta && eventLog.type !== "loadAll") {
			appendEventLog(eventLog, delta);
			eventLog = {
				...eventLog,
				type: "ready"
			};
		} else {
			eventLog = { type: "loadAll" };
			replayPayloadCache?.resetScan();
		}
		runtimeLogger.warn("Event creation rejected as stale; restarting replay in-process", {
			workflowRunId: runId,
			reason,
			loopIteration,
			preconditionRestarts,
			source: usedDelta ? "inline-delta" : "full-reload"
		});
		span?.setAttributes({ "workflow.precondition_restarts": preconditionRestarts });
		return true;
	};
	/**
	* Escalate a stale-snapshot rejection that survived the
	* in-process restart budget to a fresh invocation, or give up
	* on the run when the per-run budget is also spent.
	*
	* The in-process budget is a closure variable and the queue's
	* delivery count restarts at 1 whenever a new message is
	* enqueued, so a run that is permanently unable to catch up
	* with its own event log would otherwise cycle restarts →
	* re-invoke → restarts with no run-level bound. The chain is
	* therefore counted on the message itself, in the same way
	* replay divergences are, and fails the run once exhausted.
	*
	* The counter only advances on hops that enqueue a new message
	* (see `reinvoke`). A redelivery-based hop keeps the same body
	* and so the same count, but it also keeps advancing
	* `metadata.attempt`, which the max-delivery check at the top
	* of the handler already bounds, and the delay below is what
	* makes that budget span real time rather than being burned in
	* a tight loop.
	*/
	const reinvokeAfterStaleRejection = async (reason, error) => {
		const attempt = (preconditionReinvocations ?? 0) + 1;
		const maxReinvocations = getPreconditionMaxReinvocations();
		if (attempt > maxReinvocations) return {
			reinvoked: false,
			error: new WorkflowRuntimeError(`Event creation was rejected as stale after ${maxReinvocations} re-invocations of ${getPreconditionMaxInProcessRestarts()} in-process replay restarts each: this run cannot observe its own event log completely enough to make progress. Last rejection (${reason}): ${error instanceof Error ? error.message : String(error)}`, { cause: error })
		};
		runtimeLogger.warn("Event creation rejected as stale after in-process restarts; re-invoking run for a fresh replay", {
			workflowRunId: runId,
			reason,
			loopIteration,
			preconditionReinvocations: attempt,
			maxReinvocations
		});
		span?.setAttributes({ "workflow.precondition_reinvocations": attempt });
		return {
			reinvoked: true,
			result: await reinvoke(getPreconditionReinvokeDelaySeconds(), { preconditionReinvocations: attempt })
		};
	};
	const guardDeployment = async (run, reenqueuePayload, beforeStop) => {
		const { outcome, spanAttributes } = await guardDeploymentAffinity({
			world,
			run,
			workflowName,
			requestId,
			retryCount: deploymentMismatchRetryCount,
			beforeStop,
			isDeploymentUnavailableError: world.isDeploymentUnavailableError,
			reenqueue: async ({ deploymentId, specVersion, deploymentMismatchRetryCount: retryCount, delaySeconds }) => {
				await queueMessage(world, getWorkflowQueueName(workflowName, namespace), {
					...await reenqueuePayload(),
					deploymentMismatchRetryCount: retryCount
				}, {
					deploymentId,
					specVersion: specVersion ?? runSpecVersion,
					delaySeconds
				});
			}
		});
		if (spanAttributes) span?.setAttributes(spanAttributes);
		return outcome;
	};
	if (incomingStepId && incomingStepName) try {
		let bgRun;
		let runIdentity;
		span?.setAttributes(StepDispatchPrologue(runContext ? "run_context" : "runs_get"));
		if (runContext) runIdentity = runContext;
		else {
			const fetched = prefetchedRun ?? await world.runs.get(runId, { resolveData: "none" });
			if (fetched.status !== "running") {
				runtimeLogger.debug("Run already finished, skipping background step", {
					workflowRunId: runId,
					status: fetched.status
				});
				return;
			}
			bgRun = fetched;
			runIdentity = {
				deploymentId: fetched.deploymentId,
				specVersion: fetched.specVersion ?? 0,
				...fetched.startedAt ? { startedAt: +fetched.startedAt } : {},
				rootRunId: rootRunIdFrom(fetched.attributes, runId)
			};
		}
		if (await guardDeployment({
			runId,
			deploymentId: runIdentity.deploymentId,
			specVersion: runIdentity.specVersion
		}, async () => ({
			...await replayMessage(),
			stepId: incomingStepId,
			stepName: incomingStepName,
			...runContext ? { runContext } : {},
			...hookResumeTiming ? { hookResumeTiming } : {}
		})) !== "continue") return;
		const bgStartedAt = runIdentity.startedAt ?? Date.now();
		let bgAuthoritativeAttempt = metadata.attempt;
		const bgMaxRetries = getStepFunction(incomingStepName)?.maxRetries ?? 3;
		if (metadata.attempt > bgMaxRetries + 1) bgAuthoritativeAttempt = countStepStartedEvents((await loadWorkflowRunEvents(runId)).events, incomingStepId, { type: "totalAttempts" }) + 1;
		const bgResumeTracking = resumeTracking;
		resumeTracking = void 0;
		replayBudget.pause();
		let stepResult;
		try {
			const executeQueuedStep = () => executeStep({
				world,
				workflowRunId: runId,
				workflowDeploymentId: runIdentity.deploymentId,
				workflowName,
				workflowStartedAt: bgStartedAt,
				rootRunId: runIdentity.rootRunId ?? runId,
				requestId,
				stepId: incomingStepId,
				stepName: incomingStepName,
				runSpecVersion: runIdentity.specVersion,
				authoritativeAttempt: bgAuthoritativeAttempt,
				...bgResumeTracking ? { resumeTracking: bgResumeTracking } : {}
			});
			stepResult = await runStepSingleFlight(runId, incomingStepId, executeQueuedStep);
		} finally {
			replayBudget.resume();
		}
		if (stepResult.type === "retry") return { timeoutSeconds: stepResult.timeoutSeconds };
		if (stepResult.type === "throttled") return { timeoutSeconds: stepResult.timeoutSeconds };
		if (world.capabilities?.invoke && stepResult.type !== "gone") {
			await queueMessage(world, getWorkflowQueueName(workflowName, namespace), {
				runId,
				traceCarrier: await nextTraceCarrier(),
				requestedAt: /* @__PURE__ */ new Date(),
				runSpecVersion
			});
			return;
		}
		if (stepResult.type === "completed" && stepResult.hasPendingOps) {
			await queueMessage(world, getWorkflowQueueName(workflowName, namespace), {
				runId,
				traceCarrier: await nextTraceCarrier(),
				requestedAt: /* @__PURE__ */ new Date(),
				runSpecVersion
			});
			return;
		}
		if (stepResult.type === "completed" || stepResult.type === "failed" || stepResult.type === "skipped") {
			const loaded = await loadWorkflowRunEvents(runId);
			eventLog = nextEventLogLoad(loaded);
			const stepCreatedIds = /* @__PURE__ */ new Set();
			const stepTerminalIds = /* @__PURE__ */ new Set();
			for (const e of loaded.events) if (e.eventType === "step_created" || e.eventType === "step_started") stepCreatedIds.add(e.correlationId);
			else if (e.eventType === "step_completed" || e.eventType === "step_failed") stepTerminalIds.add(e.correlationId);
			const pendingStepIds = /* @__PURE__ */ new Set();
			for (const id of stepCreatedIds) if (!stepTerminalIds.has(id)) pendingStepIds.add(id);
			if (pendingStepIds.size > 0) {
				if (isInlineOwnershipEnabled() && hasPendingStepOwnedByMessage(loaded.events, pendingStepIds, metadata.messageId)) runtimeLogger.debug("Background step done; falling through to recover an inline step owned by this message", { workflowRunId: runId });
				else {
					runtimeLogger.debug("Background step done but other steps pending, returning", { workflowRunId: runId });
					return;
				}
			}
			runtimeLogger.debug("All parallel steps done, replaying inline after background step", { workflowRunId: runId });
			const replayRunRow = bgRun ?? prefetchedRun ?? await world.runs.get(runId, { resolveData: "none" });
			if (isTerminalWorkflowRunStatus(replayRunRow.status)) {
				runtimeLogger.debug("Run already finished, skipping inline replay after background step", {
					workflowRunId: runId,
					status: replayRunRow.status
				});
				return;
			}
			startWorkflowCompile(replayRunRow);
			const runCreatedEvent = loaded.events.find((event) => event.eventType === "run_created");
			let replayInput;
			if (runCreatedEvent) replayInput = runCreatedEvent.eventData.input;
			else {
				if (!isLegacySpecVersion(replayRunRow.specVersion)) throw new WorkflowRuntimeError(`Workflow run "${runId}" has no "run_created" event`);
				const legacyRun = await world.runs.get(runId, { resolveData: "all" });
				if (legacyRun.status !== "running") return;
				replayInput = legacyRun.input;
			}
			workflowRun = {
				...replayRunRow,
				input: replayInput,
				status: "running",
				output: void 0,
				error: void 0,
				completedAt: void 0
			};
			workflowStartedAt = bgStartedAt;
		} else return;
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
	if (!workflowRun && hookInput?.deploymentId !== void 0 && world.capabilities?.deploymentAffinity === true) {
		const pinnedDeploymentId = hookInput.deploymentId;
		let currentDeploymentId;
		try {
			currentDeploymentId = await world.getDeploymentId();
		} catch {
			currentDeploymentId = void 0;
		}
		if (currentDeploymentId !== void 0 && currentDeploymentId !== pinnedDeploymentId) {
			if (await guardDeployment(await world.runs.get(runId, { resolveData: "none" }), async () => ({
				...await replayMessage(),
				hookInput,
				...hookResumeTiming ? { hookResumeTiming } : {}
			}), awaitRunReady) !== "continue") return;
		}
	}
	let hookEnsured = false;
	if (!workflowRun && hookInput && hookInput.resumeId !== void 0 && hookInput.payloadDigest !== void 0) {
		const hookResumeInput = hookInput;
		let occurredAt;
		try {
			occurredAt = new Date(decodeTime(hookResumeInput.resumeId));
		} catch {
			occurredAt = void 0;
		}
		try {
			span?.addEvent("workflow.hook_received.create.start", { "workflow.hook_received.preload_events": true });
			const result = await traceReplayLoad("hook_preload", (replayEventObserver) => createEvent({
				eventType: "hook_received",
				specVersion: SPEC8_EVENT_SPEC_VERSION,
				correlationId: hookResumeInput.hookId,
				eventData: {
					token: hookResumeInput.token,
					payload: hookResumeInput.payload
				}
			}, {
				requestId,
				occurredAt,
				resumeId: hookResumeInput.resumeId,
				resumePayloadDigest: hookResumeInput.payloadDigest,
				preloadEvents: true,
				replayEventObserver
			}));
			hookEnsured = true;
			if (result.run !== void 0 && result.run.startedAt !== void 0 && result.event !== void 0 && result.events !== void 0 && result.events.length > 0 && result.cursor != null && result.hasMore === false && typeof result.maxEvents === "number" && result.events.some((e) => e.eventType === "run_created") && result.events.some((e) => e.eventType === "run_started") && result.events.some((e) => e.eventType === "hook_received" && e.resumeId === hookResumeInput.resumeId) && result.run?.startedAt && result.events) {
				const terminalEvent = result.events.find((e) => e.runId === runId && (e.eventType === "run_completed" || e.eventType === "run_failed" || e.eventType === "run_cancelled"));
				if (terminalEvent) {
					span?.setAttributes({
						...WorkflowRunStatus(terminalEvent.eventType === "run_completed" ? "completed" : terminalEvent.eventType === "run_failed" ? "failed" : "cancelled"),
						...HookResumeSetupSource("hook_received_stream")
					});
					runtimeLogger.info("Run already finished during lazy hook setup, skipping", {
						workflowRunId: runId,
						eventType: terminalEvent.eventType
					});
					return;
				}
				if (await handOffToRunOrchestrator({
					world,
					message: delivery.message,
					metadata,
					run: result.run,
					singleOrchestrator: false
				})) return;
				workflowRun = result.run;
				startWorkflowCompile(workflowRun);
				maxEventsLimit = clampMaxEvents(result.maxEvents);
				runStartedReceivedAtMs = Date.now();
				if (resumeTracking) resumeTracking.setupSource = "hook_preload";
				eventLog = {
					type: "ready",
					events: result.events,
					cursor: result.cursor
				};
				workflowStartedAt = +result.run.startedAt;
				span?.setAttributes({
					...WorkflowRunStatus(result.run.status),
					...WorkflowStartedAt(workflowStartedAt),
					...HookResumeSetupSource("hook_received_stream")
				});
			} else span?.setAttributes(HookResumeSetupSource("hook_received_fallback"));
		} catch (err) {
			if (HookNotFoundError.is(err) || RunExpiredError.is(err)) {
				runtimeLogger.info("Run already finished during lazy hook setup, skipping", {
					workflowRunId: runId,
					message: err.message
				});
				return;
			}
			if (await recordWorkflowSetupFailure(err)) return;
			throw err;
		}
	}
	if (!workflowRun) {
		const runStartedEvent = {
			eventType: "run_started",
			specVersion: runInput?.specVersion ?? SPEC8_EVENT_SPEC_VERSION,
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
		if (turbo && runInput) {
			span?.addEvent("workflow.run_started.create.start", { "workflow.run_started.skip_preload": true });
			const startedPromise = createEvent(runStartedEvent, {
				requestId,
				skipPreload: true
			});
			runReadyBarrier = startedPromise;
			try {
				startWorkflowCompile(runInput);
				startReplayPayloadCache(runInput);
			} catch (err) {
				await awaitRunReady();
				if (!await recordWorkflowSetupFailure(err)) throw err;
				return;
			}
			startedPromise.then((r) => {
				const limit = clampMaxEvents(r.maxEvents);
				if (limit !== void 0) maxEventsLimit = limit;
			}).catch(() => {});
			eventLog = {
				type: "ready",
				events: [],
				cursor: null
			};
			const now = /* @__PURE__ */ new Date();
			workflowRun = {
				runId,
				status: "running",
				deploymentId: runInput.deploymentId,
				workflowName: runInput.workflowName,
				specVersion: runInput.specVersion,
				executionContext: runInput.executionContext,
				input: runInput.input,
				...runInput.dynamicWorkflowCode ? { dynamicWorkflowCode: runInput.dynamicWorkflowCode } : {},
				attributes: runInput.attributes ?? {},
				startedAt: now,
				createdAt: now,
				updatedAt: now
			};
			workflowStartedAt = +now;
			runStartedReceivedAtMs = +now;
			span?.setAttributes({
				...WorkflowRunStatus("running"),
				...WorkflowStartedAt(workflowStartedAt)
			});
		} else try {
			span?.addEvent("workflow.run_started.create.start", { "workflow.run_started.skip_preload": false });
			const replayLoad = traceReplayLoad("run_started", (replayEventObserver) => createEvent(runStartedEvent, {
				requestId,
				replayEventObserver
			}));
			try {
				startWorkflowCompile(runInput);
				startReplayPayloadCache(runInput);
			} catch (setupError) {
				try {
					await replayLoad;
				} catch {}
				throw setupError;
			}
			const result = await replayLoad;
			recordAcceptedStartHookCandidate(runInput, result.run, span);
			if (await handOffToRunOrchestrator({
				world,
				message: delivery.message,
				metadata,
				run: result.run,
				singleOrchestrator: false
			})) return;
			workflowRun = result.run;
			maxEventsLimit = clampMaxEvents(result.maxEvents);
			runStartedReceivedAtMs = Date.now();
			if (resumeTracking) resumeTracking.setupSource = "run_started";
			if (result.events?.length) {
				const loaded = {
					events: [...result.events],
					cursor: result.cursor ?? null
				};
				eventLog = result.hasMore ? nextEventLogLoad(loaded) : {
					...loaded,
					type: "ready"
				};
			}
			workflowStartedAt = +result.run.startedAt;
			span?.setAttributes({
				...WorkflowRunStatus(result.run.status),
				...WorkflowStartedAt(workflowStartedAt)
			});
			if (result.run.status !== "running") {
				runtimeLogger.info("Workflow already completed or failed, skipping", {
					workflowRunId: runId,
					status: result.run.status
				});
				return;
			}
			startWorkflowCompile(workflowRun);
		} catch (err) {
			if (ackRefusedStartHookCandidate(err, runInput, runId, span)) return;
			if (EntityConflictError.is(err) || RunExpiredError.is(err)) {
				runtimeLogger.info("Run already finished during setup, skipping", {
					workflowRunId: runId,
					message: err.message
				});
				return;
			} else {
				if (!await recordWorkflowSetupFailure(err)) throw err;
				return;
			}
		}
	}
	assert(workflowRun, "Workflow run must be loaded before replay");
	if (resumeTracking && resumeTracking.setupSource === void 0) resumeTracking.setupSource = "event_load";
	if (await guardDeployment(workflowRun, async () => ({
		...await replayMessage(),
		...hookInput ? { hookInput } : {},
		...hookResumeTiming ? { hookResumeTiming } : {}
	}), awaitRunReady) !== "continue") return;
	if (hookInput && !hookEnsured) {
		if (hookInput.resumeId !== void 0 && eventLog.type !== "loadAll" && eventLog.events.some((e) => e.eventType === "hook_received" && e.resumeId === hookInput.resumeId)) {} else {
			let occurredAt;
			try {
				occurredAt = hookInput.resumeId !== void 0 ? new Date(decodeTime(hookInput.resumeId)) : void 0;
			} catch {
				occurredAt = void 0;
			}
			let ensuredEvent;
			try {
				const ensured = await world.events.create(runId, {
					eventType: "hook_received",
					specVersion: SPEC8_EVENT_SPEC_VERSION,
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
				const base = ensured.event;
				ensuredEvent = base ? {
					...base,
					eventData: {
						token: hookInput.token,
						payload: hookInput.payload
					}
				} : void 0;
			} catch (err) {
				if (HookNotFoundError.is(err) || RunExpiredError.is(err)) return;
				throw err;
			}
			if (eventLog.type !== "loadAll" && ensuredEvent) {
				insertEventByEventId(eventLog.events, ensuredEvent);
				prepareReplayEvent(ensuredEvent);
			} else eventLog = { type: "loadAll" };
		}
	}
	let resolvedWorkflowCode;
	try {
		resolvedWorkflowCode = await resolveWorkflowCodeForRun(workflowCode, workflowRun, () => encryptionKey.value, world, awaitRunReady);
	} catch (err) {
		await awaitRunReady();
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
	let retainedSession = null;
	const continuedHookIds = /* @__PURE__ */ new Set();
	const publishedStepCorrelationIds = /* @__PURE__ */ new Set();
	/**
	* Act on the outcomes of a settled set of inline steps: queue retries,
	* defer a throttled claim, or let pending ops flush. `done` means the
	* delivery ends with `value`; otherwise every step reached a terminal state
	* and the loop replays.
	*/
	const actOnInlineOutcomes = async (steps, results) => {
		const toRetry = [];
		let anyPendingOps = false;
		let throttleTimeout;
		for (let i = 0; i < steps.length; i++) {
			const r = results[i];
			const s = steps[i];
			if (r.type === "retry") toRetry.push({
				step: s,
				delaySeconds: r.timeoutSeconds
			});
			else if (r.type === "throttled") throttleTimeout = Math.max(throttleTimeout ?? 0, r.timeoutSeconds);
			else if (r.type === "completed" && r.hasPendingOps) anyPendingOps = true;
		}
		if (throttleTimeout !== void 0) return {
			done: true,
			value: await reinvoke(throttleTimeout)
		};
		await publishInlineRetries(toRetry);
		if (anyPendingOps) {
			runtimeLogger.debug("Breaking loop: inline step has pending ops", {
				workflowRunId: runId,
				loopIteration
			});
			await queueMessage(world, getWorkflowQueueName(workflowName, namespace), {
				runId,
				traceCarrier: await nextTraceCarrier(),
				requestedAt: /* @__PURE__ */ new Date(),
				runSpecVersion
			});
			return {
				done: true,
				value: void 0
			};
		}
		if (toRetry.length > 0) return {
			done: true,
			value: void 0
		};
		return { done: false };
	};
	/**
	* Settle every inline step still running from an earlier
	* pass and act on the outcomes as a batch would. When not
	* `done`, the loop replays next, over a reloaded log.
	*/
	const settleInlineStepsInFlight = async () => {
		replayBudget.pause();
		let settled;
		try {
			settled = await inlineStepsInFlight.settleAll();
		} finally {
			replayBudget.resume();
		}
		const rejection = roundRejection(settled.map(({ outcome }) => outcome));
		if (rejection) {
			if (!PreconditionFailedError.is(rejection.reason)) throw rejection.reason;
			await publishInlineRetries(inlineRetries(settled));
			if (restartReplayInProcess("inline-claim", rejection.reason, { allowDelta: false })) return { done: false };
			const escalation = await reinvokeAfterStaleRejection("inline-claim", rejection.reason);
			if (escalation.reinvoked) return {
				done: true,
				value: escalation.result
			};
			throw escalation.error;
		}
		const inlineAction = await actOnInlineOutcomes(settled.map(({ step }) => step), settled.map(({ outcome }) => outcome.value));
		if (!inlineAction.done && eventLog.type === "ready") eventLog = nextEventLogLoad(eventLog);
		return inlineAction;
	};
	/**
	* Called once this delivery has written the run's terminal event. Inline
	* steps still running (a `Promise.race` loser, or a step the workflow
	* stopped awaiting) get only their current attempt: their bodies finish
	* before the delivery returns, but a `retry` or `throttled` outcome has
	* nothing left to act on it, so the step's remaining attempts never run.
	*/
	const settleInlineStepsAfterTerminal = async (terminal) => {
		const running = inlineStepsInFlight.running;
		if (inlineStepsInFlight.size === 0) return;
		if (running > 0) span?.setAttributes(WorkflowInlineRunningAtTerminal(running));
		const discarded = (await inlineStepsInFlight.settleAll()).filter(({ outcome }) => outcome.status === "fulfilled" && (outcome.value.type === "retry" || outcome.value.type === "throttled"));
		if (discarded.length === 0) return;
		span?.setAttributes(WorkflowInlineDiscardedOutcomes(discarded.length));
		runtimeLogger.info(`Inline step settled after ${terminal}; its remaining attempts will not run`, {
			workflowRunId: runId,
			stepIds: discarded.map(({ step }) => step.correlationId),
			outcomes: discarded.map(({ outcome }) => outcome.status === "fulfilled" ? outcome.value.type : "rejected")
		});
	};
	const inlineEarlyAdvance = isInlineEarlyAdvanceEnabled();
	let inlineEarlyAdvances = 0;
	let inlineSlotsHeldBack = 0;
	while (true) {
		const invocationRevision = activity?.revision ?? 0;
		loopIteration++;
		if (inlineStepsInFlight.size > 0 && (replayBudget.isExhausted() || Date.now() - invocationStartTime >= noInlineReplayAfterMs)) {
			runtimeLogger.info("Handing off the run: waiting for every inline step still running", {
				workflowRunId: runId,
				loopIteration,
				running: inlineStepsInFlight.running,
				reason: replayBudget.isExhausted() ? "replay-budget" : "inline-window"
			});
			const inlineAction = await settleInlineStepsInFlight();
			if (inlineAction.done) return inlineAction.value;
		}
		if (replayBudget.isExhausted()) {
			await handleReplayBudgetExhausted({
				runId,
				workflowName,
				requestId,
				attempt: metadata.attempt,
				limitMs: replayBudget.configuredLimitMs,
				slotSnapshot: slotSnapshot(),
				runSpecVersion: workflowRun?.specVersion
			});
			return;
		}
		if (Date.now() - invocationStartTime >= noInlineReplayAfterMs) {
			runtimeLogger.info("V2 timeout reached, re-scheduling workflow", {
				workflowRunId: runId,
				loopIteration,
				elapsedMs: Date.now() - invocationStartTime
			});
			await queueMessage(world, getWorkflowQueueName(workflowName, namespace), {
				runId,
				traceCarrier: await nextTraceCarrier(),
				requestedAt: /* @__PURE__ */ new Date(),
				runSpecVersion
			});
			return;
		}
		let replayStart = 0;
		let servedByRetainedSession = false;
		try {
			if (useQuickJSVm(workflowRun)) {
				runtimeLogger.debug("Using QuickJS VM engine", {
					workflowRunId: runId,
					loopIteration
				});
				await awaitRunReady();
				if (eventLog.type === "loadAfter") {
					appendEventLog(eventLog, await loadWorkflowRunEvents(runId, eventLog.cursor));
					eventLog = {
						...eventLog,
						type: "ready"
					};
				}
				const { runWorkflowWithQuickJS } = await import("./_18.mjs");
				const quickjsResult = await runWorkflowWithQuickJS({
					workflowCode: effectiveWorkflowCode,
					workflowName,
					workflowRun,
					preloadedEvents: eventLog.type === "ready" ? eventLog.events : void 0,
					preloadedEventsComplete: eventLog.type === "ready",
					preloadedCursor: eventLog.type === "ready" ? eventLog.cursor : void 0,
					runInput,
					parentSpan: span,
					maxEventsLimit,
					namespace,
					nextTraceCarrier,
					waitContinuation,
					deliveryAttempt: metadata.attempt,
					ownerMessageId: metadata.messageId,
					requestId
				});
				if (quickjsResult?.timeoutSeconds !== void 0) return await reinvoke(quickjsResult.timeoutSeconds);
				return;
			}
			if (eventLog.type !== "ready") {
				eventLogFromInlineDelta = false;
				const page = await loadWorkflowRunEvents(runId, eventLog.type === "loadAfter" ? eventLog.cursor : void 0);
				if (eventLog.type === "loadAfter") {
					appendEventLog(eventLog, page);
					eventLog = {
						...eventLog,
						type: "ready"
					};
				} else eventLog = {
					...page,
					type: "ready"
				};
			}
			assert(eventLog.type === "ready");
			reportPreconditionRestartReload(eventLog.events);
			if (hasRecordedTerminalRunEvent(eventLog.events, runId)) return;
			const now = Date.now();
			const completedWaitIds = new Set(eventLog.events.filter((e) => e.eventType === "wait_completed").map((e) => e.correlationId));
			const waitsToComplete = eventLog.events.filter((e) => e.eventType === "wait_created" && e.correlationId !== void 0 && !completedWaitIds.has(e.correlationId) && now >= e.eventData.resumeAt.getTime()).map((e) => ({
				eventType: "wait_completed",
				specVersion: SPEC8_EVENT_SPEC_VERSION,
				correlationId: e.correlationId,
				eventData: { resumeAt: e.eventData.resumeAt }
			}));
			for (const waitEvent of waitsToComplete) try {
				const created = await createEvent(waitEvent, { requestId });
				absorbSkippedSlotReport(eventLog.events, created);
			} catch (err) {
				if (EntityConflictError.is(err)) {
					runtimeLogger.info("Wait already completed, skipping", {
						workflowRunId: runId,
						correlationId: waitEvent.correlationId
					});
					continue;
				}
				throw err;
			}
			assert(eventLog.type === "ready");
			const completedWaitIdsAfterWrites = new Set(eventLog.events.filter((e) => e.eventType === "wait_completed").map((e) => e.correlationId));
			const missingWaitCompletions = waitsToComplete.filter((waitEvent) => !completedWaitIdsAfterWrites.has(waitEvent.correlationId));
			if (missingWaitCompletions.length > 0) {
				eventLogFromInlineDelta = false;
				if (eventLog.cursor) {
					const page = await loadWorkflowRunEvents(runId, eventLog.cursor);
					const completedWaitIdsAfterCursor = new Set(page.events.filter((e) => e.eventType === "wait_completed").map((e) => e.correlationId));
					if (missingWaitCompletions.every((waitEvent) => completedWaitIdsAfterCursor.has(waitEvent.correlationId))) appendEventLog(eventLog, page);
					else eventLog = {
						...await loadWorkflowRunEvents(runId),
						type: "ready"
					};
				} else eventLog = {
					...await loadWorkflowRunEvents(runId),
					type: "ready"
				};
			}
			if (isSlotGapCheckEnabled()) {
				const settled = await settleEventSlotGap(runId, {
					events: eventLog.events,
					cursor: eventLog.cursor
				});
				eventLog = {
					...settled.log,
					type: "ready"
				};
				if (settled.gap !== void 0) throw new CorruptedEventLogError(`Event log for run ${runId} has a hole at slot ${settled.gap.firstMissingSlot}: ${settled.gap.missingCount} of the ${settled.gap.maxSlot} slots up to the log's maximum hold no event.`);
			}
			if (hasRecordedTerminalRunEvent(eventLog.events, runId)) return;
			if (maxEventsLimit !== void 0) {
				const workflowEventCount = eventLog.events.reduce((n, e) => isSealedNoopEvent(e) ? n : n + 1, 0);
				if (workflowEventCount >= maxEventsLimit) throw new MaxEventsExceededError(workflowEventCount, maxEventsLimit);
				maybeWarnApproachingEventLimit({
					runId,
					workflowName,
					eventCount: workflowEventCount,
					limit: maxEventsLimit,
					isQuickJS: false
				});
			}
			invocationStartedClean ??= eventLog.events.every((e) => e.eventType === "run_created" || e.eventType === "run_started" || e.eventType === "attr_set" || isSealedNoopEvent(e));
			runtimeLogger.debug("Starting workflow execution", {
				workflowRunId: runId,
				loopIteration,
				eventCount: eventLog.events.length,
				executionMode: retainedSession ? "retained" : "replay"
			});
			replayStart = Date.now();
			if (resumeTracking) resumeTracking.replayStartedAtMs ??= replayStart;
			const replayPayloadCache = startReplayPayloadCache(workflowRun);
			assert(replayPayloadCache, "Node workflow replay requires payload preparation");
			const payloadPrewarm = replayPayloadCache.prewarm(workflowRun, eventLog.events);
			let workflowResult = retainedSession ? await resumeWorkflow(retainedSession, eventLog.events) : { type: "replay" };
			servedByRetainedSession = retainedSession !== null && workflowResult.type !== "replay";
			if (workflowResult.type === "replay") {
				retainedSession = null;
				const compiled = startWorkflowCompile(workflowRun);
				assert(compiled || dynamicWorkflowScripts, "Node workflow replay requires compiled scripts");
				workflowResult = await replayWorkflow({
					workflowCode: effectiveWorkflowCode,
					workflowRun,
					events: eventLog.events,
					encryptionKey: await encryptionKey.value,
					replayPayloadCache,
					...compiled ?? dynamicWorkflowScripts ? { compiledWorkflowScripts: await (compiled ?? dynamicWorkflowScripts) } : {},
					drainPendingQueue: pendingQueueDrain(world, runReadyBarrier, inlineStepsInFlight.ids),
					worldCapabilities: world.capabilities,
					startHook: resolveRunStartHook({
						events: eventLog.events,
						workflowRun,
						runInput
					})
				});
			}
			await payloadPrewarm;
			if (workflowResult.type === "suspended") {
				retainedSession = workflowResult.session;
				throw workflowResult.suspension;
			}
			const result = workflowResult.output;
			runtimeLogger.debug("Workflow execution completed", {
				workflowRunId: runId,
				loopIteration,
				replayMs: Date.now() - replayStart,
				executionMode: retainedSession ? "retained" : "replay"
			});
			replayRecoveryReporter.activate();
			try {
				await awaitRunReady();
				await createEvent({
					eventType: "run_completed",
					specVersion: SPEC8_EVENT_SPEC_VERSION,
					eventData: { output: result }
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
			dispatchRunCompletedHooks(runId, workflowName);
			span?.setAttributes({ ...WorkflowRunStatus("completed") });
			await settleInlineStepsAfterTerminal("run_completed");
			return;
		} catch (err) {
			if (WorkflowSuspension.is(err)) {
				replayRecoveryReporter.activate();
				const suspendedAtMs = Date.now();
				const replayDurationMs = suspendedAtMs - replayStart;
				if (resumeTracking && err.stepCount > 0) resumeTracking.nextStepEncounteredAtMs ??= suspendedAtMs;
				runtimeLogger.debug("Workflow suspended", {
					workflowRunId: runId,
					loopIteration,
					replayMs: replayDurationMs,
					steps: err.stepCount,
					hooks: err.hookCount,
					waits: err.waitCount
				});
				const suspensionMessage = buildWorkflowSuspensionMessage(err.stepCount, err.hookCount, err.waitCount);
				if (suspensionMessage) runtimeLogger.debug(suspensionMessage);
				const suspensionStart = Date.now();
				assert(eventLog.type === "ready", "Workflow suspended before its event log was loaded");
				let suspensionResult;
				try {
					suspensionResult = await handleSuspension({
						suspension: err,
						world,
						run: workflowRun,
						span,
						requestId,
						eventLog,
						runReadyBarrier,
						replayRecoveryReporter,
						forceClaimVictimWakes,
						stepDispatch: {
							queueName: getWorkflowQueueName(workflowName, namespace),
							getTraceCarrier: nextTraceCarrier
						},
						ownerMessageId: metadata.messageId,
						allowDeferredBatchWork: true,
						inFlightStepCorrelationIds: inlineStepsInFlight.ids
					});
					if (suspensionResult.inlineSlotsHeldBack > 0) {
						inlineSlotsHeldBack += suspensionResult.inlineSlotsHeldBack;
						span?.setAttributes(WorkflowInlineSlotsHeldBack(inlineSlotsHeldBack));
					}
				} catch (suspensionError) {
					if (PreconditionFailedError.is(suspensionError)) {
						if (restartReplayInProcess("suspension-create", suspensionError)) continue;
						const escalation = await reinvokeAfterStaleRejection("suspension-create", suspensionError);
						if (escalation.reinvoked) return escalation.result;
						throw escalation.error;
					}
					if (!FatalError.is(suspensionError)) throw suspensionError;
					const errorCode = classifyRunError(suspensionError);
					runtimeLogger.error("Non-retryable error while committing workflow suspension; failing run", {
						workflowRunId: runId,
						errorCode,
						errorName: suspensionError.name,
						errorMessage: suspensionError.message
					});
					let failureKey;
					let dehydratedError;
					try {
						await awaitRunReady();
						failureKey = await encryptionKey.value;
						dehydratedError = await dehydrateRunError(suspensionError, runId, failureKey, globalThis, (workflowRun?.specVersion ?? 0) >= 5);
						await createEvent({
							eventType: "run_failed",
							specVersion: SPEC8_EVENT_SPEC_VERSION,
							eventData: {
								error: dehydratedError,
								errorCode
							}
						}, { requestId });
					} catch (failErr) {
						if (EntityConflictError.is(failErr) || RunExpiredError.is(failErr)) {
							runtimeLogger.info("Tried failing workflow run, but run has already finished.", {
								workflowRunId: runId,
								message: failErr.message
							});
							return;
						}
						throw failErr;
					}
					dispatchRunFailedHooks(runId, workflowName, dehydratedError, failureKey, errorCode);
					span?.setAttributes({
						...WorkflowRunStatus("failed"),
						...WorkflowErrorCode(errorCode),
						...WorkflowErrorName(suspensionError.name),
						...WorkflowErrorMessage(suspensionError.message),
						...ErrorType(suspensionError.name)
					});
					await settleInlineStepsAfterTerminal("run_failed");
					return;
				}
				const openHookWait = once(() => {
					assert(eventLog.type === "ready");
					return openHookAndWaitState(eventLog.events);
				});
				const retentionDecision = retainedSession ? getRetentionDecision({
					suspension: err,
					serializationBlockerCount: suspensionResult.serializationBlockerCount,
					hookContinuation: suspensionResult.hasAwaitedHookCreation || suspensionResult.hasHookConflict,
					invocationContinuation: activity !== void 0
				}) : void 0;
				if (retentionDecision?.retain === false) retainedSession = null;
				if (suspensionResult.hasAttributeEvents && preStepBlockingBeforeAttrMs === void 0) preStepBlockingBeforeAttrMs = preStepBlockingMs;
				preStepBlockingMs += suspensionResult.hookCreationMs;
				runtimeLogger.debug("Suspension handled", {
					workflowRunId: runId,
					suspensionMs: Date.now() - suspensionStart,
					pendingSteps: suspensionResult.pendingSteps.length,
					timeoutSeconds: suspensionResult.waitTimeout?.seconds,
					hasHookConflict: suspensionResult.hasHookConflict,
					hasAwaitedHookCreation: suspensionResult.hasAwaitedHookCreation,
					hasAttributeEvents: suspensionResult.hasAttributeEvents,
					...retentionDecision ? { workflowVmRetention: retentionDecision.retain ? "retained" : "replay" } : {},
					...retentionDecision?.retain === false ? { workflowVmRetentionReason: retentionDecision.reason } : {},
					...suspensionResult.serializationBlockerCount > 0 ? serializationBlockerLogMetadata(suspensionResult.serializationBlockers, suspensionResult.serializationBlockerCount) : {}
				});
				/**
				* Advance the workflow HERE over the event a hook
				* create just committed, instead of handing the run
				* back to the queue for a delivery whose only job
				* would be to read that event and replay to the same
				* point.
				*
				* The parked VM is one `await` away from consuming it,
				* so resuming it over the carried-forward log costs
				* neither the queue hop nor the cold replay. No step
				* body runs before it either way, so the continuation
				* is never serialized behind one: the conflict path
				* returns before any inline execution at all, and the
				* awaited-creation path holds this suspension's
				* deferred `lazyInlineSteps` for the pass this
				* continuation drives. Steps the handler created
				* eagerly, beyond the inline cap, were dispatched
				* before this and race the continuation.
				*
				* The suspension's writes carried the log forward only
				* if the hook create's delta accounted for all of
				* them; otherwise read from the cursor first, which is
				* still one list against the delivery round-trip and
				* full replay it replaces. An open wait also forces
				* the read, for the reason the inline-delta gate below
				* gives: a `wait_completed` is a resolution the replay
				* is waiting on rather than an event it can observe an
				* iteration late.
				*
				* False when this invocation cannot get anywhere that
				* way — no session to resume (retention off, or a
				* boundary the predicate refused) and no
				* `allowColdReplay` from the caller, or every hook here
				* already had its continuation and still wants one, so
				* the pass ran over a log that did not hold the event
				* and repeating it would spin. The caller re-invokes.
				*/
				const continueOverHookWrite = (hookIds, settles, options) => {
					const coldReplay = !retainedSession && options?.allowColdReplay === true;
					if (!retainedSession && !coldReplay) return false;
					const fresh = hookIds.filter((id) => !continuedHookIds.has(id));
					if (fresh.length === 0) return false;
					for (const id of fresh) continuedHookIds.add(id);
					const resumeWithoutRead = !coldReplay && suspensionResult.eventLogCarriedForward && !openHookWait.value.openWait;
					if (!resumeWithoutRead) {
						assert(eventLog.type === "ready");
						eventLog = nextEventLogLoad(eventLog);
					}
					runtimeLogger.debug("Continuing over a hook write in-process", {
						workflowRunId: runId,
						loopIteration,
						settles,
						hookIds: fresh,
						carriedForward: suspensionResult.eventLogCarriedForward,
						readBeforeResume: !resumeWithoutRead,
						coldReplay
					});
					span?.setAttributes({ "workflow.hook_write_continuations": continuedHookIds.size });
					return true;
				};
				if (suspensionResult.hasHookConflict) {
					await suspensionResult.deferredBatchWork;
					if (continueOverHookWrite(suspensionResult.hookConflictCorrelationIds, "hook_conflict")) continue;
					if ([...suspensionResult.inlineClaims.values()].some((claim) => claim.owned)) {
						eventLog = nextEventLogLoad(eventLog);
						continue;
					}
					return await reinvoke(0);
				}
				if (suspensionResult.hasAttributeEvents) {
					eventLog = nextEventLogLoad(eventLog);
					continue;
				}
				if (suspensionResult.failedStepCorrelationIds.size > 0) {
					await suspensionResult.deferredBatchWork;
					retainedSession = null;
					eventLog = nextEventLogLoad(eventLog);
					continue;
				}
				const pendingSteps = suspensionResult.pendingSteps;
				if (eventLogFromInlineDelta && suspensionResult.waitTimeout !== void 0 && pendingSteps.length === 0 && !suspensionResult.hasAwaitedHookCreation && openHookWait.value.openWait) {
					runtimeLogger.debug("Re-reading the event log before parking on a wait over an inline delta", {
						workflowRunId: runId,
						loopIteration,
						waitCorrelationId: suspensionResult.waitTimeout.correlationId
					});
					span?.setAttributes({ "workflow.wait_park_reread": true });
					eventLog = nextEventLogLoad(eventLog);
					continue;
				}
				const lazyInlineSteps = suspensionResult.lazyInlineSteps;
				const inlineCorrelationIds = new Set(lazyInlineSteps.map((s) => s.correlationId));
				const traceCarrier = await nextTraceCarrier();
				const dispatches = [];
				const inlineOwnership = isInlineOwnershipEnabled();
				const dispatchNowMs = Date.now();
				const ownedRecoverySteps = [];
				let backstopWakesArmed = 0;
				let republishesSkipped = 0;
				for (const correlationId of suspensionResult.queuedStepCorrelationIds) publishedStepCorrelationIds.add(correlationId);
				let handOffResumeTiming = resumeTracking !== void 0 && lazyInlineSteps.length === 0 && !pendingSteps.some((step) => !inlineCorrelationIds.has(step.correlationId) && inlineOwnership && isStepOwnershipActive(step) && step.ownerMessageId === metadata.messageId);
				for (const step of pendingSteps) {
					if (inlineCorrelationIds.has(step.correlationId)) continue;
					if (suspensionResult.queuedStepCorrelationIds.has(step.correlationId)) continue;
					const ownershipActive = inlineOwnership && isStepOwnershipActive(step);
					if (ownershipActive && step.ownerMessageId === metadata.messageId) {
						ownedRecoverySteps.push(step);
						continue;
					}
					const backstopDelaySeconds = ownershipActive ? stepLeaseRemainingSeconds(step, dispatchNowMs) : 0;
					if (backstopDelaySeconds > 0) {
						backstopWakesArmed++;
						runtimeLogger.debug("Pending step is inline-owned by a live invocation; ensuring delayed backstop wake instead of immediate requeue", {
							workflowRunId: runId,
							stepId: step.correlationId,
							ownerMessageId: step.ownerMessageId,
							backstopDelaySeconds
						});
						dispatches.push(queueMessage(world, getWorkflowQueueName(workflowName, namespace), {
							runId,
							traceCarrier,
							requestedAt: /* @__PURE__ */ new Date(),
							runSpecVersion
						}, {
							delaySeconds: backstopDelaySeconds,
							idempotencyKey: backstopIdempotencyKey(step)
						}));
						continue;
					}
					if (publishedStepCorrelationIds.has(step.correlationId) && step.sawRetrying !== true) {
						republishesSkipped++;
						continue;
					}
					publishedStepCorrelationIds.add(step.correlationId);
					const stepResumeTiming = handOffResumeTiming ? resumeTimingForMessage(resumeTracking) : void 0;
					if (stepResumeTiming) {
						handOffResumeTiming = false;
						resumeTracking = void 0;
					}
					dispatches.push(queueMessage(world, getWorkflowQueueName(workflowName, namespace), {
						runId,
						stepId: step.correlationId,
						stepName: step.stepName,
						traceCarrier,
						requestedAt: /* @__PURE__ */ new Date(),
						runContext: runDispatchContext(workflowRun),
						...stepResumeTiming ? { hookResumeTiming: stepResumeTiming } : {}
					}, { idempotencyKey: stepDispatchIdempotencyKey(step.correlationId, step.stepName) }));
				}
				if (suspensionResult.waitTimeout) {
					const waitAttempt = waitContinuation?.correlationId === suspensionResult.waitTimeout.correlationId ? waitContinuation.attempt + 1 : 0;
					dispatches.push(queueMessage(world, getWorkflowQueueName(workflowName, namespace), {
						runId,
						traceCarrier,
						requestedAt: /* @__PURE__ */ new Date(),
						runSpecVersion,
						waitContinuation: {
							correlationId: suspensionResult.waitTimeout.correlationId,
							attempt: waitAttempt
						}
					}, getWaitContinuationDispatch(suspensionResult.waitTimeout.seconds, suspensionResult.waitTimeout.correlationId, Date.now(), waitAttempt)));
				}
				const dispatchesSettled = Promise.all(dispatches);
				dispatchesSettled.catch(() => {});
				const inlineExecutions = [...lazyInlineSteps.map((s) => {
					const claim = suspensionResult.inlineClaims.get(s.correlationId);
					return claim ? {
						correlationId: s.correlationId,
						stepName: s.stepName,
						preclaimedStart: claim
					} : {
						correlationId: s.correlationId,
						stepName: s.stepName,
						lazyStepInput: s.dehydratedInput
					};
				}), ...ownedRecoverySteps.map((s) => ({
					correlationId: s.correlationId,
					stepName: s.stepName
				}))];
				if (backstopWakesArmed > 0 || ownedRecoverySteps.length > 0 || republishesSkipped > 0) span?.setAttributes({
					...ownedRecoverySteps.length > 0 ? WorkflowOwnedRecoverySteps(ownedRecoverySteps.length) : {},
					...backstopWakesArmed > 0 ? WorkflowBackstopWakesArmed(backstopWakesArmed) : {},
					...republishesSkipped > 0 ? WorkflowDispatchRepublishSkipped(republishesSkipped) : {}
				});
				if (republishesSkipped > 0) runtimeLogger.debug("Skipped re-publishing step messages this invocation already published on an earlier replay pass", {
					workflowRunId: runId,
					loopIteration,
					republishesSkipped
				});
				if (ownedRecoverySteps.length > 0) runtimeLogger.warn("Re-executing inline steps owned by this queue message — a previous delivery crashed mid-body and this redelivery is recovering them", {
					workflowRunId: runId,
					stepIds: ownedRecoverySteps.map((s) => s.correlationId)
				});
				/**
				* A `hook.getConflict()` awaiter needs the workflow
				* to continue: the `hook_created` this suspension
				* just committed is what resolves it, and nothing
				* else will, so without a continuation the run would
				* sit idle until some unrelated message woke it.
				*
				* The continuation runs BEFORE this invocation's
				* inline batch, so the awaiter settles off the write
				* rather than behind a step body. The handler deferred
				* those steps' creates (`lazyInlineSteps`) precisely so
				* they can be held for it: nothing is written for a
				* deferred step, so the pass that continues leaves
				* nothing dangling, and the pass after it re-raises
				* them from the workflow's own queue and runs them
				* inline, joined by whatever the settled awaiter
				* started in the meantime. Eagerly creating and
				* queueing them instead, which is what an awaiter used
				* to force, bought the same ordering for a publish, a
				* second invocation and a replay.
				*
				* What the hold buys is that the branch off the awaiter
				* reaches the SAME batch as the step it was started
				* beside, not that it becomes independent of this
				* invocation: the batch awaits every body, so work the
				* branch starts after its first step waits for the held
				* step too. That is the inline model everywhere else
				* (and what QuickJS does here), where queueing the held
				* step put the branch in a different invocation
				* entirely. See the comment above `lazyInlineSteps`.
				*
				* The hold ends when the registrations do, and is
				* bounded by nothing else: `continuedHookIds` grants
				* one continuation per awaited hook, so another pass
				* may only hold again by presenting a hook the
				* workflow has newly created and awaited. Each of
				* those costs the workflow its own hook write anyway,
				* which is time it asked to spend; what matters more
				* is that a held body never runs while a registration
				* the workflow is awaiting is still unsettled, because
				* that body may be waiting on work the settled
				* awaiter's branch starts. Once the continuation is
				* refused — a repeat for the same hook, which cannot
				* get anywhere — the bodies run here and the awaiter
				* settles on the pass after them, still in this
				* invocation.
				*
				* Owned-recovery steps ride along with the deferred
				* batch. A pass carrying only recovery steps has
				* nothing deferred and runs them, as it always has;
				* one carrying both delays them by the continuation,
				* which a step whose previous delivery already died
				* mid-body can afford.
				*/
				if (suspensionResult.hasAwaitedHookCreation) {
					await Promise.all([dispatchesSettled, suspensionResult.deferredBatchWork]);
					if (continueOverHookWrite(suspensionResult.awaitedHookCorrelationIds, "hook_created", { allowColdReplay: lazyInlineSteps.length > 0 })) continue;
					if (inlineExecutions.length === 0 && inlineStepsInFlight.size === 0) return await reinvoke(0);
				}
				if (inlineExecutions.length === 0 && inlineStepsInFlight.size === 0) {
					await Promise.all([dispatchesSettled, suspensionResult.deferredBatchWork]);
					if (activity && Date.now() - invocationStartTime < noInlineReplayAfterMs && await activity.waitForActivity(invocationRevision)) {
						eventLog = nextEventLogLoad(eventLog);
						continue;
					}
					return;
				}
				const openHookWaitState = openHookWait.value;
				const waitDueThisInvocation = hasOpenWaitDueBy(openHookWaitState, openWaitDueDeadlineMs) || suspensionResult.waitTimeout !== void 0 && !(suspensionResult.waitTimeout.resumeAtMs > openWaitDueDeadlineMs);
				const requestInlineDelta = inlineStepsInFlight.size === 0 && typeof eventLog.cursor === "string" && err.stepCount === 1 && pendingSteps.length === 1 && lazyInlineSteps.length === 1 && ownedRecoverySteps.length === 0 && !waitDueThisInvocation;
				if (requestInlineDelta && (openHookWaitState.openWait || suspensionResult.waitTimeout !== void 0)) span?.setAttributes({ "workflow.inline_delta_over_pending_wait": true });
				const outOfBandObservation = lazyInlineSteps.length > 0 ? observeOutOfBandWriters({
					items: err.items,
					observedHookIds: err.observedHookIds,
					selfExecutedStepIds: /* @__PURE__ */ new Set([
						...inlineStepsInFlight.ids,
						...inlineCorrelationIds,
						...ownedRecoverySteps.map((s) => s.correlationId)
					]),
					waitDue: waitDueThisInvocation
				}) : void 0;
				if (outOfBandObservation) {
					if (outOfBandObservation.inert) outOfBandBoundaries.inert++;
					else {
						if (outOfBandObservation.observedHookCount > 0) outOfBandBoundaries.observedHook++;
						if (outOfBandObservation.unknownHookCount > 0) outOfBandBoundaries.unknownHook++;
						if (outOfBandObservation.abortSignalHookCount > 0) outOfBandBoundaries.abortSignal++;
						if (outOfBandObservation.externalStepCount > 0) outOfBandBoundaries.externalStep++;
						if (outOfBandObservation.waitDue) outOfBandBoundaries.waitDue++;
					}
					span?.setAttributes({
						"workflow.out_of_band.inert_boundaries": outOfBandBoundaries.inert,
						"workflow.out_of_band.observed_hook_boundaries": outOfBandBoundaries.observedHook,
						"workflow.out_of_band.unknown_hook_boundaries": outOfBandBoundaries.unknownHook,
						"workflow.out_of_band.abort_signal_boundaries": outOfBandBoundaries.abortSignal,
						"workflow.out_of_band.external_step_boundaries": outOfBandBoundaries.externalStep,
						"workflow.out_of_band.wait_due_boundaries": outOfBandBoundaries.waitDue
					});
				}
				const suppressOptimisticStart = openHookWaitState.openHook || err.hookCount > 0 || suspensionResult.hasHookEvents;
				const forceOptimisticStart = turbo && !suspensionResult.hasAttributeEvents && !suspensionResult.waitTimeout && !suspensionResult.hasHookEvents && !suspensionResult.hasAwaitedHookCreation && !openHookWaitState.openHook && !openHookWaitState.openWait;
				const latencyTracking = computeStepLatencyTracking({
					events: eventLog.events,
					invocationStartedClean: invocationStartedClean === true,
					runCreatedAtMs: runIdCreatedAt(runId) ?? (turbo ? void 0 : +workflowRun.createdAt),
					runStartedReceivedAtMs,
					replayMs: replayDurationMs,
					preStepBlockingMs,
					preStepBlockingBeforeAttrMs,
					suspensionHasWaits: err.waitCount > 0 || suspensionResult.waitTimeout !== void 0,
					suspensionCreatedHooks: err.hookCount > 0 || suspensionResult.hasHookEvents,
					turbo,
					retained: servedByRetainedSession
				});
				const batchResumeTracking = resumeTracking;
				resumeTracking = void 0;
				replayBudget.pause();
				let batchSteps = [];
				const stepResults = [];
				let roundSettled = [];
				const stepExecutionPromises = inlineExecutions.map((s, stepIndex) => {
					let markStartSettled;
					const startSettled = new Promise((resolve) => {
						markStartSettled = resolve;
					});
					const run = () => {
						assert(eventLog.type === "ready");
						return executeStep({
							world,
							workflowRunId: runId,
							workflowDeploymentId: workflowRun.deploymentId,
							workflowName,
							workflowStartedAt,
							requestId,
							rootRunId: rootRunIdFrom(workflowRun.attributes, runId),
							stepId: s.correlationId,
							stepName: s.stepName,
							runSpecVersion: workflowRun.specVersion,
							authoritativeAttempt: s.lazyStepInput !== void 0 || s.preclaimedStart !== void 0 ? 1 : countStepStartedEvents(eventLog.events, s.correlationId, {
								type: "ownedBy",
								messageId: metadata.messageId
							}) + 1,
							lazyStepInput: s.lazyStepInput,
							preclaimedStart: s.preclaimedStart,
							ownerMessageId: metadata.messageId,
							forceOptimisticStart,
							suppressOptimisticStart,
							runReadyBarrier,
							...stepIndex === 0 && (s.lazyStepInput !== void 0 || s.preclaimedStart !== void 0) && latencyTracking ? { latencyTracking } : {},
							...batchResumeTracking ? { resumeTracking: batchResumeTracking } : {},
							...requestInlineDelta && eventLog.cursor ? { inlineDeltaSinceCursor: eventLog.cursor } : {},
							replayRecoveryReporter,
							onStartSettled: markStartSettled
						});
					};
					inFlightOwnedSteps.add(s.correlationId);
					const isFreshClaim = s.lazyStepInput !== void 0 || s.preclaimedStart !== void 0;
					const tracked = runStepSingleFlight(runId, s.correlationId, run, isFreshClaim ? "debug" : "warn").finally(() => inFlightOwnedSteps.delete(s.correlationId));
					inlineStepsInFlight.track({
						correlationId: s.correlationId,
						stepName: s.stepName
					}, tracked, startSettled);
					return tracked;
				});
				for (const promise of stepExecutionPromises) promise.catch(() => {});
				try {
					try {
						await Promise.all([dispatchesSettled, suspensionResult.deferredBatchWork]);
					} catch (dispatchErr) {
						roundSettled = await inlineStepsInFlight.settleAll();
						throw dispatchErr;
					}
					const round = await inlineStepsInFlight.settle(inlineEarlyAdvance, isEarlyAdvanceOutcome);
					if (round.early) {
						runtimeLogger.debug("Inline step settled; replaying while sibling inline steps run", {
							workflowRunId: runId,
							loopIteration,
							settled: round.settled.length,
							running: inlineStepsInFlight.size
						});
						span?.setAttributes(WorkflowInlineEarlyAdvances(++inlineEarlyAdvances));
						eventLog = nextEventLogLoad(eventLog);
						continue;
					}
					roundSettled = round.settled;
					batchSteps = round.settled.map((settled) => settled.step);
					const rejection = roundRejection(round.settled.map((settled) => settled.outcome));
					if (rejection) throw rejection.reason;
					for (const { outcome } of round.settled) stepResults.push(outcome.value);
				} catch (stepErr) {
					if (PreconditionFailedError.is(stepErr)) {
						const settled = roundSettled.map((settled) => settled.outcome);
						await publishInlineRetries(inlineRetries(roundSettled));
						if (restartReplayInProcess("inline-claim", stepErr, { allowDelta: !settled.some((outcome) => outcome.status === "fulfilled" && (outcome.value.type === "completed" || outcome.value.type === "failed" || outcome.value.type === "retry")) })) continue;
						const escalation = await reinvokeAfterStaleRejection("inline-claim", stepErr);
						if (escalation.reinvoked) return escalation.result;
						throw escalation.error;
					}
					throw stepErr;
				} finally {
					replayBudget.resume();
				}
				const inlineAction = await actOnInlineOutcomes(batchSteps, stepResults);
				if (inlineAction.done) return inlineAction.value;
				if (batchSteps.length === 1) {
					const only = stepResults[0];
					if (only.type === "completed" && only.inlineDelta) {
						appendEventLog(eventLog, only.inlineDelta);
						eventLogFromInlineDelta = !only.inlineDelta.hasMore;
						eventLog = only.inlineDelta.hasMore ? nextEventLogLoad(eventLog) : {
							...eventLog,
							type: "ready"
						};
						continue;
					}
				}
				eventLog = nextEventLogLoad(eventLog);
			} else {
				let terminalError = err;
				if (PreconditionFailedError.is(err)) {
					if (restartReplayInProcess("replay-write", err)) continue;
					const escalation = await reinvokeAfterStaleRejection("replay-write", err);
					if (escalation.reinvoked) return escalation.result;
					terminalError = escalation.error;
				}
				if (isRetryableWorldError(err)) {
					runLogger.warn("Transient world error during replay; redelivering via queue instead of failing the run", {
						errorName: err instanceof Error ? err.name : "UnknownError",
						errorMessage: err instanceof Error ? err.message : String(err),
						deliveryAttempt: metadata.attempt
					});
					throw err;
				}
				let replayDivergenceCountForFailure;
				let divergenceFields = {};
				if (ReplayDivergenceError.is(err)) {
					const divergenceCount = (replayDivergence?.count ?? 0) + 1;
					const maxRecoveryReplays = getReplayDivergenceMaxRetries();
					const divergenceEventIds = [...replayDivergence?.eventIds ?? (replayDivergence ? [replayDivergence.eventId] : []), err.eventId].slice(-(maxRecoveryReplays + 1));
					divergenceFields = {
						errorCode: RUN_ERROR_CODES.REPLAY_DIVERGENCE,
						divergenceEventId: err.eventId,
						priorDivergenceEventId: replayDivergence?.eventId,
						divergenceEventIds,
						divergenceCount,
						deliveryAttempt: metadata.attempt,
						maxRecoveryReplays,
						loopIteration,
						servedByRetainedSession,
						eventLogState: eventLog.type,
						eventLogLength: eventLog.type === "loadAll" ? void 0 : eventLog.events.length,
						eventLogLastEventId: eventLog.type === "loadAll" ? void 0 : eventLog.events.at(-1)?.eventId,
						cursor: eventLog.type === "ready" ? eventLog.cursor ?? void 0 : eventLog.type === "loadAfter" ? eventLog.cursor : void 0,
						hasHookInput: hookInput !== void 0,
						hasWaitContinuation: waitContinuation !== void 0,
						isRecoveryReplay: replayDivergence !== void 0,
						setupSource: resumeTracking?.setupSource
					};
					if (divergenceCount <= maxRecoveryReplays) {
						runLogger.warn("Workflow replay diverged; queueing a recovery replay before declaring the event log corrupted", {
							...divergenceFields,
							errorMessage: err.message
						});
						await queueMessage(world, getWorkflowQueueName(workflowName, namespace), {
							runId,
							traceCarrier: await nextTraceCarrier(),
							requestedAt: /* @__PURE__ */ new Date(),
							runSpecVersion,
							replayDivergence: {
								eventId: err.eventId,
								count: divergenceCount,
								eventIds: divergenceEventIds
							}
						});
						return;
					}
					replayDivergenceCountForFailure = divergenceCount;
					terminalError = new CorruptedEventLogError(`Workflow replay diverged ${divergenceCount} times after ${maxRecoveryReplays} recovery replays; latest divergent event was ${err.eventId}; divergent event ids: ${divergenceEventIds.join(", ")}. Last divergence: ${err.message}`, { cause: err });
				} else if (replayStart > 0) replayRecoveryReporter.activate();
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
					...divergenceFields,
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
				try {
					await awaitRunReady();
					failureKey = await encryptionKey.value;
					dehydratedError = await dehydrateRunError(terminalError, runId, failureKey, globalThis, (workflowRun?.specVersion ?? 0) >= 5);
					await createEvent({
						eventType: "run_failed",
						specVersion: SPEC8_EVENT_SPEC_VERSION,
						eventData: {
							error: dehydratedError,
							errorCode
						}
					}, {
						requestId,
						...replayDivergenceCountForFailure !== void 0 ? { replayDivergenceCount: replayDivergenceCountForFailure } : {}
					});
				} catch (failErr) {
					if (EntityConflictError.is(failErr) || RunExpiredError.is(failErr)) {
						runtimeLogger.info("Tried failing workflow run, but run has already finished.", {
							workflowRunId: runId,
							message: failErr.message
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
				dispatchRunFailedHooks(runId, workflowName, dehydratedError, failureKey, errorCode);
				span?.setAttributes({
					...WorkflowRunStatus("failed"),
					...WorkflowErrorCode(errorCode),
					...WorkflowErrorName(errorName),
					...WorkflowErrorMessage(errorMessage),
					...ErrorType(errorName)
				});
				await settleInlineStepsAfterTerminal("run_failed");
				return;
			}
		}
	}
}
/** The spec 8 (and below) orchestrator, for the shared entrypoint. */
const spec8Orchestrator = {
	countsTowardMaxDeliveries: () => true,
	async writeMaxDeliveriesFailure(world, runId, eventData, requestId) {
		await world.events.create(runId, {
			eventType: "run_failed",
			specVersion: SPEC8_EVENT_SPEC_VERSION,
			eventData
		}, { requestId });
		return "written";
	},
	runDelivery: runSpec8Delivery
};
// ../../node_modules/@workflow/core/dist/runtime.js
let spec9OrchestratorModule;
/**
* The orchestrator that drives a run of `specVersion` (see
* `runtime/delivery.ts`). The spec 9 one is loaded on the first spec 9
* delivery: spec 9 runs are opt-in, so a process that only drives spec 8 runs
* never evaluates it.
*/
async function orchestratorForSpecVersion(specVersion) {
	if (specVersion < 9) return spec8Orchestrator;
	spec9OrchestratorModule ??= import("./_19.mjs").then((module) => module.spec9Orchestrator, (error) => {
		spec9OrchestratorModule = void 0;
		throw error;
	});
	return spec9OrchestratorModule;
}
/**
* Refuse a queue delivery whose run was created in a different environment than
* this deployment runs in.
*
* `start()` performs two writes that must land in the same tenant: the
* `run_created` event, attributed to whatever environment the *caller*
* authenticates as, and the queue message, pinned to a *deployment*. A
* misconfigured caller can split them, writing the run to one environment
* while addressing the message to a deployment in another. The consumer then
* finds no run under its own tenant and the backend's resilient start
* (`run_started` creates the run when `run_created` was never seen) mints a
* SECOND copy of the same run id in this environment. Both copies are real: the
* creator's sits pending forever, this one executes, and every subsequent
* cross-tenant queue ack fails to find its message.
*
* Nothing external is needed to catch this: the creator's environment rides the
* message in `runInput.environment` and this process already knows its own. So
* compare them and stop BEFORE `run_started`, the write that would create the
* fork. Refusing after it would be too late.
*
* Returns `true` when the caller must abandon the delivery. Skipped whenever
* either side is unknown, which keeps every existing setup on its current
* behavior: worlds with no environment dimension (`world-local`,
* `world-postgres`) don't implement `getEnvironment`, and runs started by an
* older SDK carry no `environment` field.
*/
function refuseCrossEnvironmentDelivery({ world, runInput, runId, runLogger }) {
	const creatorEnvironment = runInput?.environment;
	if (!creatorEnvironment) return false;
	const currentEnvironment = world.getEnvironment?.();
	if (!currentEnvironment || currentEnvironment === creatorEnvironment) return false;
	runLogger.error(`Refusing to run this workflow: it was created in the "${creatorEnvironment}" environment but this deployment runs in "${currentEnvironment}". Executing it here would create a second copy of the same run id in both environments — one pending forever, one running — so the queue message is being discarded without executing and without retrying. The client that called start() wrote the run to its own environment but addressed the queue message to a deployment in another one. Check that the environment that client authenticates as (WORKFLOW_VERCEL_ENV for CLI and CI clients, or the OIDC token's environment inside a deployment) matches the environment of the deployment it targets. The run it created is still pending in "${creatorEnvironment}" and will not run.`, {
		workflowRunId: runId,
		creatorEnvironment,
		currentEnvironment,
		pinnedDeploymentId: runInput?.deploymentId
	});
	return true;
}
/**
* Log when a `start()`-enqueued message pinned to one deployment is delivered
* to a different one.
*
* A first-delivery message carries `runInput.deploymentId` (the deployment
* `start()` addressed it to), so comparing that against this handler's own
* deployment detects mis-delivery directly. This is a DIAGNOSTIC, not a gate:
* it warns and lets the invocation proceed, deliberately.
*
* Why this one only warns while its environment sibling above refuses: a
* differing deployment id is not by itself evidence of the fork we care about.
* The environment pair is exact (two named environments that disagree) and it
* is the dimension the run's tenant is keyed on. Deployment ids disagree for
* benign reasons too: `world-local` derives its id from the installed package
* version (`dpl_local@<version>`), so upgrading the SDK mid-run changes it with
* nothing wrong. Refusing on that signal would strand correct runs, and
* refusing before `run_started` leaves no server-side record to explain why.
* Anyone tempted to promote this to a hard failure has to handle that first.
*
* Skipped unless BOTH ids are known: `getDeploymentId()` throws in worlds that
* require a deployment and have none, and a re-enqueued message carries no
* `runInput` at all.
*/
async function warnOnDeploymentPinningMismatch({ world, runInput, runId, runLogger }) {
	const pinnedDeploymentId = runInput?.deploymentId;
	if (!pinnedDeploymentId) return;
	let currentDeploymentId;
	try {
		currentDeploymentId = await world.getDeploymentId();
	} catch {
		return;
	}
	if (!currentDeploymentId || currentDeploymentId === pinnedDeploymentId) return;
	runLogger.error("Queue message was delivered to a deployment it was not pinned to. The run was created targeting a different deployment, so this invocation may be replaying against code the run was not started on. Continuing — this is expected if the Workflow SDK version changed mid-run in local development, where the deployment id is derived from that version.", {
		workflowRunId: runId,
		pinnedDeploymentId,
		currentDeploymentId
	});
}
/**
* Creates a single route which handles workflow execution requests,
* executing steps inline when possible to reduce function invocations
* and queue overhead.
*
* The handler loops: replay workflow → execute step inline → replay → ...
* until the workflow completes, times out, or encounters non-step suspensions.
*
* @param workflowCode - The workflow bundle code containing all workflow functions
* @returns A function that can be used as a Vercel API route
*/
function workflowEntrypoint(workflowCode, options) {
	setWorkflowBasePath(options?.basePath);
	const namespace = resolveQueueNamespace(options?.namespace);
	const workflowPrefix = getQueueTopicPrefix("workflow", namespace);
	const handler = (worldHandlers) => worldHandlers.createQueueHandler(workflowPrefix, withRunInputs(worldHandlers)(async (message_, metadata, activity) => {
		const handlerEnteredAtMs = Date.now();
		const healthCheck = parseHealthCheckPayload(message_);
		if (healthCheck) {
			await handleHealthCheckMessage(healthCheck, worldHandlers.specVersion);
			return;
		}
		const message = WorkflowInvokePayloadSchema.parse(message_);
		const { runId, traceCarrier: incomingTraceCarrier, requestedAt, stepId: incomingStepId, runInput, hookResumeTiming } = message;
		let resumeTracking = resumeTrackingFromMessage(hookResumeTiming, incomingStepId !== void 0 ? "dispatched" : "inline");
		if (resumeTracking && incomingStepId === void 0) resumeTracking.consumerStartedAtMs = handlerEnteredAtMs;
		if (resumeTracking && !Number.isFinite(resumeTracking.consumerStartedAtMs)) resumeTracking = void 0;
		const traceContext = isUsableTraceCarrier(incomingTraceCarrier) ? incomingTraceCarrier : void 0;
		const { requestId } = metadata;
		const workflowName = metadata.queueName.slice(workflowPrefix.length);
		const runLogger = runtimeLogger.forRun(runId, workflowName);
		const runSpec = await resolveRunSpec(message);
		const maxQueueDeliveries = getMaxQueueDeliveries();
		let orchestrator;
		try {
			orchestrator = await orchestratorForSpecVersion(runSpec.specVersion);
		} catch (err) {
			const pastCap = metadata.attempt > maxQueueDeliveries;
			runLogger.error(pastCap ? `Failed to load the orchestrator for spec version ${runSpec.specVersion} after ${metadata.attempt} delivery attempts. The message is being acknowledged, and the run will remain in its current state until manually resolved. This points to a broken deployment bundle.` : `Failed to load the orchestrator for spec version ${runSpec.specVersion}; retrying via queue redelivery (${metadata.attempt}/${maxQueueDeliveries})`, {
				attempt: metadata.attempt,
				specVersion: runSpec.specVersion,
				errorName: err instanceof Error ? err.name : "UnknownError",
				errorMessage: err instanceof Error ? err.message : String(err),
				errorStack: err instanceof Error ? err.stack : void 0
			});
			if (pastCap) return;
			throw err;
		}
		if (metadata.attempt > maxQueueDeliveries && orchestrator.countsTowardMaxDeliveries(message)) {
			const maxDeliveriesDescription = describeError(void 0, RUN_ERROR_CODES.MAX_DELIVERIES_EXCEEDED);
			runLogger.error(`Workflow handler exceeded max deliveries (${metadata.attempt}/${maxQueueDeliveries})`, {
				attempt: metadata.attempt,
				errorCode: maxDeliveriesDescription.errorCode,
				errorAttribution: maxDeliveriesDescription.attribution
			});
			let encryptionKey;
			let dehydratedError;
			const fenceRefused = /* @__PURE__ */ new Error(`Max-deliveries failure of run "${runId}" was refused by the in-band fence; redelivering to retry it`);
			try {
				const world = await getWorld();
				const getEncryptionKey = memoizeEncryptionKey(world, runId);
				const err = new FatalError(`Workflow exceeded maximum queue deliveries (${metadata.attempt}/${maxQueueDeliveries})`);
				encryptionKey = await getEncryptionKey();
				dehydratedError = await dehydrateRunError(err, runId, encryptionKey);
				if (await orchestrator.writeMaxDeliveriesFailure(world, runId, {
					error: dehydratedError,
					errorCode: RUN_ERROR_CODES.MAX_DELIVERIES_EXCEEDED
				}, requestId) === "superseded") {
					runLogger.warn("Max-deliveries failure refused by the in-band fence; retrying via queue redelivery", { attempt: metadata.attempt });
					throw fenceRefused;
				}
			} catch (err) {
				if (err === fenceRefused) throw err;
				if (EntityConflictError.is(err) || RunExpiredError.is(err)) return;
				if (isRetryableWorldError(err)) {
					runLogger.warn("Transient error marking run as failed after max deliveries, retrying via queue redelivery", {
						attempt: metadata.attempt,
						errorName: err instanceof Error ? err.name : "UnknownError",
						errorMessage: err instanceof Error ? err.message : String(err)
					});
					throw err;
				}
				runLogger.error(`Failed to mark run as failed after ${metadata.attempt} delivery attempts. A persistent error is preventing the run from being terminated. The run will remain in its current state until manually resolved. This is most likely due to a persistent outage of the workflow backend or a bug in the workflow runtime and should be reported to the Workflow team.`, {
					attempt: metadata.attempt,
					errorName: err instanceof Error ? err.name : "UnknownError",
					errorMessage: err instanceof Error ? err.message : String(err),
					errorStack: err instanceof Error ? err.stack : void 0
				});
				return;
			}
			dispatchRunFailedHooks(runId, workflowName, dehydratedError, encryptionKey, RUN_ERROR_CODES.MAX_DELIVERIES_EXCEEDED);
			return;
		}
		const traceMode = getWorkflowTraceMode();
		const nextTraceCarrier = () => getNextTraceCarrier(traceMode, traceContext);
		const spanLinks = await buildInvocationSpanLinks(traceMode, traceContext);
		const replayBudget = new ReplayBudget();
		const parentTraceCarrier = traceMode === "continuous" ? traceContext : void 0;
		const spanKind = await getSpanKind("CONSUMER");
		return await withTraceContext(parentTraceCarrier, async () => {
			return await withWorkflowBaggage({
				workflowRunId: runId,
				workflowName
			}, async () => {
				const world = await trace("workflow.route.get_world", async () => getWorld());
				if (refuseCrossEnvironmentDelivery({
					world,
					runInput,
					runId,
					runLogger
				})) return;
				await warnOnDeploymentPinningMismatch({
					world,
					runInput,
					runId,
					runLogger
				});
				return trace(`workflow.execute ${workflowDisplayName(workflowName)}`, {
					kind: spanKind,
					links: spanLinks
				}, async (span) => {
					span?.setAttributes({
						...WorkflowName(workflowName),
						...WorkflowOperation("execute_v2"),
						...MessagingSystem("vercel-queue"),
						...MessagingDestinationName(metadata.queueName),
						...MessagingMessageId(metadata.messageId),
						...MessagingOperationType("process"),
						...getQueueOverhead({ requestedAt }),
						...WorkflowRunId(runId),
						...WorkflowTracePropagated(!!traceContext),
						...WorkflowTraceMode(traceMode),
						...WorkflowRunSpecVersion(runSpec.specVersion),
						...WorkflowDeliveryAttempt(metadata.attempt),
						...metadata.deliveryCount !== void 0 ? WorkflowDeliveryCount(metadata.deliveryCount) : {}
					});
					return orchestrator.runDelivery({
						message,
						metadata,
						activity,
						workflowCode,
						namespace,
						world,
						span,
						runLogger,
						workflowName,
						requestId,
						resumeTracking,
						nextTraceCarrier,
						replayBudget,
						prefetchedRun: runSpec.run,
						runSpecVersion: runSpec.specVersion
					});
				});
			});
		});
	}));
	let cachedHandler;
	let invocationCount = 0;
	const entrypointCreatedAt = Date.now();
	const routeModuleBodyInitMs = typeof options?.routeModuleBodyStartedAt === "number" ? entrypointCreatedAt - options.routeModuleBodyStartedAt : void 0;
	return withHealthCheck(async (req) => {
		invocationCount += 1;
		const handlerCached = cachedHandler !== void 0;
		const spanKind = await getSpanKind("SERVER");
		return trace("workflow.route.flow", {
			kind: spanKind,
			attributes: {
				...WorkflowRouteType("flow"),
				...FaasInstance(COMPUTE_INSTANCE_ID),
				...WorkflowRouteHandlerCached(handlerCached),
				...WorkflowRouteInvocationCount(invocationCount),
				...WorkflowRouteEntrypointAgeMs(Date.now() - entrypointCreatedAt),
				...routeModuleBodyInitMs === void 0 ? {} : WorkflowRouteModuleBodyInitMs(routeModuleBodyInitMs),
				...HttpRequestMethod(req.method),
				...HttpRoute("/.well-known/workflow/v1/flow")
			}
		}, async (span) => {
			if (!cachedHandler) cachedHandler = await trace("workflow.route.init", async () => {
				const worldHandlers = await trace("workflow.route.get_world_handlers", async () => getWorld());
				return handler(worldHandlers);
			});
			const response = await cachedHandler(req);
			if (response instanceof Response) span?.setAttributes(HttpResponseStatusCode(response.status));
			return response;
		});
	});
}
export { workflowEntrypoint };
