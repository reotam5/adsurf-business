import { createRequire as __wkfCreateRequire, createRequire } from "node:module";
if (typeof require === "undefined") globalThis.require = __wkfCreateRequire(import.meta.url);
import { __commonJSMin, __require } from "../../_runtime.mjs";
import { CorruptedEventLogError, ERROR_SLUGS, EntityConflictError, FatalError, HookConflictError, RUN_ERROR_CODES, RunExpiredError, SerializationError, WorkflowRunCancelledError, WorkflowRunFailedError, WorkflowRunNotCompletedError, WorkflowRunNotFoundError, WorkflowRuntimeError, WorkflowStartError, WorkflowWorldError, formatErrorMessageWithDetails, globalSingleton, parseDurationToDate } from "../@ai-sdk/workflow+[2...].mjs";
import { DeploymentId, ResumeProducerPrepMs, ResumeQueueDeliveryMs, ResumeReplayMs, ResumeSetupMs, ResumeSetupSource, ResumeStepClaimMs, ResumeStepDispatchMs, ResumeStepExecution, ResumeStepPrepareMs, ResumeStrategy, ResumeTotalMs, ResumeTrigger, WORKFLOW_DESERIALIZE, WORKFLOW_SERIALIZE, WorkflowArgumentsCount, WorkflowCapabilityProbeCached, WorkflowCapabilityProbeError, WorkflowCapabilityProbeLatencyMs, WorkflowDynamic, WorkflowDynamicCodeBytes, WorkflowDynamicCodeStorage, WorkflowDynamicSourceHash, WorkflowName, WorkflowOperation, WorkflowRunId, WorkflowRunSpecVersion, WorkflowRunSpecVersionSource, WorkflowRunStatus, WorkflowStartHook, WorkflowStartHookConfirmAttempts, WorkflowStartHookConflictingRunId, WorkflowStartHookEnqueueFailed, WorkflowStartHookErrorCode, WorkflowStartHookOutcome, WorkflowStartHookRejectionReason, WorkflowStartHookRetentionUntil, assertWorldSupportsInBandFence, assertWorldSupportsRuntimeProtocol, bytesToBase64, classifyRunError, contextStorage, createForwardedWritable, decode, decodeRunPublicKey, dehydrateDynamicWorkflowCode, dehydrateRunError, dehydrateStepArguments, dehydrateWorkflowArguments, deriveRunKeyPair, deriveRunPayloadKeys, getCompressionMode, getCurrentNodeVersion, getForwardedWritableEncryptionKey, getReplayTimeoutMaxRetries, getReplayTimeoutMs, getRunCapabilities, getRunReadableStream, getWorkflowQueueName, getWorkflowRunStreamId, getWorld, getWorldLazy, healthCheck, hydrateRunError, hydrateWorkflowReturnValue, importKey, isDynamicWorkflowsEnabled, isRetryableWorldError, memoizeEncryptionKey, runtimeLogger, safeWaitUntil, sealTo, serializeTraceCarrier, specVersionForRunWrite, tagForwardedWritableTarget, trace, waitedUntil, withResolvers, workflowDisplayName } from "../@ai-sdk/workflow+[3...].mjs";
import { decodeTime, envNumber, getRunQueueNamespace, isLegacySpecVersion, monotonicFactory, resolveQueueNamespace, ulid as ulid$1, workflowRunIdSchema } from "../ulid+workflow__world+zod.mjs";
import { NotInStepContextError, NotInWorkflowContextError, NotInWorkflowOrStepContextError, UnavailableInWorkflowContextError, normalizeAttributeChanges } from "../workflow__core.mjs";
import { TraceMap, originalPositionFor } from "../jridgewell__trace-mapping.mjs";
import { types } from "node:util";
import { pathToFileURL } from "node:url";
// ../../node_modules/@workflow/core/dist/types.js
function getErrorName(v) {
	if (types.isNativeError(v)) return v.name;
	return "Error";
}
function getErrorMessage(v) {
	return types.isNativeError(v) ? v.message : String(v);
}
function getErrorStack(v) {
	if (types.isNativeError(v)) return v.stack ?? "";
	return "";
}
/** Upper bound on the links {@link formatErrorCauseChain} renders. */
const MAX_CAUSE_LINKS = 4;
/** One `Name: message (CODE)` line for a link in a cause chain. */
function describeErrorLink(value) {
	if (typeof value !== "object" || value === null) return String(value);
	const { name, message, code } = value;
	const label = typeof name === "string" && name ? name : "Error";
	const text = typeof message === "string" && message ? `${label}: ${message}` : label;
	return typeof code === "string" && code && !text.includes(code) ? `${text} (${code})` : text;
}
/**
* Summarize the `cause` chain hanging off a thrown value, one link per line,
* outermost first. The value itself is skipped: whatever logs this already
* states it, in the message or in the stack header.
*
* `util.inspect` renders `[cause]` when Node prints an error, but the
* structured logs read `name` / `message` / `stack` and drop everything else
* — exactly the wrong half for errors that arrive pre-wrapped.
* `TypeError: fetch failed` is the canonical one: undici's wrapper says
* nothing on its own and its stack is all `node:internal/` frames, so the DNS,
* socket or TLS failure that actually happened is only readable one or two
* `cause` hops down. Same for the world layer's own wrapping, where the
* request that failed is on the wrapper and the reason it failed is on the
* cause.
*
* `AggregateError` also gets its `errors` summarized, because a
* happy-eyeballs connect reports every attempt there and leaves the
* `AggregateError` itself blank.
*
* Returns `''` when there is no cause, so callers can drop the field.
*/
function formatErrorCauseChain(value) {
	const lines = [];
	const seen = /* @__PURE__ */ new Set();
	try {
		for (let current = causeOf(value); current != null && lines.length <= MAX_CAUSE_LINKS; current = causeOf(current)) {
			if (typeof current !== "object") {
				lines.push(String(current));
				break;
			}
			if (seen.has(current)) break;
			seen.add(current);
			lines.push(describeErrorLink(current), ...aggregatedLinks(current));
		}
	} catch {
		lines.push("[unavailable cause]");
	}
	return lines.length > MAX_CAUSE_LINKS ? [...lines.slice(0, MAX_CAUSE_LINKS), "…"].join("\n") : lines.join("\n");
}
function causeOf(value) {
	return typeof value === "object" && value !== null ? value.cause : void 0;
}
/** The attempts an `AggregateError` collected, if this link is one. */
function aggregatedLinks(value) {
	const errors = value.errors;
	return Array.isArray(errors) ? errors.slice(0, MAX_CAUSE_LINKS).map(describeErrorLink) : [];
}
function isAbortError(value) {
	return typeof value === "object" && value !== null && "name" in value && value.name === "AbortError" && "message" in value && typeof value.message === "string" && (!("stack" in value) || value.stack === void 0 || typeof value.stack === "string");
}
function promoteAbortErrorToFatal(value) {
	if (!isAbortError(value) || FatalError.is(value)) return value;
	const fatalError = new FatalError(`Aborted: ${value.message}`);
	if (value.stack) fatalError.stack = value.stack;
	return fatalError;
}
function isThenable(value) {
	return typeof value === "object" && value !== null && "then" in value && typeof value.then === "function";
}
function normalizeSyncError(v) {
	if (types.isNativeError(v)) return {
		name: v.name,
		message: v.message,
		stack: v.stack ?? ""
	};
	if (typeof v === "string") return {
		name: "Error",
		message: v,
		stack: ""
	};
	try {
		return {
			name: "Error",
			message: JSON.stringify(v),
			stack: ""
		};
	} catch {
		return {
			name: "Error",
			message: String(v),
			stack: ""
		};
	}
}
/**
* Normalizes unknown thrown values into a stable error shape.
* This handles Promise/thenable throw values so logs/events never end up
* with unhelpful "[object Promise]" messages.
*/
async function normalizeUnknownError(value) {
	if (isThenable(value)) try {
		const normalized = await normalizeUnknownError(await value);
		return {
			...normalized,
			message: `Promise rejection: ${normalized.message}`
		};
	} catch (rejection) {
		const normalized = await normalizeUnknownError(rejection);
		return {
			...normalized,
			message: `Promise rejection: ${normalized.message}`
		};
	}
	return normalizeSyncError(value);
}
// ../../node_modules/@workflow/core/node_modules/acorn/dist/acorn.mjs
var astralIdentifierCodes = [
	509,
	0,
	227,
	0,
	150,
	4,
	294,
	9,
	1368,
	2,
	2,
	1,
	6,
	3,
	41,
	2,
	5,
	0,
	166,
	1,
	574,
	3,
	9,
	9,
	7,
	9,
	32,
	4,
	318,
	1,
	80,
	3,
	71,
	10,
	50,
	3,
	123,
	2,
	54,
	14,
	32,
	10,
	3,
	1,
	11,
	3,
	46,
	10,
	8,
	0,
	46,
	9,
	7,
	2,
	37,
	13,
	2,
	9,
	6,
	1,
	45,
	0,
	13,
	2,
	49,
	13,
	9,
	3,
	2,
	11,
	83,
	11,
	7,
	0,
	3,
	0,
	158,
	11,
	6,
	9,
	7,
	3,
	56,
	1,
	2,
	6,
	3,
	1,
	3,
	2,
	10,
	0,
	11,
	1,
	3,
	6,
	4,
	4,
	68,
	8,
	2,
	0,
	3,
	0,
	2,
	3,
	2,
	4,
	2,
	0,
	15,
	1,
	83,
	17,
	10,
	9,
	5,
	0,
	82,
	19,
	13,
	9,
	214,
	6,
	3,
	8,
	28,
	1,
	83,
	16,
	16,
	9,
	82,
	12,
	9,
	9,
	7,
	19,
	58,
	14,
	5,
	9,
	243,
	14,
	166,
	9,
	71,
	5,
	2,
	1,
	3,
	3,
	2,
	0,
	2,
	1,
	13,
	9,
	120,
	6,
	3,
	6,
	4,
	0,
	29,
	9,
	41,
	6,
	2,
	3,
	9,
	0,
	10,
	10,
	47,
	15,
	343,
	9,
	54,
	7,
	2,
	7,
	17,
	9,
	57,
	21,
	2,
	13,
	123,
	5,
	4,
	0,
	2,
	1,
	2,
	6,
	2,
	0,
	9,
	9,
	49,
	4,
	2,
	1,
	2,
	4,
	9,
	9,
	330,
	3,
	10,
	1,
	2,
	0,
	49,
	6,
	4,
	4,
	14,
	10,
	5350,
	0,
	7,
	14,
	11465,
	27,
	2343,
	9,
	87,
	9,
	39,
	4,
	60,
	6,
	26,
	9,
	535,
	9,
	470,
	0,
	2,
	54,
	8,
	3,
	82,
	0,
	12,
	1,
	19628,
	1,
	4178,
	9,
	519,
	45,
	3,
	22,
	543,
	4,
	4,
	5,
	9,
	7,
	3,
	6,
	31,
	3,
	149,
	2,
	1418,
	49,
	513,
	54,
	5,
	49,
	9,
	0,
	15,
	0,
	23,
	4,
	2,
	14,
	1361,
	6,
	2,
	16,
	3,
	6,
	2,
	1,
	2,
	4,
	101,
	0,
	161,
	6,
	10,
	9,
	357,
	0,
	62,
	13,
	499,
	13,
	245,
	1,
	2,
	9,
	726,
	6,
	110,
	6,
	6,
	9,
	4759,
	9,
	787719,
	239
];
var astralIdentifierStartCodes = [
	0,
	11,
	2,
	25,
	2,
	18,
	2,
	1,
	2,
	14,
	3,
	13,
	35,
	122,
	70,
	52,
	268,
	28,
	4,
	48,
	48,
	31,
	14,
	29,
	6,
	37,
	11,
	29,
	3,
	35,
	5,
	7,
	2,
	4,
	43,
	157,
	19,
	35,
	5,
	35,
	5,
	39,
	9,
	51,
	13,
	10,
	2,
	14,
	2,
	6,
	2,
	1,
	2,
	10,
	2,
	14,
	2,
	6,
	2,
	1,
	4,
	51,
	13,
	310,
	10,
	21,
	11,
	7,
	25,
	5,
	2,
	41,
	2,
	8,
	70,
	5,
	3,
	0,
	2,
	43,
	2,
	1,
	4,
	0,
	3,
	22,
	11,
	22,
	10,
	30,
	66,
	18,
	2,
	1,
	11,
	21,
	11,
	25,
	71,
	55,
	7,
	1,
	65,
	0,
	16,
	3,
	2,
	2,
	2,
	28,
	43,
	28,
	4,
	28,
	36,
	7,
	2,
	27,
	28,
	53,
	11,
	21,
	11,
	18,
	14,
	17,
	111,
	72,
	56,
	50,
	14,
	50,
	14,
	35,
	39,
	27,
	10,
	22,
	251,
	41,
	7,
	1,
	17,
	2,
	60,
	28,
	11,
	0,
	9,
	21,
	43,
	17,
	47,
	20,
	28,
	22,
	13,
	52,
	58,
	1,
	3,
	0,
	14,
	44,
	33,
	24,
	27,
	35,
	30,
	0,
	3,
	0,
	9,
	34,
	4,
	0,
	13,
	47,
	15,
	3,
	22,
	0,
	2,
	0,
	36,
	17,
	2,
	24,
	20,
	1,
	64,
	6,
	2,
	0,
	2,
	3,
	2,
	14,
	2,
	9,
	8,
	46,
	39,
	7,
	3,
	1,
	3,
	21,
	2,
	6,
	2,
	1,
	2,
	4,
	4,
	0,
	19,
	0,
	13,
	4,
	31,
	9,
	2,
	0,
	3,
	0,
	2,
	37,
	2,
	0,
	26,
	0,
	2,
	0,
	45,
	52,
	19,
	3,
	21,
	2,
	31,
	47,
	21,
	1,
	2,
	0,
	185,
	46,
	42,
	3,
	37,
	47,
	21,
	0,
	60,
	42,
	14,
	0,
	72,
	26,
	38,
	6,
	186,
	43,
	117,
	63,
	32,
	7,
	3,
	0,
	3,
	7,
	2,
	1,
	2,
	23,
	16,
	0,
	2,
	0,
	95,
	7,
	3,
	38,
	17,
	0,
	2,
	0,
	29,
	0,
	11,
	39,
	8,
	0,
	22,
	0,
	12,
	45,
	20,
	0,
	19,
	72,
	200,
	32,
	32,
	8,
	2,
	36,
	18,
	0,
	50,
	29,
	113,
	6,
	2,
	1,
	2,
	37,
	22,
	0,
	26,
	5,
	2,
	1,
	2,
	31,
	15,
	0,
	328,
	18,
	16,
	0,
	2,
	12,
	2,
	33,
	125,
	0,
	80,
	921,
	103,
	110,
	18,
	195,
	2637,
	96,
	16,
	1071,
	18,
	5,
	26,
	3994,
	6,
	582,
	6842,
	29,
	1763,
	568,
	8,
	30,
	18,
	78,
	18,
	29,
	19,
	47,
	17,
	3,
	32,
	20,
	6,
	18,
	433,
	44,
	212,
	63,
	129,
	74,
	6,
	0,
	67,
	12,
	65,
	1,
	2,
	0,
	29,
	6135,
	9,
	1237,
	42,
	9,
	8936,
	3,
	2,
	6,
	2,
	1,
	2,
	290,
	16,
	0,
	30,
	2,
	3,
	0,
	15,
	3,
	9,
	395,
	2309,
	106,
	6,
	12,
	4,
	8,
	8,
	9,
	5991,
	84,
	2,
	70,
	2,
	1,
	3,
	0,
	3,
	1,
	3,
	3,
	2,
	11,
	2,
	0,
	2,
	6,
	2,
	64,
	2,
	3,
	3,
	7,
	2,
	6,
	2,
	27,
	2,
	3,
	2,
	4,
	2,
	0,
	4,
	6,
	2,
	339,
	3,
	24,
	2,
	24,
	2,
	30,
	2,
	24,
	2,
	30,
	2,
	24,
	2,
	30,
	2,
	24,
	2,
	30,
	2,
	24,
	2,
	7,
	1845,
	30,
	7,
	5,
	262,
	61,
	147,
	44,
	11,
	6,
	17,
	0,
	322,
	29,
	19,
	43,
	485,
	27,
	229,
	29,
	3,
	0,
	496,
	6,
	2,
	3,
	2,
	1,
	2,
	14,
	2,
	196,
	60,
	67,
	8,
	0,
	1205,
	3,
	2,
	26,
	2,
	1,
	2,
	0,
	3,
	0,
	2,
	9,
	2,
	3,
	2,
	0,
	2,
	0,
	7,
	0,
	5,
	0,
	2,
	0,
	2,
	0,
	2,
	2,
	2,
	1,
	2,
	0,
	3,
	0,
	2,
	0,
	2,
	0,
	2,
	0,
	2,
	0,
	2,
	1,
	2,
	0,
	3,
	3,
	2,
	6,
	2,
	3,
	2,
	3,
	2,
	0,
	2,
	9,
	2,
	16,
	6,
	2,
	2,
	4,
	2,
	16,
	4421,
	42719,
	33,
	4153,
	7,
	221,
	3,
	5761,
	15,
	7472,
	16,
	621,
	2467,
	541,
	1507,
	4938,
	6,
	4191
];
var nonASCIIidentifierChars = "‌‍·̀-ͯ·҃-֑҇-ׇֽֿׁׂׅׄؐ-ًؚ-٩ٰۖ-ۜ۟-۪ۤۧۨ-ۭ۰-۹ܑܰ-݊ަ-ް߀-߉߫-߽߳ࠖ-࠙ࠛ-ࠣࠥ-ࠧࠩ-࡙࠭-࡛ࢗ-࢟࣊-ࣣ࣡-ःऺ-़ा-ॏ॑-ॗॢॣ०-९ঁ-ঃ়া-ৄেৈো-্ৗৢৣ০-৯৾ਁ-ਃ਼ਾ-ੂੇੈੋ-੍ੑ੦-ੱੵઁ-ઃ઼ા-ૅે-ૉો-્ૢૣ૦-૯ૺ-૿ଁ-ଃ଼ା-ୄେୈୋ-୍୕-ୗୢୣ୦-୯ஂா-ூெ-ைொ-்ௗ௦-௯ఀ-ఄ఼ా-ౄె-ైొ-్ౕౖౢౣ౦-౯ಁ-ಃ಼ಾ-ೄೆ-ೈೊ-್ೕೖೢೣ೦-೯ೳഀ-ഃ഻഼ാ-ൄെ-ൈൊ-്ൗൢൣ൦-൯ඁ-ඃ්ා-ුූෘ-ෟ෦-෯ෲෳัิ-ฺ็-๎๐-๙ັິ-ຼ່-໎໐-໙༘༙༠-༩༹༵༷༾༿ཱ-྄྆྇ྍ-ྗྙ-ྼ࿆ါ-ှ၀-၉ၖ-ၙၞ-ၠၢ-ၤၧ-ၭၱ-ၴႂ-ႍႏ-ႝ፝-፟፩-፱ᜒ-᜕ᜲ-᜴ᝒᝓᝲᝳ឴-៓៝០-៩᠋-᠍᠏-᠙ᢩᤠ-ᤫᤰ-᤻᥆-᥏᧐-᧚ᨗ-ᨛᩕ-ᩞ᩠-᩿᩼-᪉᪐-᪙᪰-᪽ᪿ-ᫎᬀ-ᬄ᬴-᭄᭐-᭙᭫-᭳ᮀ-ᮂᮡ-ᮭ᮰-᮹᯦-᯳ᰤ-᰷᱀-᱉᱐-᱙᳐-᳔᳒-᳨᳭᳴᳷-᳹᷀-᷿‌‍‿⁀⁔⃐-⃥⃜⃡-⃰⳯-⵿⳱ⷠ-〪ⷿ-゙゚〯・꘠-꘩꙯ꙴ-꙽ꚞꚟ꛰꛱ꠂ꠆ꠋꠣ-ꠧ꠬ꢀꢁꢴ-ꣅ꣐-꣙꣠-꣱ꣿ-꤉ꤦ-꤭ꥇ-꥓ꦀ-ꦃ꦳-꧀꧐-꧙ꧥ꧰-꧹ꨩ-ꨶꩃꩌꩍ꩐-꩙ꩻ-ꩽꪰꪲ-ꪴꪷꪸꪾ꪿꫁ꫫ-ꫯꫵ꫶ꯣ-ꯪ꯬꯭꯰-꯹ﬞ︀-️︠-︯︳︴﹍-﹏０-９＿･";
var nonASCIIidentifierStartChars = "ªµºÀ-ÖØ-öø-ˁˆ-ˑˠ-ˤˬˮͰ-ʹͶͷͺ-ͽͿΆΈ-ΊΌΎ-ΡΣ-ϵϷ-ҁҊ-ԯԱ-Ֆՙՠ-ֈא-תׯ-ײؠ-يٮٯٱ-ۓەۥۦۮۯۺ-ۼۿܐܒ-ܯݍ-ޥޱߊ-ߪߴߵߺࠀ-ࠕࠚࠤࠨࡀ-ࡘࡠ-ࡪࡰ-ࢇࢉ-ࢎࢠ-ࣉऄ-हऽॐक़-ॡॱ-ঀঅ-ঌএঐও-নপ-রলশ-হঽৎড়ঢ়য়-ৡৰৱৼਅ-ਊਏਐਓ-ਨਪ-ਰਲਲ਼ਵਸ਼ਸਹਖ਼-ੜਫ਼ੲ-ੴઅ-ઍએ-ઑઓ-નપ-રલળવ-હઽૐૠૡૹଅ-ଌଏଐଓ-ନପ-ରଲଳଵ-ହଽଡ଼ଢ଼ୟ-ୡୱஃஅ-ஊஎ-ஐஒ-கஙசஜஞடணதந-பம-ஹௐఅ-ఌఎ-ఐఒ-నప-హఽౘ-ౚౝౠౡಀಅ-ಌಎ-ಐಒ-ನಪ-ಳವ-ಹಽೝೞೠೡೱೲഄ-ഌഎ-ഐഒ-ഺഽൎൔ-ൖൟ-ൡൺ-ൿඅ-ඖක-නඳ-රලව-ෆก-ะาำเ-ๆກຂຄຆ-ຊຌ-ຣລວ-ະາຳຽເ-ໄໆໜ-ໟༀཀ-ཇཉ-ཬྈ-ྌက-ဪဿၐ-ၕၚ-ၝၡၥၦၮ-ၰၵ-ႁႎႠ-ჅჇჍა-ჺჼ-ቈቊ-ቍቐ-ቖቘቚ-ቝበ-ኈኊ-ኍነ-ኰኲ-ኵኸ-ኾዀዂ-ዅወ-ዖዘ-ጐጒ-ጕጘ-ፚᎀ-ᎏᎠ-Ᏽᏸ-ᏽᐁ-ᙬᙯ-ᙿᚁ-ᚚᚠ-ᛪᛮ-ᛸᜀ-ᜑᜟ-ᜱᝀ-ᝑᝠ-ᝬᝮ-ᝰក-ឳៗៜᠠ-ᡸᢀ-ᢨᢪᢰ-ᣵᤀ-ᤞᥐ-ᥭᥰ-ᥴᦀ-ᦫᦰ-ᧉᨀ-ᨖᨠ-ᩔᪧᬅ-ᬳᭅ-ᭌᮃ-ᮠᮮᮯᮺ-ᯥᰀ-ᰣᱍ-ᱏᱚ-ᱽᲀ-ᲊᲐ-ᲺᲽ-Ჿᳩ-ᳬᳮ-ᳳᳵᳶᳺᴀ-ᶿḀ-ἕἘ-Ἕἠ-ὅὈ-Ὅὐ-ὗὙὛὝὟ-ώᾀ-ᾴᾶ-ᾼιῂ-ῄῆ-ῌῐ-ΐῖ-Ίῠ-Ῥῲ-ῴῶ-ῼⁱⁿₐ-ₜℂℇℊ-ℓℕ℘-ℝℤΩℨK-ℹℼ-ℿⅅ-ⅉⅎⅠ-ↈⰀ-ⳤⳫ-ⳮⳲⳳⴀ-ⴥⴧⴭⴰ-ⵧⵯⶀ-ⶖⶠ-ⶦⶨ-ⶮⶰ-ⶶⶸ-ⶾⷀ-ⷆⷈ-ⷎⷐ-ⷖⷘ-ⷞ々-〇〡-〩〱-〵〸-〼ぁ-ゖ゛-ゟァ-ヺー-ヿㄅ-ㄯㄱ-ㆎㆠ-ㆿㇰ-ㇿ㐀-䶿一-ꒌꓐ-ꓽꔀ-ꘌꘐ-ꘟꘪꘫꙀ-ꙮꙿ-ꚝꚠ-ꛯꜗ-ꜟꜢ-ꞈꞋ-ꟍꟐꟑꟓꟕ-Ƛꟲ-ꠁꠃ-ꠅꠇ-ꠊꠌ-ꠢꡀ-ꡳꢂ-ꢳꣲ-ꣷꣻꣽꣾꤊ-ꤥꤰ-ꥆꥠ-ꥼꦄ-ꦲꧏꧠ-ꧤꧦ-ꧯꧺ-ꧾꨀ-ꨨꩀ-ꩂꩄ-ꩋꩠ-ꩶꩺꩾ-ꪯꪱꪵꪶꪹ-ꪽꫀꫂꫛ-ꫝꫠ-ꫪꫲ-ꫴꬁ-ꬆꬉ-ꬎꬑ-ꬖꬠ-ꬦꬨ-ꬮꬰ-ꭚꭜ-ꭩꭰ-ꯢ가-힣ힰ-ퟆퟋ-ퟻ豈-舘並-龎ﬀ-ﬆﬓ-ﬗיִײַ-ﬨשׁ-זּטּ-לּמּנּסּףּפּצּ-ﮱﯓ-ﴽﵐ-ﶏﶒ-ﷇﷰ-ﷻﹰ-ﹴﹶ-ﻼＡ-Ｚａ-ｚｦ-ﾾￂ-ￇￊ-ￏￒ-ￗￚ-ￜ";
var reservedWords = {
	3: "abstract boolean byte char class double enum export extends final float goto implements import int interface long native package private protected public short static super synchronized throws transient volatile",
	5: "class enum extends super const export import",
	6: "enum",
	strict: "implements interface let package private protected public static yield",
	strictBind: "eval arguments"
};
var ecma5AndLessKeywords = "break case catch continue debugger default do else finally for function if return switch throw try var while with null true false instanceof typeof void delete new in this";
var keywords$1 = {
	5: ecma5AndLessKeywords,
	"5module": ecma5AndLessKeywords + " export import",
	6: ecma5AndLessKeywords + " const class extends export import super"
};
var keywordRelationalOperator = /^in(stanceof)?$/;
var nonASCIIidentifierStart = new RegExp("[" + nonASCIIidentifierStartChars + "]");
var nonASCIIidentifier = new RegExp("[" + nonASCIIidentifierStartChars + nonASCIIidentifierChars + "]");
function isInAstralSet(code, set) {
	var pos = 65536;
	for (var i = 0; i < set.length; i += 2) {
		pos += set[i];
		if (pos > code) return false;
		pos += set[i + 1];
		if (pos >= code) return true;
	}
	return false;
}
function isIdentifierStart(code, astral) {
	if (code < 65) return code === 36;
	if (code < 91) return true;
	if (code < 97) return code === 95;
	if (code < 123) return true;
	if (code <= 65535) return code >= 170 && nonASCIIidentifierStart.test(String.fromCharCode(code));
	if (astral === false) return false;
	return isInAstralSet(code, astralIdentifierStartCodes);
}
function isIdentifierChar(code, astral) {
	if (code < 48) return code === 36;
	if (code < 58) return true;
	if (code < 65) return false;
	if (code < 91) return true;
	if (code < 97) return code === 95;
	if (code < 123) return true;
	if (code <= 65535) return code >= 170 && nonASCIIidentifier.test(String.fromCharCode(code));
	if (astral === false) return false;
	return isInAstralSet(code, astralIdentifierStartCodes) || isInAstralSet(code, astralIdentifierCodes);
}
var TokenType = function TokenType(label, conf) {
	if (conf === void 0) conf = {};
	this.label = label;
	this.keyword = conf.keyword;
	this.beforeExpr = !!conf.beforeExpr;
	this.startsExpr = !!conf.startsExpr;
	this.isLoop = !!conf.isLoop;
	this.isAssign = !!conf.isAssign;
	this.prefix = !!conf.prefix;
	this.postfix = !!conf.postfix;
	this.binop = conf.binop || null;
	this.updateContext = null;
};
function binop(name, prec) {
	return new TokenType(name, {
		beforeExpr: true,
		binop: prec
	});
}
var beforeExpr = { beforeExpr: true };
var startsExpr = { startsExpr: true };
var keywords = {};
function kw(name, options) {
	if (options === void 0) options = {};
	options.keyword = name;
	return keywords[name] = new TokenType(name, options);
}
var types$1 = {
	num: new TokenType("num", startsExpr),
	regexp: new TokenType("regexp", startsExpr),
	string: new TokenType("string", startsExpr),
	name: new TokenType("name", startsExpr),
	privateId: new TokenType("privateId", startsExpr),
	eof: new TokenType("eof"),
	bracketL: new TokenType("[", {
		beforeExpr: true,
		startsExpr: true
	}),
	bracketR: new TokenType("]"),
	braceL: new TokenType("{", {
		beforeExpr: true,
		startsExpr: true
	}),
	braceR: new TokenType("}"),
	parenL: new TokenType("(", {
		beforeExpr: true,
		startsExpr: true
	}),
	parenR: new TokenType(")"),
	comma: new TokenType(",", beforeExpr),
	semi: new TokenType(";", beforeExpr),
	colon: new TokenType(":", beforeExpr),
	dot: new TokenType("."),
	question: new TokenType("?", beforeExpr),
	questionDot: new TokenType("?."),
	arrow: new TokenType("=>", beforeExpr),
	template: new TokenType("template"),
	invalidTemplate: new TokenType("invalidTemplate"),
	ellipsis: new TokenType("...", beforeExpr),
	backQuote: new TokenType("`", startsExpr),
	dollarBraceL: new TokenType("${", {
		beforeExpr: true,
		startsExpr: true
	}),
	eq: new TokenType("=", {
		beforeExpr: true,
		isAssign: true
	}),
	assign: new TokenType("_=", {
		beforeExpr: true,
		isAssign: true
	}),
	incDec: new TokenType("++/--", {
		prefix: true,
		postfix: true,
		startsExpr: true
	}),
	prefix: new TokenType("!/~", {
		beforeExpr: true,
		prefix: true,
		startsExpr: true
	}),
	logicalOR: binop("||", 1),
	logicalAND: binop("&&", 2),
	bitwiseOR: binop("|", 3),
	bitwiseXOR: binop("^", 4),
	bitwiseAND: binop("&", 5),
	equality: binop("==/!=/===/!==", 6),
	relational: binop("</>/<=/>=", 7),
	bitShift: binop("<</>>/>>>", 8),
	plusMin: new TokenType("+/-", {
		beforeExpr: true,
		binop: 9,
		prefix: true,
		startsExpr: true
	}),
	modulo: binop("%", 10),
	star: binop("*", 10),
	slash: binop("/", 10),
	starstar: new TokenType("**", { beforeExpr: true }),
	coalesce: binop("??", 1),
	_break: kw("break"),
	_case: kw("case", beforeExpr),
	_catch: kw("catch"),
	_continue: kw("continue"),
	_debugger: kw("debugger"),
	_default: kw("default", beforeExpr),
	_do: kw("do", {
		isLoop: true,
		beforeExpr: true
	}),
	_else: kw("else", beforeExpr),
	_finally: kw("finally"),
	_for: kw("for", { isLoop: true }),
	_function: kw("function", startsExpr),
	_if: kw("if"),
	_return: kw("return", beforeExpr),
	_switch: kw("switch"),
	_throw: kw("throw", beforeExpr),
	_try: kw("try"),
	_var: kw("var"),
	_const: kw("const"),
	_while: kw("while", { isLoop: true }),
	_with: kw("with"),
	_new: kw("new", {
		beforeExpr: true,
		startsExpr: true
	}),
	_this: kw("this", startsExpr),
	_super: kw("super", startsExpr),
	_class: kw("class", startsExpr),
	_extends: kw("extends", beforeExpr),
	_export: kw("export"),
	_import: kw("import", startsExpr),
	_null: kw("null", startsExpr),
	_true: kw("true", startsExpr),
	_false: kw("false", startsExpr),
	_in: kw("in", {
		beforeExpr: true,
		binop: 7
	}),
	_instanceof: kw("instanceof", {
		beforeExpr: true,
		binop: 7
	}),
	_typeof: kw("typeof", {
		beforeExpr: true,
		prefix: true,
		startsExpr: true
	}),
	_void: kw("void", {
		beforeExpr: true,
		prefix: true,
		startsExpr: true
	}),
	_delete: kw("delete", {
		beforeExpr: true,
		prefix: true,
		startsExpr: true
	})
};
var lineBreak = /\r\n?|\n|\u2028|\u2029/;
var lineBreakG = new RegExp(lineBreak.source, "g");
function isNewLine(code) {
	return code === 10 || code === 13 || code === 8232 || code === 8233;
}
function nextLineBreak(code, from, end) {
	if (end === void 0) end = code.length;
	for (var i = from; i < end; i++) {
		var next = code.charCodeAt(i);
		if (isNewLine(next)) return i < end - 1 && next === 13 && code.charCodeAt(i + 1) === 10 ? i + 2 : i + 1;
	}
	return -1;
}
var nonASCIIwhitespace = /[\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]/;
var skipWhiteSpace = /(?:\s|\/\/.*|\/\*[^]*?\*\/)*/g;
var ref = Object.prototype;
var hasOwnProperty = ref.hasOwnProperty;
var toString = ref.toString;
var hasOwn = Object.hasOwn || (function(obj, propName) {
	return hasOwnProperty.call(obj, propName);
});
var isArray = Array.isArray || (function(obj) {
	return toString.call(obj) === "[object Array]";
});
var regexpCache = Object.create(null);
function wordsRegexp(words) {
	return regexpCache[words] || (regexpCache[words] = new RegExp("^(?:" + words.replace(/ /g, "|") + ")$"));
}
function codePointToString(code) {
	if (code <= 65535) return String.fromCharCode(code);
	code -= 65536;
	return String.fromCharCode((code >> 10) + 55296, (code & 1023) + 56320);
}
var loneSurrogate = /(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF])/;
var Position = function Position(line, col) {
	this.line = line;
	this.column = col;
};
Position.prototype.offset = function offset(n) {
	return new Position(this.line, this.column + n);
};
var SourceLocation = function SourceLocation(p, start, end) {
	this.start = start;
	this.end = end;
	if (p.sourceFile !== null) this.source = p.sourceFile;
};
function getLineInfo(input, offset) {
	for (var line = 1, cur = 0;;) {
		var nextBreak = nextLineBreak(input, cur, offset);
		if (nextBreak < 0) return new Position(line, offset - cur);
		++line;
		cur = nextBreak;
	}
}
var defaultOptions = {
	ecmaVersion: null,
	sourceType: "script",
	onInsertedSemicolon: null,
	onTrailingComma: null,
	allowReserved: null,
	allowReturnOutsideFunction: false,
	allowImportExportEverywhere: false,
	allowAwaitOutsideFunction: null,
	allowSuperOutsideMethod: null,
	allowHashBang: false,
	checkPrivateFields: true,
	locations: false,
	onToken: null,
	onComment: null,
	ranges: false,
	program: null,
	sourceFile: null,
	directSourceFile: null,
	preserveParens: false
};
var warnedAboutEcmaVersion = false;
function getOptions(opts) {
	var options = {};
	for (var opt in defaultOptions) options[opt] = opts && hasOwn(opts, opt) ? opts[opt] : defaultOptions[opt];
	if (options.ecmaVersion === "latest") options.ecmaVersion = 1e8;
	else if (options.ecmaVersion == null) {
		if (!warnedAboutEcmaVersion && typeof console === "object" && console.warn) {
			warnedAboutEcmaVersion = true;
			console.warn("Since Acorn 8.0.0, options.ecmaVersion is required.\nDefaulting to 2020, but this will stop working in the future.");
		}
		options.ecmaVersion = 11;
	} else if (options.ecmaVersion >= 2015) options.ecmaVersion -= 2009;
	if (options.allowReserved == null) options.allowReserved = options.ecmaVersion < 5;
	if (!opts || opts.allowHashBang == null) options.allowHashBang = options.ecmaVersion >= 14;
	if (isArray(options.onToken)) {
		var tokens = options.onToken;
		options.onToken = function(token) {
			return tokens.push(token);
		};
	}
	if (isArray(options.onComment)) options.onComment = pushComment(options, options.onComment);
	return options;
}
function pushComment(options, array) {
	return function(block, text, start, end, startLoc, endLoc) {
		var comment = {
			type: block ? "Block" : "Line",
			value: text,
			start,
			end
		};
		if (options.locations) comment.loc = new SourceLocation(this, startLoc, endLoc);
		if (options.ranges) comment.range = [start, end];
		array.push(comment);
	};
}
var SCOPE_TOP = 1;
var SCOPE_FUNCTION = 2;
var SCOPE_ASYNC = 4;
var SCOPE_GENERATOR = 8;
var SCOPE_ARROW = 16;
var SCOPE_SIMPLE_CATCH = 32;
var SCOPE_SUPER = 64;
var SCOPE_DIRECT_SUPER = 128;
var SCOPE_CLASS_STATIC_BLOCK = 256;
var SCOPE_CLASS_FIELD_INIT = 512;
var SCOPE_VAR = SCOPE_TOP | SCOPE_FUNCTION | SCOPE_CLASS_STATIC_BLOCK;
function functionFlags(async, generator) {
	return SCOPE_FUNCTION | (async ? SCOPE_ASYNC : 0) | (generator ? SCOPE_GENERATOR : 0);
}
var BIND_NONE = 0;
var BIND_VAR = 1;
var BIND_LEXICAL = 2;
var BIND_FUNCTION = 3;
var BIND_SIMPLE_CATCH = 4;
var BIND_OUTSIDE = 5;
var Parser = function Parser(options, input, startPos) {
	this.options = options = getOptions(options);
	this.sourceFile = options.sourceFile;
	this.keywords = wordsRegexp(keywords$1[options.ecmaVersion >= 6 ? 6 : options.sourceType === "module" ? "5module" : 5]);
	var reserved = "";
	if (options.allowReserved !== true) {
		reserved = reservedWords[options.ecmaVersion >= 6 ? 6 : options.ecmaVersion === 5 ? 5 : 3];
		if (options.sourceType === "module") reserved += " await";
	}
	this.reservedWords = wordsRegexp(reserved);
	var reservedStrict = (reserved ? reserved + " " : "") + reservedWords.strict;
	this.reservedWordsStrict = wordsRegexp(reservedStrict);
	this.reservedWordsStrictBind = wordsRegexp(reservedStrict + " " + reservedWords.strictBind);
	this.input = String(input);
	this.containsEsc = false;
	if (startPos) {
		this.pos = startPos;
		this.lineStart = this.input.lastIndexOf("\n", startPos - 1) + 1;
		this.curLine = this.input.slice(0, this.lineStart).split(lineBreak).length;
	} else {
		this.pos = this.lineStart = 0;
		this.curLine = 1;
	}
	this.type = types$1.eof;
	this.value = null;
	this.start = this.end = this.pos;
	this.startLoc = this.endLoc = this.curPosition();
	this.lastTokEndLoc = this.lastTokStartLoc = null;
	this.lastTokStart = this.lastTokEnd = this.pos;
	this.context = this.initialContext();
	this.exprAllowed = true;
	this.inModule = options.sourceType === "module";
	this.strict = this.inModule || this.strictDirective(this.pos);
	this.potentialArrowAt = -1;
	this.potentialArrowInForAwait = false;
	this.yieldPos = this.awaitPos = this.awaitIdentPos = 0;
	this.labels = [];
	this.undefinedExports = Object.create(null);
	if (this.pos === 0 && options.allowHashBang && this.input.slice(0, 2) === "#!") this.skipLineComment(2);
	this.scopeStack = [];
	this.enterScope(SCOPE_TOP);
	this.regexpState = null;
	this.privateNameStack = [];
};
var prototypeAccessors = {
	inFunction: { configurable: true },
	inGenerator: { configurable: true },
	inAsync: { configurable: true },
	canAwait: { configurable: true },
	allowSuper: { configurable: true },
	allowDirectSuper: { configurable: true },
	treatFunctionsAsVar: { configurable: true },
	allowNewDotTarget: { configurable: true },
	inClassStaticBlock: { configurable: true }
};
Parser.prototype.parse = function parse() {
	var node = this.options.program || this.startNode();
	this.nextToken();
	return this.parseTopLevel(node);
};
prototypeAccessors.inFunction.get = function() {
	return (this.currentVarScope().flags & SCOPE_FUNCTION) > 0;
};
prototypeAccessors.inGenerator.get = function() {
	return (this.currentVarScope().flags & SCOPE_GENERATOR) > 0;
};
prototypeAccessors.inAsync.get = function() {
	return (this.currentVarScope().flags & SCOPE_ASYNC) > 0;
};
prototypeAccessors.canAwait.get = function() {
	for (var i = this.scopeStack.length - 1; i >= 0; i--) {
		var flags = this.scopeStack[i].flags;
		if (flags & (SCOPE_CLASS_STATIC_BLOCK | SCOPE_CLASS_FIELD_INIT)) return false;
		if (flags & SCOPE_FUNCTION) return (flags & SCOPE_ASYNC) > 0;
	}
	return this.inModule && this.options.ecmaVersion >= 13 || this.options.allowAwaitOutsideFunction;
};
prototypeAccessors.allowSuper.get = function() {
	return (this.currentThisScope().flags & SCOPE_SUPER) > 0 || this.options.allowSuperOutsideMethod;
};
prototypeAccessors.allowDirectSuper.get = function() {
	return (this.currentThisScope().flags & SCOPE_DIRECT_SUPER) > 0;
};
prototypeAccessors.treatFunctionsAsVar.get = function() {
	return this.treatFunctionsAsVarInScope(this.currentScope());
};
prototypeAccessors.allowNewDotTarget.get = function() {
	for (var i = this.scopeStack.length - 1; i >= 0; i--) {
		var flags = this.scopeStack[i].flags;
		if (flags & (SCOPE_CLASS_STATIC_BLOCK | SCOPE_CLASS_FIELD_INIT) || flags & SCOPE_FUNCTION && !(flags & SCOPE_ARROW)) return true;
	}
	return false;
};
prototypeAccessors.inClassStaticBlock.get = function() {
	return (this.currentVarScope().flags & SCOPE_CLASS_STATIC_BLOCK) > 0;
};
Parser.extend = function extend() {
	var plugins = [], len = arguments.length;
	while (len--) plugins[len] = arguments[len];
	var cls = this;
	for (var i = 0; i < plugins.length; i++) cls = plugins[i](cls);
	return cls;
};
Parser.parse = function parse(input, options) {
	return new this(options, input).parse();
};
Parser.parseExpressionAt = function parseExpressionAt(input, pos, options) {
	var parser = new this(options, input, pos);
	parser.nextToken();
	return parser.parseExpression();
};
Parser.tokenizer = function tokenizer(input, options) {
	return new this(options, input);
};
Object.defineProperties(Parser.prototype, prototypeAccessors);
var pp$9 = Parser.prototype;
var literal = /^(?:'((?:\\[^]|[^'\\])*?)'|"((?:\\[^]|[^"\\])*?)")/;
pp$9.strictDirective = function(start) {
	if (this.options.ecmaVersion < 5) return false;
	for (;;) {
		skipWhiteSpace.lastIndex = start;
		start += skipWhiteSpace.exec(this.input)[0].length;
		var match = literal.exec(this.input.slice(start));
		if (!match) return false;
		if ((match[1] || match[2]) === "use strict") {
			skipWhiteSpace.lastIndex = start + match[0].length;
			var spaceAfter = skipWhiteSpace.exec(this.input), end = spaceAfter.index + spaceAfter[0].length;
			var next = this.input.charAt(end);
			return next === ";" || next === "}" || lineBreak.test(spaceAfter[0]) && !(/[(`.[+\-/*%<>=,?^&]/.test(next) || next === "!" && this.input.charAt(end + 1) === "=");
		}
		start += match[0].length;
		skipWhiteSpace.lastIndex = start;
		start += skipWhiteSpace.exec(this.input)[0].length;
		if (this.input[start] === ";") start++;
	}
};
pp$9.eat = function(type) {
	if (this.type === type) {
		this.next();
		return true;
	} else return false;
};
pp$9.isContextual = function(name) {
	return this.type === types$1.name && this.value === name && !this.containsEsc;
};
pp$9.eatContextual = function(name) {
	if (!this.isContextual(name)) return false;
	this.next();
	return true;
};
pp$9.expectContextual = function(name) {
	if (!this.eatContextual(name)) this.unexpected();
};
pp$9.canInsertSemicolon = function() {
	return this.type === types$1.eof || this.type === types$1.braceR || lineBreak.test(this.input.slice(this.lastTokEnd, this.start));
};
pp$9.insertSemicolon = function() {
	if (this.canInsertSemicolon()) {
		if (this.options.onInsertedSemicolon) this.options.onInsertedSemicolon(this.lastTokEnd, this.lastTokEndLoc);
		return true;
	}
};
pp$9.semicolon = function() {
	if (!this.eat(types$1.semi) && !this.insertSemicolon()) this.unexpected();
};
pp$9.afterTrailingComma = function(tokType, notNext) {
	if (this.type === tokType) {
		if (this.options.onTrailingComma) this.options.onTrailingComma(this.lastTokStart, this.lastTokStartLoc);
		if (!notNext) this.next();
		return true;
	}
};
pp$9.expect = function(type) {
	this.eat(type) || this.unexpected();
};
pp$9.unexpected = function(pos) {
	this.raise(pos != null ? pos : this.start, "Unexpected token");
};
var DestructuringErrors = function DestructuringErrors() {
	this.shorthandAssign = this.trailingComma = this.parenthesizedAssign = this.parenthesizedBind = this.doubleProto = -1;
};
pp$9.checkPatternErrors = function(refDestructuringErrors, isAssign) {
	if (!refDestructuringErrors) return;
	if (refDestructuringErrors.trailingComma > -1) this.raiseRecoverable(refDestructuringErrors.trailingComma, "Comma is not permitted after the rest element");
	var parens = isAssign ? refDestructuringErrors.parenthesizedAssign : refDestructuringErrors.parenthesizedBind;
	if (parens > -1) this.raiseRecoverable(parens, isAssign ? "Assigning to rvalue" : "Parenthesized pattern");
};
pp$9.checkExpressionErrors = function(refDestructuringErrors, andThrow) {
	if (!refDestructuringErrors) return false;
	var shorthandAssign = refDestructuringErrors.shorthandAssign;
	var doubleProto = refDestructuringErrors.doubleProto;
	if (!andThrow) return shorthandAssign >= 0 || doubleProto >= 0;
	if (shorthandAssign >= 0) this.raise(shorthandAssign, "Shorthand property assignments are valid only in destructuring patterns");
	if (doubleProto >= 0) this.raiseRecoverable(doubleProto, "Redefinition of __proto__ property");
};
pp$9.checkYieldAwaitInDefaultParams = function() {
	if (this.yieldPos && (!this.awaitPos || this.yieldPos < this.awaitPos)) this.raise(this.yieldPos, "Yield expression cannot be a default value");
	if (this.awaitPos) this.raise(this.awaitPos, "Await expression cannot be a default value");
};
pp$9.isSimpleAssignTarget = function(expr) {
	if (expr.type === "ParenthesizedExpression") return this.isSimpleAssignTarget(expr.expression);
	return expr.type === "Identifier" || expr.type === "MemberExpression";
};
var pp$8 = Parser.prototype;
pp$8.parseTopLevel = function(node) {
	var exports = Object.create(null);
	if (!node.body) node.body = [];
	while (this.type !== types$1.eof) {
		var stmt = this.parseStatement(null, true, exports);
		node.body.push(stmt);
	}
	if (this.inModule) for (var i = 0, list = Object.keys(this.undefinedExports); i < list.length; i += 1) {
		var name = list[i];
		this.raiseRecoverable(this.undefinedExports[name].start, "Export '" + name + "' is not defined");
	}
	this.adaptDirectivePrologue(node.body);
	this.next();
	node.sourceType = this.options.sourceType;
	return this.finishNode(node, "Program");
};
var loopLabel = { kind: "loop" };
var switchLabel = { kind: "switch" };
pp$8.isLet = function(context) {
	if (this.options.ecmaVersion < 6 || !this.isContextual("let")) return false;
	skipWhiteSpace.lastIndex = this.pos;
	var skip = skipWhiteSpace.exec(this.input);
	var next = this.pos + skip[0].length, nextCh = this.input.charCodeAt(next);
	if (nextCh === 91 || nextCh === 92) return true;
	if (context) return false;
	if (nextCh === 123 || nextCh > 55295 && nextCh < 56320) return true;
	if (isIdentifierStart(nextCh, true)) {
		var pos = next + 1;
		while (isIdentifierChar(nextCh = this.input.charCodeAt(pos), true)) ++pos;
		if (nextCh === 92 || nextCh > 55295 && nextCh < 56320) return true;
		var ident = this.input.slice(next, pos);
		if (!keywordRelationalOperator.test(ident)) return true;
	}
	return false;
};
pp$8.isAsyncFunction = function() {
	if (this.options.ecmaVersion < 8 || !this.isContextual("async")) return false;
	skipWhiteSpace.lastIndex = this.pos;
	var skip = skipWhiteSpace.exec(this.input);
	var next = this.pos + skip[0].length, after;
	return !lineBreak.test(this.input.slice(this.pos, next)) && this.input.slice(next, next + 8) === "function" && (next + 8 === this.input.length || !(isIdentifierChar(after = this.input.charCodeAt(next + 8)) || after > 55295 && after < 56320));
};
pp$8.isUsingKeyword = function(isAwaitUsing, isFor) {
	if (this.options.ecmaVersion < 17 || !this.isContextual(isAwaitUsing ? "await" : "using")) return false;
	skipWhiteSpace.lastIndex = this.pos;
	var skip = skipWhiteSpace.exec(this.input);
	var next = this.pos + skip[0].length;
	if (lineBreak.test(this.input.slice(this.pos, next))) return false;
	if (isAwaitUsing) {
		var awaitEndPos = next + 5, after;
		if (this.input.slice(next, awaitEndPos) !== "using" || awaitEndPos === this.input.length || isIdentifierChar(after = this.input.charCodeAt(awaitEndPos)) || after > 55295 && after < 56320) return false;
		skipWhiteSpace.lastIndex = awaitEndPos;
		var skipAfterUsing = skipWhiteSpace.exec(this.input);
		if (skipAfterUsing && lineBreak.test(this.input.slice(awaitEndPos, awaitEndPos + skipAfterUsing[0].length))) return false;
	}
	if (isFor) {
		var ofEndPos = next + 2, after$1;
		if (this.input.slice(next, ofEndPos) === "of") {
			if (ofEndPos === this.input.length || !isIdentifierChar(after$1 = this.input.charCodeAt(ofEndPos)) && !(after$1 > 55295 && after$1 < 56320)) return false;
		}
	}
	var ch = this.input.charCodeAt(next);
	return isIdentifierStart(ch, true) || ch === 92;
};
pp$8.isAwaitUsing = function(isFor) {
	return this.isUsingKeyword(true, isFor);
};
pp$8.isUsing = function(isFor) {
	return this.isUsingKeyword(false, isFor);
};
pp$8.parseStatement = function(context, topLevel, exports) {
	var starttype = this.type, node = this.startNode(), kind;
	if (this.isLet(context)) {
		starttype = types$1._var;
		kind = "let";
	}
	switch (starttype) {
		case types$1._break:
		case types$1._continue: return this.parseBreakContinueStatement(node, starttype.keyword);
		case types$1._debugger: return this.parseDebuggerStatement(node);
		case types$1._do: return this.parseDoStatement(node);
		case types$1._for: return this.parseForStatement(node);
		case types$1._function:
			if (context && (this.strict || context !== "if" && context !== "label") && this.options.ecmaVersion >= 6) this.unexpected();
			return this.parseFunctionStatement(node, false, !context);
		case types$1._class:
			if (context) this.unexpected();
			return this.parseClass(node, true);
		case types$1._if: return this.parseIfStatement(node);
		case types$1._return: return this.parseReturnStatement(node);
		case types$1._switch: return this.parseSwitchStatement(node);
		case types$1._throw: return this.parseThrowStatement(node);
		case types$1._try: return this.parseTryStatement(node);
		case types$1._const:
		case types$1._var:
			kind = kind || this.value;
			if (context && kind !== "var") this.unexpected();
			return this.parseVarStatement(node, kind);
		case types$1._while: return this.parseWhileStatement(node);
		case types$1._with: return this.parseWithStatement(node);
		case types$1.braceL: return this.parseBlock(true, node);
		case types$1.semi: return this.parseEmptyStatement(node);
		case types$1._export:
		case types$1._import:
			if (this.options.ecmaVersion > 10 && starttype === types$1._import) {
				skipWhiteSpace.lastIndex = this.pos;
				var skip = skipWhiteSpace.exec(this.input);
				var next = this.pos + skip[0].length, nextCh = this.input.charCodeAt(next);
				if (nextCh === 40 || nextCh === 46) return this.parseExpressionStatement(node, this.parseExpression());
			}
			if (!this.options.allowImportExportEverywhere) {
				if (!topLevel) this.raise(this.start, "'import' and 'export' may only appear at the top level");
				if (!this.inModule) this.raise(this.start, "'import' and 'export' may appear only with 'sourceType: module'");
			}
			return starttype === types$1._import ? this.parseImport(node) : this.parseExport(node, exports);
		default:
			if (this.isAsyncFunction()) {
				if (context) this.unexpected();
				this.next();
				return this.parseFunctionStatement(node, true, !context);
			}
			var usingKind = this.isAwaitUsing(false) ? "await using" : this.isUsing(false) ? "using" : null;
			if (usingKind) {
				if (topLevel && this.options.sourceType === "script") this.raise(this.start, "Using declaration cannot appear in the top level when source type is `script`");
				if (usingKind === "await using") {
					if (!this.canAwait) this.raise(this.start, "Await using cannot appear outside of async function");
					this.next();
				}
				this.next();
				this.parseVar(node, false, usingKind);
				this.semicolon();
				return this.finishNode(node, "VariableDeclaration");
			}
			var maybeName = this.value, expr = this.parseExpression();
			if (starttype === types$1.name && expr.type === "Identifier" && this.eat(types$1.colon)) return this.parseLabeledStatement(node, maybeName, expr, context);
			else return this.parseExpressionStatement(node, expr);
	}
};
pp$8.parseBreakContinueStatement = function(node, keyword) {
	var isBreak = keyword === "break";
	this.next();
	if (this.eat(types$1.semi) || this.insertSemicolon()) node.label = null;
	else if (this.type !== types$1.name) this.unexpected();
	else {
		node.label = this.parseIdent();
		this.semicolon();
	}
	var i = 0;
	for (; i < this.labels.length; ++i) {
		var lab = this.labels[i];
		if (node.label == null || lab.name === node.label.name) {
			if (lab.kind != null && (isBreak || lab.kind === "loop")) break;
			if (node.label && isBreak) break;
		}
	}
	if (i === this.labels.length) this.raise(node.start, "Unsyntactic " + keyword);
	return this.finishNode(node, isBreak ? "BreakStatement" : "ContinueStatement");
};
pp$8.parseDebuggerStatement = function(node) {
	this.next();
	this.semicolon();
	return this.finishNode(node, "DebuggerStatement");
};
pp$8.parseDoStatement = function(node) {
	this.next();
	this.labels.push(loopLabel);
	node.body = this.parseStatement("do");
	this.labels.pop();
	this.expect(types$1._while);
	node.test = this.parseParenExpression();
	if (this.options.ecmaVersion >= 6) this.eat(types$1.semi);
	else this.semicolon();
	return this.finishNode(node, "DoWhileStatement");
};
pp$8.parseForStatement = function(node) {
	this.next();
	var awaitAt = this.options.ecmaVersion >= 9 && this.canAwait && this.eatContextual("await") ? this.lastTokStart : -1;
	this.labels.push(loopLabel);
	this.enterScope(0);
	this.expect(types$1.parenL);
	if (this.type === types$1.semi) {
		if (awaitAt > -1) this.unexpected(awaitAt);
		return this.parseFor(node, null);
	}
	var isLet = this.isLet();
	if (this.type === types$1._var || this.type === types$1._const || isLet) {
		var init$1 = this.startNode(), kind = isLet ? "let" : this.value;
		this.next();
		this.parseVar(init$1, true, kind);
		this.finishNode(init$1, "VariableDeclaration");
		return this.parseForAfterInit(node, init$1, awaitAt);
	}
	var startsWithLet = this.isContextual("let"), isForOf = false;
	var usingKind = this.isUsing(true) ? "using" : this.isAwaitUsing(true) ? "await using" : null;
	if (usingKind) {
		var init$2 = this.startNode();
		this.next();
		if (usingKind === "await using") this.next();
		this.parseVar(init$2, true, usingKind);
		this.finishNode(init$2, "VariableDeclaration");
		return this.parseForAfterInit(node, init$2, awaitAt);
	}
	var containsEsc = this.containsEsc;
	var refDestructuringErrors = new DestructuringErrors();
	var initPos = this.start;
	var init = awaitAt > -1 ? this.parseExprSubscripts(refDestructuringErrors, "await") : this.parseExpression(true, refDestructuringErrors);
	if (this.type === types$1._in || (isForOf = this.options.ecmaVersion >= 6 && this.isContextual("of"))) {
		if (awaitAt > -1) {
			if (this.type === types$1._in) this.unexpected(awaitAt);
			node.await = true;
		} else if (isForOf && this.options.ecmaVersion >= 8) {
			if (init.start === initPos && !containsEsc && init.type === "Identifier" && init.name === "async") this.unexpected();
			else if (this.options.ecmaVersion >= 9) node.await = false;
		}
		if (startsWithLet && isForOf) this.raise(init.start, "The left-hand side of a for-of loop may not start with 'let'.");
		this.toAssignable(init, false, refDestructuringErrors);
		this.checkLValPattern(init);
		return this.parseForIn(node, init);
	} else this.checkExpressionErrors(refDestructuringErrors, true);
	if (awaitAt > -1) this.unexpected(awaitAt);
	return this.parseFor(node, init);
};
pp$8.parseForAfterInit = function(node, init, awaitAt) {
	if ((this.type === types$1._in || this.options.ecmaVersion >= 6 && this.isContextual("of")) && init.declarations.length === 1) {
		if (this.options.ecmaVersion >= 9) {
			if (this.type === types$1._in) {
				if (awaitAt > -1) this.unexpected(awaitAt);
			} else node.await = awaitAt > -1;
		}
		return this.parseForIn(node, init);
	}
	if (awaitAt > -1) this.unexpected(awaitAt);
	return this.parseFor(node, init);
};
pp$8.parseFunctionStatement = function(node, isAsync, declarationPosition) {
	this.next();
	return this.parseFunction(node, FUNC_STATEMENT | (declarationPosition ? 0 : FUNC_HANGING_STATEMENT), false, isAsync);
};
pp$8.parseIfStatement = function(node) {
	this.next();
	node.test = this.parseParenExpression();
	node.consequent = this.parseStatement("if");
	node.alternate = this.eat(types$1._else) ? this.parseStatement("if") : null;
	return this.finishNode(node, "IfStatement");
};
pp$8.parseReturnStatement = function(node) {
	if (!this.inFunction && !this.options.allowReturnOutsideFunction) this.raise(this.start, "'return' outside of function");
	this.next();
	if (this.eat(types$1.semi) || this.insertSemicolon()) node.argument = null;
	else {
		node.argument = this.parseExpression();
		this.semicolon();
	}
	return this.finishNode(node, "ReturnStatement");
};
pp$8.parseSwitchStatement = function(node) {
	this.next();
	node.discriminant = this.parseParenExpression();
	node.cases = [];
	this.expect(types$1.braceL);
	this.labels.push(switchLabel);
	this.enterScope(0);
	var cur;
	for (var sawDefault = false; this.type !== types$1.braceR;) if (this.type === types$1._case || this.type === types$1._default) {
		var isCase = this.type === types$1._case;
		if (cur) this.finishNode(cur, "SwitchCase");
		node.cases.push(cur = this.startNode());
		cur.consequent = [];
		this.next();
		if (isCase) cur.test = this.parseExpression();
		else {
			if (sawDefault) this.raiseRecoverable(this.lastTokStart, "Multiple default clauses");
			sawDefault = true;
			cur.test = null;
		}
		this.expect(types$1.colon);
	} else {
		if (!cur) this.unexpected();
		cur.consequent.push(this.parseStatement(null));
	}
	this.exitScope();
	if (cur) this.finishNode(cur, "SwitchCase");
	this.next();
	this.labels.pop();
	return this.finishNode(node, "SwitchStatement");
};
pp$8.parseThrowStatement = function(node) {
	this.next();
	if (lineBreak.test(this.input.slice(this.lastTokEnd, this.start))) this.raise(this.lastTokEnd, "Illegal newline after throw");
	node.argument = this.parseExpression();
	this.semicolon();
	return this.finishNode(node, "ThrowStatement");
};
var empty$1 = [];
pp$8.parseCatchClauseParam = function() {
	var param = this.parseBindingAtom();
	var simple = param.type === "Identifier";
	this.enterScope(simple ? SCOPE_SIMPLE_CATCH : 0);
	this.checkLValPattern(param, simple ? BIND_SIMPLE_CATCH : BIND_LEXICAL);
	this.expect(types$1.parenR);
	return param;
};
pp$8.parseTryStatement = function(node) {
	this.next();
	node.block = this.parseBlock();
	node.handler = null;
	if (this.type === types$1._catch) {
		var clause = this.startNode();
		this.next();
		if (this.eat(types$1.parenL)) clause.param = this.parseCatchClauseParam();
		else {
			if (this.options.ecmaVersion < 10) this.unexpected();
			clause.param = null;
			this.enterScope(0);
		}
		clause.body = this.parseBlock(false);
		this.exitScope();
		node.handler = this.finishNode(clause, "CatchClause");
	}
	node.finalizer = this.eat(types$1._finally) ? this.parseBlock() : null;
	if (!node.handler && !node.finalizer) this.raise(node.start, "Missing catch or finally clause");
	return this.finishNode(node, "TryStatement");
};
pp$8.parseVarStatement = function(node, kind, allowMissingInitializer) {
	this.next();
	this.parseVar(node, false, kind, allowMissingInitializer);
	this.semicolon();
	return this.finishNode(node, "VariableDeclaration");
};
pp$8.parseWhileStatement = function(node) {
	this.next();
	node.test = this.parseParenExpression();
	this.labels.push(loopLabel);
	node.body = this.parseStatement("while");
	this.labels.pop();
	return this.finishNode(node, "WhileStatement");
};
pp$8.parseWithStatement = function(node) {
	if (this.strict) this.raise(this.start, "'with' in strict mode");
	this.next();
	node.object = this.parseParenExpression();
	node.body = this.parseStatement("with");
	return this.finishNode(node, "WithStatement");
};
pp$8.parseEmptyStatement = function(node) {
	this.next();
	return this.finishNode(node, "EmptyStatement");
};
pp$8.parseLabeledStatement = function(node, maybeName, expr, context) {
	for (var i$1 = 0, list = this.labels; i$1 < list.length; i$1 += 1) if (list[i$1].name === maybeName) this.raise(expr.start, "Label '" + maybeName + "' is already declared");
	var kind = this.type.isLoop ? "loop" : this.type === types$1._switch ? "switch" : null;
	for (var i = this.labels.length - 1; i >= 0; i--) {
		var label$1 = this.labels[i];
		if (label$1.statementStart === node.start) {
			label$1.statementStart = this.start;
			label$1.kind = kind;
		} else break;
	}
	this.labels.push({
		name: maybeName,
		kind,
		statementStart: this.start
	});
	node.body = this.parseStatement(context ? context.indexOf("label") === -1 ? context + "label" : context : "label");
	this.labels.pop();
	node.label = expr;
	return this.finishNode(node, "LabeledStatement");
};
pp$8.parseExpressionStatement = function(node, expr) {
	node.expression = expr;
	this.semicolon();
	return this.finishNode(node, "ExpressionStatement");
};
pp$8.parseBlock = function(createNewLexicalScope, node, exitStrict) {
	if (createNewLexicalScope === void 0) createNewLexicalScope = true;
	if (node === void 0) node = this.startNode();
	node.body = [];
	this.expect(types$1.braceL);
	if (createNewLexicalScope) this.enterScope(0);
	while (this.type !== types$1.braceR) {
		var stmt = this.parseStatement(null);
		node.body.push(stmt);
	}
	if (exitStrict) this.strict = false;
	this.next();
	if (createNewLexicalScope) this.exitScope();
	return this.finishNode(node, "BlockStatement");
};
pp$8.parseFor = function(node, init) {
	node.init = init;
	this.expect(types$1.semi);
	node.test = this.type === types$1.semi ? null : this.parseExpression();
	this.expect(types$1.semi);
	node.update = this.type === types$1.parenR ? null : this.parseExpression();
	this.expect(types$1.parenR);
	node.body = this.parseStatement("for");
	this.exitScope();
	this.labels.pop();
	return this.finishNode(node, "ForStatement");
};
pp$8.parseForIn = function(node, init) {
	var isForIn = this.type === types$1._in;
	this.next();
	if (init.type === "VariableDeclaration" && init.declarations[0].init != null && (!isForIn || this.options.ecmaVersion < 8 || this.strict || init.kind !== "var" || init.declarations[0].id.type !== "Identifier")) this.raise(init.start, (isForIn ? "for-in" : "for-of") + " loop variable declaration may not have an initializer");
	node.left = init;
	node.right = isForIn ? this.parseExpression() : this.parseMaybeAssign();
	this.expect(types$1.parenR);
	node.body = this.parseStatement("for");
	this.exitScope();
	this.labels.pop();
	return this.finishNode(node, isForIn ? "ForInStatement" : "ForOfStatement");
};
pp$8.parseVar = function(node, isFor, kind, allowMissingInitializer) {
	node.declarations = [];
	node.kind = kind;
	for (;;) {
		var decl = this.startNode();
		this.parseVarId(decl, kind);
		if (this.eat(types$1.eq)) decl.init = this.parseMaybeAssign(isFor);
		else if (!allowMissingInitializer && kind === "const" && !(this.type === types$1._in || this.options.ecmaVersion >= 6 && this.isContextual("of"))) this.unexpected();
		else if (!allowMissingInitializer && (kind === "using" || kind === "await using") && this.options.ecmaVersion >= 17 && this.type !== types$1._in && !this.isContextual("of")) this.raise(this.lastTokEnd, "Missing initializer in " + kind + " declaration");
		else if (!allowMissingInitializer && decl.id.type !== "Identifier" && !(isFor && (this.type === types$1._in || this.isContextual("of")))) this.raise(this.lastTokEnd, "Complex binding patterns require an initialization value");
		else decl.init = null;
		node.declarations.push(this.finishNode(decl, "VariableDeclarator"));
		if (!this.eat(types$1.comma)) break;
	}
	return node;
};
pp$8.parseVarId = function(decl, kind) {
	decl.id = kind === "using" || kind === "await using" ? this.parseIdent() : this.parseBindingAtom();
	this.checkLValPattern(decl.id, kind === "var" ? BIND_VAR : BIND_LEXICAL, false);
};
var FUNC_STATEMENT = 1;
var FUNC_HANGING_STATEMENT = 2;
var FUNC_NULLABLE_ID = 4;
pp$8.parseFunction = function(node, statement, allowExpressionBody, isAsync, forInit) {
	this.initFunction(node);
	if (this.options.ecmaVersion >= 9 || this.options.ecmaVersion >= 6 && !isAsync) {
		if (this.type === types$1.star && statement & FUNC_HANGING_STATEMENT) this.unexpected();
		node.generator = this.eat(types$1.star);
	}
	if (this.options.ecmaVersion >= 8) node.async = !!isAsync;
	if (statement & FUNC_STATEMENT) {
		node.id = statement & FUNC_NULLABLE_ID && this.type !== types$1.name ? null : this.parseIdent();
		if (node.id && !(statement & FUNC_HANGING_STATEMENT)) this.checkLValSimple(node.id, this.strict || node.generator || node.async ? this.treatFunctionsAsVar ? BIND_VAR : BIND_LEXICAL : BIND_FUNCTION);
	}
	var oldYieldPos = this.yieldPos, oldAwaitPos = this.awaitPos, oldAwaitIdentPos = this.awaitIdentPos;
	this.yieldPos = 0;
	this.awaitPos = 0;
	this.awaitIdentPos = 0;
	this.enterScope(functionFlags(node.async, node.generator));
	if (!(statement & FUNC_STATEMENT)) node.id = this.type === types$1.name ? this.parseIdent() : null;
	this.parseFunctionParams(node);
	this.parseFunctionBody(node, allowExpressionBody, false, forInit);
	this.yieldPos = oldYieldPos;
	this.awaitPos = oldAwaitPos;
	this.awaitIdentPos = oldAwaitIdentPos;
	return this.finishNode(node, statement & FUNC_STATEMENT ? "FunctionDeclaration" : "FunctionExpression");
};
pp$8.parseFunctionParams = function(node) {
	this.expect(types$1.parenL);
	node.params = this.parseBindingList(types$1.parenR, false, this.options.ecmaVersion >= 8);
	this.checkYieldAwaitInDefaultParams();
};
pp$8.parseClass = function(node, isStatement) {
	this.next();
	var oldStrict = this.strict;
	this.strict = true;
	this.parseClassId(node, isStatement);
	this.parseClassSuper(node);
	var privateNameMap = this.enterClassBody();
	var classBody = this.startNode();
	var hadConstructor = false;
	classBody.body = [];
	this.expect(types$1.braceL);
	while (this.type !== types$1.braceR) {
		var element = this.parseClassElement(node.superClass !== null);
		if (element) {
			classBody.body.push(element);
			if (element.type === "MethodDefinition" && element.kind === "constructor") {
				if (hadConstructor) this.raiseRecoverable(element.start, "Duplicate constructor in the same class");
				hadConstructor = true;
			} else if (element.key && element.key.type === "PrivateIdentifier" && isPrivateNameConflicted(privateNameMap, element)) this.raiseRecoverable(element.key.start, "Identifier '#" + element.key.name + "' has already been declared");
		}
	}
	this.strict = oldStrict;
	this.next();
	node.body = this.finishNode(classBody, "ClassBody");
	this.exitClassBody();
	return this.finishNode(node, isStatement ? "ClassDeclaration" : "ClassExpression");
};
pp$8.parseClassElement = function(constructorAllowsSuper) {
	if (this.eat(types$1.semi)) return null;
	var ecmaVersion = this.options.ecmaVersion;
	var node = this.startNode();
	var keyName = "";
	var isGenerator = false;
	var isAsync = false;
	var kind = "method";
	var isStatic = false;
	if (this.eatContextual("static")) {
		if (ecmaVersion >= 13 && this.eat(types$1.braceL)) {
			this.parseClassStaticBlock(node);
			return node;
		}
		if (this.isClassElementNameStart() || this.type === types$1.star) isStatic = true;
		else keyName = "static";
	}
	node.static = isStatic;
	if (!keyName && ecmaVersion >= 8 && this.eatContextual("async")) {
		if ((this.isClassElementNameStart() || this.type === types$1.star) && !this.canInsertSemicolon()) isAsync = true;
		else keyName = "async";
	}
	if (!keyName && (ecmaVersion >= 9 || !isAsync) && this.eat(types$1.star)) isGenerator = true;
	if (!keyName && !isAsync && !isGenerator) {
		var lastValue = this.value;
		if (this.eatContextual("get") || this.eatContextual("set")) {
			if (this.isClassElementNameStart()) kind = lastValue;
			else keyName = lastValue;
		}
	}
	if (keyName) {
		node.computed = false;
		node.key = this.startNodeAt(this.lastTokStart, this.lastTokStartLoc);
		node.key.name = keyName;
		this.finishNode(node.key, "Identifier");
	} else this.parseClassElementName(node);
	if (ecmaVersion < 13 || this.type === types$1.parenL || kind !== "method" || isGenerator || isAsync) {
		var isConstructor = !node.static && checkKeyName(node, "constructor");
		var allowsDirectSuper = isConstructor && constructorAllowsSuper;
		if (isConstructor && kind !== "method") this.raise(node.key.start, "Constructor can't have get/set modifier");
		node.kind = isConstructor ? "constructor" : kind;
		this.parseClassMethod(node, isGenerator, isAsync, allowsDirectSuper);
	} else this.parseClassField(node);
	return node;
};
pp$8.isClassElementNameStart = function() {
	return this.type === types$1.name || this.type === types$1.privateId || this.type === types$1.num || this.type === types$1.string || this.type === types$1.bracketL || this.type.keyword;
};
pp$8.parseClassElementName = function(element) {
	if (this.type === types$1.privateId) {
		if (this.value === "constructor") this.raise(this.start, "Classes can't have an element named '#constructor'");
		element.computed = false;
		element.key = this.parsePrivateIdent();
	} else this.parsePropertyName(element);
};
pp$8.parseClassMethod = function(method, isGenerator, isAsync, allowsDirectSuper) {
	var key = method.key;
	if (method.kind === "constructor") {
		if (isGenerator) this.raise(key.start, "Constructor can't be a generator");
		if (isAsync) this.raise(key.start, "Constructor can't be an async method");
	} else if (method.static && checkKeyName(method, "prototype")) this.raise(key.start, "Classes may not have a static property named prototype");
	var value = method.value = this.parseMethod(isGenerator, isAsync, allowsDirectSuper);
	if (method.kind === "get" && value.params.length !== 0) this.raiseRecoverable(value.start, "getter should have no params");
	if (method.kind === "set" && value.params.length !== 1) this.raiseRecoverable(value.start, "setter should have exactly one param");
	if (method.kind === "set" && value.params[0].type === "RestElement") this.raiseRecoverable(value.params[0].start, "Setter cannot use rest params");
	return this.finishNode(method, "MethodDefinition");
};
pp$8.parseClassField = function(field) {
	if (checkKeyName(field, "constructor")) this.raise(field.key.start, "Classes can't have a field named 'constructor'");
	else if (field.static && checkKeyName(field, "prototype")) this.raise(field.key.start, "Classes can't have a static field named 'prototype'");
	if (this.eat(types$1.eq)) {
		this.enterScope(SCOPE_CLASS_FIELD_INIT | SCOPE_SUPER);
		field.value = this.parseMaybeAssign();
		this.exitScope();
	} else field.value = null;
	this.semicolon();
	return this.finishNode(field, "PropertyDefinition");
};
pp$8.parseClassStaticBlock = function(node) {
	node.body = [];
	var oldLabels = this.labels;
	this.labels = [];
	this.enterScope(SCOPE_CLASS_STATIC_BLOCK | SCOPE_SUPER);
	while (this.type !== types$1.braceR) {
		var stmt = this.parseStatement(null);
		node.body.push(stmt);
	}
	this.next();
	this.exitScope();
	this.labels = oldLabels;
	return this.finishNode(node, "StaticBlock");
};
pp$8.parseClassId = function(node, isStatement) {
	if (this.type === types$1.name) {
		node.id = this.parseIdent();
		if (isStatement) this.checkLValSimple(node.id, BIND_LEXICAL, false);
	} else {
		if (isStatement === true) this.unexpected();
		node.id = null;
	}
};
pp$8.parseClassSuper = function(node) {
	node.superClass = this.eat(types$1._extends) ? this.parseExprSubscripts(null, false) : null;
};
pp$8.enterClassBody = function() {
	var element = {
		declared: Object.create(null),
		used: []
	};
	this.privateNameStack.push(element);
	return element.declared;
};
pp$8.exitClassBody = function() {
	var ref = this.privateNameStack.pop();
	var declared = ref.declared;
	var used = ref.used;
	if (!this.options.checkPrivateFields) return;
	var len = this.privateNameStack.length;
	var parent = len === 0 ? null : this.privateNameStack[len - 1];
	for (var i = 0; i < used.length; ++i) {
		var id = used[i];
		if (!hasOwn(declared, id.name)) {
			if (parent) parent.used.push(id);
			else this.raiseRecoverable(id.start, "Private field '#" + id.name + "' must be declared in an enclosing class");
		}
	}
};
function isPrivateNameConflicted(privateNameMap, element) {
	var name = element.key.name;
	var curr = privateNameMap[name];
	var next = "true";
	if (element.type === "MethodDefinition" && (element.kind === "get" || element.kind === "set")) next = (element.static ? "s" : "i") + element.kind;
	if (curr === "iget" && next === "iset" || curr === "iset" && next === "iget" || curr === "sget" && next === "sset" || curr === "sset" && next === "sget") {
		privateNameMap[name] = "true";
		return false;
	} else if (!curr) {
		privateNameMap[name] = next;
		return false;
	} else return true;
}
function checkKeyName(node, name) {
	var computed = node.computed;
	var key = node.key;
	return !computed && (key.type === "Identifier" && key.name === name || key.type === "Literal" && key.value === name);
}
pp$8.parseExportAllDeclaration = function(node, exports) {
	if (this.options.ecmaVersion >= 11) {
		if (this.eatContextual("as")) {
			node.exported = this.parseModuleExportName();
			this.checkExport(exports, node.exported, this.lastTokStart);
		} else node.exported = null;
	}
	this.expectContextual("from");
	if (this.type !== types$1.string) this.unexpected();
	node.source = this.parseExprAtom();
	if (this.options.ecmaVersion >= 16) node.attributes = this.parseWithClause();
	this.semicolon();
	return this.finishNode(node, "ExportAllDeclaration");
};
pp$8.parseExport = function(node, exports) {
	this.next();
	if (this.eat(types$1.star)) return this.parseExportAllDeclaration(node, exports);
	if (this.eat(types$1._default)) {
		this.checkExport(exports, "default", this.lastTokStart);
		node.declaration = this.parseExportDefaultDeclaration();
		return this.finishNode(node, "ExportDefaultDeclaration");
	}
	if (this.shouldParseExportStatement()) {
		node.declaration = this.parseExportDeclaration(node);
		if (node.declaration.type === "VariableDeclaration") this.checkVariableExport(exports, node.declaration.declarations);
		else this.checkExport(exports, node.declaration.id, node.declaration.id.start);
		node.specifiers = [];
		node.source = null;
		if (this.options.ecmaVersion >= 16) node.attributes = [];
	} else {
		node.declaration = null;
		node.specifiers = this.parseExportSpecifiers(exports);
		if (this.eatContextual("from")) {
			if (this.type !== types$1.string) this.unexpected();
			node.source = this.parseExprAtom();
			if (this.options.ecmaVersion >= 16) node.attributes = this.parseWithClause();
		} else {
			for (var i = 0, list = node.specifiers; i < list.length; i += 1) {
				var spec = list[i];
				this.checkUnreserved(spec.local);
				this.checkLocalExport(spec.local);
				if (spec.local.type === "Literal") this.raise(spec.local.start, "A string literal cannot be used as an exported binding without `from`.");
			}
			node.source = null;
			if (this.options.ecmaVersion >= 16) node.attributes = [];
		}
		this.semicolon();
	}
	return this.finishNode(node, "ExportNamedDeclaration");
};
pp$8.parseExportDeclaration = function(node) {
	return this.parseStatement(null);
};
pp$8.parseExportDefaultDeclaration = function() {
	var isAsync;
	if (this.type === types$1._function || (isAsync = this.isAsyncFunction())) {
		var fNode = this.startNode();
		this.next();
		if (isAsync) this.next();
		return this.parseFunction(fNode, FUNC_STATEMENT | FUNC_NULLABLE_ID, false, isAsync);
	} else if (this.type === types$1._class) {
		var cNode = this.startNode();
		return this.parseClass(cNode, "nullableID");
	} else {
		var declaration = this.parseMaybeAssign();
		this.semicolon();
		return declaration;
	}
};
pp$8.checkExport = function(exports, name, pos) {
	if (!exports) return;
	if (typeof name !== "string") name = name.type === "Identifier" ? name.name : name.value;
	if (hasOwn(exports, name)) this.raiseRecoverable(pos, "Duplicate export '" + name + "'");
	exports[name] = true;
};
pp$8.checkPatternExport = function(exports, pat) {
	var type = pat.type;
	if (type === "Identifier") this.checkExport(exports, pat, pat.start);
	else if (type === "ObjectPattern") for (var i = 0, list = pat.properties; i < list.length; i += 1) {
		var prop = list[i];
		this.checkPatternExport(exports, prop);
	}
	else if (type === "ArrayPattern") for (var i$1 = 0, list$1 = pat.elements; i$1 < list$1.length; i$1 += 1) {
		var elt = list$1[i$1];
		if (elt) this.checkPatternExport(exports, elt);
	}
	else if (type === "Property") this.checkPatternExport(exports, pat.value);
	else if (type === "AssignmentPattern") this.checkPatternExport(exports, pat.left);
	else if (type === "RestElement") this.checkPatternExport(exports, pat.argument);
};
pp$8.checkVariableExport = function(exports, decls) {
	if (!exports) return;
	for (var i = 0, list = decls; i < list.length; i += 1) {
		var decl = list[i];
		this.checkPatternExport(exports, decl.id);
	}
};
pp$8.shouldParseExportStatement = function() {
	return this.type.keyword === "var" || this.type.keyword === "const" || this.type.keyword === "class" || this.type.keyword === "function" || this.isLet() || this.isAsyncFunction();
};
pp$8.parseExportSpecifier = function(exports) {
	var node = this.startNode();
	node.local = this.parseModuleExportName();
	node.exported = this.eatContextual("as") ? this.parseModuleExportName() : node.local;
	this.checkExport(exports, node.exported, node.exported.start);
	return this.finishNode(node, "ExportSpecifier");
};
pp$8.parseExportSpecifiers = function(exports) {
	var nodes = [], first = true;
	this.expect(types$1.braceL);
	while (!this.eat(types$1.braceR)) {
		if (!first) {
			this.expect(types$1.comma);
			if (this.afterTrailingComma(types$1.braceR)) break;
		} else first = false;
		nodes.push(this.parseExportSpecifier(exports));
	}
	return nodes;
};
pp$8.parseImport = function(node) {
	this.next();
	if (this.type === types$1.string) {
		node.specifiers = empty$1;
		node.source = this.parseExprAtom();
	} else {
		node.specifiers = this.parseImportSpecifiers();
		this.expectContextual("from");
		node.source = this.type === types$1.string ? this.parseExprAtom() : this.unexpected();
	}
	if (this.options.ecmaVersion >= 16) node.attributes = this.parseWithClause();
	this.semicolon();
	return this.finishNode(node, "ImportDeclaration");
};
pp$8.parseImportSpecifier = function() {
	var node = this.startNode();
	node.imported = this.parseModuleExportName();
	if (this.eatContextual("as")) node.local = this.parseIdent();
	else {
		this.checkUnreserved(node.imported);
		node.local = node.imported;
	}
	this.checkLValSimple(node.local, BIND_LEXICAL);
	return this.finishNode(node, "ImportSpecifier");
};
pp$8.parseImportDefaultSpecifier = function() {
	var node = this.startNode();
	node.local = this.parseIdent();
	this.checkLValSimple(node.local, BIND_LEXICAL);
	return this.finishNode(node, "ImportDefaultSpecifier");
};
pp$8.parseImportNamespaceSpecifier = function() {
	var node = this.startNode();
	this.next();
	this.expectContextual("as");
	node.local = this.parseIdent();
	this.checkLValSimple(node.local, BIND_LEXICAL);
	return this.finishNode(node, "ImportNamespaceSpecifier");
};
pp$8.parseImportSpecifiers = function() {
	var nodes = [], first = true;
	if (this.type === types$1.name) {
		nodes.push(this.parseImportDefaultSpecifier());
		if (!this.eat(types$1.comma)) return nodes;
	}
	if (this.type === types$1.star) {
		nodes.push(this.parseImportNamespaceSpecifier());
		return nodes;
	}
	this.expect(types$1.braceL);
	while (!this.eat(types$1.braceR)) {
		if (!first) {
			this.expect(types$1.comma);
			if (this.afterTrailingComma(types$1.braceR)) break;
		} else first = false;
		nodes.push(this.parseImportSpecifier());
	}
	return nodes;
};
pp$8.parseWithClause = function() {
	var nodes = [];
	if (!this.eat(types$1._with)) return nodes;
	this.expect(types$1.braceL);
	var attributeKeys = {};
	var first = true;
	while (!this.eat(types$1.braceR)) {
		if (!first) {
			this.expect(types$1.comma);
			if (this.afterTrailingComma(types$1.braceR)) break;
		} else first = false;
		var attr = this.parseImportAttribute();
		var keyName = attr.key.type === "Identifier" ? attr.key.name : attr.key.value;
		if (hasOwn(attributeKeys, keyName)) this.raiseRecoverable(attr.key.start, "Duplicate attribute key '" + keyName + "'");
		attributeKeys[keyName] = true;
		nodes.push(attr);
	}
	return nodes;
};
pp$8.parseImportAttribute = function() {
	var node = this.startNode();
	node.key = this.type === types$1.string ? this.parseExprAtom() : this.parseIdent(this.options.allowReserved !== "never");
	this.expect(types$1.colon);
	if (this.type !== types$1.string) this.unexpected();
	node.value = this.parseExprAtom();
	return this.finishNode(node, "ImportAttribute");
};
pp$8.parseModuleExportName = function() {
	if (this.options.ecmaVersion >= 13 && this.type === types$1.string) {
		var stringLiteral = this.parseLiteral(this.value);
		if (loneSurrogate.test(stringLiteral.value)) this.raise(stringLiteral.start, "An export name cannot include a lone surrogate.");
		return stringLiteral;
	}
	return this.parseIdent(true);
};
pp$8.adaptDirectivePrologue = function(statements) {
	for (var i = 0; i < statements.length && this.isDirectiveCandidate(statements[i]); ++i) statements[i].directive = statements[i].expression.raw.slice(1, -1);
};
pp$8.isDirectiveCandidate = function(statement) {
	return this.options.ecmaVersion >= 5 && statement.type === "ExpressionStatement" && statement.expression.type === "Literal" && typeof statement.expression.value === "string" && (this.input[statement.start] === "\"" || this.input[statement.start] === "'");
};
var pp$7 = Parser.prototype;
pp$7.toAssignable = function(node, isBinding, refDestructuringErrors) {
	if (this.options.ecmaVersion >= 6 && node) switch (node.type) {
		case "Identifier":
			if (this.inAsync && node.name === "await") this.raise(node.start, "Cannot use 'await' as identifier inside an async function");
			break;
		case "ObjectPattern":
		case "ArrayPattern":
		case "AssignmentPattern":
		case "RestElement": break;
		case "ObjectExpression":
			node.type = "ObjectPattern";
			if (refDestructuringErrors) this.checkPatternErrors(refDestructuringErrors, true);
			for (var i = 0, list = node.properties; i < list.length; i += 1) {
				var prop = list[i];
				this.toAssignable(prop, isBinding);
				if (prop.type === "RestElement" && (prop.argument.type === "ArrayPattern" || prop.argument.type === "ObjectPattern")) this.raise(prop.argument.start, "Unexpected token");
			}
			break;
		case "Property":
			if (node.kind !== "init") this.raise(node.key.start, "Object pattern can't contain getter or setter");
			this.toAssignable(node.value, isBinding);
			break;
		case "ArrayExpression":
			node.type = "ArrayPattern";
			if (refDestructuringErrors) this.checkPatternErrors(refDestructuringErrors, true);
			this.toAssignableList(node.elements, isBinding);
			break;
		case "SpreadElement":
			node.type = "RestElement";
			this.toAssignable(node.argument, isBinding);
			if (node.argument.type === "AssignmentPattern") this.raise(node.argument.start, "Rest elements cannot have a default value");
			break;
		case "AssignmentExpression":
			if (node.operator !== "=") this.raise(node.left.end, "Only '=' operator can be used for specifying default value.");
			node.type = "AssignmentPattern";
			delete node.operator;
			this.toAssignable(node.left, isBinding);
			break;
		case "ParenthesizedExpression":
			this.toAssignable(node.expression, isBinding, refDestructuringErrors);
			break;
		case "ChainExpression":
			this.raiseRecoverable(node.start, "Optional chaining cannot appear in left-hand side");
			break;
		case "MemberExpression": if (!isBinding) break;
		default: this.raise(node.start, "Assigning to rvalue");
	}
	else if (refDestructuringErrors) this.checkPatternErrors(refDestructuringErrors, true);
	return node;
};
pp$7.toAssignableList = function(exprList, isBinding) {
	var end = exprList.length;
	for (var i = 0; i < end; i++) {
		var elt = exprList[i];
		if (elt) this.toAssignable(elt, isBinding);
	}
	if (end) {
		var last = exprList[end - 1];
		if (this.options.ecmaVersion === 6 && isBinding && last && last.type === "RestElement" && last.argument.type !== "Identifier") this.unexpected(last.argument.start);
	}
	return exprList;
};
pp$7.parseSpread = function(refDestructuringErrors) {
	var node = this.startNode();
	this.next();
	node.argument = this.parseMaybeAssign(false, refDestructuringErrors);
	return this.finishNode(node, "SpreadElement");
};
pp$7.parseRestBinding = function() {
	var node = this.startNode();
	this.next();
	if (this.options.ecmaVersion === 6 && this.type !== types$1.name) this.unexpected();
	node.argument = this.parseBindingAtom();
	return this.finishNode(node, "RestElement");
};
pp$7.parseBindingAtom = function() {
	if (this.options.ecmaVersion >= 6) switch (this.type) {
		case types$1.bracketL:
			var node = this.startNode();
			this.next();
			node.elements = this.parseBindingList(types$1.bracketR, true, true);
			return this.finishNode(node, "ArrayPattern");
		case types$1.braceL: return this.parseObj(true);
	}
	return this.parseIdent();
};
pp$7.parseBindingList = function(close, allowEmpty, allowTrailingComma, allowModifiers) {
	var elts = [], first = true;
	while (!this.eat(close)) {
		if (first) first = false;
		else this.expect(types$1.comma);
		if (allowEmpty && this.type === types$1.comma) elts.push(null);
		else if (allowTrailingComma && this.afterTrailingComma(close)) break;
		else if (this.type === types$1.ellipsis) {
			var rest = this.parseRestBinding();
			this.parseBindingListItem(rest);
			elts.push(rest);
			if (this.type === types$1.comma) this.raiseRecoverable(this.start, "Comma is not permitted after the rest element");
			this.expect(close);
			break;
		} else elts.push(this.parseAssignableListItem(allowModifiers));
	}
	return elts;
};
pp$7.parseAssignableListItem = function(allowModifiers) {
	var elem = this.parseMaybeDefault(this.start, this.startLoc);
	this.parseBindingListItem(elem);
	return elem;
};
pp$7.parseBindingListItem = function(param) {
	return param;
};
pp$7.parseMaybeDefault = function(startPos, startLoc, left) {
	left = left || this.parseBindingAtom();
	if (this.options.ecmaVersion < 6 || !this.eat(types$1.eq)) return left;
	var node = this.startNodeAt(startPos, startLoc);
	node.left = left;
	node.right = this.parseMaybeAssign();
	return this.finishNode(node, "AssignmentPattern");
};
pp$7.checkLValSimple = function(expr, bindingType, checkClashes) {
	if (bindingType === void 0) bindingType = BIND_NONE;
	var isBind = bindingType !== BIND_NONE;
	switch (expr.type) {
		case "Identifier":
			if (this.strict && this.reservedWordsStrictBind.test(expr.name)) this.raiseRecoverable(expr.start, (isBind ? "Binding " : "Assigning to ") + expr.name + " in strict mode");
			if (isBind) {
				if (bindingType === BIND_LEXICAL && expr.name === "let") this.raiseRecoverable(expr.start, "let is disallowed as a lexically bound name");
				if (checkClashes) {
					if (hasOwn(checkClashes, expr.name)) this.raiseRecoverable(expr.start, "Argument name clash");
					checkClashes[expr.name] = true;
				}
				if (bindingType !== BIND_OUTSIDE) this.declareName(expr.name, bindingType, expr.start);
			}
			break;
		case "ChainExpression":
			this.raiseRecoverable(expr.start, "Optional chaining cannot appear in left-hand side");
			break;
		case "MemberExpression":
			if (isBind) this.raiseRecoverable(expr.start, "Binding member expression");
			break;
		case "ParenthesizedExpression":
			if (isBind) this.raiseRecoverable(expr.start, "Binding parenthesized expression");
			return this.checkLValSimple(expr.expression, bindingType, checkClashes);
		default: this.raise(expr.start, (isBind ? "Binding" : "Assigning to") + " rvalue");
	}
};
pp$7.checkLValPattern = function(expr, bindingType, checkClashes) {
	if (bindingType === void 0) bindingType = BIND_NONE;
	switch (expr.type) {
		case "ObjectPattern":
			for (var i = 0, list = expr.properties; i < list.length; i += 1) {
				var prop = list[i];
				this.checkLValInnerPattern(prop, bindingType, checkClashes);
			}
			break;
		case "ArrayPattern":
			for (var i$1 = 0, list$1 = expr.elements; i$1 < list$1.length; i$1 += 1) {
				var elem = list$1[i$1];
				if (elem) this.checkLValInnerPattern(elem, bindingType, checkClashes);
			}
			break;
		default: this.checkLValSimple(expr, bindingType, checkClashes);
	}
};
pp$7.checkLValInnerPattern = function(expr, bindingType, checkClashes) {
	if (bindingType === void 0) bindingType = BIND_NONE;
	switch (expr.type) {
		case "Property":
			this.checkLValInnerPattern(expr.value, bindingType, checkClashes);
			break;
		case "AssignmentPattern":
			this.checkLValPattern(expr.left, bindingType, checkClashes);
			break;
		case "RestElement":
			this.checkLValPattern(expr.argument, bindingType, checkClashes);
			break;
		default: this.checkLValPattern(expr, bindingType, checkClashes);
	}
};
var TokContext = function TokContext(token, isExpr, preserveSpace, override, generator) {
	this.token = token;
	this.isExpr = !!isExpr;
	this.preserveSpace = !!preserveSpace;
	this.override = override;
	this.generator = !!generator;
};
var types$2 = {
	b_stat: new TokContext("{", false),
	b_expr: new TokContext("{", true),
	b_tmpl: new TokContext("${", false),
	p_stat: new TokContext("(", false),
	p_expr: new TokContext("(", true),
	q_tmpl: new TokContext("`", true, true, function(p) {
		return p.tryReadTemplateToken();
	}),
	f_stat: new TokContext("function", false),
	f_expr: new TokContext("function", true),
	f_expr_gen: new TokContext("function", true, false, null, true),
	f_gen: new TokContext("function", false, false, null, true)
};
var pp$6 = Parser.prototype;
pp$6.initialContext = function() {
	return [types$2.b_stat];
};
pp$6.curContext = function() {
	return this.context[this.context.length - 1];
};
pp$6.braceIsBlock = function(prevType) {
	var parent = this.curContext();
	if (parent === types$2.f_expr || parent === types$2.f_stat) return true;
	if (prevType === types$1.colon && (parent === types$2.b_stat || parent === types$2.b_expr)) return !parent.isExpr;
	if (prevType === types$1._return || prevType === types$1.name && this.exprAllowed) return lineBreak.test(this.input.slice(this.lastTokEnd, this.start));
	if (prevType === types$1._else || prevType === types$1.semi || prevType === types$1.eof || prevType === types$1.parenR || prevType === types$1.arrow) return true;
	if (prevType === types$1.braceL) return parent === types$2.b_stat;
	if (prevType === types$1._var || prevType === types$1._const || prevType === types$1.name) return false;
	return !this.exprAllowed;
};
pp$6.inGeneratorContext = function() {
	for (var i = this.context.length - 1; i >= 1; i--) {
		var context = this.context[i];
		if (context.token === "function") return context.generator;
	}
	return false;
};
pp$6.updateContext = function(prevType) {
	var update, type = this.type;
	if (type.keyword && prevType === types$1.dot) this.exprAllowed = false;
	else if (update = type.updateContext) update.call(this, prevType);
	else this.exprAllowed = type.beforeExpr;
};
pp$6.overrideContext = function(tokenCtx) {
	if (this.curContext() !== tokenCtx) this.context[this.context.length - 1] = tokenCtx;
};
types$1.parenR.updateContext = types$1.braceR.updateContext = function() {
	if (this.context.length === 1) {
		this.exprAllowed = true;
		return;
	}
	var out = this.context.pop();
	if (out === types$2.b_stat && this.curContext().token === "function") out = this.context.pop();
	this.exprAllowed = !out.isExpr;
};
types$1.braceL.updateContext = function(prevType) {
	this.context.push(this.braceIsBlock(prevType) ? types$2.b_stat : types$2.b_expr);
	this.exprAllowed = true;
};
types$1.dollarBraceL.updateContext = function() {
	this.context.push(types$2.b_tmpl);
	this.exprAllowed = true;
};
types$1.parenL.updateContext = function(prevType) {
	var statementParens = prevType === types$1._if || prevType === types$1._for || prevType === types$1._with || prevType === types$1._while;
	this.context.push(statementParens ? types$2.p_stat : types$2.p_expr);
	this.exprAllowed = true;
};
types$1.incDec.updateContext = function() {};
types$1._function.updateContext = types$1._class.updateContext = function(prevType) {
	if (prevType.beforeExpr && prevType !== types$1._else && !(prevType === types$1.semi && this.curContext() !== types$2.p_stat) && !(prevType === types$1._return && lineBreak.test(this.input.slice(this.lastTokEnd, this.start))) && !((prevType === types$1.colon || prevType === types$1.braceL) && this.curContext() === types$2.b_stat)) this.context.push(types$2.f_expr);
	else this.context.push(types$2.f_stat);
	this.exprAllowed = false;
};
types$1.colon.updateContext = function() {
	if (this.curContext().token === "function") this.context.pop();
	this.exprAllowed = true;
};
types$1.backQuote.updateContext = function() {
	if (this.curContext() === types$2.q_tmpl) this.context.pop();
	else this.context.push(types$2.q_tmpl);
	this.exprAllowed = false;
};
types$1.star.updateContext = function(prevType) {
	if (prevType === types$1._function) {
		var index = this.context.length - 1;
		if (this.context[index] === types$2.f_expr) this.context[index] = types$2.f_expr_gen;
		else this.context[index] = types$2.f_gen;
	}
	this.exprAllowed = true;
};
types$1.name.updateContext = function(prevType) {
	var allowed = false;
	if (this.options.ecmaVersion >= 6 && prevType !== types$1.dot) {
		if (this.value === "of" && !this.exprAllowed || this.value === "yield" && this.inGeneratorContext()) allowed = true;
	}
	this.exprAllowed = allowed;
};
var pp$5 = Parser.prototype;
pp$5.checkPropClash = function(prop, propHash, refDestructuringErrors) {
	if (this.options.ecmaVersion >= 9 && prop.type === "SpreadElement") return;
	if (this.options.ecmaVersion >= 6 && (prop.computed || prop.method || prop.shorthand)) return;
	var key = prop.key;
	var name;
	switch (key.type) {
		case "Identifier":
			name = key.name;
			break;
		case "Literal":
			name = String(key.value);
			break;
		default: return;
	}
	var kind = prop.kind;
	if (this.options.ecmaVersion >= 6) {
		if (name === "__proto__" && kind === "init") {
			if (propHash.proto) {
				if (refDestructuringErrors) {
					if (refDestructuringErrors.doubleProto < 0) refDestructuringErrors.doubleProto = key.start;
				} else this.raiseRecoverable(key.start, "Redefinition of __proto__ property");
			}
			propHash.proto = true;
		}
		return;
	}
	name = "$" + name;
	var other = propHash[name];
	if (other) {
		var redefinition;
		if (kind === "init") redefinition = this.strict && other.init || other.get || other.set;
		else redefinition = other.init || other[kind];
		if (redefinition) this.raiseRecoverable(key.start, "Redefinition of property");
	} else other = propHash[name] = {
		init: false,
		get: false,
		set: false
	};
	other[kind] = true;
};
pp$5.parseExpression = function(forInit, refDestructuringErrors) {
	var startPos = this.start, startLoc = this.startLoc;
	var expr = this.parseMaybeAssign(forInit, refDestructuringErrors);
	if (this.type === types$1.comma) {
		var node = this.startNodeAt(startPos, startLoc);
		node.expressions = [expr];
		while (this.eat(types$1.comma)) node.expressions.push(this.parseMaybeAssign(forInit, refDestructuringErrors));
		return this.finishNode(node, "SequenceExpression");
	}
	return expr;
};
pp$5.parseMaybeAssign = function(forInit, refDestructuringErrors, afterLeftParse) {
	if (this.isContextual("yield")) {
		if (this.inGenerator) return this.parseYield(forInit);
		else this.exprAllowed = false;
	}
	var ownDestructuringErrors = false, oldParenAssign = -1, oldTrailingComma = -1, oldDoubleProto = -1;
	if (refDestructuringErrors) {
		oldParenAssign = refDestructuringErrors.parenthesizedAssign;
		oldTrailingComma = refDestructuringErrors.trailingComma;
		oldDoubleProto = refDestructuringErrors.doubleProto;
		refDestructuringErrors.parenthesizedAssign = refDestructuringErrors.trailingComma = -1;
	} else {
		refDestructuringErrors = new DestructuringErrors();
		ownDestructuringErrors = true;
	}
	var startPos = this.start, startLoc = this.startLoc;
	if (this.type === types$1.parenL || this.type === types$1.name) {
		this.potentialArrowAt = this.start;
		this.potentialArrowInForAwait = forInit === "await";
	}
	var left = this.parseMaybeConditional(forInit, refDestructuringErrors);
	if (afterLeftParse) left = afterLeftParse.call(this, left, startPos, startLoc);
	if (this.type.isAssign) {
		var node = this.startNodeAt(startPos, startLoc);
		node.operator = this.value;
		if (this.type === types$1.eq) left = this.toAssignable(left, false, refDestructuringErrors);
		if (!ownDestructuringErrors) refDestructuringErrors.parenthesizedAssign = refDestructuringErrors.trailingComma = refDestructuringErrors.doubleProto = -1;
		if (refDestructuringErrors.shorthandAssign >= left.start) refDestructuringErrors.shorthandAssign = -1;
		if (this.type === types$1.eq) this.checkLValPattern(left);
		else this.checkLValSimple(left);
		node.left = left;
		this.next();
		node.right = this.parseMaybeAssign(forInit);
		if (oldDoubleProto > -1) refDestructuringErrors.doubleProto = oldDoubleProto;
		return this.finishNode(node, "AssignmentExpression");
	} else if (ownDestructuringErrors) this.checkExpressionErrors(refDestructuringErrors, true);
	if (oldParenAssign > -1) refDestructuringErrors.parenthesizedAssign = oldParenAssign;
	if (oldTrailingComma > -1) refDestructuringErrors.trailingComma = oldTrailingComma;
	return left;
};
pp$5.parseMaybeConditional = function(forInit, refDestructuringErrors) {
	var startPos = this.start, startLoc = this.startLoc;
	var expr = this.parseExprOps(forInit, refDestructuringErrors);
	if (this.checkExpressionErrors(refDestructuringErrors)) return expr;
	if (this.eat(types$1.question)) {
		var node = this.startNodeAt(startPos, startLoc);
		node.test = expr;
		node.consequent = this.parseMaybeAssign();
		this.expect(types$1.colon);
		node.alternate = this.parseMaybeAssign(forInit);
		return this.finishNode(node, "ConditionalExpression");
	}
	return expr;
};
pp$5.parseExprOps = function(forInit, refDestructuringErrors) {
	var startPos = this.start, startLoc = this.startLoc;
	var expr = this.parseMaybeUnary(refDestructuringErrors, false, false, forInit);
	if (this.checkExpressionErrors(refDestructuringErrors)) return expr;
	return expr.start === startPos && expr.type === "ArrowFunctionExpression" ? expr : this.parseExprOp(expr, startPos, startLoc, -1, forInit);
};
pp$5.parseExprOp = function(left, leftStartPos, leftStartLoc, minPrec, forInit) {
	var prec = this.type.binop;
	if (prec != null && (!forInit || this.type !== types$1._in)) {
		if (prec > minPrec) {
			var logical = this.type === types$1.logicalOR || this.type === types$1.logicalAND;
			var coalesce = this.type === types$1.coalesce;
			if (coalesce) prec = types$1.logicalAND.binop;
			var op = this.value;
			this.next();
			var startPos = this.start, startLoc = this.startLoc;
			var right = this.parseExprOp(this.parseMaybeUnary(null, false, false, forInit), startPos, startLoc, prec, forInit);
			var node = this.buildBinary(leftStartPos, leftStartLoc, left, right, op, logical || coalesce);
			if (logical && this.type === types$1.coalesce || coalesce && (this.type === types$1.logicalOR || this.type === types$1.logicalAND)) this.raiseRecoverable(this.start, "Logical expressions and coalesce expressions cannot be mixed. Wrap either by parentheses");
			return this.parseExprOp(node, leftStartPos, leftStartLoc, minPrec, forInit);
		}
	}
	return left;
};
pp$5.buildBinary = function(startPos, startLoc, left, right, op, logical) {
	if (right.type === "PrivateIdentifier") this.raise(right.start, "Private identifier can only be left side of binary expression");
	var node = this.startNodeAt(startPos, startLoc);
	node.left = left;
	node.operator = op;
	node.right = right;
	return this.finishNode(node, logical ? "LogicalExpression" : "BinaryExpression");
};
pp$5.parseMaybeUnary = function(refDestructuringErrors, sawUnary, incDec, forInit) {
	var startPos = this.start, startLoc = this.startLoc, expr;
	if (this.isContextual("await") && this.canAwait) {
		expr = this.parseAwait(forInit);
		sawUnary = true;
	} else if (this.type.prefix) {
		var node = this.startNode(), update = this.type === types$1.incDec;
		node.operator = this.value;
		node.prefix = true;
		this.next();
		node.argument = this.parseMaybeUnary(null, true, update, forInit);
		this.checkExpressionErrors(refDestructuringErrors, true);
		if (update) this.checkLValSimple(node.argument);
		else if (this.strict && node.operator === "delete" && isLocalVariableAccess(node.argument)) this.raiseRecoverable(node.start, "Deleting local variable in strict mode");
		else if (node.operator === "delete" && isPrivateFieldAccess(node.argument)) this.raiseRecoverable(node.start, "Private fields can not be deleted");
		else sawUnary = true;
		expr = this.finishNode(node, update ? "UpdateExpression" : "UnaryExpression");
	} else if (!sawUnary && this.type === types$1.privateId) {
		if ((forInit || this.privateNameStack.length === 0) && this.options.checkPrivateFields) this.unexpected();
		expr = this.parsePrivateIdent();
		if (this.type !== types$1._in) this.unexpected();
	} else {
		expr = this.parseExprSubscripts(refDestructuringErrors, forInit);
		if (this.checkExpressionErrors(refDestructuringErrors)) return expr;
		while (this.type.postfix && !this.canInsertSemicolon()) {
			var node$1 = this.startNodeAt(startPos, startLoc);
			node$1.operator = this.value;
			node$1.prefix = false;
			node$1.argument = expr;
			this.checkLValSimple(expr);
			this.next();
			expr = this.finishNode(node$1, "UpdateExpression");
		}
	}
	if (!incDec && this.eat(types$1.starstar)) {
		if (sawUnary) this.unexpected(this.lastTokStart);
		else return this.buildBinary(startPos, startLoc, expr, this.parseMaybeUnary(null, false, false, forInit), "**", false);
	} else return expr;
};
function isLocalVariableAccess(node) {
	return node.type === "Identifier" || node.type === "ParenthesizedExpression" && isLocalVariableAccess(node.expression);
}
function isPrivateFieldAccess(node) {
	return node.type === "MemberExpression" && node.property.type === "PrivateIdentifier" || node.type === "ChainExpression" && isPrivateFieldAccess(node.expression) || node.type === "ParenthesizedExpression" && isPrivateFieldAccess(node.expression);
}
pp$5.parseExprSubscripts = function(refDestructuringErrors, forInit) {
	var startPos = this.start, startLoc = this.startLoc;
	var expr = this.parseExprAtom(refDestructuringErrors, forInit);
	if (expr.type === "ArrowFunctionExpression" && this.input.slice(this.lastTokStart, this.lastTokEnd) !== ")") return expr;
	var result = this.parseSubscripts(expr, startPos, startLoc, false, forInit);
	if (refDestructuringErrors && result.type === "MemberExpression") {
		if (refDestructuringErrors.parenthesizedAssign >= result.start) refDestructuringErrors.parenthesizedAssign = -1;
		if (refDestructuringErrors.parenthesizedBind >= result.start) refDestructuringErrors.parenthesizedBind = -1;
		if (refDestructuringErrors.trailingComma >= result.start) refDestructuringErrors.trailingComma = -1;
	}
	return result;
};
pp$5.parseSubscripts = function(base, startPos, startLoc, noCalls, forInit) {
	var maybeAsyncArrow = this.options.ecmaVersion >= 8 && base.type === "Identifier" && base.name === "async" && this.lastTokEnd === base.end && !this.canInsertSemicolon() && base.end - base.start === 5 && this.potentialArrowAt === base.start;
	var optionalChained = false;
	while (true) {
		var element = this.parseSubscript(base, startPos, startLoc, noCalls, maybeAsyncArrow, optionalChained, forInit);
		if (element.optional) optionalChained = true;
		if (element === base || element.type === "ArrowFunctionExpression") {
			if (optionalChained) {
				var chainNode = this.startNodeAt(startPos, startLoc);
				chainNode.expression = element;
				element = this.finishNode(chainNode, "ChainExpression");
			}
			return element;
		}
		base = element;
	}
};
pp$5.shouldParseAsyncArrow = function() {
	return !this.canInsertSemicolon() && this.eat(types$1.arrow);
};
pp$5.parseSubscriptAsyncArrow = function(startPos, startLoc, exprList, forInit) {
	return this.parseArrowExpression(this.startNodeAt(startPos, startLoc), exprList, true, forInit);
};
pp$5.parseSubscript = function(base, startPos, startLoc, noCalls, maybeAsyncArrow, optionalChained, forInit) {
	var optionalSupported = this.options.ecmaVersion >= 11;
	var optional = optionalSupported && this.eat(types$1.questionDot);
	if (noCalls && optional) this.raise(this.lastTokStart, "Optional chaining cannot appear in the callee of new expressions");
	var computed = this.eat(types$1.bracketL);
	if (computed || optional && this.type !== types$1.parenL && this.type !== types$1.backQuote || this.eat(types$1.dot)) {
		var node = this.startNodeAt(startPos, startLoc);
		node.object = base;
		if (computed) {
			node.property = this.parseExpression();
			this.expect(types$1.bracketR);
		} else if (this.type === types$1.privateId && base.type !== "Super") node.property = this.parsePrivateIdent();
		else node.property = this.parseIdent(this.options.allowReserved !== "never");
		node.computed = !!computed;
		if (optionalSupported) node.optional = optional;
		base = this.finishNode(node, "MemberExpression");
	} else if (!noCalls && this.eat(types$1.parenL)) {
		var refDestructuringErrors = new DestructuringErrors(), oldYieldPos = this.yieldPos, oldAwaitPos = this.awaitPos, oldAwaitIdentPos = this.awaitIdentPos;
		this.yieldPos = 0;
		this.awaitPos = 0;
		this.awaitIdentPos = 0;
		var exprList = this.parseExprList(types$1.parenR, this.options.ecmaVersion >= 8, false, refDestructuringErrors);
		if (maybeAsyncArrow && !optional && this.shouldParseAsyncArrow()) {
			this.checkPatternErrors(refDestructuringErrors, false);
			this.checkYieldAwaitInDefaultParams();
			if (this.awaitIdentPos > 0) this.raise(this.awaitIdentPos, "Cannot use 'await' as identifier inside an async function");
			this.yieldPos = oldYieldPos;
			this.awaitPos = oldAwaitPos;
			this.awaitIdentPos = oldAwaitIdentPos;
			return this.parseSubscriptAsyncArrow(startPos, startLoc, exprList, forInit);
		}
		this.checkExpressionErrors(refDestructuringErrors, true);
		this.yieldPos = oldYieldPos || this.yieldPos;
		this.awaitPos = oldAwaitPos || this.awaitPos;
		this.awaitIdentPos = oldAwaitIdentPos || this.awaitIdentPos;
		var node$1 = this.startNodeAt(startPos, startLoc);
		node$1.callee = base;
		node$1.arguments = exprList;
		if (optionalSupported) node$1.optional = optional;
		base = this.finishNode(node$1, "CallExpression");
	} else if (this.type === types$1.backQuote) {
		if (optional || optionalChained) this.raise(this.start, "Optional chaining cannot appear in the tag of tagged template expressions");
		var node$2 = this.startNodeAt(startPos, startLoc);
		node$2.tag = base;
		node$2.quasi = this.parseTemplate({ isTagged: true });
		base = this.finishNode(node$2, "TaggedTemplateExpression");
	}
	return base;
};
pp$5.parseExprAtom = function(refDestructuringErrors, forInit, forNew) {
	if (this.type === types$1.slash) this.readRegexp();
	var node, canBeArrow = this.potentialArrowAt === this.start;
	switch (this.type) {
		case types$1._super:
			if (!this.allowSuper) this.raise(this.start, "'super' keyword outside a method");
			node = this.startNode();
			this.next();
			if (this.type === types$1.parenL && !this.allowDirectSuper) this.raise(node.start, "super() call outside constructor of a subclass");
			if (this.type !== types$1.dot && this.type !== types$1.bracketL && this.type !== types$1.parenL) this.unexpected();
			return this.finishNode(node, "Super");
		case types$1._this:
			node = this.startNode();
			this.next();
			return this.finishNode(node, "ThisExpression");
		case types$1.name:
			var startPos = this.start, startLoc = this.startLoc, containsEsc = this.containsEsc;
			var id = this.parseIdent(false);
			if (this.options.ecmaVersion >= 8 && !containsEsc && id.name === "async" && !this.canInsertSemicolon() && this.eat(types$1._function)) {
				this.overrideContext(types$2.f_expr);
				return this.parseFunction(this.startNodeAt(startPos, startLoc), 0, false, true, forInit);
			}
			if (canBeArrow && !this.canInsertSemicolon()) {
				if (this.eat(types$1.arrow)) return this.parseArrowExpression(this.startNodeAt(startPos, startLoc), [id], false, forInit);
				if (this.options.ecmaVersion >= 8 && id.name === "async" && this.type === types$1.name && !containsEsc && (!this.potentialArrowInForAwait || this.value !== "of" || this.containsEsc)) {
					id = this.parseIdent(false);
					if (this.canInsertSemicolon() || !this.eat(types$1.arrow)) this.unexpected();
					return this.parseArrowExpression(this.startNodeAt(startPos, startLoc), [id], true, forInit);
				}
			}
			return id;
		case types$1.regexp:
			var value = this.value;
			node = this.parseLiteral(value.value);
			node.regex = {
				pattern: value.pattern,
				flags: value.flags
			};
			return node;
		case types$1.num:
		case types$1.string: return this.parseLiteral(this.value);
		case types$1._null:
		case types$1._true:
		case types$1._false:
			node = this.startNode();
			node.value = this.type === types$1._null ? null : this.type === types$1._true;
			node.raw = this.type.keyword;
			this.next();
			return this.finishNode(node, "Literal");
		case types$1.parenL:
			var start = this.start, expr = this.parseParenAndDistinguishExpression(canBeArrow, forInit);
			if (refDestructuringErrors) {
				if (refDestructuringErrors.parenthesizedAssign < 0 && !this.isSimpleAssignTarget(expr)) refDestructuringErrors.parenthesizedAssign = start;
				if (refDestructuringErrors.parenthesizedBind < 0) refDestructuringErrors.parenthesizedBind = start;
			}
			return expr;
		case types$1.bracketL:
			node = this.startNode();
			this.next();
			node.elements = this.parseExprList(types$1.bracketR, true, true, refDestructuringErrors);
			return this.finishNode(node, "ArrayExpression");
		case types$1.braceL:
			this.overrideContext(types$2.b_expr);
			return this.parseObj(false, refDestructuringErrors);
		case types$1._function:
			node = this.startNode();
			this.next();
			return this.parseFunction(node, 0);
		case types$1._class: return this.parseClass(this.startNode(), false);
		case types$1._new: return this.parseNew();
		case types$1.backQuote: return this.parseTemplate();
		case types$1._import: if (this.options.ecmaVersion >= 11) return this.parseExprImport(forNew);
		else return this.unexpected();
		default: return this.parseExprAtomDefault();
	}
};
pp$5.parseExprAtomDefault = function() {
	this.unexpected();
};
pp$5.parseExprImport = function(forNew) {
	var node = this.startNode();
	if (this.containsEsc) this.raiseRecoverable(this.start, "Escape sequence in keyword import");
	this.next();
	if (this.type === types$1.parenL && !forNew) return this.parseDynamicImport(node);
	else if (this.type === types$1.dot) {
		var meta = this.startNodeAt(node.start, node.loc && node.loc.start);
		meta.name = "import";
		node.meta = this.finishNode(meta, "Identifier");
		return this.parseImportMeta(node);
	} else this.unexpected();
};
pp$5.parseDynamicImport = function(node) {
	this.next();
	node.source = this.parseMaybeAssign();
	if (this.options.ecmaVersion >= 16) {
		if (!this.eat(types$1.parenR)) {
			this.expect(types$1.comma);
			if (!this.afterTrailingComma(types$1.parenR)) {
				node.options = this.parseMaybeAssign();
				if (!this.eat(types$1.parenR)) {
					this.expect(types$1.comma);
					if (!this.afterTrailingComma(types$1.parenR)) this.unexpected();
				}
			} else node.options = null;
		} else node.options = null;
	} else if (!this.eat(types$1.parenR)) {
		var errorPos = this.start;
		if (this.eat(types$1.comma) && this.eat(types$1.parenR)) this.raiseRecoverable(errorPos, "Trailing comma is not allowed in import()");
		else this.unexpected(errorPos);
	}
	return this.finishNode(node, "ImportExpression");
};
pp$5.parseImportMeta = function(node) {
	this.next();
	var containsEsc = this.containsEsc;
	node.property = this.parseIdent(true);
	if (node.property.name !== "meta") this.raiseRecoverable(node.property.start, "The only valid meta property for import is 'import.meta'");
	if (containsEsc) this.raiseRecoverable(node.start, "'import.meta' must not contain escaped characters");
	if (this.options.sourceType !== "module" && !this.options.allowImportExportEverywhere) this.raiseRecoverable(node.start, "Cannot use 'import.meta' outside a module");
	return this.finishNode(node, "MetaProperty");
};
pp$5.parseLiteral = function(value) {
	var node = this.startNode();
	node.value = value;
	node.raw = this.input.slice(this.start, this.end);
	if (node.raw.charCodeAt(node.raw.length - 1) === 110) node.bigint = node.value != null ? node.value.toString() : node.raw.slice(0, -1).replace(/_/g, "");
	this.next();
	return this.finishNode(node, "Literal");
};
pp$5.parseParenExpression = function() {
	this.expect(types$1.parenL);
	var val = this.parseExpression();
	this.expect(types$1.parenR);
	return val;
};
pp$5.shouldParseArrow = function(exprList) {
	return !this.canInsertSemicolon();
};
pp$5.parseParenAndDistinguishExpression = function(canBeArrow, forInit) {
	var startPos = this.start, startLoc = this.startLoc, val, allowTrailingComma = this.options.ecmaVersion >= 8;
	if (this.options.ecmaVersion >= 6) {
		this.next();
		var innerStartPos = this.start, innerStartLoc = this.startLoc;
		var exprList = [], first = true, lastIsComma = false;
		var refDestructuringErrors = new DestructuringErrors(), oldYieldPos = this.yieldPos, oldAwaitPos = this.awaitPos, spreadStart;
		this.yieldPos = 0;
		this.awaitPos = 0;
		while (this.type !== types$1.parenR) {
			first ? first = false : this.expect(types$1.comma);
			if (allowTrailingComma && this.afterTrailingComma(types$1.parenR, true)) {
				lastIsComma = true;
				break;
			} else if (this.type === types$1.ellipsis) {
				spreadStart = this.start;
				exprList.push(this.parseParenItem(this.parseRestBinding()));
				if (this.type === types$1.comma) this.raiseRecoverable(this.start, "Comma is not permitted after the rest element");
				break;
			} else exprList.push(this.parseMaybeAssign(false, refDestructuringErrors, this.parseParenItem));
		}
		var innerEndPos = this.lastTokEnd, innerEndLoc = this.lastTokEndLoc;
		this.expect(types$1.parenR);
		if (canBeArrow && this.shouldParseArrow(exprList) && this.eat(types$1.arrow)) {
			this.checkPatternErrors(refDestructuringErrors, false);
			this.checkYieldAwaitInDefaultParams();
			this.yieldPos = oldYieldPos;
			this.awaitPos = oldAwaitPos;
			return this.parseParenArrowList(startPos, startLoc, exprList, forInit);
		}
		if (!exprList.length || lastIsComma) this.unexpected(this.lastTokStart);
		if (spreadStart) this.unexpected(spreadStart);
		this.checkExpressionErrors(refDestructuringErrors, true);
		this.yieldPos = oldYieldPos || this.yieldPos;
		this.awaitPos = oldAwaitPos || this.awaitPos;
		if (exprList.length > 1) {
			val = this.startNodeAt(innerStartPos, innerStartLoc);
			val.expressions = exprList;
			this.finishNodeAt(val, "SequenceExpression", innerEndPos, innerEndLoc);
		} else val = exprList[0];
	} else val = this.parseParenExpression();
	if (this.options.preserveParens) {
		var par = this.startNodeAt(startPos, startLoc);
		par.expression = val;
		return this.finishNode(par, "ParenthesizedExpression");
	} else return val;
};
pp$5.parseParenItem = function(item) {
	return item;
};
pp$5.parseParenArrowList = function(startPos, startLoc, exprList, forInit) {
	return this.parseArrowExpression(this.startNodeAt(startPos, startLoc), exprList, false, forInit);
};
var empty = [];
pp$5.parseNew = function() {
	if (this.containsEsc) this.raiseRecoverable(this.start, "Escape sequence in keyword new");
	var node = this.startNode();
	this.next();
	if (this.options.ecmaVersion >= 6 && this.type === types$1.dot) {
		var meta = this.startNodeAt(node.start, node.loc && node.loc.start);
		meta.name = "new";
		node.meta = this.finishNode(meta, "Identifier");
		this.next();
		var containsEsc = this.containsEsc;
		node.property = this.parseIdent(true);
		if (node.property.name !== "target") this.raiseRecoverable(node.property.start, "The only valid meta property for new is 'new.target'");
		if (containsEsc) this.raiseRecoverable(node.start, "'new.target' must not contain escaped characters");
		if (!this.allowNewDotTarget) this.raiseRecoverable(node.start, "'new.target' can only be used in functions and class static block");
		return this.finishNode(node, "MetaProperty");
	}
	var startPos = this.start, startLoc = this.startLoc;
	node.callee = this.parseSubscripts(this.parseExprAtom(null, false, true), startPos, startLoc, true, false);
	if (this.eat(types$1.parenL)) node.arguments = this.parseExprList(types$1.parenR, this.options.ecmaVersion >= 8, false);
	else node.arguments = empty;
	return this.finishNode(node, "NewExpression");
};
pp$5.parseTemplateElement = function(ref) {
	var isTagged = ref.isTagged;
	var elem = this.startNode();
	if (this.type === types$1.invalidTemplate) {
		if (!isTagged) this.raiseRecoverable(this.start, "Bad escape sequence in untagged template literal");
		elem.value = {
			raw: this.value.replace(/\r\n?/g, "\n"),
			cooked: null
		};
	} else elem.value = {
		raw: this.input.slice(this.start, this.end).replace(/\r\n?/g, "\n"),
		cooked: this.value
	};
	this.next();
	elem.tail = this.type === types$1.backQuote;
	return this.finishNode(elem, "TemplateElement");
};
pp$5.parseTemplate = function(ref) {
	if (ref === void 0) ref = {};
	var isTagged = ref.isTagged;
	if (isTagged === void 0) isTagged = false;
	var node = this.startNode();
	this.next();
	node.expressions = [];
	var curElt = this.parseTemplateElement({ isTagged });
	node.quasis = [curElt];
	while (!curElt.tail) {
		if (this.type === types$1.eof) this.raise(this.pos, "Unterminated template literal");
		this.expect(types$1.dollarBraceL);
		node.expressions.push(this.parseExpression());
		this.expect(types$1.braceR);
		node.quasis.push(curElt = this.parseTemplateElement({ isTagged }));
	}
	this.next();
	return this.finishNode(node, "TemplateLiteral");
};
pp$5.isAsyncProp = function(prop) {
	return !prop.computed && prop.key.type === "Identifier" && prop.key.name === "async" && (this.type === types$1.name || this.type === types$1.num || this.type === types$1.string || this.type === types$1.bracketL || this.type.keyword || this.options.ecmaVersion >= 9 && this.type === types$1.star) && !lineBreak.test(this.input.slice(this.lastTokEnd, this.start));
};
pp$5.parseObj = function(isPattern, refDestructuringErrors) {
	var node = this.startNode(), first = true, propHash = {};
	node.properties = [];
	this.next();
	while (!this.eat(types$1.braceR)) {
		if (!first) {
			this.expect(types$1.comma);
			if (this.options.ecmaVersion >= 5 && this.afterTrailingComma(types$1.braceR)) break;
		} else first = false;
		var prop = this.parseProperty(isPattern, refDestructuringErrors);
		if (!isPattern) this.checkPropClash(prop, propHash, refDestructuringErrors);
		node.properties.push(prop);
	}
	return this.finishNode(node, isPattern ? "ObjectPattern" : "ObjectExpression");
};
pp$5.parseProperty = function(isPattern, refDestructuringErrors) {
	var prop = this.startNode(), isGenerator, isAsync, startPos, startLoc;
	if (this.options.ecmaVersion >= 9 && this.eat(types$1.ellipsis)) {
		if (isPattern) {
			prop.argument = this.parseIdent(false);
			if (this.type === types$1.comma) this.raiseRecoverable(this.start, "Comma is not permitted after the rest element");
			return this.finishNode(prop, "RestElement");
		}
		prop.argument = this.parseMaybeAssign(false, refDestructuringErrors);
		if (this.type === types$1.comma && refDestructuringErrors && refDestructuringErrors.trailingComma < 0) refDestructuringErrors.trailingComma = this.start;
		return this.finishNode(prop, "SpreadElement");
	}
	if (this.options.ecmaVersion >= 6) {
		prop.method = false;
		prop.shorthand = false;
		if (isPattern || refDestructuringErrors) {
			startPos = this.start;
			startLoc = this.startLoc;
		}
		if (!isPattern) isGenerator = this.eat(types$1.star);
	}
	var containsEsc = this.containsEsc;
	this.parsePropertyName(prop);
	if (!isPattern && !containsEsc && this.options.ecmaVersion >= 8 && !isGenerator && this.isAsyncProp(prop)) {
		isAsync = true;
		isGenerator = this.options.ecmaVersion >= 9 && this.eat(types$1.star);
		this.parsePropertyName(prop);
	} else isAsync = false;
	this.parsePropertyValue(prop, isPattern, isGenerator, isAsync, startPos, startLoc, refDestructuringErrors, containsEsc);
	return this.finishNode(prop, "Property");
};
pp$5.parseGetterSetter = function(prop) {
	var kind = prop.key.name;
	this.parsePropertyName(prop);
	prop.value = this.parseMethod(false);
	prop.kind = kind;
	var paramCount = prop.kind === "get" ? 0 : 1;
	if (prop.value.params.length !== paramCount) {
		var start = prop.value.start;
		if (prop.kind === "get") this.raiseRecoverable(start, "getter should have no params");
		else this.raiseRecoverable(start, "setter should have exactly one param");
	} else if (prop.kind === "set" && prop.value.params[0].type === "RestElement") this.raiseRecoverable(prop.value.params[0].start, "Setter cannot use rest params");
};
pp$5.parsePropertyValue = function(prop, isPattern, isGenerator, isAsync, startPos, startLoc, refDestructuringErrors, containsEsc) {
	if ((isGenerator || isAsync) && this.type === types$1.colon) this.unexpected();
	if (this.eat(types$1.colon)) {
		prop.value = isPattern ? this.parseMaybeDefault(this.start, this.startLoc) : this.parseMaybeAssign(false, refDestructuringErrors);
		prop.kind = "init";
	} else if (this.options.ecmaVersion >= 6 && this.type === types$1.parenL) {
		if (isPattern) this.unexpected();
		prop.method = true;
		prop.value = this.parseMethod(isGenerator, isAsync);
		prop.kind = "init";
	} else if (!isPattern && !containsEsc && this.options.ecmaVersion >= 5 && !prop.computed && prop.key.type === "Identifier" && (prop.key.name === "get" || prop.key.name === "set") && this.type !== types$1.comma && this.type !== types$1.braceR && this.type !== types$1.eq) {
		if (isGenerator || isAsync) this.unexpected();
		this.parseGetterSetter(prop);
	} else if (this.options.ecmaVersion >= 6 && !prop.computed && prop.key.type === "Identifier") {
		if (isGenerator || isAsync) this.unexpected();
		this.checkUnreserved(prop.key);
		if (prop.key.name === "await" && !this.awaitIdentPos) this.awaitIdentPos = startPos;
		if (isPattern) prop.value = this.parseMaybeDefault(startPos, startLoc, this.copyNode(prop.key));
		else if (this.type === types$1.eq && refDestructuringErrors) {
			if (refDestructuringErrors.shorthandAssign < 0) refDestructuringErrors.shorthandAssign = this.start;
			prop.value = this.parseMaybeDefault(startPos, startLoc, this.copyNode(prop.key));
		} else prop.value = this.copyNode(prop.key);
		prop.kind = "init";
		prop.shorthand = true;
	} else this.unexpected();
};
pp$5.parsePropertyName = function(prop) {
	if (this.options.ecmaVersion >= 6) {
		if (this.eat(types$1.bracketL)) {
			prop.computed = true;
			prop.key = this.parseMaybeAssign();
			this.expect(types$1.bracketR);
			return prop.key;
		} else prop.computed = false;
	}
	return prop.key = this.type === types$1.num || this.type === types$1.string ? this.parseExprAtom() : this.parseIdent(this.options.allowReserved !== "never");
};
pp$5.initFunction = function(node) {
	node.id = null;
	if (this.options.ecmaVersion >= 6) node.generator = node.expression = false;
	if (this.options.ecmaVersion >= 8) node.async = false;
};
pp$5.parseMethod = function(isGenerator, isAsync, allowDirectSuper) {
	var node = this.startNode(), oldYieldPos = this.yieldPos, oldAwaitPos = this.awaitPos, oldAwaitIdentPos = this.awaitIdentPos;
	this.initFunction(node);
	if (this.options.ecmaVersion >= 6) node.generator = isGenerator;
	if (this.options.ecmaVersion >= 8) node.async = !!isAsync;
	this.yieldPos = 0;
	this.awaitPos = 0;
	this.awaitIdentPos = 0;
	this.enterScope(functionFlags(isAsync, node.generator) | SCOPE_SUPER | (allowDirectSuper ? SCOPE_DIRECT_SUPER : 0));
	this.expect(types$1.parenL);
	node.params = this.parseBindingList(types$1.parenR, false, this.options.ecmaVersion >= 8);
	this.checkYieldAwaitInDefaultParams();
	this.parseFunctionBody(node, false, true, false);
	this.yieldPos = oldYieldPos;
	this.awaitPos = oldAwaitPos;
	this.awaitIdentPos = oldAwaitIdentPos;
	return this.finishNode(node, "FunctionExpression");
};
pp$5.parseArrowExpression = function(node, params, isAsync, forInit) {
	var oldYieldPos = this.yieldPos, oldAwaitPos = this.awaitPos, oldAwaitIdentPos = this.awaitIdentPos;
	this.enterScope(functionFlags(isAsync, false) | SCOPE_ARROW);
	this.initFunction(node);
	if (this.options.ecmaVersion >= 8) node.async = !!isAsync;
	this.yieldPos = 0;
	this.awaitPos = 0;
	this.awaitIdentPos = 0;
	node.params = this.toAssignableList(params, true);
	this.parseFunctionBody(node, true, false, forInit);
	this.yieldPos = oldYieldPos;
	this.awaitPos = oldAwaitPos;
	this.awaitIdentPos = oldAwaitIdentPos;
	return this.finishNode(node, "ArrowFunctionExpression");
};
pp$5.parseFunctionBody = function(node, isArrowFunction, isMethod, forInit) {
	var isExpression = isArrowFunction && this.type !== types$1.braceL;
	var oldStrict = this.strict, useStrict = false;
	if (isExpression) {
		node.body = this.parseMaybeAssign(forInit);
		node.expression = true;
		this.checkParams(node, false);
	} else {
		var nonSimple = this.options.ecmaVersion >= 7 && !this.isSimpleParamList(node.params);
		if (!oldStrict || nonSimple) {
			useStrict = this.strictDirective(this.end);
			if (useStrict && nonSimple) this.raiseRecoverable(node.start, "Illegal 'use strict' directive in function with non-simple parameter list");
		}
		var oldLabels = this.labels;
		this.labels = [];
		if (useStrict) this.strict = true;
		this.checkParams(node, !oldStrict && !useStrict && !isArrowFunction && !isMethod && this.isSimpleParamList(node.params));
		if (this.strict && node.id) this.checkLValSimple(node.id, BIND_OUTSIDE);
		node.body = this.parseBlock(false, void 0, useStrict && !oldStrict);
		node.expression = false;
		this.adaptDirectivePrologue(node.body.body);
		this.labels = oldLabels;
	}
	this.exitScope();
};
pp$5.isSimpleParamList = function(params) {
	for (var i = 0, list = params; i < list.length; i += 1) if (list[i].type !== "Identifier") return false;
	return true;
};
pp$5.checkParams = function(node, allowDuplicates) {
	var nameHash = Object.create(null);
	for (var i = 0, list = node.params; i < list.length; i += 1) {
		var param = list[i];
		this.checkLValInnerPattern(param, BIND_VAR, allowDuplicates ? null : nameHash);
	}
};
pp$5.parseExprList = function(close, allowTrailingComma, allowEmpty, refDestructuringErrors) {
	var elts = [], first = true;
	while (!this.eat(close)) {
		if (!first) {
			this.expect(types$1.comma);
			if (allowTrailingComma && this.afterTrailingComma(close)) break;
		} else first = false;
		var elt = void 0;
		if (allowEmpty && this.type === types$1.comma) elt = null;
		else if (this.type === types$1.ellipsis) {
			elt = this.parseSpread(refDestructuringErrors);
			if (refDestructuringErrors && this.type === types$1.comma && refDestructuringErrors.trailingComma < 0) refDestructuringErrors.trailingComma = this.start;
		} else elt = this.parseMaybeAssign(false, refDestructuringErrors);
		elts.push(elt);
	}
	return elts;
};
pp$5.checkUnreserved = function(ref) {
	var start = ref.start;
	var end = ref.end;
	var name = ref.name;
	if (this.inGenerator && name === "yield") this.raiseRecoverable(start, "Cannot use 'yield' as identifier inside a generator");
	if (this.inAsync && name === "await") this.raiseRecoverable(start, "Cannot use 'await' as identifier inside an async function");
	if (!(this.currentThisScope().flags & SCOPE_VAR) && name === "arguments") this.raiseRecoverable(start, "Cannot use 'arguments' in class field initializer");
	if (this.inClassStaticBlock && (name === "arguments" || name === "await")) this.raise(start, "Cannot use " + name + " in class static initialization block");
	if (this.keywords.test(name)) this.raise(start, "Unexpected keyword '" + name + "'");
	if (this.options.ecmaVersion < 6 && this.input.slice(start, end).indexOf("\\") !== -1) return;
	if ((this.strict ? this.reservedWordsStrict : this.reservedWords).test(name)) {
		if (!this.inAsync && name === "await") this.raiseRecoverable(start, "Cannot use keyword 'await' outside an async function");
		this.raiseRecoverable(start, "The keyword '" + name + "' is reserved");
	}
};
pp$5.parseIdent = function(liberal) {
	var node = this.parseIdentNode();
	this.next(!!liberal);
	this.finishNode(node, "Identifier");
	if (!liberal) {
		this.checkUnreserved(node);
		if (node.name === "await" && !this.awaitIdentPos) this.awaitIdentPos = node.start;
	}
	return node;
};
pp$5.parseIdentNode = function() {
	var node = this.startNode();
	if (this.type === types$1.name) node.name = this.value;
	else if (this.type.keyword) {
		node.name = this.type.keyword;
		if ((node.name === "class" || node.name === "function") && (this.lastTokEnd !== this.lastTokStart + 1 || this.input.charCodeAt(this.lastTokStart) !== 46)) this.context.pop();
		this.type = types$1.name;
	} else this.unexpected();
	return node;
};
pp$5.parsePrivateIdent = function() {
	var node = this.startNode();
	if (this.type === types$1.privateId) node.name = this.value;
	else this.unexpected();
	this.next();
	this.finishNode(node, "PrivateIdentifier");
	if (this.options.checkPrivateFields) {
		if (this.privateNameStack.length === 0) this.raise(node.start, "Private field '#" + node.name + "' must be declared in an enclosing class");
		else this.privateNameStack[this.privateNameStack.length - 1].used.push(node);
	}
	return node;
};
pp$5.parseYield = function(forInit) {
	if (!this.yieldPos) this.yieldPos = this.start;
	var node = this.startNode();
	this.next();
	if (this.type === types$1.semi || this.canInsertSemicolon() || this.type !== types$1.star && !this.type.startsExpr) {
		node.delegate = false;
		node.argument = null;
	} else {
		node.delegate = this.eat(types$1.star);
		node.argument = this.parseMaybeAssign(forInit);
	}
	return this.finishNode(node, "YieldExpression");
};
pp$5.parseAwait = function(forInit) {
	if (!this.awaitPos) this.awaitPos = this.start;
	var node = this.startNode();
	this.next();
	node.argument = this.parseMaybeUnary(null, true, false, forInit);
	return this.finishNode(node, "AwaitExpression");
};
var pp$4 = Parser.prototype;
pp$4.raise = function(pos, message) {
	var loc = getLineInfo(this.input, pos);
	message += " (" + loc.line + ":" + loc.column + ")";
	if (this.sourceFile) message += " in " + this.sourceFile;
	var err = new SyntaxError(message);
	err.pos = pos;
	err.loc = loc;
	err.raisedAt = this.pos;
	throw err;
};
pp$4.raiseRecoverable = pp$4.raise;
pp$4.curPosition = function() {
	if (this.options.locations) return new Position(this.curLine, this.pos - this.lineStart);
};
var pp$3 = Parser.prototype;
var Scope = function Scope(flags) {
	this.flags = flags;
	this.var = [];
	this.lexical = [];
	this.functions = [];
};
pp$3.enterScope = function(flags) {
	this.scopeStack.push(new Scope(flags));
};
pp$3.exitScope = function() {
	this.scopeStack.pop();
};
pp$3.treatFunctionsAsVarInScope = function(scope) {
	return scope.flags & SCOPE_FUNCTION || !this.inModule && scope.flags & SCOPE_TOP;
};
pp$3.declareName = function(name, bindingType, pos) {
	var redeclared = false;
	if (bindingType === BIND_LEXICAL) {
		var scope = this.currentScope();
		redeclared = scope.lexical.indexOf(name) > -1 || scope.functions.indexOf(name) > -1 || scope.var.indexOf(name) > -1;
		scope.lexical.push(name);
		if (this.inModule && scope.flags & SCOPE_TOP) delete this.undefinedExports[name];
	} else if (bindingType === BIND_SIMPLE_CATCH) this.currentScope().lexical.push(name);
	else if (bindingType === BIND_FUNCTION) {
		var scope$2 = this.currentScope();
		if (this.treatFunctionsAsVar) redeclared = scope$2.lexical.indexOf(name) > -1;
		else redeclared = scope$2.lexical.indexOf(name) > -1 || scope$2.var.indexOf(name) > -1;
		scope$2.functions.push(name);
	} else for (var i = this.scopeStack.length - 1; i >= 0; --i) {
		var scope$3 = this.scopeStack[i];
		if (scope$3.lexical.indexOf(name) > -1 && !(scope$3.flags & SCOPE_SIMPLE_CATCH && scope$3.lexical[0] === name) || !this.treatFunctionsAsVarInScope(scope$3) && scope$3.functions.indexOf(name) > -1) {
			redeclared = true;
			break;
		}
		scope$3.var.push(name);
		if (this.inModule && scope$3.flags & SCOPE_TOP) delete this.undefinedExports[name];
		if (scope$3.flags & SCOPE_VAR) break;
	}
	if (redeclared) this.raiseRecoverable(pos, "Identifier '" + name + "' has already been declared");
};
pp$3.checkLocalExport = function(id) {
	if (this.scopeStack[0].lexical.indexOf(id.name) === -1 && this.scopeStack[0].var.indexOf(id.name) === -1) this.undefinedExports[id.name] = id;
};
pp$3.currentScope = function() {
	return this.scopeStack[this.scopeStack.length - 1];
};
pp$3.currentVarScope = function() {
	for (var i = this.scopeStack.length - 1;; i--) {
		var scope = this.scopeStack[i];
		if (scope.flags & (SCOPE_VAR | SCOPE_CLASS_FIELD_INIT | SCOPE_CLASS_STATIC_BLOCK)) return scope;
	}
};
pp$3.currentThisScope = function() {
	for (var i = this.scopeStack.length - 1;; i--) {
		var scope = this.scopeStack[i];
		if (scope.flags & (SCOPE_VAR | SCOPE_CLASS_FIELD_INIT | SCOPE_CLASS_STATIC_BLOCK) && !(scope.flags & SCOPE_ARROW)) return scope;
	}
};
var Node = function Node(parser, pos, loc) {
	this.type = "";
	this.start = pos;
	this.end = 0;
	if (parser.options.locations) this.loc = new SourceLocation(parser, loc);
	if (parser.options.directSourceFile) this.sourceFile = parser.options.directSourceFile;
	if (parser.options.ranges) this.range = [pos, 0];
};
var pp$2 = Parser.prototype;
pp$2.startNode = function() {
	return new Node(this, this.start, this.startLoc);
};
pp$2.startNodeAt = function(pos, loc) {
	return new Node(this, pos, loc);
};
function finishNodeAt(node, type, pos, loc) {
	node.type = type;
	node.end = pos;
	if (this.options.locations) node.loc.end = loc;
	if (this.options.ranges) node.range[1] = pos;
	return node;
}
pp$2.finishNode = function(node, type) {
	return finishNodeAt.call(this, node, type, this.lastTokEnd, this.lastTokEndLoc);
};
pp$2.finishNodeAt = function(node, type, pos, loc) {
	return finishNodeAt.call(this, node, type, pos, loc);
};
pp$2.copyNode = function(node) {
	var newNode = new Node(this, node.start, this.startLoc);
	for (var prop in node) newNode[prop] = node[prop];
	return newNode;
};
var scriptValuesAddedInUnicode = "Gara Garay Gukh Gurung_Khema Hrkt Katakana_Or_Hiragana Kawi Kirat_Rai Krai Nag_Mundari Nagm Ol_Onal Onao Sunu Sunuwar Todhri Todr Tulu_Tigalari Tutg Unknown Zzzz";
var ecma9BinaryProperties = "ASCII ASCII_Hex_Digit AHex Alphabetic Alpha Any Assigned Bidi_Control Bidi_C Bidi_Mirrored Bidi_M Case_Ignorable CI Cased Changes_When_Casefolded CWCF Changes_When_Casemapped CWCM Changes_When_Lowercased CWL Changes_When_NFKC_Casefolded CWKCF Changes_When_Titlecased CWT Changes_When_Uppercased CWU Dash Default_Ignorable_Code_Point DI Deprecated Dep Diacritic Dia Emoji Emoji_Component Emoji_Modifier Emoji_Modifier_Base Emoji_Presentation Extender Ext Grapheme_Base Gr_Base Grapheme_Extend Gr_Ext Hex_Digit Hex IDS_Binary_Operator IDSB IDS_Trinary_Operator IDST ID_Continue IDC ID_Start IDS Ideographic Ideo Join_Control Join_C Logical_Order_Exception LOE Lowercase Lower Math Noncharacter_Code_Point NChar Pattern_Syntax Pat_Syn Pattern_White_Space Pat_WS Quotation_Mark QMark Radical Regional_Indicator RI Sentence_Terminal STerm Soft_Dotted SD Terminal_Punctuation Term Unified_Ideograph UIdeo Uppercase Upper Variation_Selector VS White_Space space XID_Continue XIDC XID_Start XIDS";
var ecma10BinaryProperties = ecma9BinaryProperties + " Extended_Pictographic";
var ecma11BinaryProperties = ecma10BinaryProperties;
var ecma12BinaryProperties = ecma11BinaryProperties + " EBase EComp EMod EPres ExtPict";
var ecma13BinaryProperties = ecma12BinaryProperties;
var unicodeBinaryProperties = {
	9: ecma9BinaryProperties,
	10: ecma10BinaryProperties,
	11: ecma11BinaryProperties,
	12: ecma12BinaryProperties,
	13: ecma13BinaryProperties,
	14: ecma13BinaryProperties
};
var unicodeBinaryPropertiesOfStrings = {
	9: "",
	10: "",
	11: "",
	12: "",
	13: "",
	14: "Basic_Emoji Emoji_Keycap_Sequence RGI_Emoji_Modifier_Sequence RGI_Emoji_Flag_Sequence RGI_Emoji_Tag_Sequence RGI_Emoji_ZWJ_Sequence RGI_Emoji"
};
var unicodeGeneralCategoryValues = "Cased_Letter LC Close_Punctuation Pe Connector_Punctuation Pc Control Cc cntrl Currency_Symbol Sc Dash_Punctuation Pd Decimal_Number Nd digit Enclosing_Mark Me Final_Punctuation Pf Format Cf Initial_Punctuation Pi Letter L Letter_Number Nl Line_Separator Zl Lowercase_Letter Ll Mark M Combining_Mark Math_Symbol Sm Modifier_Letter Lm Modifier_Symbol Sk Nonspacing_Mark Mn Number N Open_Punctuation Ps Other C Other_Letter Lo Other_Number No Other_Punctuation Po Other_Symbol So Paragraph_Separator Zp Private_Use Co Punctuation P punct Separator Z Space_Separator Zs Spacing_Mark Mc Surrogate Cs Symbol S Titlecase_Letter Lt Unassigned Cn Uppercase_Letter Lu";
var ecma9ScriptValues = "Adlam Adlm Ahom Anatolian_Hieroglyphs Hluw Arabic Arab Armenian Armn Avestan Avst Balinese Bali Bamum Bamu Bassa_Vah Bass Batak Batk Bengali Beng Bhaiksuki Bhks Bopomofo Bopo Brahmi Brah Braille Brai Buginese Bugi Buhid Buhd Canadian_Aboriginal Cans Carian Cari Caucasian_Albanian Aghb Chakma Cakm Cham Cham Cherokee Cher Common Zyyy Coptic Copt Qaac Cuneiform Xsux Cypriot Cprt Cyrillic Cyrl Deseret Dsrt Devanagari Deva Duployan Dupl Egyptian_Hieroglyphs Egyp Elbasan Elba Ethiopic Ethi Georgian Geor Glagolitic Glag Gothic Goth Grantha Gran Greek Grek Gujarati Gujr Gurmukhi Guru Han Hani Hangul Hang Hanunoo Hano Hatran Hatr Hebrew Hebr Hiragana Hira Imperial_Aramaic Armi Inherited Zinh Qaai Inscriptional_Pahlavi Phli Inscriptional_Parthian Prti Javanese Java Kaithi Kthi Kannada Knda Katakana Kana Kayah_Li Kali Kharoshthi Khar Khmer Khmr Khojki Khoj Khudawadi Sind Lao Laoo Latin Latn Lepcha Lepc Limbu Limb Linear_A Lina Linear_B Linb Lisu Lisu Lycian Lyci Lydian Lydi Mahajani Mahj Malayalam Mlym Mandaic Mand Manichaean Mani Marchen Marc Masaram_Gondi Gonm Meetei_Mayek Mtei Mende_Kikakui Mend Meroitic_Cursive Merc Meroitic_Hieroglyphs Mero Miao Plrd Modi Mongolian Mong Mro Mroo Multani Mult Myanmar Mymr Nabataean Nbat New_Tai_Lue Talu Newa Newa Nko Nkoo Nushu Nshu Ogham Ogam Ol_Chiki Olck Old_Hungarian Hung Old_Italic Ital Old_North_Arabian Narb Old_Permic Perm Old_Persian Xpeo Old_South_Arabian Sarb Old_Turkic Orkh Oriya Orya Osage Osge Osmanya Osma Pahawh_Hmong Hmng Palmyrene Palm Pau_Cin_Hau Pauc Phags_Pa Phag Phoenician Phnx Psalter_Pahlavi Phlp Rejang Rjng Runic Runr Samaritan Samr Saurashtra Saur Sharada Shrd Shavian Shaw Siddham Sidd SignWriting Sgnw Sinhala Sinh Sora_Sompeng Sora Soyombo Soyo Sundanese Sund Syloti_Nagri Sylo Syriac Syrc Tagalog Tglg Tagbanwa Tagb Tai_Le Tale Tai_Tham Lana Tai_Viet Tavt Takri Takr Tamil Taml Tangut Tang Telugu Telu Thaana Thaa Thai Thai Tibetan Tibt Tifinagh Tfng Tirhuta Tirh Ugaritic Ugar Vai Vaii Warang_Citi Wara Yi Yiii Zanabazar_Square Zanb";
var ecma10ScriptValues = ecma9ScriptValues + " Dogra Dogr Gunjala_Gondi Gong Hanifi_Rohingya Rohg Makasar Maka Medefaidrin Medf Old_Sogdian Sogo Sogdian Sogd";
var ecma11ScriptValues = ecma10ScriptValues + " Elymaic Elym Nandinagari Nand Nyiakeng_Puachue_Hmong Hmnp Wancho Wcho";
var ecma12ScriptValues = ecma11ScriptValues + " Chorasmian Chrs Diak Dives_Akuru Khitan_Small_Script Kits Yezi Yezidi";
var ecma13ScriptValues = ecma12ScriptValues + " Cypro_Minoan Cpmn Old_Uyghur Ougr Tangsa Tnsa Toto Vithkuqi Vith";
var unicodeScriptValues = {
	9: ecma9ScriptValues,
	10: ecma10ScriptValues,
	11: ecma11ScriptValues,
	12: ecma12ScriptValues,
	13: ecma13ScriptValues,
	14: ecma13ScriptValues + " " + scriptValuesAddedInUnicode
};
var data = {};
function buildUnicodeData(ecmaVersion) {
	var d = data[ecmaVersion] = {
		binary: wordsRegexp(unicodeBinaryProperties[ecmaVersion] + " " + unicodeGeneralCategoryValues),
		binaryOfStrings: wordsRegexp(unicodeBinaryPropertiesOfStrings[ecmaVersion]),
		nonBinary: {
			General_Category: wordsRegexp(unicodeGeneralCategoryValues),
			Script: wordsRegexp(unicodeScriptValues[ecmaVersion])
		}
	};
	d.nonBinary.Script_Extensions = d.nonBinary.Script;
	d.nonBinary.gc = d.nonBinary.General_Category;
	d.nonBinary.sc = d.nonBinary.Script;
	d.nonBinary.scx = d.nonBinary.Script_Extensions;
}
for (var i = 0, list = [
	9,
	10,
	11,
	12,
	13,
	14
]; i < list.length; i += 1) {
	var ecmaVersion = list[i];
	buildUnicodeData(ecmaVersion);
}
var pp$1 = Parser.prototype;
var BranchID = function BranchID(parent, base) {
	this.parent = parent;
	this.base = base || this;
};
BranchID.prototype.separatedFrom = function separatedFrom(alt) {
	for (var self = this; self; self = self.parent) for (var other = alt; other; other = other.parent) if (self.base === other.base && self !== other) return true;
	return false;
};
BranchID.prototype.sibling = function sibling() {
	return new BranchID(this.parent, this.base);
};
var RegExpValidationState = function RegExpValidationState(parser) {
	this.parser = parser;
	this.validFlags = "gim" + (parser.options.ecmaVersion >= 6 ? "uy" : "") + (parser.options.ecmaVersion >= 9 ? "s" : "") + (parser.options.ecmaVersion >= 13 ? "d" : "") + (parser.options.ecmaVersion >= 15 ? "v" : "");
	this.unicodeProperties = data[parser.options.ecmaVersion >= 14 ? 14 : parser.options.ecmaVersion];
	this.source = "";
	this.flags = "";
	this.start = 0;
	this.switchU = false;
	this.switchV = false;
	this.switchN = false;
	this.pos = 0;
	this.lastIntValue = 0;
	this.lastStringValue = "";
	this.lastAssertionIsQuantifiable = false;
	this.numCapturingParens = 0;
	this.maxBackReference = 0;
	this.groupNames = Object.create(null);
	this.backReferenceNames = [];
	this.branchID = null;
};
RegExpValidationState.prototype.reset = function reset(start, pattern, flags) {
	var unicodeSets = flags.indexOf("v") !== -1;
	var unicode = flags.indexOf("u") !== -1;
	this.start = start | 0;
	this.source = pattern + "";
	this.flags = flags;
	if (unicodeSets && this.parser.options.ecmaVersion >= 15) {
		this.switchU = true;
		this.switchV = true;
		this.switchN = true;
	} else {
		this.switchU = unicode && this.parser.options.ecmaVersion >= 6;
		this.switchV = false;
		this.switchN = unicode && this.parser.options.ecmaVersion >= 9;
	}
};
RegExpValidationState.prototype.raise = function raise(message) {
	this.parser.raiseRecoverable(this.start, "Invalid regular expression: /" + this.source + "/: " + message);
};
RegExpValidationState.prototype.at = function at(i, forceU) {
	if (forceU === void 0) forceU = false;
	var s = this.source;
	var l = s.length;
	if (i >= l) return -1;
	var c = s.charCodeAt(i);
	if (!(forceU || this.switchU) || c <= 55295 || c >= 57344 || i + 1 >= l) return c;
	var next = s.charCodeAt(i + 1);
	return next >= 56320 && next <= 57343 ? (c << 10) + next - 56613888 : c;
};
RegExpValidationState.prototype.nextIndex = function nextIndex(i, forceU) {
	if (forceU === void 0) forceU = false;
	var s = this.source;
	var l = s.length;
	if (i >= l) return l;
	var c = s.charCodeAt(i), next;
	if (!(forceU || this.switchU) || c <= 55295 || c >= 57344 || i + 1 >= l || (next = s.charCodeAt(i + 1)) < 56320 || next > 57343) return i + 1;
	return i + 2;
};
RegExpValidationState.prototype.current = function current(forceU) {
	if (forceU === void 0) forceU = false;
	return this.at(this.pos, forceU);
};
RegExpValidationState.prototype.lookahead = function lookahead(forceU) {
	if (forceU === void 0) forceU = false;
	return this.at(this.nextIndex(this.pos, forceU), forceU);
};
RegExpValidationState.prototype.advance = function advance(forceU) {
	if (forceU === void 0) forceU = false;
	this.pos = this.nextIndex(this.pos, forceU);
};
RegExpValidationState.prototype.eat = function eat(ch, forceU) {
	if (forceU === void 0) forceU = false;
	if (this.current(forceU) === ch) {
		this.advance(forceU);
		return true;
	}
	return false;
};
RegExpValidationState.prototype.eatChars = function eatChars(chs, forceU) {
	if (forceU === void 0) forceU = false;
	var pos = this.pos;
	for (var i = 0, list = chs; i < list.length; i += 1) {
		var ch = list[i];
		var current = this.at(pos, forceU);
		if (current === -1 || current !== ch) return false;
		pos = this.nextIndex(pos, forceU);
	}
	this.pos = pos;
	return true;
};
/**
* Validate the flags part of a given RegExpLiteral.
*
* @param {RegExpValidationState} state The state to validate RegExp.
* @returns {void}
*/
pp$1.validateRegExpFlags = function(state) {
	var validFlags = state.validFlags;
	var flags = state.flags;
	var u = false;
	var v = false;
	for (var i = 0; i < flags.length; i++) {
		var flag = flags.charAt(i);
		if (validFlags.indexOf(flag) === -1) this.raise(state.start, "Invalid regular expression flag");
		if (flags.indexOf(flag, i + 1) > -1) this.raise(state.start, "Duplicate regular expression flag");
		if (flag === "u") u = true;
		if (flag === "v") v = true;
	}
	if (this.options.ecmaVersion >= 15 && u && v) this.raise(state.start, "Invalid regular expression flag");
};
function hasProp(obj) {
	for (var _ in obj) return true;
	return false;
}
/**
* Validate the pattern part of a given RegExpLiteral.
*
* @param {RegExpValidationState} state The state to validate RegExp.
* @returns {void}
*/
pp$1.validateRegExpPattern = function(state) {
	this.regexp_pattern(state);
	if (!state.switchN && this.options.ecmaVersion >= 9 && hasProp(state.groupNames)) {
		state.switchN = true;
		this.regexp_pattern(state);
	}
};
pp$1.regexp_pattern = function(state) {
	state.pos = 0;
	state.lastIntValue = 0;
	state.lastStringValue = "";
	state.lastAssertionIsQuantifiable = false;
	state.numCapturingParens = 0;
	state.maxBackReference = 0;
	state.groupNames = Object.create(null);
	state.backReferenceNames.length = 0;
	state.branchID = null;
	this.regexp_disjunction(state);
	if (state.pos !== state.source.length) {
		if (state.eat(41)) state.raise("Unmatched ')'");
		if (state.eat(93) || state.eat(125)) state.raise("Lone quantifier brackets");
	}
	if (state.maxBackReference > state.numCapturingParens) state.raise("Invalid escape");
	for (var i = 0, list = state.backReferenceNames; i < list.length; i += 1) {
		var name = list[i];
		if (!state.groupNames[name]) state.raise("Invalid named capture referenced");
	}
};
pp$1.regexp_disjunction = function(state) {
	var trackDisjunction = this.options.ecmaVersion >= 16;
	if (trackDisjunction) state.branchID = new BranchID(state.branchID, null);
	this.regexp_alternative(state);
	while (state.eat(124)) {
		if (trackDisjunction) state.branchID = state.branchID.sibling();
		this.regexp_alternative(state);
	}
	if (trackDisjunction) state.branchID = state.branchID.parent;
	if (this.regexp_eatQuantifier(state, true)) state.raise("Nothing to repeat");
	if (state.eat(123)) state.raise("Lone quantifier brackets");
};
pp$1.regexp_alternative = function(state) {
	while (state.pos < state.source.length && this.regexp_eatTerm(state));
};
pp$1.regexp_eatTerm = function(state) {
	if (this.regexp_eatAssertion(state)) {
		if (state.lastAssertionIsQuantifiable && this.regexp_eatQuantifier(state)) {
			if (state.switchU) state.raise("Invalid quantifier");
		}
		return true;
	}
	if (state.switchU ? this.regexp_eatAtom(state) : this.regexp_eatExtendedAtom(state)) {
		this.regexp_eatQuantifier(state);
		return true;
	}
	return false;
};
pp$1.regexp_eatAssertion = function(state) {
	var start = state.pos;
	state.lastAssertionIsQuantifiable = false;
	if (state.eat(94) || state.eat(36)) return true;
	if (state.eat(92)) {
		if (state.eat(66) || state.eat(98)) return true;
		state.pos = start;
	}
	if (state.eat(40) && state.eat(63)) {
		var lookbehind = false;
		if (this.options.ecmaVersion >= 9) lookbehind = state.eat(60);
		if (state.eat(61) || state.eat(33)) {
			this.regexp_disjunction(state);
			if (!state.eat(41)) state.raise("Unterminated group");
			state.lastAssertionIsQuantifiable = !lookbehind;
			return true;
		}
	}
	state.pos = start;
	return false;
};
pp$1.regexp_eatQuantifier = function(state, noError) {
	if (noError === void 0) noError = false;
	if (this.regexp_eatQuantifierPrefix(state, noError)) {
		state.eat(63);
		return true;
	}
	return false;
};
pp$1.regexp_eatQuantifierPrefix = function(state, noError) {
	return state.eat(42) || state.eat(43) || state.eat(63) || this.regexp_eatBracedQuantifier(state, noError);
};
pp$1.regexp_eatBracedQuantifier = function(state, noError) {
	var start = state.pos;
	if (state.eat(123)) {
		var min = 0, max = -1;
		if (this.regexp_eatDecimalDigits(state)) {
			min = state.lastIntValue;
			if (state.eat(44) && this.regexp_eatDecimalDigits(state)) max = state.lastIntValue;
			if (state.eat(125)) {
				if (max !== -1 && max < min && !noError) state.raise("numbers out of order in {} quantifier");
				return true;
			}
		}
		if (state.switchU && !noError) state.raise("Incomplete quantifier");
		state.pos = start;
	}
	return false;
};
pp$1.regexp_eatAtom = function(state) {
	return this.regexp_eatPatternCharacters(state) || state.eat(46) || this.regexp_eatReverseSolidusAtomEscape(state) || this.regexp_eatCharacterClass(state) || this.regexp_eatUncapturingGroup(state) || this.regexp_eatCapturingGroup(state);
};
pp$1.regexp_eatReverseSolidusAtomEscape = function(state) {
	var start = state.pos;
	if (state.eat(92)) {
		if (this.regexp_eatAtomEscape(state)) return true;
		state.pos = start;
	}
	return false;
};
pp$1.regexp_eatUncapturingGroup = function(state) {
	var start = state.pos;
	if (state.eat(40)) {
		if (state.eat(63)) {
			if (this.options.ecmaVersion >= 16) {
				var addModifiers = this.regexp_eatModifiers(state);
				var hasHyphen = state.eat(45);
				if (addModifiers || hasHyphen) {
					for (var i = 0; i < addModifiers.length; i++) {
						var modifier = addModifiers.charAt(i);
						if (addModifiers.indexOf(modifier, i + 1) > -1) state.raise("Duplicate regular expression modifiers");
					}
					if (hasHyphen) {
						var removeModifiers = this.regexp_eatModifiers(state);
						if (!addModifiers && !removeModifiers && state.current() === 58) state.raise("Invalid regular expression modifiers");
						for (var i$1 = 0; i$1 < removeModifiers.length; i$1++) {
							var modifier$1 = removeModifiers.charAt(i$1);
							if (removeModifiers.indexOf(modifier$1, i$1 + 1) > -1 || addModifiers.indexOf(modifier$1) > -1) state.raise("Duplicate regular expression modifiers");
						}
					}
				}
			}
			if (state.eat(58)) {
				this.regexp_disjunction(state);
				if (state.eat(41)) return true;
				state.raise("Unterminated group");
			}
		}
		state.pos = start;
	}
	return false;
};
pp$1.regexp_eatCapturingGroup = function(state) {
	if (state.eat(40)) {
		if (this.options.ecmaVersion >= 9) this.regexp_groupSpecifier(state);
		else if (state.current() === 63) state.raise("Invalid group");
		this.regexp_disjunction(state);
		if (state.eat(41)) {
			state.numCapturingParens += 1;
			return true;
		}
		state.raise("Unterminated group");
	}
	return false;
};
pp$1.regexp_eatModifiers = function(state) {
	var modifiers = "";
	var ch = 0;
	while ((ch = state.current()) !== -1 && isRegularExpressionModifier(ch)) {
		modifiers += codePointToString(ch);
		state.advance();
	}
	return modifiers;
};
function isRegularExpressionModifier(ch) {
	return ch === 105 || ch === 109 || ch === 115;
}
pp$1.regexp_eatExtendedAtom = function(state) {
	return state.eat(46) || this.regexp_eatReverseSolidusAtomEscape(state) || this.regexp_eatCharacterClass(state) || this.regexp_eatUncapturingGroup(state) || this.regexp_eatCapturingGroup(state) || this.regexp_eatInvalidBracedQuantifier(state) || this.regexp_eatExtendedPatternCharacter(state);
};
pp$1.regexp_eatInvalidBracedQuantifier = function(state) {
	if (this.regexp_eatBracedQuantifier(state, true)) state.raise("Nothing to repeat");
	return false;
};
pp$1.regexp_eatSyntaxCharacter = function(state) {
	var ch = state.current();
	if (isSyntaxCharacter(ch)) {
		state.lastIntValue = ch;
		state.advance();
		return true;
	}
	return false;
};
function isSyntaxCharacter(ch) {
	return ch === 36 || ch >= 40 && ch <= 43 || ch === 46 || ch === 63 || ch >= 91 && ch <= 94 || ch >= 123 && ch <= 125;
}
pp$1.regexp_eatPatternCharacters = function(state) {
	var start = state.pos;
	var ch = 0;
	while ((ch = state.current()) !== -1 && !isSyntaxCharacter(ch)) state.advance();
	return state.pos !== start;
};
pp$1.regexp_eatExtendedPatternCharacter = function(state) {
	var ch = state.current();
	if (ch !== -1 && ch !== 36 && !(ch >= 40 && ch <= 43) && ch !== 46 && ch !== 63 && ch !== 91 && ch !== 94 && ch !== 124) {
		state.advance();
		return true;
	}
	return false;
};
pp$1.regexp_groupSpecifier = function(state) {
	if (state.eat(63)) {
		if (!this.regexp_eatGroupName(state)) state.raise("Invalid group");
		var trackDisjunction = this.options.ecmaVersion >= 16;
		var known = state.groupNames[state.lastStringValue];
		if (known) {
			if (trackDisjunction) {
				for (var i = 0, list = known; i < list.length; i += 1) if (!list[i].separatedFrom(state.branchID)) state.raise("Duplicate capture group name");
			} else state.raise("Duplicate capture group name");
		}
		if (trackDisjunction) (known || (state.groupNames[state.lastStringValue] = [])).push(state.branchID);
		else state.groupNames[state.lastStringValue] = true;
	}
};
pp$1.regexp_eatGroupName = function(state) {
	state.lastStringValue = "";
	if (state.eat(60)) {
		if (this.regexp_eatRegExpIdentifierName(state) && state.eat(62)) return true;
		state.raise("Invalid capture group name");
	}
	return false;
};
pp$1.regexp_eatRegExpIdentifierName = function(state) {
	state.lastStringValue = "";
	if (this.regexp_eatRegExpIdentifierStart(state)) {
		state.lastStringValue += codePointToString(state.lastIntValue);
		while (this.regexp_eatRegExpIdentifierPart(state)) state.lastStringValue += codePointToString(state.lastIntValue);
		return true;
	}
	return false;
};
pp$1.regexp_eatRegExpIdentifierStart = function(state) {
	var start = state.pos;
	var forceU = this.options.ecmaVersion >= 11;
	var ch = state.current(forceU);
	state.advance(forceU);
	if (ch === 92 && this.regexp_eatRegExpUnicodeEscapeSequence(state, forceU)) ch = state.lastIntValue;
	if (isRegExpIdentifierStart(ch)) {
		state.lastIntValue = ch;
		return true;
	}
	state.pos = start;
	return false;
};
function isRegExpIdentifierStart(ch) {
	return isIdentifierStart(ch, true) || ch === 36 || ch === 95;
}
pp$1.regexp_eatRegExpIdentifierPart = function(state) {
	var start = state.pos;
	var forceU = this.options.ecmaVersion >= 11;
	var ch = state.current(forceU);
	state.advance(forceU);
	if (ch === 92 && this.regexp_eatRegExpUnicodeEscapeSequence(state, forceU)) ch = state.lastIntValue;
	if (isRegExpIdentifierPart(ch)) {
		state.lastIntValue = ch;
		return true;
	}
	state.pos = start;
	return false;
};
function isRegExpIdentifierPart(ch) {
	return isIdentifierChar(ch, true) || ch === 36 || ch === 95 || ch === 8204 || ch === 8205;
}
pp$1.regexp_eatAtomEscape = function(state) {
	if (this.regexp_eatBackReference(state) || this.regexp_eatCharacterClassEscape(state) || this.regexp_eatCharacterEscape(state) || state.switchN && this.regexp_eatKGroupName(state)) return true;
	if (state.switchU) {
		if (state.current() === 99) state.raise("Invalid unicode escape");
		state.raise("Invalid escape");
	}
	return false;
};
pp$1.regexp_eatBackReference = function(state) {
	var start = state.pos;
	if (this.regexp_eatDecimalEscape(state)) {
		var n = state.lastIntValue;
		if (state.switchU) {
			if (n > state.maxBackReference) state.maxBackReference = n;
			return true;
		}
		if (n <= state.numCapturingParens) return true;
		state.pos = start;
	}
	return false;
};
pp$1.regexp_eatKGroupName = function(state) {
	if (state.eat(107)) {
		if (this.regexp_eatGroupName(state)) {
			state.backReferenceNames.push(state.lastStringValue);
			return true;
		}
		state.raise("Invalid named reference");
	}
	return false;
};
pp$1.regexp_eatCharacterEscape = function(state) {
	return this.regexp_eatControlEscape(state) || this.regexp_eatCControlLetter(state) || this.regexp_eatZero(state) || this.regexp_eatHexEscapeSequence(state) || this.regexp_eatRegExpUnicodeEscapeSequence(state, false) || !state.switchU && this.regexp_eatLegacyOctalEscapeSequence(state) || this.regexp_eatIdentityEscape(state);
};
pp$1.regexp_eatCControlLetter = function(state) {
	var start = state.pos;
	if (state.eat(99)) {
		if (this.regexp_eatControlLetter(state)) return true;
		state.pos = start;
	}
	return false;
};
pp$1.regexp_eatZero = function(state) {
	if (state.current() === 48 && !isDecimalDigit(state.lookahead())) {
		state.lastIntValue = 0;
		state.advance();
		return true;
	}
	return false;
};
pp$1.regexp_eatControlEscape = function(state) {
	var ch = state.current();
	if (ch === 116) {
		state.lastIntValue = 9;
		state.advance();
		return true;
	}
	if (ch === 110) {
		state.lastIntValue = 10;
		state.advance();
		return true;
	}
	if (ch === 118) {
		state.lastIntValue = 11;
		state.advance();
		return true;
	}
	if (ch === 102) {
		state.lastIntValue = 12;
		state.advance();
		return true;
	}
	if (ch === 114) {
		state.lastIntValue = 13;
		state.advance();
		return true;
	}
	return false;
};
pp$1.regexp_eatControlLetter = function(state) {
	var ch = state.current();
	if (isControlLetter(ch)) {
		state.lastIntValue = ch % 32;
		state.advance();
		return true;
	}
	return false;
};
function isControlLetter(ch) {
	return ch >= 65 && ch <= 90 || ch >= 97 && ch <= 122;
}
pp$1.regexp_eatRegExpUnicodeEscapeSequence = function(state, forceU) {
	if (forceU === void 0) forceU = false;
	var start = state.pos;
	var switchU = forceU || state.switchU;
	if (state.eat(117)) {
		if (this.regexp_eatFixedHexDigits(state, 4)) {
			var lead = state.lastIntValue;
			if (switchU && lead >= 55296 && lead <= 56319) {
				var leadSurrogateEnd = state.pos;
				if (state.eat(92) && state.eat(117) && this.regexp_eatFixedHexDigits(state, 4)) {
					var trail = state.lastIntValue;
					if (trail >= 56320 && trail <= 57343) {
						state.lastIntValue = (lead - 55296) * 1024 + (trail - 56320) + 65536;
						return true;
					}
				}
				state.pos = leadSurrogateEnd;
				state.lastIntValue = lead;
			}
			return true;
		}
		if (switchU && state.eat(123) && this.regexp_eatHexDigits(state) && state.eat(125) && isValidUnicode(state.lastIntValue)) return true;
		if (switchU) state.raise("Invalid unicode escape");
		state.pos = start;
	}
	return false;
};
function isValidUnicode(ch) {
	return ch >= 0 && ch <= 1114111;
}
pp$1.regexp_eatIdentityEscape = function(state) {
	if (state.switchU) {
		if (this.regexp_eatSyntaxCharacter(state)) return true;
		if (state.eat(47)) {
			state.lastIntValue = 47;
			return true;
		}
		return false;
	}
	var ch = state.current();
	if (ch !== 99 && (!state.switchN || ch !== 107)) {
		state.lastIntValue = ch;
		state.advance();
		return true;
	}
	return false;
};
pp$1.regexp_eatDecimalEscape = function(state) {
	state.lastIntValue = 0;
	var ch = state.current();
	if (ch >= 49 && ch <= 57) {
		do {
			state.lastIntValue = 10 * state.lastIntValue + (ch - 48);
			state.advance();
		} while ((ch = state.current()) >= 48 && ch <= 57);
		return true;
	}
	return false;
};
var CharSetNone = 0;
var CharSetOk = 1;
var CharSetString = 2;
pp$1.regexp_eatCharacterClassEscape = function(state) {
	var ch = state.current();
	if (isCharacterClassEscape(ch)) {
		state.lastIntValue = -1;
		state.advance();
		return CharSetOk;
	}
	var negate = false;
	if (state.switchU && this.options.ecmaVersion >= 9 && ((negate = ch === 80) || ch === 112)) {
		state.lastIntValue = -1;
		state.advance();
		var result;
		if (state.eat(123) && (result = this.regexp_eatUnicodePropertyValueExpression(state)) && state.eat(125)) {
			if (negate && result === CharSetString) state.raise("Invalid property name");
			return result;
		}
		state.raise("Invalid property name");
	}
	return CharSetNone;
};
function isCharacterClassEscape(ch) {
	return ch === 100 || ch === 68 || ch === 115 || ch === 83 || ch === 119 || ch === 87;
}
pp$1.regexp_eatUnicodePropertyValueExpression = function(state) {
	var start = state.pos;
	if (this.regexp_eatUnicodePropertyName(state) && state.eat(61)) {
		var name = state.lastStringValue;
		if (this.regexp_eatUnicodePropertyValue(state)) {
			var value = state.lastStringValue;
			this.regexp_validateUnicodePropertyNameAndValue(state, name, value);
			return CharSetOk;
		}
	}
	state.pos = start;
	if (this.regexp_eatLoneUnicodePropertyNameOrValue(state)) {
		var nameOrValue = state.lastStringValue;
		return this.regexp_validateUnicodePropertyNameOrValue(state, nameOrValue);
	}
	return CharSetNone;
};
pp$1.regexp_validateUnicodePropertyNameAndValue = function(state, name, value) {
	if (!hasOwn(state.unicodeProperties.nonBinary, name)) state.raise("Invalid property name");
	if (!state.unicodeProperties.nonBinary[name].test(value)) state.raise("Invalid property value");
};
pp$1.regexp_validateUnicodePropertyNameOrValue = function(state, nameOrValue) {
	if (state.unicodeProperties.binary.test(nameOrValue)) return CharSetOk;
	if (state.switchV && state.unicodeProperties.binaryOfStrings.test(nameOrValue)) return CharSetString;
	state.raise("Invalid property name");
};
pp$1.regexp_eatUnicodePropertyName = function(state) {
	var ch = 0;
	state.lastStringValue = "";
	while (isUnicodePropertyNameCharacter(ch = state.current())) {
		state.lastStringValue += codePointToString(ch);
		state.advance();
	}
	return state.lastStringValue !== "";
};
function isUnicodePropertyNameCharacter(ch) {
	return isControlLetter(ch) || ch === 95;
}
pp$1.regexp_eatUnicodePropertyValue = function(state) {
	var ch = 0;
	state.lastStringValue = "";
	while (isUnicodePropertyValueCharacter(ch = state.current())) {
		state.lastStringValue += codePointToString(ch);
		state.advance();
	}
	return state.lastStringValue !== "";
};
function isUnicodePropertyValueCharacter(ch) {
	return isUnicodePropertyNameCharacter(ch) || isDecimalDigit(ch);
}
pp$1.regexp_eatLoneUnicodePropertyNameOrValue = function(state) {
	return this.regexp_eatUnicodePropertyValue(state);
};
pp$1.regexp_eatCharacterClass = function(state) {
	if (state.eat(91)) {
		var negate = state.eat(94);
		var result = this.regexp_classContents(state);
		if (!state.eat(93)) state.raise("Unterminated character class");
		if (negate && result === CharSetString) state.raise("Negated character class may contain strings");
		return true;
	}
	return false;
};
pp$1.regexp_classContents = function(state) {
	if (state.current() === 93) return CharSetOk;
	if (state.switchV) return this.regexp_classSetExpression(state);
	this.regexp_nonEmptyClassRanges(state);
	return CharSetOk;
};
pp$1.regexp_nonEmptyClassRanges = function(state) {
	while (this.regexp_eatClassAtom(state)) {
		var left = state.lastIntValue;
		if (state.eat(45) && this.regexp_eatClassAtom(state)) {
			var right = state.lastIntValue;
			if (state.switchU && (left === -1 || right === -1)) state.raise("Invalid character class");
			if (left !== -1 && right !== -1 && left > right) state.raise("Range out of order in character class");
		}
	}
};
pp$1.regexp_eatClassAtom = function(state) {
	var start = state.pos;
	if (state.eat(92)) {
		if (this.regexp_eatClassEscape(state)) return true;
		if (state.switchU) {
			var ch$1 = state.current();
			if (ch$1 === 99 || isOctalDigit(ch$1)) state.raise("Invalid class escape");
			state.raise("Invalid escape");
		}
		state.pos = start;
	}
	var ch = state.current();
	if (ch !== 93) {
		state.lastIntValue = ch;
		state.advance();
		return true;
	}
	return false;
};
pp$1.regexp_eatClassEscape = function(state) {
	var start = state.pos;
	if (state.eat(98)) {
		state.lastIntValue = 8;
		return true;
	}
	if (state.switchU && state.eat(45)) {
		state.lastIntValue = 45;
		return true;
	}
	if (!state.switchU && state.eat(99)) {
		if (this.regexp_eatClassControlLetter(state)) return true;
		state.pos = start;
	}
	return this.regexp_eatCharacterClassEscape(state) || this.regexp_eatCharacterEscape(state);
};
pp$1.regexp_classSetExpression = function(state) {
	var result = CharSetOk, subResult;
	if (this.regexp_eatClassSetRange(state));
	else if (subResult = this.regexp_eatClassSetOperand(state)) {
		if (subResult === CharSetString) result = CharSetString;
		var start = state.pos;
		while (state.eatChars([38, 38])) {
			if (state.current() !== 38 && (subResult = this.regexp_eatClassSetOperand(state))) {
				if (subResult !== CharSetString) result = CharSetOk;
				continue;
			}
			state.raise("Invalid character in character class");
		}
		if (start !== state.pos) return result;
		while (state.eatChars([45, 45])) {
			if (this.regexp_eatClassSetOperand(state)) continue;
			state.raise("Invalid character in character class");
		}
		if (start !== state.pos) return result;
	} else state.raise("Invalid character in character class");
	for (;;) {
		if (this.regexp_eatClassSetRange(state)) continue;
		subResult = this.regexp_eatClassSetOperand(state);
		if (!subResult) return result;
		if (subResult === CharSetString) result = CharSetString;
	}
};
pp$1.regexp_eatClassSetRange = function(state) {
	var start = state.pos;
	if (this.regexp_eatClassSetCharacter(state)) {
		var left = state.lastIntValue;
		if (state.eat(45) && this.regexp_eatClassSetCharacter(state)) {
			var right = state.lastIntValue;
			if (left !== -1 && right !== -1 && left > right) state.raise("Range out of order in character class");
			return true;
		}
		state.pos = start;
	}
	return false;
};
pp$1.regexp_eatClassSetOperand = function(state) {
	if (this.regexp_eatClassSetCharacter(state)) return CharSetOk;
	return this.regexp_eatClassStringDisjunction(state) || this.regexp_eatNestedClass(state);
};
pp$1.regexp_eatNestedClass = function(state) {
	var start = state.pos;
	if (state.eat(91)) {
		var negate = state.eat(94);
		var result = this.regexp_classContents(state);
		if (state.eat(93)) {
			if (negate && result === CharSetString) state.raise("Negated character class may contain strings");
			return result;
		}
		state.pos = start;
	}
	if (state.eat(92)) {
		var result$1 = this.regexp_eatCharacterClassEscape(state);
		if (result$1) return result$1;
		state.pos = start;
	}
	return null;
};
pp$1.regexp_eatClassStringDisjunction = function(state) {
	var start = state.pos;
	if (state.eatChars([92, 113])) {
		if (state.eat(123)) {
			var result = this.regexp_classStringDisjunctionContents(state);
			if (state.eat(125)) return result;
		} else state.raise("Invalid escape");
		state.pos = start;
	}
	return null;
};
pp$1.regexp_classStringDisjunctionContents = function(state) {
	var result = this.regexp_classString(state);
	while (state.eat(124)) if (this.regexp_classString(state) === CharSetString) result = CharSetString;
	return result;
};
pp$1.regexp_classString = function(state) {
	var count = 0;
	while (this.regexp_eatClassSetCharacter(state)) count++;
	return count === 1 ? CharSetOk : CharSetString;
};
pp$1.regexp_eatClassSetCharacter = function(state) {
	var start = state.pos;
	if (state.eat(92)) {
		if (this.regexp_eatCharacterEscape(state) || this.regexp_eatClassSetReservedPunctuator(state)) return true;
		if (state.eat(98)) {
			state.lastIntValue = 8;
			return true;
		}
		state.pos = start;
		return false;
	}
	var ch = state.current();
	if (ch < 0 || ch === state.lookahead() && isClassSetReservedDoublePunctuatorCharacter(ch)) return false;
	if (isClassSetSyntaxCharacter(ch)) return false;
	state.advance();
	state.lastIntValue = ch;
	return true;
};
function isClassSetReservedDoublePunctuatorCharacter(ch) {
	return ch === 33 || ch >= 35 && ch <= 38 || ch >= 42 && ch <= 44 || ch === 46 || ch >= 58 && ch <= 64 || ch === 94 || ch === 96 || ch === 126;
}
function isClassSetSyntaxCharacter(ch) {
	return ch === 40 || ch === 41 || ch === 45 || ch === 47 || ch >= 91 && ch <= 93 || ch >= 123 && ch <= 125;
}
pp$1.regexp_eatClassSetReservedPunctuator = function(state) {
	var ch = state.current();
	if (isClassSetReservedPunctuator(ch)) {
		state.lastIntValue = ch;
		state.advance();
		return true;
	}
	return false;
};
function isClassSetReservedPunctuator(ch) {
	return ch === 33 || ch === 35 || ch === 37 || ch === 38 || ch === 44 || ch === 45 || ch >= 58 && ch <= 62 || ch === 64 || ch === 96 || ch === 126;
}
pp$1.regexp_eatClassControlLetter = function(state) {
	var ch = state.current();
	if (isDecimalDigit(ch) || ch === 95) {
		state.lastIntValue = ch % 32;
		state.advance();
		return true;
	}
	return false;
};
pp$1.regexp_eatHexEscapeSequence = function(state) {
	var start = state.pos;
	if (state.eat(120)) {
		if (this.regexp_eatFixedHexDigits(state, 2)) return true;
		if (state.switchU) state.raise("Invalid escape");
		state.pos = start;
	}
	return false;
};
pp$1.regexp_eatDecimalDigits = function(state) {
	var start = state.pos;
	var ch = 0;
	state.lastIntValue = 0;
	while (isDecimalDigit(ch = state.current())) {
		state.lastIntValue = 10 * state.lastIntValue + (ch - 48);
		state.advance();
	}
	return state.pos !== start;
};
function isDecimalDigit(ch) {
	return ch >= 48 && ch <= 57;
}
pp$1.regexp_eatHexDigits = function(state) {
	var start = state.pos;
	var ch = 0;
	state.lastIntValue = 0;
	while (isHexDigit(ch = state.current())) {
		state.lastIntValue = 16 * state.lastIntValue + hexToInt(ch);
		state.advance();
	}
	return state.pos !== start;
};
function isHexDigit(ch) {
	return ch >= 48 && ch <= 57 || ch >= 65 && ch <= 70 || ch >= 97 && ch <= 102;
}
function hexToInt(ch) {
	if (ch >= 65 && ch <= 70) return 10 + (ch - 65);
	if (ch >= 97 && ch <= 102) return 10 + (ch - 97);
	return ch - 48;
}
pp$1.regexp_eatLegacyOctalEscapeSequence = function(state) {
	if (this.regexp_eatOctalDigit(state)) {
		var n1 = state.lastIntValue;
		if (this.regexp_eatOctalDigit(state)) {
			var n2 = state.lastIntValue;
			if (n1 <= 3 && this.regexp_eatOctalDigit(state)) state.lastIntValue = n1 * 64 + n2 * 8 + state.lastIntValue;
			else state.lastIntValue = n1 * 8 + n2;
		} else state.lastIntValue = n1;
		return true;
	}
	return false;
};
pp$1.regexp_eatOctalDigit = function(state) {
	var ch = state.current();
	if (isOctalDigit(ch)) {
		state.lastIntValue = ch - 48;
		state.advance();
		return true;
	}
	state.lastIntValue = 0;
	return false;
};
function isOctalDigit(ch) {
	return ch >= 48 && ch <= 55;
}
pp$1.regexp_eatFixedHexDigits = function(state, length) {
	var start = state.pos;
	state.lastIntValue = 0;
	for (var i = 0; i < length; ++i) {
		var ch = state.current();
		if (!isHexDigit(ch)) {
			state.pos = start;
			return false;
		}
		state.lastIntValue = 16 * state.lastIntValue + hexToInt(ch);
		state.advance();
	}
	return true;
};
var Token = function Token(p) {
	this.type = p.type;
	this.value = p.value;
	this.start = p.start;
	this.end = p.end;
	if (p.options.locations) this.loc = new SourceLocation(p, p.startLoc, p.endLoc);
	if (p.options.ranges) this.range = [p.start, p.end];
};
var pp = Parser.prototype;
pp.next = function(ignoreEscapeSequenceInKeyword) {
	if (!ignoreEscapeSequenceInKeyword && this.type.keyword && this.containsEsc) this.raiseRecoverable(this.start, "Escape sequence in keyword " + this.type.keyword);
	if (this.options.onToken) this.options.onToken(new Token(this));
	this.lastTokEnd = this.end;
	this.lastTokStart = this.start;
	this.lastTokEndLoc = this.endLoc;
	this.lastTokStartLoc = this.startLoc;
	this.nextToken();
};
pp.getToken = function() {
	this.next();
	return new Token(this);
};
if (typeof Symbol !== "undefined") pp[Symbol.iterator] = function() {
	var this$1$1 = this;
	return { next: function() {
		var token = this$1$1.getToken();
		return {
			done: token.type === types$1.eof,
			value: token
		};
	} };
};
pp.nextToken = function() {
	var curContext = this.curContext();
	if (!curContext || !curContext.preserveSpace) this.skipSpace();
	this.start = this.pos;
	if (this.options.locations) this.startLoc = this.curPosition();
	if (this.pos >= this.input.length) return this.finishToken(types$1.eof);
	if (curContext.override) return curContext.override(this);
	else this.readToken(this.fullCharCodeAtPos());
};
pp.readToken = function(code) {
	if (isIdentifierStart(code, this.options.ecmaVersion >= 6) || code === 92) return this.readWord();
	return this.getTokenFromCode(code);
};
pp.fullCharCodeAtPos = function() {
	var code = this.input.charCodeAt(this.pos);
	if (code <= 55295 || code >= 56320) return code;
	var next = this.input.charCodeAt(this.pos + 1);
	return next <= 56319 || next >= 57344 ? code : (code << 10) + next - 56613888;
};
pp.skipBlockComment = function() {
	var startLoc = this.options.onComment && this.curPosition();
	var start = this.pos, end = this.input.indexOf("*/", this.pos += 2);
	if (end === -1) this.raise(this.pos - 2, "Unterminated comment");
	this.pos = end + 2;
	if (this.options.locations) for (var nextBreak = void 0, pos = start; (nextBreak = nextLineBreak(this.input, pos, this.pos)) > -1;) {
		++this.curLine;
		pos = this.lineStart = nextBreak;
	}
	if (this.options.onComment) this.options.onComment(true, this.input.slice(start + 2, end), start, this.pos, startLoc, this.curPosition());
};
pp.skipLineComment = function(startSkip) {
	var start = this.pos;
	var startLoc = this.options.onComment && this.curPosition();
	var ch = this.input.charCodeAt(this.pos += startSkip);
	while (this.pos < this.input.length && !isNewLine(ch)) ch = this.input.charCodeAt(++this.pos);
	if (this.options.onComment) this.options.onComment(false, this.input.slice(start + startSkip, this.pos), start, this.pos, startLoc, this.curPosition());
};
pp.skipSpace = function() {
	loop: while (this.pos < this.input.length) {
		var ch = this.input.charCodeAt(this.pos);
		switch (ch) {
			case 32:
			case 160:
				++this.pos;
				break;
			case 13: if (this.input.charCodeAt(this.pos + 1) === 10) ++this.pos;
			case 10:
			case 8232:
			case 8233:
				++this.pos;
				if (this.options.locations) {
					++this.curLine;
					this.lineStart = this.pos;
				}
				break;
			case 47:
				switch (this.input.charCodeAt(this.pos + 1)) {
					case 42:
						this.skipBlockComment();
						break;
					case 47:
						this.skipLineComment(2);
						break;
					default: break loop;
				}
				break;
			default: if (ch > 8 && ch < 14 || ch >= 5760 && nonASCIIwhitespace.test(String.fromCharCode(ch))) ++this.pos;
			else break loop;
		}
	}
};
pp.finishToken = function(type, val) {
	this.end = this.pos;
	if (this.options.locations) this.endLoc = this.curPosition();
	var prevType = this.type;
	this.type = type;
	this.value = val;
	this.updateContext(prevType);
};
pp.readToken_dot = function() {
	var next = this.input.charCodeAt(this.pos + 1);
	if (next >= 48 && next <= 57) return this.readNumber(true);
	var next2 = this.input.charCodeAt(this.pos + 2);
	if (this.options.ecmaVersion >= 6 && next === 46 && next2 === 46) {
		this.pos += 3;
		return this.finishToken(types$1.ellipsis);
	} else {
		++this.pos;
		return this.finishToken(types$1.dot);
	}
};
pp.readToken_slash = function() {
	var next = this.input.charCodeAt(this.pos + 1);
	if (this.exprAllowed) {
		++this.pos;
		return this.readRegexp();
	}
	if (next === 61) return this.finishOp(types$1.assign, 2);
	return this.finishOp(types$1.slash, 1);
};
pp.readToken_mult_modulo_exp = function(code) {
	var next = this.input.charCodeAt(this.pos + 1);
	var size = 1;
	var tokentype = code === 42 ? types$1.star : types$1.modulo;
	if (this.options.ecmaVersion >= 7 && code === 42 && next === 42) {
		++size;
		tokentype = types$1.starstar;
		next = this.input.charCodeAt(this.pos + 2);
	}
	if (next === 61) return this.finishOp(types$1.assign, size + 1);
	return this.finishOp(tokentype, size);
};
pp.readToken_pipe_amp = function(code) {
	var next = this.input.charCodeAt(this.pos + 1);
	if (next === code) {
		if (this.options.ecmaVersion >= 12) {
			if (this.input.charCodeAt(this.pos + 2) === 61) return this.finishOp(types$1.assign, 3);
		}
		return this.finishOp(code === 124 ? types$1.logicalOR : types$1.logicalAND, 2);
	}
	if (next === 61) return this.finishOp(types$1.assign, 2);
	return this.finishOp(code === 124 ? types$1.bitwiseOR : types$1.bitwiseAND, 1);
};
pp.readToken_caret = function() {
	if (this.input.charCodeAt(this.pos + 1) === 61) return this.finishOp(types$1.assign, 2);
	return this.finishOp(types$1.bitwiseXOR, 1);
};
pp.readToken_plus_min = function(code) {
	var next = this.input.charCodeAt(this.pos + 1);
	if (next === code) {
		if (next === 45 && !this.inModule && this.input.charCodeAt(this.pos + 2) === 62 && (this.lastTokEnd === 0 || lineBreak.test(this.input.slice(this.lastTokEnd, this.pos)))) {
			this.skipLineComment(3);
			this.skipSpace();
			return this.nextToken();
		}
		return this.finishOp(types$1.incDec, 2);
	}
	if (next === 61) return this.finishOp(types$1.assign, 2);
	return this.finishOp(types$1.plusMin, 1);
};
pp.readToken_lt_gt = function(code) {
	var next = this.input.charCodeAt(this.pos + 1);
	var size = 1;
	if (next === code) {
		size = code === 62 && this.input.charCodeAt(this.pos + 2) === 62 ? 3 : 2;
		if (this.input.charCodeAt(this.pos + size) === 61) return this.finishOp(types$1.assign, size + 1);
		return this.finishOp(types$1.bitShift, size);
	}
	if (next === 33 && code === 60 && !this.inModule && this.input.charCodeAt(this.pos + 2) === 45 && this.input.charCodeAt(this.pos + 3) === 45) {
		this.skipLineComment(4);
		this.skipSpace();
		return this.nextToken();
	}
	if (next === 61) size = 2;
	return this.finishOp(types$1.relational, size);
};
pp.readToken_eq_excl = function(code) {
	var next = this.input.charCodeAt(this.pos + 1);
	if (next === 61) return this.finishOp(types$1.equality, this.input.charCodeAt(this.pos + 2) === 61 ? 3 : 2);
	if (code === 61 && next === 62 && this.options.ecmaVersion >= 6) {
		this.pos += 2;
		return this.finishToken(types$1.arrow);
	}
	return this.finishOp(code === 61 ? types$1.eq : types$1.prefix, 1);
};
pp.readToken_question = function() {
	var ecmaVersion = this.options.ecmaVersion;
	if (ecmaVersion >= 11) {
		var next = this.input.charCodeAt(this.pos + 1);
		if (next === 46) {
			var next2 = this.input.charCodeAt(this.pos + 2);
			if (next2 < 48 || next2 > 57) return this.finishOp(types$1.questionDot, 2);
		}
		if (next === 63) {
			if (ecmaVersion >= 12) {
				if (this.input.charCodeAt(this.pos + 2) === 61) return this.finishOp(types$1.assign, 3);
			}
			return this.finishOp(types$1.coalesce, 2);
		}
	}
	return this.finishOp(types$1.question, 1);
};
pp.readToken_numberSign = function() {
	var ecmaVersion = this.options.ecmaVersion;
	var code = 35;
	if (ecmaVersion >= 13) {
		++this.pos;
		code = this.fullCharCodeAtPos();
		if (isIdentifierStart(code, true) || code === 92) return this.finishToken(types$1.privateId, this.readWord1());
	}
	this.raise(this.pos, "Unexpected character '" + codePointToString(code) + "'");
};
pp.getTokenFromCode = function(code) {
	switch (code) {
		case 46: return this.readToken_dot();
		case 40:
			++this.pos;
			return this.finishToken(types$1.parenL);
		case 41:
			++this.pos;
			return this.finishToken(types$1.parenR);
		case 59:
			++this.pos;
			return this.finishToken(types$1.semi);
		case 44:
			++this.pos;
			return this.finishToken(types$1.comma);
		case 91:
			++this.pos;
			return this.finishToken(types$1.bracketL);
		case 93:
			++this.pos;
			return this.finishToken(types$1.bracketR);
		case 123:
			++this.pos;
			return this.finishToken(types$1.braceL);
		case 125:
			++this.pos;
			return this.finishToken(types$1.braceR);
		case 58:
			++this.pos;
			return this.finishToken(types$1.colon);
		case 96:
			if (this.options.ecmaVersion < 6) break;
			++this.pos;
			return this.finishToken(types$1.backQuote);
		case 48:
			var next = this.input.charCodeAt(this.pos + 1);
			if (next === 120 || next === 88) return this.readRadixNumber(16);
			if (this.options.ecmaVersion >= 6) {
				if (next === 111 || next === 79) return this.readRadixNumber(8);
				if (next === 98 || next === 66) return this.readRadixNumber(2);
			}
		case 49:
		case 50:
		case 51:
		case 52:
		case 53:
		case 54:
		case 55:
		case 56:
		case 57: return this.readNumber(false);
		case 34:
		case 39: return this.readString(code);
		case 47: return this.readToken_slash();
		case 37:
		case 42: return this.readToken_mult_modulo_exp(code);
		case 124:
		case 38: return this.readToken_pipe_amp(code);
		case 94: return this.readToken_caret();
		case 43:
		case 45: return this.readToken_plus_min(code);
		case 60:
		case 62: return this.readToken_lt_gt(code);
		case 61:
		case 33: return this.readToken_eq_excl(code);
		case 63: return this.readToken_question();
		case 126: return this.finishOp(types$1.prefix, 1);
		case 35: return this.readToken_numberSign();
	}
	this.raise(this.pos, "Unexpected character '" + codePointToString(code) + "'");
};
pp.finishOp = function(type, size) {
	var str = this.input.slice(this.pos, this.pos + size);
	this.pos += size;
	return this.finishToken(type, str);
};
pp.readRegexp = function() {
	var escaped, inClass, start = this.pos;
	for (;;) {
		if (this.pos >= this.input.length) this.raise(start, "Unterminated regular expression");
		var ch = this.input.charAt(this.pos);
		if (lineBreak.test(ch)) this.raise(start, "Unterminated regular expression");
		if (!escaped) {
			if (ch === "[") inClass = true;
			else if (ch === "]" && inClass) inClass = false;
			else if (ch === "/" && !inClass) break;
			escaped = ch === "\\";
		} else escaped = false;
		++this.pos;
	}
	var pattern = this.input.slice(start, this.pos);
	++this.pos;
	var flagsStart = this.pos;
	var flags = this.readWord1();
	if (this.containsEsc) this.unexpected(flagsStart);
	var state = this.regexpState || (this.regexpState = new RegExpValidationState(this));
	state.reset(start, pattern, flags);
	this.validateRegExpFlags(state);
	this.validateRegExpPattern(state);
	var value = null;
	try {
		value = new RegExp(pattern, flags);
	} catch (e) {}
	return this.finishToken(types$1.regexp, {
		pattern,
		flags,
		value
	});
};
pp.readInt = function(radix, len, maybeLegacyOctalNumericLiteral) {
	var allowSeparators = this.options.ecmaVersion >= 12 && len === void 0;
	var isLegacyOctalNumericLiteral = maybeLegacyOctalNumericLiteral && this.input.charCodeAt(this.pos) === 48;
	var start = this.pos, total = 0, lastCode = 0;
	for (var i = 0, e = len == null ? Infinity : len; i < e; ++i, ++this.pos) {
		var code = this.input.charCodeAt(this.pos), val = void 0;
		if (allowSeparators && code === 95) {
			if (isLegacyOctalNumericLiteral) this.raiseRecoverable(this.pos, "Numeric separator is not allowed in legacy octal numeric literals");
			if (lastCode === 95) this.raiseRecoverable(this.pos, "Numeric separator must be exactly one underscore");
			if (i === 0) this.raiseRecoverable(this.pos, "Numeric separator is not allowed at the first of digits");
			lastCode = code;
			continue;
		}
		if (code >= 97) val = code - 97 + 10;
		else if (code >= 65) val = code - 65 + 10;
		else if (code >= 48 && code <= 57) val = code - 48;
		else val = Infinity;
		if (val >= radix) break;
		lastCode = code;
		total = total * radix + val;
	}
	if (allowSeparators && lastCode === 95) this.raiseRecoverable(this.pos - 1, "Numeric separator is not allowed at the last of digits");
	if (this.pos === start || len != null && this.pos - start !== len) return null;
	return total;
};
function stringToNumber(str, isLegacyOctalNumericLiteral) {
	if (isLegacyOctalNumericLiteral) return parseInt(str, 8);
	return parseFloat(str.replace(/_/g, ""));
}
function stringToBigInt(str) {
	if (typeof BigInt !== "function") return null;
	return BigInt(str.replace(/_/g, ""));
}
pp.readRadixNumber = function(radix) {
	var start = this.pos;
	this.pos += 2;
	var val = this.readInt(radix);
	if (val == null) this.raise(this.start + 2, "Expected number in radix " + radix);
	if (this.options.ecmaVersion >= 11 && this.input.charCodeAt(this.pos) === 110) {
		val = stringToBigInt(this.input.slice(start, this.pos));
		++this.pos;
	} else if (isIdentifierStart(this.fullCharCodeAtPos())) this.raise(this.pos, "Identifier directly after number");
	return this.finishToken(types$1.num, val);
};
pp.readNumber = function(startsWithDot) {
	var start = this.pos;
	if (!startsWithDot && this.readInt(10, void 0, true) === null) this.raise(start, "Invalid number");
	var octal = this.pos - start >= 2 && this.input.charCodeAt(start) === 48;
	if (octal && this.strict) this.raise(start, "Invalid number");
	var next = this.input.charCodeAt(this.pos);
	if (!octal && !startsWithDot && this.options.ecmaVersion >= 11 && next === 110) {
		var val$1 = stringToBigInt(this.input.slice(start, this.pos));
		++this.pos;
		if (isIdentifierStart(this.fullCharCodeAtPos())) this.raise(this.pos, "Identifier directly after number");
		return this.finishToken(types$1.num, val$1);
	}
	if (octal && /[89]/.test(this.input.slice(start, this.pos))) octal = false;
	if (next === 46 && !octal) {
		++this.pos;
		this.readInt(10);
		next = this.input.charCodeAt(this.pos);
	}
	if ((next === 69 || next === 101) && !octal) {
		next = this.input.charCodeAt(++this.pos);
		if (next === 43 || next === 45) ++this.pos;
		if (this.readInt(10) === null) this.raise(start, "Invalid number");
	}
	if (isIdentifierStart(this.fullCharCodeAtPos())) this.raise(this.pos, "Identifier directly after number");
	var val = stringToNumber(this.input.slice(start, this.pos), octal);
	return this.finishToken(types$1.num, val);
};
pp.readCodePoint = function() {
	var ch = this.input.charCodeAt(this.pos), code;
	if (ch === 123) {
		if (this.options.ecmaVersion < 6) this.unexpected();
		var codePos = ++this.pos;
		code = this.readHexChar(this.input.indexOf("}", this.pos) - this.pos);
		++this.pos;
		if (code > 1114111) this.invalidStringToken(codePos, "Code point out of bounds");
	} else code = this.readHexChar(4);
	return code;
};
pp.readString = function(quote) {
	var out = "", chunkStart = ++this.pos;
	for (;;) {
		if (this.pos >= this.input.length) this.raise(this.start, "Unterminated string constant");
		var ch = this.input.charCodeAt(this.pos);
		if (ch === quote) break;
		if (ch === 92) {
			out += this.input.slice(chunkStart, this.pos);
			out += this.readEscapedChar(false);
			chunkStart = this.pos;
		} else if (ch === 8232 || ch === 8233) {
			if (this.options.ecmaVersion < 10) this.raise(this.start, "Unterminated string constant");
			++this.pos;
			if (this.options.locations) {
				this.curLine++;
				this.lineStart = this.pos;
			}
		} else {
			if (isNewLine(ch)) this.raise(this.start, "Unterminated string constant");
			++this.pos;
		}
	}
	out += this.input.slice(chunkStart, this.pos++);
	return this.finishToken(types$1.string, out);
};
var INVALID_TEMPLATE_ESCAPE_ERROR = {};
pp.tryReadTemplateToken = function() {
	this.inTemplateElement = true;
	try {
		this.readTmplToken();
	} catch (err) {
		if (err === INVALID_TEMPLATE_ESCAPE_ERROR) this.readInvalidTemplateToken();
		else throw err;
	}
	this.inTemplateElement = false;
};
pp.invalidStringToken = function(position, message) {
	if (this.inTemplateElement && this.options.ecmaVersion >= 9) throw INVALID_TEMPLATE_ESCAPE_ERROR;
	else this.raise(position, message);
};
pp.readTmplToken = function() {
	var out = "", chunkStart = this.pos;
	for (;;) {
		if (this.pos >= this.input.length) this.raise(this.start, "Unterminated template");
		var ch = this.input.charCodeAt(this.pos);
		if (ch === 96 || ch === 36 && this.input.charCodeAt(this.pos + 1) === 123) {
			if (this.pos === this.start && (this.type === types$1.template || this.type === types$1.invalidTemplate)) {
				if (ch === 36) {
					this.pos += 2;
					return this.finishToken(types$1.dollarBraceL);
				} else {
					++this.pos;
					return this.finishToken(types$1.backQuote);
				}
			}
			out += this.input.slice(chunkStart, this.pos);
			return this.finishToken(types$1.template, out);
		}
		if (ch === 92) {
			out += this.input.slice(chunkStart, this.pos);
			out += this.readEscapedChar(true);
			chunkStart = this.pos;
		} else if (isNewLine(ch)) {
			out += this.input.slice(chunkStart, this.pos);
			++this.pos;
			switch (ch) {
				case 13: if (this.input.charCodeAt(this.pos) === 10) ++this.pos;
				case 10:
					out += "\n";
					break;
				default: out += String.fromCharCode(ch);
			}
			if (this.options.locations) {
				++this.curLine;
				this.lineStart = this.pos;
			}
			chunkStart = this.pos;
		} else ++this.pos;
	}
};
pp.readInvalidTemplateToken = function() {
	for (; this.pos < this.input.length; this.pos++) switch (this.input[this.pos]) {
		case "\\":
			++this.pos;
			break;
		case "$": if (this.input[this.pos + 1] !== "{") break;
		case "`": return this.finishToken(types$1.invalidTemplate, this.input.slice(this.start, this.pos));
		case "\r": if (this.input[this.pos + 1] === "\n") ++this.pos;
		case "\n":
		case "\u2028":
		case "\u2029":
			++this.curLine;
			this.lineStart = this.pos + 1;
	}
	this.raise(this.start, "Unterminated template");
};
pp.readEscapedChar = function(inTemplate) {
	var ch = this.input.charCodeAt(++this.pos);
	++this.pos;
	switch (ch) {
		case 110: return "\n";
		case 114: return "\r";
		case 120: return String.fromCharCode(this.readHexChar(2));
		case 117: return codePointToString(this.readCodePoint());
		case 116: return "	";
		case 98: return "\b";
		case 118: return "\v";
		case 102: return "\f";
		case 13: if (this.input.charCodeAt(this.pos) === 10) ++this.pos;
		case 10:
			if (this.options.locations) {
				this.lineStart = this.pos;
				++this.curLine;
			}
			return "";
		case 56:
		case 57:
			if (this.strict) this.invalidStringToken(this.pos - 1, "Invalid escape sequence");
			if (inTemplate) {
				var codePos = this.pos - 1;
				this.invalidStringToken(codePos, "Invalid escape sequence in template string");
			}
		default:
			if (ch >= 48 && ch <= 55) {
				var octalStr = this.input.substr(this.pos - 1, 3).match(/^[0-7]+/)[0];
				var octal = parseInt(octalStr, 8);
				if (octal > 255) {
					octalStr = octalStr.slice(0, -1);
					octal = parseInt(octalStr, 8);
				}
				this.pos += octalStr.length - 1;
				ch = this.input.charCodeAt(this.pos);
				if ((octalStr !== "0" || ch === 56 || ch === 57) && (this.strict || inTemplate)) this.invalidStringToken(this.pos - 1 - octalStr.length, inTemplate ? "Octal literal in template string" : "Octal literal in strict mode");
				return String.fromCharCode(octal);
			}
			if (isNewLine(ch)) {
				if (this.options.locations) {
					this.lineStart = this.pos;
					++this.curLine;
				}
				return "";
			}
			return String.fromCharCode(ch);
	}
};
pp.readHexChar = function(len) {
	var codePos = this.pos;
	var n = this.readInt(16, len);
	if (n === null) this.invalidStringToken(codePos, "Bad character escape sequence");
	return n;
};
pp.readWord1 = function() {
	this.containsEsc = false;
	var word = "", first = true, chunkStart = this.pos;
	var astral = this.options.ecmaVersion >= 6;
	while (this.pos < this.input.length) {
		var ch = this.fullCharCodeAtPos();
		if (isIdentifierChar(ch, astral)) this.pos += ch <= 65535 ? 1 : 2;
		else if (ch === 92) {
			this.containsEsc = true;
			word += this.input.slice(chunkStart, this.pos);
			var escStart = this.pos;
			if (this.input.charCodeAt(++this.pos) !== 117) this.invalidStringToken(this.pos, "Expecting Unicode escape sequence \\uXXXX");
			++this.pos;
			var esc = this.readCodePoint();
			if (!(first ? isIdentifierStart : isIdentifierChar)(esc, astral)) this.invalidStringToken(escStart, "Invalid Unicode escape");
			word += codePointToString(esc);
			chunkStart = this.pos;
		} else break;
		first = false;
	}
	return word + this.input.slice(chunkStart, this.pos);
};
pp.readWord = function() {
	var word = this.readWord1();
	var type = types$1.name;
	if (this.keywords.test(word)) type = keywords[word];
	return this.finishToken(type, word);
};
Parser.acorn = {
	Parser,
	version: "8.15.0",
	defaultOptions,
	Position,
	SourceLocation,
	getLineInfo,
	Node,
	TokenType,
	tokTypes: types$1,
	keywordTypes: keywords,
	TokContext,
	tokContexts: types$2,
	isIdentifierChar,
	isIdentifierStart,
	Token,
	isNewLine,
	lineBreak,
	lineBreakG,
	nonASCIIwhitespace
};
function parse(input, options) {
	return Parser.parse(input, options);
}
// ../../node_modules/@workflow/core/dist/runtime/dynamic-workflow.js
/**
* Dynamic workflow source: starting a run from a workflow function that is
* not in the deployment's build-time manifest.
*
* The normal path compiles workflow functions at build time — the SWC plugin
* rewrites `"use workflow"` bodies, the builder bundles them, and `start()`
* names one by the `workflowId` the transform stamped on it. Dynamic source
* covers orchestration the application assembles after the deployment exists,
* over a fixed catalog of deployed steps.
*
* This module owns the compile half of that: validating the source, deriving
* a stable workflow id from it, and generating the VM code that registers it.
* The generated code — not the source — is what gets stored with the run and
* replayed, so the module is also the format boundary: a run replays byte-for-byte
* the code it started on, and changing the generator here does not retroactively
* change what an in-flight run executes.
*
* Deliberately not a security sandbox. The workflow VM enforces determinism,
* not isolation from malicious JavaScript, so dynamic source is trusted
* application code with the full privileges of the deployment's functions.
* The `steps` allowlist below is a convenience that keeps ordinary code from
* reaching a step it was not given; it is not a capability boundary against
* code that is actively trying to escape one. Deployments opt in with
* `WORKFLOW_EXPERIMENTAL_DYNAMIC_WORKFLOWS` before they start or execute it.
*/
/**
* The error `start()` throws when it refuses a dynamic start before anything
* is written: invalid source or options, the opt-in, the target deployment,
* the World's capability, or its execution-context limit.
*
* Each refusal is deterministic, so retrying the same `start()` fails the same
* way. `fatal` is what tells the step executor so when `start()` runs inside
* a step: without it the step spends its retry budget on a refusal, then
* replaces the message with its retry-exhaustion wrapper. The type and message
* are otherwise a plain `WorkflowRuntimeError`. See `FatalError.is()`.
*/
function dynamicStartRefusal(message, options) {
	return Object.assign(new WorkflowRuntimeError(message, options), { fatal: true });
}
/**
* The refusal for an error thrown by a World's `validateRunExecutionContext`;
* the World contract makes that throw the start's refusal, whatever it threw.
*
* A fresh error carrying the World's message, with the original as `cause`,
* rather than a `fatal` flag set on the World's own object: that object may be
* frozen, shared across calls, or not an `Error` at all.
*/
function dynamicStartRefusalFrom(error) {
	return dynamicStartRefusal(error instanceof Error ? error.message : String(error), { cause: error });
}
const SAFE_DYNAMIC_IDENTIFIER = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
/**
* The export name becomes the final segment of the generated workflow id,
* which is also the queue topic name. Queue names do not accept `$`, so this
* is the intersection of JavaScript identifiers and the queue-name alphabet.
*/
const SAFE_DYNAMIC_EXPORT_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
/**
* Rejects module syntax, which the generated wrapper cannot host: the code is
* evaluated as a script in the workflow VM, so an `import` or `export` in it
* is a syntax error at replay time rather than at `start()` time. Catching it
* here turns a run that can never execute into a failed call.
*
* Anchored to the start of a line, which is where module syntax lives in any
* formatted source. Matching it anywhere would reject a `steps.notify("…
* import …")` whose *string* happens to contain the word — a false positive
* that costs a caller a working workflow, which is much worse than the
* remaining false negative (an `import` indented behind other code on one
* line, which still fails loudly at replay).
*
* The keyword must be followed by whitespace or a module-syntax token (`*`,
* `{`, `(`, a quote), never by another identifier character, so ordinary
* identifiers that merely start with the word — `importData = …`,
* `exports.x = …` — are not mistaken for module syntax.
*
* This is only an early, targeted diagnostic. Acorn subsequently parses the
* complete source in script mode, so module forms this expression does not
* recognize still fail before the run is created.
*/
const UNSUPPORTED_DYNAMIC_MODULE_SYNTAX = /^[ \t]*(?:import(?:\s+[\w$]|\s*(?:[*{(]|['"]))|export(?:\s+(?:async\s+)?(?:function|const|let|var|class|default)\b|\s*[{*]))/m;
function assertDynamicWorkflowIdentifier(kind, value) {
	if (!SAFE_DYNAMIC_IDENTIFIER.test(value)) throw dynamicStartRefusal(`Invalid dynamic workflow ${kind} ${JSON.stringify(value)}. Use a valid JavaScript identifier: letters, digits, "_" and "$", not starting with a digit.`);
}
/**
* Stable stringify for the hash input. `JSON.stringify` on an object is
* insertion-ordered, so two callers passing the same steps in a different
* order would otherwise hash differently and produce two workflow ids for
* one workflow.
*/
function stableJsonStringify(value) {
	if (Array.isArray(value)) return `[${value.map(stableJsonStringify).join(",")}]`;
	if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, val]) => `${JSON.stringify(key)}:${stableJsonStringify(val)}`).join(",")}}`;
	return JSON.stringify(value);
}
async function sha256Hex(input) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
	return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
const DYNAMIC_WORKFLOW_ECMA_VERSION = 2024;
function parseDynamicWorkflowSource(source, exportName) {
	try {
		return parse(source, {
			ecmaVersion: DYNAMIC_WORKFLOW_ECMA_VERSION,
			sourceType: "script"
		});
	} catch (error) {
		throw dynamicStartRefusal(`Dynamic workflow source is not valid JavaScript: ${error instanceof Error ? error.message : String(error)}. The source is evaluated as-is, so it cannot contain TypeScript syntax or module declarations. If the error is at an \`await\`, declare the function as \`async function ${exportName}(...)\`.`);
	}
}
function assertGeneratedWorkflowCodeParses(workflowCode) {
	try {
		parse(workflowCode, {
			ecmaVersion: DYNAMIC_WORKFLOW_ECMA_VERSION,
			sourceType: "script"
		});
	} catch (error) {
		throw dynamicStartRefusal(`Generated dynamic workflow code is not valid JavaScript: ${error instanceof Error ? error.message : String(error)}.`);
	}
}
function validateDynamicWorkflowSource(source, exportName) {
	const byteLength = new TextEncoder().encode(source).byteLength;
	if (byteLength > 131072) throw dynamicStartRefusal(`Dynamic workflow source is ${byteLength} bytes, over the 131072-byte limit.`);
	if (UNSUPPORTED_DYNAMIC_MODULE_SYNTAX.test(source)) throw dynamicStartRefusal("Dynamic workflow source cannot use `import` or `export`. Reach registered steps through the injected `steps` object instead.");
	const program = parseDynamicWorkflowSource(source, exportName);
	const firstStatement = findWorkflowDeclaration(program, exportName).body.body[0];
	if (firstStatement?.type !== "ExpressionStatement" || firstStatement.directive !== "use workflow") throw dynamicStartRefusal(`Dynamic workflow function ${JSON.stringify(exportName)} must open with a "use workflow" directive.`);
	if (hasDirective(program, "use step")) throw dynamicStartRefusal("Dynamic workflow source cannot declare \"use step\" functions. Register the step with the deployment and expose it through `experimental_dynamic.steps` instead.");
}
/**
* The single top-level `async function <exportName>` declaration, or a
* refusal that says what is wrong with the one the source declares.
*/
function findWorkflowDeclaration(program, exportName) {
	const expected = `Dynamic workflow source must declare \`async function ${exportName}(...)\` at top level`;
	const declarations = program.body.filter((node) => node.type === "FunctionDeclaration" && node.id.name === exportName);
	const [declaration] = declarations;
	let problem = "";
	if (declarations.length > 1) problem = ` exactly once, but declares \`function ${exportName}\` ${declarations.length} times`;
	else if (declaration?.generator) problem = `, but \`${exportName}\` is a generator function`;
	else if (declaration && !declaration.async) problem = `, but \`${exportName}\` is not async`;
	if (!declaration || problem) throw dynamicStartRefusal(`${expected}${problem}.`);
	return declaration;
}
/**
* Whether any directive prologue in the program (the script's own, or any
* function's) holds `directive`.
*
* Acorn marks prologue statements with `directive`, so a string that merely
* reads `"use step"` elsewhere, such as an argument or a template literal, is
* not one.
*/
function hasDirective(program, directive) {
	const pending = [program];
	while (pending.length > 0) {
		const node = pending.pop();
		if (node.directive === directive) return true;
		for (const child of childNodes(node)) pending.push(child);
	}
	return false;
}
/** Child nodes of an acorn node, in no particular order. */
function childNodes(node) {
	const children = [];
	for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child === "object" && "type" in child) children.push(child);
	return children;
}
function resolveStepId(alias, value) {
	const stepId = value && typeof value === "object" || typeof value === "function" ? value.stepId : void 0;
	if (typeof stepId !== "string" || stepId.length === 0) throw dynamicStartRefusal(`Dynamic workflow step ${JSON.stringify(alias)} must be an imported step function or an object with a non-empty \`stepId\`.`);
	return stepId;
}
/**
* The workflow id a dynamic definition registers under.
*
* Half the digest. Long enough that a collision is not a practical concern and
* short enough to keep queue topic names and observability rows readable.
* Delivery recomputes it from a run's `dynamicWorkflow` marker and refuses a
* run whose `workflowName` does not match, so a marker cannot turn a static
* workflow's run into one that executes stored code.
*/
function dynamicWorkflowName(metadata) {
	return `workflow//dynamic/${metadata.sourceHash.slice(0, 32)}//${metadata.exportName}`;
}
/**
* Validate dynamic source and generate the workflow VM code for it.
*
* The workflow id is derived from the source and its step bindings rather
* than accepted from the caller. Two consequences, both intentional: the same
* definition always lands on the same queue topic and groups together in
* observability, and a caller cannot claim a static workflow's id — or
* another definition's — for arbitrary code.
*/
async function compileDynamicWorkflow(source, options) {
	const exportName = options.exportName ?? "workflow";
	if (exportName.length > 64) throw dynamicStartRefusal(`Dynamic workflow exportName is ${exportName.length} characters, over the 64-character limit. It becomes part of the workflow id and queue name.`);
	assertDynamicWorkflowIdentifier("exportName", exportName);
	if (!SAFE_DYNAMIC_EXPORT_NAME.test(exportName)) throw dynamicStartRefusal(`Invalid dynamic workflow exportName ${JSON.stringify(exportName)}. Use letters, digits, and "_", not starting with a digit; "$" cannot appear in workflow queue names.`);
	validateDynamicWorkflowSource(source, exportName);
	if (!options.steps || Object.keys(options.steps).length === 0) throw dynamicStartRefusal("Dynamic workflow options must expose at least one registered step through `experimental_dynamic.steps`.");
	const stepEntries = Object.entries(options.steps).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([alias, value]) => {
		assertDynamicWorkflowIdentifier("step alias", alias);
		return [alias, resolveStepId(alias, value)];
	});
	const steps = Object.fromEntries(stepEntries);
	const sourceHash = await sha256Hex(`${source}\n${stableJsonStringify(steps)}`);
	const workflowName = dynamicWorkflowName({
		sourceHash,
		exportName
	});
	const workflowCode = `const __dynamicGlobalThis = globalThis;
__dynamicGlobalThis.__private_workflows ??= new Map();
const __dynamicUseStep = __dynamicGlobalThis[Symbol.for("WORKFLOW_USE_STEP")];
if (typeof __dynamicUseStep !== "function") {
  throw new Error("Dynamic workflows require a workflow VM that provides WORKFLOW_USE_STEP.");
}
const __dynamicSteps = Object.freeze({
${stepEntries.map(([alias, stepId]) => `  [${JSON.stringify(alias)}]: __dynamicUseStep(${JSON.stringify(stepId)})`).join(",\n")}
});
const __dynamicSleep = __dynamicGlobalThis[Symbol.for("WORKFLOW_SLEEP")];
const __dynamicCreateHook = __dynamicGlobalThis[Symbol.for("WORKFLOW_CREATE_HOOK")];
const __dynamicWorkflow = ((steps, sleep, createHook) => (() => {
${source}
return ${exportName};
})())(__dynamicSteps, __dynamicSleep, __dynamicCreateHook);
Object.defineProperty(__dynamicWorkflow, "workflowId", {
  value: ${JSON.stringify(workflowName)},
  writable: false,
  enumerable: false,
  configurable: false
});
__dynamicGlobalThis.__private_workflows.set(${JSON.stringify(workflowName)}, __dynamicWorkflow);
`;
	assertGeneratedWorkflowCodeParses(workflowCode);
	return {
		workflowName,
		workflowCode,
		metadata: {
			version: 1,
			sourceHash,
			exportName,
			steps
		}
	};
}
/**
* Read the dynamic-workflow marker off a run's `executionContext`.
*
* The runtime uses this to decide whether a run replays from the deployment's
* bundle or from its own stored code, so it validates the shape rather than
* trusting it: `executionContext` is client-supplied and passes through the
* backend unchecked.
*
* Returns undefined for every static run, which is the overwhelming majority
* — this is on the hot path of each delivery.
*/
function readDynamicWorkflowMetadata(executionContext) {
	if (!executionContext || typeof executionContext !== "object") return;
	const marker = executionContext.dynamicWorkflow;
	if (!marker || typeof marker !== "object") return void 0;
	const candidate = marker;
	if (candidate.version !== 1) return void 0;
	if (typeof candidate.exportName !== "string") return void 0;
	if (typeof candidate.sourceHash !== "string") return void 0;
	return {
		version: 1,
		sourceHash: candidate.sourceHash,
		exportName: candidate.exportName,
		steps: candidate.steps && typeof candidate.steps === "object" ? candidate.steps : {}
	};
}
/** The window a wake at `nowMs` falls in. */
function wakeWindow(nowMs) {
	return Math.floor(nowMs / 6e4);
}
/**
* The window of each single-orchestrator holder this process last woke. On
* `globalThis` (see `globalSingleton`): one process must hold a holder to one
* wake per window across every bundler layer that refuses a start.
*/
const singleOrchestratorWakes = globalSingleton("@workflow/core//startHookHolderWakes", 1, () => ({ byRunId: /* @__PURE__ */ new Map() }));
/** Entries kept before the windows that have passed are dropped. */
const MAX_TRACKED_WAKES = 1e3;
/**
* Claims this process's wake of a single-orchestrator holder for the window
* of `nowMs`: false when this process already woke it in that window.
*/
function claimSingleOrchestratorWake(runId, nowMs) {
	const { byRunId } = singleOrchestratorWakes;
	const window = wakeWindow(nowMs);
	if (byRunId.get(runId) === window) return false;
	if (byRunId.size >= MAX_TRACKED_WAKES) {
		for (const [id, woken] of byRunId) if (woken < window) byRunId.delete(id);
	}
	byRunId.set(runId, window);
	return true;
}
/** Gives back a claim whose publish failed. */
function releaseSingleOrchestratorWake(runId, nowMs) {
	const { byRunId } = singleOrchestratorWakes;
	if (byRunId.get(runId) === wakeWindow(nowMs)) byRunId.delete(runId);
}
/** The queue idempotency key for a holder's re-publish in this window. */
function startHookHolderWakeKey(runId, nowMs) {
	return `start-hook-wake-${runId}-${wakeWindow(nowMs)}`;
}
/**
* A refused `start({ hook })` names the token's holder. When that holder is
* a run still `pending` well past a normal startup, its first orchestrator
* message was most likely lost and nothing else will start it, so the token
* would stay held by a run that never runs. Re-publish a plain orchestrator
* message for it (no `runInput`: the run exists), to its own deployment,
* namespace and spec version, the same message a re-enqueue sends.
*
* Best effort and never in the caller's way: a holder that is not pending,
* not old enough, or not found (a refusal can name an accepted candidate
* whose run was never created) publishes nothing, and any failure is logged
* and swallowed. The caller still throws its `HookConflictError`. Each result
* is logged with its reason: at debug when nothing needed doing, at info when
* it woke the holder, at warn on an error.
*/
async function wakePendingStartHookHolder(world, holderRunId, traceCarrier) {
	const skipped = (reason) => {
		runtimeLogger.debug("Start Hook holder not woken", {
			workflowRunId: holderRunId,
			reason
		});
		return reason;
	};
	try {
		const holder = await world.runs.get(holderRunId, { resolveData: "none" });
		const nowMs = Date.now();
		if (holder.status !== "pending") return skipped("not_pending");
		if (nowMs - new Date(holder.createdAt).getTime() < 6e4) return skipped("too_young");
		const singleOrchestrator = (holder.specVersion ?? 1) >= 9;
		if (singleOrchestrator && !claimSingleOrchestratorWake(holder.runId, nowMs)) return skipped("throttled");
		await world.queue(getWorkflowQueueName(holder.workflowName, getRunQueueNamespace(holder.executionContext)), {
			runId: holder.runId,
			traceCarrier,
			...singleOrchestrator ? {
				requestedAt: new Date(nowMs),
				runSpecVersion: holder.specVersion
			} : {}
		}, {
			deploymentId: holder.deploymentId,
			...holder.specVersion !== void 0 ? { specVersion: holder.specVersion } : {},
			...singleOrchestrator ? {} : { idempotencyKey: startHookHolderWakeKey(holder.runId, nowMs) }
		}).catch((error) => {
			if (singleOrchestrator) releaseSingleOrchestratorWake(holder.runId, nowMs);
			throw error;
		});
		runtimeLogger.info("Re-published the orchestrator message of a start Hook holder stuck pending", {
			workflowRunId: holder.runId,
			reason: "woken"
		});
		return "woken";
	} catch (error) {
		if (WorkflowRunNotFoundError.is(error)) return skipped("not_found");
		runtimeLogger.warn("Could not check or wake the holder of a refused start Hook", {
			workflowRunId: holderRunId,
			reason: "error",
			error: error instanceof Error ? error.message : String(error)
		});
		return "error";
	}
}
// ../../node_modules/@workflow/core/dist/runtime/vm-mode.js
/**
* VM engine selection for workflow execution.
*
* The Node.js `node:vm` engine is the default. The QuickJS WASM engine is
* opt-in via the `WORKFLOW_VM` env var or `executionContext.workflowVm`.
*
* Both engines implement the same event-replay execution model: on every
* workflow handler invocation the workflow function is re-executed from the
* top and the recorded event log resolves awaited primitives. The QuickJS
* engine runs the workflow code in a QuickJS WASM VM (via quickjs-wasi)
* instead of a `node:vm` context, which makes it usable on platforms that
* do not implement `node:vm` (e.g. Cloudflare Workers) and is the
* foundation for VM-memory snapshotting.
*/
/**
* Known workflow VM engines. Any other `WORKFLOW_VM` value is treated as
* a misconfiguration and rejected at startup.
*/
const WORKFLOW_VMS = ["node", "quickjs"];
/**
* Read and validate the `WORKFLOW_VM` env var.
*
* Returns the configured engine, or `undefined` if unset/empty.
* Throws {@link WorkflowRuntimeError} if the value is set but not one of
* the known engines, since catching misconfiguration early is better than
* silently falling back to the default.
*/
function getWorkflowVmFromEnv(env = process.env) {
	const raw = env.WORKFLOW_VM;
	if (raw === void 0 || raw === "") return void 0;
	if (WORKFLOW_VMS.includes(raw)) return raw;
	throw new WorkflowRuntimeError(`Invalid WORKFLOW_VM value: "${raw}". Expected one of: ${WORKFLOW_VMS.join(", ")}.`);
}
/**
* Whether to use the QuickJS WASM VM for a given run.
*
* The run's `executionContext.workflowVm` (stamped by the SDK at `start()`
* when `WORKFLOW_VM` is set on the client) takes precedence so a run keeps
* executing on the engine it started on. When the run doesn't specify an
* engine, the `WORKFLOW_VM` env var on the workflow handler decides.
* The default is the `node:vm` engine.
*
* Throws if `WORKFLOW_VM` or `executionContext.workflowVm` is set to an
* unknown value.
*/
function useQuickJSVm(workflowRun) {
	const vmFromRun = workflowRun.executionContext?.workflowVm;
	if (vmFromRun !== void 0) {
		if (!WORKFLOW_VMS.includes(vmFromRun)) throw new WorkflowRuntimeError(`Invalid executionContext.workflowVm value: "${vmFromRun}". Expected one of: ${WORKFLOW_VMS.join(", ")}.`);
		return vmFromRun === "quickjs";
	}
	return getWorkflowVmFromEnv() === "quickjs";
}
/**
* Read and validate the `WORKFLOW_SNAPSHOT_THRESHOLD` env var.
*
* The threshold is the number of processed events after which the QuickJS
* engine persists a VM-memory snapshot at suspension, so subsequent
* invocations restore the VM and replay only the events recorded since —
* instead of re-executing the workflow from the top against the full log.
*
* When unset, the QuickJS engine uses
* {@link DEFAULT_QUICKJS_SNAPSHOT_THRESHOLD}. `0` explicitly disables
* snapshotting. `1` effectively snapshots at every suspension.
*
* Returns the configured threshold, or `undefined` if unset/empty.
* Throws {@link WorkflowRuntimeError} for non-integer or negative values.
*/
function getSnapshotThresholdFromEnv(env = process.env) {
	const raw = env.WORKFLOW_SNAPSHOT_THRESHOLD;
	if (raw === void 0 || raw === "") return void 0;
	const parsed = /^\d+$/.test(raw) ? Number(raw) : NaN;
	if (!Number.isSafeInteger(parsed)) throw new WorkflowRuntimeError(`Invalid WORKFLOW_SNAPSHOT_THRESHOLD value: "${raw}". Expected a non-negative integer (0 disables snapshotting).`);
	return parsed;
}
/**
* The snapshot threshold `start()` stamps into a new run's
* `executionContext`: the client's `WORKFLOW_SNAPSHOT_THRESHOLD` when set,
* otherwise {@link DEFAULT_QUICKJS_SNAPSHOT_THRESHOLD} for QuickJS runs.
*
* Stamping the default (rather than leaving it implicit) matters because
* the World keys the per-run event limit on the persisted policy: runs with
* `workflowVm: "quickjs"` and a positive `snapshotThreshold` are exempt
* from the default event-count ceiling. Without the stamp, a run started
* with only `WORKFLOW_VM=quickjs` would snapshot at runtime but still be
* failed at the ceiling.
*
* Throws {@link WorkflowRuntimeError} on an invalid env value.
*/
function getSnapshotThresholdForStart(workflowVm, env = process.env) {
	const fromEnv = getSnapshotThresholdFromEnv(env);
	if (fromEnv !== void 0) return fromEnv;
	return workflowVm === "quickjs" ? 1e3 : void 0;
}
/**
* Resolve the snapshot threshold for a run: the run's stamped
* `executionContext.snapshotThreshold` (set by the SDK at `start()` when
* `WORKFLOW_SNAPSHOT_THRESHOLD` is set on the client) wins so a run keeps
* the policy it started with; otherwise the handler's env var; otherwise
* {@link DEFAULT_QUICKJS_SNAPSHOT_THRESHOLD}. Only consulted by the QuickJS
* engine.
*
* Throws on an invalid value. The workflow handler uses
* {@link getSnapshotThresholdForHandler}, which doesn't.
*/
function getSnapshotThreshold(workflowRun) {
	return getConfiguredSnapshotThreshold(workflowRun) ?? 1e3;
}
/**
* The snapshot threshold explicitly configured for a run (stamped into its
* `executionContext` or set via `WORKFLOW_SNAPSHOT_THRESHOLD` on the
* handler), or `undefined` when the run falls back to
* {@link DEFAULT_QUICKJS_SNAPSHOT_THRESHOLD}.
*
* Throws on an invalid value.
*/
function getConfiguredSnapshotThreshold(workflowRun) {
	const fromRun = workflowRun.executionContext?.snapshotThreshold;
	if (fromRun !== void 0) {
		if (typeof fromRun !== "number" || !Number.isInteger(fromRun) || fromRun < 0) throw new WorkflowRuntimeError(`Invalid executionContext.snapshotThreshold value: "${fromRun}". Expected a non-negative integer.`);
		return fromRun;
	}
	return getSnapshotThresholdFromEnv();
}
/**
* Whether the run's snapshot threshold was explicitly configured rather
* than falling back to {@link DEFAULT_QUICKJS_SNAPSHOT_THRESHOLD}. Never
* throws: an invalid value counts as configured.
*
* `start()` stamps the default into QuickJS runs (see
* {@link getSnapshotThresholdForStart}), so a stamped value equal to the
* default is treated as unconfigured unless `WORKFLOW_SNAPSHOT_THRESHOLD`
* is also set on the handler.
*/
function isSnapshotThresholdConfigured(workflowRun) {
	try {
		const configured = getConfiguredSnapshotThreshold(workflowRun);
		if (configured === void 0) return false;
		if (configured !== 1e3) return true;
		return getSnapshotThresholdFromEnv() !== void 0;
	} catch {
		return true;
	}
}
/**
* {@link getSnapshotThreshold} for the workflow handler: an invalid value
* disables snapshotting (with a warning through `onInvalid`) instead of
* throwing. Snapshotting is an optimization, and a throw here would fail
* every invocation of every QuickJS run on the deployment into a retry
* loop over a config typo. `start()` still rejects an invalid client-side
* value up front.
*/
function getSnapshotThresholdForHandler(workflowRun, onInvalid) {
	try {
		return getSnapshotThreshold(workflowRun);
	} catch (err) {
		onInvalid(err.message);
		return 0;
	}
}
/**
* Whether `WORKFLOW_SNAPSHOT_ALLOW_UNENCRYPTED` opts the handler into
* persisting VM snapshots for runs without an encryption key. A snapshot is
* executable VM state that also holds the run's in-memory data, so by
* default the runtime only snapshots runs whose World supplies an
* encryption key (which also authenticates the snapshot on restore).
*/
function isUnencryptedSnapshottingAllowed(env = process.env) {
	const raw = env.WORKFLOW_SNAPSHOT_ALLOW_UNENCRYPTED;
	return raw === "1" || raw === "true";
}
// ../../node_modules/@workflow/core/dist/runtime/start.js
/**
* Timeout for the first cross-deployment capability probe to a deployment.
* `healthCheck()` returns as soon as the target answers, so this budget is
* only spent in full on a miss. It is generous because the probe is no
* longer just an optimization: it carries the target's spec version, which
* the run is stamped with (see `resolveCrossDeploymentSpecVersion`), and a
* healthy target that is merely cold must not fall through to a guess.
* Matches the budget `wf inspect` replay uses for the same probe.
*
* Only the first start to a deployment can pay it (see
* `crossDeploymentProbeCache`): an answer is reused, and for
* `CROSS_DEPLOYMENT_PROBE_MISS_TTL_MS` after a miss later probes to that
* deployment get `CROSS_DEPLOYMENT_PROBE_RETRY_TIMEOUT_MS`.
*/ const CROSS_DEPLOYMENT_CAPABILITY_PROBE_TIMEOUT_MS = 1e4;
/**
* Probe budget for a deployment that already missed a probe in this process.
* A target that predates the health check never answers, so without this
* every start to it would wait the full first-probe budget.
*/ const CROSS_DEPLOYMENT_PROBE_RETRY_TIMEOUT_MS = 2e3;
/**
* How long a probe result is reused for. A Vercel deployment is immutable
* (its code, and the env that decides the spec version it mints), so an
* answer cannot go stale there; the bound is for Worlds whose deployment ids
* can be reused by a restarted process with different code.
*/ const CROSS_DEPLOYMENT_PROBE_CACHE_TTL_MS = 6e5;
/**
* How long a miss keeps a deployment on the short retry budget, counted from
* the first miss. Repeated misses do not extend it, so a target that is only
* slow to answer when cold (longer than the retry budget) gets the full
* first-probe budget again once this passes, instead of being stamped with
* the fallback version for as long as starts keep arriving.
*/ const CROSS_DEPLOYMENT_PROBE_MISS_TTL_MS = 6e4;
/** Upper bound on cached deployments, oldest evicted first. */ const CROSS_DEPLOYMENT_PROBE_CACHE_MAX_ENTRIES = 256;
/**
* Wire encoding of `retention: 0`. Attribute values are strings, and the
* `$retention` value is a duration written as a decimal integer — so zero
* travels as `'0'`, not as the name of a mode.
*/ const RETENTION_ZERO_ATTRIBUTE_VALUE = "0";
/**
* The spec version to stamp on a run that another deployment will execute.
*
* A run's spec version is a promise about the runtime that reads and writes
* its event log, and for a cross-deployment start that is the target, not
* this caller. The capability probe runs inside the target and reports the
* version the target itself mints (which already honours the target's own
* `WORKFLOW_SPEC_VERSION` and `WORKFLOW_SEALED_LOG` settings), so that is the
* answer, capped at what this caller's World mints: the caller writes
* `run_created` and the arguments, and must never stamp a version it could
* not have written itself. A spec 9 run therefore needs
* `WORKFLOW_SPEC_VERSION=9` on both the caller and the target.
*
* When the target does not report a usable version:
*
* - a plain-text reply predates the versioned JSON health response, which
*   arrived with spec 3 (CBOR queue transport), so it is stamped as
*   event-sourced: such a target cannot read a CBOR `runInput`.
* - a JSON reply without a usable `specVersion` still proves the target is
*   at spec 3 or later, so it is stamped with CBOR queue transport rather
*   than losing it (and resilient start with it) to a malformed field.
* - a probe that times out, or no probe channel at all, is a guess.
*   `SPEC_VERSION_SUPPORTS_SLOT_IDENTITY` is the lowest version a v5 runtime
*   can execute on the Vercel World (it requires slot event ids), so it is
*   the only floor that keeps same-major targets working. It is NOT safe for
*   an older-major target such as `stable` (spec 3): that target rejects the
*   run when it picks it up. No single floor serves both, which is why the
*   probe budget is generous; the miss is logged and recorded on the span.
*
* Once executors attest their version on `run_started` and the backend
* raises a run to it (vercel/workflow#4366, vercel/workflow-server#1044), a
* v5 target heals an under-stamped run, and this miss floor may drop, but
* only once the raise is enabled on the whole server fleet AND every v5
* target a caller can reach attests its version (a published beta that does
* not would be stamped below slot identity and fail). Even then a floor
* below `SPEC_VERSION_SUPPORTS_ATTRIBUTES` would refuse `attributes` on every
* miss. Tracked in vercel/workflow#4401.
*
* Exported for tests.
*/ function resolveCrossDeploymentSpecVersion(probe, callerSpecVersion) {
	let target;
	let source;
	if (typeof probe?.specVersion === "number" && Number.isInteger(probe.specVersion) && probe.specVersion >= 1) {
		target = probe.specVersion;
		source = "probe";
	} else if (probe?.format === "json") {
		target = 3;
		source = "probe-malformed";
	} else if (probe?.healthy) {
		target = 2;
		source = "probe-unversioned";
	} else {
		target = 6;
		source = probe ? "probe-miss" : "no-probe-channel";
	}
	return {
		specVersion: Math.min(target, callerSpecVersion),
		source
	};
}
/** ULID generator for client-side runId generation */ const ulid = monotonicFactory();
/**
* Cross-run lineage for a run being started from inside another run.
*
* The ambient step context carries the parent run id and the root of its
* lineage; the runtime fills both from the run it already has loaded, so this
* is a pure context read with no I/O. The new run records `$parentRunId` (the
* edge) and inherits the parent's `$rootRunId` (the parent itself when it is a
* root), so a daisy chain or fan-out of any depth groups under one root id.
* Returns `undefined` for a top-level `start()`, which has no context, so
* standalone runs carry no lineage.
*/ function resolveLineageAttributes() {
	const store = contextStorage.getStore();
	const parentRunId = store?.workflowMetadata?.workflowRunId;
	if (!parentRunId) return void 0;
	return {
		["$rootRunId"]: store.rootRunId ?? parentRunId,
		["$parentRunId"]: parentRunId
	};
}
const latestNoOpWarning = globalSingleton("@workflow/core//latestNoOpWarning", 1, () => ({ warned: false }));
const probeMissWarning = globalSingleton("@workflow/core//crossDeploymentProbeMissWarning", 1, () => ({ warned: false }));
/**
* Per-process record of what each target deployment answered, so only the
* first cross-deployment start to a deployment waits on its probe. What the
* probe reports (spec version, core version, hook-resume version) is fixed
* for a deployment, so an answer is reused outright. That skips the probe,
* and the run's public key it would have carried is fetched by the regular
* key lookup instead. A miss is remembered too, so later probes to that
* deployment get the short retry budget.
*
* Keyed by World (a World instance scopes the deployments it can see), then
* by deployment and queue namespace.
*/ const crossDeploymentProbeCache = globalSingleton("@workflow/core//crossDeploymentProbeCache", 1, () => /* @__PURE__ */ new WeakMap());
async function probeCrossDeployment(world, options) {
	let byDeployment = crossDeploymentProbeCache.get(world);
	if (!byDeployment) {
		byDeployment = /* @__PURE__ */ new Map();
		crossDeploymentProbeCache.set(world, byDeployment);
	}
	const key = `${options.namespace ?? ""}\0${options.deploymentId}`;
	const now = Date.now();
	const entry = byDeployment.get(key);
	if (entry?.probe !== void 0 && now - entry.at < CROSS_DEPLOYMENT_PROBE_CACHE_TTL_MS) return {
		probe: entry.probe,
		cached: true
	};
	const recentMiss = entry !== void 0 && entry.probe === void 0 && now - entry.at < CROSS_DEPLOYMENT_PROBE_MISS_TTL_MS;
	const probe = await healthCheck(world, {
		deploymentId: options.deploymentId,
		runId: options.runId,
		timeout: recentMiss ? CROSS_DEPLOYMENT_PROBE_RETRY_TIMEOUT_MS : CROSS_DEPLOYMENT_CAPABILITY_PROBE_TIMEOUT_MS,
		namespace: options.namespace
	}).catch(() => void 0);
	const answered = probe?.format !== void 0;
	byDeployment.delete(key);
	byDeployment.set(key, {
		at: !answered && recentMiss ? entry.at : Date.now(),
		probe: answered ? {
			...probe,
			encryptionPublicKey: void 0
		} : void 0
	});
	if (byDeployment.size > CROSS_DEPLOYMENT_PROBE_CACHE_MAX_ENTRIES) {
		const oldest = byDeployment.keys().next().value;
		if (oldest !== void 0) byDeployment.delete(oldest);
	}
	return {
		probe,
		cached: false
	};
}
/**
* Validates and resolves `start({ hook })` before anything is written. The
* metadata is applied later, once the run's key is known. Exported for
* tests.
*/ function normalizeStartHook(options) {
	if (typeof options?.token !== "string" || options.token.length === 0) throw new WorkflowRuntimeError("start({ hook }) requires hook.token to be a non-empty string.");
	if (options.experimental_minRetention === void 0 || options.experimental_minRetention === 0) return { token: options.token };
	const tokenRetentionUntil = parseDurationToDate(options.experimental_minRetention);
	if (!Number.isFinite(tokenRetentionUntil.getTime()) || tokenRetentionUntil.getTime() <= Date.now()) throw new WorkflowRuntimeError("start({ hook }) requires hook.experimental_minRetention to resolve to a future time.");
	return {
		token: options.token,
		tokenRetentionUntil
	};
}
/** What `workflow.start_hook.error_code` records for `error`. */ function startHookErrorCode(error) {
	if (WorkflowStartError.is(error)) return `WorkflowStartError:${error.stage}`;
	const code = error?.code;
	if (typeof code === "string") return code;
	return error instanceof Error ? error.name : typeof error;
}
/**
* The World's rejection reason on `error`, or on the cause of a
* `WorkflowStartError` (the kill switch's `disabled` ends there).
*/ function startHookRejectionReason(error) {
	const answer = WorkflowStartError.is(error) ? error.cause : error;
	return WorkflowWorldError.is(answer) && typeof answer.reason === "string" ? answer.reason : void 0;
}
/**
* A deterministic refusal to use `start({ hook })` against a World (or target
* deployment) that cannot admit it, or a World answer that broke the
* admission contract. Nothing was published.
*/ function startHookContractError(message) {
	return new WorkflowWorldError(`${message} No run was created.`, { code: RUN_ERROR_CODES.WORLD_CONTRACT_ERROR });
}
/**
* A cross-deployment `start({ hook })` relies on the TARGET's runtime and
* World too: its queue consumer admits the queued copy. Its capability probe
* is the only evidence, so:
*
* - a probe that answered and does not advertise the capability (or Hook
*   retention, when a retention is set) is a deterministic refusal;
* - a probe that did not answer proves nothing either way. Nothing has been
*   published yet, so this is a plain retryable failure, not an uncertain
*   start.
*/ function assertTargetAdmitsStartHook(startHook, deploymentId, probe) {
	if (probe?.format === void 0) throw new WorkflowWorldError(`start({ hook }) could not verify that the target deployment (${deploymentId}) supports atomic start Hooks: it did not answer the capability probe${probe?.error ? ` (${probe.error})` : ""}. No run was created; retry the start.`, { code: "TIMEOUT" });
	if (probe.capabilities?.atomicStartHook?.active !== true) throw startHookContractError(`start({ hook }) requires the target deployment (${deploymentId}) to support atomic start Hooks, and it does not.`);
	if (startHook.tokenRetentionUntil !== void 0 && probe.capabilities.hookRetention?.active !== true) throw startHookContractError(`start({ hook: { experimental_minRetention } }) requires the target deployment (${deploymentId}) to support Hook retention, and it does not.`);
}
/**
* Backoff between the re-posts with which `start({ hook })` confirms an
* uncertain admission before throwing `WorkflowStartError`. The decision
* replays, so re-posting the same candidate is free and learns it. Giving up
* at the first uncertain answer would leave a streamed owner that was in fact
* admitted waiting on input nothing will send, and would send a caller (a
* step's retry, with a new run ID) into a conflict naming its own run.
*/ const START_HOOK_CONFIRM_DELAYS_MS = [
	100,
	300,
	900
];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/**
* Inside a workflow, `start()` is a step, and a step retries every error that
* is not fatal. A start Hook's deterministic answers (a refusal naming the
* owner, a permanent rejection, a contract error) cannot change on a retry,
* so they are marked fatal there and reach the workflow on the first attempt
* with their own type intact. `WorkflowStartError` is left retryable: a retry
* with the same token is safe, and either becomes the owner or is refused
* naming it.
*/ function finalInStep(error) {
	if (contextStorage.getStore()?.workflowMetadata !== void 0 && error instanceof Error) Object.defineProperty(error, "fatal", {
		value: true,
		enumerable: false,
		configurable: true,
		writable: true
	});
	return error;
}
/** Whether a World error is a deterministic answer rather than an outage. */ function isPermanentWorldError(error) {
	return WorkflowWorldError.is(error) && !isRetryableWorldError(error);
}
/**
* Dynamic starts are same-deployment only, so the process calling `start()` is
* also the deployment that executes the run, and it must have opted in.
*/ function assertDynamicWorkflowsEnabled() {
	if (!isDynamicWorkflowsEnabled()) throw dynamicStartRefusal(`Dynamic workflows are disabled on this deployment, so no run was created. Set WORKFLOW_EXPERIMENTAL_DYNAMIC_WORKFLOWS=1 on the deployment to enable them.`);
}
async function start(workflow, argsOrOptions, options) {
	return await waitedUntil(async () => {
		let args = [];
		let opts = options ?? {};
		if (Array.isArray(argsOrOptions)) args = argsOrOptions;
		else if (typeof argsOrOptions === "object" && argsOrOptions !== null) opts = argsOrOptions;
		const startHook = opts.hook !== void 0 ? normalizeStartHook(opts.hook) : void 0;
		if (startHook && typeof workflow === "string") throw dynamicStartRefusal("start({ hook }) is not supported for dynamic workflows, so no run was created.");
		let dynamicWorkflow;
		let workflowName;
		if (typeof workflow === "string") {
			const dynamicOptions = opts.experimental_dynamic;
			if (!dynamicOptions) throw dynamicStartRefusal("'start' was given workflow source but no `experimental_dynamic` options. Pass `{ experimental_dynamic: { steps } }` to declare which registered steps the source may call.");
			const compiled = await compileDynamicWorkflow(workflow, dynamicOptions);
			assertDynamicWorkflowsEnabled();
			workflowName = compiled.workflowName;
			dynamicWorkflow = {
				code: compiled.workflowCode,
				metadata: compiled.metadata
			};
		} else workflowName = workflow?.workflowId;
		if (!workflowName) throw new WorkflowRuntimeError(`'start' received an invalid workflow function. Ensure the Workflow SDK is configured correctly and the function includes a 'use workflow' directive.`, { slug: "start-invalid-workflow-function" });
		const queueName = getWorkflowQueueName(workflowName, opts.namespace);
		const spanName = `workflow.start ${workflowDisplayName(workflowName)}`;
		let startHookOutcome;
		const recordStartHookOutcome = (span, outcome, extra = {}) => {
			if (startHookOutcome !== void 0) return;
			startHookOutcome = outcome;
			span?.setAttributes({
				...WorkflowStartHookOutcome(outcome),
				...extra
			});
		};
		const startBody = async (span) => {
			span?.setAttributes({
				...WorkflowName(workflowName),
				...WorkflowOperation("start")
			});
			span?.setAttributes({ ...WorkflowArgumentsCount(args.length) });
			const world = opts.world ?? await getWorldLazy();
			assertWorldSupportsRuntimeProtocol(world);
			if (world.specVersion >= 9) assertWorldSupportsInBandFence(world);
			if (startHook) {
				span?.setAttributes(WorkflowStartHook(true));
				if (world.capabilities?.atomicStartHook?.active !== true) throw startHookContractError("start({ hook }) requires a World that supports atomic start Hooks, and the configured World does not. On the Postgres World, set WORKFLOW_POSTGRES_EXPERIMENTAL_START_HOOK=1; on the Vercel World, WORKFLOW_VERCEL_EXPERIMENTAL_START_HOOK=1.");
				if (startHook.tokenRetentionUntil !== void 0 && world.capabilities?.hookRetention?.active !== true) throw startHookContractError("start({ hook: { experimental_minRetention } }) requires a World that supports Hook retention, and the configured World does not.");
			}
			let currentDeploymentId;
			let deploymentId;
			if (opts.deploymentId === void 0 || opts.deploymentId === "latest") {
				const current = await world.getDeploymentId();
				currentDeploymentId = current;
				deploymentId = opts.deploymentId ?? current;
				if (deploymentId === "latest") {
					if (world.resolveLatestDeploymentId) deploymentId = await world.resolveLatestDeploymentId();
					else {
						if (!latestNoOpWarning.warned) {
							latestNoOpWarning.warned = true;
							runtimeLogger.warn("deploymentId: 'latest' has no effect in this world and was ignored. It is only supported by worlds with atomic deployments, such as Vercel. The run will target the current deployment.", { currentDeploymentId });
						}
						deploymentId = current;
					}
				}
			} else {
				deploymentId = opts.deploymentId;
				try {
					currentDeploymentId = await world.getDeploymentId();
				} catch (err) {
					runtimeLogger.debug("Current deployment is unavailable; starting as a cross-deployment run", {
						deploymentId,
						error: String(err)
					});
				}
			}
			const crossDeployment = deploymentId !== currentDeploymentId;
			if (dynamicWorkflow && crossDeployment) {
				const message = `Dynamic workflows can only start on the current deployment. This start targets ${JSON.stringify(deploymentId)} from ${currentDeploymentId === void 0 ? "an unknown current deployment" : JSON.stringify(currentDeploymentId)}, so no run was created.`;
				throw currentDeploymentId === void 0 ? new WorkflowRuntimeError(message) : dynamicStartRefusal(message);
			}
			const runId = `wrun_${world.createRunId ? world.createRunId(opts) : ulid()}`;
			span?.setAttributes(WorkflowRunId(runId));
			if (dynamicWorkflow && !world.capabilities?.dynamicWorkflowCode) throw dynamicStartRefusal("Dynamic workflows require a World that declares `capabilities.dynamicWorkflowCode`. This World does not, so no run was created.");
			let framedByteStreams;
			let framedAbortStreams;
			let targetCompression;
			let targetNodeVersion;
			let targetHookResumeInputVersion;
			let probedRunPublicKey;
			let targetSpecVersion;
			let specVersionSource;
			if (!crossDeployment) {
				framedByteStreams = true;
				framedAbortStreams = true;
				targetCompression = true;
				targetNodeVersion = getCurrentNodeVersion();
				targetHookResumeInputVersion = 1;
				targetSpecVersion = world.specVersion;
				specVersionSource = "same-deployment";
			} else if (typeof world.streams?.get !== "function") {
				if (startHook) throw startHookContractError(`start({ hook }) cannot verify that the target deployment (${deploymentId}) supports atomic start Hooks: the configured World has no stream channel for the capability probe.`);
				framedByteStreams = false;
				framedAbortStreams = false;
				targetCompression = false;
				targetNodeVersion = void 0;
				targetHookResumeInputVersion = void 0;
				({specVersion: targetSpecVersion, source: specVersionSource} = resolveCrossDeploymentSpecVersion(void 0, world.specVersion));
			} else {
				const { probe, cached } = await probeCrossDeployment(world, {
					deploymentId,
					runId,
					namespace: opts.namespace
				});
				if (startHook) assertTargetAdmitsStartHook(startHook, deploymentId, probe);
				probedRunPublicKey = probe?.encryptionPublicKey;
				const capabilities = getRunCapabilities(probe?.workflowCoreVersion, probe?.nodeVersion);
				framedByteStreams = capabilities.framedByteStreams;
				framedAbortStreams = capabilities.framedAbortStreams;
				targetCompression = getCompressionMode(capabilities);
				targetNodeVersion = probe?.nodeVersion;
				targetHookResumeInputVersion = probe?.hookResumeInputVersion;
				({specVersion: targetSpecVersion, source: specVersionSource} = resolveCrossDeploymentSpecVersion(probe, world.specVersion));
				span?.setAttributes({
					...WorkflowCapabilityProbeCached(cached),
					...!cached && probe?.latencyMs !== void 0 ? WorkflowCapabilityProbeLatencyMs(probe.latencyMs) : {},
					...!cached && probe?.error ? WorkflowCapabilityProbeError(probe.error) : {}
				});
				if (specVersionSource === "probe-miss" && opts.specVersion === void 0 && !probeMissWarning.warned) {
					probeMissWarning.warned = true;
					runtimeLogger.warn("The target deployment did not answer the capability probe, so the run was stamped with a fallback spec version instead of the target's own. A target on an older major version may not be able to execute it.", {
						deploymentId,
						specVersion: targetSpecVersion,
						error: probe?.error
					});
				}
			}
			const ops = [];
			const traceCarrier = await serializeTraceCarrier();
			const specVersion = opts.specVersion ?? targetSpecVersion;
			if (opts.specVersion !== void 0) specVersionSource = "explicit";
			if (specVersion >= 9) assertWorldSupportsInBandFence(world);
			span?.setAttributes({
				...WorkflowRunSpecVersion(specVersion),
				...WorkflowRunSpecVersionSource(specVersionSource)
			});
			const specGateError = (featureRequires) => new WorkflowRuntimeError(crossDeployment && opts.specVersion === void 0 ? `${featureRequires} spec version 4 or later, but the target deployment (${deploymentId}) runs spec version ${specVersion}.` : `${featureRequires} a World that supports spec version 4 or later.`);
			const v1Compat = isLegacySpecVersion(specVersion);
			if (startHook && specVersion < 3) throw startHookContractError(`start({ hook }) requires spec version 3 or later, but this run would be stamped ${specVersion}.`);
			if (startHook) span?.setAttributes(startHook.tokenRetentionUntil ? WorkflowStartHookRetentionUntil(startHook.tokenRetentionUntil.toISOString()) : {});
			const allowReservedAttributes = opts.allowReservedAttributes === true;
			let attributes;
			if (opts.attributes && Object.keys(opts.attributes).length > 0) {
				if (specVersion < 4) throw specGateError("Initial workflow attributes require");
				for (const [key, value] of Object.entries(opts.attributes)) if (typeof value !== "string") throw new WorkflowRuntimeError(`Initial workflow attribute ${JSON.stringify(key)} must be a string value.`);
				const changes = normalizeAttributeChanges(opts.attributes, { allowReservedAttributes });
				attributes = Object.fromEntries(changes.map(({ key, value }) => [key, value]));
			}
			let retentionAttribute;
			if (opts.experimental_retention !== void 0 && opts.experimental_retention !== "default") {
				if (opts.experimental_retention !== 0) throw new WorkflowRuntimeError(`start({ experimental_retention }) must be 0 or 'default'; received ${JSON.stringify(opts.experimental_retention)}.`);
				if (specVersion < 4) throw specGateError("start({ experimental_retention }) requires");
				retentionAttribute = { ["$retention"]: RETENTION_ZERO_ATTRIBUTE_VALUE };
			}
			const lineage = specVersion >= 4 ? resolveLineageAttributes() : void 0;
			const runAttributes = lineage || retentionAttribute ? {
				...lineage,
				...attributes,
				...retentionAttribute
			} : attributes;
			const attributeSeed = runAttributes ? {
				attributes: runAttributes,
				...allowReservedAttributes || lineage != null || retentionAttribute != null ? { allowReservedAttributes: true } : {}
			} : {};
			if (opts.replayedFromRunId !== void 0 && !workflowRunIdSchema.safeParse(opts.replayedFromRunId).success) throw new WorkflowRuntimeError(`replayedFromRunId must be a run ID (wrun_<ulid>); received ${JSON.stringify(String(opts.replayedFromRunId).slice(0, 64))}.`);
			const probedPublicKey = decodeRunPublicKey(probedRunPublicKey);
			let encryptionKey;
			let encryptionPublicKey;
			if (probedPublicKey) {
				encryptionKey = sealTo(probedPublicKey);
				encryptionPublicKey = probedRunPublicKey;
			} else {
				const rawKey = await world.getEncryptionKeyForRun?.(runId, {
					...opts,
					deploymentId
				});
				encryptionKey = rawKey ? await importKey(rawKey) : void 0;
				encryptionPublicKey = rawKey ? bytesToBase64((await deriveRunKeyPair(rawKey)).publicKey) : void 0;
			}
			const workflowVm = getWorkflowVmFromEnv();
			const snapshotThreshold = getSnapshotThresholdForStart(workflowVm);
			const queueNamespace = resolveQueueNamespace(opts.namespace);
			const executionContext = {
				traceCarrier,
				workflowCoreVersion: "5.3.0",
				...queueNamespace ? { queueNamespace } : {},
				...targetNodeVersion ? { nodeVersion: targetNodeVersion } : {},
				features: { encryption: !!encryptionKey },
				...targetHookResumeInputVersion !== void 0 ? { hookResumeInputVersion: targetHookResumeInputVersion } : {},
				...workflowVm ? { workflowVm } : {},
				...snapshotThreshold !== void 0 ? { snapshotThreshold } : {},
				...opts.replayedFromRunId ? { replayedFromRunId: opts.replayedFromRunId } : {},
				...dynamicWorkflow ? { dynamicWorkflow: dynamicWorkflow.metadata } : {}
			};
			if (dynamicWorkflow) try {
				world.validateRunExecutionContext?.(executionContext);
			} catch (err) {
				throw dynamicStartRefusalFrom(err);
			}
			const compression = specVersion >= 5 ? targetCompression : false;
			const argumentCompression = opts.compressArguments === false ? false : compression;
			const streamStartGate = startHook ? withResolvers() : void 0;
			const workflowArguments = await dehydrateWorkflowArguments(args, runId, encryptionKey, ops, globalThis, v1Compat, framedByteStreams, argumentCompression, ops, framedAbortStreams, streamStartGate?.promise);
			if (startHook && opts.hook?.metadata !== void 0) startHook.metadata = await dehydrateStepArguments(opts.hook.metadata, runId, encryptionKey, globalThis, v1Compat, compression);
			let dynamicWorkflowCode;
			let dynamicWorkflowCodeRef;
			if (dynamicWorkflow) {
				const serializedCode = await dehydrateDynamicWorkflowCode(dynamicWorkflow.code, encryptionKey, compression);
				if (serializedCode.byteLength > 24576 && world.uploadDynamicWorkflowCode) dynamicWorkflowCodeRef = await world.uploadDynamicWorkflowCode(runId, {
					workflowName,
					code: serializedCode
				});
				else dynamicWorkflowCode = serializedCode;
				span?.setAttributes({
					...WorkflowDynamic(true),
					...WorkflowDynamicSourceHash(dynamicWorkflow.metadata.sourceHash),
					...WorkflowDynamicCodeBytes(serializedCode.byteLength),
					...WorkflowDynamicCodeStorage(dynamicWorkflowCodeRef ? "ref" : "inline")
				});
			}
			/**
			* Shared by `run_created` and the queue message's `runInput`: the
			* resilient-start path re-creates the run from the queue message, and a
			* dynamic run created without its code could never replay.
			*/ const dynamicWorkflowSeed = dynamicWorkflow ? {
				...dynamicWorkflowCode ? { dynamicWorkflowCode } : {},
				...dynamicWorkflowCodeRef ? { dynamicWorkflowCodeRef } : {}
			} : {};
			const creatorEnvironment = world.getEnvironment?.();
			const runCreationData = {
				deploymentId,
				workflowName,
				input: workflowArguments,
				executionContext,
				...encryptionPublicKey ? { encryptionPublicKey } : {},
				...attributeSeed,
				...dynamicWorkflowSeed,
				...startHook ? { startHook } : {}
			};
			const createRun = () => world.events.create(runId, {
				eventType: "run_created",
				specVersion,
				eventData: runCreationData
			}, {
				v1Compat,
				inBand: false
			});
			const enqueueRun = () => world.queue(queueName, {
				runId,
				traceCarrier,
				...specVersion >= 3 ? { runInput: {
					...runCreationData,
					specVersion,
					...creatorEnvironment !== void 0 ? { environment: creatorEnvironment } : {}
				} } : {}
			}, {
				deploymentId,
				specVersion,
				...opts.region !== void 0 ? { region: opts.region } : {}
			});
			const flushArgumentStreams = () => safeWaitUntil(Promise.all(ops), (err) => {
				runtimeLogger.warn("Background flush of workflow argument streams failed", {
					workflowRunId: runId,
					error: err instanceof Error ? err.message : String(err)
				});
			});
			if (startHook) {
				const gate = streamStartGate;
				flushArgumentStreams();
				span?.setAttributes(DeploymentId(deploymentId));
				let createdRunStatus;
				try {
					let enqueueFailure;
					try {
						await enqueueRun();
					} catch (error) {
						if (isPermanentWorldError(error)) throw error;
						span?.setAttributes(WorkflowStartHookEnqueueFailed(true));
						enqueueFailure = { error };
					}
					let result;
					let attempt = 0;
					const recordConfirmAttempts = () => span?.setAttributes(WorkflowStartHookConfirmAttempts(attempt));
					for (; result === void 0; attempt++) try {
						result = await createRun();
						recordConfirmAttempts();
					} catch (error) {
						if (HookConflictError.is(error)) {
							recordConfirmAttempts();
							if (!error.conflictingRunId) throw startHookContractError(`The World refused start Hook candidate "${runId}" without naming the run that owns the token.`);
							recordStartHookOutcome(span, "rejected", WorkflowStartHookConflictingRunId(error.conflictingRunId));
							safeWaitUntil(wakePendingStartHookHolder(world, error.conflictingRunId, traceCarrier), () => {});
							throw new HookConflictError(error.token, error.conflictingRunId, { kind: "start" });
						}
						if (EntityConflictError.is(error)) {
							recordConfirmAttempts();
							throw startHookContractError(`The World answered start Hook candidate "${runId}" with EntityConflictError instead of its admission decision.`);
						}
						if (isPermanentWorldError(error) && error.code !== "START_HOOK_ADMISSION_DISABLED") {
							recordConfirmAttempts();
							throw error;
						}
						if (attempt < START_HOOK_CONFIRM_DELAYS_MS.length) {
							await sleep(START_HOOK_CONFIRM_DELAYS_MS[attempt]);
							continue;
						}
						recordConfirmAttempts();
						recordStartHookOutcome(span, "uncertain");
						throw new WorkflowStartError(runId, enqueueFailure ? "queue" : "admission", enqueueFailure?.error ?? error);
					}
					if (result.run?.runId !== runId) throw startHookContractError(`The World admitted run "${result.run?.runId}" for start Hook candidate "${runId}".`);
					if (result.run.startHook?.token !== startHook.token) throw new WorkflowWorldError(`Workflow run "${runId}" was created, but the World did not confirm reserving its start Hook token, so the start was not idempotent. The run is queued and may execute.`, { code: RUN_ERROR_CODES.WORLD_CONTRACT_ERROR });
					if (enqueueFailure) for (let attempt = 0;; attempt++) try {
						await enqueueRun();
						break;
					} catch (error) {
						if (!isPermanentWorldError(error) && attempt < START_HOOK_CONFIRM_DELAYS_MS.length) {
							await sleep(START_HOOK_CONFIRM_DELAYS_MS[attempt]);
							continue;
						}
						recordStartHookOutcome(span, "uncertain");
						throw new WorkflowStartError(runId, "queue", error);
					}
					createdRunStatus = result.run.status;
					gate.resolve(true);
				} finally {
					gate.resolve(false);
				}
				recordStartHookOutcome(span, "accepted", WorkflowRunStatus(createdRunStatus));
				return new Run(runId, { resilientStart: false });
			}
			const runCreated = createRun();
			if (dynamicWorkflow) {
				const { run } = await runCreated;
				if (run.dynamicWorkflowCode === void 0) throw new WorkflowRuntimeError(`Workflow run ${runId} was created, but this deployment's Workflow backend did not store its dynamic workflow code, so the run can never be replayed. It was not queued, so it will not execute. Dynamic workflows require a backend with encrypted dynamic-source storage; upgrade it, or start a workflow function from the build-time manifest instead.`);
			}
			const [runCreatedResult, queueResult] = await Promise.allSettled([runCreated, enqueueRun()]);
			if (queueResult.status === "rejected") throw queueResult.reason;
			let resilientStart = false;
			if (runCreatedResult.status === "rejected") {
				const err = runCreatedResult.reason;
				if (EntityConflictError.is(err)) {} else if (isRetryableWorldError(err)) {
					resilientStart = true;
					runtimeLogger.warn("Run creation event failed, but the run was accepted via the queue. The run_created event will be re-tried async by the runtime.", {
						workflowRunId: runId,
						error: err.message
					});
				} else throw err;
			} else {
				const result = runCreatedResult.value;
				if (!v1Compat && result.run.runId !== runId) throw new WorkflowRuntimeError(`Server returned different runId than requested: expected ${runId}, got ${result.run.runId}`);
			}
			flushArgumentStreams();
			span?.setAttributes({
				...WorkflowRunId(runId),
				...DeploymentId(deploymentId),
				...runCreatedResult.status === "fulfilled" ? WorkflowRunStatus(runCreatedResult.value.run.status) : {}
			});
			return new Run(runId, { resilientStart });
		};
		const traced = trace(spanName, async (span) => {
			if (!startHook) return startBody(span);
			try {
				return await startBody(span);
			} catch (error) {
				recordStartHookOutcome(span, "failed");
				if (startHookOutcome !== "rejected") span?.setAttributes(WorkflowStartHookErrorCode(startHookErrorCode(error)));
				const reason = startHookRejectionReason(error);
				if (reason) span?.setAttributes(WorkflowStartHookRejectionReason(reason));
				if (WorkflowStartError.is(error)) runtimeLogger.warn("start({ hook }) could not confirm its candidate; retrying with the same hook token is safe", {
					workflowRunId: error.runId,
					stage: error.stage,
					...reason ? { reason } : {},
					error: error.cause instanceof Error ? error.cause.message : String(error.cause)
				});
				throw error;
			}
		});
		if (!startHook) return traced;
		try {
			return await traced;
		} catch (error) {
			if (HookConflictError.is(error) || WorkflowWorldError.is(error) && (error.code === "START_HOOK_ADMISSION_REJECTED" || error.code === RUN_ERROR_CODES.WORLD_CONTRACT_ERROR)) finalInStep(error);
			throw error;
		}
	});
}
(function(__wf_fn, __wf_id) {
	var __wf_sym = Symbol.for("@workflow/core//registeredSteps");
	(globalThis[__wf_sym] || (globalThis[__wf_sym] = /* @__PURE__ */ new Map())).set(__wf_id, __wf_fn);
	__wf_fn.stepId = __wf_id;
	Object.defineProperty(__wf_fn, "name", {
		value: "start",
		configurable: true
	});
})(start, "step//@workflow/core/runtime/start@5.3.0//start");
// ../../node_modules/@workflow/core/dist/runtime/runs.js
/**
* Whether `run` has a single orchestrator (spec version 9 and later), whose
* writes are classified in-band or out-of-band. Older runs make neither
* distinction, and their writes go out as they always did.
*/
function isSingleOrchestratorRun(run) {
	return (run.specVersion ?? 1) >= 9;
}
/**
* Wakes a single-orchestrator run's orchestrator after an out-of-band write
* (a cancellation), so a live or later orchestrator observes it. No
* idempotency key: a duplicate wake costs a cheap delivery, a key could lose
* the wakeup. Best effort: the write already committed, and the next
* delivery of the run reads it either way. Older runs are not woken: their
* next delivery observes the write, as it always did.
*/
async function wakeRunAfterOutOfBandWrite(world, run) {
	if (!isSingleOrchestratorRun(run)) return;
	try {
		await world.queue(getWorkflowQueueName(run.workflowName), {
			runId: run.runId,
			requestedAt: /* @__PURE__ */ new Date(),
			runSpecVersion: run.specVersion ?? 1
		}, {
			deploymentId: run.deploymentId,
			...run.specVersion !== void 0 ? { specVersion: run.specVersion } : {}
		});
	} catch (err) {
		runtimeLogger.warn("Failed to wake the run after an out-of-band write", {
			workflowRunId: run.runId,
			error: err instanceof Error ? err.message : String(err)
		});
	}
}
const MAX_TRACKED_WAKE_UP_RUNS = 1e3;
const wakeUps = globalSingleton("@workflow/core//pendingWakeUpWaits", 1, () => ({ byRun: /* @__PURE__ */ new Map() }));
/**
* Lists `correlationIds` as being woken, before their wake is published so a
* caller reading meanwhile already skips them. Returns the rollback for a
* publish that failed: it forgets the ids this call added, and keeps any an
* earlier wake listed.
*/
function rememberWakeUp(runId, correlationIds) {
	const waits = wakeUps.byRun.get(runId) ?? /* @__PURE__ */ new Set();
	const added = correlationIds.filter((id) => !waits.has(id));
	for (const id of added) waits.add(id);
	wakeUps.byRun.delete(runId);
	wakeUps.byRun.set(runId, waits);
	while (wakeUps.byRun.size > MAX_TRACKED_WAKE_UP_RUNS) {
		const oldest = wakeUps.byRun.keys().next().value;
		if (oldest === void 0) break;
		wakeUps.byRun.delete(oldest);
	}
	return () => {
		const current = wakeUps.byRun.get(runId);
		if (!current) return;
		for (const id of added) current.delete(id);
		if (current.size === 0) wakeUps.byRun.delete(runId);
	};
}
/**
* Wake up a workflow run by interrupting pending sleep() calls.
*
* On a single-orchestrator run (spec version 9 and later) the run's
* orchestrator completes the waits: this names them on an ordinary
* orchestrator message and returns once that message is enqueued, so their
* `wait_completed` lands shortly after. That is best-effort: a queue that
* coalesces the run's orchestrator messages into a delivery already running
* (world-vercel) drops the names, and the waits then run their full length.
* A delivery is running not only while it has work: after a pass with
* nothing left to run it stays live while the run waits on an open hook or
* a background step (`WORKFLOW_ORCHESTRATOR_LINGER_MS`), so a wake sent just
* after a run was active can be dropped too. `stoppedCount` then still
* counts the waits it asked to complete.
* A queue that holds the message until the running delivery ends (the Local
* and Postgres Worlds) delivers it after that delivery. Older runs get
* `wait_completed` written here.
*/
async function wakeUpRun(world, runId, options) {
	try {
		const run = await world.runs.get(runId, { resolveData: "none" });
		const compatMode = isLegacySpecVersion(run.specVersion);
		const allEvents = [];
		let cursor = null;
		do {
			const eventsResult = await world.events.list({
				runId,
				pagination: {
					sortOrder: "asc",
					...cursor ? { cursor } : {}
				},
				resolveData: "none",
				...run.specVersion !== void 0 && { specVersion: run.specVersion }
			});
			allEvents.push(...eventsResult.data);
			cursor = eventsResult.hasMore ? eventsResult.cursor : null;
		} while (cursor);
		const waitCreatedEvents = allEvents.filter((event) => event.eventType === "wait_created");
		const waitCompletedCorrelationIds = new Set(allEvents.filter((event) => event.eventType === "wait_completed").map((event) => event.correlationId));
		let pendingWaits = waitCreatedEvents.filter((event) => !waitCompletedCorrelationIds.has(event.correlationId));
		if (options?.correlationIds && options.correlationIds.length > 0) {
			const targetCorrelationIds = new Set(options.correlationIds);
			pendingWaits = pendingWaits.filter((event) => event.correlationId && targetCorrelationIds.has(event.correlationId));
		}
		if ((run.specVersion ?? 0) >= 9) {
			const correlationIds = pendingWaits.flatMap((event) => event.correlationId ? [event.correlationId] : []);
			if (correlationIds.length > 0) {
				const forget = rememberWakeUp(runId, correlationIds);
				try {
					await world.queue(getWorkflowQueueName(run.workflowName, options?.namespace), {
						runId,
						runSpecVersion: run.specVersion ?? 1,
						completeWaits: correlationIds
					}, {
						deploymentId: run.deploymentId,
						specVersion: specVersionForRunWrite(run.specVersion, 1)
					});
				} catch (err) {
					forget();
					throw err;
				}
			}
			return { stoppedCount: correlationIds.length };
		}
		const errors = [];
		let stoppedCount = 0;
		for (const waitEvent of pendingWaits) {
			if (!waitEvent.correlationId) continue;
			const eventData = compatMode ? {
				eventType: "wait_completed",
				correlationId: waitEvent.correlationId
			} : {
				eventType: "wait_completed",
				correlationId: waitEvent.correlationId,
				specVersion: specVersionForRunWrite(run.specVersion),
				eventData: { resumeAt: waitEvent.eventData.resumeAt }
			};
			try {
				await world.events.create(runId, eventData, {
					v1Compat: compatMode,
					inBand: false
				});
				stoppedCount++;
			} catch (err) {
				if (EntityConflictError.is(err)) stoppedCount++;
				else errors.push(err instanceof Error ? err : new Error(String(err)));
			}
		}
		if (stoppedCount > 0) await world.queue(getWorkflowQueueName(run.workflowName, options?.namespace), {
			runId,
			runSpecVersion: run.specVersion ?? 1
		}, {
			deploymentId: run.deploymentId,
			specVersion: specVersionForRunWrite(run.specVersion, 1)
		});
		if (errors.length > 0) throw new AggregateError(errors, `Failed to complete ${errors.length}/${pendingWaits.length} pending wait(s) for run ${runId}`);
		return { stoppedCount };
	} catch (err) {
		if (err instanceof AggregateError) throw err;
		throw new Error(`Failed to wake up run ${runId}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
	}
}
// ../../node_modules/@workflow/core/dist/runtime/run.js
const RETURN_VALUE_POLL_INTERVAL_MS = 1e3;
const PAYLOAD_TERMINAL_RUN_STATUSES = /* @__PURE__ */ new Set(["completed", "failed"]);
const NOT_FOUND_RETRY_DELAYS = [
	1e3,
	3e3,
	6e3
];
/** @internal */ function getReturnValuePollIntervalMs() {
	return envNumber("WORKFLOW_RETURN_VALUE_POLL_INTERVAL_MS", RETURN_VALUE_POLL_INTERVAL_MS, {
		integer: true,
		min: 1
	});
}
/**
* How long a single `runs.waitForTerminalStatus` call may block while waiting
* for a run to finish. The wait is re-issued until the run is terminal, so
* this is a per-call budget rather than a limit on total wait time: its only
* job is to bound one request so a stalled connection cannot hold the awaiting
* side forever.
*
* 50s is the largest budget `world-vercel` can actually request: it clamps to
* `REQUEST_TIMEOUT_MS` (60s) minus 10s of headroom, so the budget is always
* observed as a *response* (a non-terminal snapshot) rather than as a
* client-side timeout. Asking for more is silently reduced to that, so raising
* this without also raising `WORKFLOW_REQUEST_TIMEOUT_MS` has no effect.
*/ const RETURN_VALUE_WAIT_TIMEOUT_MS = 5e4;
/** @internal */ function getReturnValueWaitTimeoutMs() {
	return envNumber("WORKFLOW_RETURN_VALUE_WAIT_MS", RETURN_VALUE_WAIT_TIMEOUT_MS, {
		integer: true,
		min: 1
	});
}
/**
* How many consecutive long-poll calls `await run.returnValue` will make
* before falling back to interval polling for the rest of the wait.
*
* A cap is worth having because a wait that keeps returning non-terminal is
* indistinguishable from one that is not working, and interval polling is the
* behavior we know is correct. It does **not** end the await: a run legitimately
* lasts hours or days, so exhausting the cap switches strategy and keeps
* waiting rather than throwing.
*
* Note the consequence, since it cuts against the reason the long poll exists:
* a run still going after `MAX x budget` (~8 minutes at the defaults) spends
* the remainder of its life polling once per
* `WORKFLOW_RETURN_VALUE_POLL_INTERVAL_MS`, which is more requests than
* continuing to long poll would have cost. Runs that outlive the cap are
* exactly the ones the request reduction helped most.
*/ const RETURN_VALUE_MAX_LONG_POLLS = 10;
/** @internal */ function getReturnValueMaxLongPolls() {
	return envNumber("WORKFLOW_RETURN_VALUE_MAX_LONG_POLLS", RETURN_VALUE_MAX_LONG_POLLS, {
		integer: true,
		min: 1
	});
}
/**
* Whether `await run.returnValue` may use the World's long poll
* (`runs.waitForTerminalStatus`) instead of interval-polling `runs.get`.
*
* Default **ON** wherever the World implements the method; a World that does
* not is already on the interval path with nothing to switch off. Reads
* `process.env.WORKFLOW_RETURN_VALUE_LONG_POLL` lazily; an explicit `'0'` /
* `'false'` is the kill switch, restoring the fixed-interval poll exactly as
* it behaved before the fast path existed.
*
* @internal
*/ function isReturnValueLongPollEnabled() {
	const raw = process.env.WORKFLOW_RETURN_VALUE_LONG_POLL;
	if (raw === void 0 || raw === "") return true;
	return !(raw === "0" || raw.toLowerCase() === "false");
}
/**
* A handler class for a workflow run.
*/ var Run = class Run {
	static [WORKFLOW_SERIALIZE](instance) {
		return {
			runId: instance.runId,
			resilientStart: instance.#resilientStart
		};
	}
	static [WORKFLOW_DESERIALIZE](data) {
		return new Run(data.runId, { resilientStart: data.resilientStart });
	}
	/**
	* The ID of the workflow run.
	*/ runId;
	/**
	* The world object.
	* @internal
	*/ #worldPromise;
	get #lazyWorldPromise() {
		if (!this.#worldPromise) this.#worldPromise = getWorldLazy();
		return this.#worldPromise;
	}
	/**
	* Cached encryption key resolution. Resolved once on first use and
	* reused for returnValue, getReadable(), etc.
	* @internal
	*/ #encryptionKeyPromise = null;
	/**
	* When true, run_created failed and the run may not exist yet (the
	* resilient start path will create it via run_started). pollReturnValue
	* retries on WorkflowRunNotFoundError only when this flag is set so
	* that normal runs fail fast on 404.
	* @internal
	*/ #resilientStart = false;
	constructor(runId, opts) {
		this.runId = runId;
		this.#resilientStart = opts?.resilientStart ?? false;
	}
	/**
	* Resolves and caches the encryption key for this run.
	* The key is the same for the lifetime of a run, so it only needs
	* to be resolved once.
	* @internal
	*/ #getEncryptionKey(run) {
		if (!this.#encryptionKeyPromise) this.#encryptionKeyPromise = (async () => {
			const world = await this.#lazyWorldPromise;
			if (!world.getEncryptionKeyForRun) return void 0;
			let rawKey;
			if (run) rawKey = await world.getEncryptionKeyForRun(run);
			else {
				const { deploymentId } = await world.runs.get(this.runId, { resolveData: "none" });
				rawKey = await world.getEncryptionKeyForRun(this.runId, { deploymentId });
			}
			return rawKey ? await deriveRunPayloadKeys(rawKey) : void 0;
		})();
		return this.#encryptionKeyPromise;
	}
	/**
	* Defers fetching the run and its encryption key until a readable is first
	* consumed. The first pull prefetches it so an encrypted first frame can join
	* the lookup; this also applies to an empty consumed stream.
	* @internal
	*/ #getEncryptionKeyLazily() {
		return () => this.#getEncryptionKey();
	}
	/**
	* Interrupts pending `sleep()` calls, resuming the workflow early.
	*
	* @param options - Optional settings to target specific sleep calls by correlation ID.
	*   If not provided, all pending sleep calls will be interrupted.
	* @returns A {@link StopSleepResult} object containing the number of sleep calls that were interrupted.
	*   On a single-orchestrator run it is the number of sleep calls the run's
	*   orchestrator was asked to complete, which is best-effort while an
	*   orchestrator invocation of the run is live (see `wakeUpRun`).
	*/ async wakeUp(options) {
		return wakeUpRun(await this.#lazyWorldPromise, this.runId, options);
	}
	/**
	* Cancels the workflow run.
	*
	* @param options - Optional cancellation settings. `cancelReason` records a
	*   free-text reason (max 512 chars) on the run_cancelled event, surfaced in
	*   the run detail view.
	*/ async cancel(options) {
		const world = await this.#lazyWorldPromise;
		const run = await world.runs.get(this.runId, { resolveData: "none" }).catch((err) => {
			if (!WorkflowRunNotFoundError.is(err) || world.capabilities?.atomicStartHook?.active !== true) throw err;
		});
		const cancelled = {
			eventType: "run_cancelled",
			specVersion: run ? specVersionForRunWrite(run.specVersion) : 8,
			...options?.cancelReason !== void 0 ? { eventData: { cancelReason: options.cancelReason } } : {}
		};
		if (!run) {
			try {
				await world.events.create(this.runId, cancelled);
			} catch (err) {
				if (WorkflowWorldError.is(err) && err.code === "START_HOOK_CANDIDATE_CANCELLED") return;
				throw err;
			}
			return;
		}
		if (isSingleOrchestratorRun(run)) await world.events.create(this.runId, cancelled, { inBand: false });
		else await world.events.create(this.runId, cancelled);
		await wakeRunAfterOutOfBandWrite(world, run);
	}
	/**
	* Whether the workflow run exists.
	*/ get exists() {
		return this.#lazyWorldPromise.then((world) => world.runs.get(this.runId, { resolveData: "none" }).then(() => true).catch((error) => {
			if (WorkflowRunNotFoundError.is(error)) return false;
			throw error;
		}));
	}
	/**
	* The status of the workflow run.
	*/ get status() {
		return this.#lazyWorldPromise.then((world) => world.runs.get(this.runId, { resolveData: "none" }).then((run) => run.status));
	}
	/**
	* The return value of the workflow run.
	* Polls the workflow return value until the workflow run completes.
	*/ get returnValue() {
		return this.#pollReturnValue();
	}
	/**
	* The name of the workflow.
	*/ get workflowName() {
		return this.#lazyWorldPromise.then((world) => world.runs.get(this.runId, { resolveData: "none" }).then((run) => run.workflowName));
	}
	/**
	* The timestamp when the workflow run was created.
	*/ get createdAt() {
		return this.#lazyWorldPromise.then((world) => world.runs.get(this.runId, { resolveData: "none" }).then((run) => run.createdAt));
	}
	/**
	* The timestamp when the workflow run started execution.
	* Returns undefined if the workflow has not started yet.
	*/ get startedAt() {
		return this.#lazyWorldPromise.then((world) => world.runs.get(this.runId, { resolveData: "none" }).then((run) => run.startedAt));
	}
	/**
	* The timestamp when the workflow run completed.
	* Returns undefined if the workflow has not completed yet.
	*/ get completedAt() {
		return this.#lazyWorldPromise.then((world) => world.runs.get(this.runId, { resolveData: "none" }).then((run) => run.completedAt));
	}
	/**
	* The readable stream of the workflow run.
	*/ get readable() {
		return this.getReadable();
	}
	/**
	* Retrieves the workflow run's default readable stream, which reads chunks
	* written to the corresponding writable stream {@link getWritable}.
	*
	* The returned stream has an additional {@link WorkflowReadableStream.getTailIndex | getTailIndex()}
	* helper that returns the index of the last known chunk. This is useful when
	* building reconnection endpoints that need to inform clients where the
	* stream starts.
	*
	* @param options - The options for the readable stream.
	* @returns A `WorkflowReadableStream` for the workflow run.
	*/ getReadable(options = {}) {
		const { ops = [], global = globalThis, startIndex, namespace } = options;
		const name = getWorkflowRunStreamId(this.runId, namespace);
		const encryptionKey = this.#getEncryptionKeyLazily();
		const stream = getRunReadableStream(global, ops, this.runId, name, startIndex, encryptionKey);
		const worldPromise = this.#lazyWorldPromise;
		const runId = this.runId;
		return Object.assign(stream, { getTailIndex: async () => {
			return (await (await worldPromise).streams.getInfo(runId, name)).tailIndex;
		} });
	}
	/** The writable stream of the workflow run. */ get writable() {
		return this.getWritable();
	}
	/**
	* Returns a writable that appends to this run's stream.
	*
	* Initialization is deferred until the first write. The run must already
	* exist. The writable may be forwarded through `start()` and into steps, but
	* grants no read access or additional authorization.
	*
	* @remarks
	* `writer.close()` closes the shared stream. Contributors should call
	* `releaseLock()`, which also drains pending writes.
	*
	* @param options - The writable stream options.
	*/ getWritable(options = {}) {
		const { ops = [], global = globalThis, namespace } = options;
		const name = getWorkflowRunStreamId(this.runId, namespace);
		let targetPromise;
		let writable;
		const resolveTarget = () => {
			targetPromise ??= this.#getMetadata().then(async (run) => {
				const target = {
					key: await getForwardedWritableEncryptionKey(this.runId, run.deploymentId, run.encryptionPublicKey),
					deploymentId: run.deploymentId,
					encryptionPublicKey: run.encryptionPublicKey
				};
				tagForwardedWritableTarget(writable, target);
				return target;
			});
			return targetPromise;
		};
		writable = createForwardedWritable({
			global,
			ops,
			runId: this.runId,
			name,
			key: () => resolveTarget().then(({ key }) => key)
		});
		return writable;
	}
	/** Reads metadata, briefly retrying resilient starts. @internal */ async #getMetadata() {
		const world = await this.#lazyWorldPromise;
		const maxRetries = this.#resilientStart ? NOT_FOUND_RETRY_DELAYS.length : 0;
		let attempt = 0;
		while (true) try {
			return await world.runs.get(this.runId, { resolveData: "none" });
		} catch (error) {
			if (!WorkflowRunNotFoundError.is(error) || attempt >= maxRetries) throw error;
			const delay = NOT_FOUND_RETRY_DELAYS[attempt];
			attempt++;
			await new Promise((resolve) => setTimeout(resolve, delay));
		}
	}
	/** @internal */ async #resolveTerminalReturnValue(run) {
		const expiredAt = run.expiredAt;
		if (expiredAt != null && expiredAt <= /* @__PURE__ */ new Date()) throw new RunExpiredError(`Run "${this.runId}" ${run.status === "completed" ? "completed" : `is ${run.status}`}, but its data expired at ${expiredAt.toISOString()} and is no longer readable.`, this.runId, run.status, expiredAt);
		if (run.status === "completed") {
			const encryptionKey = await this.#getEncryptionKey(run);
			return await hydrateWorkflowReturnValue(run.output, this.runId, encryptionKey);
		}
		if (run.status === "cancelled") throw new WorkflowRunCancelledError(this.runId);
		if (run.status === "failed") {
			const encryptionKey = await this.#getEncryptionKey(run);
			let hydratedError;
			try {
				hydratedError = await hydrateRunError(run.error, this.runId, encryptionKey);
			} catch {
				hydratedError = /* @__PURE__ */ new Error("Failed to hydrate workflow run error");
			}
			throw new WorkflowRunFailedError(this.runId, hydratedError, { errorCode: run.errorCode });
		}
		throw new WorkflowRunNotCompletedError(this.runId, run.status);
	}
	/**
	* Polls the workflow return value until the workflow run completes.
	* @internal
	* @returns The workflow return value.
	*/ async #pollReturnValue() {
		const world = await this.#lazyWorldPromise;
		let notFoundRetries = 0;
		const NOT_FOUND_MAX_RETRIES = this.#resilientStart ? NOT_FOUND_RETRY_DELAYS.length : 0;
		const waitForTerminalStatus = isReturnValueLongPollEnabled() ? world.runs.waitForTerminalStatus?.bind(world.runs) : void 0;
		let longPolls = 0;
		const maxLongPolls = getReturnValueMaxLongPolls();
		while (true) {
			const iterationStartedAt = Date.now();
			try {
				const useLongPoll = waitForTerminalStatus && longPolls < maxLongPolls;
				if (useLongPoll) longPolls++;
				const runMetadata = useLongPoll ? await waitForTerminalStatus(this.runId, {
					timeoutMs: getReturnValueWaitTimeoutMs(),
					resolveData: "none"
				}) : await world.runs.get(this.runId, { resolveData: "none" });
				if (runMetadata.status === "cancelled") throw new WorkflowRunCancelledError(this.runId);
				if (PAYLOAD_TERMINAL_RUN_STATUSES.has(runMetadata.status)) {
					const run = await world.runs.get(this.runId, { resolveData: "all" });
					return await this.#resolveTerminalReturnValue(run);
				}
				throw new WorkflowRunNotCompletedError(this.runId, runMetadata.status);
			} catch (error) {
				if (WorkflowRunNotCompletedError.is(error)) {
					const remainingIntervalMs = getReturnValuePollIntervalMs() - (Date.now() - iterationStartedAt);
					if (remainingIntervalMs > 0) await new Promise((resolve) => setTimeout(resolve, remainingIntervalMs));
					continue;
				}
				if (WorkflowRunNotFoundError.is(error) && notFoundRetries < NOT_FOUND_MAX_RETRIES) {
					const delay = NOT_FOUND_RETRY_DELAYS[notFoundRetries];
					notFoundRetries++;
					await new Promise((resolve) => setTimeout(resolve, delay));
					continue;
				}
				throw error;
			}
		}
	}
};
/**
* Retrieves a `Run` object for a given run ID.
*
* @param runId - The workflow run ID obtained from {@link start}.
* @returns A `Run` object.
* @throws WorkflowRunNotFoundError if the run ID is not found.
*/ function getRun(runId) {
	return new Run(runId);
}
(function(__wf_fn, __wf_id) {
	var __wf_sym = Symbol.for("@workflow/core//registeredSteps");
	(globalThis[__wf_sym] || (globalThis[__wf_sym] = /* @__PURE__ */ new Map())).set(__wf_id, __wf_fn);
	__wf_fn.stepId = __wf_id;
	Object.defineProperty(__wf_fn, "name", {
		value: "wakeUp",
		configurable: true
	});
})(Run.prototype["wakeUp"], "step//@workflow/core/runtime/run@5.3.0//Run#wakeUp");
(function(__wf_fn, __wf_id) {
	var __wf_sym = Symbol.for("@workflow/core//registeredSteps");
	(globalThis[__wf_sym] || (globalThis[__wf_sym] = /* @__PURE__ */ new Map())).set(__wf_id, __wf_fn);
	__wf_fn.stepId = __wf_id;
	Object.defineProperty(__wf_fn, "name", {
		value: "cancel",
		configurable: true
	});
})(Run.prototype["cancel"], "step//@workflow/core/runtime/run@5.3.0//Run#cancel");
(function(__wf_fn, __wf_id) {
	var __wf_sym = Symbol.for("@workflow/core//registeredSteps");
	(globalThis[__wf_sym] || (globalThis[__wf_sym] = /* @__PURE__ */ new Map())).set(__wf_id, __wf_fn);
	__wf_fn.stepId = __wf_id;
	Object.defineProperty(__wf_fn, "name", {
		value: "getReadable",
		configurable: true
	});
})(Run.prototype["getReadable"], "step//@workflow/core/runtime/run@5.3.0//Run#getReadable");
(function(__wf_fn, __wf_id) {
	var __wf_sym = Symbol.for("@workflow/core//registeredSteps");
	(globalThis[__wf_sym] || (globalThis[__wf_sym] = /* @__PURE__ */ new Map())).set(__wf_id, __wf_fn);
	__wf_fn.stepId = __wf_id;
	Object.defineProperty(__wf_fn, "name", {
		value: "getWritable",
		configurable: true
	});
})(Run.prototype["getWritable"], "step//@workflow/core/runtime/run@5.3.0//Run#getWritable");
(function(__wf_fn, __wf_id) {
	var __wf_sym = Symbol.for("@workflow/core//registeredSteps");
	(globalThis[__wf_sym] || (globalThis[__wf_sym] = /* @__PURE__ */ new Map())).set(__wf_id, __wf_fn);
	__wf_fn.stepId = __wf_id;
	Object.defineProperty(__wf_fn, "name", {
		value: "exists",
		configurable: true
	});
})(Object.getOwnPropertyDescriptor(Run.prototype, "exists").get, "step//@workflow/core/runtime/run@5.3.0//Run#exists");
(function(__wf_fn, __wf_id) {
	var __wf_sym = Symbol.for("@workflow/core//registeredSteps");
	(globalThis[__wf_sym] || (globalThis[__wf_sym] = /* @__PURE__ */ new Map())).set(__wf_id, __wf_fn);
	__wf_fn.stepId = __wf_id;
	Object.defineProperty(__wf_fn, "name", {
		value: "status",
		configurable: true
	});
})(Object.getOwnPropertyDescriptor(Run.prototype, "status").get, "step//@workflow/core/runtime/run@5.3.0//Run#status");
(function(__wf_fn, __wf_id) {
	var __wf_sym = Symbol.for("@workflow/core//registeredSteps");
	(globalThis[__wf_sym] || (globalThis[__wf_sym] = /* @__PURE__ */ new Map())).set(__wf_id, __wf_fn);
	__wf_fn.stepId = __wf_id;
	Object.defineProperty(__wf_fn, "name", {
		value: "returnValue",
		configurable: true
	});
})(Object.getOwnPropertyDescriptor(Run.prototype, "returnValue").get, "step//@workflow/core/runtime/run@5.3.0//Run#returnValue");
(function(__wf_fn, __wf_id) {
	var __wf_sym = Symbol.for("@workflow/core//registeredSteps");
	(globalThis[__wf_sym] || (globalThis[__wf_sym] = /* @__PURE__ */ new Map())).set(__wf_id, __wf_fn);
	__wf_fn.stepId = __wf_id;
	Object.defineProperty(__wf_fn, "name", {
		value: "workflowName",
		configurable: true
	});
})(Object.getOwnPropertyDescriptor(Run.prototype, "workflowName").get, "step//@workflow/core/runtime/run@5.3.0//Run#workflowName");
(function(__wf_fn, __wf_id) {
	var __wf_sym = Symbol.for("@workflow/core//registeredSteps");
	(globalThis[__wf_sym] || (globalThis[__wf_sym] = /* @__PURE__ */ new Map())).set(__wf_id, __wf_fn);
	__wf_fn.stepId = __wf_id;
	Object.defineProperty(__wf_fn, "name", {
		value: "createdAt",
		configurable: true
	});
})(Object.getOwnPropertyDescriptor(Run.prototype, "createdAt").get, "step//@workflow/core/runtime/run@5.3.0//Run#createdAt");
(function(__wf_fn, __wf_id) {
	var __wf_sym = Symbol.for("@workflow/core//registeredSteps");
	(globalThis[__wf_sym] || (globalThis[__wf_sym] = /* @__PURE__ */ new Map())).set(__wf_id, __wf_fn);
	__wf_fn.stepId = __wf_id;
	Object.defineProperty(__wf_fn, "name", {
		value: "startedAt",
		configurable: true
	});
})(Object.getOwnPropertyDescriptor(Run.prototype, "startedAt").get, "step//@workflow/core/runtime/run@5.3.0//Run#startedAt");
(function(__wf_fn, __wf_id) {
	var __wf_sym = Symbol.for("@workflow/core//registeredSteps");
	(globalThis[__wf_sym] || (globalThis[__wf_sym] = /* @__PURE__ */ new Map())).set(__wf_id, __wf_fn);
	__wf_fn.stepId = __wf_id;
	Object.defineProperty(__wf_fn, "name", {
		value: "completedAt",
		configurable: true
	});
})(Object.getOwnPropertyDescriptor(Run.prototype, "completedAt").get, "step//@workflow/core/runtime/run@5.3.0//Run#completedAt");
(function(__wf_cls, __wf_id) {
	var __wf_sym = Symbol.for("workflow-class-registry");
	(globalThis[__wf_sym] || (globalThis[__wf_sym] = /* @__PURE__ */ new Map())).set(__wf_id, __wf_cls);
	if (!Object.prototype.hasOwnProperty.call(__wf_cls, "classId")) Object.defineProperty(__wf_cls, "classId", {
		value: __wf_id,
		writable: false,
		enumerable: false,
		configurable: false
	});
})(Run, "class//@workflow/core/runtime/run@5.3.0//Run");
// ../../node_modules/@workflow/core/dist/runtime/lifecycle-hooks.js
/**
* The registry lives on `globalThis` under a `Symbol.for` key so that every
* copy of `@workflow/core` in the process (including separate bundler layers)
* shares one list, the same pattern as the cross-realm error-class registry in
* `@workflow/errors` and the World cache in `get-world-lazy.ts`. The property
* is non-writable/non-configurable so accidental clobbering is loud; the
* array's contents stay mutable for register/unregister.
*/
const REGISTRY_KEY = Symbol.for("@workflow/core//lifecycleHooks");
function getRegistry() {
	if (!Object.hasOwn(globalThis, REGISTRY_KEY)) Object.defineProperty(globalThis, REGISTRY_KEY, {
		value: [],
		writable: false,
		enumerable: false,
		configurable: false
	});
	return globalThis[REGISTRY_KEY];
}
/**
* Runs every registered handler for one lifecycle transition without ever
* throwing into (or blocking) the runtime's terminal-write path: the work is
* scheduled through `safeWaitUntil`, the params are prepared at most once
* per transition, each handler's failure is logged and swallowed
* individually, and handlers run sequentially in registration order.
*/
function dispatch(runId, workflowName, event, prepare, invoke) {
	let lifecycleSpan;
	const logFailure = (what, err) => {
		const read = (get, fallback) => {
			try {
				return get();
			} catch {
				return fallback;
			}
		};
		const errorName = read(() => getErrorName(err), "Error");
		const errorMessage = read(() => getErrorMessage(err), "[unavailable error message]");
		const errorStack = read(() => getErrorStack(err), "");
		try {
			lifecycleSpan?.addEvent("workflow.lifecycle.failure", {
				phase: what,
				"exception.type": errorName,
				"exception.message": errorMessage,
				"exception.stacktrace": errorStack
			});
		} catch {}
		try {
			runtimeLogger.error(`Workflow lifecycle ${event} ${what}`, {
				workflowRunId: runId,
				workflowName,
				errorName,
				errorMessage,
				errorStack
			});
		} catch {}
	};
	try {
		const registered = getRegistry().slice().filter((hooks) => {
			try {
				return Boolean(hooks[event]);
			} catch (err) {
				logFailure("handler property access threw", err);
				return false;
			}
		});
		if (registered.length === 0) return;
		safeWaitUntil(trace(`workflow.lifecycle.${event}`, { attributes: {
			...WorkflowRunId(runId),
			...WorkflowName(workflowName)
		} }, async (span) => {
			lifecycleSpan = span;
			const ops = [];
			try {
				const params = await prepare(ops, (err) => logFailure("error hydration failed", err));
				for (const hooks of registered) try {
					await invoke(hooks, params);
				} catch (err) {
					logFailure("handler threw", err);
				}
			} finally {
				let drained = 0;
				while (drained < ops.length) {
					const batch = ops.slice(drained);
					drained = ops.length;
					const results = await Promise.allSettled(batch);
					for (const result of results) if (result.status === "rejected") logFailure("stream operation failed", result.reason);
				}
			}
		}), (err) => logFailure("dispatch failed", err));
	} catch (err) {
		logFailure("dispatch failed", err);
	}
}
/**
* Called by the runtime after it successfully wrote a `run_completed` event.
* Never throws.
*/
function dispatchRunCompletedHooks(runId, workflowName) {
	dispatch(runId, workflowName, "onRunCompleted", async () => ({
		run: new Run(runId),
		workflowName
	}), (hooks, params) => hooks.onRunCompleted?.(params));
}
/**
* Hydrate the exact error the terminal writer persisted, without re-running
* serializers or reading streams a reporting handler may never consume.
* Use the same fallback as `Run.returnValue` when the host cannot revive it.
*/
async function hydrateForHandlers(error, runId, encryptionKey, ops, onError) {
	try {
		return await hydrateRunError(error, runId, encryptionKey, ops, globalThis, void 0, {
			lazyStreams: true,
			liveAbortSignals: false
		});
	} catch (err) {
		onError(err);
		return /* @__PURE__ */ new Error("Failed to hydrate workflow run error");
	}
}
/**
* Called by the runtime after it successfully wrote a `run_failed` event.
* Never throws.
*
* @param error - The serialized error payload stored by the terminal write.
* @param errorCode - The classification written to the event's `errorCode`.
*/
function dispatchRunFailedHooks(runId, workflowName, error, encryptionKey, errorCode) {
	dispatch(runId, workflowName, "onRunFailed", async (ops, onHydrationError) => ({
		run: new Run(runId),
		workflowName,
		error: new WorkflowRunFailedError(runId, await hydrateForHandlers(error, runId, encryptionKey, ops, onHydrationError), { errorCode })
	}), (hooks, params) => hooks.onRunFailed?.(params));
}
// ../../node_modules/@workflow/core/dist/describe-error.js
function isContextViolationError(err) {
	return err instanceof NotInWorkflowContextError || err instanceof NotInStepContextError || err instanceof NotInWorkflowOrStepContextError || err instanceof UnavailableInWorkflowContextError;
}
const SERIALIZATION_ERROR_HINT = "A value passed across a workflow/step boundary could not be serialized. See the error message for the offending path and the Learn More link for details.";
const CONTEXT_ERROR_HINT = "A workflow-only or step-only API was called from the wrong context. The error message includes the exact API and how to move the call.";
const RUNTIME_ERROR_HINT = "This is an internal workflow SDK error, not a bug in your code. If it keeps happening, please report it with the stack trace and the runId.";
const CORRUPTED_EVENT_LOG_HINT = "The workflow event log contains orphaned or mismatched events and cannot be replayed. This is an internal workflow SDK error; please report it with the runId.";
const REPLAY_TIMEOUT_HINT = `The workflow replay between step boundaries took too long. This bounds workflow-VM and event-log replay time only — step bodies (\`"use step"\` functions) are excluded. This usually means the event log is unusually large or the workflow function is doing heavy synchronous work in workflow code outside of step bodies. Run long-running workflows on the QuickJS VM with snapshotting by setting WORKFLOW_VM=quickjs in the environment that starts runs. Snapshotted QuickJS runs resume without replaying the full event log and are exempt from the default per-run event limit. Runs keep the VM they started with. You can also override the default budget via the WORKFLOW_REPLAY_TIMEOUT_MS env var.`;
const MAX_DELIVERIES_HINT = "The workflow queue exceeded its max-delivery budget. This usually indicates a persistent runtime failure — check the most recent stack traces for the underlying cause.";
const MAX_EVENTS_HINT = `The workflow exceeded the maximum number of events per run. If the run is expected to be long-running: Run long-running workflows on the QuickJS VM with snapshotting by setting WORKFLOW_VM=quickjs in the environment that starts runs. Snapshotted QuickJS runs resume without replaying the full event log and are exempt from the default per-run event limit. Runs keep the VM they started with. Otherwise, check for unbounded work in the workflow function (e.g. a loop that keeps creating steps without terminating), or split the work into child workflows.`;
const STREAM_ERROR_HINT = "Workflow stream infrastructure failed while reading or writing data. This is an SDK or backend failure, not an error in your workflow code; please retry the run and report persistent failures with the runId.";
const WORLD_CONTRACT_HINT = "The workflow backend returned data that violated the SDK contract. This is not retryable; please report it with the stack trace and runId.";
const DEPLOYMENT_MISMATCH_HINT = "The run was delivered to a deployment other than the deployment it is pinned to, and was stopped to protect against code-skew errors after the runtime failed to re-route it there. Verify that the run's deployment is still available and that queue callbacks route to it.";
/**
* Describe an error for user-facing presentation. Purely informational: it
* does not change any persisted event data or error classification used by
* the runtime.
*
* The attribution here is more nuanced than `classifyRunError`:
*
* - `SerializationError` is technically raised by the SDK, but it almost
*   always points at something the caller did (passed a non-serializable
*   value, didn't register a class). We attribute it to the user.
* - Context-violation errors (`NotInWorkflowContextError`, etc.) likewise
*   describe a user mistake.
* - `WorkflowRuntimeError` (and subclasses like `StepNotRegisteredError`)
*   indicates an internal SDK invariant broke, so surface that as `sdk`.
*
* @param err The error value thrown by the workflow / step.
* @param errorCode Optional precomputed error code. Callers that already
*   know the code (e.g. `REPLAY_TIMEOUT` or `MAX_DELIVERIES_EXCEEDED`, which
*   `classifyRunError` can't derive from the error alone) should pass it so
*   the attribution and hint reflect the actual failure category.
*/
function describeError(err, errorCode) {
	const effectiveCode = errorCode ?? classifyRunError(err);
	if (SerializationError.is(err)) return {
		attribution: "user",
		errorCode: effectiveCode,
		hint: SERIALIZATION_ERROR_HINT
	};
	if (isContextViolationError(err)) return {
		attribution: "user",
		errorCode: effectiveCode,
		hint: CONTEXT_ERROR_HINT
	};
	if (CorruptedEventLogError.is(err)) return {
		attribution: "sdk",
		errorCode: effectiveCode,
		hint: CORRUPTED_EVENT_LOG_HINT
	};
	if (effectiveCode === RUN_ERROR_CODES.DEPLOYMENT_MISMATCH) return {
		attribution: "sdk",
		errorCode: effectiveCode,
		hint: DEPLOYMENT_MISMATCH_HINT
	};
	if (err instanceof WorkflowRuntimeError) return {
		attribution: "sdk",
		errorCode: effectiveCode,
		hint: RUNTIME_ERROR_HINT
	};
	if (effectiveCode === RUN_ERROR_CODES.REPLAY_TIMEOUT) return {
		attribution: "sdk",
		errorCode: effectiveCode,
		hint: REPLAY_TIMEOUT_HINT
	};
	if (effectiveCode === RUN_ERROR_CODES.MAX_DELIVERIES_EXCEEDED) return {
		attribution: "sdk",
		errorCode: effectiveCode,
		hint: MAX_DELIVERIES_HINT
	};
	if (effectiveCode === RUN_ERROR_CODES.MAX_EVENTS_EXCEEDED) return {
		attribution: "user",
		errorCode: effectiveCode,
		hint: MAX_EVENTS_HINT
	};
	if (effectiveCode === RUN_ERROR_CODES.CORRUPTED_EVENT_LOG) return {
		attribution: "sdk",
		errorCode: effectiveCode,
		hint: CORRUPTED_EVENT_LOG_HINT
	};
	if (effectiveCode === RUN_ERROR_CODES.STREAM_ERROR) return {
		attribution: "sdk",
		errorCode: effectiveCode,
		hint: STREAM_ERROR_HINT
	};
	if (effectiveCode === RUN_ERROR_CODES.WORLD_CONTRACT_ERROR) return {
		attribution: "sdk",
		errorCode: effectiveCode,
		hint: WORLD_CONTRACT_HINT
	};
	return {
		attribution: "user",
		errorCode: effectiveCode
	};
}
// ../../node_modules/@workflow/core/dist/runtime/compute-instance.js
/**
* Identifier for the compute instance (microVM) this module was loaded into.
*
* Vercel exposes no native per-instance ID under Fluid compute (`AWS_LAMBDA_*`
* is blocked), so we synthesize one at module load: a prefixed ULID
* (`cinst_<ulid>`, per the `wrun_`/`step_` convention) whose timestamp is the
* instance's birth time. Stable for the instance's life and shared by every
* invocation it handles, including the concurrent ones Fluid packs onto it;
* cold starts mint fresh IDs. Emitted as the OpenTelemetry `faas.instance`
* attribute.
*/
const COMPUTE_INSTANCE_ID = `cinst_${ulid$1()}`;
// ../../node_modules/@workflow/core/dist/runtime/replay-budget.js
/**
* Per-invocation accounting of the *non-step* portion of a workflow
* handler run: deterministic event-log replay, workflow-VM execution
* between step boundaries, suspension handling, queue round-trips, etc.
* Inline step bodies (`"use step"` functions invoked via `executeStep`)
* are intentionally excluded since they are bounded by the platform's
* function `maxDuration` and the `NO_INLINE_REPLAY_AFTER_MS` early-return
* guard.
*
* Usage:
*
* ```ts
* const budget = new ReplayBudget();
* // …non-step work happens here, accumulates against the budget…
* budget.pause();
* try {
*   await executeStep(...); // not charged
* } finally {
*   budget.resume();
* }
* // back to charging
* if (budget.isExhausted()) { ... }
* ```
*
* Implementation notes:
*
* - `pause()` and `resume()` are idempotent: calling `pause()` while
*   already paused (or `resume()` while already resumed) is a no-op.
*   This protects against double-counting in future refactors that nest
*   step execution or take an early-return path between a `pause()` and
*   the matching `resume()`.
* - `isExhausted()` is checked at loop boundaries by the caller; the
*   budget itself does not arm any timers. This means an in-flight
*   pathological `runWorkflow` call (e.g. a huge event-log replay) can
*   overshoot the budget by up to one iteration's worth of work before
*   the next check fires. In practice the 20s headroom built into
*   `MAX_REPLAY_TIMEOUT_MS` (and the function `maxDuration` ceiling)
*   gives us slack; the old `setTimeout`-based approach also ultimately
*   relied on the platform SIGTERM as the hard backstop.
*/
var ReplayBudget = class {
	limitMs;
	elapsedMs = 0;
	intervalStart;
	constructor(limitMs = getReplayTimeoutMs()) {
		this.limitMs = limitMs;
		this.intervalStart = Date.now();
	}
	/**
	* The configured replay-timeout limit, in ms. Useful for log messages.
	*/
	get configuredLimitMs() {
		return this.limitMs;
	}
	/**
	* Total non-step time accumulated so far, in ms. Includes the
	* currently-active interval if the budget is not paused.
	*/
	elapsed() {
		const open = this.intervalStart === null ? 0 : Date.now() - this.intervalStart;
		return this.elapsedMs + open;
	}
	/**
	* Stop counting elapsed time toward the budget. Idempotent: safe to
	* call multiple times in a row; subsequent calls are no-ops until
	* `resume()` reopens an interval.
	*/
	pause() {
		if (this.intervalStart === null) return;
		this.elapsedMs += Date.now() - this.intervalStart;
		this.intervalStart = null;
	}
	/**
	* Resume counting elapsed time toward the budget. Idempotent: safe to
	* call multiple times in a row; subsequent calls re-anchor the
	* interval start to `now()`, which is fine because no time accrues
	* between back-to-back `resume()` calls.
	*/
	resume() {
		this.intervalStart = Date.now();
	}
	/**
	* True if the budget has been exhausted (`elapsed() >= limitMs`).
	* Callers should invoke `handleExhausted(...)` afterward and return
	* from the handler.
	*/
	isExhausted() {
		return this.elapsed() >= this.limitMs;
	}
};
var ReplayTimeoutRetryError = class extends Error {
	name = "ReplayTimeoutRetryError";
};
/**
* Reject the current delivery while replay-timeout retries remain. Once
* exhausted, fail the run and let the queue acknowledge the delivery.
*/
async function handleReplayBudgetExhausted(args) {
	const { runId, workflowName, requestId, attempt, limitMs, slotSnapshot } = args;
	const runLogger = runtimeLogger.forRun(runId, workflowName);
	const maxRetries = getReplayTimeoutMaxRetries();
	if (attempt <= maxRetries) {
		runLogger.warn("Workflow replay exceeded timeout; retrying delivery", {
			timeoutMs: limitMs,
			attempt,
			maxRetries
		});
		throw new ReplayTimeoutRetryError(`Workflow replay exceeded maximum duration (${limitMs / 1e3}s)`);
	}
	const world = await getWorld();
	const replayTimeoutDescription = describeError(void 0, RUN_ERROR_CODES.REPLAY_TIMEOUT);
	runLogger.error("Workflow replay exceeded timeout and max retries exceeded. Failing the run", {
		timeoutMs: limitMs,
		attempt,
		maxRetries,
		errorCode: replayTimeoutDescription.errorCode,
		errorAttribution: replayTimeoutDescription.attribution
	});
	const getEncryptionKey = memoizeEncryptionKey(world, runId);
	const timeoutErr = new FatalError(formatErrorMessageWithDetails(`Workflow replay exceeded maximum duration (${limitMs / 1e3}s) after ${attempt} attempts`, {
		hint: `Replay time grows with the size of the event log. Run long-running workflows on the QuickJS VM with snapshotting by setting WORKFLOW_VM=quickjs in the environment that starts runs. Snapshotted QuickJS runs resume without replaying the full event log and are exempt from the default per-run event limit. Runs keep the VM they started with.`,
		slug: ERROR_SLUGS.REPLAY_TIMEOUT
	}));
	const encryptionKey = await getEncryptionKey();
	const dehydratedError = await dehydrateRunError(timeoutErr, runId, encryptionKey);
	const runFailed = {
		eventType: "run_failed",
		specVersion: specVersionForRunWrite(args.runSpecVersion),
		eventData: {
			error: dehydratedError,
			errorCode: RUN_ERROR_CODES.REPLAY_TIMEOUT
		}
	};
	const params = {
		requestId,
		...slotSnapshot
	};
	await (args.writeEvent ? args.writeEvent(runFailed, params) : world.events.create(runId, runFailed, params));
	dispatchRunFailedHooks(runId, workflowName, dehydratedError, encryptionKey, RUN_ERROR_CODES.REPLAY_TIMEOUT);
}
// ../../node_modules/@workflow/core/dist/runtime/resume-latency.js
/**
* Rebuild tracking from a queue message's timing object. Returns undefined for
* a message that carries none (an older producer, or any non-hook delivery);
* the caller then reports no TTR.
*/
function resumeTrackingFromMessage(timing, stepExecution) {
	if (!timing) return void 0;
	if (!Number.isFinite(timing.resumeRequestedAtMs) || !Number.isFinite(timing.queuePublishRequestedAtMs)) return;
	return {
		trigger: "hook",
		...timing.strategy === "lazy" || timing.strategy === "parallel" || timing.strategy === "sequential" ? { strategy: timing.strategy } : {},
		resumeRequestedAtMs: timing.resumeRequestedAtMs,
		queuePublishRequestedAtMs: timing.queuePublishRequestedAtMs,
		consumerStartedAtMs: timing.consumerStartedAtMs ?? NaN,
		...timing.replayStartedAtMs !== void 0 ? { replayStartedAtMs: timing.replayStartedAtMs } : {},
		...timing.nextStepEncounteredAtMs !== void 0 ? { nextStepEncounteredAtMs: timing.nextStepEncounteredAtMs } : {},
		...timing.setupSource === "hook_preload" || timing.setupSource === "run_started" || timing.setupSource === "event_load" ? { setupSource: timing.setupSource } : {},
		stepExecution
	};
}
/**
* Serialize tracking back onto a queue message, for the case where the
* resuming invocation dispatches the next durable step to another invocation
* instead of running it inline. Returns undefined when the tracking is not
* complete enough to be worth forwarding.
*/
function resumeTimingForMessage(tracking) {
	if (!tracking) return void 0;
	if (!Number.isFinite(tracking.consumerStartedAtMs)) return void 0;
	return {
		resumeRequestedAtMs: tracking.resumeRequestedAtMs,
		queuePublishRequestedAtMs: tracking.queuePublishRequestedAtMs,
		...tracking.strategy !== void 0 ? { strategy: tracking.strategy } : {},
		consumerStartedAtMs: tracking.consumerStartedAtMs,
		...tracking.replayStartedAtMs !== void 0 ? { replayStartedAtMs: tracking.replayStartedAtMs } : {},
		...tracking.nextStepEncounteredAtMs !== void 0 ? { nextStepEncounteredAtMs: tracking.nextStepEncounteredAtMs } : {},
		...tracking.setupSource !== void 0 ? { setupSource: tracking.setupSource } : {}
	};
}
/**
* Validate that every required boundary is a finite epoch-ms value and that
* the whole sequence is non-decreasing. Returns undefined otherwise, which
* suppresses the metric entirely rather than reporting a phase that never
* happened or a negative duration.
*/
function validateBoundaries(b) {
	const ordered = [
		b.resumeRequestedAtMs,
		b.queuePublishRequestedAtMs,
		b.consumerStartedAtMs,
		b.replayStartedAtMs,
		b.nextStepEncounteredAtMs,
		b.stepClaimStartedAtMs,
		...b.stepClaimCompletedAtMs !== void 0 ? [b.stepClaimCompletedAtMs] : [],
		b.stepCodeStartedAtMs
	];
	for (const value of ordered) if (typeof value !== "number" || !Number.isFinite(value)) return void 0;
	for (let i = 1; i < ordered.length; i++) if (ordered[i] < ordered[i - 1]) return void 0;
	return ordered;
}
/**
* Compute the TTR span attributes for a step that is the first durable step
* following a hook resume. Returns undefined (emitting nothing at all) when
* any of these hold:
*
* - the invocation carries no resume tracking (not a hook resume, or an older
*   queue message with no timing);
* - this is a retry (`attempt !== 1`), which measures a re-execution rather
*   than the resumption;
* - a required boundary is missing, non-finite, or out of order.
*
* `step_claim_ms` is the one phase that may be individually omitted. Under
* optimistic inline start the `step_started` claim is deliberately NOT awaited
* before the body runs, so its completion instant does not exist yet at T7;
* rather than invent one, the claim phase is dropped and `step_prepare_ms`
* spans T5→T7. The sum-equals-total property holds either way.
*/
function computeResumeTtrAttributes(params) {
	const { tracking } = params;
	if (!tracking || params.attempt !== 1) return void 0;
	if (tracking.replayStartedAtMs === void 0 || tracking.nextStepEncounteredAtMs === void 0 || params.stepClaimStartedAtMs === void 0) return;
	const boundaries = {
		resumeRequestedAtMs: tracking.resumeRequestedAtMs,
		queuePublishRequestedAtMs: tracking.queuePublishRequestedAtMs,
		consumerStartedAtMs: tracking.consumerStartedAtMs,
		replayStartedAtMs: tracking.replayStartedAtMs,
		nextStepEncounteredAtMs: tracking.nextStepEncounteredAtMs,
		stepClaimStartedAtMs: params.stepClaimStartedAtMs,
		stepClaimCompletedAtMs: params.stepClaimCompletedAtMs,
		stepCodeStartedAtMs: params.stepCodeStartedAtMs
	};
	if (!validateBoundaries(boundaries)) return void 0;
	const { resumeRequestedAtMs: t0, queuePublishRequestedAtMs: t1, consumerStartedAtMs: t2, replayStartedAtMs: t3, nextStepEncounteredAtMs: t4, stepClaimStartedAtMs: t5, stepClaimCompletedAtMs: t6, stepCodeStartedAtMs: t7 } = boundaries;
	return {
		...ResumeTotalMs(t7 - t0),
		...ResumeProducerPrepMs(t1 - t0),
		...ResumeQueueDeliveryMs(t2 - t1),
		...ResumeSetupMs(t3 - t2),
		...ResumeReplayMs(t4 - t3),
		...ResumeStepDispatchMs(t5 - t4),
		...t6 !== void 0 ? ResumeStepClaimMs(t6 - t5) : {},
		...ResumeStepPrepareMs(t7 - (t6 ?? t5)),
		...ResumeTrigger(tracking.trigger),
		...tracking.strategy !== void 0 ? ResumeStrategy(tracking.strategy) : {},
		...tracking.setupSource !== void 0 ? ResumeSetupSource(tracking.setupSource) : {},
		...ResumeStepExecution(tracking.stepExecution)
	};
}
// ../../node_modules/@workflow/core/dist/set-error-stack.js
/**
* Replaces `error.stack` with `stack` when the property allows it.
*
* Some libraries redefine `stack` on the errors they throw. postgres.js, for
* example, uses `Object.defineProperties(err, { stack: { value } })`, which
* turns it into a non-writable data property. Assigning to it throws a
* `TypeError` in strict mode, and that `TypeError` would replace the user's
* error. A non-writable `stack` that is still configurable is redefined; one
* that cannot be changed at all keeps its original value.
*/
function setErrorStack(error, stack) {
	try {
		error.stack = stack;
		return;
	} catch {}
	try {
		Object.defineProperty(error, "stack", {
			value: stack,
			writable: true,
			configurable: true
		});
	} catch {}
}
// ../../node_modules/@workflow/core/dist/source-map.js
/** Marker prefix of an inline source map comment emitted by bundlers. */
const INLINE_SOURCE_MAP_MARKER = "//# sourceMappingURL=data:application/json;base64,";
/**
* Strip the trailing `//# sourceMappingURL=data:…` comment from a JS
* bundle. Returns the input unchanged if no trailing inline map is
* present.
*
* Use this on the host side before evaluating workflow bundles inside
* the QuickJS VM: the inline map can account for several MB of bundle
* text (measured ~30%+ of VM heap bytes on the example workbench's
* bundle), and the VM never needs it; only host-side `remapErrorStack`
* reads the map (and it can do so against the original, unstripped
* string).
*
* Implemented as a linear `lastIndexOf` + character scan rather than a
* regex: on webpack dev-server bundles (tens of MB, with hundreds of
* per-module inline map comments embedded in eval strings) a
* `String.replace` regex over the bundle blows V8's call stack
* ("RangeError: Maximum call stack size exceeded"), wedging every
* workflow invocation on that framework.
*/
function stripInlineSourceMap(workflowCode) {
	const idx = workflowCode.lastIndexOf(INLINE_SOURCE_MAP_MARKER);
	if (idx === -1) return workflowCode;
	let i = idx + 50;
	const payloadStart = i;
	const n = workflowCode.length;
	while (i < n && isBase64Char(workflowCode.charCodeAt(i))) i++;
	if (i === payloadStart) return workflowCode;
	while (i < n) {
		const c = workflowCode.charCodeAt(i);
		if (c !== 32 && c !== 9 && c !== 10 && c !== 13) return workflowCode;
		i++;
	}
	return workflowCode.slice(0, idx);
}
function isBase64Char(code) {
	return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || code === 43 || code === 47 || code === 61;
}
function extractInlineSourceMapBase64(source) {
	const sourceMapPrefix = "//# sourceMappingURL=data:application/json";
	const base64Marker = ";base64,";
	let scanFrom = 0;
	while (scanFrom < source.length) {
		const prefixIdx = source.indexOf(sourceMapPrefix, scanFrom);
		if (prefixIdx === -1) return void 0;
		const base64Start = source.indexOf(base64Marker, prefixIdx + 42);
		if (base64Start === -1) {
			scanFrom = prefixIdx + 42;
			continue;
		}
		const commaBefore = source.indexOf(",", prefixIdx);
		if (commaBefore !== -1 && commaBefore < base64Start) {
			scanFrom = base64Start + 8;
			continue;
		}
		const valueStart = base64Start + 8;
		let valueEnd = valueStart;
		while (valueEnd < source.length) {
			if (!isBase64Char(source.charCodeAt(valueEnd))) break;
			valueEnd++;
		}
		if (valueEnd > valueStart) return source.slice(valueStart, valueEnd);
		scanFrom = valueEnd;
	}
}
/**
* Memoized `TraceMap | null` per workflow bundle. `null` records "this bundle
* has no usable inline source map" so repeated failures don't rescan the whole
* (potentially multi-MB) bundle string or re-parse the map. This matters most
* in production, where source maps are off by default: the first failure scans
* once and caches `null`, every later failure is O(1).
*
* Keyed by the bundle `code`. Insertion-ordered LRU capped at `MAX_TRACERS`,
* mirroring `vm/script-cache.ts`: production serves a single build-time bundle
* literal for the process lifetime, while dev/watch produces a new bundle
* string per edit; the bound keeps the few most-recent ones and evicts the
* rest instead of pinning every historical version.
*/
const tracers = globalSingleton("@workflow/core//sourceMapTracers", 1, () => ({ byCode: /* @__PURE__ */ new Map() }));
const MAX_TRACERS = 8;
function getTraceMapForCode(workflowCode) {
	const cached = tracers.byCode.get(workflowCode);
	if (cached !== void 0) {
		tracers.byCode.delete(workflowCode);
		tracers.byCode.set(workflowCode, cached);
		return cached;
	}
	let tracer = null;
	const base64 = extractInlineSourceMapBase64(workflowCode);
	if (base64) try {
		const sourceMapJson = Buffer.from(base64, "base64").toString("utf-8");
		const sourceMapData = JSON.parse(sourceMapJson);
		tracer = new TraceMap(sourceMapData);
	} catch {
		tracer = null;
	}
	tracers.byCode.set(workflowCode, tracer);
	while (tracers.byCode.size > MAX_TRACERS) {
		const oldest = tracers.byCode.keys().next().value;
		if (oldest === void 0) break;
		tracers.byCode.delete(oldest);
	}
	return tracer;
}
/**
* Remaps an error stack trace using inline source maps to show original source locations.
*
* Degrades gracefully when the bundle has no inline source map (e.g. production
* builds, where maps are off by default): the original stack is returned
* unchanged. A cheap `filename` presence check skips all work when no frame
* references the workflow file, and parsed source maps are memoized per bundle.
*
* @param stack - The error stack trace to remap
* @param filename - The workflow filename to match in stack frames
* @param workflowCode - The workflow bundle code containing inline source maps
* @returns The remapped stack trace with original source locations
*/
function remapErrorStack(stack, filename, workflowCode) {
	if (!stack.includes(filename)) return stack;
	const tracer = getTraceMapForCode(workflowCode);
	if (!tracer) return stack;
	try {
		return stack.split("\n").map((line) => {
			const frameMatch = line.match(/^\s*at\s+(?:(.+?)\s+\()?(.+?):(\d+):(\d+)\)?$/);
			if (!frameMatch) return line;
			const [, functionName, file, lineStr, colStr] = frameMatch;
			if (!file.includes(filename)) return line;
			const lineNumber = parseInt(lineStr, 10);
			const columnNumber = parseInt(colStr, 10);
			const original = originalPositionFor(tracer, {
				line: lineNumber,
				column: columnNumber
			});
			if (original.source && original.line !== null) {
				const func = functionName || original.name || "anonymous";
				const col = original.column !== null ? original.column : columnNumber;
				return `    at ${func} (${original.source}:${original.line}:${col})`;
			}
			return line;
		}).join("\n");
	} catch {
		return stack;
	}
}
// ../../node_modules/@workflow/core/dist/runtime/get-port-lazy.js
/**
* Lazy loader for getPort that prevents bundlers (Turbopack, esbuild)
* from statically tracing @workflow/utils/get-port and its filesystem
* operations (readdir, readFile, readlink) into the flow route bundle.
*
* Uses createRequire with a dynamically constructed specifier so the
* dependency is invisible to bundler static analysis.
*/
const portState = globalSingleton("@workflow/core//devServerPort", 1, () => ({
	getPort: void 0,
	cachedPort: void 0,
	inFlight: void 0
}));
async function getPortLazy() {
	if (portState.cachedPort !== void 0) return portState.cachedPort;
	if (portState.inFlight) return portState.inFlight;
	const envPort = parseEnvPort(process.env.PORT);
	if (envPort !== void 0) return envPort;
	if (!portState.getPort) portState.getPort = loadGetPort();
	const resolver = portState.getPort ?? (async () => void 0);
	portState.inFlight = resolver().then((port) => {
		if (typeof port === "number") portState.cachedPort = port;
		return port;
	}).finally(() => {
		portState.inFlight = void 0;
	});
	return portState.inFlight;
}
function parseEnvPort(value) {
	if (!value || !/^\d+$/.test(value)) return void 0;
	const port = Number(value);
	return port > 0 && port <= 65535 ? port : void 0;
}
/**
* Loads `getPort` from `@workflow/utils/get-port`.
*
* The specifier is resolved from a chain of bases rather than only from
* `process.cwd()`. Under a strict `node_modules` layout (pnpm without
* hoisting) the app usually depends on `workflow` but not on
* `@workflow/utils`, so a cwd-based lookup fails. `workflow` and
* `@workflow/core` both depend on `@workflow/utils`, so resolving relative to
* either package finds it. `import.meta.url` is not used as a base because it
* is unavailable in CJS re-bundled outputs.
*/
function loadGetPort() {
	const spec = ["@workflow/utils", "get-port"].join("/");
	const errors = [];
	const record = (error) => errors.push(error instanceof Error ? error.message : String(error));
	let req;
	try {
		req = createRequire(pathToFileURL(`${process.cwd()}/package.json`).href);
	} catch (error) {
		record(error);
		return failedGetPort(errors);
	}
	const hops = ["workflow", ["@workflow", "core"].join("/")];
	for (let i = 0;; i++) {
		try {
			const mod = req(spec);
			if (typeof mod?.getPort === "function") return mod.getPort;
			record(`${spec} has no getPort export`);
		} catch (error) {
			record(error);
		}
		let advanced = false;
		while (!advanced && i < hops.length) try {
			req = createRequire(req.resolve(hops[i]));
			advanced = true;
		} catch (error) {
			record(error);
			i++;
		}
		if (!advanced) return failedGetPort(errors);
	}
}
function failedGetPort(errors) {
	runtimeLogger.warn("Could not detect the port this server listens on, so webhook and workflow URLs fall back to port 3000. Set the PORT environment variable to the port your server listens on.", { errors });
	return async () => void 0;
}
// ../../node_modules/@workflow/core/dist/runtime/run-id-time.js
/**
* Run IDs are minted client-side in `start()` as `wrun_<ulid>` (via
* `World.createRunId()` when the world provides one, else a plain ULID; see
* `runtime/helpers.ts`). A ULID encodes its creation time in its first 48 bits,
* so the run's creation timestamp is recoverable from the run ID alone,
* without any server round-trip or run-snapshot load. This is the earliest
* replay-stable timestamp a delivery has (the run ID arrives in the queue
* payload), which lets the workflow VM be seeded and clock-initialized before
* `run_started`.
*/
const RUN_ID_PREFIX = "wrun_";
/**
* Extracts the run's creation timestamp (epoch milliseconds) from a `wrun_`
* run ID by decoding the embedded ULID time component.
*
* `@workflow/world-vercel`'s region-tagged run IDs mark an ID as carrying
* metadata by setting the most-significant bit of the ULID's 48-bit
* timestamp, which would otherwise skew the decoded time past the year 6400.
* The tag-bit handling is delegated to the scheme's own codec
* (`decode()` returns the ULID with the tag bit cleared), so if the tagged
* layout ever evolves (the scheme carries a 5-bit version field for exactly
* that), this anchor keeps tracking the codec instead of silently diverging.
* For untagged input `decode()` is a passthrough.
*
* Returns `undefined` when `runId` is not a decodable `wrun_<ulid>` (e.g. a
* legacy/non-ULID id, or a test fixture like `wrun_test`); callers fall back to
* an authoritative timestamp from the run snapshot (`createdAt`) in that case.
*/
function runIdCreatedAt(runId) {
	const ulidPart = runId.startsWith(RUN_ID_PREFIX) ? runId.slice(5) : runId;
	try {
		return decodeTime(decode(ulidPart).ulid);
	} catch {
		return;
	}
}
// ../../node_modules/@workflow/core/dist/seeded-nanoid.js
/**
* Deterministic generator for default hook tokens inside workflow code.
*
* The output, and the number of values drawn from `random`, are part of the
* replay contract. Every draw advances the run-seeded PRNG that also feeds
* `Math.random()` and correlation IDs in workflow code, so a different
* consumption pattern changes every ID minted after the first `createHook()`,
* and a run recorded on one version diverges when it is replayed on another.
*
* This reproduces `nanoid@5.1.6`'s `customRandom(urlAlphabet, 21, ...)`
* exactly, instead of depending on nanoid, whose `customRandom` changed how
* many bytes it requests in 5.1.16. Do not change it.
*/
const URL_ALPHABET = "useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict";
const ID_SIZE = 21;
const BYTES_PER_ID = 34;
function createSeededNanoid(random) {
	return () => {
		const bytes = new Uint8Array(BYTES_PER_ID).map(() => 256 * random());
		let id = "";
		for (let i = 33; id.length < ID_SIZE; i--) id += URL_ALPHABET[bytes[i] & 63];
		return id;
	};
}
// ../../node_modules/seedrandom/lib/alea.js
var require_alea = /* @__PURE__ */ __commonJSMin(((exports, module, this$7) => {
	(function(global, module, define) {
		function Alea(seed) {
			var me = this, mash = Mash();
			me.next = function() {
				var t = 2091639 * me.s0 + me.c * 23283064365386963e-26;
				me.s0 = me.s1;
				me.s1 = me.s2;
				return me.s2 = t - (me.c = t | 0);
			};
			me.c = 1;
			me.s0 = mash(" ");
			me.s1 = mash(" ");
			me.s2 = mash(" ");
			me.s0 -= mash(seed);
			if (me.s0 < 0) me.s0 += 1;
			me.s1 -= mash(seed);
			if (me.s1 < 0) me.s1 += 1;
			me.s2 -= mash(seed);
			if (me.s2 < 0) me.s2 += 1;
			mash = null;
		}
		function copy(f, t) {
			t.c = f.c;
			t.s0 = f.s0;
			t.s1 = f.s1;
			t.s2 = f.s2;
			return t;
		}
		function impl(seed, opts) {
			var xg = new Alea(seed), state = opts && opts.state, prng = xg.next;
			prng.int32 = function() {
				return xg.next() * 4294967296 | 0;
			};
			prng.double = function() {
				return prng() + (prng() * 2097152 | 0) * 11102230246251565e-32;
			};
			prng.quick = prng;
			if (state) {
				if (typeof state == "object") copy(state, xg);
				prng.state = function() {
					return copy(xg, {});
				};
			}
			return prng;
		}
		function Mash() {
			var n = 4022871197;
			var mash = function(data) {
				data = String(data);
				for (var i = 0; i < data.length; i++) {
					n += data.charCodeAt(i);
					var h = .02519603282416938 * n;
					n = h >>> 0;
					h -= n;
					h *= n;
					n = h >>> 0;
					h -= n;
					n += h * 4294967296;
				}
				return (n >>> 0) * 23283064365386963e-26;
			};
			return mash;
		}
		if (module && module.exports) module.exports = impl;
		else if (define && define.amd) define(function() {
			return impl;
		});
		else this.alea = impl;
	})(this$7, typeof module == "object" && module, typeof define == "function" && define);
}));
// ../../node_modules/seedrandom/lib/xor128.js
var require_xor128 = /* @__PURE__ */ __commonJSMin(((exports, module, this$6) => {
	(function(global, module, define) {
		function XorGen(seed) {
			var me = this, strseed = "";
			me.x = 0;
			me.y = 0;
			me.z = 0;
			me.w = 0;
			me.next = function() {
				var t = me.x ^ me.x << 11;
				me.x = me.y;
				me.y = me.z;
				me.z = me.w;
				return me.w ^= me.w >>> 19 ^ t ^ t >>> 8;
			};
			if (seed === (seed | 0)) me.x = seed;
			else strseed += seed;
			for (var k = 0; k < strseed.length + 64; k++) {
				me.x ^= strseed.charCodeAt(k) | 0;
				me.next();
			}
		}
		function copy(f, t) {
			t.x = f.x;
			t.y = f.y;
			t.z = f.z;
			t.w = f.w;
			return t;
		}
		function impl(seed, opts) {
			var xg = new XorGen(seed), state = opts && opts.state, prng = function() {
				return (xg.next() >>> 0) / 4294967296;
			};
			prng.double = function() {
				do
					var result = ((xg.next() >>> 11) + (xg.next() >>> 0) / 4294967296) / (1 << 21);
				while (result === 0);
				return result;
			};
			prng.int32 = xg.next;
			prng.quick = prng;
			if (state) {
				if (typeof state == "object") copy(state, xg);
				prng.state = function() {
					return copy(xg, {});
				};
			}
			return prng;
		}
		if (module && module.exports) module.exports = impl;
		else if (define && define.amd) define(function() {
			return impl;
		});
		else this.xor128 = impl;
	})(this$6, typeof module == "object" && module, typeof define == "function" && define);
}));
// ../../node_modules/seedrandom/lib/xorwow.js
var require_xorwow = /* @__PURE__ */ __commonJSMin(((exports, module, this$5) => {
	(function(global, module, define) {
		function XorGen(seed) {
			var me = this, strseed = "";
			me.next = function() {
				var t = me.x ^ me.x >>> 2;
				me.x = me.y;
				me.y = me.z;
				me.z = me.w;
				me.w = me.v;
				return (me.d = me.d + 362437 | 0) + (me.v = me.v ^ me.v << 4 ^ (t ^ t << 1)) | 0;
			};
			me.x = 0;
			me.y = 0;
			me.z = 0;
			me.w = 0;
			me.v = 0;
			if (seed === (seed | 0)) me.x = seed;
			else strseed += seed;
			for (var k = 0; k < strseed.length + 64; k++) {
				me.x ^= strseed.charCodeAt(k) | 0;
				if (k == strseed.length) me.d = me.x << 10 ^ me.x >>> 4;
				me.next();
			}
		}
		function copy(f, t) {
			t.x = f.x;
			t.y = f.y;
			t.z = f.z;
			t.w = f.w;
			t.v = f.v;
			t.d = f.d;
			return t;
		}
		function impl(seed, opts) {
			var xg = new XorGen(seed), state = opts && opts.state, prng = function() {
				return (xg.next() >>> 0) / 4294967296;
			};
			prng.double = function() {
				do
					var result = ((xg.next() >>> 11) + (xg.next() >>> 0) / 4294967296) / (1 << 21);
				while (result === 0);
				return result;
			};
			prng.int32 = xg.next;
			prng.quick = prng;
			if (state) {
				if (typeof state == "object") copy(state, xg);
				prng.state = function() {
					return copy(xg, {});
				};
			}
			return prng;
		}
		if (module && module.exports) module.exports = impl;
		else if (define && define.amd) define(function() {
			return impl;
		});
		else this.xorwow = impl;
	})(this$5, typeof module == "object" && module, typeof define == "function" && define);
}));
// ../../node_modules/seedrandom/lib/xorshift7.js
var require_xorshift7 = /* @__PURE__ */ __commonJSMin(((exports, module, this$4) => {
	(function(global, module, define) {
		function XorGen(seed) {
			var me = this;
			me.next = function() {
				var X = me.x, i = me.i, t = X[i], v;
				t ^= t >>> 7;
				v = t ^ t << 24;
				t = X[i + 1 & 7];
				v ^= t ^ t >>> 10;
				t = X[i + 3 & 7];
				v ^= t ^ t >>> 3;
				t = X[i + 4 & 7];
				v ^= t ^ t << 7;
				t = X[i + 7 & 7];
				t = t ^ t << 13;
				v ^= t ^ t << 9;
				X[i] = v;
				me.i = i + 1 & 7;
				return v;
			};
			function init(me, seed) {
				var j, X = [];
				if (seed === (seed | 0)) X[0] = seed;
				else {
					seed = "" + seed;
					for (j = 0; j < seed.length; ++j) X[j & 7] = X[j & 7] << 15 ^ seed.charCodeAt(j) + X[j + 1 & 7] << 13;
				}
				while (X.length < 8) X.push(0);
				for (j = 0; j < 8 && X[j] === 0; ++j);
				if (j == 8) X[7] = -1;
				else X[j];
				me.x = X;
				me.i = 0;
				for (j = 256; j > 0; --j) me.next();
			}
			init(me, seed);
		}
		function copy(f, t) {
			t.x = f.x.slice();
			t.i = f.i;
			return t;
		}
		function impl(seed, opts) {
			if (seed == null) seed = +/* @__PURE__ */ new Date();
			var xg = new XorGen(seed), state = opts && opts.state, prng = function() {
				return (xg.next() >>> 0) / 4294967296;
			};
			prng.double = function() {
				do
					var result = ((xg.next() >>> 11) + (xg.next() >>> 0) / 4294967296) / (1 << 21);
				while (result === 0);
				return result;
			};
			prng.int32 = xg.next;
			prng.quick = prng;
			if (state) {
				if (state.x) copy(state, xg);
				prng.state = function() {
					return copy(xg, {});
				};
			}
			return prng;
		}
		if (module && module.exports) module.exports = impl;
		else if (define && define.amd) define(function() {
			return impl;
		});
		else this.xorshift7 = impl;
	})(this$4, typeof module == "object" && module, typeof define == "function" && define);
}));
// ../../node_modules/seedrandom/lib/xor4096.js
var require_xor4096 = /* @__PURE__ */ __commonJSMin(((exports, module, this$3) => {
	(function(global, module, define) {
		function XorGen(seed) {
			var me = this;
			me.next = function() {
				var w = me.w, X = me.X, i = me.i, t, v;
				me.w = w = w + 1640531527 | 0;
				v = X[i + 34 & 127];
				t = X[i = i + 1 & 127];
				v ^= v << 13;
				t ^= t << 17;
				v ^= v >>> 15;
				t ^= t >>> 12;
				v = X[i] = v ^ t;
				me.i = i;
				return v + (w ^ w >>> 16) | 0;
			};
			function init(me, seed) {
				var t, v, i, j, w, X = [], limit = 128;
				if (seed === (seed | 0)) {
					v = seed;
					seed = null;
				} else {
					seed = seed + "\0";
					v = 0;
					limit = Math.max(limit, seed.length);
				}
				for (i = 0, j = -32; j < limit; ++j) {
					if (seed) v ^= seed.charCodeAt((j + 32) % seed.length);
					if (j === 0) w = v;
					v ^= v << 10;
					v ^= v >>> 15;
					v ^= v << 4;
					v ^= v >>> 13;
					if (j >= 0) {
						w = w + 1640531527 | 0;
						t = X[j & 127] ^= v + w;
						i = 0 == t ? i + 1 : 0;
					}
				}
				if (i >= 128) X[(seed && seed.length || 0) & 127] = -1;
				i = 127;
				for (j = 512; j > 0; --j) {
					v = X[i + 34 & 127];
					t = X[i = i + 1 & 127];
					v ^= v << 13;
					t ^= t << 17;
					v ^= v >>> 15;
					t ^= t >>> 12;
					X[i] = v ^ t;
				}
				me.w = w;
				me.X = X;
				me.i = i;
			}
			init(me, seed);
		}
		function copy(f, t) {
			t.i = f.i;
			t.w = f.w;
			t.X = f.X.slice();
			return t;
		}
		function impl(seed, opts) {
			if (seed == null) seed = +/* @__PURE__ */ new Date();
			var xg = new XorGen(seed), state = opts && opts.state, prng = function() {
				return (xg.next() >>> 0) / 4294967296;
			};
			prng.double = function() {
				do
					var result = ((xg.next() >>> 11) + (xg.next() >>> 0) / 4294967296) / (1 << 21);
				while (result === 0);
				return result;
			};
			prng.int32 = xg.next;
			prng.quick = prng;
			if (state) {
				if (state.X) copy(state, xg);
				prng.state = function() {
					return copy(xg, {});
				};
			}
			return prng;
		}
		if (module && module.exports) module.exports = impl;
		else if (define && define.amd) define(function() {
			return impl;
		});
		else this.xor4096 = impl;
	})(this$3, typeof module == "object" && module, typeof define == "function" && define);
}));
// ../../node_modules/seedrandom/lib/tychei.js
var require_tychei = /* @__PURE__ */ __commonJSMin(((exports, module, this$2) => {
	(function(global, module, define) {
		function XorGen(seed) {
			var me = this, strseed = "";
			me.next = function() {
				var b = me.b, c = me.c, d = me.d, a = me.a;
				b = b << 25 ^ b >>> 7 ^ c;
				c = c - d | 0;
				d = d << 24 ^ d >>> 8 ^ a;
				a = a - b | 0;
				me.b = b = b << 20 ^ b >>> 12 ^ c;
				me.c = c = c - d | 0;
				me.d = d << 16 ^ c >>> 16 ^ a;
				return me.a = a - b | 0;
			};
			me.a = 0;
			me.b = 0;
			me.c = -1640531527;
			me.d = 1367130551;
			if (seed === Math.floor(seed)) {
				me.a = seed / 4294967296 | 0;
				me.b = seed | 0;
			} else strseed += seed;
			for (var k = 0; k < strseed.length + 20; k++) {
				me.b ^= strseed.charCodeAt(k) | 0;
				me.next();
			}
		}
		function copy(f, t) {
			t.a = f.a;
			t.b = f.b;
			t.c = f.c;
			t.d = f.d;
			return t;
		}
		function impl(seed, opts) {
			var xg = new XorGen(seed), state = opts && opts.state, prng = function() {
				return (xg.next() >>> 0) / 4294967296;
			};
			prng.double = function() {
				do
					var result = ((xg.next() >>> 11) + (xg.next() >>> 0) / 4294967296) / (1 << 21);
				while (result === 0);
				return result;
			};
			prng.int32 = xg.next;
			prng.quick = prng;
			if (state) {
				if (typeof state == "object") copy(state, xg);
				prng.state = function() {
					return copy(xg, {});
				};
			}
			return prng;
		}
		if (module && module.exports) module.exports = impl;
		else if (define && define.amd) define(function() {
			return impl;
		});
		else this.tychei = impl;
	})(this$2, typeof module == "object" && module, typeof define == "function" && define);
}));
// ../../node_modules/seedrandom/seedrandom.js
var require_seedrandom$1 = /* @__PURE__ */ __commonJSMin(((exports, module, this$1) => {
	(function(global, pool, math) {
		var width = 256, chunks = 6, digits = 52, rngname = "random", startdenom = math.pow(width, chunks), significance = math.pow(2, digits), overflow = significance * 2, mask = width - 1, nodecrypto;
		function seedrandom(seed, options, callback) {
			var key = [];
			options = options == true ? { entropy: true } : options || {};
			var shortseed = mixkey(flatten(options.entropy ? [seed, tostring(pool)] : seed == null ? autoseed() : seed, 3), key);
			var arc4 = new ARC4(key);
			var prng = function() {
				var n = arc4.g(chunks), d = startdenom, x = 0;
				while (n < significance) {
					n = (n + x) * width;
					d *= width;
					x = arc4.g(1);
				}
				while (n >= overflow) {
					n /= 2;
					d /= 2;
					x >>>= 1;
				}
				return (n + x) / d;
			};
			prng.int32 = function() {
				return arc4.g(4) | 0;
			};
			prng.quick = function() {
				return arc4.g(4) / 4294967296;
			};
			prng.double = prng;
			mixkey(tostring(arc4.S), pool);
			return (options.pass || callback || function(prng, seed, is_math_call, state) {
				if (state) {
					if (state.S) copy(state, arc4);
					prng.state = function() {
						return copy(arc4, {});
					};
				}
				if (is_math_call) {
					math[rngname] = prng;
					return seed;
				} else return prng;
			})(prng, shortseed, "global" in options ? options.global : this == math, options.state);
		}
		function ARC4(key) {
			var t, keylen = key.length, me = this, i = 0, j = me.i = me.j = 0, s = me.S = [];
			if (!keylen) key = [keylen++];
			while (i < width) s[i] = i++;
			for (i = 0; i < width; i++) {
				s[i] = s[j = mask & j + key[i % keylen] + (t = s[i])];
				s[j] = t;
			}
			(me.g = function(count) {
				var t, r = 0, i = me.i, j = me.j, s = me.S;
				while (count--) {
					t = s[i = mask & i + 1];
					r = r * width + s[mask & (s[i] = s[j = mask & j + t]) + (s[j] = t)];
				}
				me.i = i;
				me.j = j;
				return r;
			})(width);
		}
		function copy(f, t) {
			t.i = f.i;
			t.j = f.j;
			t.S = f.S.slice();
			return t;
		}
		function flatten(obj, depth) {
			var result = [], typ = typeof obj, prop;
			if (depth && typ == "object") for (prop in obj) try {
				result.push(flatten(obj[prop], depth - 1));
			} catch (e) {}
			return result.length ? result : typ == "string" ? obj : obj + "\0";
		}
		function mixkey(seed, key) {
			var stringseed = seed + "", smear, j = 0;
			while (j < stringseed.length) key[mask & j] = mask & (smear ^= key[mask & j] * 19) + stringseed.charCodeAt(j++);
			return tostring(key);
		}
		function autoseed() {
			try {
				var out;
				if (nodecrypto && (out = nodecrypto.randomBytes)) out = out(width);
				else {
					out = new Uint8Array(width);
					(global.crypto || global.msCrypto).getRandomValues(out);
				}
				return tostring(out);
			} catch (e) {
				var browser = global.navigator, plugins = browser && browser.plugins;
				return [
					+/* @__PURE__ */ new Date(),
					global,
					plugins,
					global.screen,
					tostring(pool)
				];
			}
		}
		function tostring(a) {
			return String.fromCharCode.apply(0, a);
		}
		mixkey(math.random(), pool);
		if (typeof module == "object" && module.exports) {
			module.exports = seedrandom;
			try {
				nodecrypto = __require("crypto");
			} catch (ex) {}
		} else if (typeof define == "function" && define.amd) define(function() {
			return seedrandom;
		});
		else math["seed" + rngname] = seedrandom;
	})(typeof self !== "undefined" ? self : this$1, [], Math);
}));
// ../../node_modules/seedrandom/index.js
var require_seedrandom = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var alea = require_alea();
	var xor128 = require_xor128();
	var xorwow = require_xorwow();
	var xorshift7 = require_xorshift7();
	var xor4096 = require_xor4096();
	var tychei = require_tychei();
	var sr = require_seedrandom$1();
	sr.alea = alea;
	sr.xor128 = xor128;
	sr.xorwow = xorwow;
	sr.xorshift7 = xorshift7;
	sr.xor4096 = xor4096;
	sr.tychei = tychei;
	module.exports = sr;
}));
// ../../node_modules/@workflow/core/dist/runtime/event-limit-warning.js
/**
* Fractions of the per-run event ceiling at which a run logs a warning
* recommending the QuickJS VM with snapshotting, before it is failed with
* `MAX_EVENTS_EXCEEDED`. Ascending.
*/
const EVENT_LIMIT_WARNING_FRACTIONS = [
	.5,
	.8,
	.95
];
/**
* Cap on remembered (run, milestone) keys so a long-lived process doesn't
* grow without bound. Losing old entries only risks a repeated warning.
*/
const MAX_WARNED_KEYS = 1e4;
const warnedKeys = globalSingleton("@workflow/core//eventLimitWarnings", 1, () => /* @__PURE__ */ new Set());
/**
* The highest milestone in {@link EVENT_LIMIT_WARNING_FRACTIONS} that
* `eventCount` has reached for `limit`, or `undefined` when below the first
* one (or the run has no effective ceiling).
*/
function getEventLimitMilestone(eventCount, limit) {
	if (limit === void 0 || limit <= 0 || limit >= Number.MAX_SAFE_INTEGER) return;
	let reached;
	for (const fraction of EVENT_LIMIT_WARNING_FRACTIONS) if (eventCount >= Math.ceil(limit * fraction)) reached = fraction;
	return reached;
}
/**
* Log a warning when a run's event log crosses a milestone of the per-run
* event ceiling, recommending the QuickJS VM with snapshotting. Logged once
* per (run, milestone) per process: every invocation replays the full log,
* so without dedupe a run past a milestone would warn on every step.
*
* `isQuickJS` tailors the hint for QuickJS runs that still have a ceiling
* (snapshotting disabled, or the run's `executionContext` doesn't record
* the QuickJS snapshot policy).
*/
function maybeWarnApproachingEventLimit(args) {
	const { runId, workflowName, eventCount, limit, isQuickJS } = args;
	const milestone = getEventLimitMilestone(eventCount, limit);
	if (milestone === void 0) return;
	const key = `${runId}:${milestone}`;
	if (warnedKeys.has(key)) return;
	if (warnedKeys.size >= MAX_WARNED_KEYS) warnedKeys.clear();
	warnedKeys.add(key);
	const hint = isQuickJS ? "This QuickJS run is still subject to the limit because it was not started with a positive snapshot threshold (WORKFLOW_SNAPSHOT_THRESHOLD=0, or WORKFLOW_VM=quickjs was not set where the run was started). Runs started with WORKFLOW_VM=quickjs and snapshotting enabled are exempt." : "Run long-running workflows on the QuickJS VM with snapshotting by setting WORKFLOW_VM=quickjs in the environment that starts runs. Snapshotted QuickJS runs resume without replaying the full event log and are exempt from the default per-run event limit. Runs keep the VM they started with.";
	runtimeLogger.forRun(runId, workflowName).warn(`Workflow run is approaching the per-run event limit (${eventCount} of ${limit} events, ${Math.round(milestone * 100)}%). The run will fail with MAX_EVENTS_EXCEEDED when it reaches the limit. ${hint}`, {
		eventCount,
		maxEvents: limit,
		milestone,
		docs: "https://workflow-sdk.dev/err/max-events-exceeded"
	});
}
// ../../node_modules/@workflow/core/dist/runtime/step-latency.js
/**
* Event types that disqualify TTFS when present in the event log at the time
* the run's first step batch is scheduled:
*
* - Any step event means this is not the run's first step execution.
* - `hook_received` / `wait_created` / `wait_completed` mean the run's path to
*   the first step depended on user-driven timing (a webhook arriving, a
*   sleep elapsing), so the measurement would not reflect runtime overhead.
*
* Deliberately absent, with their cost subtracted instead:
*
* - `hook_created`: a fire-and-forget `createHook()` before the first step
*   commits in the same invocation, whose measured duration is subtracted via
*   {@link StepLatencyTracking.preStepBlockingMs}.
* - `attr_set` (workflow-body `setAttributes`): resolves through
*   an extra replay before steps run. Subtracted by ending the measurement at
*   the first attr write's timestamp instead; see
*   {@link StepLatencyTracking.preStepAttrStartMs}.
*/
const TTFS_DISQUALIFYING_EVENT_TYPES = /* @__PURE__ */ new Set([
	"step_created",
	"step_started",
	"step_completed",
	"step_failed",
	"step_retrying",
	"hook_received",
	"wait_created",
	"wait_completed"
]);
/**
* Decide, from the orchestrator's view of the event log, whether the inline
* step batch about to execute qualifies for TTFS and/or STSO measurement.
* Returns undefined when neither applies. Called once per batch; the result
* is passed to the batch's first step only, so a parallel first batch emits a
* single sample rather than one per sibling.
*/
function computeStepLatencyTracking(params) {
	const { events } = params;
	let ttfsEligible = params.invocationStartedClean && params.runCreatedAtMs !== void 0 && !params.suspensionHasWaits;
	let preStepAttrStartMs;
	if (ttfsEligible) for (const event of events) {
		if (TTFS_DISQUALIFYING_EVENT_TYPES.has(event.eventType)) {
			ttfsEligible = false;
			break;
		}
		if (event.eventType === "attr_set") {
			const attrStartMs = +(event.occurredAt ?? event.createdAt);
			preStepAttrStartMs = preStepAttrStartMs === void 0 ? attrStartMs : Math.min(preStepAttrStartMs, attrStartMs);
		}
	}
	let prevStepEndMs;
	let stepCount;
	let eventCount;
	const lastEvent = events[events.length - 1];
	if (!params.suspensionHasWaits && !params.suspensionCreatedHooks && lastEvent && (lastEvent.eventType === "step_completed" || lastEvent.eventType === "step_failed")) {
		prevStepEndMs = +(lastEvent.occurredAt ?? lastEvent.createdAt);
		const terminalStepIds = /* @__PURE__ */ new Set();
		for (const event of events) if ((event.eventType === "step_completed" || event.eventType === "step_failed") && event.correlationId !== void 0) terminalStepIds.add(event.correlationId);
		stepCount = terminalStepIds.size;
		eventCount = events.length;
	}
	const rsfsEligible = ttfsEligible && params.runStartedReceivedAtMs !== void 0;
	if (!ttfsEligible && prevStepEndMs === void 0) return;
	return {
		...ttfsEligible ? {
			ttfsAnchorMs: params.runCreatedAtMs,
			preStepBlockingMs: preStepAttrStartMs !== void 0 ? params.preStepBlockingBeforeAttrMs ?? 0 : params.preStepBlockingMs,
			...preStepAttrStartMs !== void 0 ? { preStepAttrStartMs } : {}
		} : {},
		...rsfsEligible ? { rsfsAnchorMs: params.runStartedReceivedAtMs } : {},
		...prevStepEndMs !== void 0 ? {
			prevStepEndMs,
			stepCount,
			eventCount
		} : {},
		replayMs: params.replayMs,
		turbo: params.turbo,
		retained: params.retained
	};
}
/**
* Compute the latency telemetry to attach to the step's terminal event.
* Called by `executeStep` with the wall-clock timestamp taken immediately
* before user step code runs. Returns undefined when there is nothing to
* report (no tracking, or a retry attempt; retries measure neither TTFS nor
* STSO).
*/
function computeStepLatencyEventData(params) {
	const { tracking } = params;
	if (!tracking || params.attempt !== 1) return;
	const ttfsEndMs = tracking.preStepAttrStartMs ?? params.stepCodeStartedAtMs;
	const rawTtfs = tracking.ttfsAnchorMs !== void 0 ? ttfsEndMs - tracking.ttfsAnchorMs - (tracking.preStepBlockingMs ?? 0) : void 0;
	const ttfs = rawTtfs !== void 0 && rawTtfs >= -6e4 ? Math.max(0, rawTtfs) : void 0;
	const rawStso = tracking.prevStepEndMs !== void 0 ? params.stepCodeStartedAtMs - tracking.prevStepEndMs : void 0;
	const stso = rawStso !== void 0 && rawStso >= -6e4 ? Math.max(0, rawStso) : void 0;
	const rsfs = tracking.rsfsAnchorMs !== void 0 && params.stepStartPostSentAtMs !== void 0 ? Math.max(0, params.stepStartPostSentAtMs - tracking.rsfsAnchorMs) : void 0;
	const finalSchedulingReplay = tracking.replayMs !== void 0 ? Math.max(0, tracking.replayMs) : void 0;
	if (ttfs === void 0 && stso === void 0) return;
	const optimizations = [];
	if (tracking.turbo) optimizations.push("turbo");
	if (params.lazyStepStart) optimizations.push("lazyStepStart");
	if (params.optimisticStart) optimizations.push("optimisticStart");
	if (params.preclaimedStart) optimizations.push("preclaimedStart");
	if (tracking.retained) optimizations.push("retained");
	return {
		...ttfs !== void 0 ? { ttfs } : {},
		...stso !== void 0 ? { stso } : {},
		...stso !== void 0 && tracking.stepCount !== void 0 ? { stepCount: tracking.stepCount } : {},
		...stso !== void 0 && tracking.eventCount !== void 0 ? { eventCount: tracking.eventCount } : {},
		...rsfs !== void 0 ? { rsfs } : {},
		...finalSchedulingReplay !== void 0 ? { finalSchedulingReplay } : {},
		optimizations
	};
}
/** Effective max continuation delay. Override: `WORKFLOW_WAIT_CONTINUATION_MAX_DELAY_SECONDS`. */
const getWaitContinuationMaxDelaySeconds = () => envNumber("WORKFLOW_WAIT_CONTINUATION_MAX_DELAY_SECONDS", 82800, {
	integer: true,
	min: 1
});
/** Effective near-elapsed threshold. Override: `WORKFLOW_NEAR_ELAPSED_WAIT_THRESHOLD_SECONDS`. */
const getNearElapsedWaitThresholdSeconds = () => envNumber("WORKFLOW_NEAR_ELAPSED_WAIT_THRESHOLD_SECONDS", 2);
/**
* Seconds within which a suspending spec 9 delivery that may hold a
* coalesced timer sends a timer for an open wait whatever chain it is in:
* the larger of {@link NEAR_DUE_WAIT_WINDOW_SECONDS} and the near-elapsed
* threshold.
*
* A wait's last timer is due with the wait on the sender's clock, rounded up
* to a whole second, so a host whose clock runs behind the queue's can
* receive it before the wait is due. Coalesced into a delivery that does not
* own the wait's chain, that timer is never delivered on its own, and the
* delivery finds nothing due and arms nothing: the wait would never
* complete. So every delivery that may hold a coalesced message (any but its
* message's first: a coalesced re-run counts above 1) covers every wait this
* close. Its re-arms carry `nearDueTimerIdempotencyKey` (in
* `spec9/wait-timer.ts`), so the re-arms of one wait within a second are one
* message, and a process sends each key once.
*/
const getNearDueWaitWindowSeconds = () => Math.max(getNearElapsedWaitThresholdSeconds(), 5);
/**
* Computes the queue delay and idempotency key for a wait-continuation
* message. `timeoutSeconds` is the time until the wait's `resumeAt`
* (floored at 1s by the suspension handler); `waitCorrelationId`
* identifies the wait so repeated suspension passes dedupe.
*
* `attempt` is the number of continuations already spent on this wait, taken
* from the incoming message when this invocation IS one of them (see
* {@link WorkflowInvokePayload.waitContinuation}). It only ever moves when a
* continuation arrived before its wait elapsed, which is exactly when the
* previous key is spent and re-using it would drop the message. Attempt 0
* keys identically to the scheme before attempts existed, so the ordinary
* path — arm once, deliver once, complete — is byte-for-byte unchanged.
*/
function getWaitContinuationDispatch(timeoutSeconds, waitCorrelationId, now = Date.now(), attempt = 0) {
	const dispatch = waitContinuationDispatchForAttemptZero(timeoutSeconds, waitCorrelationId, now);
	if (attempt <= 0) return dispatch;
	return {
		delaySeconds: dispatch.delaySeconds,
		idempotencyKey: `${dispatch.idempotencyKey}:a${attempt}`
	};
}
function waitContinuationDispatchForAttemptZero(timeoutSeconds, waitCorrelationId, now) {
	const maxDelaySeconds = getWaitContinuationMaxDelaySeconds();
	if (timeoutSeconds <= Math.min(getNearElapsedWaitThresholdSeconds(), maxDelaySeconds)) return {
		delaySeconds: timeoutSeconds,
		idempotencyKey: `${waitCorrelationId}:${Math.floor(now / 1e3)}`
	};
	const hop = Math.ceil(timeoutSeconds / maxDelaySeconds);
	return {
		delaySeconds: Math.min(timeoutSeconds, maxDelaySeconds),
		idempotencyKey: hop === 1 ? waitCorrelationId : `${waitCorrelationId}:hop-${hop}`
	};
}
function getStepStreamDrainTimeoutMs() {
	return envNumber("WORKFLOW_STEP_STREAM_DRAIN_TIMEOUT_MS", 3e4, {
		integer: true,
		min: 1
	});
}
function isClientDisconnectError(error) {
	const name = error?.name;
	return name === "AbortError" || name === "ResponseAborted";
}
async function settleReleasedStepStreams(states) {
	if (states.length === 0) return;
	const timeoutMs = getStepStreamDrainTimeoutMs();
	let timeout;
	try {
		await Promise.race([Promise.all(states.map((state) => (state.settleReleasedWrites?.() ?? Promise.resolve(false)).catch((error) => {
			if (!isClientDisconnectError(error)) throw error;
			return false;
		}))), new Promise((_, reject) => {
			timeout = setTimeout(() => reject(new WorkflowRuntimeError(`Timed out draining step stream writes after ${timeoutMs}ms`)), timeoutMs);
		})]);
	} catch (error) {
		if (!isClientDisconnectError(error)) throw error;
	} finally {
		if (timeout !== void 0) clearTimeout(timeout);
	}
}
/**
* Structural discriminator on the placeholder's top level. The
* `{ args, closureVars, thisVal }` triple is built by the SDK (user code
* never controls its top-level keys), so this flag cannot false-positive on
* a legitimate input, unlike the display marker inside `args`.
*/
const UNSERIALIZABLE_FLAG = "__workflowUnserializableStepInput";
/**
* The placeholder value serialized into the failed step's `step_created`
* input. Matches the `{ args, closureVars, thisVal }` triple
* `dehydrateStepArguments` / the QuickJS bootstrap produce for real steps,
* so every consumer hydrates it uniformly, plus the structural flag the
* step executor checks before running user code (see
* {@link isUnserializableStepInputPlaceholder}).
*/
function unserializableStepInputPlaceholder() {
	return {
		args: ["[input unavailable: step argument serialization failed]"],
		closureVars: [],
		thisVal: void 0,
		[UNSERIALIZABLE_FLAG]: true
	};
}
/**
* Whether a hydrated step input is the finalization placeholder.
*
* Finalization writes `step_created` (placeholder) and `step_failed` as two
* separate durable writes; a crash or transient failure between them leaves
* a pending step whose stored input is the placeholder. Redelivery then
* dispatches that step through normal crash recovery: the executor calls
* this before running user code and completes the intended failure (a fatal
* SerializationError → `step_failed`) instead of silently invoking the step
* body with placeholder arguments.
*/
function isUnserializableStepInputPlaceholder(hydratedInput) {
	return typeof hydratedInput === "object" && hydratedInput !== null && hydratedInput[UNSERIALIZABLE_FLAG] === true;
}
// ../../node_modules/@workflow/core/dist/runtime/step-single-flight.js
/**
* In-process single-flight for step body execution, keyed by
* `runId:correlationId`: two executions of one step in one process are two
* deliveries racing for its body. The loser awaits the winner's settlement
* (success or failure) and then returns what its caller chose for a loser,
* without running the body. Each orchestrator wraps this with its own loser
* outcome; see `spec8/step-single-flight.ts` and `spec9/step-single-flight.ts`.
*
* The loser must not return early (before the winner settles): its caller
* would act on its message while the winner's outcome is still unknown.
* Cross-instance duplicates (two processes racing one step) are not covered.
*/
const singleFlight = globalSingleton("@workflow/core//stepSingleFlight", 1, () => ({ inFlight: /* @__PURE__ */ new Map() }));
/**
* Run `execute` unless an execution for the same run + step correlation ID is
* already in flight in this process; a loser gets `loserResult()` once the
* winner settled, unless `rerunAfter(winner)` says the winner ran nothing, in
* which case the loser re-enters and tries the step itself.
*/
async function runSingleFlight(runId, correlationId, execute, loserResult, logLevel = "warn", rerunAfter) {
	const key = `${runId}:${correlationId}`;
	const existing = singleFlight.inFlight.get(key);
	if (existing) {
		runtimeLogger[logLevel]("Step execution already in flight in this process; awaiting its settlement instead of executing again", {
			workflowRunId: runId,
			stepId: correlationId
		});
		let winner;
		try {
			winner = { settled: await existing };
		} catch {}
		if (winner && rerunAfter?.(winner.settled)) return runSingleFlight(runId, correlationId, execute, loserResult, logLevel, rerunAfter);
		return loserResult();
	}
	const promise = execute();
	singleFlight.inFlight.set(key, promise);
	try {
		return await promise;
	} finally {
		singleFlight.inFlight.delete(key);
	}
}
export { COMPUTE_INSTANCE_ID, ReplayBudget, computeResumeTtrAttributes, computeStepLatencyEventData, computeStepLatencyTracking, createSeededNanoid, describeError, dispatchRunCompletedHooks, dispatchRunFailedHooks, dynamicWorkflowName, formatErrorCauseChain, getErrorName, getErrorStack, getNearDueWaitWindowSeconds, getPortLazy, getRun, getSnapshotThresholdForHandler, getWaitContinuationDispatch, getWaitContinuationMaxDelaySeconds, handleReplayBudgetExhausted, isClientDisconnectError, isSnapshotThresholdConfigured, isUnencryptedSnapshottingAllowed, isUnserializableStepInputPlaceholder, maybeWarnApproachingEventLimit, normalizeUnknownError, promoteAbortErrorToFatal, readDynamicWorkflowMetadata, remapErrorStack, require_seedrandom, resumeTimingForMessage, resumeTrackingFromMessage, runIdCreatedAt, runSingleFlight, setErrorStack, settleReleasedStepStreams, start, stripInlineSourceMap, unserializableStepInputPlaceholder, useQuickJSVm };
