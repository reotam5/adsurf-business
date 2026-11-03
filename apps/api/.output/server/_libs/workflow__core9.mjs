import { createRequire as __wkfCreateRequire } from "node:module";
if (typeof require === "undefined") globalThis.require = __wkfCreateRequire(import.meta.url);
import { FatalError, InBandSupersededError, RUN_ERROR_CODES, RetryableError, RunExpiredError, SerializationError, ThrottleError, TooEarlyError, WorkflowRuntimeError, WorkflowWorldError, globalSingleton, pluralize } from "./@ai-sdk/workflow+[2...].mjs";
import { ErrorCategory, ErrorRetryable, ErrorType, QueueDeserializeTimeMs, QueueExecutionTimeMs, QueueSerializeTimeMs, StepArgumentsCount, StepAttempt, StepErrorMessage, StepErrorName, StepFatalError, StepFinalSchedulingReplayMs, StepId, StepLatencyOptimizations, StepMaxRetries, StepName, StepResultType, StepRetryExhausted, StepRetryTimeoutSeconds, StepRetryWillRetry, StepRsfsMs, StepStartStrategy, StepStatus, StepStsoMs, StepTtfsMs, WorkflowName, WorkflowRunId, assertWorldSupportsInBandFence, cancelAbortReaders, contextStorage, createWorkflowBaseUrl, dehydrateStepError, dehydrateStepReturnValue, formatSerializationError, getStepFunction, hydrateStepArguments, isOptimisticInlineStartExplicitlyDisabled, memoizeEncryptionKey, queueMessages, recordStepExecutionDuration, runDispatchContext, runtimeLogger, safeWaitUntil, stepDispatchIdempotencyKey, stepDisplayName, stepLogger, trace } from "./@ai-sdk/workflow+[3...].mjs";
import { eventIdToSlot } from "./ulid+workflow__world+zod.mjs";
import { COMPUTE_INSTANCE_ID, computeResumeTtrAttributes, computeStepLatencyEventData, getErrorName, getErrorStack, getPortLazy, getWaitContinuationMaxDelaySeconds, isClientDisconnectError, isUnserializableStepInputPlaceholder, normalizeUnknownError, promoteAbortErrorToFatal, runSingleFlight, setErrorStack, settleReleasedStepStreams } from "./@workflow/core+[...].mjs";
import { creationBatchBytes } from "./workflow__core6.mjs";
import { types } from "node:util";
// ../../node_modules/@workflow/core/dist/runtime/spec9/log-state.js
/**
* The creation a step event records: a `step_created`, or a creation-bearing
* `step_started`. A single-orchestrator run (spec >= 9) records an inline
* step by its first `step_started` alone, with what a `step_created` carries
* (stepName, workflowName, input, `inline: true`), less `creatorMessageId`. It is
* told apart by `inline: true`, which no other start carries: a replay page
* may omit the start's input.
*/
function stepCreationOf(event) {
	if (event.eventType === "step_created") return {
		stepName: event.eventData.stepName,
		inline: event.eventData.inline === true,
		creatorMessageId: event.eventData.creatorMessageId
	};
	if (event.eventType === "step_started" && event.eventData?.inline === true && event.eventData.stepName !== void 0) return {
		stepName: event.eventData.stepName,
		inline: true
	};
}
function analyzeLogSteps(events) {
	const steps = /* @__PURE__ */ new Map();
	const retried = /* @__PURE__ */ new Set();
	for (const event of events) {
		const cid = event.correlationId;
		if (!cid) continue;
		if (!steps.has(cid)) {
			const creation = stepCreationOf(event);
			if (creation) steps.set(cid, {
				correlationId: cid,
				stepName: creation.stepName,
				createdEventId: event.eventId,
				...event.eventType === "step_created" ? { createdAt: new Date(event.createdAt) } : {},
				inline: creation.inline,
				starts: 0,
				terminal: false,
				lastIsRetrying: false,
				runnableInline: false
			});
		}
		if (event.eventType === "step_created") continue;
		const step = steps.get(cid);
		if (!step || step.terminal) continue;
		switch (event.eventType) {
			case "step_started":
				step.starts++;
				step.firstStartedAt ??= new Date(event.createdAt);
				step.lastIsRetrying = false;
				break;
			case "step_retrying":
				step.lastIsRetrying = true;
				retried.add(cid);
				break;
			case "step_completed":
			case "step_failed": step.terminal = true;
		}
	}
	const out = [...steps.values()];
	for (const step of out) step.runnableInline = step.inline && !step.terminal && !retried.has(step.correlationId);
	return out;
}
/**
* Whether the run waits on work that happens outside its orchestrator: an
* open hook (created, not disposed), or a step running from its own message
* that has no outcome yet. That is a background step, or an inline step that
* retried: an inline step's retry moves it to its own message, which runs
* every later attempt.
*
* Any open hook counts, however rarely it is resumed: a run that keeps a hook
* open for its whole life (a cancel or approval hook beside a polling loop)
* makes every pass that finds nothing to run linger, even one that just
* armed a timer much longer than the linger window.
*/
function awaitsExternalWork(events) {
	const openHooks = /* @__PURE__ */ new Set();
	const retried = /* @__PURE__ */ new Set();
	for (const event of events) {
		if (!event.correlationId) continue;
		if (event.eventType === "hook_created") openHooks.add(event.correlationId);
		else if (event.eventType === "hook_disposed") openHooks.delete(event.correlationId);
		else if (event.eventType === "step_retrying") retried.add(event.correlationId);
	}
	if (openHooks.size > 0) return true;
	return analyzeLogSteps(events).some((step) => !step.terminal && (!step.inline || retried.has(step.correlationId)));
}
function openWaits(events) {
	const completed = /* @__PURE__ */ new Set();
	for (const event of events) if (event.eventType === "wait_completed" && event.correlationId) completed.add(event.correlationId);
	const seen = /* @__PURE__ */ new Set();
	const out = [];
	for (const event of events) {
		if (event.eventType !== "wait_created" || !event.correlationId) continue;
		if (completed.has(event.correlationId) || seen.has(event.correlationId)) continue;
		seen.add(event.correlationId);
		const resumeAt = new Date(event.eventData.resumeAt);
		out.push({
			correlationId: event.correlationId,
			resumeAt,
			resumeAtMs: resumeAt.getTime(),
			event
		});
	}
	return out;
}
/**
* Open waits whose deadline has passed, and open waits named in `wakeUp`
* (`run.wakeUp()`), whatever their deadline.
*/
function dueWaits(events, nowMs, wakeUp) {
	return openWaits(events).filter((wait) => wait.resumeAtMs <= nowMs || wakeUp?.has(wait.correlationId));
}
/** The earliest open wait's deadline, as `ConsumedPosition` fields. */
function nextTimerAt(events) {
	let earliest;
	for (const wait of openWaits(events)) if (earliest === void 0 || wait.resumeAtMs < earliest) earliest = wait.resumeAtMs;
	return earliest === void 0 ? {} : { nextTimerAtMs: earliest };
}
/**
* A step message's `stepCreatedAt`, as epoch ms: the creation time of a
* step whose message starts at attempt 1, which its handler passes on that
* attempt's `step_started`. Left off a retry's message (a step start latency
* metric covers only the first attempt) and when the time is not known.
*/
function stepCreatedAtField(step) {
	if (step.stepAttempt !== void 0 && step.stepAttempt > 1) return {};
	const ms = step.stepCreatedAt?.getTime();
	return ms !== void 0 && Number.isFinite(ms) ? { stepCreatedAt: ms } : {};
}
/**
* How old a step's last send may be for an orchestrator delivery to send its
* message again: {@link STEP_RESEND_DEDUPE_MARGIN_MS} inside the shortest
* time every World deduplicates a step's stable idempotency key
* (`QUEUE_MIN_STEP_KEY_DEDUPE_WINDOW_MS` in `@workflow/world`;
* `stepDispatchIdempotencyKey`). A send this young is deduped against the
* step's first message while that message lives, so a re-send never creates
* a second live message, which would be a second owner of the step's body.
* Nothing on the write path refuses a second `step_started` of a step that
* is still running, so this bound is what keeps a re-send from duplicating
* one. A re-send that reaches the queue after the step's message ended is
* marked (`stepResent`), and its first delivery reads the log and finds the
* step's outcome.
*/
const STEP_RESEND_MAX_AGE_MS = 828e5;
/**
* Background steps this orchestrator delivery must enqueue again.
*
* A background step's message is enqueued once, right after its
* `step_created` commits. A delivery that dies between the commit and the
* enqueue leaves the step with no message, and nothing in the log says so.
* So every orchestrator delivery that is not the first delivery of its
* message (`deliveryCount` above 1: a redelivery after a crash, a lapsed
* lease or a rejection, a handoff continuation, a coalesced re-run, or a
* World that reports no count) re-sends every background step that has a
* `step_created` and no `step_started`, whichever delivery created it, once
* per invocation (see {@link invocationResends}). The queue guarantees such
* a delivery happens after any delivery that died: the dead delivery's
* message is redelivered, or coalesced into a running delivery, whose re-run
* reports the next count. A re-send keeps the step's stable idempotency key,
* so one whose first message still lives is deduped; a step created more
* than {@link STEP_RESEND_MAX_AGE_MS} ago is left alone (`tooOld`), because
* past the dedupe window a second message would be a second owner of its
* body.
*
* Inline steps are never enqueued here, with one exception: an inline step
* whose last event is the `step_retrying` that moved it to the background.
* The orchestrator delivery that ran the failed attempt writes it and stamps
* it with its own message (`creatorMessageId`, see
* {@link withRetryCreator}). A delivery that dies between that write and the
* enqueue of the step's retry message leaves the step with no message, and
* the orchestrator never runs it inline again (its retry belongs to its own
* message), so the same rule as a background step's creation closes the
* window: any orchestrator delivery that is not its message's first re-sends
* it, whichever delivery wrote the `step_retrying`, within the same age bound
* counted from that write. A `step_retrying` the step's own message wrote (a
* later attempt) carries no creator: that message stays unacknowledged until
* the step ends, so no orchestrator re-sends it. Nor does one from a log
* written before the stamp existed.
*
* `recovery` is a delivery of a message a World sent after it lost its
* queue (`reenqueueActiveRuns` with `queueLost`, world-local after a
* restart): every step message died with the queue, along with its dedupe
* state, so the delivery also re-sends steps that started and have no
* outcome, inline steps whose retry moved to the background included, and
* applies no age bound.
*/
function stepsToReenqueue(params) {
	const { events, deliveryCount, nowMs, exclude } = params;
	const recovery = params.recovery === true;
	const out = {
		resend: [],
		tooOld: []
	};
	if (!recovery && deliveryCount === 1) return out;
	const steps = /* @__PURE__ */ new Map();
	for (const event of events) {
		const cid = event.correlationId;
		if (!cid) continue;
		if (!steps.has(cid)) {
			const creation = stepCreationOf(event);
			if (creation) steps.set(cid, {
				inline: creation.inline,
				createdAtMs: eventTimeMs(event),
				started: false,
				terminal: false,
				retried: false,
				lastIsRetrying: false
			});
		}
		switch (event.eventType) {
			case "step_started": {
				const step = steps.get(cid);
				if (step) {
					step.started = true;
					step.lastIsRetrying = false;
					step.retryCreator = void 0;
				}
				break;
			}
			case "step_retrying": {
				const step = steps.get(cid);
				if (step) {
					step.retried = true;
					step.lastIsRetrying = true;
					step.retryCreator = retryCreatorMessageId(event);
					step.retriedAtMs = eventTimeMs(event);
				}
				break;
			}
			case "step_completed":
			case "step_failed": {
				const step = steps.get(cid);
				if (step) step.terminal = true;
				break;
			}
		}
	}
	for (const [cid, step] of steps) {
		if (step.terminal || exclude?.has(cid)) continue;
		if (recovery) {
			if (!step.inline || step.retried) out.resend.push(cid);
			continue;
		}
		let sentAtMs;
		if (!step.inline) {
			if (!step.started) sentAtMs = step.createdAtMs;
		} else if (step.lastIsRetrying && step.retryCreator !== void 0) sentAtMs = step.retriedAtMs;
		if (sentAtMs === void 0) continue;
		if (!(nowMs - sentAtMs < STEP_RESEND_MAX_AGE_MS)) {
			out.tooOld.push(cid);
			continue;
		}
		out.resend.push(cid);
	}
	return out;
}
/**
* Whether an orchestrator delivery passes the re-send gate of
* {@link stepsToReenqueue}: it is not the first delivery of its message, or
* the World cannot say, or it is a recovery delivery.
*/
function passesResendGate(params) {
	return params.recovery === true || params.deliveryCount !== 1;
}
const invocations = /* @__PURE__ */ new Map();
const MAX_TRACKED_INVOCATIONS = 1e3;
/**
* The re-send state of the invocation a delivery runs in. Coalesced re-runs
* of a delivery share the function invocation that ran it, which a World
* reports as `invocationStartedAt` (see `Queue.createQueueHandler`): they
* share this state, keyed by run, message and invocation start. Without
* `invocationStartedAt` every delivery is an invocation of its own. Bounded:
* the oldest invocation is forgotten past {@link MAX_TRACKED_INVOCATIONS}.
*/
function invocationResends(params) {
	const fresh = () => ({
		sent: /* @__PURE__ */ new Set(),
		tooOld: /* @__PURE__ */ new Set(),
		swept: false
	});
	if (params.invocationStartedAt === void 0) return fresh();
	const key = `${params.runId}|${params.messageId}|${params.invocationStartedAt}`;
	let state = invocations.get(key);
	if (!state) {
		state = fresh();
		invocations.set(key, state);
		if (invocations.size > MAX_TRACKED_INVOCATIONS) {
			const oldest = invocations.keys().next().value;
			if (oldest !== void 0) invocations.delete(oldest);
		}
	}
	return state;
}
function eventTimeMs(event) {
	const ms = +new Date(event.createdAt);
	return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}
