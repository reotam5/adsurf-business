import { createRequire as __wkfCreateRequire } from "node:module";
if (typeof require === "undefined") globalThis.require = __wkfCreateRequire(import.meta.url);
import { EntityConflictError, FatalError, RetryableError, RunExpiredError, SerializationError, ThrottleError, TooEarlyError, WorkflowRuntimeError, pluralize } from "./@ai-sdk/workflow+[2...].mjs";
import { ErrorCategory, ErrorRetryable, ErrorType, QueueDeserializeTimeMs, QueueExecutionTimeMs, QueueSerializeTimeMs, StepArgumentsCount, StepAttempt, StepErrorMessage, StepErrorName, StepFatalError, StepFinalSchedulingReplayMs, StepId, StepLatencyOptimizations, StepMaxRetries, StepName, StepResultType, StepRetryExhausted, StepRetryTimeoutSeconds, StepRetryWillRetry, StepRsfsMs, StepSkipReason, StepSkipped, StepStartStrategy, StepStatus, StepStsoMs, StepTtfsMs, WorkflowName, WorkflowRunId, cancelAbortReaders, contextStorage, createWorkflowBaseUrl, dehydrateStepError, dehydrateStepReturnValue, formatSerializationError, getMaxInlineSteps as getMaxInlineSteps$1, getStepFunction, hydrateStepArguments, hydrateStepError, isOptimisticInlineStartExplicitlyDisabled, memoizeEncryptionKey, recordStepExecutionDuration, runtimeLogger, safeWaitUntil, stepDisplayName, stepLogger, trace, withReplayDelta } from "./@ai-sdk/workflow+[3...].mjs";
import { envNumber } from "./ulid+workflow__world+zod.mjs";
import { COMPUTE_INSTANCE_ID, computeResumeTtrAttributes, computeStepLatencyEventData, getErrorName, getErrorStack, getPortLazy, isClientDisconnectError, isUnserializableStepInputPlaceholder, normalizeUnknownError, promoteAbortErrorToFatal, runSingleFlight, setErrorStack, settleReleasedStepStreams } from "./@workflow/core+[...].mjs";
import { ReplayRecoveryReporter } from "./workflow__core3.mjs";
import { types } from "node:util";
import assert from "node:assert/strict";
// ../../node_modules/@workflow/core/dist/runtime/spec8/constants.js
/**
* Runtime settings of the spec 8 orchestrator (multi-orchestrator runs, spec
* version 8 and below). Settings both orchestrators read live in
* `../constants.ts`.
*/
/**
* The spec version the spec 8 orchestrator stamps on the events it writes:
* the last version whose runs allow several orchestrator invocations to write
* at once.
*/
const SPEC8_EVENT_SPEC_VERSION = 8;
/**
* Whether batched event transitions are enabled: the suspension handler folds
* a clean fan-out's `step_created` + `wait_created` writes into one
* `world.events.createBatch` call (one durable write, per-event outcomes)
* instead of one write per event. Only engages when the World implements the
* optional `events.createBatch` AND the run is on slot identity
* (specVersion >= 6) AND the suspension carries no attribute writes. Hook writes in the same suspension go through the
* single-event path concurrently with the batch. Everything else keeps the
* single-event path byte-for-byte.
*
* Reads `process.env.WORKFLOW_BATCH_TRANSITIONS` lazily. Default **ON**;
* disabled only by an explicit `'0'` / `'false'` (case-insensitive), the
* operator escape hatch that restores the exact prior one-write-per-event
* path, mirroring `WORKFLOW_TURBO`'s kill-switch shape.
*/
function isBatchTransitionsEnabled() {
	const raw = process.env.WORKFLOW_BATCH_TRANSITIONS;
	if (raw === void 0 || raw === "") return true;
	return !(raw === "0" || raw.toLowerCase() === "false");
}
/**
* Whether optimistic inline step start is enabled. When on, the owned-inline
* path begins running a brand-new step's body *before* its lazy `step_started`
* network call resolves (the input is already known locally), awaiting the
* `step_started` only before the terminal write.
*
* This can run a step body more than once when handlers race for the same
* step's create-claim: both run the body before one wins. That is unsafe for
* steps with non-idempotent side effects; in particular, two concurrent runs
* of a step that writes to the workflow stream (e.g. an AI agent streaming
* tokens) can interleave and corrupt the stream data. So the optimization is
* **off by default** and must be explicitly opted into per deployment.
*
* Reads `process.env.WORKFLOW_OPTIMISTIC_INLINE_START` lazily. Default OFF;
* enabled only by an explicit `'1'` / `'true'`.
*/
function isOptimisticInlineStartEnabled() {
	const raw = process.env.WORKFLOW_OPTIMISTIC_INLINE_START;
	if (raw === void 0 || raw === "") return false;
	return raw === "1" || raw.toLowerCase() === "true";
}
/**
* Whether inline step ownership is enabled (default ON). When on, the lazy
* `step_started` that creates an inline step records the owning queue
* message ID, and wake replays that observe an actively-owned step enqueue a
* *delayed backstop* message instead of immediately requeueing it, fixing
* duplicate inline step execution when a hook/wait wakes a run mid-step
* (vercel/workflow#2780).
*
* `WORKFLOW_INLINE_OWNERSHIP=0` (or `false`) is the kill switch: dispatch
* reverts to the unconditional immediate requeue. Stamping is unaffected:
* the recorded ownerMessageId is inert data when the switch is off.
*/
function isInlineOwnershipEnabled() {
	const raw = process.env.WORKFLOW_INLINE_OWNERSHIP;
	if (raw === void 0 || raw === "") return true;
	return !(raw === "0" || raw.toLowerCase() === "false");
}
/**
* Whether the Node.js inline loop advances the workflow as each inline step
* settles, instead of waiting for every step of the batch (default ON).
*
* When one inline step of a parallel batch completes or fails while its
* siblings are still running, the loop replays right away in the same
* invocation, with the siblings still in flight. A branch whose step settled
* can then start its next step without waiting for the slowest sibling. The
* siblings stay owned by this invocation: the replay neither creates, queues
* nor recovers them. A pass that ends the workflow writes the run's terminal
* event right away; the invocation still waits for the siblings' bodies
* before it returns, and their later step events are the World's to accept or
* refuse against the terminal run.
*
* Reads `process.env.WORKFLOW_INLINE_EARLY_ADVANCE` lazily. Default **ON**;
* disabled only by an explicit `'0'` / `'false'` (case-insensitive), which
* restores waiting for the whole batch.
*/
function isInlineEarlyAdvanceEnabled() {
	const raw = process.env.WORKFLOW_INLINE_EARLY_ADVANCE;
	if (raw === void 0 || raw === "") return true;
	return !(raw === "0" || raw.toLowerCase() === "false");
}
/**
* Effective inline-ownership lease. Override via
* `WORKFLOW_INLINE_OWNERSHIP_LEASE_SECONDS`, e.g. raise it on self-hosted
* multi-instance worlds with long-running steps to widen the window in which
* a live owner is protected from a concurrent backstop execution.
*/
function getInlineOwnershipLeaseSeconds() {
	return envNumber("WORKFLOW_INLINE_OWNERSHIP_LEASE_SECONDS", 860, {
		integer: true,
		min: 1,
		max: 900
	});
}
/**
* Effective in-process replay-restart budget for stale-snapshot rejections.
* Override via `WORKFLOW_PRECONDITION_MAX_INPROCESS_RESTARTS`.
*/
function getPreconditionMaxInProcessRestarts() {
	return envNumber("WORKFLOW_PRECONDITION_MAX_INPROCESS_RESTARTS", 3, { integer: true });
}
/**
* Effective per-run budget for re-invocations caused by stale-snapshot
* rejections. Override via `WORKFLOW_PRECONDITION_MAX_REINVOCATIONS`.
*/
function getPreconditionMaxReinvocations() {
	return envNumber("WORKFLOW_PRECONDITION_MAX_REINVOCATIONS", 5, { integer: true });
}
/**
* Effective delay before a precondition re-invocation. Override via
* `WORKFLOW_PRECONDITION_REINVOKE_DELAY_SECONDS`.
*/
function getPreconditionReinvokeDelaySeconds() {
	return envNumber("WORKFLOW_PRECONDITION_REINVOKE_DELAY_SECONDS", 2, { integer: true });
}
/**
* The max number of inline steps for the spec 8 orchestrator. The setting is
* shared (see `../constants.ts`), but the spec 8 orchestrator reads
* `WORKFLOW_MAX_INLINE_STEPS=0` as unset and uses the default, as it always
* has; only the spec 9 orchestrator enqueues every step at 0.
*/
function getMaxInlineSteps() {
	const maxInlineSteps = getMaxInlineSteps$1();
	return maxInlineSteps === 0 ? 3 : maxInlineSteps;
}
// ../../node_modules/@workflow/core/dist/runtime/spec8/step-executor.js
/**
* Extract the inline delta from a step-terminal `events.create` result,
* if the World populated one. A delta is only meaningful when the caller
* requested it (`sinceCursor` was passed) and the World returned both
* `events` and a `cursor`; otherwise we return undefined and the caller
* falls back to the normal incremental `events.list`. `hasMore` defaults
* to false (single page) when the World omits it.
*/
function extractInlineDelta(result, requested) {
	if (!requested) return void 0;
	if (!result.events || result.cursor === void 0) return void 0;
	return {
		events: result.events,
		cursor: result.cursor,
		hasMore: result.hasMore ?? false
	};
}
/**
* Executes a single step: creates step_started event, hydrates input,
* runs the step function, creates step_completed/step_failed/step_retrying events.
*
* Does NOT queue workflow continuation messages; the caller decides what to do next.
* Used by the combined workflow handler for step execution.
*/
async function executeStep(params) {
	const { world, workflowRunId, workflowName, workflowStartedAt, stepId, stepName } = params;
	const isVercel = Boolean(process.env.VERCEL_URL);
	const compression = (params.runSpecVersion ?? 0) >= 5;
	const replayRecoveryReporter = params.replayRecoveryReporter ?? ReplayRecoveryReporter.inert();
	const createEvent = async (data, eventParams) => replayRecoveryReporter.withEventCreate(withReplayDelta(eventParams), (p) => world.events.create(workflowRunId, data, p));
	const stepStartedEventParams = {
		computeInstanceId: COMPUTE_INSTANCE_ID,
		...params.requestId ? { requestId: params.requestId } : {}
	};
	const spanName = `step.execute ${stepDisplayName(stepName)}`;
	return trace(spanName, {}, async (span) => {
		span?.setAttributes({
			...StepName(stepName),
			...WorkflowName(workflowName),
			...WorkflowRunId(workflowRunId),
			...StepId(stepId)
		});
		assert(!(params.lazyStepInput !== void 0 && params.preclaimedStart), "executeStep: lazyStepInput and preclaimedStart are mutually exclusive");
		if (params.preclaimedStart && params.preclaimedStart.owned === false) {
			runtimeLogger.debug("Pre-claimed step start lost, skipping", {
				stepName,
				stepId,
				workflowRunId
			});
			span?.setAttributes({
				...StepSkipped(true),
				...StepSkipReason("running")
			});
			return { type: "skipped" };
		}
		const getEncryptionKey = memoizeEncryptionKey(world, workflowRunId);
		const stepFn = getStepFunction(stepName);
		if (!stepFn || typeof stepFn !== "function") {
			const errorMessage = `Step "${stepName}" is not registered in the current deployment. This usually indicates a build or bundling issue that caused the step to not be included in the deployment.`;
			runtimeLogger.error("Step function not registered, failing step", {
				workflowRunId,
				stepName,
				stepId
			});
			if (params.lazyStepInput !== void 0) try {
				if (params.runReadyBarrier) await params.runReadyBarrier.catch(() => {});
				await createEvent({
					eventType: "step_started",
					specVersion: SPEC8_EVENT_SPEC_VERSION,
					correlationId: stepId,
					eventData: {
						stepName,
						workflowName,
						input: params.lazyStepInput,
						...params.ownerMessageId !== void 0 ? { ownerMessageId: params.ownerMessageId } : {}
					}
				}, stepStartedEventParams);
			} catch (startErr) {
				if (EntityConflictError.is(startErr)) return { type: "skipped" };
				if (RunExpiredError.is(startErr)) return { type: "gone" };
				throw startErr;
			}
			try {
				await createEvent({
					eventType: "step_failed",
					specVersion: SPEC8_EVENT_SPEC_VERSION,
					correlationId: stepId,
					eventData: {
						stepName,
						error: await dehydrateStepError(new FatalError(errorMessage), workflowRunId, await getEncryptionKey(), [], globalThis, compression)
					}
				});
			} catch (stepFailErr) {
				if (EntityConflictError.is(stepFailErr)) return { type: "skipped" };
				throw stepFailErr;
			}
			span?.setAttributes({
				...StepStatus("failed"),
				...StepFatalError(true)
			});
			return { type: "failed" };
		}
		const maxRetries = stepFn.maxRetries ?? 3;
		span?.setAttributes({ ...StepMaxRetries(maxRetries) });
		if (params.authoritativeAttempt !== void 0 && params.authoritativeAttempt > maxRetries + 1) {
			const retryCount = maxRetries;
			const errorMessage = `Step "${stepName}" exceeded max retries (${retryCount} ${pluralize("retry", "retries", retryCount)})`;
			stepLogger.error("Step exceeded max retries", {
				workflowRunId,
				stepName,
				stepId,
				attempt: params.authoritativeAttempt,
				maxRetries
			});
			try {
				await createEvent({
					eventType: "step_failed",
					specVersion: SPEC8_EVENT_SPEC_VERSION,
					correlationId: stepId,
					eventData: {
						stepName,
						error: await dehydrateStepError(new FatalError(errorMessage), workflowRunId, await getEncryptionKey(), [], globalThis, compression)
					}
				});
			} catch (err) {
				if (EntityConflictError.is(err)) {
					runtimeLogger.info("Tried failing step for exceeded retries, but step has already finished.", {
						workflowRunId,
						stepId,
						stepName,
						message: err instanceof Error ? err.message : String(err)
					});
					return { type: "skipped" };
				}
				if (RunExpiredError.is(err)) return { type: "gone" };
				throw err;
			}
			span?.setAttributes({
				...StepStatus("failed"),
				...StepRetryExhausted(true)
			});
			return { type: "failed" };
		}
		const startErrorToResult = (err) => {
			if (ThrottleError.is(err)) {
				const retryAfter = Math.max(1, typeof err.retryAfter === "number" ? err.retryAfter : 1);
				runtimeLogger.info("Throttled on step_started, deferring", { retryAfterSeconds: retryAfter });
				return {
					type: "throttled",
					timeoutSeconds: retryAfter
				};
			}
			if (RunExpiredError.is(err)) {
				runtimeLogger.info(`Workflow run "${workflowRunId}" has already completed, skipping step "${stepId}": ${err.message}`);
				return { type: "gone" };
			}
			if (EntityConflictError.is(err)) {
				runtimeLogger.debug("Step in terminal state, skipping", {
					stepName,
					stepId,
					workflowRunId,
					error: err instanceof Error ? err.message : String(err)
				});
				span?.setAttributes({
					...StepSkipped(true),
					...StepSkipReason("completed")
				});
				return { type: "skipped" };
			}
			if (TooEarlyError.is(err)) {
				const timeoutSeconds = Math.max(1, err.retryAfter ?? 1);
				runtimeLogger.debug("Step retryAfter timestamp not yet reached", {
					stepName,
					stepId,
					timeoutSeconds
				});
				return {
					type: "retry",
					timeoutSeconds
				};
			}
		};
		const optimisticStart = params.preclaimedStart === void 0 && params.lazyStepInput !== void 0 && params.suppressOptimisticStart !== true && (isOptimisticInlineStartEnabled() || params.forceOptimisticStart === true && !isOptimisticInlineStartExplicitlyDisabled());
		if (params.preclaimedStart) span?.setAttributes(StepStartStrategy("batch_preclaimed"));
		else if (params.lazyStepInput !== void 0) span?.setAttributes(StepStartStrategy(optimisticStart ? "optimistic" : "awaited"));
		let step;
		const startEventParams = stepStartedEventParams;
		let stepStartPostSentAtMs;
		let stepClaimCompletedAtMs;
		let optimisticStartSettled;
		const reconcileOptimisticStart = async () => {
			if (!optimisticStartSettled) return void 0;
			const settled = await optimisticStartSettled;
			if (settled.ok) return void 0;
			const mapped = startErrorToResult(settled.err);
			if (!mapped) throw settled.err;
			return mapped;
		};
		if (params.preclaimedStart?.owned) {
			step = params.preclaimedStart.step;
			stepStartPostSentAtMs = params.preclaimedStart.batchPostSentAtMs;
			stepClaimCompletedAtMs = params.preclaimedStart.claimCompletedAtMs;
			params.onStartSettled?.();
		} else if (optimisticStart) {
			optimisticStartSettled = (params.runReadyBarrier ?? Promise.resolve()).then(() => {
				stepStartPostSentAtMs = Date.now();
				return createEvent({
					eventType: "step_started",
					specVersion: SPEC8_EVENT_SPEC_VERSION,
					correlationId: stepId,
					eventData: {
						stepName,
						workflowName,
						input: params.lazyStepInput,
						...params.ownerMessageId !== void 0 ? { ownerMessageId: params.ownerMessageId } : {}
					}
				}, startEventParams);
			}).then(() => ({ ok: true }), (err) => ({
				ok: false,
				err
			}));
			if (params.onStartSettled) optimisticStartSettled.then(params.onStartSettled);
			const now = /* @__PURE__ */ new Date();
			step = {
				runId: workflowRunId,
				stepId,
				stepName,
				status: "running",
				input: params.lazyStepInput,
				attempt: 1,
				startedAt: now,
				createdAt: now,
				updatedAt: now
			};
		} else try {
			const ownershipStamp = params.ownerMessageId !== void 0 ? { ownerMessageId: params.ownerMessageId } : {};
			if (params.runReadyBarrier) await params.runReadyBarrier.catch(() => {});
			stepStartPostSentAtMs = Date.now();
			const startResult = await createEvent({
				eventType: "step_started",
				specVersion: SPEC8_EVENT_SPEC_VERSION,
				correlationId: stepId,
				eventData: params.lazyStepInput !== void 0 ? {
					stepName,
					workflowName,
					input: params.lazyStepInput,
					...ownershipStamp
				} : {
					stepName,
					...ownershipStamp
				}
			}, startEventParams);
			stepClaimCompletedAtMs = Date.now();
			params.onStartSettled?.();
			if (!startResult.step) throw new WorkflowRuntimeError(`step_started for step "${stepId}" of run "${workflowRunId}" returned no step entity`);
			step = startResult.step;
		} catch (err) {
			params.onStartSettled?.();
			const mapped = startErrorToResult(err);
			if (mapped) return mapped;
			throw err;
		}
		runtimeLogger.debug("Step execution details", {
			stepName,
			stepId: step.stepId,
			status: step.status,
			attempt: step.attempt
		});
		span?.setAttributes({ ...StepStatus(step.status) });
		let result;
		if (step.attempt > maxRetries + 1 && step.error) {
			const retryCount = step.attempt - 1;
			const errorMessage = `Step "${stepName}" exceeded max retries (${retryCount} ${pluralize("retry", "retries", retryCount)})`;
			stepLogger.error("Step exceeded max retries", {
				workflowRunId,
				stepName,
				retryCount
			});
			const wrappedError = new FatalError(errorMessage);
			if (step.error != null) try {
				wrappedError.cause = await hydrateStepError(step.error, workflowRunId, await getEncryptionKey());
			} catch {}
			try {
				await createEvent({
					eventType: "step_failed",
					specVersion: SPEC8_EVENT_SPEC_VERSION,
					correlationId: stepId,
					eventData: {
						stepName,
						error: await dehydrateStepError(wrappedError, workflowRunId, await getEncryptionKey(), [], globalThis, compression)
					}
				});
			} catch (err) {
				if (EntityConflictError.is(err)) {
					runtimeLogger.info("Tried failing step, but step has already finished.", {
						workflowRunId,
						stepId,
						stepName,
						message: err.message
					});
					return { type: "skipped" };
				}
				throw err;
			}
			span?.setAttributes({
				...StepStatus("failed"),
				...StepRetryExhausted(true)
			});
			return { type: "failed" };
		}
		const preCompletionOps = [];
		const ops = [];
		const streamStates = [];
		let opsSettled = true;
		let latencyEventData;
		const backfillOptimisticRsfs = () => {
			if (!latencyEventData || latencyEventData.rsfs !== void 0) return;
			const anchorMs = params.latencyTracking?.rsfsAnchorMs;
			if (anchorMs === void 0 || stepStartPostSentAtMs === void 0) return;
			latencyEventData.rsfs = Math.max(0, stepStartPostSentAtMs - anchorMs);
			if (span) span.setAttributes({ ...StepRsfsMs(latencyEventData.rsfs) });
		};
		try {
			const attempt = step.attempt;
			if (!step.startedAt) throw new WorkflowRuntimeError(`Step "${stepId}" has no "startedAt" timestamp`);
			const stepStartedAt = step.startedAt;
			const encryptionKey = params.encryptionKey ?? await getEncryptionKey();
			const hydratedInput = await trace("step.hydrate", {}, async (hydrateSpan) => {
				const startTime = Date.now();
				const hydrated = await hydrateStepArguments(step.input, workflowRunId, encryptionKey, ops, globalThis, {}, params.workflowDeploymentId, streamStates, optimisticStart ? params.runReadyBarrier : void 0);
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
				lazyStepStart: params.lazyStepInput !== void 0,
				optimisticStart,
				preclaimedStart: params.preclaimedStart !== void 0,
				stepStartPostSentAtMs
			});
			if (latencyEventData) span?.setAttributes({
				...latencyEventData.ttfs !== void 0 ? StepTtfsMs(latencyEventData.ttfs) : {},
				...latencyEventData.stso !== void 0 ? StepStsoMs(latencyEventData.stso) : {},
				...latencyEventData.rsfs !== void 0 ? StepRsfsMs(latencyEventData.rsfs) : {},
				...latencyEventData.finalSchedulingReplay !== void 0 ? StepFinalSchedulingReplayMs(latencyEventData.finalSchedulingReplay) : {},
				...StepLatencyOptimizations(latencyEventData.optimizations ?? [])
			});
			/**
			* Close the hook-resume TTR measurement (see runtime/resume-latency.ts).
			*
			* Called from INSIDE `contextStorage.run`, immediately before
			* `stepFn.apply()`, deliberately not alongside the step-latency
			* telemetry above. `executionStartTime` is taken before the inner
			* `step.execute` span and the step context are established, and
			* `step_prepare_ms` is documented to include exactly that setup, so
			* anchoring T7 there would under-report both the phase and the total.
			* TTFS/STSO keep their own anchor so this changes nothing about them.
			*
			* The `reported` latch makes one resumption yield one sample even
			* though every step of an inline batch is handed the same tracking
			* object: whichever step first reaches user code takes the
			* measurement. Sharing it (rather than pinning the batch's first step)
			* is what keeps the sample alive when that first step loses its atomic
			* create-claim to a concurrent invocation while a sibling proceeds.
			* The check-and-set is synchronous, so concurrent siblings cannot both
			* pass it.
			*/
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
							stepStartedAt: /* @__PURE__ */ new Date(+stepStartedAt),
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
						runReadyBarrier: optimisticStart ? params.runReadyBarrier?.then(() => {}, () => {}) : void 0,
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
			if (optimisticStart) {
				const reconcile = await reconcileOptimisticStart();
				if (reconcile) return reconcile;
				backfillOptimisticRsfs();
			}
			if (preCompletionOps.length > 0) await Promise.all(preCompletionOps).catch(() => {});
		} catch (err) {
			if (optimisticStart) {
				const reconcile = await reconcileOptimisticStart();
				if (reconcile) return reconcile;
				backfillOptimisticRsfs();
			}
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
				stepLogger.info("Workflow run already completed, skipping step", {
					workflowRunId,
					stepId,
					message: err.message
				});
				return { type: "gone" };
			}
			if (isFatal) {
				stepLogger.error("Encountered FatalError while executing step, bubbling up to parent workflow", {
					workflowRunId,
					stepName,
					errorStack: normalizedStack
				});
				if (types.isNativeError(effectiveErr) && normalizedStack) setErrorStack(effectiveErr, normalizedStack);
				try {
					await createEvent({
						eventType: "step_failed",
						specVersion: SPEC8_EVENT_SPEC_VERSION,
						correlationId: stepId,
						eventData: {
							stepName,
							error: await dehydrateStepError(effectiveErr, workflowRunId, await getEncryptionKey(), [], globalThis, compression),
							...latencyEventData
						}
					}, { afterStepBody: true });
				} catch (stepFailErr) {
					if (EntityConflictError.is(stepFailErr)) {
						runtimeLogger.info("Tried failing step, but step has already finished.", {
							workflowRunId,
							stepId,
							stepName,
							message: stepFailErr.message
						});
						return { type: "skipped" };
					}
					throw stepFailErr;
				}
				span?.setAttributes({
					...StepStatus("failed"),
					...StepFatalError(true)
				});
				return { type: "failed" };
			}
			const currentAttempt = step.attempt;
			span?.setAttributes({
				...StepAttempt(currentAttempt),
				...StepMaxRetries(maxRetries)
			});
			if (currentAttempt >= maxRetries + 1) {
				const retryCount = step.attempt - 1;
				stepLogger.error("Max retries reached, bubbling error to parent workflow", {
					workflowRunId,
					stepName,
					attempt: step.attempt,
					retryCount,
					errorStack: normalizedStack
				});
				const errorMessage = `Step "${stepName}" failed after ${maxRetries} ${pluralize("retry", "retries", maxRetries)}: ${normalizedError.message}`;
				const wrappedError = new FatalError(errorMessage);
				wrappedError.cause = err;
				if (normalizedStack) wrappedError.stack = normalizedStack;
				try {
					await createEvent({
						eventType: "step_failed",
						specVersion: SPEC8_EVENT_SPEC_VERSION,
						correlationId: stepId,
						eventData: {
							stepName,
							error: await dehydrateStepError(wrappedError, workflowRunId, await getEncryptionKey(), [], globalThis, compression),
							...latencyEventData
						}
					}, { afterStepBody: true });
				} catch (stepFailErr) {
					if (EntityConflictError.is(stepFailErr)) {
						runtimeLogger.info("Tried failing step, but step has already finished.", {
							workflowRunId,
							stepId,
							stepName,
							message: stepFailErr.message
						});
						return { type: "skipped" };
					}
					throw stepFailErr;
				}
				span?.setAttributes({
					...StepStatus("failed"),
					...StepRetryExhausted(true)
				});
				return { type: "failed" };
			}
			if (RetryableError.is(err)) stepLogger.info("Encountered RetryableError, step will be retried", {
				workflowRunId,
				stepName,
				attempt: currentAttempt,
				message: err.message
			});
			else stepLogger.info("Encountered Error, step will be retried", {
				workflowRunId,
				stepName,
				attempt: currentAttempt,
				errorStack: normalizedStack
			});
			if (types.isNativeError(err) && normalizedStack) setErrorStack(err, normalizedStack);
			try {
				await createEvent({
					eventType: "step_retrying",
					specVersion: SPEC8_EVENT_SPEC_VERSION,
					correlationId: stepId,
					eventData: {
						stepName,
						error: await dehydrateStepError(err, workflowRunId, await getEncryptionKey(), [], globalThis, compression),
						...RetryableError.is(err) && { retryAfter: err.retryAfter }
					}
				});
			} catch (stepRetryErr) {
				if (EntityConflictError.is(stepRetryErr)) {
					runtimeLogger.info("Tried retrying step, but step has already finished.", {
						workflowRunId,
						stepId,
						stepName,
						message: stepRetryErr.message
					});
					return { type: "skipped" };
				}
				throw stepRetryErr;
			}
			const timeoutSeconds = Math.max(1, RetryableError.is(err) ? Math.ceil((+err.retryAfter.getTime() - Date.now()) / 1e3) : 1);
			span?.setAttributes({
				...StepRetryTimeoutSeconds(timeoutSeconds),
				...StepRetryWillRetry(true)
			});
			return {
				type: "retry",
				timeoutSeconds
			};
		}
		let completedResult;
		try {
			completedResult = await createEvent({
				eventType: "step_completed",
				specVersion: SPEC8_EVENT_SPEC_VERSION,
				correlationId: stepId,
				eventData: {
					stepName,
					workflowName,
					result,
					...latencyEventData
				}
			}, params.inlineDeltaSinceCursor !== void 0 ? { sinceCursor: params.inlineDeltaSinceCursor } : void 0);
		} catch (err) {
			if (EntityConflictError.is(err)) {
				runtimeLogger.info("Tried completing step, but step has already finished.", {
					workflowRunId,
					stepId,
					stepName,
					message: err.message
				});
				return { type: "skipped" };
			}
			if (RunExpiredError.is(err)) {
				stepLogger.info("Workflow run already completed, skipping step", {
					workflowRunId,
					stepId,
					message: err.message
				});
				return { type: "gone" };
			}
			throw err;
		}
		const inlineDelta = extractInlineDelta(completedResult, params.inlineDeltaSinceCursor !== void 0);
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
			inlineDelta
		};
	});
}
// ../../node_modules/@workflow/core/dist/runtime/spec8/step-single-flight.js
/**
* Single-flight for a step body. This is a required companion to inline step
* ownership (see `isInlineOwnershipEnabled` in `./constants.ts`): the
* ownership lease is a *death proof* only on platforms with a bounded
* invocation lifetime. On worlds without an invocation kill bound
* (world-local's single process, self-hosted deployments) a delayed backstop
* can fire while the owning execution is still mid-body, in the same process.
* This absorbs that race: the loser awaits the winner's settlement and then
* acks WITHOUT executing (a `skipped` result). On Vercel Fluid compute it also
* absorbs same-instance races between an owner redelivery and a backstop.
*
* A winner failure is not propagated to the loser: the winner's own queue
* message redelivers and drives the retry, so exactly one message keeps
* owning the outcome. If the loser's own invocation hits its deadline while
* waiting, its message redelivers and re-checks, degrading gracefully to
* polling.
*
* The exception is a winner that itself came back `skipped`. That outcome
* means it never ran the body: its claim lost to a concurrent writer, or the
* step had already settled. It owned nothing, so nothing on its side will
* drive the step, and the loser may be the very execution the claim lost to
* (say, the queued step message of the replay that created the step, while a
* racing replay of the same run tried to claim it inline). Skipping with it
* would leave the step created and never run. The loser runs its own attempt
* instead, which its claim gates like any other.
*
* Cross-instance duplicates are what the ownership lease bounds on platforms
* where it is a death proof, and the documented residual risk on
* multi-instance self-hosted worlds (mitigate by raising
* `WORKFLOW_INLINE_OWNERSHIP_LEASE_SECONDS`).
*/
function runStepSingleFlight(runId, correlationId, execute, logLevel = "warn") {
	return runSingleFlight(runId, correlationId, execute, () => ({ type: "skipped" }), logLevel, (winner) => winner.type === "skipped");
}
export { SPEC8_EVENT_SPEC_VERSION, executeStep, getInlineOwnershipLeaseSeconds, getMaxInlineSteps, getPreconditionMaxInProcessRestarts, getPreconditionMaxReinvocations, getPreconditionReinvokeDelaySeconds, isBatchTransitionsEnabled, isInlineEarlyAdvanceEnabled, isInlineOwnershipEnabled, runStepSingleFlight };
