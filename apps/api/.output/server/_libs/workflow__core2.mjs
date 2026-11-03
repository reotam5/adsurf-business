import { createRequire as __wkfCreateRequire } from "node:module";
if (typeof require === "undefined") globalThis.require = __wkfCreateRequire(import.meta.url);
import { __toESM } from "../_runtime.mjs";
import { ERROR_SLUGS, EntityConflictError, FatalError, HookConflictError, HookForceClaimedError, HookNotFoundError, PreconditionFailedError, RUN_ERROR_CODES, ReplayDivergenceError, RunExpiredError, WorkflowDeploymentMismatchError, WorkflowNotRegisteredError, WorkflowRuntimeError, WorkflowWorldError, globalSingleton, parseDurationToDate, require_ms } from "./@ai-sdk/workflow+[2...].mjs";
import { BODY_INIT_SYMBOL, ENOTSUP, EventConsumerResult, EventsConsumer, STABLE_ULID, WORKFLOW_CREATE_HOOK, WORKFLOW_DESERIALIZE, WORKFLOW_GET_STREAM_ID, WORKFLOW_SET_ATTRIBUTES, WORKFLOW_SLEEP, WORKFLOW_USE_STEP, WorkflowArgumentsCount, WorkflowBundleCompileCacheHit, WorkflowDeploymentMismatchRecovered, WorkflowDeploymentMismatchRetryCount, WorkflowEventsCount, WorkflowExecutionMode, WorkflowName, WorkflowParkedEventId, WorkflowParkedEventType, WorkflowParkedEventsCount, WorkflowParkedStartHookEventsCount, WorkflowResultType, WorkflowRunId, WorkflowRunPinnedDeploymentId, WorkflowRunStatus, WorkflowStartHook, WorkflowStartHookConflictingRunId, WorkflowStartHookErrorCode, WorkflowStartHookOutcome, WorkflowStartHookRejectionReason, WorkflowStartHookTrigger, WorkflowSuspension, applyWorkflowSuspensionToSpan, awaitEarlierDeliveries, createAbortSignalStatics, createCreateAbortController, createRefreshableTraceContext, createWorkflowBaseUrl, dehydrateRunError, dehydrateStepArguments, dehydrateWorkflowReturnValue, frameAbortStreamPayload, getAbortStreamIdFromToken, getDeploymentMismatchMaxRetries, getMaxEventsOverride, getSerializationClass, getWorkflowRunStreamId, hydrateDynamicWorkflowCode, hydrateStepError, hydrateStepReturnValue, hydrateWorkflowArguments, importKey, isDeliveryIdle, isDynamicWorkflowsEnabled, isVmRetentionEnabled, isWorldContractError, markUseStepClosureFn, memoizeEncryptionKey, mintHookCorrelationId, parseWorkflowName, publishForceClaimVictimWake, queueMessage, registerDeliveryBarrier, replayPayloadEventKey, runtimeLogger, scheduleWorkflowSuspension, specVersionForRunWrite, startTraceSpan, stepLogger, trace, webhookLogger, withResolvers } from "./@ai-sdk/workflow+[3...].mjs";
import { AttributeValidationError, entityEventClass, monotonicFactory, validateAttributeEventDataSize } from "./ulid+workflow__world+zod.mjs";
import { WORKFLOW_CONTEXT_SYMBOL } from "./workflow__core.mjs";
import { createSeededNanoid, dispatchRunFailedHooks, dynamicWorkflowName, getPortLazy, readDynamicWorkflowMetadata, require_seedrandom, runIdCreatedAt } from "./@workflow/core+[...].mjs";
import { types } from "node:util";
import { createHash } from "node:crypto";
import { Script, createContext, runInContext } from "node:vm";
// ../../node_modules/@workflow/core/dist/replay-divergence.js
/**
* Step, wait, hook and attribute correlation ids share one ULID draw per
* entity, prefixed by kind (`step_<ulid>`, `wait_<ulid>`, `hook_<ulid>`,
* `attr_<ulid>`). A replay that drew the same ordinal for a different kind of
* entity than the one the log recorded there produces an event nobody can
* consume, and the decisive fact for diagnosing that is which pending
* invocation currently holds the ordinal. This looks it up by the shared ULID
* body, so a `wait_created` the log holds at a position where the replay is
* waiting on `step_<same ulid>` names that step.
*/
function findPendingItemAtOrdinal(invocationsQueue, correlationId) {
	const exact = invocationsQueue.get(correlationId);
	if (exact) return exact;
	const body = ordinalBody(correlationId);
	if (!body) return void 0;
	for (const [id, item] of invocationsQueue) if (ordinalBody(id) === body) return item;
}
function ordinalBody(correlationId) {
	const at = correlationId.indexOf("_");
	return at === -1 ? void 0 : correlationId.slice(at + 1);
}
function describeQueueItem(item) {
	switch (item.type) {
		case "step": return `step ${item.stepName} (${item.correlationId})`;
		case "hook": return `hook (${item.correlationId})`;
		case "wait": return `wait (${item.correlationId})`;
		case "attribute": return `attribute (${item.correlationId})`;
	}
	return "unknown";
}
/**
* The detail appended to a `ReplayDivergenceError` raised because the replay
* could not place an event. Callers keep their own leading sentence (tests and
* users match on it) and append this after it.
*
* Example:
* `pending at this id: step drainStep (step_01K…). consumer: index=41,
* length=44, parked=0, lastConsumed=evnt_01K…`
*/
function describeDivergenceContext(event, invocationsQueue, eventsConsumer) {
	const pending = event.correlationId ? findPendingItemAtOrdinal(invocationsQueue, event.correlationId) : void 0;
	const snapshot = eventsConsumer.describe();
	return [`pending at this id: ${pending ? describeQueueItem(pending) : "none"}.`, `consumer: index=${snapshot.index}, length=${snapshot.length}, parked=${snapshot.parked}, lastConsumed=${snapshot.lastConsumedEventId ?? "none"}`].join(" ");
}
// ../../node_modules/@workflow/core/dist/step.js
function createUseStep(ctx) {
	return function useStep(stepName, closureVarsFn) {
		const stepFunction = function(...args) {
			const { promise, resolve, reject } = withResolvers();
			const correlationId = `step_${ctx.generateUlid()}`;
			const queueItem = {
				type: "step",
				correlationId,
				stepName,
				args
			};
			if (this !== void 0 && this !== null && this !== globalThis && this !== ctx.globalThis) queueItem.thisVal = this;
			const closureVars = closureVarsFn?.();
			if (closureVars) queueItem.closureVars = closureVars;
			ctx.invocationsQueue.set(correlationId, queueItem);
			stepLogger.debug("Step consumer setup", {
				correlationId,
				stepName,
				args
			});
			ctx.eventsConsumer.subscribeFor(correlationId, (event) => {
				if (!event) {
					scheduleWorkflowSuspension(ctx);
					return EventConsumerResult.NotConsumed;
				}
				if (event.correlationId !== correlationId) return EventConsumerResult.NotConsumed;
				stepLogger.debug("Step consumer event processing", {
					correlationId,
					stepName,
					eventType: event.eventType
				});
				const eventStepName = "eventData" in event && event.eventData && "stepName" in event.eventData ? event.eventData.stepName : void 0;
				if (typeof eventStepName === "string" && eventStepName !== stepName) {
					ctx.promiseQueue = ctx.promiseQueue.then(() => {
						ctx.onWorkflowError(new ReplayDivergenceError(`Replay divergence: step event ${event.eventType} for ${correlationId} belongs to "${eventStepName}", but the current step consumer is "${stepName}"`, { eventId: event.eventId }));
					});
					return EventConsumerResult.Finished;
				}
				if (event.eventType === "step_created") {
					const queueItem = ctx.invocationsQueue.get(correlationId);
					if (!queueItem || queueItem.type !== "step") {
						ctx.promiseQueue = ctx.promiseQueue.then(() => {
							reject(new ReplayDivergenceError(`Replay divergence: step ${correlationId} (${stepName}) created but not found in invocation queue`, { eventId: event.eventId }));
						});
						return EventConsumerResult.Finished;
					}
					queueItem.hasCreatedEvent = true;
					return EventConsumerResult.Consumed;
				}
				if (event.eventType === "step_started") {
					const queueItem = ctx.invocationsQueue.get(correlationId);
					if (queueItem && queueItem.type === "step") {
						queueItem.hasCreatedEvent = true;
						queueItem.ownerMessageId = "eventData" in event && event.eventData && "ownerMessageId" in event.eventData && typeof event.eventData.ownerMessageId === "string" ? event.eventData.ownerMessageId : void 0;
						queueItem.lastStartedAt = +event.createdAt;
					}
					return EventConsumerResult.Consumed;
				}
				if (event.eventType === "step_retrying") {
					const queueItem = ctx.invocationsQueue.get(correlationId);
					if (queueItem && queueItem.type === "step") {
						queueItem.sawRetrying = true;
						queueItem.ownerMessageId = void 0;
					}
					return EventConsumerResult.Consumed;
				}
				if (event.eventType === "step_failed") {
					ctx.invocationsQueue.delete(event.correlationId);
					const eventIndex = ctx.eventsConsumer.eventIndex;
					const barrier = registerDeliveryBarrier(ctx, eventIndex, "step", { deliveredAt: +event.createdAt });
					let rejection;
					const earlierDelivered = awaitEarlierDeliveries(ctx, eventIndex, "step");
					ctx.pendingDeliveries++;
					ctx.promiseQueue = ctx.promiseQueue.then(async () => {
						try {
							const prepared = await ctx.replayPayloadCache.prepareEventPayload(replayPayloadEventKey(event), "error", event.eventData.error);
							rejection = await hydrateStepError(event.eventData.error, ctx.runId, ctx.encryptionKey, ctx.globalThis, {}, prepared);
						} catch (hydrateErr) {
							stepLogger.error("Failed to hydrate step_failed error", {
								correlationId: event.correlationId,
								error: hydrateErr instanceof Error ? hydrateErr.message : String(hydrateErr)
							});
							rejection = new FatalError(`Failed to hydrate step error: ${hydrateErr instanceof Error ? hydrateErr.message : String(hydrateErr)}`);
						} finally {
							ctx.pendingDeliveries--;
						}
						earlierDelivered.then(() => {
							barrier.markDelivered();
							reject(rejection);
						});
					});
					return EventConsumerResult.Finished;
				}
				if (event.eventType === "step_completed") {
					ctx.invocationsQueue.delete(event.correlationId);
					const completedEventKey = replayPayloadEventKey(event);
					const serializedResult = event.eventData.result;
					const eventIndex = ctx.eventsConsumer.eventIndex;
					const barrier = registerDeliveryBarrier(ctx, eventIndex, "step", { deliveredAt: +event.createdAt });
					let outcome;
					const earlierDelivered = awaitEarlierDeliveries(ctx, eventIndex, "step");
					ctx.pendingDeliveries++;
					ctx.promiseQueue = ctx.promiseQueue.then(async () => {
						try {
							outcome = {
								ok: true,
								value: await ctx.replayPayloadCache.getStepResult(completedEventKey, async () => {
									const prepared = await ctx.replayPayloadCache.prepareEventPayload(completedEventKey, "result", serializedResult);
									return await hydrateStepReturnValue(serializedResult, ctx.runId, ctx.encryptionKey, ctx.globalThis, {}, prepared);
								})
							};
						} catch (error) {
							outcome = {
								ok: false,
								error
							};
						} finally {
							ctx.pendingDeliveries--;
						}
						earlierDelivered.then(() => {
							barrier.markDelivered();
							if (outcome.ok) resolve(outcome.value);
							else reject(outcome.error);
						});
					});
					return EventConsumerResult.Finished;
				}
				ctx.promiseQueue = ctx.promiseQueue.then(() => {
					ctx.onWorkflowError(new ReplayDivergenceError(`Replay divergence: Unexpected event type for step ${correlationId} (name: ${stepName}) "${event.eventType}"`, { eventId: event.eventId }));
				});
				return EventConsumerResult.Finished;
			});
			return promise;
		};
		const functionName = stepName.split("//").pop();
		Object.defineProperty(stepFunction, "name", { value: functionName });
		Object.defineProperty(stepFunction, "stepId", {
			value: stepName,
			writable: false,
			enumerable: false,
			configurable: false
		});
		if (closureVarsFn) {
			markUseStepClosureFn(closureVarsFn);
			Object.defineProperty(stepFunction, "__closureVarsFn", {
				value: closureVarsFn,
				writable: false,
				enumerable: false,
				configurable: false
			});
		}
		Object.defineProperty(stepFunction, "bind", {
			value: function(thisArg, ...partialArgs) {
				const bound = Function.prototype.bind.call(this, thisArg, ...partialArgs);
				Object.defineProperty(bound, "stepId", {
					value: stepName,
					writable: false,
					enumerable: false,
					configurable: false
				});
				if (closureVarsFn) Object.defineProperty(bound, "__closureVarsFn", {
					value: closureVarsFn,
					writable: false,
					enumerable: false,
					configurable: false
				});
				Object.defineProperty(bound, "__boundThis", {
					value: thisArg,
					writable: false,
					enumerable: false,
					configurable: false
				});
				if (partialArgs.length > 0) Object.defineProperty(bound, "__boundArgs", {
					value: partialArgs,
					writable: false,
					enumerable: false,
					configurable: false
				});
				return bound;
			},
			writable: false,
			enumerable: false,
			configurable: false
		});
		return stepFunction;
	};
}
// ../../node_modules/@workflow/core/dist/vm/uint8array-base64.js
var import_seedrandom = /* @__PURE__ */ __toESM(require_seedrandom(), 1);
/**
* Polyfill for the TC39 Uint8Array base64/hex proposal (Stage 4).
*
* Implements:
*  - Uint8Array.prototype.toBase64([options])
*  - Uint8Array.prototype.toHex()
*  - Uint8Array.fromBase64(string[, options])
*  - Uint8Array.fromHex(string)
*  - Uint8Array.prototype.setFromBase64(string[, options])
*  - Uint8Array.prototype.setFromHex(string)
*
* @see https://tc39.es/proposal-arraybuffer-base64/spec/
*/
const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_LOOKUP = (/* @__PURE__ */ new Uint8Array(128)).fill(255);
for (let i = 0; i < 64; i++) BASE64_LOOKUP[BASE64_CHARS.charCodeAt(i)] = i;
function isAsciiWhitespace(code) {
	return code === 9 || code === 10 || code === 12 || code === 13 || code === 32;
}
function skipAsciiWhitespace(str, index) {
	while (index < str.length && isAsciiWhitespace(str.charCodeAt(index))) index++;
	return index;
}
function decodeBase64Chunk(chunk, throwOnExtraBits) {
	const chunkLength = chunk.length;
	let padded = chunk;
	if (chunkLength === 2) padded = chunk + "AA";
	else if (chunkLength === 3) padded = chunk + "A";
	const b0 = BASE64_LOOKUP[padded.charCodeAt(0)];
	const b1 = BASE64_LOOKUP[padded.charCodeAt(1)];
	const b2 = BASE64_LOOKUP[padded.charCodeAt(2)];
	const b3 = BASE64_LOOKUP[padded.charCodeAt(3)];
	const byte0 = b0 << 2 | b1 >> 4;
	const byte1 = (b1 & 15) << 4 | b2 >> 2;
	const byte2 = (b2 & 3) << 6 | b3;
	if (chunkLength === 2) {
		if (throwOnExtraBits && byte1 !== 0) throw new SyntaxError("Extra bits in base64 chunk");
		return [byte0];
	}
	if (chunkLength === 3) {
		if (throwOnExtraBits && byte2 !== 0) throw new SyntaxError("Extra bits in base64 chunk");
		return [byte0, byte1];
	}
	return [
		byte0,
		byte1,
		byte2
	];
}
function fromBase64(str, alphabet, lastChunkHandling, maxLength) {
	if (maxLength === void 0) maxLength = Number.MAX_SAFE_INTEGER;
	if (maxLength === 0) return {
		read: 0,
		bytes: [],
		error: null
	};
	let read = 0;
	const bytes = [];
	let chunk = "";
	let chunkLength = 0;
	let index = 0;
	const length = str.length;
	while (true) {
		index = skipAsciiWhitespace(str, index);
		if (index === length) {
			if (chunkLength > 0) {
				if (lastChunkHandling === "stop-before-partial") return {
					read,
					bytes,
					error: null
				};
				if (lastChunkHandling === "loose") {
					if (chunkLength === 1) return {
						read,
						bytes,
						error: /* @__PURE__ */ new SyntaxError("Invalid base64: lone character in final chunk")
					};
					bytes.push(...decodeBase64Chunk(chunk, false));
				} else return {
					read,
					bytes,
					error: /* @__PURE__ */ new SyntaxError("Invalid base64: incomplete chunk in strict mode")
				};
			}
			return {
				read: length,
				bytes,
				error: null
			};
		}
		let char = str[index];
		index++;
		if (char === "=") {
			if (chunkLength < 2) return {
				read,
				bytes,
				error: /* @__PURE__ */ new SyntaxError("Invalid base64: padding in unexpected place")
			};
			index = skipAsciiWhitespace(str, index);
			if (chunkLength === 2) {
				if (index === length) {
					if (lastChunkHandling === "stop-before-partial") return {
						read,
						bytes,
						error: null
					};
					return {
						read,
						bytes,
						error: /* @__PURE__ */ new SyntaxError("Invalid base64: missing second padding character")
					};
				}
				char = str[index];
				if (char === "=") index = skipAsciiWhitespace(str, index + 1);
			}
			if (index < length) return {
				read,
				bytes,
				error: /* @__PURE__ */ new SyntaxError("Invalid base64: unexpected characters after padding")
			};
			const throwOnExtraBits = lastChunkHandling === "strict";
			try {
				bytes.push(...decodeBase64Chunk(chunk, throwOnExtraBits));
			} catch (e) {
				return {
					read,
					bytes,
					error: e
				};
			}
			return {
				read: length,
				bytes,
				error: null
			};
		}
		if (alphabet === "base64url") {
			if (char === "+" || char === "/") return {
				read,
				bytes,
				error: /* @__PURE__ */ new SyntaxError(`Invalid base64url: unexpected character '${char}'`)
			};
			if (char === "-") char = "+";
			else if (char === "_") char = "/";
		}
		const code = char.charCodeAt(0);
		if (code >= 128 || BASE64_LOOKUP[code] === 255) return {
			read,
			bytes,
			error: /* @__PURE__ */ new SyntaxError(`Invalid base64: unexpected character '${str[index - 1]}'`)
		};
		const remaining = maxLength - bytes.length;
		if (remaining === 1 && chunkLength === 2 || remaining === 2 && chunkLength === 3) return {
			read,
			bytes,
			error: null
		};
		chunk += char;
		chunkLength = chunk.length;
		if (chunkLength === 4) {
			bytes.push(...decodeBase64Chunk(chunk));
			chunk = "";
			chunkLength = 0;
			read = index;
			if (bytes.length === maxLength) return {
				read,
				bytes,
				error: null
			};
		}
	}
}
function fromHex(str, maxLength) {
	if (maxLength === void 0) maxLength = Number.MAX_SAFE_INTEGER;
	const length = str.length;
	const bytes = [];
	let read = 0;
	if (length % 2 !== 0) return {
		read: 0,
		bytes: [],
		error: /* @__PURE__ */ new SyntaxError("Invalid hex: string length must be even")
	};
	while (read < length && bytes.length < maxLength) {
		const hexits = str.substring(read, read + 2);
		if (!/^[0-9a-fA-F]{2}$/.test(hexits)) return {
			read,
			bytes,
			error: /* @__PURE__ */ new SyntaxError(`Invalid hex: unexpected character at position ${read}`)
		};
		read += 2;
		bytes.push(Number.parseInt(hexits, 16));
	}
	return {
		read,
		bytes,
		error: null
	};
}
function toBase64(uint8, options) {
	const alphabet = options?.alphabet ?? "base64";
	if (alphabet !== "base64" && alphabet !== "base64url") throw new TypeError(`Invalid alphabet: expected "base64" or "base64url", got "${alphabet}"`);
	const omitPadding = Boolean(options?.omitPadding);
	let result = "";
	const len = uint8.length;
	for (let i = 0; i < len; i += 3) {
		const b0 = uint8[i];
		const b1 = i + 1 < len ? uint8[i + 1] : 0;
		const b2 = i + 2 < len ? uint8[i + 2] : 0;
		result += BASE64_CHARS[b0 >> 2 & 63];
		result += BASE64_CHARS[(b0 & 3) << 4 | b1 >> 4 & 15];
		if (i + 1 < len) result += BASE64_CHARS[(b1 & 15) << 2 | b2 >> 6 & 3];
		else if (!omitPadding) result += "=";
		if (i + 2 < len) result += BASE64_CHARS[b2 & 63];
		else if (!omitPadding) result += "=";
	}
	if (alphabet === "base64url") result = result.replace(/\+/g, "-").replace(/\//g, "_");
	return result;
}
function toHex(uint8) {
	let out = "";
	for (let i = 0; i < uint8.length; i++) out += uint8[i].toString(16).padStart(2, "0");
	return out;
}
/**
* Installs the Uint8Array base64/hex polyfill onto the given
* Uint8Array constructor and prototype. This is designed to be
* used inside the workflow VM context, operating on the VM's
* own Uint8Array rather than the host's.
*/
function installUint8ArrayBase64(Uint8ArrayCtor) {
	const proto = Uint8ArrayCtor.prototype;
	const ctor = Uint8ArrayCtor;
	if (!proto.toBase64) Object.defineProperty(proto, "toBase64", {
		value: function toBase64Method(options) {
			if (!(this instanceof Uint8ArrayCtor)) throw new TypeError("this is not a Uint8Array");
			return toBase64(this, options);
		},
		writable: true,
		enumerable: false,
		configurable: true
	});
	if (!proto.toHex) Object.defineProperty(proto, "toHex", {
		value: function toHexMethod() {
			if (!(this instanceof Uint8ArrayCtor)) throw new TypeError("this is not a Uint8Array");
			return toHex(this);
		},
		writable: true,
		enumerable: false,
		configurable: true
	});
	if (!proto.setFromBase64) Object.defineProperty(proto, "setFromBase64", {
		value: function setFromBase64Method(str, options) {
			if (!(this instanceof Uint8ArrayCtor)) throw new TypeError("this is not a Uint8Array");
			if (typeof str !== "string") throw new TypeError("expected a string");
			const alphabet = options?.alphabet ?? "base64";
			if (alphabet !== "base64" && alphabet !== "base64url") throw new TypeError(`Invalid alphabet: expected "base64" or "base64url", got "${alphabet}"`);
			const lastChunkHandling = options?.lastChunkHandling ?? "loose";
			if (lastChunkHandling !== "loose" && lastChunkHandling !== "strict" && lastChunkHandling !== "stop-before-partial") throw new TypeError(`Invalid lastChunkHandling: expected "loose", "strict", or "stop-before-partial", got "${lastChunkHandling}"`);
			const result = fromBase64(str, alphabet, lastChunkHandling, this.length);
			const bytes = result.bytes;
			const written = bytes.length;
			for (let i = 0; i < written; i++) this[i] = bytes[i];
			if (result.error) throw result.error;
			return {
				read: result.read,
				written
			};
		},
		writable: true,
		enumerable: false,
		configurable: true
	});
	if (!proto.setFromHex) Object.defineProperty(proto, "setFromHex", {
		value: function setFromHexMethod(str) {
			if (!(this instanceof Uint8ArrayCtor)) throw new TypeError("this is not a Uint8Array");
			if (typeof str !== "string") throw new TypeError("expected a string");
			const result = fromHex(str, this.length);
			const bytes = result.bytes;
			const written = bytes.length;
			for (let i = 0; i < written; i++) this[i] = bytes[i];
			if (result.error) throw result.error;
			return {
				read: result.read,
				written
			};
		},
		writable: true,
		enumerable: false,
		configurable: true
	});
	if (!ctor.fromBase64) Object.defineProperty(Uint8ArrayCtor, "fromBase64", {
		value: function fromBase64Static(str, options) {
			if (typeof str !== "string") throw new TypeError("expected a string");
			const alphabet = options?.alphabet ?? "base64";
			if (alphabet !== "base64" && alphabet !== "base64url") throw new TypeError(`Invalid alphabet: expected "base64" or "base64url", got "${alphabet}"`);
			const lastChunkHandling = options?.lastChunkHandling ?? "loose";
			if (lastChunkHandling !== "loose" && lastChunkHandling !== "strict" && lastChunkHandling !== "stop-before-partial") throw new TypeError(`Invalid lastChunkHandling: expected "loose", "strict", or "stop-before-partial", got "${lastChunkHandling}"`);
			const result = fromBase64(str, alphabet, lastChunkHandling);
			if (result.error) throw result.error;
			return new Uint8ArrayCtor(result.bytes);
		},
		writable: true,
		enumerable: false,
		configurable: true
	});
	if (!ctor.fromHex) Object.defineProperty(Uint8ArrayCtor, "fromHex", {
		value: function fromHexStatic(str) {
			if (typeof str !== "string") throw new TypeError("expected a string");
			const result = fromHex(str);
			if (result.error) throw result.error;
			return new Uint8ArrayCtor(result.bytes);
		},
		writable: true,
		enumerable: false,
		configurable: true
	});
}
// ../../node_modules/@workflow/core/dist/vm/uuid.js
/**
* Returns a function that generates a random UUID, based on the given RNG.
*
* `rng` is expected to be a seeded random number generator (i.e. `seedrandom.PRNG` instance).
*
* @param rng - A function that returns a random number between 0 and 1.
* @returns A `crypto.randomUUID`-like function.
*/
function createRandomUUID(rng) {
	return function randomUUID() {
		const chars = "0123456789abcdef";
		let uuid = "";
		for (let i = 0; i < 36; i++) if (i === 8 || i === 13 || i === 18 || i === 23) uuid += "-";
		else if (i === 14) uuid += "4";
		else if (i === 19) uuid += chars[Math.floor(rng() * 4) + 8];
		else uuid += chars[Math.floor(rng() * 16)];
		return uuid;
	};
}
// ../../node_modules/@workflow/core/dist/vm/index.js
const DIGEST_ALGORITHMS = {
	"SHA-1": "sha1",
	"SHA-256": "sha256",
	"SHA-384": "sha384",
	"SHA-512": "sha512"
};
function toDigestInput(data) {
	if (types.isTypedArray(data) || types.isDataView(data)) {
		if (types.isSharedArrayBuffer(data.buffer)) throw new TypeError("crypto.subtle.digest does not accept SharedArrayBuffer-backed views");
		return data;
	}
	if (!types.isArrayBuffer(data)) throw new TypeError("data must be an ArrayBuffer or ArrayBufferView");
	return new Uint8Array(data);
}
/**
* Creates a Node.js `vm.Context` configured to be usable for
* executing workflow logic in a deterministic environment.
*
* @param options - The options for the context.
* @returns The context.
*/
function createContext$1(options) {
	let { fixedTimestamp } = options;
	const { seed } = options;
	const rng = (0, import_seedrandom.default)(seed);
	const context = createContext();
	const g = runInContext("globalThis", context);
	g.Math.random = rng;
	const Date_ = g.Date;
	g.Date = function Date(...args) {
		if (new.target === void 0) return new Date_(fixedTimestamp).toString();
		return Reflect.construct(Date_, args.length === 0 ? [fixedTimestamp] : args, new.target);
	};
	g.Date.prototype = Date_.prototype;
	Object.setPrototypeOf(g.Date, Date_);
	g.Date.now = () => fixedTimestamp;
	const originalCrypto = globalThis.crypto;
	const originalSubtle = originalCrypto.subtle;
	function getRandomValues(array) {
		for (let i = 0; i < array.length; i++) array[i] = Math.floor(rng() * 256);
		return array;
	}
	const randomUUID = createRandomUUID(rng);
	const intrinsics = g;
	delete intrinsics.Atomics.waitAsync;
	delete intrinsics.WebAssembly.compile;
	delete intrinsics.WebAssembly.instantiate;
	delete intrinsics.WebAssembly.compileStreaming;
	delete intrinsics.WebAssembly.instantiateStreaming;
	delete intrinsics.WeakRef;
	delete intrinsics.FinalizationRegistry;
	const digest = async (algorithm, data) => {
		const name = typeof algorithm === "string" ? algorithm : algorithm.name;
		const ossl = DIGEST_ALGORITHMS[name.toUpperCase()];
		if (!ossl) throw new DOMException(`Unrecognized algorithm name: ${name}`, "NotSupportedError");
		const hash = createHash(ossl).update(toDigestInput(data)).digest();
		const out = new ArrayBuffer(hash.byteLength);
		new Uint8Array(out).set(hash);
		return out;
	};
	g.crypto = new Proxy(originalCrypto, { get(target, prop) {
		if (prop === "getRandomValues") return getRandomValues;
		if (prop === "randomUUID") return randomUUID;
		if (prop === "subtle") return new Proxy(originalSubtle, { get(target, prop) {
			if (prop === "digest") return digest;
			const value = target[prop];
			if (typeof value !== "function") return value;
			return () => {
				throw new WorkflowRuntimeError(`\`crypto.subtle.${String(prop)}()\` is not available inside a workflow function. Move it to a step function where full Node.js crypto is available.`);
			};
		} });
		return target[prop];
	} });
	g.process = { env: Object.freeze({ ...process.env }) };
	g.DOMException = globalThis.DOMException;
	g.Headers = globalThis.Headers;
	g.TextEncoder = globalThis.TextEncoder;
	g.TextDecoder = globalThis.TextDecoder;
	g.console = globalThis.console;
	g.URL = globalThis.URL;
	g.URLSearchParams = globalThis.URLSearchParams;
	g.structuredClone = globalThis.structuredClone;
	g.atob = globalThis.atob;
	g.btoa = globalThis.btoa;
	installUint8ArrayBase64(g.Uint8Array);
	g.Symbol.dispose ??= Symbol.for("Symbol.dispose");
	g.Symbol.asyncDispose ??= Symbol.for("Symbol.asyncDispose");
	g.exports = {};
	g.module = { exports: g.exports };
	return {
		context,
		globalThis: g,
		updateTimestamp: (timestamp) => {
			fixedTimestamp = timestamp;
		}
	};
}
// ../../node_modules/@workflow/core/dist/vm/script-cache.js
/**
* Module-level cache of compiled workflow-bundle `vm.Script` objects.
*
* Why this exists
* ---------------
* Replaying a workflow re-evaluates the workflow bundle against a fresh VM
* context on every iteration of the inline replay loop (see
* `runWorkflow` in `../workflow.ts`). The bundle is a single string that
* contains every workflow function in the app and registers them on
* `globalThis.__private_workflows`. Previously each replay called
* `vm.runInContext(workflowCode, context, { filename })`, which RE-PARSES and
* RE-COMPILES the entire bundle every time: O(N) full re-parses for a
* sequential workflow of N steps, plus the same parse cost repeated across
* every invocation in the process.
*
* Compilation is a pure function of `(code, filename)`: a `vm.Script` carries
* no realm/context state; it is only bound to a context at `runInContext`
* time. So a single compiled `Script` can be reused across replays AND across
* workflow invocations in the same process without affecting determinism: the
* produced workflow function is identical to the previous re-parse-every-time
* behaviour, with identical `filename` source attribution (see the precise
* claim, and its one caveat, in `runWorkflow`).
*
* Keying
* ------
* Keyed by `code` then `filename`. The `filename` is part of the key on
* purpose, NOT as a dedupe key: it is baked into the compiled script's source
* attribution and surfaces in stack traces, where `remapErrorStack` keys on it
* to map frames back to the user's source. Two workflows in the same bundle
* share the same `code` but have different `filename`s, so they intentionally
* compile to distinct `Script`s; collapsing them onto a single shared `Script`
* would misattribute one workflow's stack frames to another file. The cost of
* keeping them distinct is that the whole bundle is compiled once per distinct
* `filename` (not once per bundle); in practice that is bounded by the number
* of source files that define a workflow, and because V8 lazily compiles
* function bodies the duplicated work is the (cheap) top-level parse, not full
* per-workflow codegen.
*
* We use a nested Map (code -> filename -> Script) so that evicting a source
* string drops all of its per-filename scripts together. Most entries are full
* workflow bundles; `compileWorkflowBundle` also caches its tiny workflow-name
* lookup snippets here.
*
* Bounding
* --------
* The top-level (`code`-keyed) map is an insertion-ordered LRU capped at
* `MAX_SCRIPT_SOURCES` entries. A production deployment has one large bundle
* source plus small lookup sources; the bundle is touched immediately before
* its lookup on every compilation, so lookup churn cannot evict the expensive
* entry in normal use. The bound primarily protects dev/watch mode, where every
* edit produces a new bundle string that would otherwise pin all historical
* versions. The per-`filename` inner map is naturally bounded by the workflows
* compiled from that source and is dropped wholesale with its parent entry.
*/
const scripts = globalSingleton("@workflow/core//vmScriptCache", 1, () => ({ byCode: /* @__PURE__ */ new Map() }));
/**
* Maximum number of distinct script source strings to retain. Kept deliberately
* small because stale bundles and one-off lookup snippets have no lasting value.
*/
const MAX_SCRIPT_SOURCES = 8;
/**
* Looks up the per-filename map for `code`, marking it most-recently-used.
* Relies on `Map` preserving insertion order: deleting and re-inserting an
* existing key moves it to the end (newest), so the first key is always the
* least-recently-used eviction candidate.
*/
function touchScriptSource(code) {
	const byFilename = scripts.byCode.get(code);
	if (byFilename === void 0) return;
	scripts.byCode.delete(code);
	scripts.byCode.set(code, byFilename);
	return byFilename;
}
/**
* Returns a compiled `vm.Script` for the given source code and filename,
* compiling and caching it on first use. Subsequent calls with the same
* `(code, filename)` return the cached `Script`.
*
* The returned `Script` is not yet bound to any context; the caller runs it
* against a specific VM context via `script.runInContext(context)`. This is
* equivalent to `vm.runInContext(code, context, { filename })` but skips the
* recompile.
*/
function getCachedWorkflowScript(code, filename) {
	let byFilename = touchScriptSource(code);
	if (byFilename === void 0) {
		byFilename = /* @__PURE__ */ new Map();
		scripts.byCode.set(code, byFilename);
		while (scripts.byCode.size > MAX_SCRIPT_SOURCES) {
			const oldest = scripts.byCode.keys().next().value;
			if (oldest === void 0) break;
			scripts.byCode.delete(oldest);
		}
	}
	let script = byFilename.get(filename);
	const cacheHit = script !== void 0;
	if (script === void 0) {
		script = new Script(code, { filename });
		byFilename.set(filename, script);
	}
	return {
		script,
		cacheHit
	};
}
// ../../node_modules/@workflow/core/dist/workflow/attribute-dispatcher.js
function createSetAttributes(ctx) {
	return async function setAttributes(changes, options = {}) {
		const { promise, resolve } = withResolvers();
		const correlationId = `attr_${ctx.generateUlid()}`;
		try {
			validateAttributeEventDataSize({
				changes,
				writer: { type: "workflow" },
				...options.allowReservedAttributes === true ? { allowReservedAttributes: true } : {}
			});
		} catch (error) {
			if (!(error instanceof AttributeValidationError)) throw error;
			if (!ctx.eventsConsumer.events.some((event) => event.eventType === "attr_set" && event.correlationId === correlationId)) throw new FatalError(error.message);
		}
		const queueItem = {
			type: "attribute",
			correlationId,
			changes,
			...options.allowReservedAttributes === true ? { allowReservedAttributes: true } : {}
		};
		ctx.invocationsQueue.set(correlationId, queueItem);
		ctx.eventsConsumer.subscribe((event) => {
			if (!event) {
				scheduleWorkflowSuspension(ctx);
				return EventConsumerResult.NotConsumed;
			}
			if (event.correlationId !== correlationId) return EventConsumerResult.NotConsumed;
			if (event.eventType !== "attr_set" || event.eventData.writer.type !== "workflow" || JSON.stringify(event.eventData.changes) !== JSON.stringify(changes) || event.eventData.allowReservedAttributes === true !== (options.allowReservedAttributes === true)) {
				ctx.promiseQueue = ctx.promiseQueue.then(() => {
					ctx.onWorkflowError(new ReplayDivergenceError(`Replay divergence: Unexpected attribute event for ${correlationId}`, { eventId: event.eventId }));
				});
				return EventConsumerResult.Finished;
			}
			ctx.invocationsQueue.delete(correlationId);
			const eventIndex = ctx.eventsConsumer.eventIndex;
			const barrier = registerDeliveryBarrier(ctx, eventIndex, "attribute", { deliveredAt: null });
			const earlierDelivered = awaitEarlierDeliveries(ctx, eventIndex, "attribute");
			ctx.promiseQueue.then(() => earlierDelivered).then(() => {
				barrier.markDelivered();
				resolve();
			});
			return EventConsumerResult.Finished;
		});
		return promise;
	};
}
// ../../node_modules/@workflow/core/dist/workflow/hook.js
/**
* Constructs a `Run` handle for the run that owns a conflicting hook
* token, for resolution through `hook.getConflict()`.
*
* The instance is created through the serialization class registry on
* the VM's globalThis, the same channel that revives serialized `Run`
* instances (e.g. `start()` return values crossing from a step into the
* workflow). The registered class is the VM bundle's plugin-compiled
* `Run`, whose methods are durable step proxies (safe to call from
* workflow code), and construction goes through its
* `WORKFLOW_DESERIALIZE` hook, exactly as the `Instance` reviver would.
*
* Returns `null` when a real `Run` cannot be constructed: the conflict
* event lacks `conflictingRunId` (written by an old world), or the VM's
* registry has no `Run` (a context that never evaluated the
* workflow-mode `create-hook` module, which aliases it under
* `RUN_CLASS_ID`). `getConflict` awaiters then reject with
* `HookConflictError` instead of resolving with a value that doesn't
* honor the `Run` contract.
*/ function createConflictingRun(ctx, conflictingRunId) {
	if (typeof conflictingRunId !== "string") return null;
	const RunClass = getSerializationClass("class//workflow//Run", ctx.globalThis);
	const deserialize = RunClass?.[WORKFLOW_DESERIALIZE];
	if (typeof deserialize !== "function") return null;
	return deserialize.call(RunClass, { runId: conflictingRunId });
}
/**
* The error `createHook()` throws when it opens the run's start Hook with
* options only a write could apply. Shared with the QuickJS guest's message.
*/ function startHookOptionsError(rejected) {
	return `\`createHook()\` was called with this run's start token and ${rejected.map((name) => `\`${name}\``).join(", ")}, but the start Hook was already created by \`start()\`, so they cannot apply. Set \`metadata\` and \`experimental_minRetention\` on \`start(workflow, args, { hook })\` instead; \`isWebhook\` and \`experimental_force\` are not available for a start Hook.`;
}
function createCreateHook(ctx) {
	return function createHookImpl(options = {}) {
		if (options.token === "") throw new Error("`createHook()` was called with an empty string token. Pass a non-empty token, or omit the `token` option to use a generated one.");
		const startHook = ctx.startHook;
		const bindsStartHook = startHook !== void 0 && !startHook.bound && typeof options.token === "string" && options.token === startHook.token;
		if (bindsStartHook) {
			const rejected = [
				options.metadata !== void 0 && "metadata",
				options.experimental_minRetention !== void 0 && "experimental_minRetention",
				options.isWebhook === true && "isWebhook",
				options.experimental_force === true && "experimental_force"
			].filter((name) => typeof name === "string");
			if (rejected.length > 0) throw new Error(startHookOptionsError(rejected));
		}
		if (options.isWebhook === true && options.experimental_minRetention !== void 0) throw new Error("Webhook hooks do not support `experimental_minRetention`. Use a non-webhook `createHook()` with `resumeHook()`.");
		if (options.experimental_minRetention !== void 0 && ctx.worldCapabilities?.hookRetention?.active !== true) throw new FatalError("The configured World does not support `experimental_minRetention` for Hooks.");
		if (options.experimental_force === true) {
			if (options.token === void 0 || options.token === null) throw new Error("`createHook()` was called with `experimental_force: true` but no `token`. Force-claiming only applies to an explicit token another run may hold.");
			if (options.isWebhook === true) throw new Error("Webhook hooks do not support `experimental_force`. Use a non-webhook `createHook()` with an explicit token.");
			if (ctx.worldCapabilities?.hookForceClaim !== true) throw new FatalError("The configured World does not support `experimental_force` for Hooks.");
		}
		let correlationId;
		if (bindsStartHook) {
			ctx.generateUlid();
			correlationId = startHook.hookId;
			startHook.bound = true;
			ctx.eventsConsumer.startHookOpened();
		} else correlationId = mintHookCorrelationId(ctx.generateUlid, startHook);
		const token = options.token ?? ctx.generateNanoid();
		const tokenRetentionUntil = bindsStartHook ? startHook.tokenRetentionUntil : options.experimental_minRetention === void 0 ? void 0 : parseDurationToDate(options.experimental_minRetention);
		const isWebhook = options.isWebhook ?? false;
		ctx.invocationsQueue.set(correlationId, bindsStartHook ? {
			type: "hook",
			correlationId,
			token,
			tokenRetentionUntil,
			isWebhook: false,
			hasCreatedEvent: true,
			startHook: true
		} : {
			type: "hook",
			correlationId,
			token,
			tokenRetentionUntil,
			...options.experimental_force === true && { force: true },
			metadata: options.metadata,
			isWebhook
		});
		const payloadsQueue = [];
		let pending;
		ctx.hookPayloadAwaiters?.set(correlationId, () => pending !== void 0);
		let inFlight;
		const getConflictPromises = [];
		let eventLogEmpty = false;
		let hasCreated = bindsStartHook;
		let hasDisposedEvent = false;
		let hasConflict = false;
		let conflictErrorRef = null;
		let forceClaimedErrorRef = null;
		let conflictRunRef = null;
		let registrationDelivered = Promise.resolve();
		function deliverRegistration(deliveredAt, settle) {
			const eventIndex = ctx.eventsConsumer.eventIndex;
			const barrier = registerDeliveryBarrier(ctx, eventIndex, "hook", { deliveredAt });
			const earlierDelivered = awaitEarlierDeliveries(ctx, eventIndex, "hook");
			registrationDelivered = ctx.promiseQueue.then(() => earlierDelivered).then(() => {
				barrier.markDelivered();
				settle();
			});
		}
		function afterRegistration(settle) {
			const delivered = registrationDelivered;
			ctx.promiseQueue = ctx.promiseQueue.then(() => {
				delivered.then(settle);
			});
		}
		const seenResumeIds = /* @__PURE__ */ new Set();
		webhookLogger.debug("Hook consumer setup", {
			correlationId,
			token
		});
		ctx.eventsConsumer.subscribe((event) => {
			if (!event) {
				eventLogEmpty = true;
				if (pending !== void 0 && payloadsQueue.length === 0 || getConflictPromises.length > 0 && !hasCreated && !hasConflict) scheduleWorkflowSuspension(ctx);
				return EventConsumerResult.NotConsumed;
			}
			if (event.correlationId !== correlationId) return EventConsumerResult.NotConsumed;
			const eventToken = "eventData" in event && event.eventData && "token" in event.eventData ? event.eventData.token : void 0;
			if (typeof eventToken === "string" && eventToken !== token) {
				ctx.promiseQueue = ctx.promiseQueue.then(() => {
					ctx.onWorkflowError(new ReplayDivergenceError(`Replay divergence: hook event ${event.eventType} for ${correlationId} belongs to token "${eventToken}", but the current hook consumer expects "${token}"`, { eventId: event.eventId }));
				});
				return EventConsumerResult.Finished;
			}
			if (event.eventType === "hook_created") {
				const queueItem = ctx.invocationsQueue.get(correlationId);
				if (queueItem && queueItem.type === "hook") {
					queueItem.hasCreatedEvent = true;
					queueItem.tokenRetentionUntil = event.eventData.tokenRetentionUntil;
				}
				hasCreated = true;
				const pendingGetConflictPromises = getConflictPromises.slice();
				getConflictPromises.length = 0;
				deliverRegistration(+event.createdAt, () => {
					for (const resolver of pendingGetConflictPromises) resolver.resolve(null);
				});
				return EventConsumerResult.Consumed;
			}
			if (event.eventType === "hook_conflict") {
				ctx.invocationsQueue.delete(correlationId);
				ctx.hookPayloadAwaiters?.delete(correlationId);
				const conflictEvent = event;
				const forced = options.experimental_force === true && conflictEvent.eventData.forceRefusedReason === void 0;
				const conflictError = forced ? new FatalError(`createHook({ experimental_force: true }) for token "${conflictEvent.eventData.token}" was answered with a hook_conflict: the configured World does not support force-claiming hook tokens${conflictEvent.eventData.conflictingRunId ? ` (run "${conflictEvent.eventData.conflictingRunId}" holds it)` : ""}.`) : new HookConflictError(conflictEvent.eventData.token, conflictEvent.eventData.conflictingRunId);
				hasConflict = true;
				conflictErrorRef = conflictError;
				conflictRunRef = forced ? null : createConflictingRun(ctx, conflictEvent.eventData.conflictingRunId);
				const pendingPayload = pending;
				pending = void 0;
				const pendingGetConflictPromises = getConflictPromises.slice();
				getConflictPromises.length = 0;
				deliverRegistration(+event.createdAt, () => {
					pendingPayload?.reject(conflictError);
					for (const resolver of pendingGetConflictPromises) if (conflictRunRef) resolver.resolve(conflictRunRef);
					else resolver.reject(conflictError);
				});
				return EventConsumerResult.Consumed;
			}
			if (event.eventType === "hook_received") {
				const resumeId = event.resumeId;
				if (typeof resumeId === "string") {
					if (seenResumeIds.has(resumeId)) return EventConsumerResult.Consumed;
					seenResumeIds.add(resumeId);
				}
				const eventIndex = ctx.eventsConsumer.eventIndex;
				const hasWaitingConsumer = pending !== void 0;
				const barrier = registerDeliveryBarrier(ctx, eventIndex, "hook", {
					armed: hasWaitingConsumer,
					deliveredAt: +event.createdAt
				});
				if (hasWaitingConsumer) {
					const earlierDelivered = awaitEarlierDeliveries(ctx, eventIndex, "hook");
					const next = pending;
					pending = void 0;
					if (next) {
						inFlight = next;
						ctx.pendingDeliveries++;
						let hydrateOutcome;
						ctx.promiseQueue = ctx.promiseQueue.then(async () => {
							try {
								const prepared = await ctx.replayPayloadCache.prepareEventPayload(replayPayloadEventKey(event), "payload", event.eventData.payload);
								hydrateOutcome = {
									ok: true,
									value: await hydrateStepReturnValue(event.eventData.payload, ctx.runId, ctx.encryptionKey, ctx.globalThis, {}, prepared)
								};
							} catch (error) {
								hydrateOutcome = {
									ok: false,
									error
								};
							} finally {
								ctx.pendingDeliveries--;
							}
							earlierDelivered.then(() => {
								barrier.markDelivered();
								if (inFlight === next) inFlight = void 0;
								if (hydrateOutcome.ok) next.resolve(hydrateOutcome.value);
								else next.reject(hydrateOutcome.error);
							});
						});
					}
				} else {
					let outcome;
					const hydrated = withResolvers();
					const claim = () => {
						barrier.arm();
						return hydrated.promise.then(() => awaitEarlierDeliveries(ctx, eventIndex, "hook")).then(() => {
							barrier.markDelivered();
							if (outcome && !outcome.ok) throw outcome.error;
							return outcome.value;
						});
					};
					ctx.pendingDeliveries++;
					ctx.promiseQueue = ctx.promiseQueue.then(async () => {
						try {
							const prepared = await ctx.replayPayloadCache.prepareEventPayload(replayPayloadEventKey(event), "payload", event.eventData.payload);
							outcome = {
								ok: true,
								value: await hydrateStepReturnValue(event.eventData.payload, ctx.runId, ctx.encryptionKey, ctx.globalThis, {}, prepared)
							};
						} catch (error) {
							outcome = {
								ok: false,
								error
							};
						} finally {
							ctx.pendingDeliveries--;
							hydrated.resolve();
						}
					});
					payloadsQueue.push({ claim });
				}
				return EventConsumerResult.Consumed;
			}
			if (event.eventType === "hook_disposed") {
				ctx.invocationsQueue.delete(correlationId);
				ctx.hookPayloadAwaiters?.delete(correlationId);
				hasDisposedEvent = true;
				const claimedBy = event.eventData?.forceClaimedBy;
				if (claimedBy) {
					const error = new HookForceClaimedError(token, claimedBy.runId, claimedBy.hookId);
					forceClaimedErrorRef = error;
					const pendingPayload = pending;
					pending = void 0;
					const pendingGetConflictPromises = getConflictPromises.slice();
					getConflictPromises.length = 0;
					ctx.promiseQueue = ctx.promiseQueue.then(() => {
						pendingPayload?.reject(error);
						for (const resolver of pendingGetConflictPromises) resolver.resolve(null);
					});
					webhookLogger.debug("Hook force-claimed by another run", {
						correlationId,
						token,
						claimedByRunId: claimedBy.runId
					});
				}
				return EventConsumerResult.Finished;
			}
			ctx.promiseQueue = ctx.promiseQueue.then(() => {
				ctx.onWorkflowError(new ReplayDivergenceError(`Replay divergence: Unexpected event type for hook ${correlationId} (token: ${token}) "${event.eventType}"`, { eventId: event.eventId }));
			});
			return EventConsumerResult.Finished;
		});
		let isDisposed = false;
		function createHookPromise() {
			if (hasConflict && conflictErrorRef) {
				const resolvers = withResolvers();
				afterRegistration(() => {
					resolvers.reject(conflictErrorRef);
				});
				return resolvers.promise;
			}
			if (inFlight) {
				webhookLogger.debug("Hook await joined an in-flight payload", {
					correlationId,
					token
				});
				return inFlight.promise;
			}
			if (payloadsQueue.length > 0) {
				const nextDelivery = payloadsQueue.shift();
				if (nextDelivery) return nextDelivery.claim();
			}
			if (forceClaimedErrorRef) {
				const error = forceClaimedErrorRef;
				const resolvers = withResolvers();
				ctx.promiseQueue = ctx.promiseQueue.then(() => {
					resolvers.reject(error);
				});
				return resolvers.promise;
			}
			if (eventLogEmpty) scheduleWorkflowSuspension(ctx);
			if (pending) {
				webhookLogger.debug("Hook await joined the pending awaiter", {
					correlationId,
					token
				});
				return pending.promise;
			}
			pending = withResolvers();
			return pending.promise;
		}
		function createGetConflictPromise() {
			const resolvers = withResolvers();
			if (hasCreated) {
				afterRegistration(() => {
					resolvers.resolve(null);
				});
				return resolvers.promise;
			}
			if (hasConflict) {
				afterRegistration(() => {
					if (conflictRunRef) resolvers.resolve(conflictRunRef);
					else resolvers.reject(conflictErrorRef);
				});
				return resolvers.promise;
			}
			const queueItem = ctx.invocationsQueue.get(correlationId);
			if (queueItem && queueItem.type === "hook") queueItem.hasConflictAwaiter = true;
			if (eventLogEmpty) scheduleWorkflowSuspension(ctx);
			getConflictPromises.push(resolvers);
			return resolvers.promise;
		}
		function disposeHook() {
			if (isDisposed) return;
			isDisposed = true;
			ctx.hookPayloadAwaiters?.delete(correlationId);
			if (hasDisposedEvent) return;
			const queueItem = ctx.invocationsQueue.get(correlationId);
			if (queueItem && queueItem.type === "hook") queueItem.disposed = true;
			if (pending) {
				pending = void 0;
				scheduleWorkflowSuspension(ctx);
			}
			webhookLogger.debug("Hook disposed", {
				correlationId,
				token
			});
		}
		const hook = {
			token,
			getConflict() {
				return createGetConflictPromise();
			},
			then(onfulfilled, onrejected) {
				return createHookPromise().then(onfulfilled, onrejected);
			},
			async *[Symbol.asyncIterator]() {
				while (!isDisposed) yield await this;
			},
			dispose: disposeHook,
			[Symbol.dispose]: disposeHook
		};
		const vmDispose = ctx.globalThis.Symbol.dispose;
		if (vmDispose && vmDispose !== Symbol.dispose) hook[vmDispose] = disposeHook;
		return hook;
	};
}
// ../../node_modules/@workflow/core/dist/workflow/sleep.js
function createSleep(ctx) {
	return async function sleepImpl(param) {
		const { promise, resolve } = withResolvers();
		const correlationId = `wait_${ctx.generateUlid()}`;
		const resumeAt = parseDurationToDate(param);
		const waitItem = {
			type: "wait",
			correlationId,
			resumeAt
		};
		ctx.invocationsQueue.set(correlationId, waitItem);
		ctx.eventsConsumer.subscribe((event) => {
			if (!event) {
				scheduleWorkflowSuspension(ctx);
				return EventConsumerResult.NotConsumed;
			}
			if (event.correlationId !== correlationId) return EventConsumerResult.NotConsumed;
			if (event.eventType === "wait_created") {
				const queueItem = ctx.invocationsQueue.get(correlationId);
				if (queueItem && queueItem.type === "wait") {
					queueItem.hasCreatedEvent = true;
					queueItem.resumeAt = event.eventData.resumeAt;
				}
				return EventConsumerResult.Consumed;
			}
			if (event.eventType === "wait_completed") {
				const eventResumeAt = event.eventData?.resumeAt;
				if (eventResumeAt !== void 0) {
					const queueItem = ctx.invocationsQueue.get(correlationId);
					const expectedResumeAt = queueItem && queueItem.type === "wait" ? queueItem.resumeAt : resumeAt;
					const eventResumeAtDate = new Date(eventResumeAt);
					const eventResumeAtMs = eventResumeAtDate.getTime();
					const expectedResumeAtMs = expectedResumeAt.getTime();
					const eventResumeAtForMessage = Number.isFinite(eventResumeAtMs) ? eventResumeAtDate.toISOString() : String(eventResumeAt);
					if (eventResumeAtMs !== expectedResumeAtMs) {
						ctx.promiseQueue = ctx.promiseQueue.then(() => {
							ctx.onWorkflowError(new ReplayDivergenceError(`Replay divergence: wait_completed event for ${correlationId} has resumeAt "${eventResumeAtForMessage}", but the current wait consumer expects "${expectedResumeAt.toISOString()}"`, { eventId: event.eventId }));
						});
						return EventConsumerResult.Finished;
					}
				}
				ctx.invocationsQueue.delete(correlationId);
				const eventIndex = ctx.eventsConsumer.eventIndex;
				const barrier = registerDeliveryBarrier(ctx, eventIndex, "wait", { deliveredAt: +event.createdAt });
				const earlierDelivered = awaitEarlierDeliveries(ctx, eventIndex, "wait");
				ctx.promiseQueue.then(() => earlierDelivered).then(() => {
					barrier.markDelivered();
					resolve();
				});
				return EventConsumerResult.Finished;
			}
			ctx.promiseQueue = ctx.promiseQueue.then(() => {
				ctx.onWorkflowError(new ReplayDivergenceError(`Replay divergence: Unexpected event type for wait ${correlationId} "${event.eventType}"`, { eventId: event.eventId }));
			});
			return EventConsumerResult.Finished;
		});
		return promise;
	};
}
// ../../node_modules/@workflow/core/dist/workflow.js
/**
* Drain pending queue items at workflow completion (success or failure).
*
* Treats completion as a final suspension so unawaited hook, wait, and
* attribute operations are recorded before the run becomes terminal. This
* also lets a final `controller.abort()` reach in-flight steps. Final hook
* disposals of non-retained hooks are omitted because termination releases them.
*
* It records `*_created` and native attribute events, but never executes step
* bodies: `step_started` is rejected after the run becomes terminal. A
* fire-and-forget step therefore needs a later suspension to be scheduled.
*
* Drain failures do not change the workflow's terminal outcome.
*/
async function drainPendingQueueItems(runId, pendingQueue, vmGlobalThis, workflowRun, outcome, drainPendingQueue) {
	if (pendingQueue.size === 0 || !drainPendingQueue) return;
	try {
		await drainPendingQueue(new WorkflowSuspension(pendingQueue, vmGlobalThis), workflowRun);
	} catch (err) {
		runtimeLogger.warn(`Failed to drain pending queue items for ${outcome} workflow run`, {
			workflowRunId: runId,
			message: err instanceof Error ? err.message : String(err)
		});
	}
}
/**
* Compile the workflow bundle before its run snapshot is available.
*
* Compilation depends only on the route's bundle string and the workflow name
* persisted on the run, not the event log or VM context. The runtime starts
* this promise while `run_started` loads the replay snapshot, then evaluates
* the scripts only after it has created the fresh context.
*/
function compileWorkflowScripts(workflowCode, workflowName, cache) {
	const filename = parseWorkflowName(workflowName)?.moduleSpecifier || workflowName;
	const workflowLookupCode = `globalThis.__private_workflows?.get(${JSON.stringify(workflowName)})`;
	return trace("workflow.bundle.compile", async (span) => {
		const bundle = cache === "shared" ? getCachedWorkflowScript(workflowCode, filename) : {
			script: new Script(workflowCode, { filename }),
			cacheHit: false
		};
		const lookup = cache === "shared" ? getCachedWorkflowScript(workflowLookupCode, filename) : {
			script: new Script(workflowLookupCode, { filename }),
			cacheHit: false
		};
		span?.setAttributes({ ...WorkflowBundleCompileCacheHit(bundle.cacheHit) });
		return {
			bundleScript: bundle.script,
			workflowLookupScript: lookup.script
		};
	});
}
function compileWorkflowBundle(workflowCode, workflowName) {
	return compileWorkflowScripts(workflowCode, workflowName, "shared");
}
/** Compile invocation-scoped dynamic source without touching the static cache. */
function compileDynamicWorkflowBundle(workflowCode, workflowName) {
	return compileWorkflowScripts(workflowCode, workflowName, "none");
}
/** Cold-start: build a fresh VM session and replay it over `events`. */
function replayWorkflow(options) {
	return traceExecution("replay", options.workflowRun, options.events, async (span) => {
		const { session, execution } = await createWorkflowSession(options);
		span?.setAttributes({ ...WorkflowArgumentsCount(session.argumentCount) });
		return recordResult(await execution, span);
	});
}
/** Warm-start: advance a retained session by appending events. */
function resumeWorkflow(session, events, rebase) {
	return traceExecution("retained", session.workflowRun, events, async (span) => {
		span?.setAttributes({ ...WorkflowArgumentsCount(session.argumentCount) });
		const result = await session.resume(events, rebase);
		return result.type === "replay" ? result : recordResult(result, span);
	});
}
function traceExecution(mode, workflowRun, events, fn) {
	return trace(`workflow.run ${workflowRun.workflowName}`, (span) => {
		span?.setAttributes({
			...WorkflowName(workflowRun.workflowName),
			...WorkflowRunId(workflowRun.runId),
			...WorkflowRunStatus(workflowRun.status),
			...WorkflowEventsCount(events.length),
			...WorkflowExecutionMode(mode)
		});
		return fn(span);
	});
}
function recordResult(result, span) {
	if (result.type === "completed") span?.setAttributes({ ...WorkflowResultType(result.resultType) });
	else if (span) {
		applyWorkflowSuspensionToSpan(result.suspension, span);
		if (result.parked?.eventId !== void 0) span.setAttributes({
			...WorkflowParkedEventsCount(result.parked.count),
			...WorkflowParkedEventId(result.parked.eventId),
			...result.parked.eventType !== void 0 ? WorkflowParkedEventType(result.parked.eventType) : {}
		});
		if (result.parked?.unclaimedStartHook !== void 0) span.setAttributes({ ...WorkflowParkedStartHookEventsCount(result.parked.unclaimedStartHook) });
	}
	return result;
}
async function createWorkflowSession(options) {
	const vmTrace = await startTraceSpan("workflow.vm.create_context");
	return createWorkflowSessionInner(options, vmTrace.end).catch((error) => {
		vmTrace.fail(error);
		throw error;
	});
}
async function createWorkflowSessionInner({ workflowCode, workflowRun, events, encryptionKey, replayPayloadCache, compiledWorkflowScripts, drainPendingQueue, worldCapabilities, startHook }, endVmTrace) {
	const startedAt = workflowRun.startedAt;
	if (!startedAt) throw new WorkflowRuntimeError(`Workflow run "${workflowRun.runId}" has no "startedAt" timestamp (should not happen)`);
	const fixedTimestamp = runIdCreatedAt(workflowRun.runId) ?? +workflowRun.createdAt;
	const isVercel = Boolean(process.env.VERCEL_URL);
	const workflowBaseUrl = createWorkflowBaseUrl(isVercel ? `https://${process.env.VERCEL_URL}` : `http://localhost:${await getPortLazy() ?? 3e3}`);
	const { context, globalThis: vmGlobalThis, updateTimestamp } = createContext$1({
		seed: `${workflowRun.runId}:${workflowRun.workflowName}:${workflowRun.deploymentId}`,
		fixedTimestamp
	});
	const initialInterruption = withResolvers();
	let state = {
		type: "running",
		interruption: initialInterruption
	};
	const onWorkflowError = (error) => {
		switch (state.type) {
			case "running": {
				const { interruption } = state;
				state = WorkflowSuspension.is(error) ? {
					type: "suspended",
					suspension: error
				} : { type: "replay" };
				workflowContext.suspensionGeneration++;
				interruption.reject(error);
				return;
			}
			case "suspended":
				state = { type: "replay" };
				return;
			case "replay":
			case "completed": return;
		}
	};
	const ulid = monotonicFactory(() => vmGlobalThis.Math.random());
	let mintCount = 0;
	const generateUlid = () => {
		mintCount += 1;
		return ulid(fixedTimestamp);
	};
	const generateNanoid = createSeededNanoid(() => vmGlobalThis.Math.random());
	const promiseQueueHolder = { current: Promise.resolve() };
	const deliveryIdleHolder = { current: () => true };
	let clock = fixedTimestamp;
	const advanceClock = (at) => {
		if (at > clock) {
			clock = at;
			updateTimestamp(at);
		}
	};
	const eventsConsumer = new EventsConsumer(events, {
		onUnconsumedEvent: (event) => {
			onWorkflowError(new ReplayDivergenceError(`Replay could not consume event: eventType=${event.eventType}, correlationId=${event.correlationId}, eventId=${event.eventId}. ${describeDivergenceContext(event, workflowContext.invocationsQueue, eventsConsumer)}`, { eventId: event.eventId }));
		},
		onDuplicateEvent: (event, firstEventType) => {
			const details = {
				workflowRunId: workflowRun.runId,
				eventId: event.eventId,
				eventType: event.eventType,
				firstEventType,
				correlationId: event.correlationId
			};
			if (firstEventType !== event.eventType && entityEventClass(firstEventType) === entityEventClass(event.eventType)) {
				runtimeLogger.debug("Ignoring inert event that decides an already-decided outcome differently", details);
				return;
			}
			if (firstEventType !== event.eventType) {
				runtimeLogger.debug("Ignoring inert event for an entity whose terminal event is already in the event log", details);
				return;
			}
			runtimeLogger.debug("Ignoring inert event that repeats a class already in the event log", details);
		},
		getPromiseQueue: () => promiseQueueHolder.current,
		isDeliveryIdle: () => deliveryIdleHolder.current(),
		...startHook ? { eagerParkCorrelationId: startHook.hookId } : {}
	});
	const workflowContext = {
		runId: workflowRun.runId,
		encryptionKey,
		worldCapabilities,
		...startHook ? { startHook: {
			token: startHook.token,
			hookId: startHook.hookId,
			tokenRetentionUntil: startHook.tokenRetentionUntil,
			bound: false
		} } : {},
		globalThis: vmGlobalThis,
		onWorkflowError,
		eventsConsumer,
		generateUlid,
		generateNanoid,
		get mintCount() {
			return mintCount;
		},
		invocationsQueue: /* @__PURE__ */ new Map(),
		get promiseQueue() {
			return promiseQueueHolder.current;
		},
		set promiseQueue(value) {
			promiseQueueHolder.current = value;
		},
		pendingDeliveries: 0,
		suspensionGeneration: 0,
		pendingDeliveryBarriers: /* @__PURE__ */ new Map(),
		hookPayloadAwaiters: /* @__PURE__ */ new Map(),
		advanceClock,
		replayPayloadCache
	};
	deliveryIdleHolder.current = () => isDeliveryIdle(workflowContext);
	let consumedRunStarted = false;
	workflowContext.eventsConsumer.subscribe((event) => {
		if (!event) return EventConsumerResult.NotConsumed;
		if (event.eventType === "run_created") return EventConsumerResult.Consumed;
		if (event.eventType === "run_started") {
			if (consumedRunStarted) return EventConsumerResult.NotConsumed;
			consumedRunStarted = true;
			return EventConsumerResult.Consumed;
		}
		if (event.eventType === "attr_set" && event.eventData.writer.type === "step") return EventConsumerResult.Consumed;
		return EventConsumerResult.NotConsumed;
	});
	const useStep = createUseStep(workflowContext);
	const createHook = createCreateHook(workflowContext);
	const sleep = createSleep(workflowContext);
	const setAttributes = createSetAttributes(workflowContext);
	vmGlobalThis[WORKFLOW_USE_STEP] = useStep;
	vmGlobalThis[WORKFLOW_SET_ATTRIBUTES] = setAttributes;
	vmGlobalThis[WORKFLOW_CREATE_HOOK] = createHook;
	vmGlobalThis[WORKFLOW_SLEEP] = sleep;
	vmGlobalThis[WORKFLOW_GET_STREAM_ID] = (namespace) => getWorkflowRunStreamId(workflowRun.runId, namespace);
	const ctx = {
		workflowName: workflowRun.workflowName,
		workflowRunId: workflowRun.runId,
		workflowStartedAt: new vmGlobalThis.Date(+startedAt),
		url: workflowBaseUrl,
		features: { encryption: !!encryptionKey }
	};
	vmGlobalThis[WORKFLOW_CONTEXT_SYMBOL] = ctx;
	vmGlobalThis[STABLE_ULID] = generateUlid;
	vmGlobalThis.fetch = () => {
		throw new vmGlobalThis.Error(`Global "fetch" is unavailable in workflow functions. Use the "fetch" step function from "workflow" to make HTTP requests.\n\nLearn more: https://workflow-sdk.dev/err/${ERROR_SLUGS.FETCH_IN_WORKFLOW_FUNCTION}`);
	};
	const timeoutErrorMessage = "Timeout functions like \"setTimeout\" and \"setInterval\" are not supported in workflow functions. Use the \"sleep\" function from \"workflow\" for time-based delays.";
	vmGlobalThis.setTimeout = () => {
		throw new WorkflowRuntimeError(timeoutErrorMessage, { slug: ERROR_SLUGS.TIMEOUT_FUNCTIONS_IN_WORKFLOW });
	};
	vmGlobalThis.setInterval = () => {
		throw new WorkflowRuntimeError(timeoutErrorMessage, { slug: ERROR_SLUGS.TIMEOUT_FUNCTIONS_IN_WORKFLOW });
	};
	vmGlobalThis.clearTimeout = () => {
		throw new WorkflowRuntimeError(timeoutErrorMessage, { slug: ERROR_SLUGS.TIMEOUT_FUNCTIONS_IN_WORKFLOW });
	};
	vmGlobalThis.clearInterval = () => {
		throw new WorkflowRuntimeError(timeoutErrorMessage, { slug: ERROR_SLUGS.TIMEOUT_FUNCTIONS_IN_WORKFLOW });
	};
	vmGlobalThis.setImmediate = () => {
		throw new WorkflowRuntimeError(timeoutErrorMessage, { slug: ERROR_SLUGS.TIMEOUT_FUNCTIONS_IN_WORKFLOW });
	};
	vmGlobalThis.clearImmediate = () => {
		throw new WorkflowRuntimeError(timeoutErrorMessage, { slug: ERROR_SLUGS.TIMEOUT_FUNCTIONS_IN_WORKFLOW });
	};
	vmGlobalThis.AbortController = createCreateAbortController(workflowContext);
	const abortSignalStatics = createAbortSignalStatics();
	vmGlobalThis.AbortSignal = {
		abort: abortSignalStatics.abort,
		any: abortSignalStatics.any,
		timeout: abortSignalStatics.timeout
	};
	class Request {
		cache;
		credentials;
		destination;
		headers;
		integrity;
		method;
		mode;
		redirect;
		referrer;
		referrerPolicy;
		url;
		keepalive;
		signal;
		duplex;
		body;
		constructor(input, init) {
			if (typeof input === "string" || input instanceof vmGlobalThis.URL) {
				const urlString = String(input);
				try {
					new vmGlobalThis.URL(urlString);
					this.url = urlString;
				} catch (cause) {
					throw new TypeError(`Failed to parse URL from ${urlString}`, { cause });
				}
			} else {
				this.url = input.url;
				if (!init) {
					this.method = input.method;
					this.headers = new vmGlobalThis.Headers(input.headers);
					this.body = input.body;
					this.mode = input.mode;
					this.credentials = input.credentials;
					this.cache = input.cache;
					this.redirect = input.redirect;
					this.referrer = input.referrer;
					this.referrerPolicy = input.referrerPolicy;
					this.integrity = input.integrity;
					this.keepalive = input.keepalive;
					this.signal = input.signal;
					this.duplex = input.duplex;
					this.destination = input.destination;
					return;
				}
				this.method = input.method;
				this.headers = new vmGlobalThis.Headers(input.headers);
				this.body = input.body;
				this.mode = input.mode;
				this.credentials = input.credentials;
				this.cache = input.cache;
				this.redirect = input.redirect;
				this.referrer = input.referrer;
				this.referrerPolicy = input.referrerPolicy;
				this.integrity = input.integrity;
				this.keepalive = input.keepalive;
				this.signal = input.signal;
				this.duplex = input.duplex;
				this.destination = input.destination;
			}
			if (init?.method) this.method = init.method.toUpperCase();
			else if (typeof this.method !== "string") this.method = "GET";
			if (init?.headers) this.headers = new vmGlobalThis.Headers(init.headers);
			else if (typeof input === "string" || input instanceof vmGlobalThis.URL) this.headers = new vmGlobalThis.Headers();
			if (init?.mode !== void 0) this.mode = init.mode;
			else if (typeof this.mode !== "string") this.mode = "cors";
			if (init?.credentials !== void 0) this.credentials = init.credentials;
			else if (typeof this.credentials !== "string") this.credentials = "same-origin";
			if (init?.cache !== void 0) this.cache = init.cache;
			else if (typeof this.cache !== "string") this.cache = "default";
			if (init?.redirect !== void 0) this.redirect = init.redirect;
			else if (typeof this.redirect !== "string") this.redirect = "follow";
			if (init?.referrer !== void 0) this.referrer = init.referrer;
			else if (typeof this.referrer !== "string") this.referrer = "about:client";
			if (init?.referrerPolicy !== void 0) this.referrerPolicy = init.referrerPolicy;
			else if (typeof this.referrerPolicy !== "string") this.referrerPolicy = "";
			if (init?.integrity !== void 0) this.integrity = init.integrity;
			else if (typeof this.integrity !== "string") this.integrity = "";
			if (init?.keepalive !== void 0) this.keepalive = init.keepalive;
			else if (typeof this.keepalive !== "boolean") this.keepalive = false;
			if (init?.signal !== void 0) this.signal = init.signal;
			else if (!this.signal) this.signal = { aborted: false };
			if (!this.duplex) this.duplex = "half";
			if (!this.destination) this.destination = "document";
			const body = init?.body;
			if (body !== null && body !== void 0 && (this.method === "GET" || this.method === "HEAD")) throw new TypeError(`Request with GET/HEAD method cannot have body.`);
			if (body !== null && body !== void 0) this.body = Object.create(vmGlobalThis.ReadableStream.prototype, { [BODY_INIT_SYMBOL]: {
				value: body,
				writable: false
			} });
			else this.body = null;
		}
		clone() {
			ENOTSUP();
		}
		get bodyUsed() {
			return false;
		}
		blob;
		formData;
		arrayBuffer;
		json;
		text;
		async bytes() {
			return new Uint8Array(await this.arrayBuffer());
		}
	}
	vmGlobalThis.Request = Request;
	Object.defineProperties(Request.prototype, {
		arrayBuffer: {
			value: useStep("__builtin_response_array_buffer"),
			writable: true,
			configurable: true
		},
		json: {
			value: useStep("__builtin_response_json"),
			writable: true,
			configurable: true
		},
		text: {
			value: useStep("__builtin_response_text"),
			writable: true,
			configurable: true
		}
	});
	class Response {
		type;
		url;
		status;
		statusText;
		body;
		headers;
		redirected;
		constructor(body, init) {
			this.status = init?.status ?? 200;
			this.statusText = init?.statusText ?? "";
			this.headers = new vmGlobalThis.Headers(init?.headers);
			this.type = "default";
			this.url = "";
			this.redirected = false;
			if (body !== null && body !== void 0 && (this.status === 204 || this.status === 205 || this.status === 304)) throw new TypeError(`Response constructor: Invalid response status code ${this.status}`);
			if (body !== null && body !== void 0) this.body = Object.create(vmGlobalThis.ReadableStream.prototype, { [BODY_INIT_SYMBOL]: {
				value: body,
				writable: false
			} });
			else this.body = null;
		}
		clone;
		blob;
		formData;
		get ok() {
			return this.status >= 200 && this.status < 300;
		}
		get bodyUsed() {
			return false;
		}
		arrayBuffer;
		json;
		text;
		async bytes() {
			return new Uint8Array(await this.arrayBuffer());
		}
		static json(data, init) {
			const body = JSON.stringify(data);
			const headers = new vmGlobalThis.Headers(init?.headers);
			if (!headers.has("content-type")) headers.set("content-type", "application/json");
			return new Response(body, {
				...init,
				headers
			});
		}
		static error() {
			ENOTSUP();
		}
		static redirect(url, status = 302) {
			if (![
				301,
				302,
				303,
				307,
				308
			].includes(status)) throw new RangeError(`Invalid redirect status code: ${status}. Must be one of: 301, 302, 303, 307, 308`);
			const headers = new vmGlobalThis.Headers();
			headers.set("Location", String(url));
			const response = Object.create(Response.prototype);
			response.status = status;
			response.statusText = "";
			response.headers = headers;
			response.body = null;
			response.type = "default";
			response.url = "";
			response.redirected = false;
			return response;
		}
	}
	vmGlobalThis.Response = Response;
	Object.defineProperties(Response.prototype, {
		arrayBuffer: {
			value: useStep("__builtin_response_array_buffer"),
			writable: true,
			configurable: true
		},
		json: {
			value: useStep("__builtin_response_json"),
			writable: true,
			configurable: true
		},
		text: {
			value: useStep("__builtin_response_text"),
			writable: true,
			configurable: true
		}
	});
	const readStreamHandleBytes = async (stream, seen = /* @__PURE__ */ new Set()) => {
		if (seen.has(stream)) ENOTSUP();
		seen.add(stream);
		if (BODY_INIT_SYMBOL in stream) {
			const bodyInit = stream[BODY_INIT_SYMBOL];
			if (typeof bodyInit === "string") return new vmGlobalThis.Uint8Array(new vmGlobalThis.TextEncoder().encode(bodyInit));
			if (bodyInit instanceof vmGlobalThis.URLSearchParams) return new vmGlobalThis.Uint8Array(new vmGlobalThis.TextEncoder().encode(String(bodyInit)));
			if (types.isArrayBuffer(bodyInit)) return new vmGlobalThis.Uint8Array(bodyInit.slice(0));
			if (ArrayBuffer.isView(bodyInit)) return new vmGlobalThis.Uint8Array(bodyInit.buffer.slice(bodyInit.byteOffset, bodyInit.byteOffset + bodyInit.byteLength));
			if (bodyInit !== null && typeof bodyInit === "object" && bodyInit instanceof ReadableStream) return readStreamHandleBytes(bodyInit, seen);
			ENOTSUP();
		}
		const response = Object.create(Response.prototype);
		response.status = 200;
		response.statusText = "";
		response.headers = new vmGlobalThis.Headers();
		response.body = stream;
		response.type = "default";
		response.url = "";
		response.redirected = false;
		const buffer = await response.arrayBuffer();
		return new vmGlobalThis.Uint8Array(buffer);
	};
	async function* iterateStreamHandle(reader) {
		while (true) {
			const { done, value } = await reader.read();
			if (done) return;
			yield value;
		}
	}
	class ReadableStream {
		constructor() {
			ENOTSUP();
		}
		get locked() {
			return false;
		}
		async cancel() {}
		getReader(options) {
			if (options?.mode !== void 0) ENOTSUP();
			let bytes;
			let claimed = false;
			let released = false;
			let resolveClosed;
			let rejectClosed;
			const closed = new vmGlobalThis.Promise((resolve, reject) => {
				resolveClosed = resolve;
				rejectClosed = reject;
			});
			closed.catch(() => {});
			return {
				closed,
				read: async () => {
					if (released) throw new vmGlobalThis.TypeError("This reader has been released and can no longer be read from.");
					if (!claimed) {
						claimed = true;
						bytes ??= readStreamHandleBytes(this);
						let value;
						try {
							value = await bytes;
						} catch (error) {
							rejectClosed(error);
							throw error;
						}
						resolveClosed();
						if (value.byteLength > 0) return {
							done: false,
							value
						};
						return {
							done: true,
							value: void 0
						};
					}
					if (bytes) await bytes;
					return {
						done: true,
						value: void 0
					};
				},
				cancel: async () => {
					claimed = true;
					resolveClosed();
				},
				releaseLock: () => {
					released = true;
				}
			};
		}
		pipeThrough() {
			ENOTSUP();
		}
		pipeTo() {
			ENOTSUP();
		}
		tee() {
			ENOTSUP();
		}
		values() {
			return iterateStreamHandle(this.getReader());
		}
		static from() {
			ENOTSUP();
		}
		[Symbol.asyncIterator]() {
			return this.values();
		}
	}
	vmGlobalThis.ReadableStream = ReadableStream;
	class WritableStream {
		constructor() {
			ENOTSUP();
		}
		get locked() {
			return false;
		}
		abort() {
			ENOTSUP();
		}
		close() {
			ENOTSUP();
		}
		getWriter() {
			ENOTSUP();
		}
	}
	vmGlobalThis.WritableStream = WritableStream;
	class TransformStream {
		readable;
		writable;
		constructor() {
			ENOTSUP();
		}
	}
	vmGlobalThis.TransformStream = TransformStream;
	vmGlobalThis.console = globalThis.console;
	const SYMBOL_FOR_REQ_CONTEXT = Symbol.for("@vercel/request-context");
	vmGlobalThis[SYMBOL_FOR_REQ_CONTEXT] = globalThis[SYMBOL_FOR_REQ_CONTEXT];
	endVmTrace();
	const { bundleScript, workflowLookupScript } = compiledWorkflowScripts ?? await compileWorkflowBundle(workflowCode, workflowRun.workflowName);
	const workflowFn = await trace("workflow.bundle.evaluate", async () => {
		bundleScript.runInContext(context);
		return workflowLookupScript.runInContext(context);
	});
	if (typeof workflowFn !== "function") throw new WorkflowNotRegisteredError(workflowRun.workflowName);
	let args = [];
	workflowContext.promiseQueue = workflowContext.promiseQueue.then(async () => {
		args = await trace("workflow.input.hydrate", async () => {
			const prepared = await replayPayloadCache.prepareWorkflowInput(workflowRun);
			return hydrateWorkflowArguments(workflowRun.input, workflowRun.runId, encryptionKey, vmGlobalThis, {}, prepared);
		});
	});
	await workflowContext.promiseQueue;
	const failWorkflow = async (error) => {
		if (WorkflowSuspension.is(error) || ReplayDivergenceError.is(error)) {
			if (state.type === "running") state = { type: "replay" };
			throw error;
		}
		state = { type: "completed" };
		await drainPendingQueueItems(workflowRun.runId, workflowContext.invocationsQueue, vmGlobalThis, workflowRun, "failed", drainPendingQueue);
		throw error;
	};
	const waitForExecution = async (workflowBody, interruption) => {
		let result;
		try {
			result = await Promise.race([workflowBody, interruption.promise]);
		} catch (error) {
			if (state.type === "suspended" && error === state.suspension) return {
				type: "suspended",
				suspension: state.suspension,
				session,
				parked: eventsConsumer.parkedSummary
			};
			return failWorkflow(error);
		}
		state = { type: "completed" };
		const stranded = eventsConsumer.strandedEvent;
		if (stranded) return failWorkflow(new ReplayDivergenceError(`Replay finished without consuming event: eventType=${stranded.eventType}, correlationId=${stranded.correlationId}, eventId=${stranded.eventId}. ${describeDivergenceContext(stranded, workflowContext.invocationsQueue, eventsConsumer)}`, { eventId: stranded.eventId }));
		try {
			const output = await dehydrateWorkflowReturnValue(result, workflowRun.runId, encryptionKey, vmGlobalThis, false, (workflowRun.specVersion ?? 0) >= 5);
			await drainPendingQueueItems(workflowRun.runId, workflowContext.invocationsQueue, vmGlobalThis, workflowRun, "completed", drainPendingQueue);
			return {
				type: "completed",
				output,
				resultType: typeof result
			};
		} catch (error) {
			return failWorkflow(error);
		}
	};
	const workflowTraceContext = await createRefreshableTraceContext();
	const replayTrace = await startTraceSpan("workflow.replay.execute");
	const workflowBody = workflowTraceContext.run(async () => workflowFn(...args));
	/** Ids consumed ahead of their write, mapped to the ids they committed at. */
	const aliases = /* @__PURE__ */ new Map();
	/** Events admitted below events consumed before them (see the rebase). */
	const admittedBelow = /* @__PURE__ */ new Set();
	const committedId = (eventId) => {
		let id = eventId;
		for (let hops = 0; hops < 16 && aliases.has(id); hops++) id = aliases.get(id);
		return id;
	};
	/**
	* The events of `nextEvents` this session has not consumed, when the rest
	* of it is what the session consumed under the rebase: every consumed
	* event present at its committed id, in the order consumed (apart from the
	* ones admitted below), and every new event below the last of them one the
	* rebase admits. `undefined` when not, or when nothing is new.
	*/
	const rebasedExtension = (nextEvents, rebase) => {
		const indexById = /* @__PURE__ */ new Map();
		for (const [index, event] of nextEvents.entries()) indexById.set(event.eventId, index);
		const consumedIds = /* @__PURE__ */ new Set();
		let last = -1;
		for (const event of eventsConsumer.events) {
			const id = committedId(event.eventId);
			const index = indexById.get(id);
			if (index === void 0) return void 0;
			consumedIds.add(id);
			if (admittedBelow.has(id)) continue;
			if (index < last) return void 0;
			last = index;
		}
		const fresh = [];
		for (const [index, event] of nextEvents.entries()) {
			if (consumedIds.has(event.eventId)) continue;
			if (index < last) {
				if (!rebase?.admitBelow(event)) return void 0;
				admittedBelow.add(event.eventId);
			}
			fresh.push(event);
		}
		return fresh.length > 0 ? fresh : void 0;
	};
	const session = {
		workflowRun,
		argumentCount: args.length,
		async resume(nextEvents, rebase) {
			switch (state.type) {
				case "suspended": {
					if (rebase || aliases.size > 0 || admittedBelow.size > 0) {
						for (const [from, to] of rebase?.aliases ?? []) aliases.set(from, to);
						const fresh = rebasedExtension(nextEvents, rebase);
						if (!fresh) {
							state = { type: "replay" };
							return { type: "replay" };
						}
						const interruption = withResolvers();
						state = {
							type: "running",
							interruption
						};
						workflowContext.suspensionGeneration++;
						workflowTraceContext.refresh();
						eventsConsumer.append(fresh);
						return waitForExecution(workflowBody, interruption);
					}
					const knownEvents = eventsConsumer.events;
					if (!(nextEvents.length > knownEvents.length && knownEvents.every((event, index) => event.eventId === nextEvents[index].eventId))) {
						state = { type: "replay" };
						return { type: "replay" };
					}
					const interruption = withResolvers();
					state = {
						type: "running",
						interruption
					};
					workflowContext.suspensionGeneration++;
					workflowTraceContext.refresh();
					eventsConsumer.append(nextEvents.slice(knownEvents.length));
					return waitForExecution(workflowBody, interruption);
				}
				case "replay": return { type: "replay" };
				case "completed":
				case "running": throw new WorkflowRuntimeError(`Cannot resume ${state.type} workflow "${workflowRun.runId}"`);
			}
		}
	};
	const execution = waitForExecution(workflowBody, initialInterruption);
	execution.then(replayTrace.end, replayTrace.fail);
	return {
		session,
		execution
	};
}
// ../../node_modules/@workflow/core/dist/runtime/delivery.js
/**
* One orchestrator delivery, as both orchestrators see it: what the shared
* entrypoint (`../runtime.ts`) hands to the orchestrator for the run's spec
* version, and the helpers both use.
*
* - Spec 8 and below (`./spec8/`): several orchestrator invocations of a run
*   may write at once; steps keep entities and the World's precondition guard
*   keeps their writes consistent.
* - Spec 9 (`./spec9/`): one writer per run, enforced by the World's in-band
*   fence; steps are folded from the log.
*
* A run keeps the orchestrator of the spec version it was created with.
*/
var import_ms = /* @__PURE__ */ __toESM(require_ms(), 1);
/**
* Whether this delivery reached the orchestrator of another spec than its
* run's, by the run row the orchestrator loaded, and if so hands it on.
*
* Routing trusts a message's `runSpecVersion` hint (see `resolveRunSpec`),
* so a wrong hint can deliver a run's message to the other orchestrator. The
* row is authoritative: this sends the message again with the run's version
* as its hint, which the next delivery routes to the right orchestrator. The
* caller acknowledges its message without writing anything else.
*
* A first delivery (`runInput`) is never handed on: its version is the one
* `start()` stamped the run with. Nor is a delivery whose run row records no
* version.
*/
async function handOffToRunOrchestrator(params) {
	const { world, message, metadata, run, singleOrchestrator } = params;
	if (message.runInput || typeof run.specVersion !== "number") return false;
	const runSpecVersion = run.specVersion;
	if (runSpecVersion >= 9 === singleOrchestrator) return false;
	runtimeLogger.warn("Delivery reached the orchestrator of another spec version than its run's; handing it on", {
		workflowRunId: run.runId,
		runSpecVersion,
		messageRunSpecVersion: message.runSpecVersion
	});
	await queueMessage(world, metadata.queueName, {
		...message,
		runSpecVersion
	}, {
		deploymentId: run.deploymentId,
		specVersion: runSpecVersion
	});
	return true;
}
/**
* The complete retained-VM policy for a suspension boundary.
*
* Every suspension producer uses the suspension-generation guard when
* signaling. Otherwise a signal scheduled at boundary N could suspend the VM
* after it has already resumed into boundary N+1. The strictly ordered event
* log determines which branch resolution wins. A step or attribute write is
* required to drive the next inline iteration; hook- or wait-only suspensions
* park normally.
*
* Retaining across an open hook or wait also permits an out-of-band cold replay
* to race this invocation. That is safe only because each loaded log is a
* monotone, hole-free prefix; replaying a longer prefix preserves all earlier
* correlation-ID draws; and `step_started` atomically chooses one owner. The
* generation guard keeps losing same-boundary suspension signals stale, while
* a stale-snapshot/412 restart discards the retained session and replays from
* the authoritative log. A World that exposes a non-prefix view would violate
* this policy's precondition and could bind one ordinal to two logical branches
* before the step-ownership claim has a chance to arbitrate them.
*
* A hook-write continuation is the one boundary retained without a step or
* attribute driver. The suspension committed the event a hook's own awaiter is
* parked on — the `hook_created` a `hook.getConflict()` waits for, or the
* `hook_conflict` a create whose token was already claimed committed instead —
* and the caller advances the workflow over that event by resuming the session
* in this process rather than re-invoking (see `continueOverHookWrite` in the
* replay loop), so the runtime itself drives the next iteration. One arm for
* both outcomes because it is one boundary: same write, same event slot, same
* continuation. Steps in the same suspension ride along deferred rather than
* queued: an awaiter holds `lazyInlineSteps` back for the pass the
* continuation drives, and the conflict branch returns before any inline
* execution, so a step body is never ordered ahead of a continuation this
* invocation is still going to take. (A continuation it has already taken and
* been refused for — the repeat guard — does let the batch run first; there is
* nothing left for the ordering to protect by then.) The hook this suspension
* just created is an open hook by
* definition, and is no more a hazard than any other open hook here: a
* `hook_received` landing out of band is absent from the log the resume reads
* exactly as it is absent from a fetch that returned a moment before it — a
* prefix, never a hole, corrected on the next write.
*
* Quiescence assumes workflow code stays inside the sandbox's determinism
* contract. Escaping to the host realm (for example, recovering a host
* `Function` constructor to schedule real timers) already makes ordinary cold
* replay nondeterministic and is not defended here.
*
*/
function getRetentionDecision({ suspension, serializationBlockerCount, hookContinuation = false, invocationContinuation = false }) {
	if (!isVmRetentionEnabled()) return {
		retain: false,
		reason: "disabled"
	};
	if (serializationBlockerCount > 0) return {
		retain: false,
		reason: "serialization_executed_workflow_code"
	};
	if (hookContinuation) return { retain: true };
	if (!invocationContinuation && suspension.stepCount === 0 && suspension.attributeCount === 0) return {
		retain: false,
		reason: "no_replay_driver"
	};
	return { retain: true };
}
/** Keep retention diagnostics useful without emitting unbounded guest data. */
function serializationBlockerLogMetadata(blockers, count) {
	return {
		serializationBlockerCount: count,
		serializationBlockers: blockers.map(({ source, correlationId, kind, detail }) => ({
			source,
			correlationId,
			kind,
			detail: detail && detail.length > 160 ? `${detail.slice(0, 160)}…` : detail
		})),
		serializationBlockersTruncated: count > blockers.length
	};
}
function clampMaxEvents(serverValue) {
	const override = getMaxEventsOverride();
	if (override === void 0) return serverValue;
	return serverValue === void 0 ? override : Math.min(serverValue, override);
}
function findRecordedTerminalRunEvent(events, runId) {
	return events.find((e) => e.runId === runId && (e.eventType === "run_completed" || e.eventType === "run_failed" || e.eventType === "run_cancelled"));
}
function hasRecordedTerminalRunEvent(events, runId) {
	const terminalRunEvent = findRecordedTerminalRunEvent(events, runId);
	if (!terminalRunEvent) return false;
	runtimeLogger.debug("Run reached terminal event, exiting", {
		workflowRunId: runId,
		eventType: terminalRunEvent.eventType,
		eventId: terminalRunEvent.eventId
	});
	return true;
}
/**
* Maximum inline-execution duration for a single handler invocation.
*
* Order of precedence:
* 1. `WORKFLOW_V2_TIMEOUT_MS` env var
* 2. Tiered budget derived from `world.getRuntimeDeadline()`
* 3. Default of 2 minutes
*/
async function getMaxInlineDurationMs(world, invocationStartTime) {
	const rawEnvOverride = process.env.WORKFLOW_V2_TIMEOUT_MS;
	if (rawEnvOverride !== void 0 && rawEnvOverride !== "") {
		const parsed = Number(rawEnvOverride);
		if (Number.isFinite(parsed) && parsed > 0) return parsed;
	}
	const runtimeDeadline = await world.getRuntimeDeadline?.();
	if (runtimeDeadline !== void 0) {
		const deadlineMs = runtimeDeadline.getTime();
		if (!Number.isNaN(deadlineMs)) {
			const maxDurationMs = Math.floor(deadlineMs - invocationStartTime);
			if (maxDurationMs >= (0, import_ms.default)("25m")) return (0, import_ms.default)("10m");
			if (maxDurationMs >= (0, import_ms.default)("10m")) return (0, import_ms.default)("5m");
		}
	}
	return (0, import_ms.default)("2m");
}
function getWorkflowSetupErrorCode(err) {
	if (WorkflowRuntimeError.is(err)) return RUN_ERROR_CODES.RUNTIME_ERROR;
	if (isWorldContractError(err)) return RUN_ERROR_CODES.WORLD_CONTRACT_ERROR;
	return null;
}
async function recordFatalRunError({ world, workflowRun, runId, workflowName, requestId, err, errorCode, logMessage }) {
	runtimeLogger.error(logMessage, {
		workflowRunId: runId,
		errorCode,
		error: err instanceof Error ? err.message : String(err)
	});
	let encryptionKey;
	let dehydratedError;
	try {
		encryptionKey = await memoizeEncryptionKey(world, workflowRun ?? runId)();
		dehydratedError = await dehydrateRunError(err, runId, encryptionKey, globalThis, (workflowRun?.specVersion ?? 0) >= 5);
		await world.events.create(runId, {
			eventType: "run_failed",
			specVersion: specVersionForRunWrite(workflowRun?.specVersion),
			eventData: {
				error: dehydratedError,
				errorCode
			}
		}, {
			requestId,
			inBand: false
		});
	} catch (failErr) {
		if (EntityConflictError.is(failErr) || RunExpiredError.is(failErr)) return;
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
	dispatchRunFailedHooks(runId, workflowName, dehydratedError, encryptionKey, errorCode);
}
/**
* Pick the workflow code this run replays.
*
* For a static run this is the deployment's bundle, returned unchanged after
* one plaintext property read. The dynamic branch exists for runs started from
* source: their workflow function was never in the bundle, so the code came
* with the run, and replaying it means evaluating that exact code rather than
* whatever the deployment now contains.
*
* Stored code is only executed when all of these hold, and each failure is a
* `WorkflowRuntimeError` so the caller fails the run instead of redelivering a
* message whose verdict cannot change:
*
* - this deployment has opted in to dynamic workflows;
* - the run's `workflowName` is the id its `dynamicWorkflow` marker derives
*   (a marker on a static workflow's run does not redirect it to stored code);
* - the code exists and hydrates, which requires the `encr` envelope whenever
*   the run has key material or was started with encryption.
*
* Two sources for the code, in order of what the invocation already holds:
*
* 1. On the run snapshot. The normal case: `run_created` and the queue
*    message both carry the bytes, so a read is already unnecessary by the
*    time replay begins.
* 2. Read back from the run. Needed when the definition was too large to
*    send inline and lives behind a ref, or the snapshot was read with
*    `resolveData: 'none'`, which omits the code. The run has to exist first,
*    hence the barrier.
*
* World and key-lookup errors propagate unchanged, so transient failures are
* still redelivered.
*
* @param getEncryptionKey - Resolved only on the dynamic branch. The key is
*   lazy for a reason: some deliveries never need it, and forcing it here
*   would put a key fetch on every static run's critical path.
* @param awaitRunReady - Orders the fallback read after the write that
*   creates the run; a no-op once the run is durable.
*/
async function resolveWorkflowCodeForRun(staticWorkflowCode, workflowRun, getEncryptionKey, world, awaitRunReady) {
	const dynamicWorkflow = readDynamicWorkflowMetadata(workflowRun.executionContext);
	if (!dynamicWorkflow) return { code: staticWorkflowCode };
	const runLabel = `Workflow run "${workflowRun.runId}" is a dynamic workflow run (source ${dynamicWorkflow.sourceHash.slice(0, 12)})`;
	if (!isDynamicWorkflowsEnabled()) throw new WorkflowRuntimeError(`${runLabel}, but this deployment has not enabled dynamic workflows, so its stored code was not executed. Set WORKFLOW_EXPERIMENTAL_DYNAMIC_WORKFLOWS=1 on the deployment to enable them.`);
	const expectedWorkflowName = dynamicWorkflowName(dynamicWorkflow);
	if (workflowRun.workflowName !== expectedWorkflowName) throw new WorkflowRuntimeError(`${runLabel}, but its workflow name ${JSON.stringify(workflowRun.workflowName)} does not match the dynamic id ${JSON.stringify(expectedWorkflowName)} its marker derives, so its stored code was not executed.`);
	let stored = workflowRun.dynamicWorkflowCode;
	if (stored === void 0) {
		await awaitRunReady();
		stored = (await world.runs.get(workflowRun.runId, { resolveData: "all" })).dynamicWorkflowCode;
	}
	if (stored === void 0) throw new WorkflowRuntimeError(`${runLabel}, but its stored workflow code is missing, so it cannot be replayed. This means the code was never persisted or its storage has expired.`);
	const encryptionKey = await getEncryptionKey();
	const features = workflowRun.executionContext?.features;
	try {
		return {
			code: await hydrateDynamicWorkflowCode(stored, encryptionKey, { encryptionRequired: features?.encryption === true }),
			dynamicWorkflow
		};
	} catch (cause) {
		throw new WorkflowRuntimeError(`${runLabel}, but its stored workflow code could not be decoded, so it was not executed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
	}
}
// ../../node_modules/@workflow/core/dist/runtime/deployment-guard.js
/** Cap on the re-route backoff, in seconds. */
const MAX_REROUTE_DELAY_SECONDS = 8;
/** The common case, allocation-free. */
const CONTINUE = { outcome: "continue" };
/**
* Builds a stopping result. `attempts` is the re-route count *including* this
* invocation's own attempt, so the span attribute reads as "attempts so far".
*/
function result(outcome, pinnedDeploymentId, attempts) {
	return {
		outcome,
		spanAttributes: {
			...WorkflowRunPinnedDeploymentId(pinnedDeploymentId),
			...WorkflowDeploymentMismatchRetryCount(attempts),
			...WorkflowDeploymentMismatchRecovered(outcome === "rerouted")
		}
	};
}
/**
* Guards deployment affinity: a run may only execute on the deployment it is
* pinned to.
*
* A run's `deploymentId` is fixed when it starts: the deployment that called
* `start()`, or whatever `start({ deploymentId })` resolved to (an explicit id
* or `'latest'`). No replay or step execution may happen anywhere else:
* the bundles here may not match the run's persisted history, and any step
* dispatched from here derives the per-run encryption key from the wrong
* deployment's master key, which surfaces as a `RuntimeDecryptionError` the
* queue retry callback swallows into a blank "exceeded max retries".
*
* A misrouted delivery is not treated as permanent. Rather than failing
* immediately, re-enqueue the message *explicitly targeted* at the run's own
* deployment; that send is strictly better-addressed than the one that
* misrouted, which inherited the producing deployment's ambient id. Fail only
* once the budget (`WORKFLOW_DEPLOYMENT_MISMATCH_MAX_RETRIES`, default 3) is
* spent, mirroring how a replay divergence gets bounded recovery replays before
* being recorded as a corrupted event log.
*
* Callers must pass a run entity they already have in hand (every call site
* loads the run for other reasons), so the guard costs no extra round trip.
* (`world.getDeploymentId()` reads the ambient deployment id, e.g.
* `VERCEL_DEPLOYMENT_ID`, and does not call the backend either.)
*
* The failure is recorded **without resolving the run's encryption key**: the
* key is fetched from the pinned deployment's API, often unavailable once that
* deployment is past its retention window, so depending on it would throw here
* instead of recording the failure. The payload is written unencrypted (it
* holds only deployment ids, nothing sensitive), and the plaintext `errorCode`
* is the signal observability and the UI key off.
*/
async function guardDeploymentAffinity({ world, run, workflowName, requestId, retryCount = 0, reenqueue, isDeploymentUnavailableError, beforeStop, writeEvent }) {
	if (world.capabilities?.deploymentAffinity !== true) return CONTINUE;
	const currentDeploymentId = await world.getDeploymentId();
	if (run.deploymentId === currentDeploymentId) return CONTINUE;
	await beforeStop?.();
	const maxRetries = getDeploymentMismatchMaxRetries();
	const logContext = {
		workflowRunId: run.runId,
		pinnedDeploymentId: run.deploymentId,
		actualDeploymentId: currentDeploymentId,
		retryCount,
		maxRetries
	};
	/**
	* Records the terminal `run_failed`. Mirrors `recordFatalRunError`: it
	* records and returns rather than throwing, so the caller acks the message
	* instead of letting the queue redeliver a run that is now terminal.
	*/
	const failRun = async (recoveryAttempts, cause) => {
		const error = new WorkflowDeploymentMismatchError(run.runId, run.deploymentId, currentDeploymentId, {
			recoveryAttempts,
			cause
		});
		let dehydratedError;
		try {
			dehydratedError = await dehydrateRunError(error, run.runId, void 0, void 0, (run.specVersion ?? 0) >= 5);
			const runFailed = {
				eventType: "run_failed",
				specVersion: specVersionForRunWrite(run.specVersion),
				eventData: {
					error: dehydratedError,
					errorCode: RUN_ERROR_CODES.DEPLOYMENT_MISMATCH
				}
			};
			await (writeEvent ? writeEvent(runFailed, { requestId }) : world.events.create(run.runId, runFailed, {
				requestId,
				inBand: false
			}));
		} catch (failError) {
			if (!EntityConflictError.is(failError) && !RunExpiredError.is(failError)) throw failError;
			return result("failed", run.deploymentId, recoveryAttempts);
		}
		dispatchRunFailedHooks(run.runId, workflowName, dehydratedError, void 0, RUN_ERROR_CODES.DEPLOYMENT_MISMATCH);
		return result("failed", run.deploymentId, recoveryAttempts);
	};
	if (reenqueue && retryCount < maxRetries) {
		const attempt = retryCount + 1;
		const delaySeconds = Math.min(2 ** retryCount, MAX_REROUTE_DELAY_SECONDS);
		try {
			await reenqueue({
				deploymentId: run.deploymentId,
				specVersion: run.specVersion,
				deploymentMismatchRetryCount: attempt,
				delaySeconds
			});
			runtimeLogger.warn("Workflow run received by a deployment it is not pinned to; re-routing to its own deployment", {
				...logContext,
				attempt,
				delaySeconds
			});
			return result("rerouted", run.deploymentId, attempt);
		} catch (reenqueueError) {
			if (!isDeploymentUnavailableError?.(reenqueueError)) throw reenqueueError;
			runtimeLogger.error("Cannot re-route a misrouted workflow run to its own deployment; failing the run", {
				...logContext,
				attempt,
				errorMessage: reenqueueError instanceof Error ? reenqueueError.message : String(reenqueueError)
			});
			return failRun(0, reenqueueError);
		}
	}
	runtimeLogger.error(retryCount > 0 ? "Workflow run kept arriving at a deployment it is not pinned to after re-routing; failing the run" : "Workflow run received by a deployment it is not pinned to; failing the run", logContext);
	return failRun(retryCount);
}
// ../../node_modules/@workflow/core/dist/runtime/out-of-band-observation.js
function observeOutOfBandWriters(input) {
	let observedHookCount = 0;
	let unobservedHookCount = 0;
	let unknownHookCount = 0;
	let abortSignalHookCount = 0;
	let externalStepCount = 0;
	for (const item of input.items) {
		if (item.type === "step") {
			if (!input.selfExecutedStepIds.has(item.correlationId)) externalStepCount++;
			continue;
		}
		if (item.type !== "hook" || item.disposed) continue;
		if (item.isSystem) abortSignalHookCount++;
		else if (input.observedHookIds === void 0) unknownHookCount++;
		else if (input.observedHookIds.has(item.correlationId)) observedHookCount++;
		else unobservedHookCount++;
	}
	return {
		observedHookCount,
		unobservedHookCount,
		unknownHookCount,
		abortSignalHookCount,
		externalStepCount,
		waitDue: input.waitDue,
		inert: observedHookCount === 0 && unknownHookCount === 0 && abortSignalHookCount === 0 && externalStepCount === 0 && !input.waitDue
	};
}
// ../../node_modules/@workflow/core/dist/runtime/start-hook-delivery.js
/**
* Whether a delivery may take the turbo fast path for this `runInput`. The
* queued copy of a `start({ hook })` candidate may be refused by the
* `run_started` it writes, so nothing of its may run before that write
* returns: turbo, which backgrounds `run_started` and starts inline step
* bodies first, is off for it on every engine.
*/
function admitsTurboStart(runInput) {
	return runInput?.startHook === void 0;
}
/**
* The queued copy of a `start({ hook })` candidate the World refused: another
* run owns the token (`HookConflictError`), or the World will never admit the
* request (`START_HOOK_ADMISSION_REJECTED`). Nothing of the candidate ran and
* it never becomes a run, so the delivery acknowledges. Returns whether it
* did; every other error, including the rest of `WorkflowWorldError`, is left
* to the caller's ordinary handling. A refusal is recorded on the invocation
* span, which otherwise ends OK and says nothing about it.
*/
function ackRefusedStartHookCandidate(err, runInput, runId, span) {
	if (runInput?.startHook === void 0) return false;
	if (HookConflictError.is(err)) {
		span?.setAttributes({
			...queuedCopyAttributes("rejected"),
			...err.conflictingRunId ? WorkflowStartHookConflictingRunId(err.conflictingRunId) : {}
		});
		runtimeLogger.info("Start Hook candidate refused: another run owns the token, skipping", {
			workflowRunId: runId,
			conflictingRunId: err.conflictingRunId
		});
		return true;
	}
	if (WorkflowWorldError.is(err) && err.code === "START_HOOK_ADMISSION_REJECTED") {
		span?.setAttributes({
			...queuedCopyAttributes("failed"),
			...WorkflowStartHookErrorCode("START_HOOK_ADMISSION_REJECTED"),
			...err.reason ? WorkflowStartHookRejectionReason(err.reason) : {}
		});
		(err.reason === "disabled" ? runtimeLogger.warn : runtimeLogger.error)("Start Hook candidate permanently rejected by the World, skipping", {
			workflowRunId: runId,
			...err.reason ? { reason: err.reason } : {},
			error: err.message
		});
		return true;
	}
	return false;
}
/**
* The queued copy of a `start({ hook })` candidate whose `run_started` the
* World accepted, on the invocation span: the candidate owns the token,
* whether this write admitted it or replayed the admission its `run_created`
* won.
*
* Acceptance means the run the World returned echoes the requested token in
* `run.startHook`, not merely that the write succeeded: a World that ignores
* `startHook` (a backend that predates it) creates an ordinary run, and
* running that run's code would make the start non-idempotent. That answer
* throws a World contract error before any workflow code runs, which fails
* the run.
*/
function recordAcceptedStartHookCandidate(runInput, run, span, trigger = "run_started") {
	if (runInput?.startHook === void 0) return;
	if (run.startHook?.token !== runInput.startHook.token) {
		span?.setAttributes({
			...queuedCopyAttributes("failed", trigger),
			...WorkflowStartHookErrorCode(RUN_ERROR_CODES.WORLD_CONTRACT_ERROR)
		});
		throw new WorkflowWorldError(`Workflow run "${run.runId}" was started, but the World did not confirm reserving its start Hook token, so the start would not be idempotent. Its code was not run.`, { code: RUN_ERROR_CODES.WORLD_CONTRACT_ERROR });
	}
	span?.setAttributes(queuedCopyAttributes("accepted", trigger));
}
function queuedCopyAttributes(outcome, trigger = "run_started") {
	return {
		...WorkflowStartHook(true),
		...WorkflowStartHookOutcome(outcome),
		...WorkflowStartHookTrigger(trigger)
	};
}
// ../../node_modules/@workflow/core/dist/runtime/hook-creation.js
/**
* Writes one hook's `hook_created`, for either orchestrator's suspension: the
* World answers a taken token with a `hook_conflict`, and a forced creation
* that took the token over wakes the run it was taken from.
*/
async function createHookEvent({ runId, hookEvent, queueItem, requestId, sinceCursor, createEvent, world, forceClaimVictimWakes }) {
	try {
		const result = await createEvent(hookEvent, {
			requestId,
			...sinceCursor === void 0 ? {} : { sinceCursor }
		});
		if (result.event?.eventType === "hook_conflict") return {
			hasHookConflict: true,
			hasAwaitedHookCreation: false
		};
		if (result.hook?.claimedFrom) {
			forceClaimVictimWakes?.add(result.hook.hookId);
			const outcome = await publishForceClaimVictimWake(world, runId, result.hook);
			runtimeLogger.info("Hook token force-claimed from another run", {
				workflowRunId: runId,
				hookId: queueItem.correlationId,
				victimRunId: result.hook.claimedFrom.runId,
				victimWake: outcome
			});
		}
		return {
			hasHookConflict: false,
			hasAwaitedHookCreation: queueItem.hasConflictAwaiter === true
		};
	} catch (err) {
		if (EntityConflictError.is(err)) {
			runtimeLogger.info("Hook already exists, continuing", {
				workflowRunId: runId,
				message: err.message
			});
			return {
				hasHookConflict: false,
				hasAwaitedHookCreation: queueItem.hasConflictAwaiter === true
			};
		}
		if (RunExpiredError.is(err)) {
			runtimeLogger.info("Workflow run already completed, skipping hook", {
				workflowRunId: runId,
				message: err.message
			});
			return {
				hasHookConflict: false,
				hasAwaitedHookCreation: false
			};
		}
		if (isWorldValidationFailure(err)) {
			const fatal = new FatalError(`createHook failed World validation: ${err instanceof Error ? err.message : String(err)}`);
			fatal.cause = err;
			throw fatal;
		}
		throw err;
	}
}
/**
* Whether an `events.create` rejection is deterministic World validation
* rather than a transient/storage error. Local Worlds
* (world-local, world-postgres) throw `AttributeValidationError` directly;
* remote Worlds surface the equivalent server-side rejection as a
* `WorkflowWorldError` with HTTP status 400. The name check covers
* `AttributeValidationError` instances from a different copy of
* `@workflow/world` than the one this package resolved.
*/
function isWorldValidationFailure(err) {
	if (err instanceof AttributeValidationError) return true;
	if (err instanceof Error && err.name === "AttributeValidationError") return true;
	return WorkflowWorldError.is(err) && err.status === 400;
}
// ../../node_modules/@workflow/core/dist/runtime/suspension-hooks.js
/**
* The hook half of a suspension, shared by both orchestrators'
* `handleSuspension` (`spec8/suspension-handler.ts`,
* `spec9/suspension-handler.ts`): hook creations, disposals and aborts, and the
* serialization of their payloads.
*/
/**
* Await every operation in a suspension phase before letting a failure
* escape, preferring a stale-snapshot (412) rejection when one occurred.
*
* `Promise.all` rejects as soon as one operation does and leaves its siblings
* in flight. That matters for a 412: the caller reacts by reloading the event
* log and restarting the replay, so a sibling create that lands after the
* rejection escaped commits an event whose correlation id came from the
* abandoned replay's seeded sequence (an event the fresh replay never
* produces), and it races the restart's reload while doing so. Settling first
* makes this phase's write set final before the caller acts on the failure.
* It mirrors the runtime's inline step claim, which settles the in-flight
* step executions before escalating a 412.
*
* A 412 is preferred over any other rejection in the same phase because it
* has a defined, cheap recovery (replay from a corrected log) while the
* others do not. A deterministic failure such as an attribute-validation
* `FatalError` recurs on the restart and fails the run then, at the cost of
* one extra replay.
*/
async function settlePhase(ops) {
	const reasons = (await Promise.allSettled(ops)).filter((r) => r.status === "rejected").map((r) => r.reason);
	if (reasons.length === 0) return;
	throw reasons.find((r) => PreconditionFailedError.is(r)) ?? reasons[0];
}
/**
* Starts a suspension's hook writes. They go out alongside the suspension's
* other writes: the caller settles `hookOp` with the rest.
*/
async function startSuspensionHookWrites({ suspension, world, run, runId, requestId, allHookItems, hooksNeedingCreation, eventLog, forceClaimVictimWakes, createGuarded, hookCreateEvent, eventSpecVersion, beforeWrites, terminalDrain }) {
	const hookItemsByToken = /* @__PURE__ */ new Map();
	for (const item of allHookItems) {
		if (item.hasCreatedEvent && !item.disposed) continue;
		const group = hookItemsByToken.get(item.token);
		if (group) group.push(item);
		else hookItemsByToken.set(item.token, [item]);
	}
	const rawKey = await world.getEncryptionKeyForRun?.(run);
	const encryptionKey = rawKey ? await importKey(rawKey) : void 0;
	const compression = (run.specVersion ?? 0) >= 5;
	const blockers = {
		count: 0,
		sample: []
	};
	async function dehydrateInput(value, context) {
		const stats = { executions: [] };
		try {
			return await dehydrateStepArguments(value, runId, encryptionKey, suspension.globalThis, false, compression, stats);
		} finally {
			blockers.count += stats.totalExecutions ?? stats.executions.length;
			blockers.sample.push(...stats.executions.slice(0, 5 - blockers.sample.length).map((execution) => ({
				...context,
				...execution
			})));
		}
	}
	async function disposeHook(queueItem) {
		const hookDisposedEvent = {
			eventType: "hook_disposed",
			specVersion: eventSpecVersion,
			correlationId: queueItem.correlationId,
			eventData: { token: queueItem.token }
		};
		try {
			await createGuarded(hookDisposedEvent, { requestId });
		} catch (err) {
			if (EntityConflictError.is(err)) runtimeLogger.info("Hook already disposed, skipping duplicate disposal", {
				workflowRunId: runId,
				correlationId: queueItem.correlationId,
				message: err.message
			});
			else if (RunExpiredError.is(err)) runtimeLogger.info("Workflow run already completed, skipping hook disposal", {
				workflowRunId: runId,
				correlationId: queueItem.correlationId,
				message: err.message
			});
			else if (HookNotFoundError.is(err)) runtimeLogger.info("Hook not found for disposal, continuing", {
				workflowRunId: runId,
				correlationId: queueItem.correlationId,
				message: err.message
			});
			else throw err;
		}
	}
	const hookConflictCorrelationIds = [];
	const awaitedHookCorrelationIds = [];
	const hookDeltaCursor = hooksNeedingCreation.length === 1 && typeof eventLog?.cursor === "string" ? eventLog.cursor : void 0;
	const processHookGroup = async (items) => {
		const lastCreationIndex = terminalDrain ? items.reduce((last, item, index) => item.hasCreatedEvent ? last : index, -1) : -1;
		for (const [index, queueItem] of items.entries()) {
			let creationConflicted = false;
			if (!queueItem.hasCreatedEvent) {
				const hookMetadata = typeof queueItem.metadata === "undefined" ? void 0 : await dehydrateInput(queueItem.metadata, {
					source: "hook_metadata",
					correlationId: queueItem.correlationId
				});
				const result = await createHookEvent({
					runId,
					hookEvent: {
						eventType: "hook_created",
						specVersion: eventSpecVersion,
						correlationId: queueItem.correlationId,
						eventData: {
							token: queueItem.token,
							tokenRetentionUntil: queueItem.tokenRetentionUntil,
							metadata: hookMetadata,
							isWebhook: queueItem.isWebhook ?? false,
							...queueItem.isSystem && { isSystem: true },
							...queueItem.force && { force: true }
						}
					},
					queueItem,
					requestId,
					sinceCursor: hookDeltaCursor,
					createEvent: hookCreateEvent?.(queueItem) ?? createGuarded,
					world,
					forceClaimVictimWakes
				});
				if (result.hasHookConflict) hookConflictCorrelationIds.push(queueItem.correlationId);
				if (result.hasAwaitedHookCreation) awaitedHookCorrelationIds.push(queueItem.correlationId);
				creationConflicted = result.hasHookConflict;
			}
			if (queueItem.disposed && !creationConflicted && (!terminalDrain || index < lastCreationIndex || queueItem.tokenRetentionUntil !== void 0)) await disposeHook(queueItem);
		}
	};
	const abortHook = async (queueItem) => {
		try {
			const abortPayload = await dehydrateInput({
				aborted: true,
				reason: queueItem.abortReason
			}, {
				source: "hook_abort",
				correlationId: queueItem.correlationId
			});
			await createGuarded({
				eventType: "hook_received",
				specVersion: eventSpecVersion,
				correlationId: queueItem.correlationId,
				eventData: {
					token: queueItem.token,
					payload: abortPayload
				}
			});
			try {
				const streamName = getAbortStreamIdFromToken(queueItem.token);
				await world.streams.write(runId, streamName, frameAbortStreamPayload(abortPayload));
				await world.streams.close(runId, streamName);
			} catch {
				runtimeLogger.debug("Failed to write abort stream packet, hook event will provide fallback", {
					workflowRunId: runId,
					correlationId: queueItem.correlationId
				});
			}
		} catch (err) {
			if (EntityConflictError.is(err) || RunExpiredError.is(err)) runtimeLogger.info("Workflow run already completed, skipping abort", {
				workflowRunId: runId,
				correlationId: queueItem.correlationId,
				message: err.message
			});
			else throw err;
		}
	};
	const hookGroups = [...hookItemsByToken.values()];
	const hooksNeedingAbort = allHookItems.filter((item) => item.abortRequested && !item.disposed);
	let hookGroupsWindow;
	return {
		encryptionKey,
		compression,
		dehydrateInput,
		blockers,
		hookConflictCorrelationIds,
		awaitedHookCorrelationIds,
		hookOp: hookGroups.length > 0 || hooksNeedingAbort.length > 0 ? (async () => {
			await beforeWrites?.();
			if (hookGroups.length > 0) {
				const window = { startMs: Date.now() };
				hookGroupsWindow = window;
				await settlePhase(hookGroups.map(processHookGroup));
				window.endMs = Date.now();
			}
			if (hooksNeedingAbort.length > 0) await settlePhase(hooksNeedingAbort.map(abortHook));
		})() : void 0,
		hookGroupsWindow: () => hookGroupsWindow
	};
}
export { ackRefusedStartHookCandidate, admitsTurboStart, clampMaxEvents, compileDynamicWorkflowBundle, compileWorkflowBundle, getMaxInlineDurationMs, getRetentionDecision, getWorkflowSetupErrorCode, guardDeploymentAffinity, handOffToRunOrchestrator, hasRecordedTerminalRunEvent, isWorldValidationFailure, observeOutOfBandWriters, recordAcceptedStartHookCandidate, recordFatalRunError, replayWorkflow, resolveWorkflowCodeForRun, resumeWorkflow, serializationBlockerLogMetadata, settlePhase, startSuspensionHookWrites };