/**
* `data` with this orchestrator delivery's message (`messageId`) stamped as
* the creator when it is a `step_retrying`: the write that moves an inline
* step's retry to the background, which any later orchestrator delivery that
* is not its message's first may re-send (see {@link stepsToReenqueue}). Any
* other event is returned as is.
*/
function withRetryCreator(data, messageId) {
	if (data.eventType !== "step_retrying" || messageId === void 0) return data;
	return {
		...data,
		eventData: {
			...data.eventData,
			creatorMessageId: messageId
		}
	};
}
function retryCreatorMessageId(event) {
	const creator = event.eventData?.creatorMessageId;
	return typeof creator === "string" ? creator : void 0;
}
/**
* The wait chains whose timers this orchestrator delivery arms, each named
* by its creator: the message whose delivery wrote the chain's
* `wait_created` events (`creatorMessageId`). A delivery that creates
* several waits arms only the earliest (see {@link waitTimersToArm}), so the
* rest of its chain waits for whoever completes that one.
*
* A delivery owns:
*
* - its own message's chain: the waits its message created (on a
*   redelivery, in an earlier delivery of it), and those it is about to
*   write;
* - the chain of every wait whose `wait_completed` it committed
*   (`completedWaits`), whatever message it is. The delivery that completes
*   a wait is the only one that knows the chain needs its next timer: the
*   completing delivery may be a hook or step wake into which the queue
*   coalesced the wait's timer, and a coalesced timer is never delivered;
* - on a redelivery of a timer message (`timerFor`, a crash or a rejected
*   delivery), that timer's chain: an earlier delivery of the message may
*   have completed the wait and died before it armed the next one.
*
* Every other delivery leaves a chain alone, so timer messages do not pile
* up across suspensions. A late or duplicate timer finds its wait completed
* and arms nothing.
*/
function ownedWaitChains(params) {
	const { events, messageId, completedWaits, timerFor, redelivery } = params;
	const owned = /* @__PURE__ */ new Set([messageId]);
	const creatorOf = (correlationId) => waitCreatorMessageId(events.find((event) => event.eventType === "wait_created" && event.correlationId === correlationId));
	for (const correlationId of completedWaits) {
		const creator = creatorOf(correlationId);
		if (creator !== void 0) owned.add(creator);
	}
	if (redelivery && timerFor !== void 0) {
		const creator = creatorOf(timerFor);
		if (creator !== void 0) owned.add(creator);
	}
	return owned;
}
/**
* Whether this orchestrator delivery may arm the timer of the open wait
* `correlationId`: the wait is in a chain it owns
* ({@link ownedWaitChains}), it is about to write the wait, or it is the
* wait's own timer delivery, which arrived before the wait was due (a timer
* is delivered a little early under clock skew) and re-arms what is left.
*/
function schedulesWaitTimer(params) {
	const { wait, correlationId, timerFor, ownedChains } = params;
	if (timerFor === correlationId) return true;
	if (wait === void 0) return true;
	const creator = waitCreatorMessageId(wait);
	return creator !== void 0 && ownedChains.has(creator);
}
/**
* The timers a delivery sends before it commits the `wait_completed` of each
* wait in `completing`: for each, the earliest open wait of its chain that
* is not being completed too. A chain's next timer is otherwise armed only
* by a delivery that holds the completion in memory (`ownedWaitChains`), so
* a delivery that commits the completion and fails before the send would
* leave the chain with no timer: its redelivery no longer knows it
* completed the wait, and the queue may coalesce that redelivery into a
* delivery that owns no chain. Sent first, the timer is either out before
* the completion commits, or the send failed, nothing committed, and the
* redelivery finds the wait still open and due and decides again. A
* duplicate timer is deduplicated by its hop's key, or finds its wait open
* and re-arms what is left, or completed and arms nothing.
*
* A timer delivery completing its own wait counts like any other: the
* redelivery of a timer owns its chain (`ownedWaitChains`), but a
* redelivery the queue coalesces into another delivery is never made. A
* wait with no recorded creator is left out: no delivery owns its chain.
*/
function chainTimersBeforeCompletion(params) {
	const { openWaits } = params;
	const completing = new Set(params.completing);
	const next = /* @__PURE__ */ new Map();
	for (const correlationId of completing) {
		const creator = waitCreatorMessageId(openWaits.find((wait) => wait.correlationId === correlationId)?.event);
		if (creator === void 0 || next.has(creator)) continue;
		let earliest;
		for (const wait of openWaits) {
			if (completing.has(wait.correlationId)) continue;
			if (waitCreatorMessageId(wait.event) !== creator) continue;
			if (!earliest || wait.resumeAtMs < earliest.resumeAtMs) earliest = wait;
		}
		if (earliest) next.set(creator, earliest);
	}
	return [...next.values()];
}
/**
* The waits whose timers to arm, out of the open waits a delivery may arm
* ({@link schedulesWaitTimer}): the earliest of each chain, and the wait a
* timer delivery is for (`timerFor`). A wait not in the log yet is in the
* chain of `messageId`.
*
* A delivery that completes a wait of a chain sends the chain's next timer
* before the completion commits ({@link chainTimersBeforeCompletion}), so a
* failure after the commit leaves the chain armed.
*/
function waitTimersToArm(waits, messageId, timerFor) {
	const earliest = /* @__PURE__ */ new Map();
	const out = [];
	for (const wait of waits) {
		if (wait.correlationId === timerFor) out.push(wait);
		const chain = waitCreatorMessageId(wait.event) ?? messageId;
		const current = earliest.get(chain);
		if (!current || wait.resumeAtMs < current.resumeAtMs) earliest.set(chain, wait);
	}
	for (const wait of earliest.values()) if (!out.includes(wait)) out.push(wait);
	return out;
}
/** The message whose invocation wrote `wait`'s `wait_created`, if recorded. */
function waitCreatorMessageId(wait) {
	return wait?.eventType === "wait_created" ? wait.eventData.creatorMessageId : void 0;
}
// ../../node_modules/@workflow/core/dist/runtime/spec9/in-band-writer.js
/**
* Thrown by an {@link InBandWriter} once the World has refused one of its
* writes as superseded, for that write and for every write after it. The
* orchestrator delivery that sees it stops writing and stops starting inline
* step bodies, sends the queue messages its own committed writes still owe
* (see {@link InBandWriter.onAccepted}), and asks for a redelivery of its own
* message (`{ timeoutSeconds: 1 }`) instead of acknowledging it. The
* redelivery is counted as an attempt.
*
* The refusal does not say that another writer is running. The World
* refuses a write whose expected count is stale, which happens when another
* orchestrator wrote in-band, when the World sealed this writer's own
* position because its write outlived the World's staleness bound, or when
* an earlier write of this writer was refused after the World had allocated
* its position. The redelivery covers the cases with no other writer, and
* re-sends whatever a delivery that died left unsent.
*/
var OrchestratorSupersededError = class extends Error {
	cause;
	constructor(cause) {
		super("This orchestrator invocation was superseded by another invocation of the same run");
		this.cause = cause;
		this.name = "OrchestratorSupersededError";
	}
	static is(value) {
		return value instanceof Error && value.name === "OrchestratorSupersededError";
	}
};
/**
* Refusals a World makes before it writes anything, recognized by name as
* well as by status: a World that keeps step or hook state (world-local,
* world-postgres) throws these without an HTTP status.
*/
const REFUSAL_ERROR_NAMES = /* @__PURE__ */ new Set([
	"EntityConflictError",
	"RunExpiredError",
	"HookNotFoundError",
	"TooEarlyError",
	"ThrottleError",
	"WorkflowRunNotFoundError",
	"AttributeValidationError"
]);
function isDefiniteRefusal(error) {
	if (typeof error !== "object" || error === null) return false;
	const name = error.name;
	if (typeof name === "string" && REFUSAL_ERROR_NAMES.has(name)) return true;
	const status = error.status;
	return typeof status === "number" && status >= 400 && status < 500;
}
/**
* The fence snapshot a full log load hands the {@link InBandWriter}.
*
* Every page of a single-orchestrator run's log carries one
* (`EventListResponse.snapshot`). The one case without it is a resilient
* start: `run_created` never landed, so there is no run and the load is empty.
* The delivery's first in-band write, `run_started` carrying the creation
* data, follows the creation the World performs for it, which holds the run's
* first in-band position, so the count is 1.
*
* A non-empty log without a snapshot means the World broke the contract, and
* this throws a World contract error, which fails the run instead of writing
* without the fence.
*/
function requireLoadSnapshot(runId, loaded) {
	if (loaded.snapshot) return loaded.snapshot;
	if (loaded.events.length === 0) return RESILIENT_START_SNAPSHOT;
	throw new WorkflowWorldError(`The World returned no in-band fence snapshot (\`snapshot: { seq, seqInBand }\`) with the event log of run "${runId}". A World that drives spec 9 runs must return it on their logs; see \`WorldCapabilities.inBandFence\`.`, { code: RUN_ERROR_CODES.WORLD_CONTRACT_ERROR });
}
/** {@link requireLoadSnapshot}'s answer for a run that does not exist yet. */
const RESILIENT_START_SNAPSHOT = Object.freeze({
	seq: 0,
	seqInBand: 1
});
/**
* Writes the orchestrator's in-band events and keeps its count of in-band
* positions.
*
* - The count starts from the first page's `snapshot.seqInBand` of the
*   delivery's full log load ({@link adoptSnapshot}), never from counting
*   events: a count cannot say which positions were in-band.
* - It advances by the number of positions each accepted write allocated,
*   as the World reports it (`allocated`). A World that does not report it
*   is assumed to allocate 1 per create and the whole block per batch,
*   except for an event answered at a slot this writer already knew: that
*   is an idempotent replay, which allocated nothing.
* - Writes are serialized. Two concurrent in-band writes would both carry the
*   same expected count and the second would be refused, so a fan-out goes
*   through {@link createBatch} or waits its turn.
* - Run-ahead writes ({@link createAhead}, {@link createBatchAhead}) that queue
*   up behind a write in flight coalesce: when their turn comes they go out
*   together as one batch, in the order they were made, with one fence check,
*   so a pipeline of speculative steps costs one round trip per turn rather
*   than one per write. Any other write closes the group, so it never
*   reorders writes. Each write's result is its slice of the batch, checked
*   in order; a refusal or a failed check stops the writer for every write
*   behind it, as it does for a required write. A batch on a spec >= 9 run is
*   not atomic, but every World orders it per entity (see `Storage.events`):
*   it refuses a step's outcome behind its refused creation itself, so a
*   group may carry several writes for one step. A group stays within
*   {@link MAX_BATCH_EVENTS} events and, counted as a creation batch is,
*   {@link MAX_IN_BAND_CREATION_BATCH_BYTES} bytes: a World refuses an
*   oversized batch whole.
* - The first refusal stops the writer for good: every later write throws
*   {@link OrchestratorSupersededError} without reaching the World. The value
*   the error carries is never adopted.
* - A write that fails without a definite answer (a transport error, a 5xx)
*   may or may not have allocated positions, so the count is no longer
*   known. The writer stops in the same way and the error propagates, so the
*   delivery is retried and loads the log afresh. A definite refusal (any
*   other 4xx) leaves the count as it was.
* - In-band writes on a spec >= 9 run all go through one writer per delivery.
*   A write made outside it would move the World's count without this one
*   knowing, and the next write here would be refused.
*
* The runtime drives a spec 9 run only on a World that implements the fence
* (`WorldCapabilities.inBandFence`), so the writer always sends an expected
* count. A write before any snapshot was
* adopted is a runtime bug, and fails without reaching the World.
*/
var InBandWriter = class {
	world;
	runId;
	expected;
	/**
	* Highest slot this writer knows is allocated: the load snapshot's `seq`,
	* raised by the slots of its own accepted writes. Used to tell a write
	* that allocated nothing (an idempotent replay answered with the existing
	* event) from one that allocated, and as the fallback `eventCount`.
	*/
	knownMaxSlot = 0;
	/** `snapshot.seq` of the last full load: an understated position. */
	loadedSlot;
	/**
	* Every event at or below this slot has reached this writer: through a
	* full load, or the complete skipped-slot report of an accepted write
	* (see {@link sendPosition}).
	*/
	completeThrough = 0;
	stoppedBy;
	stopped = false;
	/**
	* Set by {@link stopDecisions}: the error every write it does not allow
	* fails with, and the test of what it still allows.
	*/
	decisionsStop;
	/**
	* Run-ahead writes waiting for their turn, sent together as one batch when
	* it comes. Closed (unset) once the turn starts or another write queues.
	*/
	openGroup;
	tail = Promise.resolve();
	/**
	* Called with every event a write of this writer committed, in commit
	* order, before the write's own checks run: a run-ahead write that fails
	* its check, or a batch whose later items were refused, still committed
	* these. The delivery keeps from them what it owes the queue (a
	* background step's message, a wait's timer) until it sends it.
	*/
	onAccepted;
	/** Throws for a World that does not declare the fence. */
	constructor(world, runId) {
		this.world = world;
		this.runId = runId;
		assertWorldSupportsInBandFence(world);
	}
	accepted(event) {
		if (event) this.onAccepted?.(event);
	}
	/**
	* Take the snapshot of a full load (see {@link requireLoadSnapshot}). Later
	* full loads replace it.
	*/
	adoptSnapshot(snapshot) {
		if (this.stopped) return;
		this.expected = snapshot.seqInBand;
		this.loadedSlot = snapshot.seq;
		this.completeThrough = snapshot.seq;
		this.knownMaxSlot = Math.max(this.knownMaxSlot, snapshot.seq);
	}
	/** Whether a snapshot was adopted, so the writer has a count to send. */
	get hasSnapshot() {
		return this.expected !== void 0;
	}
	/** Whether a refusal or an unknown allocation stopped this writer. */
	get isStopped() {
		return this.stopped;
	}
	/**
	* Stops the writer for every write `mayStillWrite` does not allow, and keeps
	* sending the ones it does, in order. Used when the run's path may have
	* changed under decisions this delivery made ahead of their writes: those
	* decisions must not reach the World, while the outcome of a step whose
	* body already ran is a fact about that body and still can. Every refused
	* write, and {@link assertActive}, throws `error`. A later {@link halt} or
	* failed write still stops the writer for good.
	*/
	stopDecisions(error, mayStillWrite) {
		if (this.stopped || this.decisionsStop) return;
		this.decisionsStop = {
			error,
			mayStillWrite
		};
	}
	/** Throws when the writer may not send these events. */
	assertMayWrite(events) {
		if (this.stopped) this.assertActive();
		if (this.decisionsStop && !this.decisionsStop.mayStillWrite(events)) throw this.decisionsStop.error;
	}
	/** Whether the stop came from a fence refusal. */
	get isSuperseded() {
		return this.stopped && InBandSupersededError.is(this.stoppedBy);
	}
	/** Whether the World can take a batch write. */
	get supportsBatch() {
		return typeof this.world.events.createBatch === "function";
	}
	/** The current expected count, for diagnostics and tests. */
	get expectedSeqInBand() {
		return this.expected;
	}
	/**
	* Throws when the writer has stopped; call before starting an inline body.
	* See the comment inside for which error.
	*/
	assertActive() {
		if (!this.stopped) {
			if (this.decisionsStop) throw this.decisionsStop.error;
			return;
		}
		if (InBandSupersededError.is(this.stoppedBy)) throw new OrchestratorSupersededError(this.stoppedBy);
		throw this.stoppedBy;
	}
	create(data, params) {
		return this.write(data, params, false);
	}
	/**
	* A write every later write of this delivery depends on: turbo mode's
	* backgrounded `run_started`. Writes queue behind it like any other, but
	* any failure stops the writer, a definite refusal included, so nothing
	* this delivery writes afterwards reaches the World, and
	* {@link assertActive} refuses to start further inline bodies. The later
	* writes and {@link assertActive} throw this write's error.
	*/
	createRequired(data, params, verify) {
		return this.write(data, params, true, verify);
	}
	/**
	* The slot the next write would take if no other writer appends first:
	* one past every position this writer knows is allocated, including the
	* writes still queued in it. Run-ahead places a speculative event there.
	*/
	predictNextSlot() {
		return this.knownMaxSlot + this.pendingPositions + 1;
	}
	/** A position another writer took, seen in a load, a report or the feed. */
	observeSlot(slot) {
		if (slot > this.knownMaxSlot) this.knownMaxSlot = slot;
	}
	/**
	* Stops the writer for good with `error`, as a failed write would: every
	* later write and {@link assertActive} throw it.
	*/
	halt(error) {
		if (this.stopped) return;
		this.stopped = true;
		this.stoppedBy = error;
	}
	/** The error that stopped the writer, if it stopped. */
	get stopCause() {
		return this.stoppedBy;
	}
	/**
	* Runs `read` in the writer's queue: after every write queued before it has
	* settled (its position counted or refused), and before any write queued
	* after it is sent. A full load reads the run's in-band count and adopts it
	* ({@link adoptSnapshot}) inside one, so no write commits between the read
	* and the adoption and is then counted twice, or not at all. Waiting for
	* {@link idle} first is not enough: a write queued while the read is in
	* flight would be sent beside it.
	*/
	exclusive(read) {
		return this.serialize(0, read);
	}
	/** Resolves once every write queued so far has settled. */
	idle() {
		return this.tail.then(() => {});
	}
	write(data, params, required, verify) {
		return this.serialize(1, () => this.sendSingle(data, params, required, verify));
	}
	async sendSingle(data, params, required, verify) {
		{
			this.assertMayWrite([data]);
			const knownAtSend = this.knownMaxSlot;
			let result;
			try {
				const position = this.sendPosition(params?.eventCount);
				const written = await this.world.events.create(this.runId, data, {
					...params,
					...position,
					...this.fenceParams()
				});
				this.noteComplete(position, written, [written.event]);
				const inferred = this.allocatedBy([written.event], knownAtSend);
				const allocated = written.allocated ?? inferred;
				this.advance(allocated);
				result = written.event ? {
					...written,
					event: withWrittenEventData(written.event, data, allocated > 0)
				} : written;
			} catch (error) {
				throw this.stop(error, required);
			}
			this.accepted(result.event);
			if (verify) try {
				verify(result);
			} catch (error) {
				throw this.stop(error, true);
			}
			return result;
		}
	}
	createBatch(events, params) {
		return this.writeBatch(events, params, false);
	}
	/**
	* {@link createBatch} as a required write (see {@link createRequired}):
	* any failure stops the writer, and `verify` checks the result before any
	* later write is sent.
	*/
	createBatchRequired(events, params, verify) {
		return this.writeBatch(events, params, true, verify);
	}
	/**
	* A run-ahead write: a required write (see {@link createRequired}) that may
	* coalesce with the run-ahead writes queued next to it. `verify` checks the
	* accepted write before any later write is sent.
	*/
	createAhead(data, params, verify) {
		if (!this.supportsBatch) return this.createRequired(data, params, verify);
		return this.enqueueAhead({
			kind: "single",
			events: [{
				event: data,
				...params.occurredAt !== void 0 ? { occurredAt: new Date(params.occurredAt) } : {},
				...params.computeInstanceId !== void 0 ? { computeInstanceId: params.computeInstanceId } : {}
			}],
			params,
			verify
		});
	}
	/**
	* A run-ahead batch: {@link createBatchRequired} that may coalesce with the
	* run-ahead writes queued next to it.
	*/
	createBatchAhead(events, params, verify) {
		if (!this.supportsBatch) return this.createBatchRequired(events, params, verify);
		return this.enqueueAhead({
			kind: "batch",
			events,
			params,
			verify
		});
	}
	enqueueAhead(write) {
		return new Promise((resolve, reject) => {
			const member = {
				...write,
				resolve,
				reject
			};
			this.pendingPositions += member.events.length;
			if (this.openGroup && groupSize(this.openGroup) + member.events.length <= 16 && groupBytes(this.openGroup) + groupBytes([member]) <= 524288) {
				this.openGroup.push(member);
				return;
			}
			const group = [member];
			this.serialize(0, () => this.sendGroup(group)).catch(() => {});
			this.openGroup = group;
		});
	}
	/** Sends a group of run-ahead writes as one batch and splits the result. */
	async sendGroup(all) {
		if (this.openGroup === all) this.openGroup = void 0;
		const total = all.reduce((sum, write) => sum + write.events.length, 0);
		try {
			const group = [];
			for (const write of all) try {
				this.assertMayWrite(write.events.map(({ event }) => event));
				group.push(write);
			} catch (error) {
				write.reject(error);
			}
			if (group.length === 0) return;
			const first = group[0];
			if (group.length === 1 && first.kind === "single") {
				try {
					first.resolve(await this.sendSingle(first.events[0].event, first.params, true, first.verify));
				} catch (error) {
					first.reject(error);
				}
				return;
			}
			if (group.length === 1 && first.events.length === 1) {
				await this.sendBatchOfOne(first);
				return;
			}
			const events = group.flatMap((write) => write.events);
			const resolveData = group.some((write) => write.params.resolveData === "all") ? "all" : void 0;
			const knownAtSend = this.knownMaxSlot;
			const position = this.sendPosition(first.params.eventCount);
			let result;
			try {
				result = await this.world.events.createBatch.call(this.world.events, this.runId, events, {
					...position,
					...first.params.requestId !== void 0 ? { requestId: first.params.requestId } : {},
					...resolveData !== void 0 ? { resolveData } : {},
					...this.fenceParams()
				});
			} catch (error) {
				const stopped = this.stop(error, true);
				for (const write of group) write.reject(stopped);
				return;
			}
			this.noteComplete(position, result, result.results.map((item) => item.error === void 0 ? item.event : void 0));
			const fresh = result.results.map((item) => item.error === void 0 && isNewSlot(item.event.eventId, knownAtSend));
			const replayed = result.results.filter((item, index) => item.error === void 0 && !fresh[index]).length;
			for (const item of result.results) if (item.error === void 0) this.noteSlot(item.event.eventId);
			this.advance(result.allocated ?? events.length - replayed);
			let offset = 0;
			let failed;
			for (const [index, write] of group.entries()) {
				const count = write.events.length;
				const slice = result.results.slice(offset, offset + count).map((item, at) => {
					const request = events[offset + at]?.event;
					return item.error === void 0 && request ? {
						...item,
						event: withWrittenEventData(item.event, request, fresh[offset + at] === true)
					} : item;
				});
				offset += count;
				for (const item of slice) if (item.error === void 0) this.accepted(item.event);
				if (failed !== void 0) {
					write.reject(failed);
					continue;
				}
				const report = index === 0 ? {
					...result.events !== void 0 ? { events: result.events } : {},
					...result.hasMore ? { hasMore: true } : {}
				} : {};
				try {
					let answer;
					if (write.kind === "single") {
						const item = slice[0];
						if (!item || item.error !== void 0) throw new WorkflowWorldError(`A run-ahead ${write.events[0]?.event.eventType} was refused` + (item ? ` (${item.status}: ${item.message})` : ""), { status: item?.status });
						answer = {
							event: item.event,
							...report
						};
					} else answer = {
						results: slice,
						...report,
						allocated: count
					};
					write.verify(answer);
					write.resolve(answer);
				} catch (error) {
					failed = this.stop(error, true);
					write.reject(failed);
				}
			}
		} finally {
			this.pendingPositions -= total;
		}
	}
	/**
	* A lone run-ahead batch of one event goes out as a single write. A
	* definite refusal reaches `verify` as the batch's refused item, the way a
	* batch reports it.
	*/
	async sendBatchOfOne(write) {
		const item = write.events[0];
		const params = write.params;
		let answer;
		try {
			const written = await this.sendSingle(item.event, {
				...params.eventCount !== void 0 ? { eventCount: params.eventCount } : {},
				...params.requestId !== void 0 ? { requestId: params.requestId } : {},
				...item.occurredAt !== void 0 ? { occurredAt: item.occurredAt } : {},
				...item.computeInstanceId !== void 0 ? { computeInstanceId: item.computeInstanceId } : {}
			}, false);
			answer = {
				results: written.event ? [{
					status: 200,
					event: written.event
				}] : [],
				...written.events !== void 0 ? { events: written.events } : {},
				...written.hasMore ? { hasMore: true } : {},
				allocated: written.allocated ?? 1
			};
		} catch (error) {
			if (this.stopped || !isDefiniteRefusal(error)) {
				write.reject(error);
				return;
			}
			const status = error.status;
			answer = {
				results: [{
					status: typeof status === "number" ? status : 400,
					error: error.name ?? "refused",
					message: error.message
				}],
				allocated: 0
			};
		}
		try {
			write.verify(answer);
			write.resolve(answer);
		} catch (error) {
			write.reject(this.stop(error, true));
		}
	}
	writeBatch(events, params, required, verify) {
		const createBatch = this.world.events.createBatch;
		if (!createBatch) return Promise.reject(/* @__PURE__ */ new Error("InBandWriter.createBatch: the World has no createBatch"));
		return this.serialize(events.length, async () => {
			this.assertMayWrite(events.map(({ event }) => event));
			const knownAtSend = this.knownMaxSlot;
			const position = this.sendPosition(params?.eventCount);
			try {
				const result = await createBatch.call(this.world.events, this.runId, events, {
					...params,
					...position,
					...this.fenceParams()
				});
				this.noteComplete(position, result, result.results.map((item) => item.error === void 0 ? item.event : void 0));
				const fresh = result.results.map((item) => item.error === void 0 && isNewSlot(item.event.eventId, knownAtSend));
				const replayed = result.results.filter((item, index) => item.error === void 0 && !fresh[index]).length;
				for (const item of result.results) if (item.error === void 0) this.noteSlot(item.event.eventId);
				this.advance(result.allocated ?? events.length - replayed);
				const answered = {
					...result,
					results: result.results.map((item, index) => {
						const request = events[index]?.event;
						return item.error === void 0 && request ? {
							...item,
							event: withWrittenEventData(item.event, request, fresh[index] === true)
						} : item;
					})
				};
				for (const item of answered.results) if (item.error === void 0) this.accepted(item.event);
				if (verify) try {
					verify(answered);
				} catch (error) {
					throw this.stop(error, true);
				}
				return answered;
			} catch (error) {
				throw this.stop(error, required);
			}
		});
	}
	fenceParams() {
		if (this.expected === void 0) throw new WorkflowRuntimeError(`InBandWriter for run "${this.runId}" wrote before adopting a log snapshot`);
		return {
			inBand: true,
			expectedSeqInBand: this.expected
		};
	}
	advance(positions) {
		if (this.expected !== void 0) this.expected += positions;
	}
	/**
	* Positions a single accepted write allocated. The World's response does
	* not state it, so it is inferred: an event at a slot this writer already
	* knew to be allocated when it sent the write is an idempotent replay of
	* an earlier write (for example a deduplicated `hook_received`), which
	* allocated nothing. Slots learned while the write was in flight do not
	* count: the live feed can deliver the write's own events, and later
	* ones, before its response.
	*/
	allocatedBy(events, knownAtSend) {
		let allocated = 0;
		for (const event of events) {
			if (!event || isNewSlot(event.eventId, knownAtSend)) allocated++;
			if (event) this.noteSlot(event.eventId);
		}
		return allocated;
	}
	noteSlot(eventId) {
		const slot = eventIdToSlot(eventId);
		if (slot !== null && slot > this.knownMaxSlot) this.knownMaxSlot = slot;
	}
	/**
	* The position an in-band write names when it is sent: the one it was
	* decided from (a caller that names none gets the last full load's
	* `snapshot.seq`), raised to {@link completeThrough}. A write queued behind
	* others was decided from a position below theirs, and naming it would
	* have the World report back every event those writes made, which this
	* writer already has from their responses. Naming more than the decision
	* saw is safe because everything up to `completeThrough` has reached this
	* writer: a load, or a response whose report was complete.
	*/
	sendPosition(eventCount) {
		const decided = eventCount ?? this.loadedSlot;
		if (decided === void 0) return {};
		return { eventCount: Math.max(decided, this.completeThrough) };
	}
	/**
	* Raises {@link completeThrough} past an accepted write whose response
	* reported everything below it: the write named a position, and its
	* skipped-slot report is neither incomplete nor truncated.
	*/
	noteComplete(position, response, events) {
		if (position.eventCount === void 0) return;
		if (response.hasMore) return;
		for (const event of events) {
			const slot = event ? eventIdToSlot(event.eventId) : null;
			if (slot !== null && slot > this.completeThrough) this.completeThrough = slot;
		}
	}
	stop(error, always = false) {
		if (!always && !InBandSupersededError.is(error) && isDefiniteRefusal(error)) return error;
		if (!this.stopped) {
			this.stopped = true;
			this.stoppedBy = error;
		}
		return InBandSupersededError.is(error) ? new OrchestratorSupersededError(error) : error;
	}
	/** Positions of the writes queued in this writer and not yet settled. */
	pendingPositions = 0;
	serialize(positions, fn) {
		this.openGroup = void 0;
		this.pendingPositions += positions;
		const settle = () => {
			this.pendingPositions -= positions;
		};
		const guarded = async () => {
			try {
				return await fn();
			} finally {
				settle();
			}
		};
		const run = this.tail.then(guarded, guarded);
		this.tail = run.catch(() => {});
		return run;
	}
};
/**
* The committed event, with the payload this writer sent.
*
* A World may answer a create without the payload it stored, or with a lazy
* reference to it instead of the bytes (world-vercel does both), while the
* orchestrator folds its own writes into the log it replays from, and replay
* needs the bytes. For a fresh write (it allocated a position) the event is
* exactly what this writer sent, so the sent `eventData` wins. For a write
* that converged on an event that already existed, the World's copy is the
* canonical one, and only keys it left out are taken from the request.
*/
/** How many events a group of run-ahead writes would send. */
function groupSize(group) {
	return group.reduce((sum, write) => sum + write.events.length, 0);
}
/**
* What a group of run-ahead writes counts against a World's batch byte
* budget, as a creation batch is counted ({@link creationBatchBytes}).
*/
function groupBytes(group) {
	let bytes = 0;
	for (const write of group) for (const item of write.events) bytes += creationBatchBytes(item.event);
	return bytes;
}
function isNewSlot(eventId, knownMaxSlot) {
	const slot = eventIdToSlot(eventId);
	return slot === null || slot > knownMaxSlot;
}
function withWrittenEventData(event, request, fresh) {
	if (event.eventType !== request.eventType) return event;
	const sent = request.eventData;
	if (!sent) return event;
	const stored = event.eventData ?? {};
	return {
		...event,
		eventData: fresh ? {
			...stored,
			...sent
		} : {
			...sent,
			...stored
		}
	};
}
/**
* How long the first attempt at an orchestrator's incremental log read may
* take before it is abandoned and sent again
* (`WORKFLOW_ORCHESTRATOR_READ_TIMEOUT_MS`, default
* {@link DEFAULT_ORCHESTRATOR_READ_TIMEOUT_MS}); each later attempt gets
* twice as long as the one before. Such a read returns only what was
* appended since the last one, so it is small, and a World answers it in
* tens of milliseconds. One that has not answered after this long is
* usually held somewhere between the World and the process, and a fresh
* request for the same position is answered in the usual time; the longer
* later attempts let a read that is slow because it carries large payloads
* still finish. `0` disables the deadline.
*/
function getOrchestratorReadTimeoutMs(env = process.env) {
	const raw = env.WORKFLOW_ORCHESTRATOR_READ_TIMEOUT_MS;
	if (raw === void 0 || raw === "") return 5e3;
	const value = Number(raw);
	return Number.isFinite(value) && value >= 0 ? value : 5e3;
}
const TIMED_OUT = Symbol("timed out");
/**
* Runs a log read under a deadline, sending it again, up to `attempts` times
* in all, when an attempt runs out of time. The first attempt gets
* `timeoutMs`, and each later one twice the time of the one before.
*
* `read` must be safe to repeat: the orchestrator's reads are, since each
* attempt asks for the same position and nothing is folded into the log
* until one returns. An abandoned attempt's signal is aborted, so a World
* that honors it cancels the request; its outcome, whenever it settles, is
* dropped. When every attempt runs out of time the read fails with a
* retryable `TIMEOUT` World error, so the delivery is redelivered rather than
* held.
*
* A read that fails on its own (not by the deadline) fails at once, as it
* would without the deadline. `timeoutMs <= 0` runs `read` once, with no
* deadline and no signal.
*/
async function readWithDeadline(read, options) {
	const { timeoutMs, label, runId } = options;
	if (timeoutMs <= 0) return read(void 0);
	const attempts = Math.max(1, options.attempts ?? 3);
	for (let attempt = 1;; attempt++) {
		const attemptTimeoutMs = timeoutMs * 2 ** (attempt - 1);
		const controller = new AbortController();
		let timer;
		const deadline = new Promise((resolve) => {
			timer = setTimeout(() => resolve(TIMED_OUT), attemptTimeoutMs);
		});
		const pending = read(controller.signal);
		let outcome;
		try {
			outcome = await Promise.race([pending, deadline]);
		} finally {
			clearTimeout(timer);
		}
		if (outcome !== TIMED_OUT) return outcome;
		const error = new WorkflowWorldError(`${label} did not answer within ${attemptTimeoutMs}ms (attempt ${attempt} of ${attempts})`, { code: "TIMEOUT" });
		controller.abort(error);
		pending.catch(() => void 0);
		runtimeLogger.warn("Event log read timed out", {
			workflowRunId: runId,
			read: label,
			timeoutMs: attemptTimeoutMs,
			attempt,
			attempts
		});
		if (attempt >= attempts) throw error;
	}
}
/**
* Interval of the orchestrator's log-tail poll while no live push covers the
* run (`WORKFLOW_ORCHESTRATOR_POLL_INTERVAL_MS`, default
* {@link DEFAULT_ORCHESTRATOR_POLL_INTERVAL_MS}). `0` disables polling, which
* leaves the live feed (when the World has one) and queue wakes.
*/
function getOrchestratorPollIntervalMs(env = process.env) {
	const raw = env.WORKFLOW_ORCHESTRATOR_POLL_INTERVAL_MS;
	if (raw === void 0 || raw === "") return 2e3;
	const value = Number(raw);
	return Number.isFinite(value) && value >= 0 ? value : 2e3;
}
/**
* Interval of the log-tail poll while the live push is up
* (`WORKFLOW_ORCHESTRATOR_FEED_POLL_INTERVAL_MS`, default
* {@link DEFAULT_ORCHESTRATOR_FEED_POLL_INTERVAL_MS}). {@link LiveLogFeed}
* never polls more often than its interval without a push, so `0` means the
* same interval as without one.
*/
function getOrchestratorFeedPollIntervalMs(env = process.env) {
	const raw = env.WORKFLOW_ORCHESTRATOR_FEED_POLL_INTERVAL_MS;
	if (raw === void 0 || raw === "") return 1e4;
	const value = Number(raw);
	return Number.isFinite(value) && value >= 0 ? value : 1e4;
}
/**
* How long an orchestrator delivery stays live after its last pass found
* nothing to run, while the run still waits on work done elsewhere: an open
* hook or a background step (`WORKFLOW_ORCHESTRATOR_LINGER_MS`, default
* {@link DEFAULT_ORCHESTRATOR_LINGER_MS}). Every event another writer appends
* in that time starts a new pass in the same delivery, and the next pass that
* finds nothing to run starts the time again, so a burst of resumes or step
* outcomes is handled by one warm invocation instead of one queued wake each.
* Only taken while the World's live feed (`events.subscribe`) is live: a
* World without one, a subscription that failed, or one that goes down
* during the linger ends it, since waiting on the poll alone costs a
* function held open for a poll's latency (`LiveLogFeed.isLive`). Any open hook is
* enough to take it (see `awaitsExternalWork`), so a run with a long-lived
* hook holds each of its deliveries this long after its last pass. `0`
* disables it.
*/
function getOrchestratorLingerMs(env = process.env) {
	const raw = env.WORKFLOW_ORCHESTRATOR_LINGER_MS;
	if (raw === void 0 || raw === "") return 3e4;
	const value = Number(raw);
	return Number.isFinite(value) && value >= 0 ? value : 3e4;
}
/**
* Feeds the events other writers append to a run into a live orchestrator,
* in slot order and without gaps.
*
* Two sources: the World's optional `events.subscribe` push, and a poll of
* the log tail. An event is accepted only when it occupies exactly the next
* slot after the last accepted one, so a late, duplicated or out-of-order
* push is dropped and the poll fills in. Correctness never depends on the
* push.
*
* The poll is the safety net for a push that never arrives, so it runs at the
* live-push interval only while the push is demonstrably keeping up: the
* subscription is live and the previous poll found nothing the push had not
* already delivered. It starts there when the subscription opens, and each
* clean poll doubles the interval, up to
* {@link ORCHESTRATOR_POLL_MAX_BACKOFF_FACTOR} times the live-push interval.
* A feed error, a failed poll, a poll that delivers an event the push missed,
* or a pushed event that leaves a gap behind it puts the interval back at the
* one without a push at once, rescheduling a poll that was due later.
*
* What the push can miss without a sign is only the newest event, with
* nothing pushed after it and the socket still open: a later push would show
* the gap, and a closed socket or an ended subscription calls `onError`. The
* capped backoff bounds how long such an event waits for the poll.
*/
var LiveLogFeed = class {
	world;
	runId;
	nextSlot;
	unsubscribe;
	timer;
	polling = false;
	stopped = false;
	cursor;
	pending = /* @__PURE__ */ new Map();
	/** Whether the World's push subscription is live. */
	feedLive = false;
	/** The interval the next scheduled poll waits. */
	currentIntervalMs;
	/** When the scheduled poll is due, if one is scheduled. */
	timerDueAtMs;
	constructor(world, runId, options) {
		this.world = world;
		this.runId = runId;
		this.nextSlot = options.afterSlot + 1;
		this.cursor = options.cursor;
		this.pollIntervalMs = options.pollIntervalMs;
		this.feedPollIntervalMs = Math.max(options.feedPollIntervalMs ?? 0, options.pollIntervalMs);
		this.currentIntervalMs = options.pollIntervalMs;
		this.onEvents = options.onEvents;
		this.onFeedDown = options.onFeedDown;
	}
	/**
	* Whether the World's push subscription is live: it was opened and has
	* reported no error, and the feed is not stopped. A subscription that
	* never acknowledges and never errors still counts as live; the capped
	* poll backoff bounds what it can miss.
	*/
	get isLive() {
		return this.feedLive && !this.stopped;
	}
	/** The interval the next scheduled poll waits, in milliseconds. */
	get nextPollIntervalMs() {
		return this.currentIntervalMs;
	}
	pollIntervalMs;
	feedPollIntervalMs;
	onEvents;
	onFeedDown;
	start() {
		const subscribe = this.world.events.subscribe;
		if (subscribe) {
			this.feedLive = true;
			try {
				this.unsubscribe = subscribe.call(this.world.events, this.runId, this.nextSlot - 1, (event) => this.offer([event], "push"), { onError: (error) => {
					const wasLive = this.feedLive;
					this.feedLive = false;
					this.feedTrouble();
					runtimeLogger.debug("Live event feed stopped; polling only", {
						workflowRunId: this.runId,
						error: error instanceof Error ? error.message : String(error)
					});
					if (wasLive) this.feedDown();
				} });
			} catch (error) {
				const wasLive = this.feedLive;
				this.feedLive = false;
				runtimeLogger.debug("Live event feed unavailable; polling only", {
					workflowRunId: this.runId,
					error: error instanceof Error ? error.message : String(error)
				});
				if (wasLive) this.feedDown();
			}
		}
		if (this.feedLive) this.currentIntervalMs = this.feedPollIntervalMs;
		this.schedulePoll();
	}
	/** Reports a subscription that went down, unless the feed is stopped. */
	feedDown() {
		if (this.stopped) return;
		this.onFeedDown?.();
	}
	stop() {
		this.stopped = true;
		this.feedLive = false;
		this.unsubscribe?.();
		this.unsubscribe = void 0;
		if (this.timer) clearTimeout(this.timer);
		this.timer = void 0;
		this.timerDueAtMs = void 0;
	}
	/**
	* Poll once now, outside the schedule. Each page read runs under the
	* orchestrator's read deadline, once: a poll that runs out of time ends,
	* and the next scheduled one asks again from the same cursor, instead of
	* one held read stopping every later poll.
	*/
	async pollNow() {
		if (this.polling || this.stopped) return;
		this.polling = true;
		let clean = this.feedLive;
		try {
			let hasMore = true;
			while (hasMore && !this.stopped) {
				const cursor = this.cursor ?? void 0;
				const page = await readWithDeadline((signal) => this.world.events.list({
					runId: this.runId,
					pagination: {
						sortOrder: "asc",
						cursor
					},
					resolveData: "skip-step-inputs",
					specVersion: 9,
					...signal ? { signal } : {}
				}), {
					timeoutMs: getOrchestratorReadTimeoutMs(),
					attempts: 1,
					label: "Live event feed poll",
					runId: this.runId
				});
				this.cursor = page.cursor ?? this.cursor;
				hasMore = page.hasMore;
				if (this.offer(page.data, "poll") > 0) clean = false;
			}
		} catch (error) {
			clean = false;
			runtimeLogger.debug("Live event feed poll failed", {
				workflowRunId: this.runId,
				error: error instanceof Error ? error.message : String(error)
			});
		} finally {
			this.polling = false;
		}
		if (clean && this.feedLive && this.pending.size === 0) this.currentIntervalMs = Math.min(this.currentIntervalMs * 2, this.feedPollIntervalMs * 2);
		else this.currentIntervalMs = this.pollIntervalMs;
	}
	schedulePoll(delayMs = this.currentIntervalMs) {
		if (this.stopped || this.pollIntervalMs <= 0) return;
		this.timerDueAtMs = Date.now() + delayMs;
		this.timer = setTimeout(async () => {
			this.timer = void 0;
			this.timerDueAtMs = void 0;
			await this.pollNow();
			this.schedulePoll();
		}, delayMs);
		this.timer.unref?.();
	}
	/**
	* Back to the interval without a push: the push may be missing events. A poll
	* scheduled later than one interval from now is moved up to it; one in
	* flight schedules the next at the configured interval when it ends.
	*/
	feedTrouble() {
		this.currentIntervalMs = this.pollIntervalMs;
		if (this.timer === void 0 || this.timerDueAtMs === void 0 || this.timerDueAtMs <= Date.now() + this.pollIntervalMs) return;
		clearTimeout(this.timer);
		this.schedulePoll(this.pollIntervalMs);
	}
	/** Accepts what continues the slot sequence; returns how many it passed on. */
	offer(events, source) {
		if (this.stopped) return 0;
		for (const event of events) {
			const slot = eventIdToSlot(event.eventId);
			if (slot === null || slot < this.nextSlot) continue;
			this.pending.set(slot, event);
		}
		const ready = [];
		let next = this.pending.get(this.nextSlot);
		while (next !== void 0) {
			ready.push(next);
			this.pending.delete(this.nextSlot);
			this.nextSlot++;
			next = this.pending.get(this.nextSlot);
		}
		if (source === "push" && this.pending.size > 0) this.feedTrouble();
		if (ready.length > 0) this.onEvents(ready);
		return ready.length;
	}
};
// ../../node_modules/@workflow/core/dist/runtime/spec9/step-executor.js
/**
* Whether a step's body may start before its `step_started` is durable: on
* turbo's optimistic start, and under run-ahead's speculative creation. A
* step that allows retries (`maxRetries > 0`, the default) is taken to be
* idempotent and to survive running again after a lost write. One declared
* with `maxRetries: 0` is not: its body starts only once its start has
* committed.
*/
function mayRunBeforeItsStart(stepName) {
	return (getStepFunction(stepName)?.maxRetries ?? 3) > 0;
}
/** Message of the `step_failed` written when a step exhausts its retries. */
function exceededMaxRetriesMessage(stepName, maxRetries) {
	return `Step "${stepName}" exceeded max retries (${maxRetries} ${pluralize("retry", "retries", maxRetries)})`;
}
/**
* Writes `step_failed` for a step whose next attempt would exceed its retry
* budget, without running the body. Used when the log shows the step already
* started `maxRetries + 1` times, including a `maxRetries: 0` step that is
* redelivered after its single start.
*/
async function failStepForExhaustedRetries(params) {
	const message = exceededMaxRetriesMessage(params.stepName, params.maxRetries);
	stepLogger.error("Step exceeded max retries", {
		workflowRunId: params.workflowRunId,
		stepName: params.stepName,
		stepId: params.stepId,
		attempt: params.attempt,
		maxRetries: params.maxRetries
	});
	try {
		return {
			type: "failed",
			result: await params.createEvent({
				eventType: "step_failed",
				specVersion: 9,
				correlationId: params.stepId,
				eventData: {
					stepName: params.stepName,
					attempt: params.attempt,
					error: await dehydrateStepError(new FatalError(message), params.workflowRunId, params.encryptionKey, [], globalThis, (params.runSpecVersion ?? 0) >= 5)
				}
			})
		};
	} catch (err) {
		if (RunExpiredError.is(err)) return { type: "gone" };
		throw err;
	}
}
/**
* Writes `step_failed` for a step whose message was delivered past the
* delivery cap (`WORKFLOW_MAX_QUEUE_DELIVERIES`) without any delivery
* getting the step started (see `stepDeliveryStalled`), so the workflow sees
* a failure it can catch instead of a step that never ends. The error is a
* `FatalError` whose message names `MAX_DELIVERIES_EXCEEDED`.
*/
async function failStepForExhaustedDeliveries(params) {
	const message = exceededMaxDeliveriesMessage(params.stepName, params.deliveries, params.maxDeliveries);
	const fields = {
		workflowRunId: params.workflowRunId,
		stepName: params.stepName,
		stepId: params.stepId,
		deliveries: params.deliveries,
		maxDeliveries: params.maxDeliveries,
		errorCode: RUN_ERROR_CODES.MAX_DELIVERIES_EXCEEDED
	};
	stepLogger.error("Step message exceeded max deliveries without starting", fields);
	try {
		return {
			type: "failed",
			result: await params.createEvent({
				eventType: "step_failed",
				specVersion: 9,
				correlationId: params.stepId,
				eventData: {
					stepName: params.stepName,
					attempt: params.attempt,
					error: await dehydrateStepError(new FatalError(message), params.workflowRunId, params.encryptionKey, [], globalThis, (params.runSpecVersion ?? 0) >= 5)
				}
			})
		};
	} catch (err) {
		if (RunExpiredError.is(err)) return { type: "gone" };
		stepLogger.error("Failed to write step_failed for a step message past max deliveries; the queue redelivers it", {
			...fields,
			errorName: err instanceof Error ? err.name : "UnknownError",
			errorMessage: err instanceof Error ? err.message : String(err)
		});
		throw err;
	}
}
/** The message of a step failed by {@link failStepForExhaustedDeliveries}. */
function exceededMaxDeliveriesMessage(stepName, deliveries, maxDeliveries) {
	return `Step "${stepName}" failed with ${RUN_ERROR_CODES.MAX_DELIVERIES_EXCEEDED}: its queue message was delivered ${deliveries} times (more than ${maxDeliveries}) without the step starting`;
}
/**
* Executes one attempt of a step: writes `step_started` (unless the caller
* already did), hydrates the input, runs the step function, and writes
* exactly one of `step_completed`, `step_failed` or `step_retrying`.
*
* It decides nothing about ownership. The caller already established that
* this invocation owns the attempt (an inline step in its orchestrator, or
* the delivery of the step's own message after the log check). No refusal
* from the World is read as "someone else did it": a refusal propagates, and
* the queue's redelivery re-checks the log.
*/
async function executeStep(params) {
	const { world, workflowRunId, workflowName, workflowStartedAt, stepId, stepName, attempt } = params;
	const isVercel = Boolean(process.env.VERCEL_URL);
	const compression = (params.runSpecVersion ?? 0) >= 5;
	const createEvent = params.createEvent;
	const stepStartedEventParams = {
		computeInstanceId: COMPUTE_INSTANCE_ID,
		...params.requestId ? { requestId: params.requestId } : {},
		...params.stepCreatedAt !== void 0 && params.attempt === 1 && params.started === void 0 ? { stepCreatedAt: params.stepCreatedAt } : {}
	};
	const spanName = `step.execute ${stepDisplayName(stepName)}`;
	return trace(spanName, {}, async (span) => {
		span?.setAttributes({
			...StepName(stepName),
			...WorkflowName(workflowName),
			...WorkflowRunId(workflowRunId),
			...StepId(stepId),
			...StepAttempt(attempt)
		});
		const getEncryptionKey = memoizeEncryptionKey(world, workflowRunId);
		const stepFn = getStepFunction(stepName);
		if (!stepFn || typeof stepFn !== "function") {
			const errorMessage = `Step "${stepName}" is not registered in the current deployment. This usually indicates a build or bundling issue that caused the step to not be included in the deployment.`;
			runtimeLogger.error("Step function not registered, failing step", {
				workflowRunId,
				stepName,
				stepId
			});
			try {
				if (params.runReadyBarrier) await params.runReadyBarrier;
				if (params.startAfter) await params.startAfter;
				const result = await createEvent({
					eventType: "step_failed",
					specVersion: 9,
					correlationId: stepId,
					eventData: {
						stepName,
						attempt,
						error: await dehydrateStepError(new FatalError(errorMessage), workflowRunId, await getEncryptionKey(), [], globalThis, compression)
					}
				}, params.terminalEventParams);
				span?.setAttributes({
					...StepStatus("failed"),
					...StepFatalError(true)
				});
				return {
					type: "failed",
					result
				};
			} catch (err) {
				if (RunExpiredError.is(err)) return { type: "gone" };
				throw err;
			}
		}
		const maxRetries = stepFn.maxRetries ?? 3;
		span?.setAttributes({ ...StepMaxRetries(maxRetries) });
		if (attempt > maxRetries + 1) return await failStepForExhaustedRetries({
			createEvent,
			workflowRunId,
			stepId,
			stepName,
			attempt,
			maxRetries,
			encryptionKey: params.encryptionKey ?? await getEncryptionKey(),
			runSpecVersion: params.runSpecVersion
		});
		let stepStartPostSentAtMs = params.started?.postSentAtMs;
		let stepClaimCompletedAtMs = params.started?.completedAtMs;
		let stepStartedAt;
		const startEvent = {
			eventType: "step_started",
			specVersion: 9,
			correlationId: stepId,
			eventData: {
				stepName,
				attempt
			}
		};
		const startErrorToResult = (err) => {
			if (ThrottleError.is(err)) {
				const retryAfter = Math.max(1, typeof err.retryAfter === "number" ? err.retryAfter : 1);
				runtimeLogger.info("Throttled on step_started, deferring", { retryAfterSeconds: retryAfter });
				return {
					type: "throttled",
					timeoutSeconds: retryAfter
				};
			}
			if (TooEarlyError.is(err)) return {
				type: "throttled",
				timeoutSeconds: Math.max(1, err.retryAfter ?? 1)
			};
			if (RunExpiredError.is(err)) {
				runtimeLogger.info(`Workflow run "${workflowRunId}" has already completed, skipping step "${stepId}": ${err.message}`);
				return { type: "gone" };
			}
		};
		if (params.startRefusal !== void 0) {
			const mapped = startErrorToResult(params.startRefusal);
			if (mapped) return mapped;
		}
		const optimisticStart = params.forceOptimisticStart === true && params.started === void 0 && !isOptimisticInlineStartExplicitlyDisabled() && mayRunBeforeItsStart(stepName);
		span?.setAttributes(StepStartStrategy(params.started ? "batch_preclaimed" : optimisticStart ? "optimistic" : "awaited"));
		let optimisticStartSettled;
		if (params.started) stepStartedAt = params.started.startedAt;
		else if (optimisticStart) {
			optimisticStartSettled = Promise.all([params.runReadyBarrier, params.startAfter]).then(async ([, callerStart]) => {
				if (callerStart) {
					stepStartPostSentAtMs = callerStart.postSentAtMs;
					stepClaimCompletedAtMs = callerStart.completedAtMs;
					return;
				}
				stepStartPostSentAtMs = Date.now();
				await createEvent(startEvent, stepStartedEventParams);
				stepClaimCompletedAtMs = Date.now();
			}).then(() => ({ ok: true }), (err) => ({
				ok: false,
				err
			}));
			stepStartedAt = /* @__PURE__ */ new Date();
		} else try {
			if (params.runReadyBarrier) await params.runReadyBarrier;
			const callerStart = params.startAfter ? await params.startAfter : void 0;
			if (callerStart) {
				stepStartPostSentAtMs = callerStart.postSentAtMs;
				stepClaimCompletedAtMs = callerStart.completedAtMs;
				stepStartedAt = callerStart.startedAt;
			} else {
				stepStartPostSentAtMs = Date.now();
				const startResult = await createEvent(startEvent, stepStartedEventParams);
				stepClaimCompletedAtMs = Date.now();
				stepStartedAt = startResult.event?.createdAt ?? /* @__PURE__ */ new Date();
			}
		} catch (err) {
			const mapped = startErrorToResult(err);
			if (mapped) return mapped;
			throw err;
		}
		/**
		* Waits for the optimistic `step_started`. Returns the result that
		* replaces the attempt's outcome when the start did not commit (the
		* body's outcome is then discarded), and throws the start's error when it
		* maps to none. Called before every outcome write, so no outcome reaches
		* the World ahead of, or without, its start.
		*/
		const reconcileOptimisticStart = async () => {
			if (!optimisticStartSettled) return void 0;
			const settled = await optimisticStartSettled;
			if (settled.ok) {
				const anchorMs = params.latencyTracking?.rsfsAnchorMs;
				if (latencyEventData && latencyEventData.rsfs === void 0 && anchorMs !== void 0 && stepStartPostSentAtMs !== void 0) {
					latencyEventData.rsfs = Math.max(0, stepStartPostSentAtMs - anchorMs);
					span?.setAttributes(StepRsfsMs(latencyEventData.rsfs));
				}
				return;
			}
			const mapped = startErrorToResult(settled.err);
			if (!mapped) throw settled.err;
			return mapped;
		};
		span?.setAttributes({ ...StepStatus("running") });
		let result;
		const preCompletionOps = [];
		const ops = [];
		const streamStates = [];
		let opsSettled = true;
		let latencyEventData;
		params.beforeBody?.();
		try {
			const encryptionKey = params.encryptionKey ?? await getEncryptionKey();
			const hydratedInput = await trace("step.hydrate", {}, async (hydrateSpan) => {
				const startTime = Date.now();
				const hydrated = await hydrateStepArguments(params.input, workflowRunId, encryptionKey, ops, globalThis, {}, params.workflowDeploymentId, streamStates, optimisticStart ? params.runReadyBarrier : void 0);
				const durationMs = Date.now() - startTime;
				hydrateSpan?.setAttributes({
					...StepArgumentsCount(hydrated.args.length),
					...QueueDeserializeTimeMs(durationMs)
				});
				return hydrated;
			});
			if (isUnserializableStepInputPlaceholder(hydratedInput)) {
				const { message, hint } = formatSerializationError("step arguments", void 0);
				throw new SerializationError(message, { hint });
			}
			const args = hydratedInput.args;
			const thisVal = hydratedInput.thisVal ?? null;
			const workflowBaseUrl = createWorkflowBaseUrl(isVercel ? `https://${process.env.VERCEL_URL}` : `http://localhost:${await getPortLazy() ?? 3e3}`);
			let userCodeError;
			let userCodeFailed = false;
			const executionStartTime = Date.now();
			latencyEventData = computeStepLatencyEventData({
				tracking: params.latencyTracking,
				stepCodeStartedAtMs: executionStartTime,
				attempt,
				lazyStepStart: false,
				optimisticStart,
				preclaimedStart: params.started !== void 0,
				stepStartPostSentAtMs
			});
			if (latencyEventData) span?.setAttributes({
				...latencyEventData.ttfs !== void 0 ? StepTtfsMs(latencyEventData.ttfs) : {},
				...latencyEventData.stso !== void 0 ? StepStsoMs(latencyEventData.stso) : {},
				...latencyEventData.rsfs !== void 0 ? StepRsfsMs(latencyEventData.rsfs) : {},
				...latencyEventData.finalSchedulingReplay !== void 0 ? StepFinalSchedulingReplayMs(latencyEventData.finalSchedulingReplay) : {},
				...StepLatencyOptimizations(latencyEventData.optimizations ?? [])
			});
			const reportResumeTtr = () => {
				const tracking = params.resumeTracking;
				if (!tracking || tracking.reported) return;
				const attributes = computeResumeTtrAttributes({
					tracking,
					attempt,
					stepClaimStartedAtMs: stepStartPostSentAtMs,
					stepClaimCompletedAtMs,
					stepCodeStartedAtMs: Date.now()
				});
				if (!attributes) return;
				tracking.reported = true;
				span?.setAttributes(attributes);
			};
			let stepExecutionStatus = "ok";
			const stepExecutionStartTime = performance.now();
			try {
				result = await trace("step.execute", {}, async () => {
					return await contextStorage.run({
						stepMetadata: {
							stepName,
							stepId,
							stepStartedAt: /* @__PURE__ */ new Date(+(params.firstStartedAt ?? stepStartedAt)),
							attempt
						},
						workflowMetadata: {
							workflowName,
							workflowRunId,
							workflowStartedAt: /* @__PURE__ */ new Date(+workflowStartedAt),
							url: workflowBaseUrl,
							features: { encryption: !!encryptionKey }
						},
						workflowDeploymentId: params.workflowDeploymentId,
						rootRunId: params.rootRunId,
						ops,
						preCompletionOps,
						streamStates,
						closureVars: hydratedInput.closureVars,
						encryptionKey,
						runReadyBarrier: params.runReadyBarrier,
						runSpecVersion: params.runSpecVersion
					}, () => {
						reportResumeTtr();
						world.telemetry?.recordStepExecution?.(stepId);
						return stepFn.apply(thisVal, args);
					});
				});
			} catch (err) {
				stepExecutionStatus = "error";
				userCodeError = err;
				userCodeFailed = true;
			} finally {
				recordStepExecutionDuration(performance.now() - stepExecutionStartTime, stepExecutionStatus);
			}
			const executionTimeMs = Date.now() - executionStartTime;
			cancelAbortReaders(...args, thisVal, hydratedInput.closureVars);
			if (userCodeFailed) {
				await settleReleasedStepStreams(streamStates).catch((error) => {
					runtimeLogger.warn("Failed to drain released streams after step error", {
						workflowRunId,
						stepId,
						error: error instanceof Error ? error.message : String(error)
					});
				});
				throw userCodeError;
			}
			span?.setAttributes({ ...QueueExecutionTimeMs(executionTimeMs) });
			result = await trace("step.dehydrate", {}, async (dehydrateSpan) => {
				const startTime = Date.now();
				const dehydrated = await dehydrateStepReturnValue(result, workflowRunId, encryptionKey, ops, globalThis, false, false, compression, optimisticStart ? params.runReadyBarrier : void 0, ops, true);
				const durationMs = Date.now() - startTime;
				dehydrateSpan?.setAttributes({
					...QueueSerializeTimeMs(durationMs),
					...StepResultType(typeof dehydrated)
				});
				return dehydrated;
			});
			if (ops.length > 0) {
				const opsPromise = Promise.all(ops);
				safeWaitUntil(opsPromise, (err) => {
					runtimeLogger.warn("Background flush of step stream ops failed", {
						workflowRunId,
						stepId,
						error: err instanceof Error ? err.message : String(err)
					});
				});
				opsSettled = false;
				const opsSettledPromise = Promise.race([opsPromise.then(() => {
					opsSettled = true;
				}, (err) => {
					if (isClientDisconnectError(err)) {
						opsSettled = true;
						return;
					}
					throw err;
				}), new Promise((resolve) => setTimeout(resolve, 500))]);
				opsSettledPromise.catch(() => {});
				await settleReleasedStepStreams(streamStates);
				await opsSettledPromise;
			}
			if (preCompletionOps.length > 0) await Promise.all(preCompletionOps).catch(() => {});
		} catch (err) {
			if (preCompletionOps.length > 0) await Promise.all(preCompletionOps).catch(() => {});
			const effectiveErr = promoteAbortErrorToFatal(err);
			const normalizedError = await normalizeUnknownError(effectiveErr);
			const normalizedStack = normalizedError.stack || getErrorStack(effectiveErr) || "";
			if (effectiveErr instanceof Error) span?.recordException?.(effectiveErr);
			const isFatal = FatalError.is(effectiveErr);
			span?.setAttributes({
				...StepErrorName(getErrorName(effectiveErr)),
				...StepErrorMessage(normalizedError.message),
				...ErrorType(getErrorName(effectiveErr)),
				...ErrorCategory(isFatal ? "fatal" : RetryableError.is(effectiveErr) ? "retryable" : "transient"),
				...ErrorRetryable(!isFatal)
			});
			if (RunExpiredError.is(err)) {
				stepLogger.warn("Workflow run gone, skipping step", {
					workflowRunId,
					stepId,
					during: "body",
					message: err.message,
					status: err.status
				});
				return { type: "gone" };
			}
			const lost = await reconcileOptimisticStart();
			if (lost) return lost;
			const writeFailed = async (error, attributes) => {
				try {
					const failed = await createEvent({
						eventType: "step_failed",
						specVersion: 9,
						correlationId: stepId,
						eventData: {
							stepName,
							attempt,
							error: await dehydrateStepError(error, workflowRunId, await getEncryptionKey(), [], globalThis, compression),
							...latencyEventData
						}
					}, {
						...params.terminalEventParams,
						afterStepBody: true
					});
					span?.setAttributes({
						...StepStatus("failed"),
						...attributes
					});
					return {
						type: "failed",
						result: failed
					};
				} catch (writeErr) {
					if (RunExpiredError.is(writeErr)) return { type: "gone" };
					throw writeErr;
				}
			};
			if (isFatal) {
				stepLogger.error("Encountered FatalError while executing step, bubbling up to parent workflow", {
					workflowRunId,
					stepName,
					errorStack: normalizedStack
				});
				if (types.isNativeError(effectiveErr) && normalizedStack) setErrorStack(effectiveErr, normalizedStack);
				return writeFailed(effectiveErr, StepFatalError(true));
			}
			span?.setAttributes({
				...StepAttempt(attempt),
				...StepMaxRetries(maxRetries)
			});
			const wrapExhausted = (message) => {
				const wrappedError = new FatalError(message);
				wrappedError.cause = err;
				if (normalizedStack) wrappedError.stack = normalizedStack;
				return wrappedError;
			};
			if (attempt >= maxRetries + 1) {
				stepLogger.error("Max retries reached, bubbling error to parent workflow", {
					workflowRunId,
					stepName,
					attempt,
					retryCount: attempt - 1,
					errorStack: normalizedStack
				});
				return writeFailed(wrapExhausted(`Step "${stepName}" failed after ${maxRetries} ${pluralize("retry", "retries", maxRetries)}: ${normalizedError.message}`), StepRetryExhausted(true));
			}
			const retryAt = RetryableError.is(err) ? new Date(err.retryAfter) : new Date(Date.now() + 1e3);
			if (params.retryOutlivesMessage?.(retryAt.getTime())) {
				stepLogger.error("Step retry would outlive its queue message, failing the step", {
					workflowRunId,
					stepName,
					attempt,
					retryAt: retryAt.toISOString()
				});
				return writeFailed(wrapExhausted(`Step "${stepName}" could not be retried: its next attempt at ${retryAt.toISOString()} is past the retention of its queue message: ${normalizedError.message}`), StepRetryExhausted(true));
			}
			if (RetryableError.is(err)) stepLogger.info("Encountered RetryableError, step will be retried", {
				workflowRunId,
				stepName,
				attempt,
				message: err.message
			});
			else stepLogger.info("Encountered Error, step will be retried", {
				workflowRunId,
				stepName,
				attempt,
				errorStack: normalizedStack
			});
			if (types.isNativeError(err) && normalizedStack) setErrorStack(err, normalizedStack);
			let retrying;
			try {
				retrying = await createEvent({
					eventType: "step_retrying",
					specVersion: 9,
					correlationId: stepId,
					eventData: {
						stepName,
						attempt,
						error: await dehydrateStepError(err, workflowRunId, await getEncryptionKey(), [], globalThis, compression),
						retryAfter: retryAt
					}
				});
			} catch (writeErr) {
				if (RunExpiredError.is(writeErr)) return { type: "gone" };
				throw writeErr;
			}
			const timeoutSeconds = Math.max(1, Math.ceil((retryAt.getTime() - Date.now()) / 1e3));
			span?.setAttributes({
				...StepRetryTimeoutSeconds(timeoutSeconds),
				...StepRetryWillRetry(true)
			});
			return {
				type: "retry",
				timeoutSeconds,
				retryAt,
				result: retrying
			};
		}
		const lost = await reconcileOptimisticStart();
		if (lost) return lost;
		let completedResult;
		try {
			completedResult = await createEvent({
				eventType: "step_completed",
				specVersion: 9,
				correlationId: stepId,
				eventData: {
					stepName,
					workflowName,
					result,
					...latencyEventData
				}
			}, params.terminalEventParams);
		} catch (err) {
			if (RunExpiredError.is(err)) {
				stepLogger.warn("Workflow run gone, skipping step", {
					workflowRunId,
					stepId,
					during: "outcome",
					message: err.message,
					status: err.status
				});
				return { type: "gone" };
			}
			throw err;
		}
		span?.setAttributes({
			...StepStatus("completed"),
			...StepResultType(typeof result)
		});
		if (ops.length > 0) stepLogger.debug("Step has pending ops", {
			workflowRunId,
			stepName,
			opsCount: ops.length
		});
		return {
			type: "completed",
			hasPendingOps: !opsSettled,
			result: completedResult
		};
	});
}
// ../../node_modules/@workflow/core/dist/runtime/spec9/step-retention.js
/** Seconds in a day. */
const DAY_SECONDS = 86400;
/**
* Retention for a step's message, in seconds.
*
* A step keeps one message for its whole life, so the message has to outlive
* every retry. The runtime cannot know the span ahead of time (a
* `RetryableError` names its own `retryAfter`), so a step that may retry gets
* the queue's maximum, and a step that never retries gets one day.
* {@link retryOutlivesMessage} covers a span that exceeds even the maximum.
*
* A step's message is sent with an idempotency key, and a queue's dedupe
* window can be shorter than this retention (`QueueOptions.idempotencyKey`):
* a message can outlive the dedupe of its own key, for example an inline
* step's retry moved to its own message with a `retryAfter` past the window.
* A send of the same step after the window closed would make a second
* message, a second owner of the step's body. The runtime's re-send rule
* only sends a step again while its last send (its creation, or the
* `step_retrying` that moved it) is younger than `STEP_RESEND_MAX_AGE_MS`,
* inside every World's minimum dedupe window, so it never makes one (see
* `stepsToReenqueue`).
*/
function stepMessageRetentionSeconds(maxRetries) {
	return maxRetries > 0 ? 604800 : DAY_SECONDS;
}
/**
* Whether a retry at `retryAtMs` would land after the step's message expires.
* The step is then failed instead of retried, since a message that expires
* before its retry strands the step with no outcome.
*
* Unknown `createdAt` (a World that does not report it) answers false.
*/
function retryOutlivesMessage(params) {
	const { messageCreatedAt, retentionSeconds, retryAtMs } = params;
	if (!messageCreatedAt) return false;
	return retryAtMs > messageCreatedAt.getTime() + (retentionSeconds - 1800) * 1e3;
}
/**
* A step has one queue message, so two executions of one step in one process
* are two deliveries of that message: the queue redelivered it while the
* first delivery was still running the body (an event loop stalled past the
* lease, or a world without an invocation kill bound). The second delivery
* awaits the first one's settlement and then asks for the same message again
* after a short delay instead of running the body (a `throttled` result). It
* never acknowledges on the first one's behalf: the message is acknowledged
* only once a terminal step event is committed, and the redelivery confirms
* that from the log.
*
* Background step invocations are not fenced; a cross-instance duplicate
* runs the body twice.
*/
function runStepSingleFlight(runId, correlationId, execute, logLevel = "warn") {
	return runSingleFlight(runId, correlationId, execute, () => ({
		type: "throttled",
		timeoutSeconds: 1
	}), logLevel);
}
// ../../node_modules/@workflow/core/dist/runtime/spec9/step-message.js
/**
* The execution message of a background step, as both spec 9 engines (the
* node orchestrator in `delivery.ts` and the QuickJS one in
* `quickjs-entrypoint.ts`) build and send it: one place for its wire fields,
* key, retention and batching. Which steps get a message, and when, stays with
* each engine.
*/
/**
* The message and queue options of one step's execution message.
*
* The input rides on the message when the run's transport is binary and it
* fits `MAX_STEP_MESSAGE_INPUT_BYTES`; otherwise the step's invocation reads
* it back from `stepCreatedEventId`. The key is step-identity-scoped
* (correlation id and hashed step name, see `stepDispatchIdempotencyKey`), so
* a re-send of the same step is absorbed and a stale message for a reassigned
* correlation id is not. The retention covers the step's retries.
*/
function stepDispatchMessage(params) {
	const { run, step, traceCarrier, delaySeconds, hookResumeTiming } = params;
	const carryInput = (run.specVersion ?? 0) >= 3 && step.input instanceof Uint8Array && step.input.byteLength <= 131072;
	return {
		message: {
			runId: run.runId,
			stepId: step.correlationId,
			stepName: step.stepName,
			traceCarrier,
			requestedAt: /* @__PURE__ */ new Date(),
			runContext: runDispatchContext(run),
			...step.stepCreatedEventId ? { stepCreatedEventId: step.stepCreatedEventId } : {},
			...stepCreatedAtField(step),
			...carryInput ? { stepInput: { input: step.input } } : {},
			...step.stepAttempt !== void 0 && step.stepAttempt > 1 ? { stepAttempt: step.stepAttempt } : {},
			...step.resent ? { stepResent: true } : {},
			...hookResumeTiming ? { hookResumeTiming } : {}
		},
		opts: {
			idempotencyKey: stepDispatchIdempotencyKey(step.correlationId, step.stepName),
			retentionSeconds: stepMessageRetentionSeconds(getStepFunction(step.stepName)?.maxRetries ?? 3),
			...delaySeconds !== void 0 && delaySeconds > 0 ? { delaySeconds } : {}
		}
	};
}
/**
* Sends the messages of `items` (built by `toMessage`, see
* `stepDispatchMessage`) in parallel queue batches of at most
* `STEP_DISPATCH_QUEUE_BATCH_SIZE`. Rejects, with the first failed batch's
* error, once every batch settled; `onBatchSent` is called with the items of
* each batch that went out, so a caller can account for the sent ones of a
* failed send.
*/
async function sendStepDispatchMessages(world, queueName, items, toMessage, onBatchSent) {
	if (items.length === 0) return;
	const messages = items.map(toMessage);
	const sends = [];
	for (let offset = 0; offset < items.length; offset += 16) {
		const end = offset + 16;
		sends.push(queueMessages(world, queueName, messages.slice(offset, end)).then(() => onBatchSent?.(items.slice(offset, end))));
	}
	const failed = (await Promise.allSettled(sends)).find((outcome) => outcome.status === "rejected");
	if (failed) throw failed.reason;
}
// ../../node_modules/@workflow/core/dist/runtime/spec9/wait-timer.js
/**
* The deadline (epoch ms) of the timer hop a sender at `nowMs` sends for a
* wait due at `resumeAtMs`.
*
* A wait longer than one queue delay (`getWaitContinuationMaxDelaySeconds`)
* is reached in hops, and the hops are anchored on the wait's deadline: the
* last one is due at `resumeAtMs`, and each one before it one maximum delay
* earlier. A sender sends the earliest hop that is still ahead of it, so
* every sender within the same hop window computes the same deadline, and
* with it the same idempotency key ({@link waitTimerMessage}): the timers
* that the creating delivery, its redelivery, a delivery completing an
* earlier wait of the chain and a hop's own redelivery send for one hop are
* one message.
*
* `afterHopAtMs` is the deadline of the intermediate hop being delivered,
* when the sender is one: the next hop then comes after it whatever the
* sender's clock says, so a hop delivered a little early (the queue's clock
* ahead of the host's) does not compute its own deadline again, whose key it
* has spent.
*/
function waitTimerHopAtMs(params) {
	const { resumeAtMs, nowMs, afterHopAtMs } = params;
	const maxMs = getWaitContinuationMaxDelaySeconds() * 1e3;
	const remainingMs = resumeAtMs - nowMs;
	let hopAtMs = remainingMs <= maxMs ? resumeAtMs : resumeAtMs - (Math.ceil(remainingMs / maxMs) - 1) * maxMs;
	if (afterHopAtMs !== void 0) hopAtMs = Math.max(hopAtMs, Math.min(resumeAtMs, afterHopAtMs + maxMs));
	return hopAtMs;
}
/**
* The timer message of a spec 9 wait, and its idempotency key.
*
* A wait longer than one queue delay is reached in hops
* ({@link waitTimerHopAtMs}). Every hop but the last is an intermediate hop:
* it carries the wait's deadline (`waitContinuation.resumeAtMs`), which
* tells the World not to serialize or coalesce it (`isIntermediateWaitHop`
* in `@workflow/world`), and its own (`waitContinuation.hopAtMs`), and its
* delivery only sends the next hop (see `continueWaitHop` in `delivery.ts`).
* The last hop, due with the wait, carries neither and is an ordinary
* orchestrator message: if the queue coalesces it into a running delivery
* of the run, that delivery's re-run finds the wait due and completes it.
*
* Every hop is keyed `wait:<correlationId>:<resumeAtMs>:<hopAtMs>`: the
* wait, its deadline (a correlation id can be given a new deadline by a
* replay after a creation that did not commit) and the hop's deadline. So
* the timers every sender sends for one hop of one wait are deduplicated
* by the queue instead of starting parallel hop chains.
*
* `attempt` counts the re-arms of a wait whose last timer was delivered
* before the wait was due (clock skew between the queue and the host): that
* delivery has spent the key of the hop due at `resumeAtMs`, so its re-arm
* carries `:a<attempt>` (one more than the delivered timer's), and so does
* every hop after it. A redelivery of the early timer computes the same
* re-arm key. The near-due safety net keys its re-arms by the sender's
* second instead ({@link nearDueTimerIdempotencyKey}).
*/
function waitTimerMessage(params) {
	const { correlationId, resumeAtMs, seconds, nowMs, attempt = 0, afterHopAtMs } = params;
	const maxSeconds = getWaitContinuationMaxDelaySeconds();
	const hopAtMs = waitTimerHopAtMs({
		resumeAtMs,
		nowMs,
		afterHopAtMs
	});
	const intermediate = hopAtMs < resumeAtMs;
	return {
		delaySeconds: Math.min(maxSeconds, intermediate ? Math.max(1, Math.ceil((hopAtMs - nowMs) / 1e3)) : seconds),
		hopAtMs,
		idempotencyKey: waitTimerIdempotencyKey({
			correlationId,
			resumeAtMs,
			hopAtMs,
			attempt
		}),
		waitContinuation: {
			correlationId,
			attempt,
			...intermediate ? {
				resumeAtMs,
				hopAtMs
			} : {}
		}
	};
}
/**
* The idempotency key of one hop of a wait's timer (see
* {@link waitTimerMessage}).
*/
function waitTimerIdempotencyKey(params) {
	const { correlationId, resumeAtMs, hopAtMs, attempt = 0 } = params;
	return `wait:${correlationId}:${resumeAtMs}:${hopAtMs}${attempt > 0 ? `:a${attempt}` : ""}`;
}
/**
* Whether a timer a delivery sends takes the near-due re-arm's key
* ({@link nearDueTimerIdempotencyKey}) instead of its hop's: a wait's last
* hop, sent by a delivery that may hold a timer the queue coalesced into it
* (any delivery but its message's first), other than a timer delivery's
* re-arm of its own wait (which carries the next attempt).
*
* The queue can coalesce a wait's last hop that came due before its wait
* (clock skew, or a World that clamps the delay below a hop) into a
* delivery that owns the wait's chain. That delivery finds the wait not yet
* due and arms it again, while the queue still holds the coalesced hop's key,
* which it never delivered: under that key the re-arm would be dropped and
* the wait left with no timer. Intermediate hops are never coalesced
* (`isIntermediateWaitHop` in `@workflow/world`), so they keep their key
* from every sender, and a long wait's hops never form parallel chains.
*/
function rearmsCoalescableTimer(params) {
	return params.mayHoldCoalescedTimer && !params.intermediate && params.attempt === 0;
}
/**
* The idempotency key of a near-due re-arm: the timer a suspending delivery
* that may hold a coalesced timer sends for an open wait due within the
* near-due window, whatever chain the wait is in (`armNearDueTimers` in
* `delivery.ts`, and the QuickJS engine's exit sweep).
*
* Without a key every such delivery sent one timer for every near-due wait,
* and nothing deduplicated them: a fan-out whose waits came due one
* delivery at a time sent a timer per wait per delivery. The key collapses
* the re-arms of one wait, for one `resumeAt`, sent within the same second
* of the sender's clock, into one message on every World (world-vercel
* keeps a key for a day, world-local while its message lives, world-postgres
* while its job exists).
*
* It has the shape of a hop's key ({@link waitTimerIdempotencyKey}) with the
* sender's second, `s<second>`, in place of the hop's deadline. The second
* is in it so that a re-arm can itself be re-armed: a re-arm reaches the
* queue with a delay of at least a second, so the delivery it may be
* coalesced into early, a little before its wait is due, sends its own
* re-arm in a later second, under a fresh key. The hop's deadline would not
* do: a near-due re-arm stands in for the wait's last hop, which the queue
* coalesced into a delivery and never delivered, and whose key it still
* holds, so a re-arm under that key would be dropped.
*/
function nearDueTimerIdempotencyKey(params) {
	const { correlationId, resumeAtMs, nowMs } = params;
	return `wait:${correlationId}:${resumeAtMs}:s${Math.floor(nowMs / 1e3)}`;
}
const sentNearDueTimerKeys = globalSingleton("@workflow/core//sentNearDueTimerKeys", 1, () => ({ keys: /* @__PURE__ */ new Set() }));
/**
* Sends a near-due re-arm (`send`) unless this process already sent one
* under `key` ({@link nearDueTimerIdempotencyKey}), and says whether it
* sent. Every coalesced re-run of a busy run's delivery arms every near-due
* wait, and the queue would drop each repeat by its key anyway: this skips
* the send itself, which a suspending delivery otherwise makes once per
* near-due wait. A failed send is forgotten, so a later delivery retries it.
* Bounded to the {@link SENT_NEAR_DUE_TIMER_KEYS_LIMIT} newest keys.
*/
async function sendNearDueTimerOnce(key, send) {
	const { keys } = sentNearDueTimerKeys;
	if (keys.has(key)) return false;
	keys.add(key);
	try {
		await send();
	} catch (error) {
		keys.delete(key);
		throw error;
	}
	while (keys.size > 1e4) {
		const oldest = keys.values().next().value;
		if (oldest === void 0) break;
		keys.delete(oldest);
	}
	return true;
}
export { InBandWriter, LiveLogFeed, OrchestratorSupersededError, RESILIENT_START_SNAPSHOT, analyzeLogSteps, awaitsExternalWork, chainTimersBeforeCompletion, dueWaits, executeStep, failStepForExhaustedDeliveries, failStepForExhaustedRetries, getOrchestratorFeedPollIntervalMs, getOrchestratorLingerMs, getOrchestratorPollIntervalMs, getOrchestratorReadTimeoutMs, invocationResends, mayRunBeforeItsStart, nearDueTimerIdempotencyKey, nextTimerAt, openWaits, ownedWaitChains, passesResendGate, readWithDeadline, rearmsCoalescableTimer, requireLoadSnapshot, retryOutlivesMessage, runStepSingleFlight, schedulesWaitTimer, sendNearDueTimerOnce, sendStepDispatchMessages, stepCreationOf, stepDispatchMessage, stepMessageRetentionSeconds, stepsToReenqueue, waitCreatorMessageId, waitTimerMessage, waitTimersToArm, withRetryCreator };
