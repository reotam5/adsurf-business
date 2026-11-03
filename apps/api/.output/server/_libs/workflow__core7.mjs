import { createRequire as __wkfCreateRequire } from "node:module";
if (typeof require === "undefined") globalThis.require = __wkfCreateRequire(import.meta.url);
import { EntityConflictError, MaxEventsExceededError, RunExpiredError, WorkflowNotRegisteredError } from "./@ai-sdk/workflow+[2...].mjs";
import { QuickJSEventsFetchedCount, QuickJSEventsFetchedPages, QuickJSEventsPreloaded, QuickJSInlineSteps, QuickJSOutcome, QuickJSPendingOpsCount, QuickJSSnapshotDeltaEvents, QuickJSSnapshotFallbackReason, QuickJSSnapshotPlaintextBytes, QuickJSSnapshotRestoreMs, QuickJSSnapshotRestored, QuickJSSnapshotSaveMs, QuickJSSnapshotStoredBytes, WorkflowRunId, WorkflowVm, classifyRunError, dehydrateRunError, deriveRunPayloadKeys, encrypt, getWorkflowQueueName, getWorld, hydrateRunError, maybeEncrypt, parseWorkflowName, queueMessage, republishOwedForceClaimVictimWakes, runDispatchContext, runtimeLogger, safeWaitUntil, serializeTraceCarrier, stepDispatchIdempotencyKey, trace } from "./@ai-sdk/workflow+[3...].mjs";
import "./ulid+workflow__world+zod.mjs";
import { ReplayBudget, dispatchRunCompletedHooks, dispatchRunFailedHooks, getPortLazy, getSnapshotThresholdForHandler, getWaitContinuationDispatch, isSnapshotThresholdConfigured, isUnencryptedSnapshottingAllowed, maybeWarnApproachingEventLimit, remapErrorStack, stripInlineSourceMap } from "./@workflow/core+[...].mjs";
import { QuickJSLogView, SnapshotRejectedError, checkSnapshotMetadataBounds, dispatchPendingOps, isFirstInvocation, latchOversizedSnapshotRun, listRunLogFrom, noteSnapshotThresholdProgress, openSnapshot, oversizedSnapshotRuns, runsBelowSnapshotThreshold, sealSnapshot, startQuickJSWorkflow, tick, warnOnce } from "./quickjs-wasi+workflow__core.mjs";
import { SPEC8_EVENT_SPEC_VERSION, executeStep, getInlineOwnershipLeaseSeconds, getMaxInlineSteps, runStepSingleFlight } from "./workflow__core4.mjs";
// ../../node_modules/@workflow/core/dist/runtime/spec8/quickjs-entrypoint.js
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
/**
* Queue a step for background execution via the unified workflow queue
* (V2 architecture). The combined handler in runtime.ts dispatches
* messages with `stepId` to executeStep, which works for both VM engines.
* `delaySeconds` supports retry/throttle backoff.
*/
async function queueStepMessage(params) {
	const { world, runId, workflowRun, step, delaySeconds, namespace, nextTraceCarrier, purpose, wfdiag } = params;
	const traceCarrier = await nextTraceCarrier();
	await queueMessage(world, getWorkflowQueueName(workflowRun.workflowName, namespace), {
		runId,
		stepId: step.correlationId,
		stepName: step.stepId,
		traceCarrier,
		requestedAt: /* @__PURE__ */ new Date(),
		runContext: runDispatchContext(workflowRun)
	}, {
		idempotencyKey: purpose === "dispatch" ? stepDispatchIdempotencyKey(step.correlationId, step.stepId) : `${step.correlationId}:${purpose}`,
		...delaySeconds && delaySeconds > 0 ? { delaySeconds } : {}
	});
	wfdiag("step_queued", {
		stepId: step.stepId,
		correlationId: step.correlationId,
		purpose,
		delaySeconds: delaySeconds ?? 0
	});
}
async function runWorkflowWithQuickJS(params) {
	const { workflowCode, workflowName, workflowRun, preloadedEvents, preloadedEventsComplete, preloadedCursor, runInput, parentSpan, maxEventsLimit, deliveryAttempt, ownerMessageId, requestId, namespace, waitContinuation } = params;
	/**
	* Attempt number for the continuation this invocation is about to arm for
	* `correlationId`. One higher than the incoming continuation's when this
	* invocation IS that continuation and the wait is still pending — the only
	* situation in which the previous key is spent. Every other caller, and
	* every other wait, starts at 0 and keys exactly as it did before attempts
	* existed.
	*/
	const nextWaitContinuationAttempt = (correlationId) => waitContinuation?.correlationId === correlationId ? waitContinuation.attempt + 1 : 0;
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
	if (snapshotsStorage && snapshotThreshold > 0 && !isFirstInvocation(preloadedEvents) && !preloadBelowThreshold && !runsBelowSnapshotThreshold.has(runId)) try {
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
	const usePreloaded = !existingSnapshot && (preloadedEventsComplete === true && Array.isArray(preloadedEvents) && preloadedEvents.length > 0 || isFirstInvocation(preloadedEvents));
	if (usePreloaded && preloadedEvents) {
		events = preloadedEvents;
		loadedCursor = preloadedCursor ?? null;
	} else {
		const read = await listRunLogFrom(world, runId, snapshotCursor);
		eventsFetchedPages += read.pages;
		events = read.events;
		loadedCursor = read.cursor;
		loadedCovered = read.covered;
	}
	await republishOwedForceClaimVictimWakes(world, runId, events);
	const loadedPosition = !loadedCovered ? void 0 : usePreloaded ? events.length : (existingSnapshot?.metadata.eventCount ?? 0) + events.length;
	const logView = new QuickJSLogView(events, loadedCursor, loadedPosition);
	const createEvent = async (data, eventParams) => {
		const result = await world.events.create(runId, data, {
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
		if (logView.absorb(result, { deliverEvent: data.eventType === "wait_completed" }).truncated) runtimeLogger.debug("QuickJS runtime: dropped a truncated skipped-slot report", {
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
	const terminalCreateEvent = (data, eventParams) => world.events.create(runId, data, eventParams);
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
	for (const event of events) if (event.eventType === "wait_created" && event.correlationId && !completedWaitIds.has(event.correlationId)) {
		const resumeAt = ("eventData" in event ? event.eventData : void 0)?.resumeAt;
		if (resumeAt && now >= new Date(resumeAt).getTime()) try {
			const result = await createEvent({
				eventType: "wait_completed",
				specVersion: SPEC8_EVENT_SPEC_VERSION,
				correlationId: event.correlationId
			});
			if (!logView.tracking && result.event) events.push(result.event);
		} catch (err) {
			if (EntityConflictError.is(err)) continue;
			throw err;
		}
	}
	events.push(...logView.takeContiguous());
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
		const read = await listRunLogFrom(world, runId, null);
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
	const queuedStepIds = /* @__PURE__ */ new Set();
	const recordedAbortIds = /* @__PURE__ */ new Set();
	const completedWaitIds2 = /* @__PURE__ */ new Set();
	const stepOwnership = /* @__PURE__ */ new Map();
	const observeEventsForOwnership = (observed) => {
		for (const e of observed) {
			if (e.correlationId === void 0) continue;
			if (e.eventType === "step_started") {
				const owner = "eventData" in e && e.eventData && "ownerMessageId" in e.eventData && typeof e.eventData.ownerMessageId === "string" ? e.eventData.ownerMessageId : void 0;
				const prior = stepOwnership.get(e.correlationId);
				stepOwnership.set(e.correlationId, {
					owner,
					startedAtMs: e.createdAt ? +new Date(e.createdAt) : void 0,
					sawRetrying: prior?.sawRetrying ?? false
				});
			} else if (e.eventType === "step_retrying") {
				const prior = stepOwnership.get(e.correlationId);
				stepOwnership.set(e.correlationId, {
					...prior ?? {},
					sawRetrying: true
				});
			}
		}
	};
	observeEventsForOwnership(events);
	const scheduledWaitContinuations = /* @__PURE__ */ new Set();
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
			const response = await world.events.list({
				runId,
				pagination: {
					sortOrder: "asc",
					cursor: cursor ?? void 0,
					limit: 1e3
				},
				resolveData: "skip-step-inputs"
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
		observeEventsForOwnership(unseen);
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
		observeEventsForOwnership(queued);
		return queued;
	};
	try {
		let iteration = 0;
		while (result.suspended && !runGone && !budget.isExhausted()) {
			iteration++;
			if (maxEventsLimit !== void 0 && restoredEventCount + seenEventIds.size >= maxEventsLimit) throw new MaxEventsExceededError(restoredEventCount + seenEventIds.size, maxEventsLimit);
			const pendingOperations = result.suspended.pendingOperations;
			const freshSteps = pendingOperations.filter((op) => op.type === "step" && !op.hasCreatedEvent && !executedStepIds.has(op.correlationId) && !queuedStepIds.has(op.correlationId));
			const healthySteps = freshSteps.filter((step) => !step.serializationError);
			const inlineCandidates = maxInlineSteps <= 0 ? [] : healthySteps.slice(0, maxInlineSteps);
			const inlineClaimCids = new Set(inlineCandidates.map((step) => step.correlationId));
			const opsToDispatch = pendingOperations.map((op) => op.type === "hook" && op.abortRequested && recordedAbortIds.has(op.correlationId) ? {
				...op,
				abortRequested: false
			} : op);
			for (const op of pendingOperations) if (op.type === "hook" && op.abortRequested) recordedAbortIds.add(op.correlationId);
			const overflowSteps = healthySteps.slice(inlineCandidates.length);
			const dispatched = await dispatchPendingOps({
				eventSpecVersion: SPEC8_EVENT_SPEC_VERSION,
				stampCreations: false,
				requeueOnHookConflict: true,
				world,
				runId,
				workflowRun,
				encryptionKey,
				namespace,
				nextTraceCarrier,
				createEvent,
				...logView.tracking && typeof logView.logCursor === "string" ? { deltaCursor: logView.logCursor } : {},
				pendingOperations: opsToDispatch,
				skipStepCreation: inlineClaimCids,
				finalizeUnserializableSteps: true,
				wfdiag
			});
			if (dispatched.createdAttributeEvent || dispatched.createdGetConflictHook) pendingRequeueSignal = true;
			if (dispatched.failedSerializationStepCids.size > 0) {
				pendingRequeueSignal = true;
				for (const cid of dispatched.failedSerializationStepCids) executedStepIds.add(cid);
			}
			await Promise.all(overflowSteps.map((step) => {
				queuedStepIds.add(step.correlationId);
				return queueStepMessage({
					world,
					runId,
					workflowRun,
					step,
					namespace,
					nextTraceCarrier,
					purpose: "dispatch",
					wfdiag
				});
			}));
			const waitCompletePromises = [];
			for (const op of pendingOperations) {
				if (op.type !== "wait") continue;
				const wait = op;
				if (completedWaitIds2.has(wait.correlationId)) continue;
				if (new Date(wait.resumeAt).getTime() - Date.now() > 0) continue;
				completedWaitIds2.add(wait.correlationId);
				waitCompletePromises.push((async () => {
					try {
						await createEvent({
							eventType: "wait_completed",
							specVersion: SPEC8_EVENT_SPEC_VERSION,
							correlationId: wait.correlationId
						});
					} catch (err) {
						if (EntityConflictError.is(err)) return;
						throw err;
					}
				})());
			}
			if (waitCompletePromises.length > 0) await Promise.all(waitCompletePromises);
			{
				const queued = takeQueuedEvents();
				const newEvents = queued.length > 0 ? queued : await fetchUnseenEvents();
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
			const nowMs = Date.now();
			for (const step of stepOps) {
				if (!step.hasCreatedEvent) continue;
				if (executedStepIds.has(step.correlationId)) continue;
				if (queuedStepIds.has(step.correlationId)) continue;
				const ownership = stepOwnership.get(step.correlationId);
				const ownershipActive = ownership !== void 0 && ownership.owner !== void 0 && !ownership.sawRetrying;
				let leaseRemainingSeconds = 0;
				if (ownershipActive && ownership.startedAtMs !== void 0) {
					const leaseSeconds = getInlineOwnershipLeaseSeconds();
					leaseRemainingSeconds = Math.min(leaseSeconds, Math.max(0, Math.ceil((ownership.startedAtMs + leaseSeconds * 1e3 - nowMs) / 1e3)));
				}
				if (ownershipActive && ownership.owner !== ownerMessageId && leaseRemainingSeconds > 0) {
					queuedStepIds.add(step.correlationId);
					await queueStepMessage({
						world,
						runId,
						workflowRun,
						step,
						delaySeconds: leaseRemainingSeconds,
						namespace,
						nextTraceCarrier,
						purpose: `backstop:${ownership.startedAtMs}`,
						wfdiag
					});
				} else {
					queuedStepIds.add(step.correlationId);
					await queueStepMessage({
						world,
						runId,
						workflowRun,
						step,
						namespace,
						nextTraceCarrier,
						purpose: "dispatch",
						wfdiag
					});
				}
			}
			if (inlineCandidates.length === 0) break;
			let soonestWait;
			for (const op of pendingOperations) {
				if (op.type !== "wait") continue;
				const wait = op;
				if (scheduledWaitContinuations.has(wait.correlationId)) continue;
				if (completedWaitIds2.has(wait.correlationId)) continue;
				const resumeMs = new Date(wait.resumeAt).getTime() - Date.now();
				const seconds = Math.max(1, Math.ceil(resumeMs / 1e3));
				if (!soonestWait || seconds < soonestWait.seconds) soonestWait = {
					correlationId: wait.correlationId,
					seconds
				};
			}
			if (soonestWait) {
				scheduledWaitContinuations.add(soonestWait.correlationId);
				const attempt = nextWaitContinuationAttempt(soonestWait.correlationId);
				await queueMessage(world, getWorkflowQueueName(workflowRun.workflowName, namespace), {
					runId,
					traceCarrier: await nextTraceCarrier(),
					requestedAt: /* @__PURE__ */ new Date(),
					runSpecVersion: workflowRun.specVersion ?? 1,
					waitContinuation: {
						correlationId: soonestWait.correlationId,
						attempt
					}
				}, getWaitContinuationDispatch(soonestWait.seconds, soonestWait.correlationId, Date.now(), attempt));
				wfdiag("wait_continuation_scheduled", {
					correlationId: soonestWait.correlationId,
					delaySeconds: soonestWait.seconds,
					attempt
				});
			}
			const hasPendingWait = pendingOperations.some((op) => op.type === "wait" && !completedWaitIds2.has(op.correlationId));
			const inlineDeltaSinceCursor = stepOps.length === 1 && freshSteps.length === 1 && inlineCandidates.length === 1 && !hasPendingWait && logView.tracking && typeof logView.logCursor === "string" ? logView.logCursor : void 0;
			budget.pause();
			let outcomes;
			try {
				outcomes = await Promise.all(inlineCandidates.map((step) => runStepSingleFlight(runId, step.correlationId, () => (async () => executeStep({
					world,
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
					lazyStepInput: await encrypt(step.input, encryptionKey),
					ownerMessageId,
					authoritativeAttempt: 1,
					...inlineDeltaSinceCursor !== void 0 ? { inlineDeltaSinceCursor } : {}
				}))(), "debug")));
			} finally {
				budget.resume();
			}
			inlineStepsExecuted += inlineCandidates.length;
			for (let i = 0; i < inlineCandidates.length; i++) {
				const step = inlineCandidates[i];
				const outcome = outcomes[i];
				executedStepIds.add(step.correlationId);
				if (outcome.type === "completed" && outcome.inlineDelta !== void 0 && inlineDeltaSinceCursor !== void 0) {
					const advanced = logView.absorbDelta(inlineDeltaSinceCursor, outcome.inlineDelta);
					wfdiag("inline_delta_absorbed", {
						iteration,
						correlationId: step.correlationId,
						events: outcome.inlineDelta.events.length,
						hasMore: outcome.inlineDelta.hasMore,
						cursorAdvanced: advanced
					});
				}
				if (outcome.type === "throttled") throttledReplaySeconds = Math.max(throttledReplaySeconds ?? 0, outcome.timeoutSeconds);
				else if (outcome.type === "retry") {
					queuedStepIds.add(step.correlationId);
					await queueStepMessage({
						world,
						runId,
						workflowRun,
						step,
						delaySeconds: outcome.timeoutSeconds,
						namespace,
						nextTraceCarrier,
						purpose: "retry:1",
						wfdiag
					});
				} else if (outcome.type === "gone") runGone = true;
			}
			wfdiag("inline_steps_executed", {
				iteration,
				count: inlineCandidates.length,
				outcomes: outcomes.map((o) => o.type)
			});
			if (throttledReplaySeconds !== void 0) break;
			const queued = takeQueuedEvents();
			const newEvents = queued.length > 0 ? queued : await fetchUnseenEvents();
			if (newEvents.length === 0) {
				pendingRequeueSignal = true;
				break;
			}
			eventsProcessedSinceSnapshot += newEvents.length;
			result = await session.continueWithEvents(newEvents);
			wfdiag("inline_iteration", {
				iteration,
				phase: "steps",
				fedEvents: newEvents.length,
				outcome: result.completed ? "completed" : result.failed ? "failed" : "suspended",
				budgetExhausted: budget.isExhausted()
			});
		}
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
				eventSpecVersion: SPEC8_EVENT_SPEC_VERSION,
				stampCreations: false,
				requeueOnHookConflict: true,
				world,
				runId,
				workflowRun,
				encryptionKey,
				namespace,
				nextTraceCarrier,
				createEvent: terminalCreateEvent,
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
				specVersion: SPEC8_EVENT_SPEC_VERSION,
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
				requestedAt: /* @__PURE__ */ new Date(),
				runSpecVersion: workflowRun.specVersion ?? 1
			}, { delaySeconds: throttledReplaySeconds });
			return;
		}
		const requeueImmediately = async () => {
			await queueMessage(world, getWorkflowQueueName(workflowRun.workflowName, namespace), {
				runId,
				traceCarrier: await nextTraceCarrier(),
				requestedAt: /* @__PURE__ */ new Date(),
				runSpecVersion: workflowRun.specVersion ?? 1
			});
		};
		if (budget.isExhausted()) {
			wfdiag("exit_suspended", { action: "budget_exhausted_requeue" });
			await requeueImmediately();
			return;
		}
		let soonestWait;
		let hasElapsedWait = false;
		for (const op of pendingOperations) {
			if (op.type !== "wait") continue;
			const wait = op;
			const resumeMs = new Date(wait.resumeAt).getTime() - Date.now();
			if (resumeMs <= 0) hasElapsedWait = true;
			else if (!scheduledWaitContinuations.has(wait.correlationId)) {
				const timeoutSeconds = Math.max(1, Math.ceil(resumeMs / 1e3));
				if (!soonestWait || timeoutSeconds < soonestWait.seconds) soonestWait = {
					seconds: timeoutSeconds,
					correlationId: wait.correlationId
				};
			}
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
		if (soonestWait) {
			wfdiag("exit_suspended", {
				action: "schedule_wait_timeout",
				timeoutSeconds: soonestWait.seconds,
				waitCorrelationId: soonestWait.correlationId
			});
			scheduledWaitContinuations.add(soonestWait.correlationId);
			const attempt = nextWaitContinuationAttempt(soonestWait.correlationId);
			await queueMessage(world, getWorkflowQueueName(workflowRun.workflowName, namespace), {
				runId,
				traceCarrier: await nextTraceCarrier(),
				requestedAt: /* @__PURE__ */ new Date(),
				runSpecVersion: workflowRun.specVersion ?? 1,
				waitContinuation: {
					correlationId: soonestWait.correlationId,
					attempt
				}
			}, getWaitContinuationDispatch(soonestWait.seconds, soonestWait.correlationId, Date.now(), attempt));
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
				eventSpecVersion: SPEC8_EVENT_SPEC_VERSION,
				stampCreations: false,
				requeueOnHookConflict: true,
				world,
				runId,
				workflowRun,
				encryptionKey,
				namespace,
				nextTraceCarrier,
				createEvent: terminalCreateEvent,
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
				specVersion: SPEC8_EVENT_SPEC_VERSION,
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
