import { createRequire as __wkfCreateRequire } from "node:module";
if (typeof require === "undefined") globalThis.require = __wkfCreateRequire(import.meta.url);
import { FatalError } from "./@ai-sdk/workflow+[2...].mjs";
import { code, dim, docs, frame } from "./@ai-sdk/workflow+[3...].mjs";
import { AttributeValidationError, validateAttributeChanges, validateAttributeEventDataSize } from "./ulid+workflow__world+zod.mjs";
// ../../node_modules/@workflow/core/dist/capture-stack.js
/**
* V8-only (Node, Bun, Chrome, Deno). Rewrites `err.stack` so the top frame is
* the caller of `stackStartFn` instead of the framework function that threw.
* Without this, terminal overlays (Next.js, Turbopack, VS Code) render the
* code frame at our `throw` site inside `@workflow/core`, which is useless
* to the user.
*
* No-op on engines that don't expose `Error.captureStackTrace`: the stack
* degrades gracefully to the default behavior.
*
* Kept in its own tiny module so callers that can't participate in the
* `context-errors.ts` ↔ `workflow/get-workflow-metadata.ts` import cycle can
* still pull in the helper without pulling in the full error classes.
*/
function redirectStackToCaller(err, stackStartFn) {
	const capture = Error.captureStackTrace;
	capture?.(err, stackStartFn);
}
// ../../node_modules/@workflow/core/dist/context-violation-error.js
const INSPECT_CUSTOM = Symbol.for("nodejs.util.inspect.custom");
function renderSegmentPlain(s) {
	if ("code" in s) return `\`${s.code}\``;
	if ("dim" in s) return s.dim;
	return s.text;
}
function renderSegmentPretty(s) {
	if ("code" in s) return code(s.code);
	if ("dim" in s) return dim(s.dim);
	return s.text;
}
function renderDetailPlain(d) {
	if (d.type === "docs") return `docs: ${d.url}`;
	return d.segments.map(renderSegmentPlain).join("");
}
function renderDetailPretty(d) {
	if (d.type === "docs") return docs(d.url);
	return d.segments.map(renderSegmentPretty).join("");
}
function renderPlain(c) {
	const lines = [c.title.map(renderSegmentPlain).join("")];
	c.details.forEach((detail, index) => {
		const isLast = index === c.details.length - 1;
		const first = isLast ? "╰▶ " : "├▶ ";
		const cont = isLast ? "   " : "│  ";
		renderDetailPlain(detail).split("\n").forEach((line, i) => {
			lines.push(`${i === 0 ? first : cont}${line}`);
		});
	});
	return lines.join("\n");
}
function renderPretty(c) {
	const title = c.title.map(renderSegmentPretty).join("");
	return frame(title, c.details.map(renderDetailPretty));
}
/**
* Base class for structured context-violation errors.
*
* Design notes:
*
* - `.message` is **plain text** (no ANSI escape bytes). Structured logs,
*   log drains, CBOR-serialized event data, and anything else that reads
*   `err.message` / `err.stack` as a string gets clean output: no mojibake
*   in JSON, no `\x1B[...m` noise in Vercel logs.
*
* - The ANSI-framed version is rendered **lazily** via `toString()` and
*   `[util.inspect.custom]`. When the error is thrown and Node prints it
*   via `util.inspect`, the user sees the colored, framed box. When it's
*   attached to a structured log field, the consumer sees plain text.
*
* - `fatal = true` marks these as non-retryable. Calling `createHook()`
*   from a step function will never succeed no matter how many retries.
*   Burning attempts produces duplicated log output. The runtime's
*   `FatalError.is(err)` gate recognizes any error with `fatal: true`.
*/
var ContextViolationError = class extends Error {
	/** Non-retryable, see class doc. */
	fatal = true;
	#content;
	constructor(content) {
		super(renderPlain(content));
		this.#content = content;
	}
	/**
	* `console.log(err)` and most Node internals route through `util.inspect`,
	* which respects this symbol. Returning a custom string here means the
	* thrown error prints as a pretty frame in the terminal while `.message`
	* and `.stack` stay plain.
	*/
	[INSPECT_CUSTOM]() {
		const pretty = renderPretty(this.#content);
		const messageLineCount = this.message.split("\n").length;
		const tail = (this.stack ?? "").split("\n").slice(messageLineCount).join("\n");
		return tail ? `${this.name}: ${pretty}\n${tail}` : `${this.name}: ${pretty}`;
	}
	toString() {
		return `${this.name}: ${renderPretty(this.#content)}`;
	}
};
/**
* Thrown when an API that must run inside a workflow function is called
* from outside a workflow context (e.g. from a step function or from
* regular application code).
*/
var NotInWorkflowContextError = class extends ContextViolationError {
	name = "NotInWorkflowContextError";
	constructor(functionName, docsUrl) {
		super({
			title: [{ code: functionName }, { text: " can only be called inside a workflow function" }],
			details: [{
				type: "docs",
				url: docsUrl
			}]
		});
	}
};
/**
* Thrown when an API that must run inside a step function is called from
* outside a step context.
*/
var NotInStepContextError = class extends ContextViolationError {
	name = "NotInStepContextError";
	constructor(functionName, docsUrl) {
		super({
			title: [{ code: functionName }, { text: " can only be called inside a step function" }],
			details: [{
				type: "docs",
				url: docsUrl
			}]
		});
	}
};
/**
* Thrown when an API that must run inside either a workflow or step function
* is called from regular application code.
*/
var NotInWorkflowOrStepContextError = class extends ContextViolationError {
	name = "NotInWorkflowOrStepContextError";
	constructor(functionName, docsUrl) {
		super({
			title: [{ code: functionName }, { text: " can only be called inside a workflow or step function" }],
			details: [{
				type: "docs",
				url: docsUrl
			}]
		});
	}
};
// ../../node_modules/@workflow/core/dist/workflow/get-workflow-metadata.js
const WORKFLOW_CONTEXT_SYMBOL = /* @__PURE__ */ Symbol.for("WORKFLOW_CONTEXT");
// ../../node_modules/@workflow/core/dist/context-errors.js
/**
* Thrown when an API that MUST NOT run inside a workflow function is called
* from one (e.g. `resumeHook()`, which would cause determinism issues).
* The message names the specific workflow that made the offending call.
*/
var UnavailableInWorkflowContextError = class extends ContextViolationError {
	name = "UnavailableInWorkflowContextError";
	constructor(functionName, docsUrl) {
		const workflowName = globalThis[WORKFLOW_CONTEXT_SYMBOL]?.workflowName;
		const nameSegs = (() => {
			if (!workflowName) return null;
			const m = workflowName.match(/^(workflow\/|step\/)(.*)$/);
			if (m) return [{ dim: m[1] }, { text: m[2] }];
			return [{ text: workflowName }];
		})();
		const contextLine = nameSegs ? {
			type: "plain",
			segments: [
				{ text: "this call was made from the " },
				...nameSegs,
				{ text: " workflow context." }
			]
		} : {
			type: "plain",
			segments: [{ text: "this call was made from a workflow context." }]
		};
		super({
			title: [{ code: functionName }, { text: " cannot be called from a workflow context." }],
			details: [
				{
					type: "plain",
					segments: [{ text: "calling this in a workflow context can cause determinism issues." }]
				},
				contextLine,
				{
					type: "docs",
					url: docsUrl
				}
			]
		});
	}
};
/**
* Throw a {@link NotInWorkflowContextError} whose stack trace points at the
* user code that called `stackStartFn`, not at our framework internals.
*
* Prefer this over `throw new NotInWorkflowContextError(...)` so tooling
* (Next.js error overlay, VS Code terminal linkifier, Sentry, etc.) shows
* the user's call site as the relevant frame.
*/
function throwNotInWorkflowContext(functionName, docsUrl, stackStartFn) {
	const err = new NotInWorkflowContextError(functionName, docsUrl);
	redirectStackToCaller(err, stackStartFn);
	throw err;
}
/** See {@link throwNotInWorkflowContext}. */
function throwNotInStepContext(functionName, docsUrl, stackStartFn) {
	const err = new NotInStepContextError(functionName, docsUrl);
	redirectStackToCaller(err, stackStartFn);
	throw err;
}
/** See {@link throwNotInWorkflowContext}. */
function throwNotInWorkflowOrStepContext(functionName, docsUrl, stackStartFn) {
	const err = new NotInWorkflowOrStepContextError(functionName, docsUrl);
	redirectStackToCaller(err, stackStartFn);
	throw err;
}
// ../../node_modules/@workflow/core/dist/attribute-changes.js
function normalizeAttributeChanges(attrs, options = {}, writer) {
	if (attrs === null || typeof attrs !== "object" || Array.isArray(attrs)) throw new FatalError(`setAttributes requires a plain object, got ${attrs === null ? "null" : Array.isArray(attrs) ? "array" : typeof attrs}`);
	const changes = Object.entries(attrs).map(([key, value]) => ({
		key,
		value: value === void 0 ? null : value
	}));
	if (changes.length === 0) return changes;
	const allowReservedAttributes = options.allowReservedAttributes === true;
	try {
		validateAttributeChanges(changes, { allowReservedAttributes });
		if (writer) validateAttributeEventDataSize({
			changes,
			writer,
			...allowReservedAttributes ? { allowReservedAttributes: true } : {}
		});
	} catch (err) {
		if (err instanceof AttributeValidationError) throw new FatalError(err.message);
		throw err;
	}
	return changes;
}
export { NotInStepContextError, NotInWorkflowContextError, NotInWorkflowOrStepContextError, UnavailableInWorkflowContextError, WORKFLOW_CONTEXT_SYMBOL, normalizeAttributeChanges, throwNotInStepContext, throwNotInWorkflowContext, throwNotInWorkflowOrStepContext };
