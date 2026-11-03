import { createRequire as __wkfCreateRequire } from "node:module";
if (typeof require === "undefined") globalThis.require = __wkfCreateRequire(import.meta.url);
import { EntityConflictError, MaxEventsExceededError, RunExpiredError, WorkflowNotRegisteredError, WorkflowRuntimeError } from "./@ai-sdk/workflow+[2...].mjs";
import { QuickJSEventsFetchedCount, QuickJSEventsFetchedPages, QuickJSEventsPreloaded, QuickJSInlineSteps, QuickJSOutcome, QuickJSPendingOpsCount, QuickJSSnapshotDeltaEvents, QuickJSSnapshotFallbackReason, QuickJSSnapshotPlaintextBytes, QuickJSSnapshotRestoreMs, QuickJSSnapshotRestored, QuickJSSnapshotSaveMs, QuickJSSnapshotStoredBytes, WorkflowRunId, WorkflowVm, classifyRunError, dehydrateRunError, deriveRunPayloadKeys, encrypt, getMaxInlineSteps, getStepFunction, getWorkflowQueueName, getWorld, hydrateRunError, maxEventSlot, maybeEncrypt, parseWorkflowName, queueMessage, republishOwedForceClaimVictimWakes, runtimeLogger, safeWaitUntil, serializeTraceCarrier, trace } from "./@ai-sdk/workflow+[3...].mjs";
import "./ulid+workflow__world+zod.mjs";
import { COMPUTE_INSTANCE_ID, ReplayBudget, dispatchRunCompletedHooks, dispatchRunFailedHooks, getNearDueWaitWindowSeconds, getPortLazy, getSnapshotThresholdForHandler, isSnapshotThresholdConfigured, isUnencryptedSnapshottingAllowed, maybeWarnApproachingEventLimit, remapErrorStack, stripInlineSourceMap } from "./@workflow/core+[...].mjs";
import { QuickJSLogView, SnapshotRejectedError, checkSnapshotMetadataBounds, dispatchPendingOps, isFirstInvocation, latchOversizedSnapshotRun, listRunLogFrom, noteSnapshotThresholdProgress, openSnapshot, oversizedSnapshotRuns, runsBelowSnapshotThreshold, sealSnapshot, startQuickJSWorkflow, tick, warnOnce } from "./quickjs-wasi+workflow__core.mjs";
import { LiveLogFeed, OrchestratorSupersededError, analyzeLogSteps, awaitsExternalWork, chainTimersBeforeCompletion, executeStep, getOrchestratorFeedPollIntervalMs, getOrchestratorLingerMs, getOrchestratorPollIntervalMs, getOrchestratorReadTimeoutMs, nearDueTimerIdempotencyKey, openWaits, ownedWaitChains, readWithDeadline, rearmsCoalescableTimer, retryOutlivesMessage, runStepSingleFlight, schedulesWaitTimer, sendNearDueTimerOnce, sendStepDispatchMessages, stepCreationOf, stepDispatchMessage, stepMessageRetentionSeconds, stepsToReenqueue, waitCreatorMessageId, waitTimerMessage, waitTimersToArm, withRetryCreator } from "./workflow__core9.mjs";
// ../../node_modules/@workflow/core/dist/runtime/spec9/quickjs-entrypoint.js
/**
* QuickJS WebAssembly (WASM) VM integration with the Workflow DevKit.
*
* This module provides the entry point for running workflows in the
* QuickJS VM engine instead of the `node:vm` engine. Both engines
* implement the same event-replay execution model, where every invocation:
*
* 1. Loads the full event log for the run
* 2. Runs the workflow function from the top in a fresh QuickJS VM,
*    replaying the event log to resolve awaited primitives
* 3. On suspension: creates events + queues steps for new pending ops
* 4. On completion: creates run_completed
* 5. On failure: creates run_failed
*/
/** A QuickJS pending step as the shared step message's spec. */
function stepMessageSpecOf(step, fields) {
	return {
		correlationId: step.correlationId,
		stepName: step.stepId,
		...fields.resent ? { resent: true } : {},
		...fields.stepInput !== void 0 ? { input: fields.stepInput } : {},
		...fields.stepAttempt !== void 0 ? { stepAttempt: fields.stepAttempt } : {},
		...fields.stepCreatedEventId ? { stepCreatedEventId: fields.stepCreatedEventId } : {},
		...fields.stepCreatedAt ? { stepCreatedAt: fields.stepCreatedAt } : {}
	};
}
/**
* Sends the messages of `steps` as the node engine dispatches a pass's steps
* (see `sendStepDispatchMessages`). Rejects if any message failed to go out;
* the ones that did are reported through `onSent`.
*/
async function queueStepMessages(params) {
	const { world, workflowRun, steps, namespace, wfdiag } = params;
	if (steps.length === 0) return;
	const traceCarrier = await params.nextTraceCarrier();
	await sendStepDispatchMessages(world, getWorkflowQueueName(workflowRun.workflowName, namespace), steps, ({ step, stepAttempt, stepCreatedAt, resent }) => stepDispatchMessage({
		run: workflowRun,
		step: stepMessageSpecOf(step, {
			stepAttempt,
			stepCreatedAt,
			resent
		}),
		traceCarrier
	}), (batch) => {
		for (const { step } of batch) {
			params.onSent?.(step.correlationId);
			wfdiag("step_queued", {
				stepId: step.stepId,
				correlationId: step.correlationId,
				purpose: "dispatch",
				delaySeconds: 0
			});
		}
	});
}
/**
* Queue a step for background execution via the unified workflow queue
* (V2 architecture). The combined handler in runtime.ts dispatches
* messages with `stepId` to executeStep, which works for both VM engines.
* `delaySeconds` supports retry/throttle backoff.
*/
async function queueStepMessage(params) {
	const { world, workflowRun, step, delaySeconds, namespace, nextTraceCarrier, stepInput, wfdiag } = params;
	const traceCarrier = await nextTraceCarrier();
	await sendStepDispatchMessages(world, getWorkflowQueueName(workflowRun.workflowName, namespace), [step], () => stepDispatchMessage({
		run: workflowRun,
		step: stepMessageSpecOf(step, {
			stepInput,
			stepAttempt: params.stepAttempt,
			stepCreatedEventId: params.stepCreatedEventId,
			stepCreatedAt: params.stepCreatedAt
		}),
		traceCarrier,
		delaySeconds
	}));
	params.onSent?.(step.correlationId);
	wfdiag("step_queued", {
		stepId: step.stepId,
		correlationId: step.correlationId,
		purpose: "dispatch",
		delaySeconds: delaySeconds ?? 0
	});
}
async function runWorkflowWithQuickJS(params) {
	const { workflowCode, workflowName, workflowRun, preloadedEvents, preloadedEventsComplete, preloadedCursor, runInput, parentSpan, maxEventsLimit, deliveryAttempt, armsNearDueWaits = true, ownerMessageId, requestId, namespace, waitContinuation, turbo } = params;
	/** See `stepResends` in the params. */
	const stepResends = params.stepResends ?? ((events) => new Set(stepsToReenqueue({
		events,
		deliveryCount: deliveryAttempt,
		nowMs: Date.now()
	}).resend));
	/**
	* Attempt number for the continuation this invocation is about to arm for
	* `correlationId`. One higher than the incoming continuation's when this
	* invocation IS that continuation and the wait is still pending — the only
	* situation in which the previous key is spent. Every other caller, and
	* every other wait, starts at 0 and keys exactly as it did before attempts
	* existed.
	*/
	const nextWaitContinuationAttempt = (correlationId) => waitContinuation?.correlationId === correlationId ? waitContinuation.attempt + 1 : 0;
	/**
	* Whether this delivery may arm the timer of the wait `correlationId`: it
	* is in a wait chain this delivery owns, this delivery is about to write
	* it, or this is the wait's own timer delivery (see `ownedWaitChains` and
	* `schedulesWaitTimer`). Other deliveries leave the timer alone, so timer
	* messages do not pile up across suspensions. Assigned once the log is
	* loaded.
	*/
	let armsWaitTimer = () => true;
	/** The chain a wait is in: its creator, or this delivery's own message. */
	let waitChainEvent = () => void 0;
	/** Waits whose `wait_completed` this delivery committed. */
	const completedWaits = params.completedWaits ?? /* @__PURE__ */ new Set();
	/** Waits whose timer this invocation sent. */
	const scheduledWaitContinuations = /* @__PURE__ */ new Set();
	/**
	* A timer wake: delayed, and keyed by its hop (`waitTimerMessage`), or, a
	* near-due re-arm, by the sender's second (`nearDueTimerIdempotencyKey`).
	*/
	const queueWaitTimer = async (correlationId, seconds, resumeAtMs, options = {}) => {
		const nowMs = Date.now();
		const attempt = nextWaitContinuationAttempt(correlationId);
		const timer = waitTimerMessage({
			correlationId,
			resumeAtMs,
			seconds,
			nowMs,
			attempt
		});
		const send = async (idempotencyKey) => queueMessage(world, getWorkflowQueueName(workflowRun.workflowName, namespace), {
			runId,
			traceCarrier: await nextTraceCarrier(),
			requestedAt: /* @__PURE__ */ new Date(),
			waitContinuation: timer.waitContinuation
		}, {
			specVersion: workflowRun.specVersion,
			delaySeconds: timer.delaySeconds,
			idempotencyKey
		});
		if (options.nearDue || rearmsCoalescableTimer({
			mayHoldCoalescedTimer: armsNearDueWaits,
			intermediate: timer.waitContinuation.resumeAtMs !== void 0,
			attempt
		})) {
			const key = nearDueTimerIdempotencyKey({
				correlationId,
				resumeAtMs,
				nowMs
			});
			await sendNearDueTimerOnce(key, () => send(key));
		} else await send(timer.idempotencyKey);
		params.onWaitTimerSent?.(correlationId);
	};
	/**
	* Arms the timer of each candidate `waitTimersToArm` picks (the earliest
	* open wait of each chain, and the wait a timer delivery is for) that
	* this delivery has not armed yet.
	*/
	const armWaitTimers = async (candidates) => {
		const owned = candidates.filter((wait) => !completedWaits.has(wait.correlationId) && armsWaitTimer(wait.correlationId)).map((wait) => ({
			...wait,
			event: waitChainEvent(wait.correlationId)
		}));
		for (const wait of waitTimersToArm(owned, ownerMessageId ?? "", waitContinuation?.correlationId)) {
			if (scheduledWaitContinuations.has(wait.correlationId)) continue;
			scheduledWaitContinuations.add(wait.correlationId);
			await queueWaitTimer(wait.correlationId, wait.seconds, wait.resumeAtMs);
			wfdiag("wait_continuation_scheduled", {
				correlationId: wait.correlationId,
				delaySeconds: wait.seconds
			});
		}
	};
	/**
	* Arms the next timer of each wait chain of another message whose wait
	* this delivery completed, right after the completion: the delivery may
	* end in a handoff before any later sweep, and the next delivery does not
	* know which waits this one completed.
	*/
	const armCompletedChains = async (log) => {
		const now = Date.now();
		await armWaitTimers(openWaits(log).filter((wait) => {
			const creator = waitCreatorMessageId(wait.event);
			return creator !== void 0 && creator !== ownerMessageId;
		}).map((wait) => ({
			correlationId: wait.correlationId,
			resumeAtMs: wait.resumeAtMs,
			seconds: Math.max(1, Math.ceil((wait.resumeAtMs - now) / 1e3))
		})));
	};
	/**
	* Sends, before this delivery commits the `wait_completed` of each wait in
	* `completing`, the next timer of each of their chains
	* (`chainTimersBeforeCompletion`): a failure after the commit would leave
	* the redelivery not knowing this delivery completed the wait.
	*/
	const armChainsBeforeCompletion = async (log, completing) => {
		if (completing.length === 0) return;
		const now = Date.now();
		for (const wait of chainTimersBeforeCompletion({
			openWaits: openWaits(log),
			completing
		})) {
			if (scheduledWaitContinuations.has(wait.correlationId)) continue;
			scheduledWaitContinuations.add(wait.correlationId);
			const seconds = Math.max(1, Math.ceil((wait.resumeAtMs - now) / 1e3));
			try {
				await queueWaitTimer(wait.correlationId, seconds, wait.resumeAtMs);
			} catch (err) {
				scheduledWaitContinuations.delete(wait.correlationId);
				throw err;
			}
			wfdiag("wait_continuation_scheduled", {
				correlationId: wait.correlationId,
				delaySeconds: seconds,
				beforeCompletion: true
			});
		}
	};
	const nextTraceCarrier = params.nextTraceCarrier ?? (() => serializeTraceCarrier());
	const world = await getWorld();
	const runId = workflowRun.runId;
	const invocationStart = tick();
	const workflowCodeForVM = stripInlineSourceMap(workflowCode);
	const invocationId = `inv_${Math.random().toString(36).slice(2, 10)}`;
	const wfdiag = (checkpoint, fields) => {
		try {
			runtimeLogger.debug("QUICKJS_VM_DIAG", {
				checkpoint,
				runId,
				invocationId,
				tElapsedMs: Math.round(tick() - invocationStart),
				...fields
			});
		} catch {}
	};
	parentSpan?.setAttributes({ ...WorkflowVm("quickjs") });
	wfdiag("enter", {
		workflowName,
		deliveryAttempt,
		hasPreloadedEvents: Array.isArray(preloadedEvents) && preloadedEvents.length > 0,
		preloadedEventCount: preloadedEvents?.length ?? 0,
		hasRunInput: !!runInput
	});
	const workflowId = workflowName;
	const rawKey = await world.getEncryptionKeyForRun?.(workflowRun);
	const encryptionKey = rawKey ? await deriveRunPayloadKeys(rawKey) : void 0;
	const snapshotsStorage = world.experimental_snapshots;
	let snapshotThreshold = snapshotsStorage ? getSnapshotThresholdForHandler(workflowRun, (message) => warnOnce(`snapshot-threshold:${message}`, () => runtimeLogger.warn("QuickJS runtime: invalid snapshot threshold, snapshotting disabled", {
		workflowRunId: runId,
		message
	}))) : 0;
	const snapshotPolicyThreshold = snapshotThreshold;
	if (snapshotThreshold > 0 && !encryptionKey && !isUnencryptedSnapshottingAllowed()) {
		if (isSnapshotThresholdConfigured(workflowRun)) warnOnce("snapshot-unencrypted", () => runtimeLogger.warn("QuickJS runtime: VM snapshotting is configured but this run has no encryption key; snapshots are disabled. Set WORKFLOW_SNAPSHOT_ALLOW_UNENCRYPTED=1 to store them unencrypted.", { workflowRunId: runId }));
		snapshotThreshold = 0;
	}
	let existingSnapshot = null;
	let snapshotFallbackReason;
	let snapshotStored = false;
	const snapshotLoadStart = tick();
	const preloadBelowThreshold = preloadedEventsComplete === true && Array.isArray(preloadedEvents) && preloadedEvents.length < snapshotThreshold;
	if (snapshotsStorage && snapshotThreshold > 0 && !turbo && !isFirstInvocation(preloadedEvents) && !preloadBelowThreshold && !runsBelowSnapshotThreshold.has(runId)) try {
		const loaded = await snapshotsStorage.load(runId);
		if (loaded) {
			const version = loaded.metadata.formatVersion;
			const outOfBounds = checkSnapshotMetadataBounds(loaded.metadata);
			if (version !== 4 || loaded.metadata.rngDraws === void 0 || loaded.metadata.serdeRootPtr === void 0 || loaded.metadata.engineVersion !== "3.4.0") {
				snapshotFallbackReason = "format_mismatch";
				runtimeLogger.warn("QuickJS runtime: snapshot format/engine mismatch, falling back to full replay", {
					workflowRunId: runId,
					snapshotVersion: version,
					expectedVersion: 4,
					snapshotEngine: loaded.metadata.engineVersion,
					expectedEngine: "3.4.0"
				});
			} else if (outOfBounds) {
				snapshotFallbackReason = "out_of_bounds";
				runtimeLogger.warn("QuickJS runtime: snapshot metadata out of bounds, falling back to full replay", {
					workflowRunId: runId,
					message: outOfBounds
				});
			} else existingSnapshot = {
				data: await openSnapshot({
					runId,
					stored: loaded.data,
					metadata: loaded.metadata,
					encryptionKey
				}),
				metadata: loaded.metadata
			};
			snapshotStored = true;
		}
	} catch (err) {
		snapshotFallbackReason = err instanceof SnapshotRejectedError ? err.reason : "load_failed";
		runtimeLogger.warn("QuickJS runtime: snapshot load failed, falling back to full replay", {
			workflowRunId: runId,
			reason: snapshotFallbackReason,
			message: err?.message
		});
	}
	const snapshotRestoreMs = Math.round(tick() - snapshotLoadStart);
	wfdiag("snapshot_load", {
		threshold: snapshotThreshold,
		restored: !!existingSnapshot,
		eventsCursor: existingSnapshot?.metadata.eventsCursor ?? null
	});
	let events;
	let eventsFetchedPages = 0;
	const snapshotCursor = existingSnapshot?.metadata.eventsCursor ?? null;
	let loadedCovered = true;
	let loadedCursor = null;
	const usePreloaded = !existingSnapshot && (turbo !== void 0 || preloadedEventsComplete === true && Array.isArray(preloadedEvents) && preloadedEvents.length > 0 || isFirstInvocation(preloadedEvents));
	if (usePreloaded) {
		events = preloadedEvents ?? [];
		loadedCursor = preloadedCursor ?? null;
	} else {
		const read = await listRunLogFrom(world, runId, snapshotCursor, 9);
		eventsFetchedPages += read.pages;
		events = read.events;
		loadedCursor = read.cursor;
		loadedCovered = read.covered;
	}
	await republishOwedForceClaimVictimWakes(world, runId, events);
	const loadedPosition = !loadedCovered ? void 0 : usePreloaded ? events.length : (existingSnapshot?.metadata.eventCount ?? 0) + events.length;
	const logView = new QuickJSLogView(events, loadedCursor, loadedPosition);
	turbo?.runStarted.then((result) => {
		logView.absorb(result, { deliverEvent: deliversOwnEvent("run_started") });
	}, () => {});
	/**
	* Turbo: whether inline bodies still start ahead of their start. Ends for
	* the rest of the delivery at the first suspension with a hook or a wait,
	* as on the node engine.
	*/
	let turboOptimistic = turbo?.optimistic === true;
	waitChainEvent = (correlationId) => events.find((event) => event.eventType === "wait_created" && event.correlationId === correlationId);
	armsWaitTimer = (correlationId) => ownerMessageId === void 0 || params.recovery === true || schedulesWaitTimer({
		wait: waitChainEvent(correlationId),
		correlationId,
		timerFor: waitContinuation?.correlationId,
		ownedChains: ownedWaitChains({
			events,
			messageId: ownerMessageId,
			completedWaits,
			timerFor: waitContinuation?.correlationId,
			redelivery: deliveryAttempt !== 1
		})
	});
	const writeEvent = (data, eventParams) => params.writer ? params.writer.create(data, eventParams) : world.events.create(runId, data, eventParams);
	/**
	* Whether a write's own event is delivered to the VM off its response:
	* `wait_completed` (nothing in it for a VM to resolve), and the run's
	* start, step and hook events when they go through the in-band writer. An
	* inline step then costs no listing: its creation, start and outcome reach
	* the VM from the writes that made them, in position order behind whatever
	* their reports carry, so the VM still consumes its own outcome only after
	* it committed. A hook's creation reaches the VM the same way, so a pass
	* the live feed wakes before any listing sees the hook as created and does
	* not write its `hook_created` a second time (which a World with the token
	* already taken answers with a `hook_conflict`).
	*/
	const deliversOwnEvent = (eventType) => eventType === "wait_completed" || params.writer !== void 0 && (eventType === "run_started" || eventType.startsWith("step_") || eventType.startsWith("hook_"));
	const createEvent = async (data, eventParams) => {
		const result = await writeEvent(data, {
			resolveData: "skip-step-inputs",
			...eventParams,
			...logView.snapshotParams()
		});
		if (typeof eventParams?.sinceCursor === "string" && result.events !== void 0) {
			logView.absorb({ event: result.event });
			const advanced = logView.absorbDelta(eventParams.sinceCursor, {
				events: result.events,
				cursor: result.cursor ?? null,
				hasMore: result.hasMore ?? false
			});
			wfdiag("inline_delta_absorbed", {
				eventType: data.eventType,
				events: result.events.length,
				hasMore: result.hasMore ?? false,
				cursorAdvanced: advanced
			});
			return result;
		}
		if (logView.absorb(result, { deliverEvent: deliversOwnEvent(data.eventType) }).truncated) runtimeLogger.debug("QuickJS runtime: dropped a truncated skipped-slot report", {
			workflowRunId: runId,
			eventType: data.eventType,
			eventId: result.event?.eventId,
			offered: result.events?.length ?? 0
		});
		return result;
	};
	/**
	* The create for writes that end the run (`run_completed`, `run_failed`,
	* and the terminal drain of leftover ops): no position named and no page
	* asked for, because nothing replays a finished run's log. The node
	* engine's `deltaRequestCursor` makes the same exclusion for `sinceCursor`.
	*/
	const terminalCreateEvent = (data, eventParams) => writeEvent(data, eventParams);
	/**
	* Sends one creation batch of a pass (see `CreationBatches`) through the
	* in-band writer and folds it into the log view as {@link createEvent}
	* folds a single write: the batch's skipped-slot report, then each
	* committed creation. Absent without a writer or a World `createBatch`.
	*/
	const writeCreationBatch = params.writer?.supportsBatch ? async (events) => {
		const written = await params.writer.createBatch(events.map((event) => ({ event })), {
			...requestId ? { requestId } : {},
			...logView.snapshotParams()
		});
		if (logView.absorb({
			events: written.events,
			hasMore: written.hasMore
		}).truncated) runtimeLogger.debug("QuickJS runtime: dropped a truncated skipped-slot report", {
			workflowRunId: runId,
			eventType: "creation_batch",
			offered: written.events?.length ?? 0
		});
		for (const item of written.results) {
			if (item.error !== void 0) continue;
			logView.absorb({ event: item.event }, { deliverEvent: deliversOwnEvent(item.event.eventType) });
		}
		return written;
	} : void 0;
	let restoredEventCount = existingSnapshot?.metadata.eventCount ?? 0;
	if (maxEventsLimit !== void 0 && restoredEventCount + events.length >= maxEventsLimit) throw new MaxEventsExceededError(restoredEventCount + events.length, maxEventsLimit);
	maybeWarnApproachingEventLimit({
		runId,
		workflowName,
		eventCount: restoredEventCount + events.length,
		limit: maxEventsLimit,
		isQuickJS: true
	});
	parentSpan?.setAttributes({
		...QuickJSEventsPreloaded(usePreloaded),
		...QuickJSEventsFetchedCount(events.length),
		...QuickJSEventsFetchedPages(eventsFetchedPages)
	});
	wfdiag("events_fetched", {
		eventCount: events.length,
		eventsFetchedPages,
		usePreloaded,
		eventTypes: events.reduce((acc, e) => {
			acc[e.eventType] = (acc[e.eventType] ?? 0) + 1;
			return acc;
		}, {})
	});
	const now = Date.now();
	const completedWaitIds = new Set(events.filter((e) => e.eventType === "wait_completed").map((e) => e.correlationId));
	const isElapsedWait = (event) => {
		if (event.eventType !== "wait_created" || !event.correlationId || completedWaitIds.has(event.correlationId)) return false;
		const resumeAt = event.eventData?.resumeAt;
		return !!resumeAt && (now >= new Date(resumeAt).getTime() || params.wakeUpWaits?.has(event.correlationId) === true);
	};
	await armChainsBeforeCompletion(events, events.filter(isElapsedWait).map((event) => event.correlationId));
	for (const event of events) {
		if (!isElapsedWait(event) || event.eventType !== "wait_created") continue;
		const correlationId = event.correlationId;
		try {
			const result = await createEvent({
				eventType: "wait_completed",
				specVersion: 9,
				correlationId,
				eventData: { resumeAt: new Date(event.eventData.resumeAt) }
			});
			completedWaits.add(correlationId);
			if (!logView.tracking && result.event) events.push(result.event);
		} catch (err) {
			if (EntityConflictError.is(err)) continue;
			throw err;
		}
	}
	events.push(...logView.takeContiguous());
	if (completedWaits.size > 0) await armCompletedChains(events);
	const port = process.env.VERCEL_URL !== void 0 ? void 0 : await getPortLazy();
	runtimeLogger.debug("QuickJS runtime: invoking VM", {
		workflowRunId: runId,
		workflowId,
		eventCount: events.length
	});
	let session;
	try {
		session = await startQuickJSWorkflow({
			workflowCode: workflowCodeForVM,
			workflowId,
			workflowRun,
			events,
			existingSnapshot,
			worldCapabilities: world.capabilities,
			encryptionKey,
			port,
			runInput
		});
	} catch (err) {
		if (!existingSnapshot) throw err;
		runtimeLogger.warn("QuickJS runtime: snapshot restore failed, falling back to full replay", {
			workflowRunId: runId,
			message: err?.message
		});
		wfdiag("snapshot_restore_failed", { message: err?.message });
		snapshotFallbackReason = "restore_failed";
		existingSnapshot = null;
		restoredEventCount = 0;
		const read = await listRunLogFrom(world, runId, null, 9);
		eventsFetchedPages += read.pages;
		events = read.events;
		logView.markFed(events);
		if (read.covered) logView.setPosition(read.cursor, events.length);
		else logView.advanceCursor(read.cursor);
		session = await startQuickJSWorkflow({
			workflowCode: workflowCodeForVM,
			workflowId,
			workflowRun,
			events,
			worldCapabilities: world.capabilities,
			encryptionKey,
			port,
			runInput
		});
	}
	let result = session.result;
	if (existingSnapshot) runtimeLogger.info("QuickJS runtime: restored VM snapshot", {
		workflowRunId: runId,
		deltaEvents: events.length,
		restoreMs: snapshotRestoreMs
	});
	if (snapshotThreshold > 0) parentSpan?.setAttributes({
		...QuickJSSnapshotRestored(!!existingSnapshot),
		...existingSnapshot ? {
			...QuickJSSnapshotDeltaEvents(events.length),
			...QuickJSSnapshotRestoreMs(snapshotRestoreMs)
		} : {},
		...snapshotFallbackReason ? QuickJSSnapshotFallbackReason(snapshotFallbackReason) : {}
	});
	runtimeLogger.debug("QuickJS runtime: VM returned", {
		workflowRunId: runId,
		completed: !!result.completed,
		suspended: !!result.suspended,
		failed: !!result.failed,
		pendingOpsCount: result.suspended?.pendingOperations?.length
	});
	wfdiag("vm_returned", {
		outcome: result.completed ? "completed" : result.suspended ? "suspended" : result.failed ? "failed" : "unknown",
		pendingOpsCount: result.suspended?.pendingOperations?.length ?? 0,
		pendingOpSummary: result.suspended?.pendingOperations?.map((p) => ({
			type: p.type,
			correlationId: p.correlationId,
			hasCreatedEvent: p.hasCreatedEvent,
			...p.type === "step" ? { stepId: p.stepId } : {}
		})),
		failureMessage: result.failed?.message,
		failureName: result.failed?.name
	});
	const seenEventIds = /* @__PURE__ */ new Set();
	for (const e of events) if (e.eventId) seenEventIds.add(e.eventId);
	let eventsProcessedSinceSnapshot = events.length;
	const executedStepIds = /* @__PURE__ */ new Set();
	const writtenOpIds = /* @__PURE__ */ new Set();
	const inlineCreatedStepIds = /* @__PURE__ */ new Set();
	const queuedStepIds = /* @__PURE__ */ new Set();
	const recordedAbortIds = /* @__PURE__ */ new Set();
	const completedWaitIds2 = /* @__PURE__ */ new Set();
	const maxInlineSteps = getMaxInlineSteps();
	const budget = new ReplayBudget();
	const workflowStartedAt = workflowRun.startedAt ? +workflowRun.startedAt : Date.now();
	const rootRunId = workflowRun.attributes?.["$rootRunId"] ?? runId;
	let inlineStepsExecuted = 0;
	let runGone = false;
	let pendingRequeueSignal = false;
	let capturedSnapshot;
	let throttledReplaySeconds;
	/**
	* Fetch all events not yet processed by the live VM (log order), reading
	* from where the log was last read to. A World's cursor never passes a
	* position whose writer is still in flight, so reading forward from it
	* cannot skip an event; the id set is what makes a re-read of the same
	* span (after a queued page or a delta moved the view ahead of the cursor)
	* harmless.
	*/
	const fetchUnseenEvents = async () => {
		const unseen = [];
		let cursor = logView.logCursor;
		let listed = 0;
		let listedWithoutCursor = false;
		let hasMore = true;
		while (hasMore) {
			const pageCursor = cursor ?? void 0;
			const response = await readWithDeadline((signal) => world.events.list({
				runId,
				pagination: {
					sortOrder: "asc",
					cursor: pageCursor,
					limit: 1e3
				},
				resolveData: "skip-step-inputs",
				specVersion: 9,
				...signal ? { signal } : {}
			}), {
				timeoutMs: getOrchestratorReadTimeoutMs(),
				label: "Event log read",
				runId
			});
			for (const e of response.data) {
				if (e.eventId && seenEventIds.has(e.eventId)) continue;
				if (e.eventId) seenEventIds.add(e.eventId);
				unseen.push(e);
			}
			if (response.cursor) {
				cursor = response.cursor;
				listed += response.data.length;
			} else if (response.data.length > 0) listedWithoutCursor = true;
			hasMore = response.data.length > 0 && response.cursor != null;
		}
		logView.advanceCursor(cursor, listedWithoutCursor ? void 0 : listed);
		logView.markFed(unseen);
		return unseen;
	};
	/**
	* Events a World handed back on this invocation's writes that the VM can
	* take now: the contiguous run above what it has (see
	* `QuickJSLogView.takeContiguous`). Delivered ahead of `fetchUnseenEvents`
	* so a write's response, not a listing, is what usually carries the log
	* forward, which is the round-trip the page exists to save. Empty when
	* nothing is queued or the next position is not in hand, and the caller
	* lists.
	*/
	const takeQueuedEvents = () => {
		const queued = logView.takeContiguous();
		for (const e of queued) if (e.eventId) seenEventIds.add(e.eventId);
		return queued;
	};
	const inFlightInline = /* @__PURE__ */ new Map();
	const settledInline = [];
	let inlineFeed;
	/** Events the live feed delivered so far in this invocation. */
	let fedEventCount = 0;
	/**
	* Starts the live feed once: events other writers commit (a background
	* step's outcome, a hook payload, a cancellation) are pushed or polled into
	* the view and wake the loop.
	*/
	const ensureInlineFeed = () => {
		if (inlineFeed || !logView.tracking) return;
		inlineFeed = new LiveLogFeed(world, runId, {
			afterSlot: Math.max(maxEventSlot(events) ?? 0, logView.highestKnownSlot ?? 0),
			cursor: logView.logCursor,
			pollIntervalMs: getOrchestratorPollIntervalMs(),
			feedPollIntervalMs: getOrchestratorFeedPollIntervalMs(),
			onEvents: (fed) => {
				fedEventCount += fed.length;
				logView.absorb({ events: fed });
				notifyProgress();
			},
			onFeedDown: () => notifyProgress()
		});
		inlineFeed.start();
	};
	let progressDirty = false;
	let progressWaiter;
	const notifyProgress = () => {
		progressDirty = true;
		const waiter = progressWaiter;
		progressWaiter = void 0;
		waiter?.();
	};
	/**
	* Inline steps an earlier delivery created and did not finish: their start
	* was refused for load, or the delivery that started them died before the
	* outcome. This orchestrator runs them inline again (attempt = their
	* `step_started` count + 1). Read from the delivery's full log, since a
	* restored snapshot's log holds only the suffix after it.
	*/
	const fullLog = () => {
		const byId = /* @__PURE__ */ new Map();
		for (const e of params.preloadedEventsComplete ? params.preloadedEvents ?? [] : []) byId.set(e.eventId, e);
		for (const e of events) byId.set(e.eventId, e);
		return [...byId.values()].sort((a, b) => a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0);
	};
	const logStepStates = () => new Map(analyzeLogSteps(fullLog()).map((s) => [s.correlationId, s]));
	let loggedSteps;
	const stepInputFromLog = async (state) => {
		const created = events.find((e) => e.eventId === state.createdEventId) ?? params.preloadedEvents?.find((e) => e.eventId === state.createdEventId);
		if ((created?.eventType === "step_created" || created?.eventType === "step_started") && created.eventData?.input !== void 0) return created.eventData.input;
		const read = await world.events.get(runId, state.createdEventId, {
			resolveData: "all",
			specVersion: 9
		});
		const input = read.eventType === "step_created" || read.eventType === "step_started" && stepCreationOf(read) !== void 0 ? read.eventData?.input : void 0;
		if (input === void 0) throw new WorkflowRuntimeError(`Event "${state.createdEventId}" is not a step's creation`);
		return input;
	};
	/**
	* Writes a new inline step's creation: the first attempt's `step_started`,
	* carrying what a `step_created` carries (stepName, workflowName, input,
	* `inline: true`) but no `creatorMessageId`, which only a background step's
	* creation needs. A single-orchestrator run records an
	* inline step by that start alone, so the executor writes no start of its
	* own. A refusal is the start's refusal (a throttle defers the delivery, a
	* finished run ends the attempt). Mirrors the node engine's creation batch
	* (`planStepsAndWaits`).
	*/
	const createInlineStep = async (step, input) => {
		const postSentAtMs = Date.now();
		const written = await createEvent({
			eventType: "step_started",
			specVersion: 9,
			correlationId: step.correlationId,
			eventData: {
				stepName: step.stepId,
				workflowName: workflowRun.workflowName,
				input,
				inline: true,
				attempt: 1
			}
		}, {
			computeInstanceId: COMPUTE_INSTANCE_ID,
			...requestId ? { requestId } : {}
		});
		return {
			startedAt: written.event ? new Date(written.event.createdAt) : new Date(postSentAtMs),
			postSentAtMs,
			completedAtMs: Date.now()
		};
	};
	/**
	* Starts one inline step's body; never awaited here. `optimistic` (turbo)
	* starts it before its `step_created` and `step_started` commit.
	*/
	const launchInline = (step, resume, optimistic = false) => {
		executedStepIds.add(step.correlationId);
		inlineStepsExecuted++;
		if (inFlightInline.size === 0) budget.pause();
		ensureInlineFeed();
		const run = runStepSingleFlight(runId, step.correlationId, async () => {
			let input;
			let startAfter;
			if (resume) input = await stepInputFromLog(resume);
			else {
				input = await encrypt(step.input, encryptionKey);
				inlineCreatedStepIds.add(step.correlationId);
				startAfter = createInlineStep(step, input);
				startAfter.catch(() => {});
			}
			return executeStep({
				world,
				createEvent: async (data, eventParams) => {
					const written = await writeEvent(withRetryCreator(data, ownerMessageId), {
						...eventParams,
						...logView.snapshotParams()
					});
					logView.absorb(written, { deliverEvent: deliversOwnEvent(data.eventType) });
					return written;
				},
				workflowRunId: runId,
				workflowDeploymentId: workflowRun.deploymentId,
				workflowName: workflowRun.workflowName,
				workflowStartedAt,
				requestId,
				rootRunId,
				stepId: step.correlationId,
				stepName: step.stepId,
				encryptionKey,
				runSpecVersion: workflowRun.specVersion,
				attempt: resume ? resume.starts + 1 : 1,
				...resume?.firstStartedAt ? { firstStartedAt: resume.firstStartedAt } : {},
				input,
				forceOptimisticStart: optimistic && !resume,
				...turbo ? { runReadyBarrier: turbo.runReadyBarrier } : {},
				...startAfter ? { startAfter } : {},
				beforeBody: () => params.writer?.assertActive(),
				retryOutlivesMessage: (retryAtMs) => retryOutlivesMessage({
					messageCreatedAt: /* @__PURE__ */ new Date(),
					retentionSeconds: stepMessageRetentionSeconds(getStepFunction(step.stepId)?.maxRetries ?? 3),
					retryAtMs
				})
			});
		}, "debug").then((value) => {
			settledInline.push({
				step,
				outcome: {
					status: "fulfilled",
					value
				}
			});
		}, (reason) => {
			settledInline.push({
				step,
				outcome: {
					status: "rejected",
					reason
				}
			});
		}).finally(() => {
			inFlightInline.delete(step.correlationId);
			if (inFlightInline.size === 0) budget.resume();
			notifyProgress();
		});
		inFlightInline.set(step.correlationId, run);
	};
	/** Lets every running inline body settle, and stops the live feed. */
	const drainInline = async () => {
		while (inFlightInline.size > 0) await Promise.allSettled([...inFlightInline.values()]);
		inlineFeed?.stop();
		inlineFeed = void 0;
	};
	/**
	* Acts on the inline bodies that settled since the last turn. A body that
	* threw (a superseded writer, a transport error) ends the delivery once
	* every other body has settled.
	*/
	const processSettledInline = async () => {
		const settled = settledInline.splice(0);
		let failure;
		for (const { step, outcome } of settled) {
			if (outcome.status === "rejected") {
				if (failure === void 0 || OrchestratorSupersededError.is(outcome.reason)) failure = { reason: outcome.reason };
				continue;
			}
			const result = outcome.value;
			if (result.type === "throttled") throttledReplaySeconds = Math.max(throttledReplaySeconds ?? 0, result.timeoutSeconds);
			else if (result.type === "retry") {
				queuedStepIds.add(step.correlationId);
				await queueStepMessage({
					world,
					workflowRun,
					step,
					delaySeconds: result.timeoutSeconds,
					namespace,
					nextTraceCarrier,
					onSent: params.onStepMessageSent,
					stepAttempt: 2,
					wfdiag
				});
			} else if (result.type === "gone") runGone = true;
			else pendingRequeueSignal = true;
		}
		if (settled.length > 0) wfdiag("inline_steps_settled", {
			count: settled.length,
			outcomes: settled.map(({ outcome }) => outcome.status === "fulfilled" ? outcome.value.type : "rejected")
		});
		if (failure !== void 0) {
			await drainInline();
			throw failure.reason;
		}
	};
	/**
	* Waits for a body to settle, a live-feed event, or the earliest open
	* wait's deadline, whichever comes first.
	*/
	const waitForInlineProgress = async (pendingOperations) => {
		if (progressDirty) {
			progressDirty = false;
			return;
		}
		let dueMs;
		for (const op of pendingOperations) {
			if (op.type !== "wait") continue;
			const wait = op;
			if (completedWaitIds2.has(wait.correlationId)) continue;
			const at = new Date(wait.resumeAt).getTime();
			if (dueMs === void 0 || at < dueMs) dueMs = at;
		}
		let handle;
		await new Promise((resolve) => {
			progressWaiter = resolve;
			if (dueMs !== void 0) handle = setTimeout(resolve, Math.max(0, dueMs - Date.now()));
		});
		if (handle) clearTimeout(handle);
		progressWaiter = void 0;
		progressDirty = false;
	};
	/**
	* Keeps this delivery live while the run waits on work done elsewhere (see
	* `getOrchestratorLingerMs`). `true` once the feed delivered an event or a
	* wait fell due, so the loop takes another turn; `false` when the time ran
	* out without either, or the live feed is not (or stops being) live.
	*/
	const lingerForExternalWork = async (awaitsExternal, pendingOperations) => {
		const lingerMs = getOrchestratorLingerMs();
		if (!awaitsExternal || lingerMs <= 0 || params.lingerDeadlineMs === void 0 || !world.events.subscribe || !logView.tracking) return false;
		const untilMs = Math.min(Date.now() + lingerMs, params.lingerDeadlineMs);
		if (untilMs <= Date.now()) return false;
		ensureInlineFeed();
		if (!inlineFeed?.isLive) {
			wfdiag("linger", {
				outcome: "feed-down",
				lingeredMs: 0
			});
			return false;
		}
		const fedBefore = fedEventCount;
		const startedAtMs = Date.now();
		budget.pause();
		try {
			while (Date.now() < untilMs) {
				let handle;
				await Promise.race([waitForInlineProgress(pendingOperations), new Promise((resolve) => {
					handle = setTimeout(resolve, untilMs - Date.now());
				})]);
				clearTimeout(handle);
				progressWaiter = void 0;
				const waitDue = pendingOperations.some((op) => op.type === "wait" && !completedWaitIds2.has(op.correlationId) && new Date(op.resumeAt).getTime() <= Date.now());
				if (fedEventCount > fedBefore || waitDue) {
					wfdiag("linger", {
						outcome: "resumed",
						lingeredMs: Date.now() - startedAtMs
					});
					return true;
				}
				if (!inlineFeed?.isLive) {
					wfdiag("linger", {
						outcome: "feed-down",
						lingeredMs: Date.now() - startedAtMs
					});
					return false;
				}
			}
		} finally {
			budget.resume();
		}
		wfdiag("linger", {
			outcome: "idle",
			lingeredMs: Date.now() - startedAtMs
		});
		return false;
	};
	try {
		let iteration = 0;
		while (result.suspended && !runGone && !budget.isExhausted()) {
			iteration++;
			if (maxEventsLimit !== void 0 && restoredEventCount + seenEventIds.size >= maxEventsLimit) throw new MaxEventsExceededError(restoredEventCount + seenEventIds.size, maxEventsLimit);
			await processSettledInline();
			if (throttledReplaySeconds !== void 0 || runGone) break;
			const pendingOperations = result.suspended.pendingOperations;
			if (turboOptimistic && pendingOperations.some((op) => op.type !== "step" && op.type !== "attribute")) turboOptimistic = false;
			const healthySteps = pendingOperations.filter((op) => op.type === "step" && !op.hasCreatedEvent && !executedStepIds.has(op.correlationId) && !queuedStepIds.has(op.correlationId)).filter((step) => !step.serializationError);
			loggedSteps ??= logStepStates();
			const resumedInline = pendingOperations.flatMap((op) => {
				if (op.type !== "step" || !op.hasCreatedEvent) return [];
				if (executedStepIds.has(op.correlationId)) return [];
				if (queuedStepIds.has(op.correlationId)) return [];
				const state = loggedSteps?.get(op.correlationId);
				if (!state?.runnableInline) return [];
				return [{
					step: op,
					state
				}];
			});
			const inlineCandidates = maxInlineSteps <= 0 ? [] : healthySteps.slice(0, Math.max(0, maxInlineSteps - resumedInline.length));
			const inlineClaimCids = new Set(inlineCandidates.map((step) => step.correlationId));
			const opsToDispatch = pendingOperations.map((op) => op.type === "hook" && op.abortRequested && recordedAbortIds.has(op.correlationId) ? {
				...op,
				abortRequested: false
			} : op);
			for (const op of pendingOperations) if (op.type === "hook" && op.abortRequested) recordedAbortIds.add(op.correlationId);
			const overflowSteps = healthySteps.slice(inlineCandidates.length);
			const overflowCids = new Set(overflowSteps.map((step) => step.correlationId));
			const sendOverflowStep = (step, createdEventId, createdAt, input) => {
				queuedStepIds.add(step.correlationId);
				return queueStepMessage({
					world,
					workflowRun,
					step,
					namespace,
					nextTraceCarrier,
					onSent: params.onStepMessageSent,
					...createdEventId ? { stepCreatedEventId: createdEventId } : {},
					...createdAt ? { stepCreatedAt: createdAt } : {},
					...input && input.byteLength <= 131072 && (workflowRun.specVersion ?? 0) >= 3 ? { stepInput: input } : {},
					wfdiag
				});
			};
			const creationBatches = writeCreationBatch ? {
				write: writeCreationBatch,
				onStepsCreated: async (created) => {
					await Promise.all(created.flatMap(({ step, eventId, createdAt, input }) => overflowCids.has(step.correlationId) && !queuedStepIds.has(step.correlationId) ? [sendOverflowStep(step, eventId, createdAt, input)] : []));
				}
			} : void 0;
			if (opsToDispatch.some((op) => op.type === "wait" && !op.hasCreatedEvent && !writtenOpIds.has(op.correlationId))) {
				const now = Date.now();
				await armWaitTimers(opsToDispatch.flatMap((op) => {
					if (op.type !== "wait") return [];
					if (completedWaitIds2.has(op.correlationId)) return [];
					const resumeAtMs = new Date(op.resumeAt).getTime();
					if (resumeAtMs <= now) return [];
					return [{
						correlationId: op.correlationId,
						resumeAtMs,
						seconds: Math.max(1, Math.ceil((resumeAtMs - now) / 1e3))
					}];
				}));
			}
			const dispatched = await dispatchPendingOps({
				eventSpecVersion: 9,
				stampCreations: true,
				world,
				runId,
				workflowRun,
				encryptionKey,
				namespace,
				nextTraceCarrier,
				createEvent,
				...logView.tracking && typeof logView.logCursor === "string" ? { deltaCursor: logView.logCursor } : {},
				pendingOperations: opsToDispatch,
				skipStepCreation: /* @__PURE__ */ new Set([
					...inlineClaimCids,
					...inlineCreatedStepIds,
					...queuedStepIds,
					...executedStepIds
				]),
				writtenOpIds,
				creatorMessageId: ownerMessageId,
				finalizeUnserializableSteps: true,
				...creationBatches ? { creationBatches } : {},
				wfdiag
			});
			if (dispatched.createdAttributeEvent || dispatched.createdGetConflictHook || dispatched.createdHookConflict) pendingRequeueSignal = true;
			if (dispatched.failedSerializationStepCids.size > 0) {
				pendingRequeueSignal = true;
				for (const cid of dispatched.failedSerializationStepCids) executedStepIds.add(cid);
			}
			await Promise.all(overflowSteps.flatMap((step) => dispatched.reportedStepCids.has(step.correlationId) ? [] : [sendOverflowStep(step, dispatched.createdStepEventIds.get(step.correlationId), dispatched.createdStepCreatedAts.get(step.correlationId), dispatched.createdStepInputs.get(step.correlationId))]));
			const waitCompletePromises = [];
			const elapsedWaits = pendingOperations.filter((op) => op.type === "wait" && !completedWaitIds2.has(op.correlationId) && (new Date(op.resumeAt).getTime() - Date.now() <= 0 || params.wakeUpWaits?.has(op.correlationId) === true));
			await armChainsBeforeCompletion(fullLog(), elapsedWaits.map((wait) => wait.correlationId));
			for (const wait of elapsedWaits) {
				completedWaitIds2.add(wait.correlationId);
				waitCompletePromises.push((async () => {
					try {
						await createEvent({
							eventType: "wait_completed",
							specVersion: 9,
							correlationId: wait.correlationId,
							eventData: { resumeAt: new Date(wait.resumeAt) }
						});
						completedWaits.add(wait.correlationId);
					} catch (err) {
						if (EntityConflictError.is(err)) return;
						throw err;
					}
				})());
			}
			if (waitCompletePromises.length > 0) {
				await Promise.all(waitCompletePromises);
				await armCompletedChains(fullLog());
			}
			{
				const queued = takeQueuedEvents();
				const newEvents = queued.length > 0 ? queued : logView.behind ? await fetchUnseenEvents() : [];
				if (newEvents.length > 0) {
					pendingRequeueSignal = false;
					eventsProcessedSinceSnapshot += newEvents.length;
					result = await session.continueWithEvents(newEvents);
					wfdiag("inline_iteration", {
						iteration,
						phase: "feed",
						fedEvents: newEvents.length,
						fedFrom: queued.length > 0 ? "write-response" : "list",
						outcome: result.completed ? "completed" : result.failed ? "failed" : "suspended"
					});
					continue;
				}
			}
			const stepOps = pendingOperations.filter((op) => op.type === "step");
			const reenqueue = stepResends(events);
			const resend = [];
			let starts;
			for (const step of stepOps) {
				if (!step.hasCreatedEvent) continue;
				if (executedStepIds.has(step.correlationId)) continue;
				if (queuedStepIds.has(step.correlationId)) continue;
				if (!reenqueue.has(step.correlationId)) continue;
				queuedStepIds.add(step.correlationId);
				params.onStepResent?.(step.correlationId);
				starts ??= new Map(analyzeLogSteps(events).map((logStep) => [logStep.correlationId, logStep.starts]));
				const started = starts.get(step.correlationId) ?? 0;
				const created = events.find((event) => event.correlationId === step.correlationId && event.eventType === "step_created");
				resend.push({
					step,
					resent: true,
					...started > 0 ? { stepAttempt: started + 1 } : {},
					...created ? { stepCreatedAt: new Date(created.createdAt) } : {}
				});
			}
			await queueStepMessages({
				world,
				workflowRun,
				steps: resend,
				namespace,
				nextTraceCarrier,
				onSent: params.onStepMessageSent,
				wfdiag
			});
			if (inlineCandidates.length === 0 && resumedInline.length === 0 && inFlightInline.size === 0) {
				if (settledInline.length > 0) continue;
				if (await lingerForExternalWork(pendingOperations.some((op) => op.type === "hook" || op.type === "step" && (queuedStepIds.has(op.correlationId) || op.hasCreatedEvent && !executedStepIds.has(op.correlationId))) || awaitsExternalWork(fullLog()), pendingOperations)) continue;
				break;
			}
			const sweep = [];
			for (const op of pendingOperations) {
				if (op.type !== "wait") continue;
				const wait = op;
				if (completedWaitIds2.has(wait.correlationId)) continue;
				const resumeAtMs = new Date(wait.resumeAt).getTime();
				const seconds = Math.max(1, Math.ceil((resumeAtMs - Date.now()) / 1e3));
				sweep.push({
					correlationId: wait.correlationId,
					resumeAtMs,
					seconds
				});
			}
			await armWaitTimers(sweep);
			for (const { step, state } of resumedInline) launchInline(step, state);
			for (const step of inlineCandidates) launchInline(step, void 0, turboOptimistic);
			wfdiag("inline_iteration", {
				iteration,
				phase: "steps",
				launched: inlineCandidates.length + resumedInline.length,
				inFlight: inFlightInline.size
			});
			await waitForInlineProgress(pendingOperations);
		}
		await drainInline();
		await processSettledInline();
		if (snapshotThreshold > 0 && result.suspended) noteSnapshotThresholdProgress(runId, !existingSnapshot && restoredEventCount + seenEventIds.size < snapshotThreshold);
		const positionCursor = logView.logCursor;
		const positionCount = logView.eventsThroughCursor;
		if (snapshotThreshold > 0 && result.suspended && !runGone && eventsProcessedSinceSnapshot >= snapshotThreshold && positionCursor !== null && positionCount !== void 0 && logView.bufferedCount === 0 && !oversizedSnapshotRuns.has(runId)) try {
			capturedSnapshot = {
				...session.snapshot(),
				eventsCursor: positionCursor,
				eventsThroughCursor: positionCount
			};
			if (capturedSnapshot.data.byteLength > 33554432) {
				latchOversizedSnapshotRun(runId);
				runtimeLogger.warn("QuickJS runtime: snapshot exceeds the size ceiling, skipping persist for the rest of this run", {
					workflowRunId: runId,
					plaintextBytes: capturedSnapshot.data.byteLength,
					maxBytes: 33554432
				});
				capturedSnapshot = void 0;
			}
		} catch (err) {
			runtimeLogger.warn("QuickJS runtime: snapshot capture failed", {
				workflowRunId: runId,
				message: err?.message
			});
		}
	} finally {
		await drainInline();
		session.dispose();
	}
	if (capturedSnapshot && snapshotsStorage) {
		const snapshot = capturedSnapshot;
		const metadata = {
			eventsCursor: snapshot.eventsCursor,
			createdAt: /* @__PURE__ */ new Date(),
			eventCount: snapshot.eventsThroughCursor,
			rngDraws: snapshot.rngDraws,
			lastUlid: snapshot.lastUlid,
			serdeRootPtr: snapshot.serdeRootPtr,
			clockMs: snapshot.clockMs,
			engineVersion: snapshot.engineVersion,
			formatVersion: 4
		};
		snapshotStored = true;
		safeWaitUntil(trace("workflow.quickjs.snapshot.save", async (span) => {
			await new Promise((resolve) => setImmediate(resolve));
			const t0 = tick();
			const toStore = await sealSnapshot({
				runId,
				heap: snapshot.data,
				metadata,
				encryptionKey
			});
			await snapshotsStorage.save(runId, toStore, metadata);
			const status = await world.runs.get(runId, { resolveData: "none" }).then((run) => run.status).catch(() => void 0);
			const finished = status === "completed" || status === "failed" || status === "cancelled";
			if (finished) await snapshotsStorage.delete(runId);
			const saveMs = Math.round(tick() - t0);
			span?.setAttributes({
				...WorkflowRunId(runId),
				...QuickJSSnapshotSaveMs(saveMs),
				...QuickJSSnapshotPlaintextBytes(snapshot.data.byteLength),
				...QuickJSSnapshotStoredBytes(toStore.byteLength)
			});
			wfdiag("snapshot_saved", {
				plaintextBytes: snapshot.data.byteLength,
				storedBytes: toStore.byteLength,
				eventsCursor: snapshot.eventsCursor,
				eventsProcessedSinceSnapshot,
				rngDraws: snapshot.rngDraws,
				durationMs: saveMs,
				deletedForFinishedRun: finished
			});
		}), (err) => {
			runtimeLogger.warn("QuickJS runtime: snapshot save failed", {
				workflowRunId: runId,
				message: err?.message
			});
		});
	}
	parentSpan?.setAttributes({ ...QuickJSInlineSteps(inlineStepsExecuted) });
	const scheduleSnapshotDelete = () => {
		if (!snapshotsStorage) return;
		if (!(snapshotStored || snapshotPolicyThreshold > 0 && restoredEventCount + seenEventIds.size >= snapshotPolicyThreshold)) return;
		safeWaitUntil(Promise.resolve().then(() => snapshotsStorage.delete(runId)), (err) => {
			runtimeLogger.debug("QuickJS runtime: snapshot delete failed", {
				workflowRunId: runId,
				message: err?.message
			});
		});
	};
	if (result.completed) {
		runtimeLogger.info("QuickJS runtime: workflow completed", { workflowRunId: runId });
		parentSpan?.setAttributes({ ...QuickJSOutcome("completed") });
		if (result.completed.drainOperations?.length) try {
			await dispatchPendingOps({
				eventSpecVersion: 9,
				stampCreations: true,
				world,
				runId,
				workflowRun,
				encryptionKey,
				namespace,
				nextTraceCarrier,
				createEvent: terminalCreateEvent,
				skipStepCreation: /* @__PURE__ */ new Set([
					...inlineCreatedStepIds,
					...queuedStepIds,
					...executedStepIds
				]),
				writtenOpIds,
				pendingOperations: result.completed.drainOperations,
				wfdiag
			});
		} catch (err) {
			runtimeLogger.warn("QuickJS runtime: terminal drain failed", {
				workflowRunId: runId,
				message: err?.message
			});
		}
		try {
			await terminalCreateEvent({
				eventType: "run_completed",
				specVersion: 9,
				eventData: { output: await encrypt(result.completed.result, encryptionKey) }
			});
			wfdiag("exit_completed", { result: "run_completed_written" });
			scheduleSnapshotDelete();
		} catch (err) {
			if (EntityConflictError.is(err) || RunExpiredError.is(err)) {
				runtimeLogger.warn("Workflow already finished, skipping run_completed", { workflowRunId: runId });
				wfdiag("exit_completed", { result: "already_finished" });
				scheduleSnapshotDelete();
				return;
			}
			wfdiag("exit_completed_error", {
				errorName: err?.name,
				errorMessage: err?.message
			});
			throw err;
		}
		dispatchRunCompletedHooks(runId, workflowName);
	} else if (result.suspended) {
		const { pendingOperations } = result.suspended;
		runtimeLogger.info("QuickJS runtime: workflow suspended", {
			workflowRunId: runId,
			inlineStepsExecuted,
			pendingSteps: pendingOperations.filter((p) => p.type === "step").length,
			pendingWaits: pendingOperations.filter((p) => p.type === "wait").length,
			pendingOps: pendingOperations.map((p) => ({
				type: p.type,
				correlationId: p.correlationId,
				hasCreatedEvent: p.hasCreatedEvent,
				...p.type === "step" ? { stepId: p.stepId } : {}
			}))
		});
		parentSpan?.setAttributes({
			...QuickJSOutcome("suspended"),
			...QuickJSPendingOpsCount(pendingOperations.length)
		});
		if (runGone) {
			scheduleSnapshotDelete();
			wfdiag("exit_suspended", { action: "run_gone" });
			return;
		}
		if (throttledReplaySeconds !== void 0) {
			wfdiag("exit_suspended", {
				action: "throttled_step_deferred_replay",
				timeoutSeconds: throttledReplaySeconds
			});
			await queueMessage(world, getWorkflowQueueName(workflowRun.workflowName, namespace), {
				runId,
				traceCarrier: await nextTraceCarrier(),
				requestedAt: /* @__PURE__ */ new Date()
			}, {
				specVersion: workflowRun.specVersion,
				delaySeconds: throttledReplaySeconds
			});
			return;
		}
		const requeueImmediately = async () => {
			if (params.continueInNextDelivery) {
				await params.continueInNextDelivery();
				return;
			}
			await queueMessage(world, getWorkflowQueueName(workflowRun.workflowName, namespace), {
				runId,
				traceCarrier: await nextTraceCarrier(),
				requestedAt: /* @__PURE__ */ new Date()
			}, { specVersion: workflowRun.specVersion });
		};
		if (budget.isExhausted()) {
			wfdiag("exit_suspended", { action: "budget_exhausted_requeue" });
			await requeueImmediately();
			return;
		}
		const exitSweep = [];
		let hasElapsedWait = false;
		for (const op of pendingOperations) {
			if (op.type !== "wait") continue;
			const wait = op;
			const resumeAtMs = new Date(wait.resumeAt).getTime();
			const resumeMs = resumeAtMs - Date.now();
			if (resumeMs <= 0) hasElapsedWait = true;
			else exitSweep.push({
				correlationId: wait.correlationId,
				resumeAtMs,
				seconds: Math.max(1, Math.ceil(resumeMs / 1e3))
			});
		}
		if (hasElapsedWait) {
			wfdiag("exit_suspended", { action: "wait_elapsed_requeue" });
			await requeueImmediately();
			return;
		}
		if (pendingRequeueSignal) {
			wfdiag("exit_suspended", { action: "unread_self_write_requeue" });
			await requeueImmediately();
			return;
		}
		const nearDueHorizonMs = armsNearDueWaits ? Date.now() + getNearDueWaitWindowSeconds() * 1e3 : Number.NEGATIVE_INFINITY;
		for (const wait of exitSweep) {
			if (wait.resumeAtMs > nearDueHorizonMs) continue;
			if (scheduledWaitContinuations.has(wait.correlationId)) continue;
			scheduledWaitContinuations.add(wait.correlationId);
			await queueWaitTimer(wait.correlationId, wait.seconds, wait.resumeAtMs, { nearDue: true });
			wfdiag("wait_continuation_scheduled", {
				correlationId: wait.correlationId,
				delaySeconds: wait.seconds,
				nearDue: true
			});
		}
		if (exitSweep.some((wait) => !scheduledWaitContinuations.has(wait.correlationId) && armsWaitTimer(wait.correlationId))) {
			wfdiag("exit_suspended", {
				action: "schedule_wait_timeout",
				waits: exitSweep.length
			});
			await armWaitTimers(exitSweep);
			return;
		}
		wfdiag("exit_suspended", {
			action: "awaiting_external",
			pendingOpsCount: pendingOperations.length
		});
	} else if (result.failed) {
		let errorStack = result.failed.stack;
		if (errorStack) {
			const filename = parseWorkflowName(workflowName)?.moduleSpecifier || workflowName;
			errorStack = remapErrorStack(errorStack, filename, workflowCode);
			errorStack = remapErrorStack(errorStack, "workflow-bundle.js", workflowCode);
		}
		const reconstructed = result.failed.name === "WorkflowNotRegisteredError" ? new WorkflowNotRegisteredError(workflowName) : result.failed.name === "Error" ? new Error(result.failed.message) : Object.assign(new Error(result.failed.message), { name: result.failed.name });
		const errorCode = classifyRunError(reconstructed);
		runtimeLogger.error("QuickJS runtime: workflow failed", {
			workflowRunId: runId,
			errorName: result.failed.name,
			errorMessage: result.failed.message,
			errorStack,
			errorCode
		});
		parentSpan?.setAttributes({ ...QuickJSOutcome("failed") });
		if (result.failed.drainOperations?.length) try {
			await dispatchPendingOps({
				eventSpecVersion: 9,
				stampCreations: true,
				world,
				runId,
				workflowRun,
				encryptionKey,
				namespace,
				nextTraceCarrier,
				createEvent: terminalCreateEvent,
				skipStepCreation: /* @__PURE__ */ new Set([
					...inlineCreatedStepIds,
					...queuedStepIds,
					...executedStepIds
				]),
				writtenOpIds,
				pendingOperations: result.failed.drainOperations,
				wfdiag
			});
		} catch (err) {
			runtimeLogger.warn("QuickJS runtime: terminal drain failed", {
				workflowRunId: runId,
				message: err?.message
			});
		}
		let dehydratedError;
		if (result.failed.valueBytes) try {
			const hydrated = await hydrateRunError(result.failed.valueBytes, runId, void 0);
			if (hydrated && typeof hydrated === "object" && "stack" in hydrated && typeof hydrated.stack === "string") {
				const filename = parseWorkflowName(workflowName)?.moduleSpecifier || workflowName;
				hydrated.stack = remapErrorStack(remapErrorStack(hydrated.stack, filename, workflowCode), "workflow-bundle.js", workflowCode);
			}
			const seen = /* @__PURE__ */ new WeakSet();
			let node = hydrated?.cause;
			while (node && typeof node === "object" && !seen.has(node)) {
				seen.add(node);
				const nodeStack = node.stack;
				if (typeof nodeStack === "string") {
					const filename = parseWorkflowName(workflowName)?.moduleSpecifier || workflowName;
					node.stack = remapErrorStack(remapErrorStack(nodeStack, filename, workflowCode), "workflow-bundle.js", workflowCode);
				}
				node = node.cause;
			}
			dehydratedError = await dehydrateRunError(hydrated, runId, encryptionKey);
		} catch (rehydrateErr) {
			runtimeLogger.warn("QuickJS runtime: failed to remap workflow error stack, passing VM bytes through", {
				workflowRunId: runId,
				message: rehydrateErr?.message
			});
			dehydratedError = await maybeEncrypt(result.failed.valueBytes, encryptionKey);
		}
		else {
			if (errorStack) reconstructed.stack = errorStack;
			try {
				dehydratedError = await dehydrateRunError(reconstructed, runId, encryptionKey);
			} catch (serErr) {
				runtimeLogger.warn("QuickJS runtime: failed to dehydrate run error, falling back to bare Error", {
					workflowRunId: runId,
					message: serErr?.message
				});
				dehydratedError = await dehydrateRunError(Object.assign(new Error(result.failed.message), { name: result.failed.name }), runId, encryptionKey);
			}
		}
		try {
			await terminalCreateEvent({
				eventType: "run_failed",
				specVersion: 9,
				eventData: {
					error: dehydratedError,
					errorCode
				}
			});
			scheduleSnapshotDelete();
		} catch (err) {
			if (EntityConflictError.is(err) || RunExpiredError.is(err)) {
				runtimeLogger.warn("Workflow already finished, skipping run_failed", { workflowRunId: runId });
				wfdiag("exit_failed", { result: "already_finished" });
				scheduleSnapshotDelete();
				return;
			}
			wfdiag("exit_failed_error", {
				errorName: err?.name,
				errorMessage: err?.message
			});
			throw err;
		}
		dispatchRunFailedHooks(runId, workflowName, dehydratedError, encryptionKey, errorCode);
		wfdiag("exit_failed", { result: "run_failed_written" });
	}
}
export { runWorkflowWithQuickJS };
