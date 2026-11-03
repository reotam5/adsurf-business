import { createRequire as __wkfCreateRequire } from "node:module";
if (typeof require === "undefined") globalThis.require = __wkfCreateRequire(import.meta.url);
import crypto from "node:crypto";
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/util.js
function getEnumValues(entries) {
	const numericValues = Object.values(entries).filter((v) => typeof v === "number");
	return Object.entries(entries).filter(([k, _]) => numericValues.indexOf(+k) === -1).map(([_, v]) => v);
}
function joinValues(array, separator = "|") {
	return array.map((val) => stringifyPrimitive(val)).join(separator);
}
function jsonStringifyReplacer(_, value) {
	if (typeof value === "bigint") return value.toString();
	return value;
}
function cached(getter) {
	return { get value() {
		{
			const value = getter();
			Object.defineProperty(this, "value", { value });
			return value;
		}
	} };
}
function nullish(input) {
	return input === null || input === void 0;
}
function cleanRegex(source) {
	const start = source.startsWith("^") ? 1 : 0;
	const end = source.endsWith("$") ? source.length - 1 : source.length;
	return source.slice(start, end);
}
function floatSafeRemainder(val, step) {
	const ratio = val / step;
	const roundedRatio = Math.round(ratio);
	const tolerance = 4 * Number.EPSILON * Math.max(Math.abs(ratio), 1);
	if (Math.abs(ratio - roundedRatio) < tolerance) return 0;
	return ratio - roundedRatio;
}
const EVALUATING = /* @__PURE__*/ Symbol("evaluating");
function defineLazy(object, key, getter) {
	let value = void 0;
	Object.defineProperty(object, key, {
		get() {
			if (value === EVALUATING) return;
			if (value === void 0) {
				value = EVALUATING;
				value = getter();
			}
			return value;
		},
		set(v) {
			Object.defineProperty(object, key, { value: v });
		},
		configurable: true
	});
}
function assignProp(target, prop, value) {
	Object.defineProperty(target, prop, {
		value,
		writable: true,
		enumerable: true,
		configurable: true
	});
}
function mergeDefs(...defs) {
	const mergedDescriptors = {};
	for (const def of defs) {
		const descriptors = Object.getOwnPropertyDescriptors(def);
		Object.assign(mergedDescriptors, descriptors);
	}
	return Object.defineProperties({}, mergedDescriptors);
}
function esc(str) {
	return JSON.stringify(str);
}
function slugify(input) {
	return input.toLowerCase().trim().replace(/[^\w\s-]/g, "").replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "");
}
const captureStackTrace = "captureStackTrace" in Error ? Error.captureStackTrace : (..._args) => {};
function isObject(data) {
	return typeof data === "object" && data !== null && !Array.isArray(data);
}
const allowsEval = /* @__PURE__*/ cached(() => {
	if (globalConfig.jitless) return false;
	if (typeof navigator !== "undefined" && navigator?.userAgent?.includes("Cloudflare")) return false;
	try {
		new Function("");
		return true;
	} catch (_) {
		return false;
	}
});
function isPlainObject(o) {
	if (isObject(o) === false) return false;
	const ctor = o.constructor;
	if (ctor === void 0) return true;
	if (typeof ctor !== "function") return true;
	const prot = ctor.prototype;
	if (isObject(prot) === false) return false;
	if (Object.prototype.hasOwnProperty.call(prot, "isPrototypeOf") === false) return false;
	return true;
}
function shallowClone(o) {
	if (isPlainObject(o)) return { ...o };
	if (Array.isArray(o)) return [...o];
	if (o instanceof Map) return new Map(o);
	if (o instanceof Set) return new Set(o);
	return o;
}
const propertyKeyTypes = /* @__PURE__*/ new Set([
	"string",
	"number",
	"symbol"
]);
const primitiveTypes = /* @__PURE__*/ new Set([
	"string",
	"number",
	"bigint",
	"boolean",
	"symbol",
	"undefined"
]);
function escapeRegex(str) {
	return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function clone(inst, def, params) {
	const cl = new inst._zod.constr(def ?? inst._zod.def);
	if (!def || params?.parent) cl._zod.parent = inst;
	return cl;
}
function normalizeParams(_params) {
	const params = _params;
	if (!params) return {};
	if (typeof params === "string") return { error: () => params };
	if (params?.message !== void 0) {
		if (params?.error !== void 0) throw new Error("Cannot specify both `message` and `error` params");
		params.error = params.message;
	}
	delete params.message;
	if (typeof params.error === "string") return {
		...params,
		error: () => params.error
	};
	return params;
}
function stringifyPrimitive(value) {
	if (typeof value === "bigint") return value.toString() + "n";
	if (typeof value === "string") return `"${value}"`;
	return `${value}`;
}
function optionalKeys(shape) {
	return Object.keys(shape).filter((k) => {
		return shape[k]._zod.optin !== void 0 && shape[k]._zod.optout === "optional";
	});
}
const NUMBER_FORMAT_RANGES = /*@__PURE__*/ (() => ({
	safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
	int32: [-2147483648, 2147483647],
	uint32: [0, 4294967295],
	float32: [-34028234663852886e22, 34028234663852886e22],
	float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
}))();
function pick(schema, mask) {
	const currDef = schema._zod.def;
	const checks = currDef.checks;
	if (checks && checks.length > 0) throw new Error(".pick() cannot be used on object schemas containing refinements");
	return clone(schema, mergeDefs(schema._zod.def, {
		get shape() {
			const newShape = {};
			for (const key of Reflect.ownKeys(mask)) {
				if (!Object.prototype.hasOwnProperty.call(currDef.shape, key)) throw new Error(`Unrecognized key: "${String(key)}"`);
				if (!mask[key]) continue;
				assignProp(newShape, key, currDef.shape[key]);
			}
			assignProp(this, "shape", newShape);
			return newShape;
		},
		checks: []
	}));
}
function omit(schema, mask) {
	const currDef = schema._zod.def;
	const checks = currDef.checks;
	if (checks && checks.length > 0) throw new Error(".omit() cannot be used on object schemas containing refinements");
	return clone(schema, mergeDefs(schema._zod.def, {
		get shape() {
			const newShape = { ...schema._zod.def.shape };
			for (const key of Reflect.ownKeys(mask)) {
				if (!Object.prototype.hasOwnProperty.call(currDef.shape, key)) throw new Error(`Unrecognized key: "${String(key)}"`);
				if (!mask[key]) continue;
				delete newShape[key];
			}
			assignProp(this, "shape", newShape);
			return newShape;
		},
		checks: []
	}));
}
function extend(schema, shape) {
	if (!isPlainObject(shape)) throw new Error("Invalid input to extend: expected a plain object");
	const checks = schema._zod.def.checks;
	if (checks && checks.length > 0) {
		const existingShape = schema._zod.def.shape;
		for (const key of Reflect.ownKeys(shape)) if (Object.getOwnPropertyDescriptor(existingShape, key) !== void 0) throw new Error("Cannot overwrite keys on object schemas containing refinements. Use `.safeExtend()` instead.");
	}
	return clone(schema, mergeDefs(schema._zod.def, { get shape() {
		const _shape = {
			...schema._zod.def.shape,
			...shape
		};
		assignProp(this, "shape", _shape);
		return _shape;
	} }));
}
function safeExtend(schema, shape) {
	if (!isPlainObject(shape)) throw new Error("Invalid input to safeExtend: expected a plain object");
	return clone(schema, mergeDefs(schema._zod.def, { get shape() {
		const _shape = {
			...schema._zod.def.shape,
			...shape
		};
		assignProp(this, "shape", _shape);
		return _shape;
	} }));
}
function merge(a, b) {
	if (!b?._zod?.def) throw new Error("Invalid input to merge: expected an object schema. To merge a plain shape, use `.extend()`.");
	if (a._zod.def.checks?.length) throw new Error(".merge() cannot be used on object schemas containing refinements. Use .safeExtend() instead.");
	return clone(a, mergeDefs(a._zod.def, {
		get shape() {
			const _shape = {
				...a._zod.def.shape,
				...b._zod.def.shape
			};
			assignProp(this, "shape", _shape);
			return _shape;
		},
		get catchall() {
			return b._zod.def.catchall;
		},
		checks: b._zod.def.checks ?? []
	}));
}
function partial(Class, schema, mask, name = "partial") {
	const checks = schema._zod.def.checks;
	if (checks && checks.length > 0) throw new Error(`.${name}() cannot be used on object schemas containing refinements`);
	return clone(schema, mergeDefs(schema._zod.def, {
		get shape() {
			const oldShape = schema._zod.def.shape;
			const shape = { ...oldShape };
			if (mask) for (const key of Reflect.ownKeys(mask)) {
				if (!Object.prototype.hasOwnProperty.call(oldShape, key)) throw new Error(`Unrecognized key: "${String(key)}"`);
				if (!mask[key]) continue;
				shape[key] = Class ? new Class({
					type: "optional",
					innerType: oldShape[key]
				}) : oldShape[key];
			}
			else for (const key of Reflect.ownKeys(oldShape)) shape[key] = Class ? new Class({
				type: "optional",
				innerType: oldShape[key]
			}) : oldShape[key];
			assignProp(this, "shape", shape);
			return shape;
		},
		checks: []
	}));
}
function required(Class, schema, mask) {
	return clone(schema, mergeDefs(schema._zod.def, { get shape() {
		const oldShape = schema._zod.def.shape;
		const shape = { ...oldShape };
		if (mask) for (const key of Reflect.ownKeys(mask)) {
			if (!Object.prototype.hasOwnProperty.call(shape, key)) throw new Error(`Unrecognized key: "${String(key)}"`);
			if (!mask[key]) continue;
			shape[key] = new Class({
				type: "nonoptional",
				innerType: oldShape[key]
			});
		}
		else for (const key of Reflect.ownKeys(oldShape)) shape[key] = new Class({
			type: "nonoptional",
			innerType: oldShape[key]
		});
		assignProp(this, "shape", shape);
		return shape;
	} }));
}
function aborted(x, startIndex = 0) {
	if (x.aborted === true) return true;
	for (let i = startIndex; i < x.issues.length; i++) if (x.issues[i]?.continue !== true) return true;
	return false;
}
function explicitlyAborted(x, startIndex = 0) {
	if (x.aborted === true) return true;
	for (let i = startIndex; i < x.issues.length; i++) if (x.issues[i]?.continue === false) return true;
	return false;
}
function prefixIssues(path, issues) {
	return issues.map((iss) => {
		var _a;
		(_a = iss).path ?? (_a.path = []);
		iss.path.unshift(path);
		return iss;
	});
}
function unwrapMessage(message) {
	return typeof message === "string" ? message : message?.message;
}
function attachSchema(issues, start, inst) {
	var _a;
	for (let i = start; i < issues.length; i++) (_a = issues[i]).schema ?? (_a.schema = inst);
}
function finalizeIssue(iss, ctx, config) {
	var _a;
	const traits = iss.inst?._zod?.traits;
	if (traits?.has("$ZodType")) {
		if (traits.has("$ZodCheck")) (_a = iss).schema ?? (_a.schema = iss.inst);
		else iss.schema = iss.inst;
	}
	const schemaError = iss.schema !== iss.inst ? iss.schema?._zod.def?.error : void 0;
	const message = iss.message ? iss.message : unwrapMessage(iss.inst?._zod.def?.error?.(iss)) ?? unwrapMessage(schemaError?.(iss)) ?? unwrapMessage(ctx?.error?.(iss)) ?? unwrapMessage(config.customError?.(iss)) ?? unwrapMessage(config.localeError?.(iss)) ?? "Invalid input";
	const { inst: _inst, schema: _schema, continue: _continue, input: _input, ...rest } = iss;
	rest.path ?? (rest.path = []);
	rest.message = message;
	if (ctx?.reportInput) rest.input = _input;
	return rest;
}
const highSurrogate = /[\uD800-\uDBFF]/;
function codePointLength(str) {
	const units = str.length;
	if (!highSurrogate.test(str)) return units;
	let count = units;
	for (let i = 0; i < units - 1; i++) if ((str.charCodeAt(i) & 64512) === 55296 && (str.charCodeAt(i + 1) & 64512) === 56320) {
		count--;
		i++;
	}
	return count;
}
function getLengthableOrigin(input) {
	if (Array.isArray(input)) return "array";
	if (typeof input === "string") return "string";
	return "unknown";
}
function parsedType(data) {
	const t = typeof data;
	switch (t) {
		case "number": return Number.isNaN(data) ? "nan" : "number";
		case "object": {
			if (data === null) return "null";
			if (Array.isArray(data)) return "array";
			const obj = data;
			if (obj && Object.getPrototypeOf(obj) !== Object.prototype && "constructor" in obj && obj.constructor) return obj.constructor.name;
		}
	}
	return t;
}
function issue(...args) {
	const [iss, input, inst] = args;
	if (typeof iss === "string") return {
		message: iss,
		code: "custom",
		input,
		inst
	};
	return { ...iss };
}
/**
* Installs a trait's members on its prototype. Each value builds that member for the instance on first read; the built value shadows the accessor as an own property, so a detached `const { parse } = schema` keeps working.
*
* Call this from a `proto` initializer, which runs once per prototype — never per instance.
*/
function members(proto, table) {
	for (const key in table) {
		const desc = Object.getOwnPropertyDescriptor(table, key);
		if (desc.get) Object.defineProperty(proto, key, {
			...desc,
			enumerable: false
		});
		else defineBound(proto, key, desc.value);
	}
}
/** Shadows a prototype member with an own value, so a getter that builds from the instance runs once. */
function own(inst, key, value, enumerable = true) {
	Object.defineProperty(inst, key, {
		configurable: true,
		writable: true,
		enumerable,
		value
	});
	return value;
}
/** Like {@link own}, for a member that was never an own data property and has to stay out of `Object.keys`. */
function hide(inst, key, value) {
	return own(inst, key, value, false);
}
function defineBound(proto, key, fn) {
	Object.defineProperty(proto, key, {
		configurable: true,
		get() {
			return this == null ? fn : own(this, key, fn.bind(this));
		},
		set(value) {
			own(this, key, value);
		}
	});
}
/** Returns the prototype to install on, or `undefined` if this group is already installed on it. */
function claim(inst, sentinel) {
	const proto = Object.getPrototypeOf(inst);
	return sentinel in proto ? void 0 : proto;
}
let installing;
let broke = false;
const breaker = {
	configurable: true,
	get() {
		broke = true;
	}
};
/**
* Installs a lazily-derived internal on the `_zod` prototype of `inst`'s
* constructor, computed from the internals object itself and cached there on
* first read. One accessor per constructor rather than one per instance.
*/
function defineLazyInternal(inst, key, compute) {
	const proto = Object.getPrototypeOf(inst._zod);
	if (key in proto && installing !== inst._zod) {
		installing = void 0;
		return;
	}
	installing = inst._zod;
	Object.defineProperty(proto, key, {
		configurable: true,
		get() {
			Object.defineProperty(this, key, breaker);
			const outer = broke;
			broke = false;
			try {
				const value = compute(this);
				if (broke) delete this[key];
				else Object.defineProperty(this, key, {
					configurable: true,
					writable: true,
					value
				});
				broke = broke || outer;
				return value;
			} catch (err) {
				delete this[key];
				broke = broke || outer;
				throw err;
			}
		},
		set(value) {
			Object.defineProperty(this, key, {
				configurable: true,
				writable: true,
				value
			});
		}
	});
}
/**
* Installs `key` on `inst`'s prototype, computed by `make` on first read and cached there as an own
* data property. One accessor per constructor rather than one per instance, because an own accessor
* puts every instance after the first into v8 dictionary mode. The key doubles as the sentinel.
*/
function installLazyProp(inst, key, make, enumerable) {
	const proto = claim(inst, key);
	if (!proto) return;
	Object.defineProperty(proto, key, {
		configurable: true,
		get() {
			const desc = {
				configurable: true,
				writable: true,
				enumerable,
				value: void 0
			};
			Object.defineProperty(this, key, desc);
			desc.value = make(this);
			Object.defineProperty(this, key, desc);
			return desc.value;
		},
		set(value) {
			Object.defineProperty(this, key, {
				configurable: true,
				writable: true,
				enumerable,
				value
			});
		}
	});
}
/** Wraps a constant catch value in a thunk tagged with {@link CONSTANT_CATCH}. */
function constantCatch(value) {
	const fn = () => value;
	fn["~constantCatch"] = true;
	return fn;
}
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/core.js
var _a$1;
const _zodDesc$1 = {
	value: void 0,
	enumerable: false
};
let _E = "captureStackTrace" in Error ? Error : null;
function newError(Definition) {
	const E = _E;
	if (E) {
		const saved = E.stackTraceLimit;
		if (typeof saved === "number") {
			try {
				E.stackTraceLimit = 0;
			} catch {
				_E = null;
				return new Definition();
			}
			try {
				return new Definition();
			} finally {
				E.stackTraceLimit = saved;
			}
		}
	}
	return new Definition();
}
/* @__NO_SIDE_EFFECTS__ */
function $constructor(name, initializer, proto, params) {
	const zodProto = {};
	function Internals(def) {
		this.def = def;
		this.constr = _;
		this.traits = /* @__PURE__ */ new Set();
	}
	Internals.prototype = zodProto;
	const protoMembers = proto;
	const initialized = protoMembers && /* @__PURE__ */ new WeakSet();
	function init(inst, def) {
		if (!inst._zod) {
			_zodDesc$1.value = new Internals(def);
			try {
				Object.defineProperty(inst, "_zod", _zodDesc$1);
			} finally {
				_zodDesc$1.value = void 0;
			}
		}
		if (inst._zod.traits.has(name)) return;
		inst._zod.traits.add(name);
		initializer(inst, def);
		if (initialized) {
			const own = Object.getPrototypeOf(inst);
			const ctorProto = inst._zod.constr.prototype;
			let up = own;
			while (up && up !== ctorProto) up = Object.getPrototypeOf(up);
			const target = up ?? own;
			if (!initialized.has(target)) {
				initialized.add(target);
				members(target, protoMembers);
			}
		}
		const proto = _.prototype;
		for (const k in proto) {
			if (!Object.prototype.hasOwnProperty.call(proto, k)) continue;
			if (!(k in inst)) inst[k] = proto[k].bind(inst);
		}
	}
	const Parent = params?.Parent ?? Object;
	class Definition extends Parent {}
	Object.defineProperty(Definition, "name", { value: name });
	function _(def) {
		const inst = params?.Parent ? newError(Definition) : this;
		init(inst, def);
		const deferred = inst._zod.deferred;
		if (deferred) {
			for (const fn of deferred) fn();
			inst._zod.deferred = void 0;
		}
		const pp = globalThis.__zod_globalConfig?.postProcessor;
		if (pp) pp(inst);
		return inst;
	}
	Object.defineProperty(_, "init", { value: init });
	Object.defineProperty(_, Symbol.hasInstance, { value: (inst) => {
		if (params?.Parent && inst instanceof params.Parent) return true;
		return inst?._zod?.traits?.has(name);
	} });
	Object.defineProperty(_, "name", { value: name });
	return _;
}
var $ZodAsyncError = class extends Error {
	constructor() {
		super(`Encountered Promise during synchronous parse. Use .parseAsync() instead.`);
	}
};
var $ZodEncodeError = class extends Error {
	constructor(name) {
		super(`Encountered unidirectional transform during encode: ${name}`);
		this.name = "ZodEncodeError";
	}
};
(_a$1 = globalThis).__zod_globalConfig ?? (_a$1.__zod_globalConfig = {});
const globalConfig = globalThis.__zod_globalConfig;
function config(newConfig) {
	if (newConfig) Object.assign(globalConfig, newConfig);
	return globalConfig;
}
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/errors.js
function _getMessage() {
	const internals = this._zod;
	internals.message ?? (internals.message = JSON.stringify(internals.def, jsonStringifyReplacer, 2));
	return internals.message;
}
function _setMessage(value) {
	this._zod.message = value;
}
const _messageDesc = {
	get: _getMessage,
	set: _setMessage,
	enumerable: true,
	configurable: true
};
const _zodDesc = {
	value: void 0,
	enumerable: false
};
const _issuesDesc = {
	value: void 0,
	enumerable: false
};
const _installedToString = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
const initializer$1 = (inst, def) => {
	inst.name = "$ZodError";
	_zodDesc.value = inst._zod;
	Object.defineProperty(inst, "_zod", _zodDesc);
	_issuesDesc.value = def;
	Object.defineProperty(inst, "issues", _issuesDesc);
	_zodDesc.value = void 0;
	_issuesDesc.value = void 0;
	Object.defineProperty(inst, "message", _messageDesc);
	const proto = Object.getPrototypeOf(inst);
	if (!_installedToString.has(proto)) {
		_installedToString.add(proto);
		Object.defineProperty(proto, "toString", {
			configurable: true,
			enumerable: false,
			get() {
				const value = () => this.message;
				Object.defineProperty(this, "toString", {
					value,
					configurable: true,
					writable: true
				});
				return value;
			},
			set(value) {
				Object.defineProperty(this, "toString", {
					value,
					configurable: true,
					writable: true
				});
			}
		});
	}
};
const $ZodError = /* @__PURE__ */ $constructor("$ZodError", initializer$1);
const $ZodRealError = /* @__PURE__ */ $constructor("$ZodError", initializer$1, void 0, { Parent: Error });
/** Get-or-create `obj[key]` as an own data property. A path segment naming an inherited member
* ("toString", "constructor") would otherwise read through to the prototype, and assigning
* "__proto__" would hit the setter instead of creating a key. */
function node(obj, key, make) {
	if (!Object.prototype.hasOwnProperty.call(obj, key)) {
		if (key === "__proto__") Object.defineProperty(obj, key, {
			value: make(),
			writable: true,
			enumerable: true,
			configurable: true
		});
		else obj[key] = make();
	}
	return obj[key];
}
function flattenError(error, mapper = (issue) => issue.message) {
	const fieldErrors = {};
	const formErrors = [];
	for (const sub of error.issues) if (sub.path.length > 0) node(fieldErrors, sub.path[0], () => []).push(mapper(sub));
	else formErrors.push(mapper(sub));
	return {
		formErrors,
		fieldErrors
	};
}
function formatError(error, mapper = (issue) => issue.message) {
	const fieldErrors = { _errors: [] };
	const processError = (error, path = []) => {
		for (const issue of error.issues) if (issue.code === "invalid_union" && issue.errors.length) issue.errors.map((issues) => processError({ issues }, [...path, ...issue.path]));
		else if (issue.code === "invalid_key") processError({ issues: issue.issues }, [...path, ...issue.path]);
		else if (issue.code === "invalid_element") processError({ issues: issue.issues }, [...path, ...issue.path]);
		else {
			const fullpath = [...path, ...issue.path];
			if (fullpath.length === 0) fieldErrors._errors.push(mapper(issue));
			else {
				let curr = fieldErrors;
				let i = 0;
				while (i < fullpath.length) {
					const el = fullpath[i];
					const terminal = i === fullpath.length - 1;
					if (el === "_errors") {
						if (terminal) curr._errors.push(mapper(issue));
						i++;
						continue;
					}
					if (!Object.prototype.hasOwnProperty.call(curr, el)) Object.defineProperty(curr, el, {
						value: { _errors: [] },
						enumerable: true,
						writable: true,
						configurable: true
					});
					const node = curr[el];
					if (terminal) node._errors.push(mapper(issue));
					curr = node;
					i++;
				}
			}
		}
	};
	processError(error);
	return fieldErrors;
}
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/parse.js
function finalizeParams(callee, params) {
	return {
		callee: params?.callee ?? callee,
		Err: params?.Err
	};
}
const _parse = (_Err) => {
	const fn = (schema, value, _ctx, _params) => {
		const ctx = _ctx ? {
			..._ctx,
			async: false
		} : { async: false };
		const result = schema._zod.run({
			value,
			issues: []
		}, ctx);
		if (result instanceof Promise) throw new $ZodAsyncError();
		if (result.issues.length) {
			const e = new ((_params?.Err) ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
			captureStackTrace(e, _params?.callee ?? fn);
			throw e;
		}
		return result.value;
	};
	return fn;
};
const _parseAsync = (_Err) => {
	const fn = async (schema, value, _ctx, params) => {
		const ctx = _ctx ? {
			..._ctx,
			async: true
		} : { async: true };
		let result = schema._zod.run({
			value,
			issues: []
		}, ctx);
		if (result instanceof Promise) result = await result;
		if (result.issues.length) {
			const e = new ((params?.Err) ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
			captureStackTrace(e, params?.callee ?? fn);
			throw e;
		}
		return result.value;
	};
	return fn;
};
const _safeParse = (_Err) => (schema, value, _ctx) => {
	const ctx = _ctx ? {
		..._ctx,
		async: false
	} : { async: false };
	const result = schema._zod.run({
		value,
		issues: []
	}, ctx);
	if (result instanceof Promise) throw new $ZodAsyncError();
	return result.issues.length ? {
		success: false,
		error: new (_Err ?? $ZodError)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
	} : {
		success: true,
		data: result.value
	};
};
const safeParse$1 = /* @__PURE__*/ _safeParse($ZodRealError);
const _safeParseAsync = (_Err) => async (schema, value, _ctx) => {
	const ctx = _ctx ? {
		..._ctx,
		async: true
	} : { async: true };
	let result = schema._zod.run({
		value,
		issues: []
	}, ctx);
	if (result instanceof Promise) result = await result;
	return result.issues.length ? {
		success: false,
		error: new _Err(result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
	} : {
		success: true,
		data: result.value
	};
};
const safeParseAsync$1 = /* @__PURE__*/ _safeParseAsync($ZodRealError);
const _encode = (_Err) => {
	const parse = _parse(_Err);
	const fn = (schema, value, _ctx, _params) => {
		const ctx = _ctx ? {
			..._ctx,
			direction: "backward"
		} : { direction: "backward" };
		return parse(schema, value, ctx, finalizeParams(fn, _params));
	};
	return fn;
};
const _decode = (_Err) => {
	const parse = _parse(_Err);
	const fn = (schema, value, _ctx, _params) => {
		return parse(schema, value, _ctx, finalizeParams(fn, _params));
	};
	return fn;
};
const _encodeAsync = (_Err) => {
	const parseAsync = _parseAsync(_Err);
	const fn = async (schema, value, _ctx, _params) => {
		const ctx = _ctx ? {
			..._ctx,
			direction: "backward"
		} : { direction: "backward" };
		return await parseAsync(schema, value, ctx, finalizeParams(fn, _params));
	};
	return fn;
};
const _decodeAsync = (_Err) => {
	const parseAsync = _parseAsync(_Err);
	const fn = async (schema, value, _ctx, _params) => {
		return await parseAsync(schema, value, _ctx, finalizeParams(fn, _params));
	};
	return fn;
};
const _safeEncode = (_Err) => (schema, value, _ctx) => {
	const ctx = _ctx ? {
		..._ctx,
		direction: "backward"
	} : { direction: "backward" };
	return _safeParse(_Err)(schema, value, ctx);
};
const _safeDecode = (_Err) => (schema, value, _ctx) => {
	return _safeParse(_Err)(schema, value, _ctx);
};
const _safeEncodeAsync = (_Err) => async (schema, value, _ctx) => {
	const ctx = _ctx ? {
		..._ctx,
		direction: "backward"
	} : { direction: "backward" };
	return _safeParseAsync(_Err)(schema, value, ctx);
};
const _safeDecodeAsync = (_Err) => async (schema, value, _ctx) => {
	return _safeParseAsync(_Err)(schema, value, _ctx);
};
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/regexes.js
/**
* @deprecated CUID v1 is deprecated by its authors due to information leakage
* (timestamps embedded in the id). Use {@link cuid2} instead.
* See https://github.com/paralleldrive/cuid.
*/
const cuid = /^[cC][0-9a-z]{6,}$/;
const cuid2 = /^[0-9a-z]+$/;
const ulid$2 = /^[0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25}$/;
const xid = /^[0-9a-vA-V]{20}$/;
const ksuid = /^[A-Za-z0-9]{27}$/;
const nanoid = /^[a-zA-Z0-9_-]{21}$/;
function nanoidOfLength(length) {
	return new RegExp(`^[a-zA-Z0-9_-]{${length}}$`);
}
/** ISO 8601-1 duration regex. Does not support the 8601-2 extensions like negative durations or fractional/negative components. */
const duration = /^P(?:(\d+W)|(?!.*W)(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+([.,]\d+)?S)?)?)$/;
/** A regex for any UUID-like identifier: 8-4-4-4-12 hex pattern */
const guid = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
/** Returns a regex for validating an RFC 9562/4122 UUID.
*
* @param version Optionally specify a version 1-8. If no version is specified, all versions are supported. */
const uuid = (version) => {
	if (!version) return /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
	return new RegExp(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-${version}[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$`);
};
/** Practical email validation */
const email = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-\.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
const _emoji$1 = `^[\\p{Extended_Pictographic}\\p{Emoji_Component}]+$`;
function emoji() {
	return new RegExp(_emoji$1, "u");
}
const ipv4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
const ipv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/;
const cidrv4 = /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/([0-9]|[1-2][0-9]|3[0-2])$/;
const cidrv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
const base64 = /^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$/;
const base64url = /^[A-Za-z0-9_-]*$/;
const httpProtocol = /^https?$/;
const e164 = /^\+[1-9]\d{6,14}$/;
const creditCard = /^\d(?:[ -]?\d){11,18}$/;
const dateSource = `(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))`;
/** Anchors a pattern source. The interpolation lives here rather than at the call site because
* esbuild will not drop a `@__PURE__` call whose own argument interpolates a variable, but it
* will drop `anchor(dateSource)`. Keeping it inline pinned `date` into every bundle. */
function anchor(source) {
	return new RegExp(`^${source}$`);
}
const date$1 = /*@__PURE__*/ anchor(dateSource);
function timeSource(args) {
	const hhmm = `(?:[01]\\d|2[0-3]):[0-5]\\d`;
	return typeof args.precision === "number" ? args.precision === -1 ? `${hhmm}` : args.precision === 0 ? `${hhmm}:[0-5]\\d` : `${hhmm}:[0-5]\\d\\.\\d{${args.precision}}` : args.seconds ? `${hhmm}:[0-5]\\d(?:\\.\\d+)?` : `${hhmm}(?::[0-5]\\d(?:\\.\\d+)?)?`;
}
function time(args) {
	return new RegExp(`^${timeSource(args)}$`);
}
function datetime(args) {
	const opts = ["Z"];
	if (args.offset) opts.push(`([+-](?:[01]\\d|2[0-3]):[0-5]\\d)`);
	const qualified = `${timeSource({
		precision: args.precision,
		seconds: true
	})}(?:${opts.join("|")})`;
	const timeRegex = args.local ? `${qualified}|${timeSource({ precision: args.precision })}` : qualified;
	return new RegExp(`^${dateSource}T(?:${timeRegex})$`);
}
const string$1 = (params) => {
	const regex = params ? `[\\s\\S]{${params?.minimum ?? 0},${params?.maximum ?? ""}}` : `[\\s\\S]*`;
	return new RegExp(`^${regex}$`);
};
const integer = /^-?\d+$/;
const number$2 = /^-?\d+(?:\.\d+)?$/;
const boolean$1 = /^(?:true|false)$/i;
const _null$2 = /^null$/i;
const _undefined$2 = /^undefined$/i;
const lowercase = /^[^A-Z]*$/;
const uppercase = /^[^a-z]*$/;
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/checks.js
const $ZodCheck = /*@__PURE__*/ $constructor("$ZodCheck", (inst, def) => {
	var _a;
	inst._zod ?? (inst._zod = {});
	inst._zod.def = def;
	(_a = inst._zod).onattach ?? (_a.onattach = []);
});
/** Default `when` for length-based checks: run only on non-nullish values with a `length`. */
const _whenHasLength = (payload) => {
	const val = payload.value;
	return !nullish(val) && val.length !== void 0;
};
const numericOriginMap = {
	number: "number",
	bigint: "bigint",
	object: "date"
};
const $ZodCheckLessThan = /*@__PURE__*/ $constructor("$ZodCheckLessThan", (inst, def) => {
	$ZodCheck.init(inst, def);
	const origin = numericOriginMap[typeof def.value];
	inst._zod.onattach.push((inst) => {
		const bag = inst._zod.bag;
		const curr = (def.inclusive ? bag.maximum : bag.exclusiveMaximum) ?? Number.POSITIVE_INFINITY;
		if (def.value < curr) {
			if (def.inclusive) bag.maximum = def.value;
			else bag.exclusiveMaximum = def.value;
		}
	});
	inst._zod.check = (payload) => {
		if (def.inclusive ? payload.value <= def.value : payload.value < def.value) return;
		payload.issues.push({
			origin: numericOriginMap[typeof payload.value] ?? origin,
			code: "too_big",
			maximum: typeof def.value === "object" ? def.value.getTime() : def.value,
			input: payload.value,
			inclusive: def.inclusive,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodCheckGreaterThan = /*@__PURE__*/ $constructor("$ZodCheckGreaterThan", (inst, def) => {
	$ZodCheck.init(inst, def);
	const origin = numericOriginMap[typeof def.value];
	inst._zod.onattach.push((inst) => {
		const bag = inst._zod.bag;
		const curr = (def.inclusive ? bag.minimum : bag.exclusiveMinimum) ?? Number.NEGATIVE_INFINITY;
		if (def.value > curr) {
			if (def.inclusive) bag.minimum = def.value;
			else bag.exclusiveMinimum = def.value;
		}
	});
	inst._zod.check = (payload) => {
		if (def.inclusive ? payload.value >= def.value : payload.value > def.value) return;
		payload.issues.push({
			origin: numericOriginMap[typeof payload.value] ?? origin,
			code: "too_small",
			minimum: typeof def.value === "object" ? def.value.getTime() : def.value,
			input: payload.value,
			inclusive: def.inclusive,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodCheckMultipleOf = /*@__PURE__*/ $constructor("$ZodCheckMultipleOf", (inst, def) => {
	$ZodCheck.init(inst, def);
	inst._zod.onattach.push((inst) => {
		var _a;
		(_a = inst._zod.bag).multipleOf ?? (_a.multipleOf = def.value);
	});
	inst._zod.check = (payload) => {
		if (typeof payload.value !== typeof def.value) throw new Error("Cannot mix number and bigint in multiple_of check.");
		if (typeof payload.value === "bigint" ? def.value !== BigInt(0) && payload.value % def.value === BigInt(0) : floatSafeRemainder(payload.value, def.value) === 0) return;
		payload.issues.push({
			origin: typeof payload.value,
			code: "not_multiple_of",
			divisor: def.value,
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodCheckNumberFormat = /*@__PURE__*/ $constructor("$ZodCheckNumberFormat", (inst, def) => {
	$ZodCheck.init(inst, def);
	def.format = def.format || "float64";
	const isInt = def.format?.includes("int");
	const origin = isInt ? "int" : "number";
	const [minimum, maximum] = NUMBER_FORMAT_RANGES[def.format];
	inst._zod.onattach.push((inst) => {
		const bag = inst._zod.bag;
		bag.format = def.format;
		bag.minimum = minimum;
		bag.maximum = maximum;
		if (isInt) bag.pattern = integer;
	});
	inst._zod.check = (payload) => {
		const input = payload.value;
		if (isInt) {
			if (!Number.isInteger(input)) {
				payload.issues.push({
					expected: origin,
					format: def.format,
					code: "invalid_type",
					continue: false,
					input,
					inst
				});
				return;
			}
			if (!Number.isSafeInteger(input)) {
				if (input > 0) payload.issues.push({
					input,
					code: "too_big",
					maximum: Number.MAX_SAFE_INTEGER,
					note: "Integers must be within the safe integer range.",
					inst,
					origin,
					inclusive: true,
					continue: !def.abort
				});
				else payload.issues.push({
					input,
					code: "too_small",
					minimum: Number.MIN_SAFE_INTEGER,
					note: "Integers must be within the safe integer range.",
					inst,
					origin,
					inclusive: true,
					continue: !def.abort
				});
				return;
			}
		}
		if (input < minimum) payload.issues.push({
			origin: "number",
			input,
			code: "too_small",
			minimum,
			inclusive: true,
			inst,
			continue: !def.abort
		});
		if (input > maximum) payload.issues.push({
			origin: "number",
			input,
			code: "too_big",
			maximum,
			inclusive: true,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodCheckMaxLength = /*@__PURE__*/ $constructor("$ZodCheckMaxLength", (inst, def) => {
	var _a;
	$ZodCheck.init(inst, def);
	(_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
	inst._zod.onattach.push((inst) => {
		const curr = inst._zod.bag.maximum ?? Number.POSITIVE_INFINITY;
		if (def.maximum < curr) inst._zod.bag.maximum = def.maximum;
	});
	inst._zod.check = (payload) => {
		const input = payload.value;
		const units = input.length;
		if ((typeof input === "string" && units > def.maximum ? codePointLength(input) : units) <= def.maximum) return;
		const origin = getLengthableOrigin(input);
		payload.issues.push({
			origin,
			code: "too_big",
			maximum: def.maximum,
			inclusive: true,
			input,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodCheckMinLength = /*@__PURE__*/ $constructor("$ZodCheckMinLength", (inst, def) => {
	var _a;
	$ZodCheck.init(inst, def);
	(_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
	inst._zod.onattach.push((inst) => {
		const curr = inst._zod.bag.minimum ?? Number.NEGATIVE_INFINITY;
		if (def.minimum > curr) inst._zod.bag.minimum = def.minimum;
	});
	inst._zod.check = (payload) => {
		const input = payload.value;
		const units = input.length;
		if ((typeof input === "string" && units >= def.minimum && units < def.minimum * 2 ? codePointLength(input) : units) >= def.minimum) return;
		const origin = getLengthableOrigin(input);
		payload.issues.push({
			origin,
			code: "too_small",
			minimum: def.minimum,
			inclusive: true,
			input,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodCheckLengthEquals = /*@__PURE__*/ $constructor("$ZodCheckLengthEquals", (inst, def) => {
	var _a;
	$ZodCheck.init(inst, def);
	(_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
	inst._zod.onattach.push((inst) => {
		const bag = inst._zod.bag;
		bag.minimum = def.length;
		bag.maximum = def.length;
		bag.length = def.length;
	});
	inst._zod.check = (payload) => {
		const input = payload.value;
		const units = input.length;
		const length = typeof input === "string" && units >= def.length && units <= def.length * 2 ? codePointLength(input) : units;
		if (length === def.length) return;
		const origin = getLengthableOrigin(input);
		const tooBig = length > def.length;
		payload.issues.push({
			origin,
			...tooBig ? {
				code: "too_big",
				maximum: def.length
			} : {
				code: "too_small",
				minimum: def.length
			},
			inclusive: true,
			exact: true,
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodCheckStringFormat = /*@__PURE__*/ $constructor("$ZodCheckStringFormat", (inst, def) => {
	var _a, _b;
	$ZodCheck.init(inst, def);
	inst._zod.onattach.push((inst) => {
		const bag = inst._zod.bag;
		bag.format = def.format;
		if (def.pattern) {
			bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
			bag.patterns.add(def.pattern);
		}
	});
	if (def.pattern) (_a = inst._zod).check ?? (_a.check = (payload) => {
		def.pattern.lastIndex = 0;
		if (def.pattern.test(payload.value)) return;
		payload.issues.push({
			origin: "string",
			code: "invalid_format",
			format: def.format,
			input: payload.value,
			...def.pattern ? { pattern: def.pattern.toString() } : {},
			inst,
			continue: !def.abort
		});
	});
	else (_b = inst._zod).check ?? (_b.check = () => {});
});
const $ZodCheckRegex = /*@__PURE__*/ $constructor("$ZodCheckRegex", (inst, def) => {
	$ZodCheckStringFormat.init(inst, def);
	inst._zod.check = (payload) => {
		def.pattern.lastIndex = 0;
		if (def.pattern.test(payload.value)) return;
		payload.issues.push({
			origin: "string",
			code: "invalid_format",
			format: "regex",
			input: payload.value,
			pattern: def.pattern.toString(),
			inst,
			continue: !def.abort
		});
	};
});
const $ZodCheckLowerCase = /*@__PURE__*/ $constructor("$ZodCheckLowerCase", (inst, def) => {
	def.pattern ?? (def.pattern = lowercase);
	$ZodCheckStringFormat.init(inst, def);
});
const $ZodCheckUpperCase = /*@__PURE__*/ $constructor("$ZodCheckUpperCase", (inst, def) => {
	def.pattern ?? (def.pattern = uppercase);
	$ZodCheckStringFormat.init(inst, def);
});
const $ZodCheckIncludes = /*@__PURE__*/ $constructor("$ZodCheckIncludes", (inst, def) => {
	$ZodCheck.init(inst, def);
	const escapedRegex = escapeRegex(def.includes);
	const pattern = new RegExp(typeof def.position === "number" ? `^.{${def.position},}${escapedRegex}` : escapedRegex);
	def.pattern = pattern;
	inst._zod.onattach.push((inst) => {
		const bag = inst._zod.bag;
		bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
		bag.patterns.add(pattern);
	});
	inst._zod.check = (payload) => {
		if (payload.value.includes(def.includes, def.position)) return;
		payload.issues.push({
			origin: "string",
			code: "invalid_format",
			format: "includes",
			includes: def.includes,
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodCheckStartsWith = /*@__PURE__*/ $constructor("$ZodCheckStartsWith", (inst, def) => {
	$ZodCheck.init(inst, def);
	const pattern = new RegExp(`^${escapeRegex(def.prefix)}.*`);
	def.pattern ?? (def.pattern = pattern);
	inst._zod.onattach.push((inst) => {
		const bag = inst._zod.bag;
		bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
		bag.patterns.add(pattern);
	});
	inst._zod.check = (payload) => {
		if (payload.value.startsWith(def.prefix)) return;
		payload.issues.push({
			origin: "string",
			code: "invalid_format",
			format: "starts_with",
			prefix: def.prefix,
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodCheckEndsWith = /*@__PURE__*/ $constructor("$ZodCheckEndsWith", (inst, def) => {
	$ZodCheck.init(inst, def);
	const pattern = new RegExp(`.*${escapeRegex(def.suffix)}$`);
	def.pattern ?? (def.pattern = pattern);
	inst._zod.onattach.push((inst) => {
		const bag = inst._zod.bag;
		bag.patterns ?? (bag.patterns = /* @__PURE__ */ new Set());
		bag.patterns.add(pattern);
	});
	inst._zod.check = (payload) => {
		if (payload.value.endsWith(def.suffix)) return;
		payload.issues.push({
			origin: "string",
			code: "invalid_format",
			format: "ends_with",
			suffix: def.suffix,
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodCheckOverwrite = /*@__PURE__*/ $constructor("$ZodCheckOverwrite", (inst, def) => {
	$ZodCheck.init(inst, def);
	inst._zod.check = (payload) => {
		payload.value = def.tx(payload.value);
	};
});
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/doc.js
var Doc = class {
	constructor(args = [], closed = {}) {
		this.content = [];
		this.indent = 0;
		this.args = args;
		this.closed = closed;
	}
	indented(fn) {
		this.indent += 1;
		fn(this);
		this.indent -= 1;
	}
	write(arg) {
		if (typeof arg === "function") {
			arg(this, { execution: "sync" });
			arg(this, { execution: "async" });
			return;
		}
		const lines = arg.split("\n").filter((x) => x);
		const minIndent = Math.min(...lines.map((x) => x.length - x.trimStart().length));
		const dedented = lines.map((x) => x.slice(minIndent)).map((x) => " ".repeat(this.indent * 2) + x);
		for (const line of dedented) this.content.push(line);
	}
	compile() {
		const F = Function;
		const content = this?.content ?? [``];
		return new F(...Object.keys(this.closed), `return function (${this.args.join(", ")}) {\n${content.join("\n")}\n};`)(...Object.values(this.closed));
	}
};
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/versions.js
const version = {
	major: 4,
	minor: 5,
	patch: 4
};
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/schemas.js
const $ZodType = /*@__PURE__*/ $constructor("$ZodType", (inst, def) => {
	var _a;
	inst ?? (inst = {});
	inst._zod.def = def;
	inst._zod.bag = inst._zod.bag || {};
	inst._zod.version = version;
	const defChecks = inst._zod.def.checks;
	const checks = inst._zod.traits.has("$ZodCheck") ? [inst, ...defChecks ?? []] : defChecks?.length ? [...defChecks] : [];
	for (const ch of checks) for (const fn of ch._zod.onattach) fn(inst);
	if (checks.length === 0) {
		(_a = inst._zod).deferred ?? (_a.deferred = []);
		inst._zod.deferred?.push(() => {
			inst._zod.run = inst._zod.parse;
		});
	} else {
		const runChecks = (payload, checks, ctx) => {
			if (payload.memo) return payload;
			let isAborted = aborted(payload);
			let asyncResult;
			for (const ch of checks) {
				if (ch._zod.def.when) {
					if (explicitlyAborted(payload)) continue;
					if (!ch._zod.def.when(payload)) continue;
				} else if (isAborted) continue;
				const currLen = payload.issues.length;
				const _ = ch._zod.check(payload);
				if (_ instanceof Promise && ctx?.async === false) throw new $ZodAsyncError();
				if (asyncResult || _ instanceof Promise) asyncResult = (asyncResult ?? Promise.resolve()).then(async () => {
					await _;
					if (payload.issues.length === currLen) return;
					attachSchema(payload.issues, currLen, inst);
					if (!isAborted) isAborted = aborted(payload, currLen);
				});
				else {
					if (payload.issues.length === currLen) continue;
					attachSchema(payload.issues, currLen, inst);
					if (!isAborted) isAborted = aborted(payload, currLen);
				}
			}
			if (asyncResult) return asyncResult.then(() => {
				return payload;
			});
			return payload;
		};
		const handleCanaryResult = (canary, payload, ctx) => {
			if (aborted(canary)) {
				canary.aborted = true;
				return canary;
			}
			const checkResult = runChecks(payload, checks, ctx);
			if (checkResult instanceof Promise) {
				if (ctx.async === false) throw new $ZodAsyncError();
				return checkResult.then((checkResult) => inst._zod.parse(checkResult, ctx));
			}
			return inst._zod.parse(checkResult, ctx);
		};
		inst._zod.run = (payload, ctx) => {
			if (ctx.skipChecks) return inst._zod.parse(payload, ctx);
			if (ctx.direction === "backward") {
				const canary = inst._zod.parse({
					value: payload.value,
					issues: []
				}, {
					...ctx,
					skipChecks: true
				});
				if (canary instanceof Promise) return canary.then((canary) => {
					return handleCanaryResult(canary, payload, ctx);
				});
				return handleCanaryResult(canary, payload, ctx);
			}
			const result = inst._zod.parse(payload, ctx);
			if (result instanceof Promise) {
				if (ctx.async === false) throw new $ZodAsyncError();
				return result.then((result) => runChecks(result, checks, ctx));
			}
			return runChecks(result, checks, ctx);
		};
	}
}, {
	get "~standard"() {
		return hide(this, "~standard", standardProps(this));
	},
	set "~standard"(value) {
		own(this, "~standard", value);
	}
});
/** The Standard Schema surface for `inst`. Shared so wrappers can extend it without forcing it. */
const toStandardResult = (r) => r.success ? { value: r.data } : { issues: r.error?.issues };
function standardProps(inst) {
	return {
		validate: (value) => {
			try {
				return toStandardResult(safeParse$1(inst, value));
			} catch (_) {
				return safeParseAsync$1(inst, value).then(toStandardResult);
			}
		},
		vendor: "zod",
		version: 1
	};
}
const $ZodString = /*@__PURE__*/ $constructor("$ZodString", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.pattern = [...inst?._zod.bag?.patterns ?? []].pop() ?? string$1(inst._zod.bag);
	inst._zod.parse = (payload, _) => {
		if (def.coerce) try {
			payload.value = String(payload.value);
		} catch (_) {}
		if (typeof payload.value === "string") return payload;
		payload.issues.push({
			expected: "string",
			code: "invalid_type",
			input: payload.value,
			inst
		});
		return payload;
	};
});
const $ZodStringFormat = /*@__PURE__*/ $constructor("$ZodStringFormat", (inst, def) => {
	$ZodCheckStringFormat.init(inst, def);
	$ZodString.init(inst, def);
});
const $ZodGUID = /*@__PURE__*/ $constructor("$ZodGUID", (inst, def) => {
	def.pattern ?? (def.pattern = guid);
	$ZodStringFormat.init(inst, def);
});
const $ZodUUID = /*@__PURE__*/ $constructor("$ZodUUID", (inst, def) => {
	if (def.version) {
		const v = {
			v1: 1,
			v2: 2,
			v3: 3,
			v4: 4,
			v5: 5,
			v6: 6,
			v7: 7,
			v8: 8
		}[def.version];
		if (v === void 0) throw new Error(`Invalid UUID version: "${def.version}"`);
		def.pattern ?? (def.pattern = uuid(v));
	} else def.pattern ?? (def.pattern = uuid());
	$ZodStringFormat.init(inst, def);
});
const $ZodEmail = /*@__PURE__*/ $constructor("$ZodEmail", (inst, def) => {
	def.pattern ?? (def.pattern = email);
	$ZodStringFormat.init(inst, def);
});
/** Parses a URL for `$ZodURL`, applying the one guard the URL constructor cannot express. Returns the parsed URL, or a code naming the stage that rejected it — the runtime needs that distinction to pick an issue note, and compiled code only needs to know it is not a URL. */
function parseURLObject(trimmed, def) {
	if (!def.normalize && def.protocol?.source === httpProtocol.source && !/^https?:\/\//i.test(trimmed)) return 1;
	try {
		return new URL(trimmed);
	} catch {
		return 2;
	}
}
const asciiTabOrNewline = /[\t\n\r]/g;
/** The URL parser deletes every ASCII tab, LF and CR from its input before it parses, so `new URL("https://exa\nmple.com")` reports on `example.com`. Applying the same deletion to the returned value closes the half of that divergence which can move the host; the parser's other rewrite, stripping C0 controls at the edges, cannot. */
function stripTabAndNewline(value) {
	return value.replace(asciiTabOrNewline, "");
}
function urlHostnameOk(url, hostname) {
	hostname.lastIndex = 0;
	return hostname.test(url.hostname);
}
function urlProtocolOk(url, protocol) {
	protocol.lastIndex = 0;
	return protocol.test(url.protocol.endsWith(":") ? url.protocol.slice(0, -1) : url.protocol);
}
const $ZodURL = /*@__PURE__*/ $constructor("$ZodURL", (inst, def) => {
	$ZodStringFormat.init(inst, def);
	inst._zod.check = (payload) => {
		try {
			const trimmed = payload.value.trim();
			const url = parseURLObject(trimmed, def);
			if (url === 1) {
				payload.issues.push({
					code: "invalid_format",
					format: "url",
					note: "Invalid URL format",
					input: payload.value,
					inst,
					continue: !def.abort
				});
				return;
			}
			if (url === 2) {
				payload.issues.push({
					code: "invalid_format",
					format: "url",
					input: payload.value,
					inst,
					continue: !def.abort
				});
				return;
			}
			if (def.hostname && !urlHostnameOk(url, def.hostname)) payload.issues.push({
				code: "invalid_format",
				format: "url",
				note: "Invalid hostname",
				pattern: def.hostname.source,
				input: payload.value,
				inst,
				continue: !def.abort
			});
			if (def.protocol && !urlProtocolOk(url, def.protocol)) payload.issues.push({
				code: "invalid_format",
				format: "url",
				note: "Invalid protocol",
				pattern: def.protocol.source,
				input: payload.value,
				inst,
				continue: !def.abort
			});
			payload.value = def.normalize ? url.href : stripTabAndNewline(trimmed);
			return;
		} catch (_) {
			payload.issues.push({
				code: "invalid_format",
				format: "url",
				input: payload.value,
				inst,
				continue: !def.abort
			});
		}
	};
});
const $ZodEmoji = /*@__PURE__*/ $constructor("$ZodEmoji", (inst, def) => {
	def.pattern ?? (def.pattern = emoji());
	$ZodStringFormat.init(inst, def);
});
const $ZodNanoID = /*@__PURE__*/ $constructor("$ZodNanoID", (inst, def) => {
	if (def.length !== void 0 && (!Number.isInteger(def.length) || def.length < 1)) throw new Error(`Invalid nanoid length: ${def.length}`);
	def.pattern ?? (def.pattern = def.length === void 0 ? nanoid : nanoidOfLength(def.length));
	$ZodStringFormat.init(inst, def);
});
/**
* @deprecated CUID v1 is deprecated by its authors due to information leakage
* (timestamps embedded in the id). Use {@link $ZodCUID2} instead.
* See https://github.com/paralleldrive/cuid.
*/
const $ZodCUID = /*@__PURE__*/ $constructor("$ZodCUID", (inst, def) => {
	def.pattern ?? (def.pattern = cuid);
	$ZodStringFormat.init(inst, def);
});
const $ZodCUID2 = /*@__PURE__*/ $constructor("$ZodCUID2", (inst, def) => {
	def.pattern ?? (def.pattern = cuid2);
	$ZodStringFormat.init(inst, def);
});
const $ZodULID = /*@__PURE__*/ $constructor("$ZodULID", (inst, def) => {
	def.pattern ?? (def.pattern = ulid$2);
	$ZodStringFormat.init(inst, def);
});
const $ZodXID = /*@__PURE__*/ $constructor("$ZodXID", (inst, def) => {
	def.pattern ?? (def.pattern = xid);
	$ZodStringFormat.init(inst, def);
});
const $ZodKSUID = /*@__PURE__*/ $constructor("$ZodKSUID", (inst, def) => {
	def.pattern ?? (def.pattern = ksuid);
	$ZodStringFormat.init(inst, def);
});
const $ZodISODateTime = /*@__PURE__*/ $constructor("$ZodISODateTime", (inst, def) => {
	def.pattern ?? (def.pattern = datetime(def));
	$ZodStringFormat.init(inst, def);
	if (def.local || def.precision === -1) {
		inst._zod.bag.laxFormat = true;
		inst._zod.onattach.push((s) => {
			s._zod.bag.laxFormat = true;
		});
	}
});
const $ZodISODate = /*@__PURE__*/ $constructor("$ZodISODate", (inst, def) => {
	def.pattern ?? (def.pattern = date$1);
	$ZodStringFormat.init(inst, def);
});
const $ZodISOTime = /*@__PURE__*/ $constructor("$ZodISOTime", (inst, def) => {
	def.pattern ?? (def.pattern = time(def));
	$ZodStringFormat.init(inst, def);
});
const $ZodISODuration = /*@__PURE__*/ $constructor("$ZodISODuration", (inst, def) => {
	def.pattern ?? (def.pattern = duration);
	$ZodStringFormat.init(inst, def);
});
const $ZodIPv4 = /*@__PURE__*/ $constructor("$ZodIPv4", (inst, def) => {
	def.pattern ?? (def.pattern = ipv4);
	$ZodStringFormat.init(inst, def);
	inst._zod.bag.format = `ipv4`;
});
/** An IPv6 address is written with hex digits, colons and dots, and nothing else. The guard is what makes the check below an IPv6 check: `new URL("http://[...]")` parses an authority, not an address, so `@` and `\` re-delimit it and `"::@1\\"` validates against the host `0.0.0.1`. The URL parser also deletes ASCII tab, LF and CR rather than failing, which is how `"::1\n"` validated as `::1`. */
const ipv6Alphabet = /^[0-9a-fA-F:.]+$/;
function isValidIPv6(value) {
	if (!ipv6Alphabet.test(value)) return false;
	try {
		new URL(`http://[${value}]`);
		return true;
	} catch {
		return false;
	}
}
const $ZodIPv6 = /*@__PURE__*/ $constructor("$ZodIPv6", (inst, def) => {
	def.pattern ?? (def.pattern = ipv6);
	$ZodStringFormat.init(inst, def);
	inst._zod.bag.format = `ipv6`;
	inst._zod.check = (payload) => {
		if (!isValidIPv6(payload.value)) payload.issues.push({
			code: "invalid_format",
			format: "ipv6",
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodCIDRv4 = /*@__PURE__*/ $constructor("$ZodCIDRv4", (inst, def) => {
	def.pattern ?? (def.pattern = cidrv4);
	$ZodStringFormat.init(inst, def);
});
function isValidCIDRv6(value) {
	const parts = value.split("/");
	if (parts.length !== 2) return false;
	const [address, prefix] = parts;
	if (!prefix) return false;
	const prefixNum = Number(prefix);
	if (`${prefixNum}` !== prefix) return false;
	if (prefixNum < 0 || prefixNum > 128) return false;
	return isValidIPv6(address);
}
const $ZodCIDRv6 = /*@__PURE__*/ $constructor("$ZodCIDRv6", (inst, def) => {
	def.pattern ?? (def.pattern = cidrv6);
	$ZodStringFormat.init(inst, def);
	inst._zod.check = (payload) => {
		if (!isValidCIDRv6(payload.value)) payload.issues.push({
			code: "invalid_format",
			format: "cidrv6",
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
function isValidBase64(data) {
	if (data === "") return true;
	if (/\s/.test(data)) return false;
	if (data.length % 4 !== 0) return false;
	try {
		atob(data);
		return true;
	} catch {
		return false;
	}
}
const $ZodBase64 = /*@__PURE__*/ $constructor("$ZodBase64", (inst, def) => {
	def.pattern ?? (def.pattern = base64);
	$ZodStringFormat.init(inst, def);
	inst._zod.bag.contentEncoding = "base64";
	inst._zod.check = (payload) => {
		if (isValidBase64(payload.value)) return;
		payload.issues.push({
			code: "invalid_format",
			format: "base64",
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
function isValidBase64URL(data) {
	if (!base64url.test(data)) return false;
	const base64 = data.replace(/[-_]/g, (c) => c === "-" ? "+" : "/");
	return isValidBase64(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
}
const $ZodBase64URL = /*@__PURE__*/ $constructor("$ZodBase64URL", (inst, def) => {
	def.pattern ?? (def.pattern = base64url);
	$ZodStringFormat.init(inst, def);
	inst._zod.bag.contentEncoding = "base64url";
	inst._zod.check = (payload) => {
		if (isValidBase64URL(payload.value)) return;
		payload.issues.push({
			code: "invalid_format",
			format: "base64url",
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodE164 = /*@__PURE__*/ $constructor("$ZodE164", (inst, def) => {
	def.pattern ?? (def.pattern = e164);
	$ZodStringFormat.init(inst, def);
});
const CC_SANITIZE = /[- ]/g;
/** Luhn checksum on a digit-only string. Adapted from valibot (MIT). */
function isLuhnAlgo(digits) {
	let length = digits.length;
	let bit = 1;
	let sum = 0;
	while (length) {
		const value = +digits[--length];
		bit ^= 1;
		sum += bit ? [
			0,
			2,
			4,
			6,
			8,
			1,
			3,
			5,
			7,
			9
		][value] : value;
	}
	return sum % 10 === 0;
}
function isValidCreditCard(input) {
	if (!creditCard.test(input)) return false;
	return isLuhnAlgo(input.replace(CC_SANITIZE, ""));
}
function isValidJWT(token, algorithm = null) {
	try {
		const tokensParts = token.split(".");
		if (tokensParts.length !== 3) return false;
		const [header] = tokensParts;
		if (!header) return false;
		const parsedHeader = JSON.parse(atob(header));
		if ("typ" in parsedHeader && parsedHeader?.typ !== "JWT") return false;
		if (!parsedHeader.alg) return false;
		if (algorithm && (!("alg" in parsedHeader) || parsedHeader.alg !== algorithm)) return false;
		return true;
	} catch {
		return false;
	}
}
const $ZodJWT = /*@__PURE__*/ $constructor("$ZodJWT", (inst, def) => {
	$ZodStringFormat.init(inst, def);
	inst._zod.check = (payload) => {
		if (isValidJWT(payload.value, def.alg)) return;
		payload.issues.push({
			code: "invalid_format",
			format: "jwt",
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodNumber = /*@__PURE__*/ $constructor("$ZodNumber", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.pattern = inst._zod.bag.pattern ?? number$2;
	inst._zod.parse = (payload, _ctx) => {
		if (def.coerce) try {
			payload.value = Number(payload.value);
		} catch (_) {}
		const input = payload.value;
		if (typeof input === "number" && !Number.isNaN(input) && Number.isFinite(input)) return payload;
		const received = typeof input === "number" ? Number.isNaN(input) ? "NaN" : !Number.isFinite(input) ? String(input) : void 0 : void 0;
		payload.issues.push({
			expected: "number",
			code: "invalid_type",
			input,
			inst,
			...received ? { received } : {}
		});
		return payload;
	};
});
const $ZodNumberFormat = /*@__PURE__*/ $constructor("$ZodNumberFormat", (inst, def) => {
	$ZodCheckNumberFormat.init(inst, def);
	$ZodNumber.init(inst, def);
});
const $ZodBoolean = /*@__PURE__*/ $constructor("$ZodBoolean", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.pattern = boolean$1;
	inst._zod.parse = (payload, _ctx) => {
		if (def.coerce) try {
			payload.value = Boolean(payload.value);
		} catch (_) {}
		const input = payload.value;
		if (typeof input === "boolean") return payload;
		payload.issues.push({
			expected: "boolean",
			code: "invalid_type",
			input,
			inst
		});
		return payload;
	};
});
const $ZodUndefined = /*@__PURE__*/ $constructor("$ZodUndefined", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.pattern = _undefined$2;
	inst._zod.values = /* @__PURE__ */ new Set([void 0]);
	inst._zod.parse = (payload, _ctx) => {
		const input = payload.value;
		if (typeof input === "undefined") return payload;
		payload.issues.push({
			expected: "undefined",
			code: "invalid_type",
			input,
			inst
		});
		return payload;
	};
});
const $ZodNull = /*@__PURE__*/ $constructor("$ZodNull", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.pattern = _null$2;
	inst._zod.values = /* @__PURE__ */ new Set([null]);
	inst._zod.parse = (payload, _ctx) => {
		const input = payload.value;
		if (input === null) return payload;
		payload.issues.push({
			expected: "null",
			code: "invalid_type",
			input,
			inst
		});
		return payload;
	};
});
const $ZodAny = /*@__PURE__*/ $constructor("$ZodAny", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.parse = (payload) => payload;
});
const $ZodUnknown = /*@__PURE__*/ $constructor("$ZodUnknown", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.parse = (payload) => payload;
});
const $ZodNever = /*@__PURE__*/ $constructor("$ZodNever", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.parse = (payload, _ctx) => {
		payload.issues.push({
			expected: "never",
			code: "invalid_type",
			input: payload.value,
			inst
		});
		return payload;
	};
});
const $ZodDate = /*@__PURE__*/ $constructor("$ZodDate", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.parse = (payload, _ctx) => {
		if (def.coerce) try {
			payload.value = new Date(payload.value);
		} catch (_err) {}
		const input = payload.value;
		const isDate = input instanceof Date;
		if (isDate && !Number.isNaN(input.getTime())) return payload;
		payload.issues.push({
			expected: "date",
			code: "invalid_type",
			input,
			...isDate ? { received: "Invalid Date" } : {},
			inst
		});
		return payload;
	};
});
function handleArrayResult(result, final, index) {
	if (result.issues.length) final.issues.push(...prefixIssues(index, result.issues));
	final.value[index] = result.value;
}
const $ZodArray = /*@__PURE__*/ $constructor("$ZodArray", (inst, def) => {
	$ZodType.init(inst, def);
	const memo = globalConfig.memoizer;
	memo?.attach(inst);
	inst._zod.parse = (payload, ctx) => {
		const input = payload.value;
		if (!Array.isArray(input)) {
			payload.issues.push({
				expected: "array",
				code: "invalid_type",
				input,
				inst
			});
			return payload;
		}
		payload.value = memo ? memo.alloc(inst, payload, Array(input.length), ctx) : Array(input.length);
		const proms = [];
		for (let i = 0; i < input.length; i++) {
			const item = input[i];
			const result = def.element._zod.run({
				value: item,
				issues: []
			}, ctx);
			if (result instanceof Promise) proms.push(result.then((result) => handleArrayResult(result, payload, i)));
			else handleArrayResult(result, payload, i);
		}
		if (proms.length) return Promise.all(proms).then(() => payload);
		return payload;
	};
});
function handlePropertyResult(result, final, key, input, optin, optout) {
	const isPresent = key in input;
	const isOptionalOut = optout === "optional";
	if (!isPresent && isOptionalOut && optin === "optional") return;
	if (result.issues.length) {
		if (optin !== void 0 && isOptionalOut && !isPresent) return;
		final.issues.push(...prefixIssues(key, result.issues));
	}
	if (!isPresent && optin === void 0) {
		if (!result.issues.length) final.issues.push({
			code: "invalid_type",
			expected: "nonoptional",
			input: void 0,
			path: [key]
		});
		return;
	}
	if (result.value === void 0) {
		if (isPresent) final.value[key] = void 0;
	} else final.value[key] = result.value;
}
const NO_SYMBOL_KEYS = [];
function normalizeDef(def) {
	const keys = Object.keys(def.shape);
	const ownSymbols = Object.getOwnPropertySymbols(def.shape);
	const symbolKeys = ownSymbols.length ? ownSymbols : NO_SYMBOL_KEYS;
	const allKeys = symbolKeys.length ? [...keys, ...symbolKeys] : keys;
	for (const k of allKeys) if (!def.shape?.[k]?._zod?.traits?.has("$ZodType")) throw new Error(`Invalid element at key "${String(k)}": expected a Zod schema`);
	const okeys = optionalKeys(def.shape);
	return {
		...def,
		allKeys,
		symbolKeys,
		keySet: new Set(keys),
		numKeys: keys.length,
		optionalKeys: new Set(okeys)
	};
}
function handleCatchall(proms, input, payload, ctx, def, inst) {
	const unrecognized = [];
	const keySet = def.keySet;
	const _catchall = def.catchall._zod;
	const t = _catchall.def.type;
	const optin = _catchall.optin;
	const optout = _catchall.optout;
	for (const key in input) {
		if (keySet.has(key)) continue;
		if (key === "__proto__") {
			if (t === "never") unrecognized.push(key);
			continue;
		}
		if (t === "never") {
			unrecognized.push(key);
			continue;
		}
		const r = _catchall.run({
			value: input[key],
			issues: []
		}, ctx);
		if (r instanceof Promise) proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, optin, optout)));
		else handlePropertyResult(r, payload, key, input, optin, optout);
	}
	if (unrecognized.length) payload.issues.push({
		code: "unrecognized_keys",
		keys: unrecognized,
		input,
		inst,
		continue: true
	});
	if (!proms.length) return payload;
	return Promise.all(proms).then(() => {
		return payload;
	});
}
const propShapes = /* @__PURE__ */ new WeakMap();
const $ZodObject = /*@__PURE__*/ $constructor("$ZodObject", (inst, def) => {
	$ZodType.init(inst, def);
	if (!Object.getOwnPropertyDescriptor(def, "shape")?.get) {
		const sh = def.shape;
		propShapes.set(def, sh);
		Object.defineProperty(def, "shape", { get: () => {
			const newSh = { ...sh };
			Object.defineProperty(def, "shape", { value: newSh });
			propShapes.set(def, newSh);
			return newSh;
		} });
	}
	const _normalized = cached(() => normalizeDef(def));
	defineLazyInternal(inst, "propValues", (zod) => {
		const shape = zod.def.shape;
		const propValues = {};
		for (const key in shape) {
			const field = shape[key]._zod;
			if (field.values) {
				if (!Object.prototype.hasOwnProperty.call(propValues, key)) assignProp(propValues, key, /* @__PURE__ */ new Set());
				for (const v of field.values) propValues[key].add(v);
				if (field.optin !== void 0) propValues[key].add(void 0);
			}
		}
		return propValues;
	});
	const isObject$1 = isObject;
	const catchall = def.catchall;
	let value;
	const memo = globalConfig.memoizer;
	memo?.attach(inst);
	inst._zod.parse = (payload, ctx) => {
		value ?? (value = _normalized.value);
		const input = payload.value;
		if (!isObject$1(input)) {
			payload.issues.push({
				expected: "object",
				code: "invalid_type",
				input,
				inst
			});
			return payload;
		}
		payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
		const proms = [];
		const shape = value.shape;
		for (const key of value.allKeys) {
			if (key === "__proto__") continue;
			const el = shape[key];
			const optin = el._zod.optin;
			const optout = el._zod.optout;
			const r = el._zod.run({
				value: input[key],
				issues: []
			}, ctx);
			if (r instanceof Promise) proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, optin, optout)));
			else handlePropertyResult(r, payload, key, input, optin, optout);
		}
		if (!catchall) return proms.length ? Promise.all(proms).then(() => payload) : payload;
		return handleCatchall(proms, input, payload, ctx, _normalized.value, inst);
	};
});
const $ZodObjectJIT = /*@__PURE__*/ $constructor("$ZodObjectJIT", (inst, def) => {
	$ZodObject.init(inst, def);
	const superParse = inst._zod.parse;
	const _normalized = cached(() => normalizeDef(def));
	const memo = globalConfig.memoizer;
	const generateFastpass = (shape) => {
		const normalized = _normalized.value;
		const syms = normalized.symbolKeys;
		const doc = new Doc(["payload", "ctx"], {
			shape,
			inst,
			memo,
			syms
		});
		const parseStr = (k) => `shape[${k}]._zod.run({ value: input[${k}], issues: [] }, ctx)`;
		const prefixStr = (id, k) => `
          for (let i = 0; i < ${id}.issues.length; i++) {
            const iss = ${id}.issues[i];
            iss.path = iss.path ? [${k}, ...iss.path] : [${k}];
            payload.issues.push(iss);
          }`;
		doc.write(`const input = payload.value;`);
		const ids = Object.create(null);
		let counter = 0;
		for (const key of normalized.allKeys) ids[key] = `key_${counter++}`;
		doc.write(memo ? `const newResult = memo.alloc(inst, payload, {}, ctx);` : `const newResult = {};`);
		for (const key of normalized.allKeys) {
			if (key === "__proto__") continue;
			const id = ids[key];
			const k = typeof key === "symbol" ? `syms[${syms.indexOf(key)}]` : esc(key);
			const isPresent = `${k} in input`;
			const schema = shape[key];
			const optin = schema?._zod?.optin;
			const isOptionalIn = optin !== void 0;
			const isOptionalOut = schema?._zod?.optout === "optional";
			doc.write(`const ${id} = ${parseStr(k)};`);
			if (isOptionalIn && isOptionalOut) {
				const assign = optin === "optional" ? `${id}_present` : `${id}.value !== undefined || ${id}_present`;
				doc.write(`
        const ${id}_present = ${isPresent};
        if (!${id}.issues.length || ${id}_present) {
          if (${id}.issues.length) {${prefixStr(id, k)}
          }

          if (${assign}) {
            newResult[${k}] = ${id}.value;
          }
        }

      `);
			} else if (!isOptionalIn) doc.write(`
        const ${id}_present = ${isPresent};
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
        if (!${id}_present && !${id}.issues.length) {
          payload.issues.push({
            code: "invalid_type",
            expected: "nonoptional",
            input: undefined,
            path: [${k}]
          });
        }

        if (${id}_present) {
          newResult[${k}] = ${id}.value;
        }

      `);
			else doc.write(`
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
        
        if (${id}.value === undefined) {
          if (${isPresent}) {
            newResult[${k}] = undefined;
          }
        } else {
          newResult[${k}] = ${id}.value;
        }

      `);
		}
		doc.write(`payload.value = newResult;`);
		doc.write(`return payload;`);
		return doc.compile();
	};
	let fastpass;
	const isObject$2 = isObject;
	const jit = !globalConfig.jitless;
	const fastEnabled = jit && allowsEval.value;
	const catchall = def.catchall;
	let value;
	inst._zod.parse = (payload, ctx) => {
		value ?? (value = _normalized.value);
		const input = payload.value;
		if (!isObject$2(input)) {
			payload.issues.push({
				expected: "object",
				code: "invalid_type",
				input,
				inst
			});
			return payload;
		}
		if (jit && fastEnabled && ctx?.async === false && ctx.jitless !== true) {
			if (!fastpass) fastpass = generateFastpass(def.shape);
			payload = fastpass(payload, ctx);
			if (!catchall) return payload;
			return handleCatchall([], input, payload, ctx, value, inst);
		}
		return superParse(payload, ctx);
	};
});
function handleUnionResults(results, final, inst, ctx) {
	for (const result of results) if (result.issues.length === 0) {
		final.value = result.value;
		return final;
	}
	const nonaborted = results.filter((r) => !aborted(r));
	if (nonaborted.length === 1) {
		final.value = nonaborted[0].value;
		return nonaborted[0];
	}
	final.issues.push({
		code: "invalid_union",
		input: final.value,
		inst,
		errors: results.map((result) => result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
	});
	return final;
}
const $ZodUnion = /*@__PURE__*/ $constructor("$ZodUnion", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "optin", (zod) => zod.def.options.some((o) => o._zod.optin === "defaulted") ? "defaulted" : zod.def.options.some((o) => o._zod.optin !== void 0) ? "optional" : void 0);
	defineLazyInternal(inst, "optout", (zod) => zod.def.options.some((o) => o._zod.optout === "optional") ? "optional" : void 0);
	defineLazyInternal(inst, "values", (zod) => {
		if (zod.def.options.every((o) => o._zod.values)) return new Set(zod.def.options.flatMap((option) => Array.from(option._zod.values)));
	});
	defineLazyInternal(inst, "pattern", (zod) => {
		if (zod.def.options.every((o) => o._zod.pattern)) {
			const patterns = zod.def.options.map((o) => o._zod.pattern);
			return new RegExp(`^(${patterns.map((p) => cleanRegex(p.source)).join("|")})$`);
		}
	});
	const first = def.options.length === 1 ? def.options[0]._zod.run : null;
	inst._zod.parse = (payload, ctx) => {
		if (first) return first(payload, ctx);
		let async = false;
		const results = [];
		for (const option of def.options) {
			const result = option._zod.run({
				value: payload.value,
				issues: []
			}, ctx);
			if (result instanceof Promise) {
				results.push(result);
				async = true;
			} else {
				if (result.issues.length === 0) return result;
				results.push(result);
			}
		}
		if (!async) return handleUnionResults(results, payload, inst, ctx);
		return Promise.all(results).then((results) => {
			return handleUnionResults(results, payload, inst, ctx);
		});
	};
});
const $ZodDiscriminatedUnion = /*@__PURE__*/ $constructor("$ZodDiscriminatedUnion", (inst, def) => {
	def.inclusive = false;
	$ZodUnion.init(inst, def);
	const _super = inst._zod.parse;
	defineLazyInternal(inst, "propValues", (zod) => {
		const propValues = {};
		for (const option of zod.def.options) {
			const pv = option._zod.propValues;
			if (!pv || Object.keys(pv).length === 0) throw new Error(`Invalid discriminated union option at index "${zod.def.options.indexOf(option)}"`);
			for (const [k, v] of Object.entries(pv)) {
				if (!Object.prototype.hasOwnProperty.call(propValues, k)) assignProp(propValues, k, /* @__PURE__ */ new Set());
				for (const val of v) propValues[k].add(val);
			}
		}
		return propValues;
	});
	def.options.forEach((option, i) => {
		const propShape = propShapes.get(option._zod.def);
		if (propShape && !Object.prototype.hasOwnProperty.call(propShape, def.discriminator)) throw new Error(`Invalid discriminated union option at index "${i}"`);
	});
	const disc = cached(() => {
		const opts = def.options;
		const map = /* @__PURE__ */ new Map();
		for (const o of opts) {
			const values = o._zod.propValues?.[def.discriminator];
			if (!values || values.size === 0) throw new Error(`Invalid discriminated union option at index "${def.options.indexOf(o)}"`);
			for (const v of values) {
				if (map.has(v)) throw new Error(`Duplicate discriminator value "${String(v)}"`);
				map.set(v, o);
			}
		}
		return map;
	});
	inst._zod.parse = (payload, ctx) => {
		const input = payload.value;
		if (!isObject(input)) {
			payload.issues.push({
				code: "invalid_type",
				expected: "object",
				input,
				inst
			});
			return payload;
		}
		const opt = disc.value.get(input?.[def.discriminator]);
		if (opt) return opt._zod.run(payload, ctx);
		if (def.unionFallback || ctx.direction === "backward") return _super(payload, ctx);
		payload.issues.push({
			code: "invalid_union",
			errors: [],
			note: "No matching discriminator",
			discriminator: def.discriminator,
			options: Array.from(disc.value.keys()),
			input,
			path: [def.discriminator],
			inst
		});
		return payload;
	};
});
const $ZodIntersection = /*@__PURE__*/ $constructor("$ZodIntersection", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.parse = (payload, ctx) => {
		const input = payload.value;
		const left = def.left._zod.run({
			value: input,
			issues: []
		}, ctx);
		const right = def.right._zod.run({
			value: input,
			issues: []
		}, ctx);
		if (left instanceof Promise || right instanceof Promise) return Promise.all([left, right]).then(([left, right]) => {
			return handleIntersectionResults(payload, left, right);
		});
		return handleIntersectionResults(payload, left, right);
	};
});
function mergeValues(a, b) {
	if (a === b) return {
		valid: true,
		data: a
	};
	if (a instanceof Date && b instanceof Date && +a === +b) return {
		valid: true,
		data: a
	};
	if (isPlainObject(a) && isPlainObject(b)) {
		const bKeys = Object.keys(b);
		const sharedKeys = Object.keys(a).filter((key) => bKeys.indexOf(key) !== -1);
		const newObj = {
			...a,
			...b
		};
		if (Object.prototype.hasOwnProperty.call(newObj, "__proto__")) delete newObj.__proto__;
		for (const key of sharedKeys) {
			if (key === "__proto__") continue;
			const sharedValue = mergeValues(a[key], b[key]);
			if (!sharedValue.valid) return {
				valid: false,
				mergeErrorPath: [key, ...sharedValue.mergeErrorPath]
			};
			newObj[key] = sharedValue.data;
		}
		return {
			valid: true,
			data: newObj
		};
	}
	if (Array.isArray(a) && Array.isArray(b)) {
		if (a.length !== b.length) return {
			valid: false,
			mergeErrorPath: []
		};
		const newArray = [];
		for (let index = 0; index < a.length; index++) {
			const itemA = a[index];
			const itemB = b[index];
			const sharedValue = mergeValues(itemA, itemB);
			if (!sharedValue.valid) return {
				valid: false,
				mergeErrorPath: [index, ...sharedValue.mergeErrorPath]
			};
			newArray.push(sharedValue.data);
		}
		return {
			valid: true,
			data: newArray
		};
	}
	return {
		valid: false,
		mergeErrorPath: []
	};
}
function handleIntersectionResults(result, left, right) {
	const unrecKeys = /* @__PURE__ */ new Map();
	let unrecIssue;
	const keyIssues = /* @__PURE__ */ new Map();
	const collect = (iss, side) => {
		let keys;
		if (iss.code === "unrecognized_keys" && !iss.path?.length) {
			unrecIssue ?? (unrecIssue = iss);
			keys = iss.keys;
		} else if (iss.code === "invalid_key" && iss.origin === "record" && iss.path?.length === 1) {
			const k = String(iss.path[0]);
			if (!keyIssues.has(k)) keyIssues.set(k, iss);
			keys = [k];
		} else return false;
		for (const k of keys) {
			if (!unrecKeys.has(k)) unrecKeys.set(k, {});
			unrecKeys.get(k)[side] = true;
		}
		return true;
	};
	for (const iss of left.issues) if (!collect(iss, "l")) result.issues.push(iss);
	for (const iss of right.issues) if (!collect(iss, "r")) result.issues.push(iss);
	const bothKeys = [...unrecKeys].filter(([, f]) => f.l && f.r).map(([k]) => k);
	if (bothKeys.length) {
		const aggregated = unrecIssue ? bothKeys.filter((k) => unrecIssue.keys.includes(k)) : [];
		if (aggregated.length) result.issues.push({
			...unrecIssue,
			keys: aggregated
		});
		for (const k of bothKeys) if (!aggregated.includes(k) && keyIssues.has(k)) result.issues.push(keyIssues.get(k));
	}
	const merged = mergeValues(left.value, right.value);
	if (!merged.valid) {
		if (aborted(result)) return result;
		throw new Error(`Unmergable intersection. Error path: ${JSON.stringify(merged.mergeErrorPath)}`);
	}
	result.value = merged.data;
	return result;
}
const $ZodRecord = /*@__PURE__*/ $constructor("$ZodRecord", (inst, def) => {
	$ZodType.init(inst, def);
	const memo = globalConfig.memoizer;
	memo?.attach(inst);
	inst._zod.parse = (payload, ctx) => {
		const input = payload.value;
		if (!isPlainObject(input)) {
			payload.issues.push({
				expected: "record",
				code: "invalid_type",
				input,
				inst
			});
			return payload;
		}
		const proms = [];
		const values = def.keyType._zod.values;
		if (values && !def.partial) {
			payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
			const recordKeys = /* @__PURE__ */ new Set();
			for (const key of values) if (typeof key === "string" || typeof key === "number" || typeof key === "symbol") {
				recordKeys.add(typeof key === "number" ? key.toString() : key);
				if (key === "__proto__") continue;
				const keyResult = def.keyType._zod.run({
					value: key,
					issues: []
				}, ctx);
				if (keyResult instanceof Promise) throw new Error("Async schemas not supported in object keys currently");
				if (keyResult.issues.length) {
					payload.issues.push({
						code: "invalid_key",
						origin: "record",
						issues: keyResult.issues.map((iss) => finalizeIssue(iss, ctx, config())),
						input: key,
						path: [key],
						inst
					});
					continue;
				}
				const outKey = keyResult.value;
				if (outKey === "__proto__") continue;
				const result = def.valueType._zod.run({
					value: input[key],
					issues: []
				}, ctx);
				if (result instanceof Promise) proms.push(result.then((result) => {
					if (result.issues.length) payload.issues.push(...prefixIssues(key, result.issues));
					payload.value[outKey] = result.value;
				}));
				else {
					if (result.issues.length) payload.issues.push(...prefixIssues(key, result.issues));
					payload.value[outKey] = result.value;
				}
			}
			let unrecognized;
			for (const key in input) if (!recordKeys.has(key)) {
				if (def.mode === "loose") {
					if (key === "__proto__") continue;
					payload.value[key] = input[key];
				} else {
					unrecognized = unrecognized ?? [];
					unrecognized.push(key);
				}
			}
			if (unrecognized && unrecognized.length > 0) payload.issues.push({
				code: "unrecognized_keys",
				input,
				inst,
				keys: unrecognized,
				continue: true
			});
		} else {
			payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
			let unrecognized;
			for (const key of Reflect.ownKeys(input)) {
				if (key === "__proto__") continue;
				if (!Object.prototype.propertyIsEnumerable.call(input, key)) continue;
				let keyResult = def.keyType._zod.run({
					value: key,
					issues: []
				}, ctx);
				if (keyResult instanceof Promise) throw new Error("Async schemas not supported in object keys currently");
				if (typeof key === "string" && number$2.test(key) && keyResult.issues.length) {
					const retryResult = def.keyType._zod.run({
						value: Number(key),
						issues: []
					}, ctx);
					if (retryResult instanceof Promise) throw new Error("Async schemas not supported in object keys currently");
					if (retryResult.issues.length === 0) keyResult = retryResult;
				}
				if (keyResult.issues.length) {
					if (def.mode === "loose") payload.value[key] = input[key];
					else if (values) {
						unrecognized = unrecognized ?? [];
						unrecognized.push(key);
					} else payload.issues.push({
						code: "invalid_key",
						origin: "record",
						issues: keyResult.issues.map((iss) => finalizeIssue(iss, ctx, config())),
						input: key,
						path: [key],
						inst
					});
					continue;
				}
				const outKey = keyResult.value;
				if (outKey === "__proto__") continue;
				const result = def.valueType._zod.run({
					value: input[key],
					issues: []
				}, ctx);
				if (result instanceof Promise) proms.push(result.then((result) => {
					if (result.issues.length) payload.issues.push(...prefixIssues(key, result.issues));
					payload.value[outKey] = result.value;
				}));
				else {
					if (result.issues.length) payload.issues.push(...prefixIssues(key, result.issues));
					payload.value[outKey] = result.value;
				}
			}
			if (unrecognized && unrecognized.length > 0) payload.issues.push({
				code: "unrecognized_keys",
				input,
				inst,
				keys: unrecognized,
				continue: true
			});
		}
		if (proms.length) return Promise.all(proms).then(() => payload);
		return payload;
	};
});
const $ZodEnum = /*@__PURE__*/ $constructor("$ZodEnum", (inst, def) => {
	$ZodType.init(inst, def);
	const values = getEnumValues(def.entries);
	const valuesSet = new Set(values);
	inst._zod.values = valuesSet;
	const patternValues = values.filter((k) => propertyKeyTypes.has(typeof k));
	inst._zod.pattern = new RegExp(patternValues.length ? `^(${patternValues.map((o) => escapeRegex(o.toString())).join("|")})$` : "^[^\\s\\S]$");
	inst._zod.parse = (payload, _ctx) => {
		const input = payload.value;
		if (valuesSet.has(input)) return payload;
		payload.issues.push({
			code: "invalid_value",
			values,
			input,
			inst
		});
		return payload;
	};
});
const $ZodLiteral = /*@__PURE__*/ $constructor("$ZodLiteral", (inst, def) => {
	$ZodType.init(inst, def);
	const values = new Set(def.values);
	inst._zod.values = values;
	inst._zod.pattern = new RegExp(def.values.length ? `^(${def.values.map((o) => typeof o === "string" ? escapeRegex(o) : o ? escapeRegex(o.toString()) : String(o)).join("|")})$` : "^[^\\s\\S]$");
	inst._zod.parse = (payload, _ctx) => {
		const input = payload.value;
		if (values.has(input)) return payload;
		payload.issues.push({
			code: "invalid_value",
			values: def.values,
			input,
			inst
		});
		return payload;
	};
});
const $ZodTransform = /*@__PURE__*/ $constructor("$ZodTransform", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.optin = "optional";
	globalConfig.memoizer?.guard(inst);
	inst._zod.parse = (payload, ctx) => {
		if (ctx.direction === "backward") throw new $ZodEncodeError(inst.constructor.name);
		const _out = def.transform(payload.value, payload);
		if (ctx.async) return (_out instanceof Promise ? _out : Promise.resolve(_out)).then((output) => {
			payload.value = output;
			return payload;
		});
		if (_out instanceof Promise) throw new $ZodAsyncError();
		payload.value = _out;
		return payload;
	};
});
function handleOptionalResult(payload, result) {
	payload.value = result.issues.length ? void 0 : result.value;
	return payload;
}
const $ZodOptional = /*@__PURE__*/ $constructor("$ZodOptional", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
	inst._zod.optout = "optional";
	defineLazyInternal(inst, "values", (zod) => {
		const values = zod.def.innerType._zod.values;
		return values ? /* @__PURE__ */ new Set([...values, void 0]) : void 0;
	});
	defineLazyInternal(inst, "pattern", (zod) => {
		const pattern = zod.def.innerType._zod.pattern;
		return pattern ? new RegExp(`^(${cleanRegex(pattern.source)})?$`) : void 0;
	});
	inst._zod.parse = (payload, ctx) => {
		if (payload.value === void 0) {
			if (def.innerType._zod.optin !== "defaulted") return payload;
			const result = def.innerType._zod.run({
				value: payload.value,
				issues: []
			}, ctx);
			if (result instanceof Promise) return result.then((result) => handleOptionalResult(payload, result));
			return handleOptionalResult(payload, result);
		}
		return def.innerType._zod.run(payload, ctx);
	};
});
const $ZodExactOptional = /*@__PURE__*/ $constructor("$ZodExactOptional", (inst, def) => {
	$ZodOptional.init(inst, def);
	defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
	defineLazyInternal(inst, "pattern", (zod) => zod.def.innerType._zod.pattern);
	inst._zod.parse = (payload, ctx) => {
		return def.innerType._zod.run(payload, ctx);
	};
});
const $ZodNullable = /*@__PURE__*/ $constructor("$ZodNullable", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin);
	defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
	defineLazyInternal(inst, "pattern", (zod) => {
		const pattern = zod.def.innerType._zod.pattern;
		return pattern ? new RegExp(`^(${cleanRegex(pattern.source)}|null)$`) : void 0;
	});
	defineLazyInternal(inst, "values", (zod) => {
		return zod.def.innerType._zod.values ? /* @__PURE__ */ new Set([...zod.def.innerType._zod.values, null]) : void 0;
	});
	inst._zod.parse = (payload, ctx) => {
		if (payload.value === null) return payload;
		return def.innerType._zod.run(payload, ctx);
	};
});
const $ZodDefault = /*@__PURE__*/ $constructor("$ZodDefault", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.optin = "defaulted";
	defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
	inst._zod.parse = (payload, ctx) => {
		if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
		if (payload.value === void 0) {
			payload.value = def.defaultValue;
			/**
			* $ZodDefault returns the default value immediately in forward direction.
			* It doesn't pass the default value into the validator ("prefault"). There's no reason to pass the default value through validation. The validity of the default is enforced by TypeScript statically. Otherwise, it's the responsibility of the user to ensure the default is valid. In the case of pipes with divergent in/out types, you can specify the default on the `in` schema of your ZodPipe to set a "prefault" for the pipe.   */
			return payload;
		}
		const result = def.innerType._zod.run(payload, ctx);
		if (result instanceof Promise) return result.then((result) => handleDefaultResult(result, def));
		return handleDefaultResult(result, def);
	};
});
function handleDefaultResult(payload, def) {
	if (payload.value === void 0) payload.value = def.defaultValue;
	return payload;
}
const $ZodPrefault = /*@__PURE__*/ $constructor("$ZodPrefault", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.optin = "defaulted";
	defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
	inst._zod.parse = (payload, ctx) => {
		if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
		if (payload.value === void 0) payload.value = def.defaultValue;
		return def.innerType._zod.run(payload, ctx);
	};
});
const $ZodNonOptional = /*@__PURE__*/ $constructor("$ZodNonOptional", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "values", (zod) => {
		const v = zod.def.innerType._zod.values;
		return v ? new Set([...v].filter((x) => x !== void 0)) : void 0;
	});
	inst._zod.parse = (payload, ctx) => {
		const result = def.innerType._zod.run(payload, ctx);
		if (result instanceof Promise) return result.then((result) => handleNonOptionalResult(result, inst));
		return handleNonOptionalResult(result, inst);
	};
});
function handleNonOptionalResult(payload, inst) {
	if (!payload.issues.length && payload.value === void 0) payload.issues.push({
		code: "invalid_type",
		expected: "nonoptional",
		input: payload.value,
		inst
	});
	return payload;
}
function handleCatchResult(payload, result, def, ctx) {
	if (!result.issues.length) {
		payload.value = result.value;
		if (result.memo) payload.memo = true;
		return payload;
	}
	payload.value = def.catchValue({
		...result,
		value: payload.value,
		error: { issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config())) },
		input: payload.value
	});
	return payload;
}
const $ZodCatch = /*@__PURE__*/ $constructor("$ZodCatch", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
	defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
	defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
	inst._zod.parse = (payload, ctx) => {
		if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
		const result = def.innerType._zod.run({
			value: payload.value,
			issues: []
		}, ctx);
		if (result instanceof Promise) return result.then((result) => handleCatchResult(payload, result, def, ctx));
		return handleCatchResult(payload, result, def, ctx);
	};
});
const $ZodPipe = /*@__PURE__*/ $constructor("$ZodPipe", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "values", (zod) => zod.def.in._zod.values);
	defineLazyInternal(inst, "optin", (zod) => zod.def.in._zod.optin);
	defineLazyInternal(inst, "optout", (zod) => zod.def.out._zod.optout);
	defineLazyInternal(inst, "propValues", (zod) => zod.def.in._zod.propValues);
	inst._zod.parse = (payload, ctx) => {
		if (ctx.direction === "backward") {
			const right = def.out._zod.run(payload, ctx);
			if (right instanceof Promise) return right.then((right) => handlePipeResult(right, def.in, ctx));
			return handlePipeResult(right, def.in, ctx);
		}
		const left = def.in._zod.run(payload, ctx);
		if (left instanceof Promise) return left.then((left) => handlePipeResult(left, def.out, ctx));
		return handlePipeResult(left, def.out, ctx);
	};
});
function handlePipeResult(left, next, ctx) {
	if (left.issues.some((iss) => iss.code !== "unrecognized_keys")) {
		left.aborted = true;
		return left;
	}
	return next._zod.run({
		value: left.value,
		issues: left.issues
	}, ctx);
}
const $ZodPreprocess = /*@__PURE__*/ $constructor("$ZodPreprocess", (inst, def) => {
	$ZodPipe.init(inst, def);
});
const $ZodReadonly = /*@__PURE__*/ $constructor("$ZodReadonly", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "propValues", (zod) => zod.def.innerType._zod.propValues);
	defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
	defineLazyInternal(inst, "optin", (zod) => zod.def.innerType?._zod?.optin);
	defineLazyInternal(inst, "optout", (zod) => zod.def.innerType?._zod?.optout);
	inst._zod.parse = (payload, ctx) => {
		if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
		const result = def.innerType._zod.run(payload, ctx);
		if (result instanceof Promise) return result.then(handleReadonlyResult);
		return handleReadonlyResult(result);
	};
});
function handleReadonlyResult(payload) {
	if (!payload.memo) payload.value = Object.freeze(payload.value);
	return payload;
}
const $ZodTemplateLiteral = /*@__PURE__*/ $constructor("$ZodTemplateLiteral", (inst, def) => {
	$ZodType.init(inst, def);
	const regexParts = [];
	for (const part of def.parts) if (typeof part === "object" && part !== null) {
		if (!part._zod.pattern) throw new Error(`Invalid template literal part, no pattern found: ${[...part._zod.traits].shift()}`);
		const source = part._zod.pattern instanceof RegExp ? part._zod.pattern.source : part._zod.pattern;
		if (!source) throw new Error(`Invalid template literal part: ${part._zod.traits}`);
		const start = source.startsWith("^") ? 1 : 0;
		const end = source.endsWith("$") ? source.length - 1 : source.length;
		regexParts.push(source.slice(start, end));
	} else if (part === null || primitiveTypes.has(typeof part)) regexParts.push(escapeRegex(`${part}`));
	else throw new Error(`Invalid template literal part: ${part}`);
	inst._zod.pattern = new RegExp(`^${regexParts.join("")}$`);
	inst._zod.parse = (payload, _ctx) => {
		if (typeof payload.value !== "string") {
			payload.issues.push({
				input: payload.value,
				inst,
				expected: "string",
				code: "invalid_type"
			});
			return payload;
		}
		inst._zod.pattern.lastIndex = 0;
		if (!inst._zod.pattern.test(payload.value)) {
			payload.issues.push({
				input: payload.value,
				inst,
				code: "invalid_format",
				format: def.format ?? "template_literal",
				pattern: inst._zod.pattern.source
			});
			return payload;
		}
		return payload;
	};
});
const $ZodLazy = /*@__PURE__*/ $constructor("$ZodLazy", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazy(inst._zod, "innerType", () => {
		const d = def;
		if (!d._cachedInner) d._cachedInner = def.getter();
		return d._cachedInner;
	});
	defineLazyInternal(inst, "pattern", (zod) => zod.innerType?._zod?.pattern);
	defineLazyInternal(inst, "propValues", (zod) => zod.innerType?._zod?.propValues);
	defineLazyInternal(inst, "optin", (zod) => zod.innerType?._zod?.optin ?? void 0);
	defineLazyInternal(inst, "optout", (zod) => zod.innerType?._zod?.optout ?? void 0);
	inst._zod.parse = (payload, ctx) => {
		return inst._zod.innerType._zod.run(payload, ctx);
	};
});
const $ZodCustom = /*@__PURE__*/ $constructor("$ZodCustom", (inst, def) => {
	$ZodCheck.init(inst, def);
	$ZodType.init(inst, def);
	inst._zod.parse = (payload, _) => {
		return payload;
	};
	inst._zod.check = (payload) => {
		const input = payload.value;
		const r = def.fn(input);
		if (r instanceof Promise) return r.then((r) => handleRefineResult(r, payload, input, inst));
		handleRefineResult(r, payload, input, inst);
	};
});
function handleRefineResult(result, payload, input, inst) {
	if (!result) {
		const _iss = {
			code: "custom",
			input,
			inst,
			path: [...inst._zod.def.path ?? []],
			continue: !inst._zod.def.abort
		};
		if (inst._zod.def.params) _iss.params = inst._zod.def.params;
		payload.issues.push(issue(_iss));
	}
}
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/memoizer.js
var $ZodCyclicError = class extends Error {
	constructor() {
		super(`Cannot parse a reference cycle that closes through a transform`);
		this.name = "ZodCyclicError";
	}
};
/** Keyed off the context object every schema in one parse call already shares. */
const STATE = "~memo";
const NO_ISSUES = [];
function cloneIssues(issues) {
	return issues.map((iss) => iss.path ? {
		...iss,
		path: iss.path.slice()
	} : { ...iss });
}
const recursive = /*@__PURE__*/ new WeakMap();
/** Whether this schema's subtree contains a cycle, so one parse can re-enter it. */
function isRecursive(inst, stack) {
	const cached = recursive.get(inst);
	if (cached !== void 0) return cached;
	if (stack.has(inst)) return true;
	stack.add(inst);
	let result = false;
	const check = (child) => {
		if (!result && child?._zod && isRecursive(child, stack)) result = true;
	};
	const def = inst._zod.def;
	switch (def.type) {
		case "object":
			for (const key of Reflect.ownKeys(def.shape)) check(def.shape[key]);
			check(def.catchall);
			break;
		case "array":
			check(def.element);
			break;
		case "tuple":
			for (const el of def.items) check(el);
			check(def.rest);
			break;
		case "record":
		case "map":
			check(def.keyType);
			check(def.valueType);
			break;
		case "set":
			check(def.valueType);
			break;
		case "union":
			for (const el of def.options) check(el);
			break;
		case "intersection":
			check(def.left);
			check(def.right);
			break;
		case "optional":
		case "nullable":
		case "default":
		case "prefault":
		case "catch":
		case "readonly":
		case "nonoptional":
		case "promise":
		case "success":
			check(def.innerType);
			break;
		case "pipe":
			check(def.in);
			check(def.out);
			break;
		case "function":
			check(def.input);
			check(def.output);
			break;
		case "lazy":
			check(inst._zod.innerType);
			break;
		case "template_literal":
		case "string":
		case "number":
		case "int":
		case "boolean":
		case "bigint":
		case "symbol":
		case "undefined":
		case "null":
		case "void":
		case "never":
		case "any":
		case "unknown":
		case "date":
		case "nan":
		case "enum":
		case "literal":
		case "file":
		case "transform":
		case "custom": break;
		default: for (const key in def) {
			const desc = Object.getOwnPropertyDescriptor(def, key);
			if (!desc || desc.get) continue;
			const value = desc.value;
			if (!value || typeof value !== "object") continue;
			if (value._zod) check(value);
			else if (Array.isArray(value)) for (const el of value) check(el);
		}
	}
	stack.delete(inst);
	recursive.set(inst, result);
	return result;
}
/**
* Whether one parse can re-enter this schema, i.e. its subtree contains a cycle.
* Exported for `z.compile`, which refuses to compile such a schema: cycle
* breaking is driven from here off state keyed on the parse context, and a
* generated fast path has no context to key on.
*/
function isRecursiveSchema(inst) {
	return isRecursive(inst, /* @__PURE__ */ new Set());
}
function bucketFor(state, inst) {
	let bucket = state.buckets.get(inst);
	if (!bucket) {
		bucket = /* @__PURE__ */ new Map();
		state.buckets.set(inst, bucket);
	}
	return bucket;
}
let handoff;
const open = [];
const memo = {
	alloc(_inst, payload, empty) {
		const bucket = handoff;
		if (!bucket) return empty;
		handoff = void 0;
		const entry = {
			value: empty,
			issues: null
		};
		bucket.set(payload.value, entry);
		open.push(entry);
		return empty;
	},
	guard(inst) {
		var _a;
		(_a = inst._zod).deferred ?? (_a.deferred = []);
		inst._zod.deferred.push(() => {
			const base = inst._zod.parse;
			const wrapped = (payload, ctx) => {
				if (ctx.direction !== "backward" && isBackEdge(ctx, payload.value)) throw new $ZodCyclicError();
				return base(payload, ctx);
			};
			inst._zod.parse = wrapped;
			if (inst._zod.run === base) inst._zod.run = wrapped;
		});
	},
	attach(inst) {
		var _a;
		let isRecursiveInst;
		let lastCtx;
		let lastBucket;
		(_a = inst._zod).deferred ?? (_a.deferred = []);
		inst._zod.deferred.push(() => {
			const base = inst._zod.parse;
			const wrapped = (payload, ctx) => {
				if (isRecursiveInst === void 0) {
					isRecursiveInst = isRecursive(inst, /* @__PURE__ */ new Set());
					if (!isRecursiveInst) {
						inst._zod.parse = base;
						if (inst._zod.run === wrapped) inst._zod.run = base;
						return base(payload, ctx);
					}
				}
				const input = payload.value;
				if (input === null || typeof input !== "object") return base(payload, ctx);
				let state = ctx[STATE];
				if (!state) {
					state = {
						buckets: /* @__PURE__ */ new Map(),
						backEdges: void 0
					};
					ctx[STATE] = state;
				}
				let bucket;
				if (lastCtx === ctx) bucket = lastBucket;
				else {
					bucket = bucketFor(state, inst);
					lastCtx = ctx;
					lastBucket = bucket;
				}
				const hit = bucket.get(input);
				if (hit) {
					payload.value = hit.value;
					if (hit.issues) {
						if (hit.issues.length) payload.issues.push(...cloneIssues(hit.issues));
					} else {
						payload.memo = true;
						state.backEdges ?? (state.backEdges = /* @__PURE__ */ new Set());
						state.backEdges.add(hit.value);
					}
					return payload;
				}
				handoff = bucket;
				const depth = open.length;
				const result = base(payload, ctx);
				handoff = void 0;
				const entry = open.length > depth ? open.pop() : void 0;
				if (result instanceof Promise) return result.then((r) => {
					if (entry) entry.issues = r.issues.length ? cloneIssues(r.issues) : NO_ISSUES;
					return r;
				});
				if (entry) entry.issues = result.issues.length ? cloneIssues(result.issues) : NO_ISSUES;
				return result;
			};
			inst._zod.parse = wrapped;
			if (inst._zod.run === base) inst._zod.run = wrapped;
		});
	}
};
/** The memoizer that gives containers cycle support. `zod` installs it by default; `zod/mini` opts in with `config({ memoizer: memoizer() })`. */
function memoizer() {
	return memo;
}
/** Whether this value is a node a back-edge resolved to before it finished. */
function isBackEdge(ctx, value) {
	const backEdges = ctx[STATE]?.backEdges;
	return backEdges !== void 0 && value !== null && typeof value === "object" && backEdges.has(value);
}
// ../../node_modules/@workflow/world/node_modules/zod/v4/locales/en.js
const error = () => {
	const Sizable = {
		string: {
			unit: "characters",
			verb: "to have"
		},
		file: {
			unit: "bytes",
			verb: "to have"
		},
		array: {
			unit: "items",
			verb: "to have"
		},
		set: {
			unit: "items",
			verb: "to have"
		},
		map: {
			unit: "entries",
			verb: "to have"
		}
	};
	function getSizing(origin) {
		return Sizable[origin] ?? null;
	}
	const FormatDictionary = {
		regex: "input",
		email: "email address",
		url: "URL",
		emoji: "emoji",
		uuid: "UUID",
		uuidv4: "UUIDv4",
		uuidv6: "UUIDv6",
		nanoid: "nanoid",
		guid: "GUID",
		cuid: "cuid",
		cuid2: "cuid2",
		ulid: "ULID",
		xid: "XID",
		ksuid: "KSUID",
		datetime: "ISO datetime",
		date: "ISO date",
		time: "ISO time",
		duration: "ISO duration",
		ipv4: "IPv4 address",
		ipv6: "IPv6 address",
		mac: "MAC address",
		cidrv4: "IPv4 range",
		cidrv6: "IPv6 range",
		base64: "base64-encoded string",
		base64url: "base64url-encoded string",
		json_string: "JSON string",
		e164: "E.164 number",
		credit_card: "credit card number",
		jwt: "JWT",
		template_literal: "input"
	};
	const TypeDictionary = { nan: "NaN" };
	function getTypeName(type, input) {
		if (type === "number" && typeof input === "number" && !Number.isFinite(input)) return String(input);
		return TypeDictionary[type] ?? type;
	}
	return (issue) => {
		switch (issue.code) {
			case "invalid_type": return `Invalid input: expected ${getTypeName(issue.expected)}, received ${getTypeName(parsedType(issue.input), issue.input)}`;
			case "invalid_value":
				if (issue.values.length === 1) return `Invalid input: expected ${stringifyPrimitive(issue.values[0])}`;
				return `Invalid option: expected one of ${joinValues(issue.values, "|")}`;
			case "too_big": {
				const adj = issue.exact ? "exactly " : issue.inclusive ? "<=" : "<";
				const sizing = getSizing(issue.origin);
				if (sizing) return `Too big: expected ${issue.origin ?? "value"} to have ${adj}${issue.maximum.toString()} ${sizing.unit ?? "elements"}`;
				return `Too big: expected ${issue.origin ?? "value"} to be ${adj}${issue.maximum.toString()}`;
			}
			case "too_small": {
				const adj = issue.exact ? "exactly " : issue.inclusive ? ">=" : ">";
				const sizing = getSizing(issue.origin);
				if (sizing) return `Too small: expected ${issue.origin} to have ${adj}${issue.minimum.toString()} ${sizing.unit}`;
				return `Too small: expected ${issue.origin} to be ${adj}${issue.minimum.toString()}`;
			}
			case "invalid_format": {
				const _issue = issue;
				if (_issue.format === "starts_with") return `Invalid string: must start with "${_issue.prefix}"`;
				if (_issue.format === "ends_with") return `Invalid string: must end with "${_issue.suffix}"`;
				if (_issue.format === "includes") return `Invalid string: must include "${_issue.includes}"`;
				if (_issue.format === "regex") return `Invalid string: must match pattern ${_issue.pattern}`;
				return `Invalid ${FormatDictionary[_issue.format] ?? issue.format}`;
			}
			case "not_multiple_of": return `Invalid number: must be a multiple of ${issue.divisor}`;
			case "unrecognized_keys": return `Unrecognized key${issue.keys.length > 1 ? "s" : ""}: ${joinValues(issue.keys, ", ")}`;
			case "invalid_key": return `Invalid key in ${issue.origin}`;
			case "invalid_union":
				if (issue.options && Array.isArray(issue.options) && issue.options.length > 0) return `Invalid discriminator value. Expected ${issue.options.map((o) => `'${o}'`).join(" | ")}`;
				if (issue.inclusive === false) return "Invalid input: more than one option matched";
				return "Invalid input";
			case "invalid_element": return `Invalid value in ${issue.origin}`;
			default: return `Invalid input`;
		}
	};
};
function en_default() {
	return { localeError: error() };
}
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/registries.js
var _a;
var $ZodRegistry = class {
	constructor() {
		this._map = /* @__PURE__ */ new WeakMap();
		this._idmap = /* @__PURE__ */ new Map();
	}
	add(schema, ..._meta) {
		const meta = _meta[0];
		this._map.set(schema, meta);
		if (meta && typeof meta === "object" && "id" in meta) this._idmap.set(meta.id, schema);
		return this;
	}
	clear() {
		this._map = /* @__PURE__ */ new WeakMap();
		this._idmap = /* @__PURE__ */ new Map();
		return this;
	}
	remove(schema) {
		const meta = this._map.get(schema);
		if (meta && typeof meta === "object" && "id" in meta) this._idmap.delete(meta.id);
		this._map.delete(schema);
		return this;
	}
	get(schema) {
		const p = schema._zod.parent;
		if (p) {
			const pm = { ...this.get(p) ?? {} };
			delete pm.id;
			const f = {
				...pm,
				...this._map.get(schema)
			};
			return Object.keys(f).length ? f : void 0;
		}
		return this._map.get(schema);
	}
	has(schema) {
		return this._map.has(schema);
	}
};
function registry() {
	return new $ZodRegistry();
}
(_a = globalThis).__zod_globalRegistry ?? (_a.__zod_globalRegistry = registry());
const globalRegistry = globalThis.__zod_globalRegistry;
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/compile.js
/** Sentinel value returned by the compiled fast path when validation fails. Internal. */
const INVALID = Symbol.for("zod.compile.invalid");
const FALLBACK_FLAG = Symbol.for("zod.compile.fallback");
/** Raised when the schema contains async refinements or transforms. Surfaces only under `compile(schema, { strict: true })`. */
var ZodCompileAsyncError = class extends Error {
	constructor(message = "z.compile does not support async refinements, transforms, or checks") {
		super(message);
		this.name = "ZodCompileAsyncError";
	}
};
/**
* Raised when the schema contains a feature whose semantics the fast path
* can't fully model. Both the shim in `zod/compile` and the default
* `compile()` fall back to the runtime parser for that schema; only
* `compile(schema, { strict: true })` lets it surface.
*/
var ZodCompileUnsupportedError = class extends Error {
	constructor(feature, islandable = true) {
		super(`z.compile does not support ${feature}; this schema must use the runtime parser`);
		this.name = "ZodCompileUnsupportedError";
		this.islandable = islandable;
	}
};
/**
* Build the validator `validate` calls: the same codegen as the parser with the output construction
* dropped. A schema the flag cannot express reuses the parser, which still answers correctly — it
* just builds a value nothing reads.
*/
function compileValidator(schema, parser) {
	try {
		return compileFn(schema, { assertOnly: true });
	} catch {
		return parser;
	}
}
/**
* AOT-compile a Zod schema. Returns a clone whose `_zod.run` calls a generated
* fast path first and falls back to the original runtime parser on failure.
*
* - Forward direction only. Backward (encode), async, and `skipChecks` paths
*   bypass the fast path and use the runtime directly.
* - Never throws. A schema the fast path can't model is returned unchanged and
*   keeps using the runtime parser. Pass `{ strict: true }` to get the refusal
*   as a thrown `ZodCompileUnsupportedError` / `ZodCompileAsyncError` instead.
* - The original schema is unchanged. The clone shares children by reference.
*/
function compile(schema, options) {
	try {
		const parser = compileFn(schema);
		const clone$1 = clone(schema);
		const liveRun = schema._zod.run;
		const originalRun = liveRun.__originalRun ?? liveRun;
		const wrapped = (payload, ctx) => {
			if (ctx?.async || ctx?.direction === "backward" || ctx?.skipChecks || ctx?.[FALLBACK_FLAG]) return originalRun(payload, ctx);
			if (ctx && isBackEdge(ctx, payload.value)) return originalRun(payload, ctx);
			const out = parser(payload.value);
			if (out !== INVALID) {
				payload.value = out;
				return payload;
			}
			if (ctx) ctx[FALLBACK_FLAG] = true;
			return originalRun(payload, ctx);
		};
		wrapped.__originalRun = originalRun;
		clone$1._zod.bag.fallbackRun = originalRun;
		clone$1._zod.bag.validator = compileValidator(schema, parser);
		clone$1._zod.run = wrapped;
		if (!liveRun.__originalRun) installCompiledUserMethods(clone$1, schema, parser);
		return clone$1;
	} catch (err) {
		if (options?.strict) throw err;
		return schema;
	}
}
function installCompiledUserMethods(target, source, parser) {
	const targetAny = target;
	const sourceAny = source;
	if (typeof sourceAny.safeParse === "function") {
		const originalSafeParse = sourceAny.safeParse;
		targetAny.safeParse = (data, params) => {
			const out = parser(data);
			if (out !== INVALID) return {
				success: true,
				data: out
			};
			return originalSafeParse(data, params);
		};
	}
	if (typeof sourceAny.parse === "function") {
		const originalParse = sourceAny.parse;
		targetAny.parse = (data, params) => {
			const out = parser(data);
			if (out !== INVALID) return out;
			return originalParse(data, params);
		};
	}
}
/**
* Generate the standalone compiled function: a parser by default, a validator under
* `assertOnly`. Returns either the parsed value, `true` where nothing reads the output,
* or the `INVALID` sentinel. Internal — consumers should use `compile()`.
*/
function compileFn(schema, options) {
	let recursive = true;
	try {
		recursive = isRecursiveSchema(schema);
	} catch {}
	if (recursive) throw new ZodCompileUnsupportedError("a schema whose subtree contains a reference cycle");
	const ctx = {
		constants: /* @__PURE__ */ new Map(),
		constantCounter: 0,
		varCounter: 0
	};
	const doc = new Doc(["input"]);
	const outputAccessor = generateCheck(doc, ctx, schema, "input", !options?.assertOnly);
	doc.write(outputAccessor === null ? `return true;` : `return ${outputAccessor};`);
	const constantNames = ["INVALID", ...ctx.constants.keys()];
	const constantValues = [INVALID, ...ctx.constants.values()];
	const code = doc.content.join("\n");
	const fullCode = options?.debug ? constantNames.length > 0 ? `// Constants: ${constantNames.join(", ")}\n${code}` : code : "";
	const F = Function;
	const factoryCode = `return (input) => {\n${code}\n}`;
	let fn;
	try {
		fn = new F(...constantNames, factoryCode)(...constantValues);
	} catch (err) {
		throw new ZodCompileUnsupportedError(`this schema (generated code failed to evaluate: ${err.message})`);
	}
	if (options?.debug) fn.code = fullCode;
	return fn;
}
function addConstant(ctx, value) {
	for (const [name, v] of ctx.constants) if (v === value) return name;
	const name = `c${ctx.constantCounter++}`;
	ctx.constants.set(name, value);
	return name;
}
function newVar(ctx) {
	return `v${ctx.varCounter++}`;
}
function runtimeRun(schema, value) {
	const result = schema._zod.run({
		value,
		issues: []
	}, {});
	if (result && typeof result.then === "function") return INVALID;
	const r = result;
	return r.issues.length === 0 ? r.value : INVALID;
}
function compileChild(doc, ctx, schema, accessor, needsValue = true) {
	const contentLen = doc.content.length;
	const constantCount = ctx.constants.size;
	const constantCounter = ctx.constantCounter;
	const varCounter = ctx.varCounter;
	try {
		return generateCheck(doc, ctx, schema, accessor, needsValue);
	} catch (err) {
		if (!(err instanceof ZodCompileUnsupportedError) || !err.islandable) throw err;
		doc.content.length = contentLen;
		if (ctx.constants.size > constantCount) {
			const trailing = Array.from(ctx.constants.keys()).slice(constantCount);
			for (const k of trailing) ctx.constants.delete(k);
		}
		ctx.constantCounter = constantCounter;
		ctx.varCounter = varCounter;
		return emitRuntimeIsland(doc, ctx, schema, accessor);
	}
}
function emitRuntimeIsland(doc, ctx, schema, accessor) {
	const schemaConst = addConstant(ctx, schema);
	const runConst = addConstant(ctx, runtimeRun);
	const outVar = newVar(ctx);
	doc.write(`const ${outVar} = ${runConst}(${schemaConst}, ${accessor});`);
	doc.write(`if (${outVar} === INVALID) return INVALID;`);
	return outVar;
}
const WHEN_DEFAULTED_CHECKS = /* @__PURE__ */ new Set([
	"max_size",
	"min_size",
	"size_equals",
	"max_length",
	"min_length",
	"length_equals"
]);
function generateChecks(doc, ctx, schema, accessor) {
	const schemaChecks = schema._zod.def.checks;
	if (!schemaChecks || schemaChecks.length === 0) return accessor;
	let currentAccessor = accessor;
	for (const check of schemaChecks) {
		const def = check._zod.def;
		if (def.when && !WHEN_DEFAULTED_CHECKS.has(def.check)) throw new ZodCompileUnsupportedError(`check with a custom "when" condition`);
		switch (def.check) {
			case "greater_than":
				generateGreaterThanCheck(doc, ctx, def, currentAccessor);
				break;
			case "less_than":
				generateLessThanCheck(doc, ctx, def, currentAccessor);
				break;
			case "multiple_of":
				generateMultipleOfCheck(doc, ctx, def, currentAccessor);
				break;
			case "number_format":
				generateNumberFormatCheck(doc, def, currentAccessor);
				break;
			case "min_length": {
				const min = numericOperand(def.minimum, "min_length");
				const len = codePointLengthVar(doc, ctx, currentAccessor, `${currentAccessor}.length >= ${min} && ${currentAccessor}.length < ${def.minimum * 2}`);
				doc.write(`if (${len} < ${min}) return INVALID;`);
				break;
			}
			case "max_length": {
				const max = numericOperand(def.maximum, "max_length");
				const len = codePointLengthVar(doc, ctx, currentAccessor, `${currentAccessor}.length > ${max}`);
				doc.write(`if (${len} > ${max}) return INVALID;`);
				break;
			}
			case "length_equals": {
				const exact = numericOperand(def.length, "length_equals");
				const len = codePointLengthVar(doc, ctx, currentAccessor, `${currentAccessor}.length >= ${exact} && ${currentAccessor}.length <= ${def.length * 2}`);
				doc.write(`if (${len} !== ${exact}) return INVALID;`);
				break;
			}
			case "min_size":
				doc.write(`if (${currentAccessor}.size < ${numericOperand(def.minimum, "min_size")}) return INVALID;`);
				break;
			case "max_size":
				doc.write(`if (${currentAccessor}.size > ${numericOperand(def.maximum, "max_size")}) return INVALID;`);
				break;
			case "size_equals":
				doc.write(`if (${currentAccessor}.size !== ${numericOperand(def.size, "size_equals")}) return INVALID;`);
				break;
			case "string_format":
				currentAccessor = generateStringFormatCheck(doc, ctx, def, currentAccessor);
				break;
			case "custom":
				currentAccessor = generateCustomRefineCheck(doc, ctx, check, currentAccessor);
				break;
			case "bigint_format":
				generateBigIntFormatCheck(doc, def, currentAccessor);
				break;
			case "mime_type":
				generateMimeTypeCheck(doc, ctx, def, currentAccessor);
				break;
			case "property":
				generatePropertyCheck(doc, ctx, def, currentAccessor);
				break;
			case "overwrite": {
				const newAccessor = newVar(ctx);
				generateOverwriteCheck(doc, ctx, check, currentAccessor, newAccessor);
				currentAccessor = newAccessor;
				break;
			}
			default: throw new ZodCompileUnsupportedError(`check type ${def.check}`);
		}
	}
	return currentAccessor;
}
function codePointLengthVar(doc, ctx, accessor, inDoubt) {
	const cpLen = addConstant(ctx, codePointLength);
	const v = newVar(ctx);
	doc.write(`const ${v} = typeof ${accessor} === "string" && ${inDoubt} ? ${cpLen}(${accessor}) : ${accessor}.length;`);
	return v;
}
/**
* A count bound reaches generated source verbatim, so a non-number would be
* emitted as code rather than as a value — `min('0) {} evil(); if (0')` writes an
* arbitrary statement into the function body. TypeScript types these as `number`
* and fromJSONSchema guards them, so this is a backstop rather than a live hole,
* but generated source is the one place a wrong type stops being a type error.
*/
function numericOperand(value, label) {
	if (typeof value !== "number" || !Number.isFinite(value)) throw new ZodCompileUnsupportedError(`${label} bound of type ${typeof value}`);
	return `${value}`;
}
function comparisonOperand(ctx, value) {
	if (typeof value === "bigint") return `${value}n`;
	if (typeof value === "number") {
		if (Number.isNaN(value)) throw new ZodCompileUnsupportedError("comparison check with NaN bound");
		return `${value}`;
	}
	if (value instanceof Date) {
		if (Number.isNaN(value.getTime())) throw new ZodCompileUnsupportedError("comparison check with Invalid Date bound");
		return addConstant(ctx, value);
	}
	throw new ZodCompileUnsupportedError(`comparison check bound of type ${typeof value}`);
}
function generateGreaterThanCheck(doc, ctx, def, accessor) {
	const op = def.inclusive ? "<" : "<=";
	doc.write(`if (${accessor} ${op} ${comparisonOperand(ctx, def.value)}) return INVALID;`);
}
function generateLessThanCheck(doc, ctx, def, accessor) {
	const op = def.inclusive ? ">" : ">=";
	doc.write(`if (${accessor} ${op} ${comparisonOperand(ctx, def.value)}) return INVALID;`);
}
function generateMultipleOfCheck(doc, ctx, def, accessor) {
	if (typeof def.value === "bigint") {
		if (def.value === BigInt(0)) throw new ZodCompileUnsupportedError("multiple_of check with a zero divisor");
		doc.write(`if (${accessor} % ${def.value}n !== 0n) return INVALID;`);
	} else {
		const remainder = addConstant(ctx, floatSafeRemainder);
		doc.write(`if (${remainder}(${accessor}, ${numericOperand(def.value, "multiple_of")}) !== 0) return INVALID;`);
	}
}
function generateNumberFormatCheck(doc, def, accessor) {
	const format = def.format;
	switch (format) {
		case "safeint":
			doc.write(`if (!Number.isSafeInteger(${accessor})) return INVALID;`);
			break;
		case "int32":
			doc.write(`if (!Number.isInteger(${accessor}) || ${accessor} < -2147483648 || ${accessor} > 2147483647) return INVALID;`);
			break;
		case "uint32":
			doc.write(`if (!Number.isInteger(${accessor}) || ${accessor} < 0 || ${accessor} > 4294967295) return INVALID;`);
			break;
		case "float32":
			doc.write(`if (!Number.isFinite(${accessor}) || ${accessor} < -3.4028234663852886e38 || ${accessor} > 3.4028234663852886e38) return INVALID;`);
			break;
		case "float64":
			doc.write(`if (!Number.isFinite(${accessor})) return INVALID;`);
			break;
		default: throw new ZodCompileUnsupportedError(`number format ${format}`);
	}
}
function generateBigIntFormatCheck(doc, def, accessor) {
	const format = def.format;
	if (!format) return;
	switch (format) {
		case "int64":
			doc.write(`if (${accessor} < -9223372036854775808n || ${accessor} > 9223372036854775807n) return INVALID;`);
			break;
		case "uint64":
			doc.write(`if (${accessor} < 0n || ${accessor} > 18446744073709551615n) return INVALID;`);
			break;
		default: throw new ZodCompileUnsupportedError(`bigint format ${format}`);
	}
}
function generateMimeTypeCheck(doc, ctx, def, accessor) {
	const mimeTypes = def.mime;
	if (mimeTypes && mimeTypes.length > 0) {
		const mimeSet = addConstant(ctx, new Set(mimeTypes));
		doc.write(`if (!${mimeSet}.has(${accessor}.type)) return INVALID;`);
	}
}
function generatePropertyCheck(doc, ctx, def, accessor) {
	const propAccessor = `${accessor}[${JSON.stringify(def.property)}]`;
	generateCheck(doc, ctx, def.schema, propAccessor);
}
function generateOverwriteCheck(doc, ctx, check, currentAccessor, newAccessor) {
	const tx = check._zod.def.tx;
	if (!tx) throw new ZodCompileUnsupportedError("overwrite check without a transform function");
	if (isAsyncFunction(tx)) throw new ZodCompileAsyncError("z.compile: async overwrite transforms are not supported");
	const txConst = addConstant(ctx, tx);
	doc.write(`const ${newAccessor} = ${txConst}(${currentAccessor});`);
}
/** A predicate that hands back a thenable is an async check reached synchronously, and the interpreter throws `$ZodAsyncError` for it. Returning INVALID instead would be a bail-out, and a union reads a bail-out as a rejected branch and answers with a later one — so the throw has to survive into generated code. */
function throwAsync() {
	throw new $ZodAsyncError();
}
/** Shared `addIssue` for the spoofed payloads a refine, check or transform receives. Allocating one per call — a fresh closure plus a `this`-bound method on a fresh literal — pinned every payload-allocating schema at ~2.7M ops/sec against 135M for a plain object literal. It captures nothing per call; it only reaches `this.issues`. */
function pushIssue(issue) {
	this.issues.push(issue);
}
function generateCustomRefineCheck(doc, ctx, check, accessor) {
	const def = check._zod.def;
	if (def.fn) {
		if (isAsyncFunction(def.fn)) throw new ZodCompileAsyncError("z.compile: async .refine() predicates are not supported");
		const fnConst = addConstant(ctx, def.fn);
		const throwAsyncConst = addConstant(ctx, throwAsync);
		const resVar = newVar(ctx);
		doc.write(`const ${resVar} = ${fnConst}(${accessor});`);
		doc.write(`if (${resVar} instanceof Promise) ${throwAsyncConst}();`);
		doc.write(`if (!${resVar}) return INVALID;`);
		return accessor;
	}
	if (check._zod.check) {
		if (isAsyncFunction(check._zod.check)) throw new ZodCompileAsyncError("z.compile: async .superRefine() / check functions are not supported");
		const checkFn = check._zod.check;
		const helperFn = (value) => {
			const fakePayload = {
				value,
				issues: [],
				addIssue: pushIssue
			};
			if (checkFn(fakePayload) instanceof Promise) throwAsync();
			return fakePayload.issues.length === 0 ? fakePayload.value : INVALID;
		};
		const helperConst = addConstant(ctx, helperFn);
		const outVar = newVar(ctx);
		doc.write(`const ${outVar} = ${helperConst}(${accessor});`);
		doc.write(`if (${outVar} === INVALID) return INVALID;`);
		return outVar;
	}
	throw new ZodCompileUnsupportedError("custom check without a predicate or check function");
}
/**
* Built-in formats that validate with nothing but `def.pattern`, so compiling
* the regex reproduces the runtime exactly. Deliberately an allowlist: a format
* missing from it loses its fast path, while a format wrongly added to it
* silently accepts input the runtime rejects. Formats that layer extra
* validation over a shape-only pattern (`credit_card`, `base64`, `ipv6`, …) are
* handled above by hoisting the runtime validator itself.
*/
const PATTERN_IS_COMPLETE = /* @__PURE__ */ new Set([
	"cidrv4",
	"cuid",
	"cuid2",
	"date",
	"datetime",
	"duration",
	"e164",
	"email",
	"emoji",
	"ends_with",
	"guid",
	"includes",
	"ipv4",
	"ksuid",
	"lowercase",
	"mac",
	"nanoid",
	"regex",
	"starts_with",
	"time",
	"ulid",
	"uppercase",
	"uuid",
	"xid"
]);
function generateStringFormatCheck(doc, ctx, def, accessor) {
	const fmt = def.format;
	if (fmt === "base64") {
		const validator = addConstant(ctx, isValidBase64);
		doc.write(`if (!${validator}(${accessor})) return INVALID;`);
		return accessor;
	}
	if (fmt === "base64url") {
		const validator = addConstant(ctx, isValidBase64URL);
		doc.write(`if (!${validator}(${accessor})) return INVALID;`);
		return accessor;
	}
	if (fmt === "jwt") {
		const validator = addConstant(ctx, isValidJWT);
		const alg = addConstant(ctx, def.alg ?? null);
		doc.write(`if (!${validator}(${accessor}, ${alg})) return INVALID;`);
		return accessor;
	}
	if (fmt === "ipv6") {
		const validator = addConstant(ctx, isValidIPv6);
		doc.write(`if (!${validator}(${accessor})) return INVALID;`);
		return accessor;
	}
	if (fmt === "cidrv6") {
		const validator = addConstant(ctx, isValidCIDRv6);
		doc.write(`if (!${validator}(${accessor})) return INVALID;`);
		return accessor;
	}
	if (fmt === "credit_card") {
		const validator = addConstant(ctx, isValidCreditCard);
		doc.write(`if (!${validator}(${accessor})) return INVALID;`);
		return accessor;
	}
	const formatDef = def;
	if (fmt === "url" || fmt === "httpurl" || formatDef.normalize || formatDef.hostname !== void 0 || formatDef.protocol !== void 0) {
		const parseConst = addConstant(ctx, parseURLObject);
		const defConst = addConstant(ctx, def);
		const trimVar = newVar(ctx);
		const urlVar = newVar(ctx);
		doc.write(`const ${trimVar} = ${accessor}.trim();`);
		doc.write(`const ${urlVar} = ${parseConst}(${trimVar}, ${defConst});`);
		doc.write(`if (typeof ${urlVar} === "number") return INVALID;`);
		if (formatDef.hostname !== void 0) {
			const hostnameConst = addConstant(ctx, urlHostnameOk);
			doc.write(`if (!${hostnameConst}(${urlVar}, ${defConst}.hostname)) return INVALID;`);
		}
		if (formatDef.protocol !== void 0) {
			const protocolConst = addConstant(ctx, urlProtocolOk);
			doc.write(`if (!${protocolConst}(${urlVar}, ${defConst}.protocol)) return INVALID;`);
		}
		const outputVar = newVar(ctx);
		const outputExpr = formatDef.normalize ? `${urlVar}.href` : `${addConstant(ctx, stripTabAndNewline)}(${trimVar})`;
		doc.write(`const ${outputVar} = ${outputExpr};`);
		return outputVar;
	}
	const customFn = def.fn;
	if (customFn) {
		if (isAsyncFunction(customFn)) throw new ZodCompileUnsupportedError(`async string format ${fmt}`);
		const fnConst = addConstant(ctx, customFn);
		doc.write(`if (!${fnConst}(${accessor})) return INVALID;`);
		return accessor;
	}
	if (PATTERN_IS_COMPLETE.has(fmt) && def.pattern) {
		const patternConst = addConstant(ctx, def.pattern);
		doc.write(`${patternConst}.lastIndex = 0;`);
		doc.write(`if (!${patternConst}.test(${accessor})) return INVALID;`);
		return accessor;
	}
	const format = def.format;
	switch (format) {
		case "regex": throw new ZodCompileUnsupportedError("regex format without a pattern");
		case "lowercase":
			doc.write(`if (${accessor} !== ${accessor}.toLowerCase()) return INVALID;`);
			break;
		case "uppercase":
			doc.write(`if (${accessor} !== ${accessor}.toUpperCase()) return INVALID;`);
			break;
		case "includes":
			doc.write(`if (!${accessor}.includes(${esc(def.includes)})) return INVALID;`);
			break;
		case "starts_with": {
			const prefix = def.prefix;
			doc.write(`if (${accessor}.slice(0, ${prefix.length}) !== ${esc(prefix)}) return INVALID;`);
			break;
		}
		case "ends_with": {
			const suffix = def.suffix;
			doc.write(`if (${accessor}.slice(-${suffix.length}) !== ${esc(suffix)}) return INVALID;`);
			break;
		}
		default: throw new ZodCompileUnsupportedError(`string format ${format}`);
	}
	return accessor;
}
function generateCheck(doc, ctx, schema, accessor, needsValue = true) {
	const def = schema._zod.def;
	const type = def.type;
	if (def.coerce) throw new ZodCompileUnsupportedError(`coercion (z.coerce.${type}())`);
	const buildsValue = needsValue || !!def.checks?.length;
	let typeAccessor;
	switch (type) {
		case "string":
			typeAccessor = generateStringCheck(doc, ctx, schema, accessor);
			break;
		case "number":
			typeAccessor = generateNumberCheck(doc, schema, accessor);
			break;
		case "boolean":
			typeAccessor = generateBooleanCheck(doc, accessor);
			break;
		case "bigint":
			typeAccessor = generateBigIntCheck(doc, schema, accessor);
			break;
		case "symbol":
			typeAccessor = generateSymbolCheck(doc, accessor);
			break;
		case "undefined":
			typeAccessor = generateUndefinedCheck(doc, accessor);
			break;
		case "null":
			typeAccessor = generateNullCheck(doc, accessor);
			break;
		case "any":
		case "unknown":
			typeAccessor = accessor;
			break;
		case "never":
			doc.write("return INVALID;");
			typeAccessor = accessor;
			break;
		case "void":
			typeAccessor = generateVoidCheck(doc, accessor);
			break;
		case "nan":
			typeAccessor = generateNaNCheck(doc, accessor);
			break;
		case "date":
			typeAccessor = generateDateCheck(doc, accessor);
			break;
		case "object":
			typeAccessor = generateObjectCheck(doc, ctx, schema, accessor, buildsValue);
			break;
		case "optional":
			typeAccessor = generateOptionalCheck(doc, ctx, schema, accessor, buildsValue);
			break;
		case "nullable":
			typeAccessor = generateNullableCheck(doc, ctx, schema, accessor, buildsValue);
			break;
		case "array":
			typeAccessor = generateArrayCheck(doc, ctx, schema, accessor, buildsValue);
			break;
		case "literal":
			typeAccessor = generateLiteralCheck(doc, ctx, schema, accessor);
			break;
		case "enum":
			typeAccessor = generateEnumCheck(doc, ctx, schema, accessor);
			break;
		case "readonly": {
			const innerOut = generateWrapperCheck(doc, ctx, schema, accessor);
			const frozenVar = newVar(ctx);
			doc.write(`const ${frozenVar} = Object.freeze(${innerOut});`);
			typeAccessor = frozenVar;
			break;
		}
		case "success":
			generateWrapperCheck(doc, ctx, schema, accessor);
			typeAccessor = "true";
			break;
		case "default":
		case "prefault":
			typeAccessor = generateDefaultCheck(doc, ctx, schema, accessor);
			break;
		case "nonoptional":
			typeAccessor = generateNonOptionalCheck(doc, ctx, schema, accessor);
			break;
		case "tuple":
			typeAccessor = generateTupleCheck(doc, ctx, schema, accessor);
			break;
		case "union":
			typeAccessor = generateUnionCheck(doc, ctx, schema, accessor);
			break;
		case "intersection":
			typeAccessor = generateIntersectionCheck(doc, ctx, schema, accessor);
			break;
		case "record":
			typeAccessor = generateRecordCheck(doc, ctx, schema, accessor);
			break;
		case "map":
			typeAccessor = generateMapCheck(doc, ctx, schema, accessor);
			break;
		case "set":
			typeAccessor = generateSetCheck(doc, ctx, schema, accessor);
			break;
		case "file":
			typeAccessor = generateFileCheck(doc, accessor);
			break;
		case "template_literal":
			typeAccessor = generateTemplateLiteralCheck(doc, ctx, schema, accessor);
			break;
		case "lazy":
			typeAccessor = generateLazyCheck(doc, ctx, schema, accessor);
			break;
		case "pipe":
			typeAccessor = generatePipeCheck(doc, ctx, schema, accessor);
			break;
		case "custom":
			typeAccessor = generateCustomCheck(doc, ctx, schema, accessor);
			break;
		case "transform":
			typeAccessor = generateTransformCheck(doc, ctx, schema, accessor);
			break;
		case "catch":
			typeAccessor = generateCatchCheck(doc, ctx, schema, accessor);
			break;
		default: throw new ZodCompileUnsupportedError(`schema type ${type}`);
	}
	if (typeAccessor === null) return null;
	return generateChecks(doc, ctx, schema, typeAccessor);
}
function generateStringCheck(doc, ctx, schema, accessor) {
	doc.write(`if (typeof ${accessor} !== "string") return INVALID;`);
	const def = schema._zod.def;
	if (def.format === void 0) return accessor;
	return generateStringFormatCheck(doc, ctx, def, accessor);
}
function generateNumberCheck(doc, schema, accessor) {
	doc.write(`if (typeof ${accessor} !== "number" || !Number.isFinite(${accessor})) return INVALID;`);
	const def = schema._zod.def;
	if (def.check === "number_format" && def.format) generateNumberFormatCheck(doc, { format: def.format }, accessor);
	return accessor;
}
function generateBooleanCheck(doc, accessor) {
	doc.write(`if (typeof ${accessor} !== "boolean") return INVALID;`);
	return accessor;
}
function generateBigIntCheck(doc, schema, accessor) {
	doc.write(`if (typeof ${accessor} !== "bigint") return INVALID;`);
	const def = schema._zod.def;
	if (def.format) switch (def.format) {
		case "int64":
			doc.write(`if (${accessor} < -9223372036854775808n || ${accessor} > 9223372036854775807n) return INVALID;`);
			break;
		case "uint64": doc.write(`if (${accessor} < 0n || ${accessor} > 18446744073709551615n) return INVALID;`);
	}
	return accessor;
}
function generateSymbolCheck(doc, accessor) {
	doc.write(`if (typeof ${accessor} !== "symbol") return INVALID;`);
	return accessor;
}
function generateUndefinedCheck(doc, accessor) {
	doc.write(`if (${accessor} !== undefined) return INVALID;`);
	return accessor;
}
function generateNullCheck(doc, accessor) {
	doc.write(`if (${accessor} !== null) return INVALID;`);
	return accessor;
}
function generateVoidCheck(doc, accessor) {
	doc.write(`if (${accessor} !== undefined) return INVALID;`);
	return accessor;
}
function generateNaNCheck(doc, accessor) {
	doc.write(`if (typeof ${accessor} !== "number" || !Number.isNaN(${accessor})) return INVALID;`);
	return accessor;
}
function generateDateCheck(doc, accessor) {
	doc.write(`if (!(${accessor} instanceof Date) || Number.isNaN(${accessor}.getTime())) return INVALID;`);
	return accessor;
}
function generateObjectCheck(doc, ctx, schema, accessor, buildsValue = true) {
	const def = schema._zod.def;
	doc.write(`if (typeof ${accessor} !== "object" || ${accessor} === null || Array.isArray(${accessor})) return INVALID;`);
	const shape = def.shape;
	const keys = Object.keys(shape);
	const symbolKeys = Object.getOwnPropertySymbols(shape);
	const allKeys = symbolKeys.length ? [...keys, ...symbolKeys] : keys;
	const keyExpr = (k) => typeof k === "symbol" ? addConstant(ctx, k) : esc(k);
	const propKey = (k) => typeof k === "symbol" ? `[${keyExpr(k)}]` : esc(k);
	const propShape = shape;
	if (keys.includes("__proto__")) throw new ZodCompileUnsupportedError("object shape key \"__proto__\"");
	const propOutputs = /* @__PURE__ */ new Map();
	for (const key of allKeys) {
		const propSchema = propShape[key];
		const kx = keyExpr(key);
		const inputVar = newVar(ctx);
		doc.write(`const ${inputVar} = ${accessor}[${kx}];`);
		if (propSchema._zod.optin !== void 0) {
			const outputVar = newVar(ctx);
			doc.write(`let ${outputVar} = (() => {`);
			doc.indented((d) => {
				const outputAccessor = compileChild(d, ctx, propSchema, inputVar);
				d.write(`return ${outputAccessor};`);
			});
			doc.write(`})();`);
			if (propSchema._zod.optout === "optional") {
				doc.write(`if (${outputVar} === INVALID) {`);
				doc.indented((d) => {
					d.write(`if (${kx} in ${accessor}) return INVALID;`);
					d.write(`${outputVar} = undefined;`);
				});
				doc.write(`}`);
			} else doc.write(`if (${outputVar} === INVALID) return INVALID;`);
			propOutputs.set(key, outputVar);
		} else {
			if (requiresPresenceCheck(propSchema)) doc.write(`if (!(${kx} in ${accessor})) return INVALID;`);
			const outputAccessor = compileChild(doc, ctx, propSchema, inputVar, buildsValue);
			if (outputAccessor !== null) propOutputs.set(key, outputAccessor);
		}
	}
	const catchall = def.catchall;
	let unknownKeysMode = "none";
	if (catchall) {
		const catchallType = catchall._zod.def.type;
		if (catchallType === "never") {
			const condition = keys.map((k) => `k !== ${esc(k)}`).join(" && ") || "true";
			doc.write(`for (const k in ${accessor}) {`);
			doc.indented((d) => {
				d.write(`if (${condition}) return INVALID;`);
			});
			doc.write(`}`);
		} else if ((catchallType === "unknown" || catchallType === "any") && !catchall._zod.def.checks?.length) unknownKeysMode = "passthrough";
		else unknownKeysMode = "schema";
	}
	const outputVar = newVar(ctx);
	const hasConditionalKeys = allKeys.some((k) => mayOutputUndefined(propShape[k]) || dropsWhenAbsent(propShape[k]));
	if (!buildsValue) {
		if (unknownKeysMode === "schema") {
			const knownSet = keys.length > 0 ? addConstant(ctx, new Set(keys)) : null;
			doc.write(`for (const k in ${accessor}) {`);
			doc.indented((d) => {
				d.write(`if (k === "__proto__") continue;`);
				if (knownSet) d.write(`if (${knownSet}.has(k)) continue;`);
				const valVar = newVar(ctx);
				d.write(`const ${valVar} = ${accessor}[k];`);
				compileChild(d, ctx, catchall, valVar, false);
			});
			doc.write(`}`);
		}
		return null;
	}
	if (!hasConditionalKeys) {
		const propLiterals = allKeys.map((k) => `${propKey(k)}: ${propOutputs.get(k)}`).join(", ");
		doc.write(`const ${outputVar} = { ${propLiterals} };`);
	} else {
		doc.write(`const ${outputVar} = {};`);
		for (const k of allKeys) {
			const kx = keyExpr(k);
			const out = propOutputs.get(k);
			if (dropsWhenAbsent(propShape[k])) doc.write(`if (${kx} in ${accessor}) ${outputVar}[${kx}] = ${out};`);
			else if (mayOutputUndefined(propShape[k])) doc.write(`if (${out} !== undefined || ${kx} in ${accessor}) ${outputVar}[${kx}] = ${out};`);
			else doc.write(`${outputVar}[${kx}] = ${out};`);
		}
	}
	if (unknownKeysMode !== "none") {
		const knownSet = keys.length > 0 ? addConstant(ctx, new Set(keys)) : null;
		doc.write(`for (const k in ${accessor}) {`);
		doc.indented((d) => {
			d.write(`if (k === "__proto__") continue;`);
			if (knownSet) d.write(`if (${knownSet}.has(k)) continue;`);
			if (unknownKeysMode === "passthrough") d.write(`${outputVar}[k] = ${accessor}[k];`);
			else {
				const valVar = newVar(ctx);
				d.write(`const ${valVar} = ${accessor}[k];`);
				const catchallOut = compileChild(d, ctx, catchall, valVar);
				d.write(`${outputVar}[k] = ${catchallOut};`);
			}
		});
		doc.write(`}`);
	}
	return outputVar;
}
function generateOptionalCheck(doc, ctx, schema, accessor, buildsValue = true) {
	const def = schema._zod.def;
	if (isExactOptional(schema)) return generateCheck(doc, ctx, def.innerType, accessor, buildsValue);
	if (def.innerType._zod.optin === "defaulted") {
		const outputVar = newVar(ctx);
		const branchVar = newVar(ctx);
		doc.write(`let ${outputVar};`);
		doc.write(`if (${accessor} === undefined) {`);
		doc.indented((d) => {
			d.write(`const ${branchVar} = (() => {`);
			d.indented((d2) => {
				const innerOutput = generateCheck(d2, ctx, def.innerType, accessor);
				d2.write(`return ${innerOutput};`);
			});
			d.write(`})();`);
			d.write(`if (${branchVar} !== INVALID) ${outputVar} = ${branchVar};`);
		});
		doc.write(`} else {`);
		doc.indented((d) => {
			const innerOutput = generateCheck(d, ctx, def.innerType, accessor);
			d.write(`${outputVar} = ${innerOutput};`);
		});
		doc.write(`}`);
		return outputVar;
	}
	const outputVar = buildsValue ? newVar(ctx) : null;
	if (outputVar) doc.write(`let ${outputVar};`);
	doc.write(`if (${accessor} !== undefined) {`);
	doc.indented((d) => {
		const innerOutput = generateCheck(d, ctx, def.innerType, accessor, buildsValue);
		if (outputVar && innerOutput !== null) d.write(`${outputVar} = ${innerOutput};`);
	});
	doc.write(`}`);
	return outputVar;
}
function isExactOptional(schema) {
	return schema._zod.traits?.has("$ZodExactOptional") === true;
}
function requiresPresenceCheck(schema) {
	return schema._zod.optin === void 0 && fastPathAcceptsAbsence(schema);
}
function fastPathAcceptsAbsence(schema) {
	if (schema._zod.def.coerce) return true;
	const def = schema._zod.def;
	switch (def.type) {
		case "any":
		case "unknown":
		case "undefined":
		case "void":
		case "default":
		case "prefault":
		case "transform":
		case "custom":
		case "lazy": return true;
		case "string":
		case "number":
		case "boolean":
		case "bigint":
		case "symbol":
		case "null":
		case "never":
		case "nan":
		case "date":
		case "object":
		case "array":
		case "tuple":
		case "record":
		case "map":
		case "set":
		case "file":
		case "template_literal": return false;
		case "nonoptional": return def.innerType ? fastPathAcceptsAbsence(def.innerType) : false;
		case "literal": return !!def.values?.includes(void 0);
		case "enum": return !!schema._zod.values?.has(void 0);
		case "optional":
		case "nullable":
		case "readonly":
		case "success": return def.innerType ? fastPathAcceptsAbsence(def.innerType) : true;
		case "catch": return true;
		case "union": return def.options ? def.options.some(fastPathAcceptsAbsence) : true;
		case "intersection":
			if (!def.left || !def.right) return true;
			return fastPathAcceptsAbsence(def.left) && fastPathAcceptsAbsence(def.right);
		case "pipe": return def.in ? fastPathAcceptsAbsence(def.in) : true;
		default: return true;
	}
}
/** The middle rung permits absence without supplying anything in its place, so an absent key contributes nothing — mirrors the leading gate in `handlePropertyResult`. */
function dropsWhenAbsent(schema) {
	return schema._zod.optin === "optional" && schema._zod.optout === "optional";
}
function mayOutputUndefined(schema) {
	const def = schema._zod.def;
	switch (def.type) {
		case "string":
		case "number":
		case "boolean":
		case "bigint":
		case "symbol":
		case "null":
		case "nan":
		case "date":
		case "object":
		case "array":
		case "tuple":
		case "record":
		case "map":
		case "set":
		case "file":
		case "template_literal":
		case "never":
		case "success": return false;
		case "literal": return !!def.values?.includes(void 0);
		case "enum": return !!schema._zod.values?.has(void 0);
		case "optional": return true;
		case "nullable":
		case "readonly":
		case "nonoptional": return def.innerType ? mayOutputUndefined(def.innerType) : true;
		case "union": return def.options ? def.options.some(mayOutputUndefined) : true;
		case "intersection": return !def.left || !def.right || mayOutputUndefined(def.left) || mayOutputUndefined(def.right);
		case "pipe": return def.out ? mayOutputUndefined(def.out) : true;
		default: return true;
	}
}
function generateNullableCheck(doc, ctx, schema, accessor, buildsValue = true) {
	const def = schema._zod.def;
	const outputVar = buildsValue ? newVar(ctx) : null;
	if (outputVar) doc.write(`let ${outputVar} = null;`);
	doc.write(`if (${accessor} !== null) {`);
	doc.indented((d) => {
		const innerOutput = generateCheck(d, ctx, def.innerType, accessor, buildsValue);
		if (outputVar && innerOutput !== null) d.write(`${outputVar} = ${innerOutput};`);
	});
	doc.write(`}`);
	return outputVar;
}
function generateArrayCheck(doc, ctx, schema, accessor, buildsValue = true) {
	const def = schema._zod.def;
	doc.write(`if (!Array.isArray(${accessor})) return INVALID;`);
	const outputVar = buildsValue ? newVar(ctx) : null;
	const iVar = newVar(ctx);
	const elemVar = newVar(ctx);
	if (outputVar) doc.write(`const ${outputVar} = new Array(${accessor}.length);`);
	doc.write(`for (let ${iVar} = 0; ${iVar} < ${accessor}.length; ${iVar}++) {`);
	doc.indented((d) => {
		d.write(`const ${elemVar} = ${accessor}[${iVar}];`);
		const elemOutput = compileChild(d, ctx, def.element, elemVar, buildsValue);
		if (outputVar && elemOutput !== null) d.write(`${outputVar}[${iVar}] = ${elemOutput};`);
	});
	doc.write(`}`);
	return outputVar;
}
function generateLiteralCheck(doc, ctx, schema, accessor) {
	const values = schema._zod.def.values;
	if (values.length !== 1) {
		const literalSet = addConstant(ctx, new Set(values));
		doc.write(`if (!${literalSet}.has(${accessor})) return INVALID;`);
		return accessor;
	}
	const value = values[0];
	if (typeof value === "number" && Number.isNaN(value)) {
		const literalSet = addConstant(ctx, new Set(values));
		doc.write(`if (!${literalSet}.has(${accessor})) return INVALID;`);
		return accessor;
	}
	if (typeof value === "string") doc.write(`if (${accessor} !== ${esc(value)}) return INVALID;`);
	else if (typeof value === "number" || typeof value === "boolean") doc.write(`if (${accessor} !== ${value}) return INVALID;`);
	else if (value === null) doc.write(`if (${accessor} !== null) return INVALID;`);
	else if (value === void 0) doc.write(`if (${accessor} !== undefined) return INVALID;`);
	else if (typeof value === "bigint") doc.write(`if (${accessor} !== ${value}n) return INVALID;`);
	else throw new ZodCompileUnsupportedError(`literal type ${typeof value}`);
	return accessor;
}
function generateEnumCheck(doc, ctx, schema, accessor) {
	const values = schema._zod.values;
	if (!values) throw new ZodCompileUnsupportedError("enum schema without enumerated values");
	const enumSet = addConstant(ctx, values);
	doc.write(`if (!${enumSet}.has(${accessor})) return INVALID;`);
	return accessor;
}
function generateWrapperCheck(doc, ctx, schema, accessor) {
	const def = schema._zod.def;
	return generateCheck(doc, ctx, def.innerType, accessor);
}
function generateDefaultCheck(doc, ctx, schema, accessor) {
	const def = schema._zod.def;
	const defaultGetter = Object.getOwnPropertyDescriptor(schema._zod.def, "defaultValue") ? () => schema._zod.def.defaultValue : void 0;
	if (schema._zod.def.type === "prefault") {
		if (!defaultGetter) return generateCheck(doc, ctx, def.innerType, accessor);
		const defaultFn = addConstant(ctx, defaultGetter);
		const inputVar = newVar(ctx);
		doc.write(`let ${inputVar} = ${accessor};`);
		doc.write(`if (${accessor} === undefined) ${inputVar} = ${defaultFn}();`);
		return generateCheck(doc, ctx, def.innerType, inputVar);
	}
	const outputVar = newVar(ctx);
	if (defaultGetter) {
		const defaultFn = addConstant(ctx, defaultGetter);
		const cloneFn = addConstant(ctx, shallowClone);
		doc.write(`let ${outputVar};`);
		doc.write(`if (${accessor} === undefined) {`);
		doc.indented((d) => {
			d.write(`${outputVar} = ${cloneFn}(${defaultFn}());`);
		});
		doc.write(`} else {`);
		doc.indented((d) => {
			const innerOutput = generateCheck(d, ctx, def.innerType, accessor);
			d.write(`${outputVar} = ${innerOutput} === undefined ? ${cloneFn}(${defaultFn}()) : ${innerOutput};`);
		});
		doc.write(`}`);
	} else {
		doc.write(`let ${outputVar};`);
		doc.write(`if (${accessor} !== undefined) {`);
		doc.indented((d) => {
			const innerOutput = generateCheck(d, ctx, def.innerType, accessor);
			d.write(`${outputVar} = ${innerOutput};`);
		});
		doc.write(`}`);
	}
	return outputVar;
}
function generateNonOptionalCheck(doc, ctx, schema, accessor) {
	const def = schema._zod.def;
	const innerOutput = generateCheck(doc, ctx, def.innerType, accessor);
	const outputVar = newVar(ctx);
	doc.write(`const ${outputVar} = ${innerOutput};`);
	doc.write(`if (${outputVar} === undefined) return INVALID;`);
	return outputVar;
}
function generateTupleCheck(doc, ctx, schema, accessor) {
	const def = schema._zod.def;
	const items = def.items;
	const rest = def.rest;
	doc.write(`if (!Array.isArray(${accessor})) return INVALID;`);
	const optinStart = getTupleOptStart(items, "optin");
	const optoutStart = getTupleOptStart(items, "optout");
	if (rest) doc.write(`if (${accessor}.length < ${optinStart}) return INVALID;`);
	else doc.write(`if (${accessor}.length < ${optinStart} || ${accessor}.length > ${items.length}) return INVALID;`);
	const outputVar = newVar(ctx);
	doc.write(`const ${outputVar} = [];`);
	for (let i = 0; i < items.length; i++) {
		const itemSchema = items[i];
		if (i >= optoutStart) {
			doc.write(`if (${outputVar}.length === ${i}) {`);
			doc.indented((d) => {
				d.write(`if (${i} < ${accessor}.length) {`);
				d.indented((d2) => {
					const elemVar = newVar(ctx);
					d2.write(`const ${elemVar} = ${accessor}[${i}];`);
					const elemOutput = compileChild(d2, ctx, itemSchema, elemVar);
					d2.write(`${outputVar}[${i}] = ${elemOutput};`);
				});
				d.write(`} else {`);
				d.indented((d2) => {
					if (dropsWhenAbsent(itemSchema)) {
						d2.write(`${outputVar}.length = ${i};`);
						return;
					}
					const elemVar = newVar(ctx);
					const branchVar = newVar(ctx);
					d2.write(`const ${elemVar} = undefined;`);
					d2.write(`const ${branchVar} = (() => {`);
					d2.indented((d3) => {
						const elemOutput = compileChild(d3, ctx, itemSchema, elemVar);
						d3.write(`return ${elemOutput};`);
					});
					d2.write(`})();`);
					d2.write(`if (${branchVar} === INVALID || ${branchVar} === undefined) ${outputVar}.length = ${i};`);
					d2.write(`else ${outputVar}[${i}] = ${branchVar};`);
				});
				d.write(`}`);
			});
			doc.write(`}`);
		} else {
			const elemVar = newVar(ctx);
			doc.write(`const ${elemVar} = ${accessor}[${i}];`);
			const elemOutput = compileChild(doc, ctx, itemSchema, elemVar);
			doc.write(`${outputVar}[${i}] = ${elemOutput};`);
		}
	}
	if (rest) {
		const iVar = newVar(ctx);
		const elemVar = newVar(ctx);
		doc.write(`for (let ${iVar} = ${items.length}; ${iVar} < ${accessor}.length; ${iVar}++) {`);
		doc.indented((d) => {
			d.write(`const ${elemVar} = ${accessor}[${iVar}];`);
			const elemOutput = compileChild(d, ctx, rest, elemVar);
			d.write(`${outputVar}[${iVar}] = ${elemOutput};`);
		});
		doc.write(`}`);
	}
	return outputVar;
}
function getTupleOptStart(items, key) {
	for (let i = items.length - 1; i >= 0; i--) if (!(key === "optin" ? items[i]._zod.optin !== void 0 : items[i]._zod.optout === "optional")) return i + 1;
	return 0;
}
function generateUnionCheck(doc, ctx, schema, accessor) {
	const def = schema._zod.def;
	const options = def.options;
	if (def.discriminator) return generateDiscriminatedUnionCheck(doc, ctx, def, accessor);
	if (def.inclusive === false) throw new ZodCompileUnsupportedError("exclusive unions (z.xor)");
	if (options.length === 0) {
		doc.write("return INVALID;");
		return accessor;
	}
	if (options.length === 1) return generateCheck(doc, ctx, options[0], accessor);
	if (options.every((opt) => opt._zod.def.type === "literal" && !opt._zod.def.checks?.length)) {
		const valuesConst = addConstant(ctx, new Set(options.flatMap((opt) => opt._zod.def.values)));
		doc.write(`if (!${valuesConst}.has(${accessor})) return INVALID;`);
		return accessor;
	}
	const outputVar = newVar(ctx);
	doc.write(`let ${outputVar};`);
	for (let i = 0; i < options.length; i++) {
		const opt = options[i];
		if (i === 0) doc.write(`${outputVar} = (() => {`);
		else doc.write(`if (${outputVar} === INVALID) ${outputVar} = (() => {`);
		doc.indented((d) => {
			const branchOutput = generateCheck(d, ctx, opt, accessor);
			d.write(`return ${branchOutput};`);
		});
		doc.write(`})();`);
	}
	doc.write(`if (${outputVar} === INVALID) return INVALID;`);
	return outputVar;
}
function generateDiscriminatedUnionCheck(doc, ctx, def, accessor) {
	if (def.unionFallback) throw new ZodCompileUnsupportedError("discriminated union with unionFallback");
	if (def.options.length === 0) {
		doc.write("return INVALID;");
		return accessor;
	}
	const discVar = newVar(ctx);
	const outputVar = newVar(ctx);
	doc.write(`const ${discVar} = ${accessor}?.[${esc(def.discriminator)}];`);
	doc.write(`let ${outputVar};`);
	let firstBranch = true;
	const claimed = /* @__PURE__ */ new Set();
	for (const option of def.options) {
		const values = option._zod.propValues?.[def.discriminator];
		if (!values || values.size === 0) throw new ZodCompileUnsupportedError("discriminated union option without static discriminator values");
		for (const value of values) {
			if (claimed.has(value)) throw new ZodCompileUnsupportedError(`duplicate discriminator value ${String(value)}`);
			claimed.add(value);
		}
		const conditions = Array.from(values, (value) => literalEquality(ctx, discVar, value));
		const prefix = firstBranch ? "if" : "else if";
		doc.write(`${prefix} (${conditions.join(" || ")}) {`);
		doc.indented((d) => {
			const branchOutput = generateCheck(d, ctx, option, accessor);
			d.write(`${outputVar} = ${branchOutput};`);
		});
		doc.write(`}`);
		firstBranch = false;
	}
	doc.write(`else { return INVALID; }`);
	return outputVar;
}
function literalEquality(ctx, accessor, value) {
	if (typeof value === "string") return `${accessor} === ${esc(value)}`;
	if (typeof value === "number") {
		if (Number.isNaN(value)) return `Number.isNaN(${accessor})`;
		return `${accessor} === ${value}`;
	}
	if (typeof value === "boolean") return `${accessor} === ${value}`;
	if (value === null) return `${accessor} === null`;
	if (value === void 0) return `${accessor} === undefined`;
	if (typeof value === "bigint") return `${accessor} === ${value}n`;
	if (typeof value === "symbol") return `${accessor} === ${addConstant(ctx, value)}`;
	throw new ZodCompileUnsupportedError(`literal discriminator value ${String(value)}`);
}
function generateIntersectionCheck(doc, ctx, schema, accessor) {
	const def = schema._zod.def;
	const leftOutput = compileChild(doc, ctx, def.left, accessor);
	const rightOutput = compileChild(doc, ctx, def.right, accessor);
	const mergeConst = addConstant(ctx, mergeValues);
	const mergedVar = newVar(ctx);
	doc.write(`const ${mergedVar} = ${mergeConst}(${leftOutput}, ${rightOutput});`);
	doc.write(`if (!${mergedVar}.valid) return INVALID;`);
	return `${mergedVar}.data`;
}
function generateRecordCheck(doc, ctx, schema, accessor) {
	const def = schema._zod.def;
	const isPlainObjectConst = addConstant(ctx, isPlainObject);
	doc.write(`if (!${isPlainObjectConst}(${accessor})) return INVALID;`);
	const outputVar = newVar(ctx);
	const kVar = newVar(ctx);
	const valVar = newVar(ctx);
	doc.write(`const ${outputVar} = {};`);
	const recordDef = def;
	const keyValues = recordDef.partial ? void 0 : def.keyType._zod.values;
	if (keyValues) {
		const inputKeys = [];
		for (const key of keyValues) {
			if (!(typeof key === "string" || typeof key === "number" || typeof key === "symbol")) throw new ZodCompileUnsupportedError(`record key value ${String(key)}`);
			const inputKey = typeof key === "number" ? key.toString() : key;
			if (inputKey === "__proto__") throw new ZodCompileUnsupportedError("record key \"__proto__\"");
			inputKeys.push(inputKey);
			const keyConst = addConstant(ctx, key);
			const outKey = generateCheck(doc, ctx, def.keyType, keyConst);
			const valueVar = newVar(ctx);
			doc.write(`const ${valueVar} = ${accessor}[${literalPropertyKey(ctx, inputKey)}];`);
			const valOutput = compileChild(doc, ctx, def.valueType, valueVar);
			doc.write(`${outputVar}[${outKey}] = ${valOutput};`);
		}
		const knownKeysConst = addConstant(ctx, new Set(inputKeys));
		doc.write(`for (const ${kVar} in ${accessor}) {`);
		doc.indented((d) => {
			d.write(`if (${knownKeysConst}.has(${kVar})) continue;`);
			if (recordDef.mode === "loose") d.write(`if (${kVar} !== "__proto__") ${outputVar}[${kVar}] = ${accessor}[${kVar}];`);
			else d.write(`return INVALID;`);
		});
		doc.write(`}`);
		return outputVar;
	}
	const keyDef = def.keyType._zod.def;
	if (!(keyDef.type === "string" && keyDef.format === void 0 && !keyDef.coerce && (keyDef.checks?.length ?? 0) === 0)) {
		const isLoose = def.mode === "loose";
		const keyFast = addConstant(ctx, compileFn(def.keyType));
		const numericConst = addConstant(ctx, number$2);
		const propIsEnumerableConst = addConstant(ctx, Object.prototype.propertyIsEnumerable);
		const outKeyVar = newVar(ctx);
		doc.write(`for (const ${kVar} of Reflect.ownKeys(${accessor})) {`);
		doc.indented((d) => {
			d.write(`if (${kVar} === "__proto__") continue;`);
			d.write(`if (!${propIsEnumerableConst}.call(${accessor}, ${kVar})) continue;`);
			d.write(`let ${outKeyVar} = ${keyFast}(${kVar});`);
			d.write(`if (${outKeyVar} === INVALID && typeof ${kVar} === "string" && ${numericConst}.test(${kVar})) ${outKeyVar} = ${keyFast}(Number(${kVar}));`);
			if (isLoose) d.write(`if (${outKeyVar} === INVALID) { ${outputVar}[${kVar}] = ${accessor}[${kVar}]; continue; }`);
			else d.write(`if (${outKeyVar} === INVALID) return INVALID;`);
			d.write(`if (${outKeyVar} === "__proto__") continue;`);
			const valueVar = newVar(ctx);
			d.write(`const ${valueVar} = ${accessor}[${kVar}];`);
			const valOutput = compileChild(d, ctx, def.valueType, valueVar);
			d.write(`${outputVar}[${outKeyVar}] = ${valOutput};`);
		});
		doc.write(`}`);
		return outputVar;
	}
	const propIsEnumerable = addConstant(ctx, Object.prototype.propertyIsEnumerable);
	doc.write(`for (const ${kVar} of Reflect.ownKeys(${accessor})) {`);
	doc.indented((d) => {
		d.write(`if (${kVar} === "__proto__") continue;`);
		d.write(`if (!${propIsEnumerable}.call(${accessor}, ${kVar})) continue;`);
		d.write(`if (typeof ${kVar} !== "string") return INVALID;`);
		d.write(`const ${valVar} = ${accessor}[${kVar}];`);
		const valOutput = compileChild(d, ctx, def.valueType, valVar);
		d.write(`${outputVar}[${kVar}] = ${valOutput};`);
	});
	doc.write(`}`);
	return outputVar;
}
function literalPropertyKey(ctx, key) {
	if (typeof key === "string") return esc(key);
	return addConstant(ctx, key);
}
function generateMapCheck(doc, ctx, schema, accessor) {
	const def = schema._zod.def;
	doc.write(`if (!(${accessor} instanceof Map)) return INVALID;`);
	const outputVar = newVar(ctx);
	const kVar = newVar(ctx);
	const valVar = newVar(ctx);
	doc.write(`const ${outputVar} = new Map();`);
	doc.write(`for (const [${kVar}, ${valVar}] of ${accessor}) {`);
	doc.indented((d) => {
		const keyOutput = generateCheck(d, ctx, def.keyType, kVar);
		const valOutput = generateCheck(d, ctx, def.valueType, valVar);
		d.write(`${outputVar}.set(${keyOutput}, ${valOutput});`);
	});
	doc.write(`}`);
	return outputVar;
}
function generateSetCheck(doc, ctx, schema, accessor) {
	const def = schema._zod.def;
	doc.write(`if (!(${accessor} instanceof Set)) return INVALID;`);
	const outputVar = newVar(ctx);
	const valVar = newVar(ctx);
	doc.write(`const ${outputVar} = new Set();`);
	doc.write(`for (const ${valVar} of ${accessor}) {`);
	doc.indented((d) => {
		const valOutput = generateCheck(d, ctx, def.valueType, valVar);
		d.write(`${outputVar}.add(${valOutput});`);
	});
	doc.write(`}`);
	return outputVar;
}
function generateFileCheck(doc, accessor) {
	doc.write(`if (!(${accessor} instanceof File)) return INVALID;`);
	return accessor;
}
function generateTemplateLiteralCheck(doc, ctx, schema, accessor) {
	doc.write(`if (typeof ${accessor} !== "string") return INVALID;`);
	const pattern = schema._zod.pattern;
	if (pattern) {
		const patternConst = addConstant(ctx, pattern);
		doc.write(`${patternConst}.lastIndex = 0;`);
		doc.write(`if (!${patternConst}.test(${accessor})) return INVALID;`);
	}
	return accessor;
}
function generateLazyCheck(doc, ctx, schema, accessor) {
	const def = schema._zod.def;
	const getterConst = addConstant(ctx, def.getter);
	const cacheConst = addConstant(ctx, { parser: null });
	doc.write(`if (!${cacheConst}.parser) {`);
	doc.indented((d) => {
		d.write(`const inner = ${getterConst}();`);
		d.write(`${cacheConst}.parser = function(input) {`);
		d.indented((d2) => {
			d2.write(`const result = inner._zod.run({ value: input, issues: [] }, {});`);
			d2.write(`return result.issues.length === 0 ? result.value : INVALID;`);
		});
		d.write(`};`);
	});
	doc.write(`}`);
	const outputVar = newVar(ctx);
	doc.write(`const ${outputVar} = ${cacheConst}.parser(${accessor});`);
	doc.write(`if (${outputVar} === INVALID) return INVALID;`);
	return outputVar;
}
function generatePipeCheck(doc, ctx, schema, accessor) {
	const def = schema._zod.def;
	const inputOutput = generateCheck(doc, ctx, def.in, accessor);
	if (def.transform) {
		if (isAsyncFunction(def.transform)) throw new ZodCompileAsyncError("z.compile: async transforms in pipes are not supported");
		const transformFn = def.transform;
		const helperFn = (value) => {
			const fakePayload = {
				value,
				issues: [],
				addIssue: pushIssue
			};
			const result = transformFn(value, fakePayload);
			if (result instanceof Promise) return INVALID;
			return fakePayload.issues.length === 0 ? result : INVALID;
		};
		const helperConst = addConstant(ctx, helperFn);
		const transformedVar = newVar(ctx);
		doc.write(`const ${transformedVar} = ${helperConst}(${inputOutput});`);
		doc.write(`if (${transformedVar} === INVALID) return INVALID;`);
		return generateCheck(doc, ctx, def.out, transformedVar);
	} else return generateCheck(doc, ctx, def.out, inputOutput);
}
function isAsyncFunction(fn) {
	return typeof fn === "function" && (fn.constructor.name === "AsyncFunction" || fn[Symbol.toStringTag] === "AsyncFunction");
}
function generateCustomCheck(doc, ctx, schema, accessor) {
	const def = schema._zod.def;
	if (def.fn) {
		if (isAsyncFunction(def.fn)) throw new ZodCompileAsyncError("z.compile: async custom predicates are not supported");
		const fnConst = addConstant(ctx, def.fn);
		const throwAsyncConst = addConstant(ctx, throwAsync);
		const resVar = newVar(ctx);
		doc.write(`const ${resVar} = ${fnConst}(${accessor});`);
		doc.write(`if (${resVar} instanceof Promise) ${throwAsyncConst}();`);
		doc.write(`if (!${resVar}) return INVALID;`);
	} else throw new ZodCompileUnsupportedError("custom schema without a predicate function");
	return accessor;
}
function runtimeCatch(innerSchema, catchValue, value) {
	const result = innerSchema._zod.run({
		value,
		issues: []
	}, {});
	if (result && typeof result.then === "function") return INVALID;
	const r = result;
	if (r.issues.length === 0) return r.value;
	return catchValue();
}
function generateCatchCheck(doc, ctx, schema, accessor) {
	const def = schema._zod.def;
	if (!def.catchValue["~constantCatch"]) throw new ZodCompileUnsupportedError("catch with a callback (only a constant catch value compiles)", false);
	const outputVar = newVar(ctx);
	doc.write(`let ${outputVar} = (() => {`);
	doc.indented((d) => {
		const innerOut = compileChild(d, ctx, def.innerType, accessor);
		d.write(`return ${innerOut};`);
	});
	doc.write(`})();`);
	const innerConst = addConstant(ctx, def.innerType);
	const catchConst = addConstant(ctx, def.catchValue);
	const catchHelperConst = addConstant(ctx, runtimeCatch);
	doc.write(`if (${outputVar} === INVALID) {`);
	doc.indented((d) => {
		d.write(`${outputVar} = ${catchHelperConst}(${innerConst}, ${catchConst}, ${accessor});`);
		d.write(`if (${outputVar} === INVALID) return INVALID;`);
	});
	doc.write(`}`);
	return outputVar;
}
function generateTransformCheck(doc, ctx, schema, accessor) {
	const def = schema._zod.def;
	if (def.transform) {
		if (isAsyncFunction(def.transform)) throw new ZodCompileAsyncError("z.compile: async transforms are not supported");
		const transformFn = def.transform;
		const helperFn = (value) => {
			const fakePayload = {
				value,
				issues: [],
				addIssue: pushIssue
			};
			const result = transformFn(value, fakePayload);
			if (result instanceof Promise) return INVALID;
			return fakePayload.issues.length === 0 ? result : INVALID;
		};
		const helperConst = addConstant(ctx, helperFn);
		const outputVar = newVar(ctx);
		doc.write(`const ${outputVar} = ${helperConst}(${accessor});`);
		doc.write(`if (${outputVar} === INVALID) return INVALID;`);
		return outputVar;
	}
	return accessor;
}
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/api.js
// @__NO_SIDE_EFFECTS__
function _string(Class, params) {
	return new Class({
		type: "string",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _email(Class, params) {
	return new Class({
		type: "string",
		format: "email",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _guid(Class, params) {
	return new Class({
		type: "string",
		format: "guid",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _uuid(Class, params) {
	return new Class({
		type: "string",
		format: "uuid",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _uuidv4(Class, params) {
	return new Class({
		type: "string",
		format: "uuid",
		check: "string_format",
		abort: false,
		version: "v4",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _uuidv6(Class, params) {
	return new Class({
		type: "string",
		format: "uuid",
		check: "string_format",
		abort: false,
		version: "v6",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _uuidv7(Class, params) {
	return new Class({
		type: "string",
		format: "uuid",
		check: "string_format",
		abort: false,
		version: "v7",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _url(Class, params) {
	return new Class({
		type: "string",
		format: "url",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _emoji(Class, params) {
	return new Class({
		type: "string",
		format: "emoji",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _nanoid(Class, params) {
	return new Class({
		type: "string",
		format: "nanoid",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
/**
* @deprecated CUID v1 is deprecated by its authors due to information leakage
* (timestamps embedded in the id). Use {@link _cuid2} instead.
* See https://github.com/paralleldrive/cuid.
*/
// @__NO_SIDE_EFFECTS__
function _cuid(Class, params) {
	return new Class({
		type: "string",
		format: "cuid",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _cuid2(Class, params) {
	return new Class({
		type: "string",
		format: "cuid2",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _ulid(Class, params) {
	return new Class({
		type: "string",
		format: "ulid",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _xid(Class, params) {
	return new Class({
		type: "string",
		format: "xid",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _ksuid(Class, params) {
	return new Class({
		type: "string",
		format: "ksuid",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _ipv4(Class, params) {
	return new Class({
		type: "string",
		format: "ipv4",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _ipv6(Class, params) {
	return new Class({
		type: "string",
		format: "ipv6",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _cidrv4(Class, params) {
	return new Class({
		type: "string",
		format: "cidrv4",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _cidrv6(Class, params) {
	return new Class({
		type: "string",
		format: "cidrv6",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _base64(Class, params) {
	return new Class({
		type: "string",
		format: "base64",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _base64url(Class, params) {
	return new Class({
		type: "string",
		format: "base64url",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _e164(Class, params) {
	return new Class({
		type: "string",
		format: "e164",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _jwt(Class, params) {
	return new Class({
		type: "string",
		format: "jwt",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _isoDateTime(Class, params) {
	return new Class({
		type: "string",
		format: "datetime",
		check: "string_format",
		offset: false,
		local: false,
		precision: null,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _isoDate(Class, params) {
	return new Class({
		type: "string",
		format: "date",
		check: "string_format",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _isoTime(Class, params) {
	return new Class({
		type: "string",
		format: "time",
		check: "string_format",
		precision: null,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _isoDuration(Class, params) {
	return new Class({
		type: "string",
		format: "duration",
		check: "string_format",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _number(Class, params) {
	return new Class({
		type: "number",
		checks: [],
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _coercedNumber(Class, params) {
	return new Class({
		type: "number",
		coerce: true,
		checks: [],
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _int(Class, params) {
	return new Class({
		type: "number",
		check: "number_format",
		abort: false,
		format: "safeint",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _boolean(Class, params) {
	return new Class({
		type: "boolean",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _undefined$1(Class, params) {
	return new Class({
		type: "undefined",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _null$1(Class, params) {
	return new Class({
		type: "null",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _any(Class) {
	return new Class({ type: "any" });
}
// @__NO_SIDE_EFFECTS__
function _unknown(Class) {
	return new Class({ type: "unknown" });
}
// @__NO_SIDE_EFFECTS__
function _never(Class, params) {
	return new Class({
		type: "never",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _coercedDate(Class, params) {
	return new Class({
		type: "date",
		coerce: true,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _lt(value, params) {
	return new $ZodCheckLessThan({
		check: "less_than",
		...normalizeParams(params),
		value,
		inclusive: false
	});
}
// @__NO_SIDE_EFFECTS__
function _lte(value, params) {
	return new $ZodCheckLessThan({
		check: "less_than",
		...normalizeParams(params),
		value,
		inclusive: true
	});
}
// @__NO_SIDE_EFFECTS__
function _gt(value, params) {
	return new $ZodCheckGreaterThan({
		check: "greater_than",
		...normalizeParams(params),
		value,
		inclusive: false
	});
}
// @__NO_SIDE_EFFECTS__
function _gte(value, params) {
	return new $ZodCheckGreaterThan({
		check: "greater_than",
		...normalizeParams(params),
		value,
		inclusive: true
	});
}
// @__NO_SIDE_EFFECTS__
function _multipleOf(value, params) {
	return new $ZodCheckMultipleOf({
		check: "multiple_of",
		...normalizeParams(params),
		value
	});
}
// @__NO_SIDE_EFFECTS__
function _maxLength(maximum, params) {
	return new $ZodCheckMaxLength({
		check: "max_length",
		...normalizeParams(params),
		maximum
	});
}
// @__NO_SIDE_EFFECTS__
function _minLength(minimum, params) {
	return new $ZodCheckMinLength({
		check: "min_length",
		...normalizeParams(params),
		minimum
	});
}
// @__NO_SIDE_EFFECTS__
function _length(length, params) {
	return new $ZodCheckLengthEquals({
		check: "length_equals",
		...normalizeParams(params),
		length
	});
}
// @__NO_SIDE_EFFECTS__
function _regex(pattern, params) {
	return new $ZodCheckRegex({
		check: "string_format",
		format: "regex",
		...normalizeParams(params),
		pattern
	});
}
// @__NO_SIDE_EFFECTS__
function _lowercase(params) {
	return new $ZodCheckLowerCase({
		check: "string_format",
		format: "lowercase",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _uppercase(params) {
	return new $ZodCheckUpperCase({
		check: "string_format",
		format: "uppercase",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _includes(includes, params) {
	return new $ZodCheckIncludes({
		check: "string_format",
		format: "includes",
		...normalizeParams(params),
		includes
	});
}
// @__NO_SIDE_EFFECTS__
function _startsWith(prefix, params) {
	return new $ZodCheckStartsWith({
		check: "string_format",
		format: "starts_with",
		...normalizeParams(params),
		prefix
	});
}
// @__NO_SIDE_EFFECTS__
function _endsWith(suffix, params) {
	return new $ZodCheckEndsWith({
		check: "string_format",
		format: "ends_with",
		...normalizeParams(params),
		suffix
	});
}
// @__NO_SIDE_EFFECTS__
function _overwrite(tx) {
	return new $ZodCheckOverwrite({
		check: "overwrite",
		tx
	});
}
// @__NO_SIDE_EFFECTS__
function _normalize(form) {
	return /* @__PURE__ */ _overwrite((input) => input.normalize(form));
}
// @__NO_SIDE_EFFECTS__
function _trim() {
	return /* @__PURE__ */ _overwrite((input) => input.trim());
}
// @__NO_SIDE_EFFECTS__
function _toLowerCase() {
	return /* @__PURE__ */ _overwrite((input) => input.toLowerCase());
}
// @__NO_SIDE_EFFECTS__
function _toUpperCase() {
	return /* @__PURE__ */ _overwrite((input) => input.toUpperCase());
}
// @__NO_SIDE_EFFECTS__
function _slugify() {
	return /* @__PURE__ */ _overwrite((input) => slugify(input));
}
// @__NO_SIDE_EFFECTS__
function _array(Class, element, params) {
	return new Class({
		type: "array",
		element,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _custom(Class, fn, _params) {
	const norm = normalizeParams(_params);
	norm.abort ?? (norm.abort = true);
	return new Class({
		type: "custom",
		check: "custom",
		fn,
		...norm
	});
}
// @__NO_SIDE_EFFECTS__
function _refine(Class, fn, _params) {
	return new Class({
		type: "custom",
		check: "custom",
		fn,
		...normalizeParams(_params)
	});
}
// @__NO_SIDE_EFFECTS__
function _superRefine(fn, params) {
	const ch = /* @__PURE__ */ _check((payload) => {
		payload.addIssue = (issue$2) => {
			if (typeof issue$2 === "string") payload.issues.push(issue(issue$2, payload.value, ch._zod.def));
			else {
				const _issue = issue$2;
				if (_issue.fatal) _issue.continue = false;
				_issue.code ?? (_issue.code = "custom");
				if (!("input" in _issue)) _issue.input = payload.value;
				_issue.inst ?? (_issue.inst = ch);
				_issue.continue ?? (_issue.continue = !ch._zod.def.abort);
				payload.issues.push(issue(_issue));
			}
		};
		return fn(payload.value, payload);
	}, params);
	return ch;
}
// @__NO_SIDE_EFFECTS__
function _check(fn, params) {
	const ch = new $ZodCheck({
		check: "custom",
		...normalizeParams(params)
	});
	ch._zod.check = fn;
	return ch;
}
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/to-json-schema.js
function assignProps(target, ...sources) {
	for (const source of sources) for (const key of Reflect.ownKeys(source)) if (Object.prototype.propertyIsEnumerable.call(source, key)) assignProp(target, key, source[key]);
	return target;
}
function initializeContext(params) {
	let target = params?.target ?? "draft-2020-12";
	if (target === "draft-4") target = "draft-04";
	if (target === "draft-7") target = "draft-07";
	return {
		processors: params.processors ?? {},
		metadataRegistry: params?.metadata ?? globalRegistry,
		target,
		unrepresentable: params?.unrepresentable ?? "throw",
		override: params?.override ?? (() => {}),
		io: params?.io ?? "output",
		counter: 0,
		seen: /* @__PURE__ */ new Map(),
		sharedDefsExtractedFor: void 0,
		sharedEmitDoneFor: void 0,
		cycles: params?.cycles ?? "ref",
		reused: params?.reused ?? "inline",
		intersections: [],
		deferred: [],
		external: params?.external ?? void 0
	};
}
/**
* Applies the `unrepresentable` setting at a site that has no JSON Schema equivalent. Throws
* `message` unless the setting (or the handler's return value) says otherwise. Returns `true` if a
* custom JSON Schema was written into `json`, in which case the caller must not write its own.
*/
function handleUnrepresentable(schema, ctx, json, params, message) {
	const result = typeof ctx.unrepresentable === "function" ? ctx.unrepresentable({
		zodSchema: schema,
		path: params.path,
		message
	}) : ctx.unrepresentable;
	if (result === "any") return false;
	if (result === void 0 || result === "throw") throw new Error(message);
	Object.assign(json, result);
	return true;
}
function process$1(schema, ctx, _params = {
	path: [],
	schemaPath: []
}) {
	var _a;
	const def = schema._zod.def;
	const seen = ctx.seen.get(schema);
	if (seen) {
		seen.count++;
		if (_params.schemaPath.includes(schema)) seen.cycle = _params.path;
		return seen.schema;
	}
	const result = {
		schema: {},
		count: 1,
		cycle: void 0,
		path: _params.path
	};
	ctx.seen.set(schema, result);
	ctx.sharedDefsExtractedFor = void 0;
	ctx.sharedEmitDoneFor = void 0;
	const overrideSchema = schema._zod.toJSONSchema?.();
	if (overrideSchema) result.schema = overrideSchema;
	else {
		const params = {
			..._params,
			schemaPath: [..._params.schemaPath, schema],
			path: _params.path
		};
		if (schema._zod.processJSONSchema) schema._zod.processJSONSchema(ctx, result.schema, params);
		else {
			const _json = result.schema;
			const processor = ctx.processors[def.type];
			if (!processor) throw new Error(`[toJSONSchema]: Non-representable type encountered: ${def.type}`);
			processor(schema, ctx, _json, params);
		}
		const parent = schema._zod.parent;
		if (parent) {
			if (!result.ref) result.ref = parent;
			process$1(parent, ctx, params);
			ctx.seen.get(parent).isParent = true;
		}
	}
	const meta = ctx.metadataRegistry.get(schema);
	if (meta) assignProps(result.schema, meta);
	if (ctx.io === "input" && isTransforming(schema)) {
		delete result.schema.examples;
		delete result.schema.default;
	}
	if (ctx.io === "input" && "_prefault" in result.schema) (_a = result.schema).default ?? (_a.default = result.schema._prefault);
	delete result.schema._prefault;
	return ctx.seen.get(schema).schema;
}
function encodeJSONPointerSegment(segment) {
	return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}
function extractDefs(ctx, schema) {
	const root = ctx.seen.get(schema);
	if (!root) throw new Error("Unprocessed schema. This is a bug in Zod.");
	if (ctx.external && ctx.sharedDefsExtractedFor === ctx.external) return;
	const idToSchema = /* @__PURE__ */ new Map();
	for (const entry of ctx.seen.entries()) {
		const id = ctx.metadataRegistry.get(entry[0])?.id;
		if (id) {
			const existing = idToSchema.get(id);
			if (existing && existing !== entry[0]) throw new Error(`Duplicate schema id "${id}" detected during JSON Schema conversion. Two different schemas cannot share the same id when converted together.`);
			idToSchema.set(id, entry[0]);
		}
	}
	const makeURI = (entry) => {
		const defsSegment = ctx.target === "draft-2020-12" ? "$defs" : "definitions";
		if (ctx.external) {
			const externalId = ctx.external.registry.get(entry[0])?.id;
			const uriGenerator = ctx.external.uri ?? ((id) => id);
			if (externalId) return { ref: uriGenerator(externalId) };
			const id = entry[1].defId ?? entry[1].schema.id ?? `schema${ctx.counter++}`;
			entry[1].defId = id;
			return {
				defId: id,
				ref: `${uriGenerator("__shared")}#/${defsSegment}/${encodeJSONPointerSegment(id)}`
			};
		}
		const uriPrefix = `#`;
		const defUriPrefix = `${uriPrefix}/${defsSegment}/`;
		if (entry[1] === root && !entry[1].schema.id) return { ref: uriPrefix };
		const defId = entry[1].schema.id ?? `__schema${ctx.counter++}`;
		return {
			defId,
			ref: defUriPrefix + encodeJSONPointerSegment(defId)
		};
	};
	const extractToDef = (entry) => {
		if (entry[1].schema.$ref) return;
		const seen = entry[1];
		const { ref, defId } = makeURI(entry);
		seen.def = { ...seen.schema };
		if (defId) seen.defId = defId;
		const schema = seen.schema;
		for (const key in schema) delete schema[key];
		schema.$ref = ref;
	};
	if (ctx.cycles === "throw") for (const entry of ctx.seen.entries()) {
		const seen = entry[1];
		if (seen.cycle) throw new Error(`Cycle detected: #/${seen.cycle?.join("/")}/<root>

Set the \`cycles\` parameter to \`"ref"\` to resolve cyclical schemas with defs.`);
	}
	for (const entry of ctx.seen.entries()) {
		const seen = entry[1];
		if (schema === entry[0]) {
			extractToDef(entry);
			continue;
		}
		if (ctx.external) {
			const ext = ctx.external.registry.get(entry[0])?.id;
			if (schema !== entry[0] && ext) {
				extractToDef(entry);
				continue;
			}
		}
		if (ctx.metadataRegistry.get(entry[0])?.id) {
			extractToDef(entry);
			continue;
		}
		if (seen.cycle) {
			extractToDef(entry);
			continue;
		}
		if (seen.count > 1) {
			if (ctx.reused === "ref") {
				extractToDef(entry);
				continue;
			}
		}
	}
	if (ctx.external) ctx.sharedDefsExtractedFor = ctx.external;
}
/** Rewrites `anyOf: [{type: "a"}, {type: "b"}]` to `type: ["a", "b"]`, which every JSON Schema draft treats as equivalent and most consumers render far better for the nullable case. Only branches that are a bare type assertion qualify — anything carrying a constraint, `$ref`, `const` or metadata is left alone. Runs after `flattenRef`, so a branch an override decorated or `$defs` extraction turned into a `$ref` is no longer bare and correctly stays in `anyOf`. `oneOf` is excluded: `integer` and `number` overlap, so "exactly one" and "at least one" are not the same there. OpenAPI 3.0 is excluded: its `type` must be a single string. */
function compactTypeUnion(schema) {
	const options = schema.anyOf;
	if (!Array.isArray(options) || options.length === 0 || schema.type !== void 0) return;
	const types = [];
	for (const option of options) {
		if (!option || typeof option !== "object") return;
		compactTypeUnion(option);
		const keys = Object.keys(option);
		if (keys.length !== 1 || keys[0] !== "type") return;
		const type = option.type;
		for (const member of Array.isArray(type) ? type : [type]) {
			if (typeof member !== "string") return;
			if (!types.includes(member)) types.push(member);
		}
	}
	delete schema.anyOf;
	schema.type = types.length === 1 ? types[0] : types;
}
/** Keywords `foldIntersection` knows how to combine. Anything else — `$ref`, `patternProperties`,
* an annotation like `description` — makes a member unfoldable, so a constraint this does not
* understand leaves the `allOf` alone instead of being silently dropped or misattributed. */
const FOLDABLE_KEYS = /* @__PURE__ */ new Set([
	"type",
	"properties",
	"required",
	"additionalProperties"
]);
const UNION_KEYS = ["oneOf", "anyOf"];
/** A member's constraint on a key it does not declare itself. A `catchall` states one; `false`, an absent `additionalProperties`, and the empty schema a loose object emits state nothing. */
function undeclaredConstraint(member) {
	const extra = member.additionalProperties;
	if (extra === void 0 || extra === false || typeof extra !== "object" || extra === null) return null;
	return Object.keys(extra).length ? extra : null;
}
/** Combines object members into the single object they describe together, or returns `null` if any of them carries a keyword outside {@link FOLDABLE_KEYS}. */
function foldObjects(members) {
	const objects = [];
	for (const member of members) {
		if (typeof member !== "object" || member.type !== "object") return null;
		for (const key in member) if (!FOLDABLE_KEYS.has(key)) return null;
		objects.push(member);
	}
	const properties = {};
	const required = /* @__PURE__ */ new Set();
	for (const object of objects) {
		for (const key in object.properties) {
			if (Object.prototype.hasOwnProperty.call(properties, key)) continue;
			const parts = [];
			for (const other of objects) {
				const part = other.properties?.[key] ?? undeclaredConstraint(other);
				if (part === null || part === void 0) continue;
				if (!parts.some((seen) => JSON.stringify(seen) === JSON.stringify(part))) parts.push(part);
			}
			assignProp(properties, key, parts.length === 1 ? parts[0] : foldObjects(parts) ?? { allOf: parts });
		}
		for (const key of object.required ?? []) required.add(key);
	}
	const folded = {
		type: "object",
		properties
	};
	if (required.size) folded.required = [...required];
	if (objects.every((object) => object.additionalProperties === false)) folded.additionalProperties = false;
	else {
		const constraints = [];
		for (const object of objects) {
			const constraint = undeclaredConstraint(object);
			if (constraint && !constraints.some((seen) => JSON.stringify(seen) === JSON.stringify(constraint))) constraints.push(constraint);
		}
		if (constraints.length === 1) folded.additionalProperties = constraints[0];
		else if (constraints.length > 1) folded.additionalProperties = { allOf: constraints };
	}
	return folded;
}
/** `additionalProperties` in an `allOf` member sees only that member's own `properties`, so two
* closed object members reject each other's keys and the schema validates nothing. Zod's parser
* pools the key sets instead — `handleIntersectionResults` reports a key as unrecognized only when
* *every* side rejects it — so the emitted schema has to pool them too, and folding the members
* into one object is the encoding that says so on every target.
*
* This runs from `finalize`, after `extractDefs`, which is what keeps it clear of the `$ref`
* machinery: a member extracted into `$defs` is already a `$ref` by now and declines to fold, so it
* keeps its reference and its own closedness rather than being inlined as a stale copy. */
function foldIntersection(json) {
	const allOf = json.allOf;
	if (!Array.isArray(allOf) || allOf.length < 2) return;
	for (const key of FOLDABLE_KEYS) if (key in json) return;
	const unions = allOf.filter((m) => UNION_KEYS.some((k) => Array.isArray(m[k])));
	let folded = null;
	if (!unions.length) folded = foldObjects(allOf);
	else {
		const union = unions[0];
		const keyword = UNION_KEYS.find((k) => Array.isArray(union[k]));
		if (Object.keys(union).length !== 1) return;
		const rest = allOf.filter((m) => m !== union);
		const branches = union[keyword].map((branch) => foldObjects([...rest, branch]));
		if (branches.some((b) => !b)) return;
		folded = { [keyword]: branches };
	}
	if (!folded) return;
	delete json.allOf;
	assignProps(json, folded);
}
function finalize(ctx, schema) {
	const root = ctx.seen.get(schema);
	if (!root) throw new Error("Unprocessed schema. This is a bug in Zod.");
	const flattenRef = (zodSchema) => {
		const seen = ctx.seen.get(zodSchema);
		if (seen.ref === null) return;
		const schema = seen.def ?? seen.schema;
		const _cached = { ...schema };
		const ref = seen.ref;
		seen.ref = null;
		if (ref) {
			flattenRef(ref);
			const refSeen = ctx.seen.get(ref);
			const refSchema = refSeen.schema;
			if (refSchema.$ref && (ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0")) {
				schema.allOf = schema.allOf ?? [];
				schema.allOf.push(refSchema);
			} else assignProps(schema, refSchema);
			assignProps(schema, _cached);
			if (zodSchema._zod.parent === ref) for (const key in schema) {
				if (key === "$ref" || key === "allOf") continue;
				if (!(key in _cached)) delete schema[key];
			}
			if (refSchema.$ref && refSeen.def) for (const key in schema) {
				if (key === "$ref" || key === "allOf") continue;
				if (key in refSeen.def && JSON.stringify(schema[key]) === JSON.stringify(refSeen.def[key])) delete schema[key];
			}
		}
		const parent = zodSchema._zod.parent;
		if (parent && parent !== ref) {
			flattenRef(parent);
			const parentSeen = ctx.seen.get(parent);
			if (parentSeen?.schema.$ref) {
				schema.$ref = parentSeen.schema.$ref;
				if (parentSeen.def) for (const key in schema) {
					if (key === "$ref" || key === "allOf") continue;
					if (key in parentSeen.def && JSON.stringify(schema[key]) === JSON.stringify(parentSeen.def[key])) delete schema[key];
				}
			}
		}
		ctx.override({
			zodSchema,
			jsonSchema: schema,
			path: seen.path ?? []
		});
	};
	if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) {
		for (const entry of [...ctx.seen.entries()].reverse()) flattenRef(entry[0]);
		if (ctx.target !== "openapi-3.0") for (const entry of ctx.seen.entries()) compactTypeUnion(entry[1].def ?? entry[1].schema);
		for (const rewrite of ctx.deferred) rewrite();
		if (ctx.intersections.length) {
			const carriers = /* @__PURE__ */ new Map();
			for (const seen of ctx.seen.values()) for (const json of [seen.schema, seen.def]) {
				const allOf = json?.allOf;
				if (!Array.isArray(allOf)) continue;
				const existing = carriers.get(allOf);
				if (existing) existing.push(json);
				else carriers.set(allOf, [json]);
			}
			for (const allOf of ctx.intersections) for (const json of carriers.get(allOf) ?? []) foldIntersection(json);
		}
	}
	const result = {};
	if (ctx.target === "draft-2020-12") result.$schema = "https://json-schema.org/draft/2020-12/schema";
	else if (ctx.target === "draft-07") result.$schema = "http://json-schema.org/draft-07/schema#";
	else if (ctx.target === "draft-04") result.$schema = "http://json-schema.org/draft-04/schema#";
	else if (ctx.target === "openapi-3.0") {}
	if (ctx.external?.uri) {
		const id = ctx.external.registry.get(schema)?.id;
		if (!id) throw new Error("Schema is missing an `id` property");
		result.$id = ctx.external.uri(id);
	}
	assignProps(result, root.defId ? root.schema : root.def ?? root.schema);
	const rootMetaId = ctx.metadataRegistry.get(schema)?.id;
	if (rootMetaId !== void 0 && result.id === rootMetaId) delete result.id;
	const defs = ctx.external?.defs ?? {};
	if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) for (const entry of ctx.seen.entries()) {
		const seen = entry[1];
		if (seen.def && seen.defId) {
			if (seen.def.id === seen.defId) delete seen.def.id;
			assignProp(defs, seen.defId, seen.def);
		}
	}
	if (ctx.external) ctx.sharedEmitDoneFor = ctx.external;
	if (ctx.external) {} else if (Object.keys(defs).length > 0) {
		if (ctx.target === "draft-2020-12") result.$defs = defs;
		else result.definitions = defs;
	}
	try {
		const finalized = JSON.parse(JSON.stringify(result));
		Object.defineProperty(finalized, "~standard", {
			value: {
				...schema["~standard"],
				jsonSchema: {
					input: createStandardJSONSchemaMethod(schema, "input", ctx.processors),
					output: createStandardJSONSchemaMethod(schema, "output", ctx.processors)
				}
			},
			enumerable: false,
			writable: false
		});
		return finalized;
	} catch (_err) {
		throw new Error("Error converting schema to JSON.");
	}
}
function isTransforming(_schema, _ctx) {
	const ctx = _ctx ?? { seen: /* @__PURE__ */ new Set() };
	if (ctx.seen.has(_schema)) return false;
	ctx.seen.add(_schema);
	const def = _schema._zod.def;
	if (def.type === "transform") return true;
	if (def.type === "array") return isTransforming(def.element, ctx);
	if (def.type === "set") return isTransforming(def.valueType, ctx);
	if (def.type === "lazy") return isTransforming(def.getter(), ctx);
	if (def.type === "promise" || def.type === "optional" || def.type === "nonoptional" || def.type === "nullable" || def.type === "readonly" || def.type === "default" || def.type === "prefault" || def.type === "catch") return isTransforming(def.innerType, ctx);
	if (def.type === "intersection") return isTransforming(def.left, ctx) || isTransforming(def.right, ctx);
	if (def.type === "record" || def.type === "map") return isTransforming(def.keyType, ctx) || isTransforming(def.valueType, ctx);
	if (def.type === "pipe") {
		if (_schema._zod.traits.has("$ZodCodec")) return true;
		return isTransforming(def.in, ctx) || isTransforming(def.out, ctx);
	}
	if (def.type === "object") {
		for (const key in def.shape) if (isTransforming(def.shape[key], ctx)) return true;
		return false;
	}
	if (def.type === "union") {
		for (const option of def.options) if (isTransforming(option, ctx)) return true;
		return false;
	}
	if (def.type === "tuple") {
		for (const item of def.items) if (isTransforming(item, ctx)) return true;
		if (def.rest && isTransforming(def.rest, ctx)) return true;
		return false;
	}
	return false;
}
/**
* Creates a toJSONSchema method for a schema instance.
* This encapsulates the logic of initializing context, processing, extracting defs, and finalizing.
*/
const createToJSONSchemaMethod = (schema, processors = {}) => (params) => {
	const ctx = initializeContext({
		...params,
		processors
	});
	process$1(schema, ctx);
	extractDefs(ctx, schema);
	return finalize(ctx, schema);
};
const createStandardJSONSchemaMethod = (schema, io, processors = {}) => (params) => {
	const { libraryOptions, target } = params ?? {};
	const ctx = initializeContext({
		...libraryOptions ?? {},
		target,
		io,
		processors
	});
	process$1(schema, ctx);
	extractDefs(ctx, schema);
	return finalize(ctx, schema);
};
// ../../node_modules/@workflow/world/node_modules/zod/v4/core/json-schema-processors.js
const formatMap = {
	guid: "uuid",
	url: "uri",
	datetime: "date-time",
	json_string: "json-string",
	regex: ""
};
const stringProcessor = (schema, ctx, _json, _params) => {
	const json = _json;
	json.type = "string";
	const { minimum, maximum, format, patterns, contentEncoding, laxFormat } = schema._zod.bag;
	if (typeof minimum === "number") json.minLength = minimum;
	if (typeof maximum === "number") json.maxLength = maximum;
	if (format) {
		json.format = formatMap[format] ?? format;
		if (json.format === "") delete json.format;
		if (format === "time" || laxFormat) delete json.format;
	}
	if (contentEncoding) json.contentEncoding = contentEncoding;
	if (patterns && patterns.size > 0) {
		const patternList = [...patterns];
		if (patternList.length === 1) json.pattern = patternList[0].source;
		else if (patternList.length > 1) json.allOf = [...patternList.map((regex) => ({
			...ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0" ? { type: "string" } : {},
			pattern: regex.source
		}))];
	}
};
const numberProcessor = (schema, ctx, _json, params) => {
	const json = _json;
	const { minimum, maximum, format, multipleOf, exclusiveMaximum, exclusiveMinimum } = schema._zod.bag;
	if (typeof format === "string" && format.includes("int")) json.type = "integer";
	else json.type = "number";
	const exMin = typeof exclusiveMinimum === "number" && exclusiveMinimum >= (minimum ?? Number.NEGATIVE_INFINITY);
	const exMax = typeof exclusiveMaximum === "number" && exclusiveMaximum <= (maximum ?? Number.POSITIVE_INFINITY);
	const legacy = ctx.target === "draft-04" || ctx.target === "openapi-3.0";
	if (exMin) {
		if (legacy) {
			json.minimum = exclusiveMinimum;
			json.exclusiveMinimum = true;
		} else json.exclusiveMinimum = exclusiveMinimum;
	} else if (typeof minimum === "number") json.minimum = minimum;
	if (exMax) {
		if (legacy) {
			json.maximum = exclusiveMaximum;
			json.exclusiveMaximum = true;
		} else json.exclusiveMaximum = exclusiveMaximum;
	} else if (typeof maximum === "number") json.maximum = maximum;
	if (typeof multipleOf === "number") {
		if (Number.isFinite(multipleOf) && multipleOf !== 0) json.multipleOf = Math.abs(multipleOf);
		else handleUnrepresentable(schema, ctx, json, params, `A multipleOf divisor of ${multipleOf} cannot be represented in JSON Schema`);
	}
};
const booleanProcessor = (_schema, _ctx, json, _params) => {
	json.type = "boolean";
};
const nullProcessor = (_schema, ctx, json, _params) => {
	if (ctx.target === "openapi-3.0") {
		json.type = "string";
		json.nullable = true;
		json.enum = [null];
	} else json.type = "null";
};
const undefinedProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "Undefined cannot be represented in JSON Schema");
};
const neverProcessor = (_schema, _ctx, json, _params) => {
	json.not = {};
};
const dateProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "Date cannot be represented in JSON Schema");
};
const enumProcessor = (schema, _ctx, json, _params) => {
	const def = schema._zod.def;
	const values = getEnumValues(def.entries);
	if (values.length === 0) {
		json.not = {};
		return;
	}
	if (values.every((v) => typeof v === "number")) json.type = "number";
	if (values.every((v) => typeof v === "string")) json.type = "string";
	json.enum = values;
};
const literalProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	if (def.values.length === 0) {
		json.not = {};
		return;
	}
	const vals = [];
	for (const val of def.values) if (val === void 0) {
		if (handleUnrepresentable(schema, ctx, json, params, "Literal `undefined` cannot be represented in JSON Schema")) return;
	} else if (typeof val === "bigint") {
		if (handleUnrepresentable(schema, ctx, json, params, "BigInt literals cannot be represented in JSON Schema")) return;
		vals.push(Number(val));
	} else vals.push(val);
	if (vals.length === 0) {} else if (vals.length === 1) {
		const val = vals[0];
		json.type = val === null ? "null" : typeof val;
		if (ctx.target === "draft-04" || ctx.target === "openapi-3.0") json.enum = [val];
		else json.const = val;
	} else {
		if (vals.every((v) => typeof v === "number")) json.type = "number";
		if (vals.every((v) => typeof v === "string")) json.type = "string";
		if (vals.every((v) => typeof v === "boolean")) json.type = "boolean";
		if (vals.every((v) => v === null)) json.type = "null";
		json.enum = vals;
	}
};
const templateLiteralProcessor = (schema, _ctx, json, _params) => {
	const _json = json;
	const pattern = schema._zod.pattern;
	if (!pattern) throw new Error("Pattern not found in template literal");
	_json.type = "string";
	_json.pattern = pattern.source;
};
const customProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "Custom types cannot be represented in JSON Schema");
};
const transformProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "Transforms cannot be represented in JSON Schema");
};
const arrayProcessor = (schema, ctx, _json, params) => {
	const json = _json;
	const def = schema._zod.def;
	const { minimum, maximum } = schema._zod.bag;
	if (typeof minimum === "number") json.minItems = minimum;
	if (typeof maximum === "number") json.maxItems = maximum;
	json.type = "array";
	json.items = process$1(def.element, ctx, {
		...params,
		path: [...params.path, "items"]
	});
};
function inputOptin(schema) {
	const def = schema._zod.def;
	if (def.type === "pipe" && def.in._zod.traits.has("$ZodTransform")) return inputOptin(def.out);
	if (def.type === "catch") return inputOptin(def.innerType);
	return schema._zod.optin;
}
const objectProcessor = (schema, ctx, _json, params) => {
	const json = _json;
	const def = schema._zod.def;
	const shape = def.shape;
	if (Object.getOwnPropertySymbols(shape).length && handleUnrepresentable(schema, ctx, json, params, "Symbol keys cannot be represented in JSON Schema")) return;
	json.type = "object";
	json.properties = {};
	for (const key in shape) assignProp(json.properties, key, process$1(shape[key], ctx, {
		...params,
		path: [
			...params.path,
			"properties",
			key
		]
	}));
	const allKeys = new Set(Object.keys(shape));
	const requiredKeys = new Set([...allKeys].filter((key) => {
		const field = def.shape[key];
		if (ctx.io === "input") return inputOptin(field) === void 0;
		else return field._zod.optout === void 0;
	}));
	if (requiredKeys.size > 0) json.required = Array.from(requiredKeys);
	if (def.catchall?._zod.def.type === "never") json.additionalProperties = false;
	else if (!def.catchall) {
		if (ctx.io === "output") json.additionalProperties = false;
	} else if (def.catchall) json.additionalProperties = process$1(def.catchall, ctx, {
		...params,
		path: [...params.path, "additionalProperties"]
	});
};
const unionProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	const isExclusive = def.inclusive === false;
	const options = def.options.map((x, i) => process$1(x, ctx, {
		...params,
		path: [
			...params.path,
			isExclusive ? "oneOf" : "anyOf",
			i
		]
	}));
	if (isExclusive) json.oneOf = options;
	else json.anyOf = options;
};
const intersectionProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	const a = process$1(def.left, ctx, {
		...params,
		path: [
			...params.path,
			"allOf",
			0
		]
	});
	const b = process$1(def.right, ctx, {
		...params,
		path: [
			...params.path,
			"allOf",
			1
		]
	});
	const isSimpleIntersection = (val) => "allOf" in val && Object.keys(val).length === 1;
	const allOf = [...isSimpleIntersection(a) ? a.allOf : [a], ...isSimpleIntersection(b) ? b.allOf : [b]];
	json.allOf = allOf;
	ctx.intersections.push(allOf);
};
/** JSON object keys are always strings, so a numeric record key schema is re-expressed over the
* numeric-string form the record parser matches. Deferred to `finalize`, after the flatten: a key
* behind a wrapper only carries its own `type` before then, and a union key only has its branches.
*
* A numeric bound cannot apply to a property name, so `minimum` and its siblings are dropped rather
* than carried over: keeping them beside `type: "string"` reproduces the match-nothing schema this
* exists to fix. A key that carries one therefore emits wider than the record parses — `z.record(z.number().min(5), V)`
* accepts `"3"` — which is the deliberate trade, since throwing on it would reject an ordinary schema
* outright. */
function stringifyKeyNames(bySchema, json, visited) {
	if (json.$ref) {
		if (visited.has(json)) return json;
		visited.add(json);
		const def = bySchema.get(json)?.def;
		if (!def) return json;
		const inlined = stringifyKeyNames(bySchema, def, visited);
		return inlined === def ? json : inlined;
	}
	for (const keyword of ["anyOf", "oneOf"]) {
		const branches = json[keyword];
		if (!Array.isArray(branches)) continue;
		const mapped = branches.map((branch) => stringifyKeyNames(bySchema, branch, visited));
		if (mapped.some((branch, i) => branch !== branches[i])) json = {
			...json,
			[keyword]: mapped
		};
	}
	const types = Array.isArray(json.type) ? json.type : [json.type];
	const numericType = !types.includes("string") && types.some((t) => t === "number" || t === "integer");
	const values = json.enum ?? (json.const !== void 0 ? [json.const] : void 0);
	if (!numericType && !values?.some((v) => typeof v === "number")) return json;
	const { minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf, format, id, ...rest } = json;
	if (rest.enum) rest.enum = rest.enum.map((v) => typeof v === "number" ? String(v) : v);
	else if (typeof rest.const === "number") rest.const = String(rest.const);
	if (!numericType) return rest;
	rest.type = "string";
	if (!values) rest.pattern = (types.includes("number") ? number$2 : integer).source;
	return rest;
}
/** Every record of one conversion, so the carriers are found in a single pass rather than once per record. */
const pendingRecords = /* @__PURE__ */ new WeakMap();
function rewriteKeyNames(ctx) {
	const bySchema = /* @__PURE__ */ new Map();
	for (const entry of ctx.seen.values()) if (entry.def && !bySchema.has(entry.schema)) bySchema.set(entry.schema, entry);
	const rewrites = /* @__PURE__ */ new Map();
	for (const record of pendingRecords.get(ctx) ?? []) {
		const seen = ctx.seen.get(record);
		const names = (seen?.def ?? seen?.schema)?.propertyNames;
		if (!names || names === true || rewrites.has(names)) continue;
		const rewritten = stringifyKeyNames(bySchema, names, /* @__PURE__ */ new Set());
		if (rewritten !== names) rewrites.set(names, rewritten);
	}
	if (!rewrites.size) return;
	for (const entry of ctx.seen.values()) for (const carrier of [entry.schema, entry.def]) {
		const rewritten = carrier && rewrites.get(carrier.propertyNames);
		if (rewritten) carrier.propertyNames = rewritten;
	}
}
const recordProcessor = (schema, ctx, _json, params) => {
	const json = _json;
	const def = schema._zod.def;
	json.type = "object";
	const keyType = def.keyType;
	const patterns = keyType._zod.bag?.patterns;
	if (def.mode === "loose" && patterns && patterns.size > 0) {
		const valueSchema = process$1(def.valueType, ctx, {
			...params,
			path: [
				...params.path,
				"patternProperties",
				"*"
			]
		});
		json.patternProperties = {};
		for (const pattern of patterns) assignProp(json.patternProperties, pattern.source, valueSchema);
	} else {
		if (ctx.target === "draft-07" || ctx.target === "draft-2020-12") {
			json.propertyNames = process$1(def.keyType, ctx, {
				...params,
				path: [...params.path, "propertyNames"]
			});
			let pending = pendingRecords.get(ctx);
			if (!pending) {
				pending = [];
				pendingRecords.set(ctx, pending);
				ctx.deferred.push(() => rewriteKeyNames(ctx));
			}
			pending.push(schema);
		}
		json.additionalProperties = process$1(def.valueType, ctx, {
			...params,
			path: [...params.path, "additionalProperties"]
		});
	}
	const keyValues = keyType._zod.values;
	const omittableOnInput = ctx.io === "input" && inputOptin(def.valueType) !== void 0;
	if (keyValues && !def.partial && !omittableOnInput) {
		const validKeyValues = [...keyValues].filter((v) => typeof v === "string" || typeof v === "number");
		if (validKeyValues.length > 0) json.required = validKeyValues.map(String);
	}
};
const nullableProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	const inner = process$1(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	if (ctx.target === "openapi-3.0") {
		seen.ref = def.innerType;
		json.nullable = true;
	} else json.anyOf = [inner, { type: "null" }];
};
const nonoptionalProcessor = (schema, ctx, _json, params) => {
	const def = schema._zod.def;
	process$1(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = def.innerType;
};
/** Round-trips a default value through JSON so the emitted schema is guaranteed to be valid JSON.
* A BigInt has no reliable encoding, so it goes through `unrepresentable` like any other
* unrepresentable value. Returns a sentinel when the caller must not write a default of its own. */
const UNREPRESENTABLE_DEFAULT = Symbol();
function serializeDefaultValue(value, schema, ctx, json, params) {
	let unrepresentable = false;
	const serialized = JSON.stringify(value, (_, val) => {
		if (typeof val !== "bigint") return val;
		unrepresentable = true;
		return null;
	});
	if (!unrepresentable) return JSON.parse(serialized);
	handleUnrepresentable(schema, ctx, json, params, "BigInt defaults cannot be represented in JSON Schema");
	return UNREPRESENTABLE_DEFAULT;
}
const defaultProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	process$1(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = def.innerType;
	const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
	if (value !== UNREPRESENTABLE_DEFAULT) json.default = value;
};
const prefaultProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	process$1(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = def.innerType;
	if (ctx.io !== "input") return;
	const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
	if (value !== UNREPRESENTABLE_DEFAULT) json._prefault = value;
};
const catchProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	process$1(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = def.innerType;
	let catchValue;
	try {
		catchValue = def.catchValue(void 0);
	} catch {
		handleUnrepresentable(schema, ctx, json, params, "Dynamic catch values are not supported in JSON Schema");
		return;
	}
	json.default = catchValue;
};
const pipeProcessor = (schema, ctx, _json, params) => {
	const def = schema._zod.def;
	const inIsTransform = def.in._zod.traits.has("$ZodTransform");
	const innerType = ctx.io === "input" ? inIsTransform ? def.out : def.in : def.out;
	process$1(innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = innerType;
};
const readonlyProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	process$1(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = def.innerType;
	json.readOnly = true;
};
const optionalProcessor = (schema, ctx, _json, params) => {
	const def = schema._zod.def;
	process$1(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = def.innerType;
};
const lazyProcessor = (schema, ctx, _json, params) => {
	const innerType = schema._zod.innerType;
	process$1(innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = innerType;
};
// ../../node_modules/@workflow/world/node_modules/zod/v4/classic/errors.js
const _installedErrorProtos = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
function _lazyMethod(proto, key, make) {
	Object.defineProperty(proto, key, {
		configurable: true,
		enumerable: false,
		get() {
			const value = make(this);
			Object.defineProperty(this, key, {
				value,
				configurable: true,
				writable: true
			});
			return value;
		},
		set(value) {
			Object.defineProperty(this, key, {
				value,
				configurable: true,
				writable: true
			});
		}
	});
}
const initializer = (inst, issues) => {
	$ZodError.init(inst, issues);
	inst.name = "ZodError";
	const proto = Object.getPrototypeOf(inst);
	if (_installedErrorProtos.has(proto)) return;
	_installedErrorProtos.add(proto);
	_lazyMethod(proto, "format", (self) => (mapper) => formatError(self, mapper));
	_lazyMethod(proto, "flatten", (self) => (mapper) => flattenError(self, mapper));
	_lazyMethod(proto, "addIssue", (self) => (issue) => {
		self.issues.push(issue);
		self.message = JSON.stringify(self.issues, jsonStringifyReplacer, 2);
	});
	_lazyMethod(proto, "addIssues", (self) => (issues) => {
		self.issues.push(...issues);
		self.message = JSON.stringify(self.issues, jsonStringifyReplacer, 2);
	});
	Object.defineProperty(proto, "isEmpty", {
		configurable: true,
		enumerable: false,
		get() {
			return this.issues.length === 0;
		}
	});
};
const ZodRealError = /*@__PURE__*/ $constructor("ZodError", initializer, void 0, { Parent: Error });
// ../../node_modules/@workflow/world/node_modules/zod/v4/classic/parse.js
const parse = /* @__PURE__ */ _parse(ZodRealError);
const parseAsync = /* @__PURE__ */ _parseAsync(ZodRealError);
const safeParse = /* @__PURE__ */ _safeParse(ZodRealError);
const safeParseAsync = /* @__PURE__ */ _safeParseAsync(ZodRealError);
const encode = /* @__PURE__ */ _encode(ZodRealError);
const decode = /* @__PURE__ */ _decode(ZodRealError);
const encodeAsync = /* @__PURE__ */ _encodeAsync(ZodRealError);
const decodeAsync = /* @__PURE__ */ _decodeAsync(ZodRealError);
const safeEncode = /* @__PURE__ */ _safeEncode(ZodRealError);
const safeDecode = /* @__PURE__ */ _safeDecode(ZodRealError);
const safeEncodeAsync = /* @__PURE__ */ _safeEncodeAsync(ZodRealError);
const safeDecodeAsync = /* @__PURE__ */ _safeDecodeAsync(ZodRealError);
// ../../node_modules/@workflow/world/node_modules/zod/v4/classic/schemas.js
function _ensureDefaultLocale() {
	if (!globalConfig.localeError) config(en_default());
}
function _ensureDefaultMemoizer() {
	if (!globalConfig.memoizer) config({ memoizer: memoizer() });
}
const ZodType = /*@__PURE__*/ $constructor("ZodType", (inst, def) => {
	_ensureDefaultLocale();
	$ZodType.init(inst, def);
	inst.def = def;
	inst.type = def.type;
	return inst;
}, {
	check(...chks) {
		const def = this.def;
		return this.clone(mergeDefs(def, { checks: [...def.checks ?? [], ...chks.map((ch) => typeof ch === "function" ? { _zod: {
			check: ch,
			def: { check: "custom" },
			onattach: []
		} } : ch)] }), { parent: true });
	},
	with(...chks) {
		return this.check(...chks);
	},
	clone(def, params) {
		return clone(this, def, params);
	},
	brand() {
		return this;
	},
	register(reg, meta) {
		reg.add(this, meta);
		return this;
	},
	refine(check, params) {
		return this.check(refine(check, params));
	},
	superRefine(refinement, params) {
		return this.check(superRefine(refinement, params));
	},
	overwrite(fn) {
		return this.check(/* @__PURE__ */ _overwrite(fn));
	},
	optional() {
		return optional(this);
	},
	exactOptional() {
		return exactOptional(this);
	},
	nullable() {
		return nullable(this);
	},
	nullish() {
		return optional(nullable(this));
	},
	nonoptional(params) {
		return nonoptional(this, params);
	},
	array() {
		return array(this);
	},
	or(arg) {
		return union([this, arg]);
	},
	and(arg) {
		return intersection(this, arg);
	},
	transform(tx) {
		return pipe(this, transform(tx));
	},
	default(d) {
		return _default(this, d);
	},
	prefault(d) {
		return prefault(this, d);
	},
	catch(params) {
		return _catch(this, params);
	},
	pipe(target) {
		return pipe(this, target);
	},
	readonly() {
		return readonly(this);
	},
	describe(description) {
		const cl = this.clone();
		globalRegistry.add(cl, { description });
		return cl;
	},
	meta(...args) {
		if (args.length === 0) return globalRegistry.get(this);
		const cl = this.clone();
		globalRegistry.add(cl, args[0]);
		return cl;
	},
	isOptional() {
		return this.safeParse(void 0).success;
	},
	isNullable() {
		return this.safeParse(null).success;
	},
	apply(fn, ...args) {
		return args.length === 0 ? fn(this) : fn(this, ...args);
	},
	get "~standard"() {
		return hide(this, "~standard", {
			...standardProps(this),
			jsonSchema: {
				input: createStandardJSONSchemaMethod(this, "input"),
				output: createStandardJSONSchemaMethod(this, "output")
			}
		});
	},
	set "~standard"(value) {
		own(this, "~standard", value);
	},
	parse: function _parse(data, params) {
		return parse(this, data, params, { callee: _parse });
	},
	parseAsync: async function _parseAsync(data, params) {
		return await parseAsync(this, data, params, { callee: _parseAsync });
	},
	safeParse(data, params) {
		return safeParse(this, data, params);
	},
	async safeParseAsync(data, params) {
		return safeParseAsync(this, data, params);
	},
	get spa() {
		return this?.safeParseAsync;
	},
	set spa(value) {
		own(this, "spa", value);
	},
	encode: function _encode(data, params) {
		return encode(this, data, params, { callee: _encode });
	},
	decode: function _decode(data, params) {
		return decode(this, data, params, { callee: _decode });
	},
	encodeAsync: async function _encodeAsync(data, params) {
		return await encodeAsync(this, data, params, { callee: _encodeAsync });
	},
	decodeAsync: async function _decodeAsync(data, params) {
		return await decodeAsync(this, data, params, { callee: _decodeAsync });
	},
	safeEncode(data, params) {
		return safeEncode(this, data, params);
	},
	safeDecode(data, params) {
		return safeDecode(this, data, params);
	},
	async safeEncodeAsync(data, params) {
		return safeEncodeAsync(this, data, params);
	},
	async safeDecodeAsync(data, params) {
		return safeDecodeAsync(this, data, params);
	},
	toJSONSchema(params) {
		return createToJSONSchemaMethod(this, {})(params);
	},
	get description() {
		return globalRegistry.get(this)?.description;
	},
	get _def() {
		return this._zod.def;
	}
});
/** @internal */
const _ZodString = /*@__PURE__*/ $constructor("_ZodString", (inst, def) => {
	$ZodString.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => stringProcessor(inst, ctx, json, params);
	const bag = inst._zod.bag;
	inst.format = bag.format ?? null;
	inst.minLength = bag.minimum ?? null;
	inst.maxLength = bag.maximum ?? null;
}, {
	regex(...args) {
		return this.check(/* @__PURE__ */ _regex(...args));
	},
	includes(...args) {
		return this.check(/* @__PURE__ */ _includes(...args));
	},
	startsWith(...args) {
		return this.check(/* @__PURE__ */ _startsWith(...args));
	},
	endsWith(...args) {
		return this.check(/* @__PURE__ */ _endsWith(...args));
	},
	min(...args) {
		return this.check(/* @__PURE__ */ _minLength(...args));
	},
	max(...args) {
		return this.check(/* @__PURE__ */ _maxLength(...args));
	},
	length(...args) {
		return this.check(/* @__PURE__ */ _length(...args));
	},
	nonempty(...args) {
		return this.check(/* @__PURE__ */ _minLength(1, ...args));
	},
	lowercase(params) {
		return this.check(/* @__PURE__ */ _lowercase(params));
	},
	uppercase(params) {
		return this.check(/* @__PURE__ */ _uppercase(params));
	},
	trim() {
		return this.check(/* @__PURE__ */ _trim());
	},
	normalize(...args) {
		return this.check(/* @__PURE__ */ _normalize(...args));
	},
	toLowerCase() {
		return this.check(/* @__PURE__ */ _toLowerCase());
	},
	toUpperCase() {
		return this.check(/* @__PURE__ */ _toUpperCase());
	},
	slugify() {
		return this.check(/* @__PURE__ */ _slugify());
	}
});
const ZodString = /*@__PURE__*/ $constructor("ZodString", (inst, def) => {
	$ZodString.init(inst, def);
	_ZodString.init(inst, def);
}, {
	email(params) {
		return this.check(/* @__PURE__ */ _email(ZodEmail, params));
	},
	url(params) {
		return this.check(/* @__PURE__ */ _url(ZodURL, params));
	},
	jwt(params) {
		return this.check(/* @__PURE__ */ _jwt(ZodJWT, params));
	},
	emoji(params) {
		return this.check(/* @__PURE__ */ _emoji(ZodEmoji, params));
	},
	guid(params) {
		return this.check(/* @__PURE__ */ _guid(ZodGUID, params));
	},
	uuid(params) {
		return this.check(/* @__PURE__ */ _uuid(ZodUUID, params));
	},
	uuidv4(params) {
		return this.check(/* @__PURE__ */ _uuidv4(ZodUUID, params));
	},
	uuidv6(params) {
		return this.check(/* @__PURE__ */ _uuidv6(ZodUUID, params));
	},
	uuidv7(params) {
		return this.check(/* @__PURE__ */ _uuidv7(ZodUUID, params));
	},
	nanoid(params) {
		return this.check(/* @__PURE__ */ _nanoid(ZodNanoID, params));
	},
	cuid(params) {
		return this.check(/* @__PURE__ */ _cuid(ZodCUID, params));
	},
	cuid2(params) {
		return this.check(/* @__PURE__ */ _cuid2(ZodCUID2, params));
	},
	ulid(params) {
		return this.check(/* @__PURE__ */ _ulid(ZodULID, params));
	},
	base64(params) {
		return this.check(/* @__PURE__ */ _base64(ZodBase64, params));
	},
	base64url(params) {
		return this.check(/* @__PURE__ */ _base64url(ZodBase64URL, params));
	},
	xid(params) {
		return this.check(/* @__PURE__ */ _xid(ZodXID, params));
	},
	ksuid(params) {
		return this.check(/* @__PURE__ */ _ksuid(ZodKSUID, params));
	},
	ipv4(params) {
		return this.check(/* @__PURE__ */ _ipv4(ZodIPv4, params));
	},
	ipv6(params) {
		return this.check(/* @__PURE__ */ _ipv6(ZodIPv6, params));
	},
	cidrv4(params) {
		return this.check(/* @__PURE__ */ _cidrv4(ZodCIDRv4, params));
	},
	cidrv6(params) {
		return this.check(/* @__PURE__ */ _cidrv6(ZodCIDRv6, params));
	},
	e164(params) {
		return this.check(/* @__PURE__ */ _e164(ZodE164, params));
	},
	datetime(params) {
		return this.check(/* @__PURE__ */ _isoDateTime(ZodISODateTime, params));
	},
	date(params) {
		return this.check(/* @__PURE__ */ _isoDate(ZodISODate, params));
	},
	time(params) {
		return this.check(/* @__PURE__ */ _isoTime(ZodISOTime, params));
	},
	duration(params) {
		return this.check(/* @__PURE__ */ _isoDuration(ZodISODuration, params));
	}
});
function string(params) {
	return /* @__PURE__ */ _string(ZodString, params);
}
const ZodStringFormat = /*@__PURE__*/ $constructor("ZodStringFormat", (inst, def) => {
	$ZodStringFormat.init(inst, def);
	_ZodString.init(inst, def);
});
const ZodISODateTime = /*@__PURE__*/ $constructor("ZodISODateTime", (inst, def) => {
	$ZodISODateTime.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodISODate = /*@__PURE__*/ $constructor("ZodISODate", (inst, def) => {
	$ZodISODate.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodISOTime = /*@__PURE__*/ $constructor("ZodISOTime", (inst, def) => {
	$ZodISOTime.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodISODuration = /*@__PURE__*/ $constructor("ZodISODuration", (inst, def) => {
	$ZodISODuration.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodEmail = /*@__PURE__*/ $constructor("ZodEmail", (inst, def) => {
	$ZodEmail.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodGUID = /*@__PURE__*/ $constructor("ZodGUID", (inst, def) => {
	$ZodGUID.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodUUID = /*@__PURE__*/ $constructor("ZodUUID", (inst, def) => {
	$ZodUUID.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodURL = /*@__PURE__*/ $constructor("ZodURL", (inst, def) => {
	$ZodURL.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodEmoji = /*@__PURE__*/ $constructor("ZodEmoji", (inst, def) => {
	$ZodEmoji.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodNanoID = /*@__PURE__*/ $constructor("ZodNanoID", (inst, def) => {
	$ZodNanoID.init(inst, def);
	ZodStringFormat.init(inst, def);
});
/**
* @deprecated CUID v1 is deprecated by its authors due to information leakage
* (timestamps embedded in the id). Use {@link ZodCUID2} instead.
* See https://github.com/paralleldrive/cuid.
*/
const ZodCUID = /*@__PURE__*/ $constructor("ZodCUID", (inst, def) => {
	$ZodCUID.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodCUID2 = /*@__PURE__*/ $constructor("ZodCUID2", (inst, def) => {
	$ZodCUID2.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodULID = /*@__PURE__*/ $constructor("ZodULID", (inst, def) => {
	$ZodULID.init(inst, def);
	ZodStringFormat.init(inst, def);
});
function ulid$1(params) {
	return /* @__PURE__ */ _ulid(ZodULID, params);
}
const ZodXID = /*@__PURE__*/ $constructor("ZodXID", (inst, def) => {
	$ZodXID.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodKSUID = /*@__PURE__*/ $constructor("ZodKSUID", (inst, def) => {
	$ZodKSUID.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodIPv4 = /*@__PURE__*/ $constructor("ZodIPv4", (inst, def) => {
	$ZodIPv4.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodIPv6 = /*@__PURE__*/ $constructor("ZodIPv6", (inst, def) => {
	$ZodIPv6.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodCIDRv4 = /*@__PURE__*/ $constructor("ZodCIDRv4", (inst, def) => {
	$ZodCIDRv4.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodCIDRv6 = /*@__PURE__*/ $constructor("ZodCIDRv6", (inst, def) => {
	$ZodCIDRv6.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodBase64 = /*@__PURE__*/ $constructor("ZodBase64", (inst, def) => {
	$ZodBase64.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodBase64URL = /*@__PURE__*/ $constructor("ZodBase64URL", (inst, def) => {
	$ZodBase64URL.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodE164 = /*@__PURE__*/ $constructor("ZodE164", (inst, def) => {
	$ZodE164.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodJWT = /*@__PURE__*/ $constructor("ZodJWT", (inst, def) => {
	$ZodJWT.init(inst, def);
	ZodStringFormat.init(inst, def);
});
const ZodNumber = /*@__PURE__*/ $constructor("ZodNumber", (inst, def) => {
	$ZodNumber.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => numberProcessor(inst, ctx, json, params);
	const bag = inst._zod.bag;
	inst.minValue = Math.max(bag.minimum ?? Number.NEGATIVE_INFINITY, bag.exclusiveMinimum ?? Number.NEGATIVE_INFINITY) ?? null;
	inst.maxValue = Math.min(bag.maximum ?? Number.POSITIVE_INFINITY, bag.exclusiveMaximum ?? Number.POSITIVE_INFINITY) ?? null;
	inst.isInt = (bag.format ?? "").includes("int") || Number.isSafeInteger(bag.multipleOf ?? .5);
	inst.isFinite = true;
	inst.format = bag.format ?? null;
}, {
	gt(value, params) {
		return this.check(/* @__PURE__ */ _gt(value, params));
	},
	gte(value, params) {
		return this.check(/* @__PURE__ */ _gte(value, params));
	},
	min(value, params) {
		return this.check(/* @__PURE__ */ _gte(value, params));
	},
	lt(value, params) {
		return this.check(/* @__PURE__ */ _lt(value, params));
	},
	lte(value, params) {
		return this.check(/* @__PURE__ */ _lte(value, params));
	},
	max(value, params) {
		return this.check(/* @__PURE__ */ _lte(value, params));
	},
	int(params) {
		return this.check(int(params));
	},
	safe(params) {
		return this.check(int(params));
	},
	positive(params) {
		return this.check(/* @__PURE__ */ _gt(0, params));
	},
	nonnegative(params) {
		return this.check(/* @__PURE__ */ _gte(0, params));
	},
	negative(params) {
		return this.check(/* @__PURE__ */ _lt(0, params));
	},
	nonpositive(params) {
		return this.check(/* @__PURE__ */ _lte(0, params));
	},
	multipleOf(value, params) {
		return this.check(/* @__PURE__ */ _multipleOf(value, params));
	},
	step(value, params) {
		return this.check(/* @__PURE__ */ _multipleOf(value, params));
	},
	finite() {
		return this;
	}
});
function number$1(params) {
	return /* @__PURE__ */ _number(ZodNumber, params);
}
const ZodNumberFormat = /*@__PURE__*/ $constructor("ZodNumberFormat", (inst, def) => {
	$ZodNumberFormat.init(inst, def);
	ZodNumber.init(inst, def);
});
function int(params) {
	return /* @__PURE__ */ _int(ZodNumberFormat, params);
}
const ZodBoolean = /*@__PURE__*/ $constructor("ZodBoolean", (inst, def) => {
	$ZodBoolean.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => booleanProcessor(inst, ctx, json, params);
});
function boolean(params) {
	return /* @__PURE__ */ _boolean(ZodBoolean, params);
}
const ZodUndefined = /*@__PURE__*/ $constructor("ZodUndefined", (inst, def) => {
	$ZodUndefined.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => undefinedProcessor(inst, ctx, json, params);
});
function _undefined(params) {
	return /* @__PURE__ */ _undefined$1(ZodUndefined, params);
}
const ZodNull = /*@__PURE__*/ $constructor("ZodNull", (inst, def) => {
	$ZodNull.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => nullProcessor(inst, ctx, json, params);
});
function _null(params) {
	return /* @__PURE__ */ _null$1(ZodNull, params);
}
const ZodAny = /*@__PURE__*/ $constructor("ZodAny", (inst, def) => {
	$ZodAny.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => void 0;
});
function any() {
	return /* @__PURE__ */ _any(ZodAny);
}
const ZodUnknown = /*@__PURE__*/ $constructor("ZodUnknown", (inst, def) => {
	$ZodUnknown.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => void 0;
});
function unknown() {
	return /* @__PURE__ */ _unknown(ZodUnknown);
}
const ZodNever = /*@__PURE__*/ $constructor("ZodNever", (inst, def) => {
	$ZodNever.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => neverProcessor(inst, ctx, json, params);
});
function never(params) {
	return /* @__PURE__ */ _never(ZodNever, params);
}
const ZodDate = /*@__PURE__*/ $constructor("ZodDate", (inst, def) => {
	$ZodDate.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => dateProcessor(inst, ctx, json, params);
	inst.min = (value, params) => inst.check(/* @__PURE__ */ _gte(value, params));
	inst.max = (value, params) => inst.check(/* @__PURE__ */ _lte(value, params));
	const c = inst._zod.bag;
	inst.minDate = c.minimum ? new Date(c.minimum) : null;
	inst.maxDate = c.maximum ? new Date(c.maximum) : null;
});
const ZodArray = /*@__PURE__*/ $constructor("ZodArray", (inst, def) => {
	_ensureDefaultMemoizer();
	$ZodArray.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => arrayProcessor(inst, ctx, json, params);
	inst.element = def.element;
}, {
	min(n, params) {
		return this.check(/* @__PURE__ */ _minLength(n, params));
	},
	nonempty(params) {
		return this.check(/* @__PURE__ */ _minLength(1, params));
	},
	max(n, params) {
		return this.check(/* @__PURE__ */ _maxLength(n, params));
	},
	length(n, params) {
		return this.check(/* @__PURE__ */ _length(n, params));
	},
	unwrap() {
		return this.element;
	}
});
function array(element, params) {
	return /* @__PURE__ */ _array(ZodArray, element, params);
}
const ZodObject = /*@__PURE__*/ $constructor("ZodObject", (inst, def) => {
	_ensureDefaultMemoizer();
	$ZodObjectJIT.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => objectProcessor(inst, ctx, json, params);
	installLazyProp(inst, "shape", (self) => self._zod.def.shape, false);
}, {
	keyof() {
		return _enum(Object.keys(this._zod.def.shape));
	},
	catchall(catchall) {
		return this.clone({
			...this._zod.def,
			catchall
		});
	},
	passthrough() {
		return this.clone({
			...this._zod.def,
			catchall: unknown()
		});
	},
	loose() {
		return this.clone({
			...this._zod.def,
			catchall: unknown()
		});
	},
	strict() {
		return this.clone({
			...this._zod.def,
			catchall: never()
		});
	},
	strip() {
		return this.clone({
			...this._zod.def,
			catchall: void 0
		});
	},
	extend(incoming) {
		return extend(this, incoming);
	},
	safeExtend(incoming) {
		return safeExtend(this, incoming);
	},
	merge(other) {
		return merge(this, other);
	},
	pick(mask) {
		return pick(this, mask);
	},
	omit(mask) {
		return omit(this, mask);
	},
	partial(...args) {
		return partial(ZodOptional, this, args[0]);
	},
	exactPartial(...args) {
		return partial(ZodExactOptional, this, args[0], "exactPartial");
	},
	required(...args) {
		return required(ZodNonOptional, this, args[0]);
	}
});
function object(shape, params) {
	const def = {
		type: "object",
		shape: shape ?? {},
		...normalizeParams(params)
	};
	return new ZodObject(def);
}
const ZodUnion = /*@__PURE__*/ $constructor("ZodUnion", (inst, def) => {
	$ZodUnion.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => unionProcessor(inst, ctx, json, params);
	inst.options = def.options;
});
function union(options, params) {
	return new ZodUnion({
		type: "union",
		options,
		...normalizeParams(params)
	});
}
const ZodDiscriminatedUnion = /*@__PURE__*/ $constructor("ZodDiscriminatedUnion", (inst, def) => {
	ZodUnion.init(inst, def);
	$ZodDiscriminatedUnion.init(inst, def);
});
function discriminatedUnion(discriminator, options, params) {
	return new ZodDiscriminatedUnion({
		type: "union",
		options,
		discriminator,
		...normalizeParams(params)
	});
}
const ZodIntersection = /*@__PURE__*/ $constructor("ZodIntersection", (inst, def) => {
	$ZodIntersection.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => intersectionProcessor(inst, ctx, json, params);
});
function intersection(left, right) {
	return new ZodIntersection({
		type: "intersection",
		left,
		right
	});
}
const ZodRecord = /*@__PURE__*/ $constructor("ZodRecord", (inst, def) => {
	_ensureDefaultMemoizer();
	$ZodRecord.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => recordProcessor(inst, ctx, json, params);
	inst.keyType = def.keyType;
	inst.valueType = def.valueType;
});
function record(keyType, valueType, params) {
	if (!valueType || !valueType._zod) return new ZodRecord({
		type: "record",
		keyType: string(),
		valueType: keyType,
		...normalizeParams(valueType)
	});
	return new ZodRecord({
		type: "record",
		keyType,
		valueType,
		...normalizeParams(params)
	});
}
const ZodEnum = /*@__PURE__*/ $constructor("ZodEnum", (inst, def) => {
	$ZodEnum.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => enumProcessor(inst, ctx, json, params);
	inst.enum = def.entries;
	inst.options = Object.values(def.entries);
	const keys = new Set(Object.keys(def.entries));
	inst.extract = (values, params) => {
		const newEntries = {};
		for (const value of values) if (keys.has(value)) newEntries[value] = def.entries[value];
		else throw new Error(`Key ${value} not found in enum`);
		return new ZodEnum({
			...def,
			checks: [],
			...normalizeParams(params),
			entries: newEntries
		});
	};
	inst.exclude = (values, params) => {
		const newEntries = { ...def.entries };
		for (const value of values) if (keys.has(value)) delete newEntries[value];
		else throw new Error(`Key ${value} not found in enum`);
		return new ZodEnum({
			...def,
			checks: [],
			...normalizeParams(params),
			entries: newEntries
		});
	};
});
function _enum(values, params) {
	const entries = Array.isArray(values) ? Object.fromEntries(values.map((v) => [v, v])) : values;
	return new ZodEnum({
		type: "enum",
		entries,
		...normalizeParams(params)
	});
}
const ZodLiteral = /*@__PURE__*/ $constructor("ZodLiteral", (inst, def) => {
	$ZodLiteral.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => literalProcessor(inst, ctx, json, params);
	inst.values = new Set(def.values);
	Object.defineProperty(inst, "value", { get() {
		if (def.values.length > 1) throw new Error("This schema contains multiple valid literal values. Use `.values` instead.");
		return def.values[0];
	} });
});
function literal(value, params) {
	return new ZodLiteral({
		type: "literal",
		values: Array.isArray(value) ? value : [value],
		...normalizeParams(params)
	});
}
const ZodTransform = /*@__PURE__*/ $constructor("ZodTransform", (inst, def) => {
	_ensureDefaultMemoizer();
	$ZodTransform.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => transformProcessor(inst, ctx, json, params);
	inst._zod.parse = (payload, _ctx) => {
		if (_ctx.direction === "backward") throw new $ZodEncodeError(inst.constructor.name);
		payload.addIssue = (issue$1) => {
			if (typeof issue$1 === "string") payload.issues.push(issue(issue$1, payload.value, def));
			else {
				const _issue = issue$1;
				if (_issue.fatal) _issue.continue = false;
				_issue.code ?? (_issue.code = "custom");
				if (!("input" in _issue)) _issue.input = payload.value;
				_issue.inst ?? (_issue.inst = inst);
				payload.issues.push(issue(_issue));
			}
		};
		const output = def.transform(payload.value, payload);
		if (output instanceof Promise) return output.then((output) => {
			payload.value = output;
			return payload;
		});
		payload.value = output;
		return payload;
	};
});
function transform(fn) {
	return new ZodTransform({
		type: "transform",
		transform: fn
	});
}
const ZodOptional = /*@__PURE__*/ $constructor("ZodOptional", (inst, def) => {
	$ZodOptional.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
});
function optional(innerType) {
	return new ZodOptional({
		type: "optional",
		innerType
	});
}
const ZodExactOptional = /*@__PURE__*/ $constructor("ZodExactOptional", (inst, def) => {
	$ZodExactOptional.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
});
function exactOptional(innerType) {
	return new ZodExactOptional({
		type: "optional",
		innerType
	});
}
const ZodNullable = /*@__PURE__*/ $constructor("ZodNullable", (inst, def) => {
	$ZodNullable.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => nullableProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
});
function nullable(innerType) {
	return new ZodNullable({
		type: "nullable",
		innerType
	});
}
const ZodDefault = /*@__PURE__*/ $constructor("ZodDefault", (inst, def) => {
	$ZodDefault.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => defaultProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
	inst.removeDefault = inst.unwrap;
});
function _default(innerType, defaultValue) {
	return new ZodDefault({
		type: "default",
		innerType,
		get defaultValue() {
			return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
		}
	});
}
const ZodPrefault = /*@__PURE__*/ $constructor("ZodPrefault", (inst, def) => {
	$ZodPrefault.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => prefaultProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
});
function prefault(innerType, defaultValue) {
	return new ZodPrefault({
		type: "prefault",
		innerType,
		get defaultValue() {
			return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
		}
	});
}
const ZodNonOptional = /*@__PURE__*/ $constructor("ZodNonOptional", (inst, def) => {
	$ZodNonOptional.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => nonoptionalProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
});
function nonoptional(innerType, params) {
	return new ZodNonOptional({
		type: "nonoptional",
		innerType,
		...normalizeParams(params)
	});
}
const ZodCatch = /*@__PURE__*/ $constructor("ZodCatch", (inst, def) => {
	$ZodCatch.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => catchProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
	inst.removeCatch = inst.unwrap;
});
function _catch(innerType, catchValue) {
	return new ZodCatch({
		type: "catch",
		innerType,
		catchValue: typeof catchValue === "function" ? catchValue : constantCatch(catchValue)
	});
}
const ZodPipe = /*@__PURE__*/ $constructor("ZodPipe", (inst, def) => {
	$ZodPipe.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => pipeProcessor(inst, ctx, json, params);
	inst.in = def.in;
	inst.out = def.out;
});
function pipe(in_, out) {
	return new ZodPipe({
		type: "pipe",
		in: in_,
		out
	});
}
const ZodPreprocess = /*@__PURE__*/ $constructor("ZodPreprocess", (inst, def) => {
	ZodPipe.init(inst, def);
	$ZodPreprocess.init(inst, def);
});
const ZodReadonly = /*@__PURE__*/ $constructor("ZodReadonly", (inst, def) => {
	$ZodReadonly.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => readonlyProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
});
function readonly(innerType) {
	return new ZodReadonly({
		type: "readonly",
		innerType
	});
}
const ZodTemplateLiteral = /*@__PURE__*/ $constructor("ZodTemplateLiteral", (inst, def) => {
	$ZodTemplateLiteral.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => templateLiteralProcessor(inst, ctx, json, params);
});
function templateLiteral(parts, params) {
	return new ZodTemplateLiteral({
		type: "template_literal",
		parts,
		...normalizeParams(params)
	});
}
const ZodLazy = /*@__PURE__*/ $constructor("ZodLazy", (inst, def) => {
	$ZodLazy.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => lazyProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.getter();
});
function lazy(getter) {
	return new ZodLazy({
		type: "lazy",
		getter
	});
}
const ZodCustom = /*@__PURE__*/ $constructor("ZodCustom", (inst, def) => {
	$ZodCustom.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => customProcessor(inst, ctx, json, params);
});
function custom(fn, _params) {
	return /* @__PURE__ */ _custom(ZodCustom, fn ?? (() => true), _params);
}
function refine(fn, _params = {}) {
	return /* @__PURE__ */ _refine(ZodCustom, fn, _params);
}
function superRefine(fn, params) {
	return /* @__PURE__ */ _superRefine(fn, params);
}
function _instanceof(cls, params = {}) {
	const inst = new ZodCustom({
		type: "custom",
		check: "custom",
		fn: (data) => data instanceof cls,
		abort: true,
		...normalizeParams(params)
	});
	inst._zod.bag.Class = cls;
	inst._zod.check = (payload) => {
		if (!(payload.value instanceof cls)) payload.issues.push({
			code: "invalid_type",
			expected: cls.name,
			input: payload.value,
			inst,
			path: [...inst._zod.def.path ?? []]
		});
	};
	return inst;
}
function preprocess(fn, schema) {
	return new ZodPreprocess({
		type: "pipe",
		in: transform(fn),
		out: schema
	});
}
// ../../node_modules/@workflow/world/node_modules/zod/v4/classic/coerce.js
function number(params) {
	return /* @__PURE__ */ _coercedNumber(ZodNumber, params);
}
function date(params) {
	return /* @__PURE__ */ _coercedDate(ZodDate, params);
}
/**
* A duration written as a decimal integer, with no leading zeros, no sign and
* no unit suffix. Strict on purpose: `' 0 '`, `'0.0'`, `'-0'` and `'0s'` are
* all near-misses that a lenient parser would read as zero and delete on.
*/
const RETENTION_INTEGER_PATTERN = /^(?:0|[1-9]\d*)$/;
/**
* Resolve a run's retention preference from its attributes.
*
* Shared by every World that implements retention, and that sharing is the
* point: two Worlds with independently written parsers can drift, and drift
* here means one World deleting a run another keeps. The safe direction is
* fixed — anything but `'0'` resolves to `'default'`, so a value this version
* does not understand keeps the data rather than destroying it.
*/
function readRunRetention(attributes) {
	const raw = attributes?.["$retention"];
	if (raw === void 0) return {
		mode: "default",
		wellFormed: false,
		unsupported: false
	};
	if (RETENTION_INTEGER_PATTERN.test(raw)) return raw === "0" ? {
		mode: "none",
		raw,
		wellFormed: true,
		unsupported: false
	} : {
		mode: "default",
		raw,
		wellFormed: true,
		unsupported: true
	};
	return {
		mode: "default",
		raw,
		wellFormed: false,
		unsupported: raw !== "default"
	};
}
const textEncoder$1 = new TextEncoder();
/** A validation failure that callers can translate at their API boundary. */
var AttributeValidationError = class extends Error {
	constructor(message) {
		super(message);
		this.name = "AttributeValidationError";
	}
};
/** Validate writes without applying a new constraint to persisted event schemas. */
function validateAttributeEventDataSize(eventData) {
	const bytes = textEncoder$1.encode(JSON.stringify(eventData)).length;
	if (bytes > 8192) throw new AttributeValidationError(`Attribute eventData exceeds limit 8192 UTF-8 JSON bytes (received ${bytes} bytes). Split the changes into smaller setAttributes() calls.`);
}
function assertValidAttributeKey(key, allowReservedAttributes) {
	if (typeof key !== "string") throw new AttributeValidationError(`Attribute key must be a string, got ${typeof key}`);
	if (key.length === 0) throw new AttributeValidationError("Attribute key must not be empty");
	if (key.length > 256) throw new AttributeValidationError(`Attribute key length ${key.length} exceeds limit 256: ${JSON.stringify(key.slice(0, 32))}…`);
	if (!allowReservedAttributes && key.startsWith("$")) throw new AttributeValidationError(`Attribute key ${JSON.stringify(key)} starts with reserved prefix "\$" — that namespace is reserved for framework/library code. Set { allowReservedAttributes: true } only if your caller is framework-level.`);
}
function assertValidAttributeValue(value) {
	if (value !== null && typeof value !== "string") throw new AttributeValidationError(`Attribute value must be a string or null, got ${typeof value}`);
	if (value === null) return;
	const bytes = textEncoder$1.encode(value).length;
	if (bytes > 256) throw new AttributeValidationError(`Attribute value byte length ${bytes} exceeds limit 256`);
}
function attributeCountDelta(key, value, existingKeys) {
	if (value === null) return existingKeys?.has(key) ? -1 : 0;
	return existingKeys === void 0 || !existingKeys.has(key) ? 1 : 0;
}
/** Validates constraints that apply across a batch of individually valid changes. */
function validateAttributeBatchConstraints(changes, context = {}) {
	const seenKeys = /* @__PURE__ */ new Set();
	const existingKeys = context.existingKeys === void 0 ? void 0 : context.existingKeys instanceof Set ? context.existingKeys : new Set(context.existingKeys);
	let postMergeCount = existingKeys?.size ?? 0;
	for (const { key, value } of changes) {
		if (seenKeys.has(key)) throw new AttributeValidationError(`Attribute key ${JSON.stringify(key)} appears more than once in the same batch`);
		seenKeys.add(key);
		postMergeCount += attributeCountDelta(key, value, existingKeys);
	}
	if (postMergeCount > 64) throw new AttributeValidationError(`Run attribute count would exceed limit 64 (post-merge ${postMergeCount})`);
}
function validateAttributeChanges(changes, context = {}) {
	for (const { key, value } of changes) {
		assertValidAttributeKey(key, context.allowReservedAttributes === true);
		assertValidAttributeValue(value);
	}
	validateAttributeBatchConstraints(changes, context);
}
function applyAttributeChanges(existing, changes) {
	const next = { ...existing ?? {} };
	for (const { key, value } of changes) if (value === null) delete next[key];
	else next[key] = value;
	return next;
}
// ../../node_modules/@workflow/world/dist/attributes.js
const textEncoder = new TextEncoder();
const AttributeKeySchema = compile(string().min(1, { error: "Attribute key must not be empty" }).max(256, { error: `Attribute key exceeds limit 256` }));
const AttributeValueSchema = compile(string().refine((value) => textEncoder.encode(value).length <= 256, { error: `Attribute value exceeds limit 256 UTF-8 bytes` }).nullable());
/** Runtime schema for a single run-attribute change. */
const AttributeChangeSchema = compile(object({
	key: AttributeKeySchema,
	value: AttributeValueSchema
}));
const AttributeChangesSchema = compile(array(AttributeChangeSchema).superRefine((changes, context) => {
	try {
		validateAttributeBatchConstraints(changes);
	} catch (error) {
		if (!(error instanceof AttributeValidationError)) throw error;
		context.addIssue({
			code: "custom",
			message: error.message,
			input: changes
		});
	}
}));
// ../../node_modules/@workflow/world/dist/event-metadata.js
function getOwnProperty(object, key) {
	return Object.hasOwn(object, key) ? object[key] : void 0;
}
/**
* Whether an event is a sealed-log filler occupying an abandoned slot.
*
* The single home for this test, deliberately: a noop is invisible to the run
* but it is a real row of the log, so every pass over a log has to decide
* whether it is walking positions (count it) or reconstructing what happened
* (skip it). The replay engines and observability trace builder must agree
* that a noop's `createdAt` — the sealer's wall clock, which can postdate every
* real event around it — never becomes a time the run observed.
*
* Keeping the classifier in this schema-free module lets replay code make that
* decision without pulling the event validation graph into workflow bundles.
*/
function isSealedNoopEvent(event) {
	return event.eventType === "noop";
}
/**
* Groups event types into the classes a replay tracks per entity: the entity
* named by the event's `correlationId`, or the run itself for run events,
* which carry none.
*
* Types that share a class are the mutually exclusive outcomes of one
* decision, so the log records the class once and the first event of it is the
* one that counts: a step either completes or fails.
*
* Classes are independent of each other. A step whose result is in the log has
* still recorded exactly one `step_created`, and can still record another
* `step_started` if an attempt is running somewhere. What a class bounds is
* which events can be *ignored*: a replay may pass over an event whose class
* it already recorded for that entity and which no consumer wants (see
* `EventsConsumer`), and only then.
*
* `attr_set` is here for the correlation id a workflow-body attribute write
* draws, which resolves exactly once: the dispatcher's consumer takes the
* matching event and deregisters, so a second event under that id has no
* callback left and never will. Without a class it would instead be parked for
* a consumer that cannot come, and parking is only ever settled by the
* workflow function returning, at which point it is reported as a stranded
* event and kills a run that did all its work correctly. An attribute write
* from a *step* body carries no correlation id and is claimed by the
* structural lifecycle consumer in `workflow.ts` on the way past, so it is
* consumed rather than skipped and several of them never collapse into one
* class.
*
* Note the omissions, all of them types a mapping would be dead weight for.
* `hook_received` and `hook_conflict` are deliveries whose consumer subscribes
* lazily, and `run_created` precedes every replay. The terminal run types are
* absent for a different reason: recording a class requires a consumer to take
* an event of it, and no consumer takes `run_completed` / `run_failed` /
* `run_cancelled`: the runtime exits before replaying the body once the log
* holds one, so they never reach a consumer at all. An entry for them could
* never match.
*/
const ENTITY_EVENT_CLASS_BY_TYPE = {
	attr_set: "attr_set",
	step_created: "step_created",
	step_started: "step_started",
	step_retrying: "step_retrying",
	step_completed: "step_terminal",
	step_failed: "step_terminal",
	wait_created: "wait_created",
	wait_completed: "wait_completed",
	hook_created: "hook_created",
	hook_disposed: "hook_disposed",
	run_started: "run_started"
};
function entityEventClass(eventType) {
	return getOwnProperty(ENTITY_EVENT_CLASS_BY_TYPE, eventType);
}
/**
* Classes whose event closes its entity: the consumer deregisters on it, so
* nothing claims another event under that correlation id afterwards.
*
* This is what makes a later event of an already-recorded class a straggler
* rather than another attempt. A class not listed here leaves its entity open,
* and a repeat is claimed by the live consumer: each retry of a step writes
* another `step_started`, and a step that has not finished absorbs a second
* `step_created`.
*
* `attr_set` is one of these. The dispatcher's consumer in
* `attribute-dispatcher.ts` returns `Finished` on the event it matches, so an
* attribute id closes on the first event under it.
*/
const TERMINAL_EVENT_CLASSES = /* @__PURE__ */ new Set([
	"attr_set",
	"step_terminal",
	"wait_completed",
	"hook_disposed"
]);
/**
* The class and entity an event is tracked under, or `undefined` when it is
* tracked under none and can therefore never be read as a repeat of one.
*
* The single home for the rule, because two codebases apply it and a run is
* misread if they disagree: the runtime skips an event by it while replaying
* (`EventsConsumer`), and the observability UI greys one out by it after the
* fact (`@workflow/web-shared`). A shared fixture corpus pins them together
* (see `test-support/duplicate-event-fixtures.ts`).
*
* An entity class needs an entity. Every classed type carries a correlation id
* except two: `run_started`, whose class is the run's own and keys off
* {@link RUN_ENTITY_KEY}, and an `attr_set` written from a *step* body, which
* has no workflow-body call behind it and so names no entity. Without this the
* step-written ones would all collapse into one class for the run and the
* second of them would read as a repeat of the first, which would hide
* attribute writes that really happened — a run can carry dozens.
*/
function classifyEntityEvent(event) {
	const eventClass = entityEventClass(event.eventType);
	if (eventClass === void 0) return;
	if (eventClass === "run_started") return {
		eventClass,
		entity: ""
	};
	return event.correlationId ? {
		eventClass,
		entity: event.correlationId
	} : void 0;
}
/** Opaque payload fields removed when events load without referenced data. */
const EVENT_DATA_REF_FIELDS_BY_EVENT_TYPE = {
	run_created: ["input"],
	run_started: ["input"],
	run_completed: ["output"],
	run_failed: ["error"],
	step_created: ["input"],
	step_started: ["input"],
	step_completed: ["result"],
	step_failed: ["error"],
	step_retrying: ["error"],
	hook_created: ["metadata"],
	hook_received: ["payload"]
};
const NO_EVENT_DATA_REF_FIELDS = [];
function getEventDataRefFields(eventType) {
	return getOwnProperty(EVENT_DATA_REF_FIELDS_BY_EVENT_TYPE, eventType) ?? NO_EVENT_DATA_REF_FIELDS;
}
function getEventDataPayloadField(eventType) {
	return getEventDataRefFields(eventType)[0];
}
// ../../node_modules/@workflow/world/dist/serialization.js
/**
* Zod schema for validating SerializedData (Uint8Array).
* Used for specVersion >= 2.
*/
const BinarySerializedDataSchema = compile(_instanceof(Uint8Array));
/**
* Legacy schema for serialized data (specVersion 1).
* Legacy data was stored as JSON, so it can be any value.
*/
const LegacySerializedDataSchemaV1 = compile(any());
/**
* Union schema that accepts both v2+ (Uint8Array) and legacy (any) serialized data.
* Use this for validation when data may come from either specVersion.
*/
const SerializedDataSchema = compile(union([BinarySerializedDataSchema, LegacySerializedDataSchemaV1]));
// ../../node_modules/@workflow/world/dist/start-hook.js
/**
* Atomic start Hook admission: `start(workflow, args, { hook: { token } })`.
*
* The World creates a Hook for the token while it admits the run, so at most
* one run owns the token and a duplicate start is refused before it becomes a
* run. This module holds the parts of that contract every World and the
* runtime share: the request shape, the start Hook's id and the wire codes a
* remote World answers with.
*
* The contract a World advertising `capabilities.atomicStartHook` follows:
*
* - **Where it applies.** `run_created.eventData.startHook` and resilient
*   `run_started.eventData.startHook`. `start()` publishes the candidate's
*   queue message first and then writes `run_created`; the queued copy writes
*   `run_started` with the same `startHook` from its `runInput`. Either may
*   arrive first, and both must reach the same decision.
* - **One immutable decision per candidate `runId`.** The first admission
*   attempt for a candidate decides it. Every later attempt for that `runId`,
*   through either path, returns that decision even if the token has since
*   become free or been taken, until the orphan bound below: past it, a
*   `run_created` for the candidate is refused with
*   `START_HOOK_ADMISSION_REJECTED` even if it was decided (`start()` only
*   retries with a new candidate, so nothing waits on that decision):
*   - accepted: the run is created together with its start Hook, and repeated
*     attempts return that run (never `EntityConflictError`);
*   - rejected: no run, Hook or events are created for the candidate, and
*     repeated attempts throw `HookConflictError` with the same
*     `conflictingRunId`.
* - **The start Hook.** Accepting a candidate creates a real Hook with id
*   {@link startHookId}`(runId)`: `{ token, runId, metadata,
*   tokenRetentionUntil, isWebhook: false }` from the request. It is created
*   atomically with the token claim and the decision (or a crash between
*   them is recoverable by re-attempting the candidate), and no
*   `hook_created` is ever written for it: the run's `run_created` stands
*   for its creation. From the moment the admitting write returns,
*   `hooks.getByToken(token)` and `hooks.get(startHookId(runId))` return it,
*   and a `hook_received` for it is accepted, including while the run is
*   still `pending` (an exception to the running-only rule that applies to
*   the start Hook's id alone). A `hook_created` whose `correlationId` is
*   `startHookId(runId)` is refused as invalid (400): the id belongs to the
*   start Hook.
* - **Lifecycle.** From then on the start Hook is an ordinary Hook, exactly as
*   if the run had called `createHook({ token, experimental_minRetention })`
*   with the same retention: other runs' `createHook()` with the token
*   conflict naming the owner, `hook_disposed` frees the token at once (even
*   with a retention set), and the run's end frees it unless
*   `tokenRetentionUntil` is still in the future, in which case the Hook stays
*   readable, refuses deliveries, and holds the token until then. A forced
*   `createHook({ experimental_force })` takes it like any Hook, even before
*   the workflow first opens it: the owner's log gets `hook_disposed` with
*   `forceClaimedBy` for `startHookId(runId)`.
* - **Atomicity.** A rejected candidate never creates a run, and neither does
*   a candidate whose admission was released as an orphan: once its token
*   has moved on, a writer that stalled before creating its run must not be
*   able to create it when it resumes.
* - **Echo.** The `run` a `run_created` returns for an accepted candidate
*   carries the request as `run.startHook`, with `hookId`. A backend that
*   ignored the field would create a run without its Hook; the echo is how
*   `start()` tells the two apart. `runs.get` and the `run_started` response
*   carry it too, and so does the stored `run_created.eventData.startHook`
*   (`{ token, hookId, tokenRetentionUntil? }`; a World may strip
*   `metadata`): the runtime binds the workflow's `createHook({ token })` to
*   the start Hook from it on every replay.
* - **Orphans.** A candidate whose run was never created (the creating
*   writer died or stalled before its run existed) holds its token for the
*   World's hold, and is never released while it can still be created. What
*   it looks like until then depends on how far admission got: a claim made
*   before the candidate was admitted (world-local, whose acceptance is the
*   run itself) is not a Hook yet, so it resolves as not found and takes no
*   resumes; an accepted candidate whose run is still to be written (a World
*   that admits in more than one write, such as the Vercel backend across
*   regions) has its start Hook, resolves by token, and answers a delivery
*   with a retryable error until its run appears. Once the candidate's
*   `runId` is older than
*   {@link START_HOOK_CANDIDATE_MAX_AGE_MS} (the same bound `run_created`
*   already enforces on client-minted ids) it can never be created, its token
*   is free, and further attempts for it are refused with
*   `START_HOOK_ADMISSION_REJECTED`.
* - **Permanent refusals.** A request the World will never admit (invalid
*   `startHook`, retention beyond the World's limit, the feature disabled)
*   throws `WorkflowWorldError` with code `START_HOOK_ADMISSION_REJECTED`, so
*   the queued copy stops retrying without hiding unrelated World errors.
*
* `@workflow/world`'s `test-support/atomic-start-hook-conformance.ts` checks
* these rules against a World's storage.
*/
const StartHookSchema = object({
	/** The start Hook's token. Non-empty. */
	token: string().min(1),
	/**
	* The start Hook's id, {@link startHookId}`(runId)`. Set by the World on
	* what it returns (`run.startHook` and the stored
	* `run_created.eventData.startHook`); ignored on requests, since the id is
	* derived from the run's.
	*/
	hookId: string().optional(),
	/**
	* The start Hook's minimum retention, like `createHook()`'s
	* `tokenRetentionUntil`: once the run has ended, the Hook keeps its token
	* until this time has passed. Disposing the Hook frees the token earlier.
	* Requires `capabilities.hookRetention`.
	*/
	tokenRetentionUntil: date().optional(),
	/**
	* The start Hook's metadata, serialized like `createHook({ metadata })`'s
	* (the same bytes `hook_created.eventData.metadata` carries).
	*/
	metadata: SerializedDataSchema.optional()
});
/**
* The id of a run's start Hook, derived from the run's id (`wrun_<ulid>` →
* `hook_<ulid>`). The admission that creates the run creates this Hook, so it
* exists, and can be resumed, from the moment the run is admitted, with no
* `hook_created` of its own: `run_created` stands for it. The workflow's
* `createHook({ token })` with the start token binds to this id.
*/
function startHookId(runId) {
	if (!runId.startsWith("wrun_") || runId.length <= 5) throw new Error(`Not a workflow run id: "${runId}"`);
	return `hook_${runId.slice(5)}`;
}
/** Whether `hookId` is the start Hook of the run `runId`. */
function isStartHookId(runId, hookId) {
	return runId.startsWith("wrun_") && hookId === startHookId(runId);
}
/**
* Wire codes a remote World (workflow-server) answers a start Hook admission
* with, in the JSON error body's `error` (or `code`) field:
*
* - `409 start-hook-conflict`: the candidate was refused. The body carries
*   `token` and `conflictingRunId` at the top level. Maps to
*   `HookConflictError(token, conflictingRunId)`.
* - `400 start-hook-admission-rejected`: a permanent refusal, the same for
*   every copy of the candidate, with `details.reason` a
*   {@link StartHookRejectionReason}. Maps to `WorkflowWorldError` with code
*   {@link START_HOOK_ADMISSION_REJECTED_CODE} and that `reason`.
* - `400 start-hook-disabled`: admission is switched off on the backend (kill
*   switch) and nothing was recorded for the candidate, so it is not final.
*   Maps to {@link START_HOOK_ADMISSION_DISABLED_CODE}. A backend that records
*   the refusal as the candidate's decision answers
*   `start-hook-admission-rejected` instead. Never answered by silently
*   ignoring `startHook`.
*
* - `409 start-hook-candidate-cancelled`: a `run_cancelled` reached a
*   candidate that was admitted but has no run; the backend fenced it, so no
*   copy can create it. Maps to {@link START_HOOK_CANDIDATE_CANCELLED_CODE}.
*
* Contention the backend could not settle answers a plain 429, which stays
* retryable.
*/
const START_HOOK_WIRE_CODES = {
	conflict: "start-hook-conflict",
	admissionRejected: "start-hook-admission-rejected",
	disabled: "start-hook-disabled",
	candidateCancelled: "start-hook-candidate-cancelled"
};
// ../../node_modules/@workflow/world/dist/events.js
const EventTypeSchema = compile(_enum([
	"run_created",
	"run_started",
	"run_completed",
	"run_failed",
	"run_cancelled",
	"attr_set",
	"step_created",
	"step_completed",
	"step_failed",
	"step_retrying",
	"step_started",
	"hook_created",
	"hook_received",
	"hook_disposed",
	"hook_conflict",
	"wait_created",
	"wait_completed",
	"noop"
]));
EventTypeSchema.extract([
	"run_created",
	"run_started",
	"run_completed",
	"run_failed",
	"run_cancelled"
]).options;
const TerminalRunEventTypeSchema = compile(EventTypeSchema.extract([
	"run_completed",
	"run_failed",
	"run_cancelled"
]));
const TERMINAL_RUN_EVENT_TYPES = TerminalRunEventTypeSchema.options;
function isTerminalRunEventType(eventType) {
	return TERMINAL_RUN_EVENT_TYPES.includes(eventType);
}
const STEP_EVENT_TYPES = EventTypeSchema.extract([
	"step_created",
	"step_completed",
	"step_failed",
	"step_retrying",
	"step_started"
]).options;
function isStepEventType(eventType) {
	return STEP_EVENT_TYPES.includes(eventType);
}
EventTypeSchema.extract(["step_completed", "step_failed"]).options;
const HOOK_LIFECYCLE_EVENT_TYPES = EventTypeSchema.extract([
	"hook_created",
	"hook_received",
	"hook_disposed"
]).options;
function isHookLifecycleEventType(eventType) {
	return HOOK_LIFECYCLE_EVENT_TYPES.includes(eventType);
}
const HOOK_EVENTS_REQUIRING_EXISTENCE = EventTypeSchema.extract(["hook_disposed", "hook_received"]).options;
function isHookEventRequiringExistence(eventType) {
	return HOOK_EVENTS_REQUIRING_EXISTENCE.includes(eventType);
}
EventTypeSchema.extract(["wait_created", "wait_completed"]).options;
const CHILD_ENTITY_CREATION_EVENT_TYPES = EventTypeSchema.extract([
	"step_created",
	"hook_created",
	"wait_created"
]).options;
function isChildEntityCreationEventType(eventType) {
	return CHILD_ENTITY_CREATION_EVENT_TYPES.includes(eventType);
}
/**
* Strip ref/payload fields from eventData based on resolveData setting.
* When resolveData is 'none', removes only large data fields (refs) from
* eventData while preserving metadata like stepName, workflowName, etc.
*/
function stripEventDataRefs(event, resolveData) {
	if (resolveData !== "none") return event;
	if (!("eventData" in event)) return event;
	const eventData = event.eventData;
	if (!eventData || typeof eventData !== "object") {
		const { eventData: _, ...rest } = event;
		return rest;
	}
	const refFields = getEventDataRefFields(event.eventType);
	if (refFields.length === 0) return event;
	const stripped = { ...eventData };
	for (const field of refFields) delete stripped[field];
	const { eventData: _, ...rest } = event;
	return {
		...rest,
		...Object.keys(stripped).length > 0 ? { eventData: stripped } : {}
	};
}
const BaseEventSchema = compile(object({
	eventType: EventTypeSchema,
	correlationId: string().optional(),
	specVersion: number$1().optional()
}));
const stepLatencyTelemetryFields = {
	ttfs: number$1().optional(),
	stso: number$1().optional(),
	stepCount: number$1().int().positive().optional(),
	eventCount: number$1().int().positive().optional(),
	rsfs: number$1().optional(),
	finalSchedulingReplay: number$1().optional(),
	optimizations: array(string()).optional()
};
const StepCompletedEventSchema = BaseEventSchema.extend({
	eventType: literal("step_completed"),
	correlationId: string(),
	eventData: object({
		stepName: string().optional(),
		workflowName: string().optional(),
		result: SerializedDataSchema,
		...stepLatencyTelemetryFields
	})
});
const StepFailedEventSchema = BaseEventSchema.extend({
	eventType: literal("step_failed"),
	correlationId: string(),
	eventData: object({
		stepName: string().optional(),
		error: SerializedDataSchema,
		/** The attempt that failed (spec >= 9). */
		attempt: number$1().int().positive().optional(),
		...stepLatencyTelemetryFields
	})
});
/**
* Event created when a step fails and will be retried.
* Sets the step status back to 'pending' and records the error.
* The error is stored in step.error for debugging.
*/
const StepRetryingEventSchema = BaseEventSchema.extend({
	eventType: literal("step_retrying"),
	correlationId: string(),
	eventData: object({
		stepName: string().optional(),
		error: SerializedDataSchema,
		retryAfter: date().optional(),
		/** The attempt that failed (spec >= 9). */
		attempt: number$1().int().positive().optional(),
		/**
		* Queue message id of the orchestrator delivery that wrote this event
		* (spec >= 9): set only when an inline step's failed attempt moves its
		* retry to the background. Only a redelivery of this same message
		* enqueues the step's message again, and only while this is the step's
		* last event. Absent when the step's own message wrote it.
		*/
		creatorMessageId: string().optional()
	})
});
/**
* Event created when a step begins executing.
* Transitions the step entity to status 'running' and increments its attempt.
*
* The optional `stepName` + `input` carry step creation data for the lazy-start
* path: when a handler owns a step it is about to run inline (the owned-inline
* path in the runtime), it can skip the separate `step_created` round-trip and
* send only `step_started` carrying the step input. The World implementation
* then atomically creates the step (materializing the step entity and writing a
* synthetic `step_created` event so replay still observes it) before starting
* it. This mirrors the resilient `run_started` start path above. When `input`
* is absent the World requires a prior `step_created` (the legacy contract).
*/
const StepStartedEventSchema = BaseEventSchema.extend({
	eventType: literal("step_started"),
	correlationId: string(),
	eventData: object({
		stepName: string().optional(),
		attempt: number$1().optional(),
		workflowName: string().optional(),
		input: SerializedDataSchema.optional(),
		/**
		* A creation-bearing start's execution mode, as
		* `step_created.eventData.inline` (spec >= 9): always `true`, since
		* only an inline step is created by its start.
		*/
		inline: boolean().optional(),
		ownerMessageId: string().optional()
	}).optional()
});
/**
* Event created when a step is first invoked. The World implementation
* atomically creates both the event and the step entity.
*/
const StepCreatedEventSchema = BaseEventSchema.extend({
	eventType: literal("step_created"),
	correlationId: string(),
	eventData: object({
		stepName: string(),
		workflowName: string().optional(),
		input: SerializedDataSchema,
		/**
		* The step's execution mode, fixed at creation (spec >= 9). `true`: the
		* orchestrator invocation that wrote this event may run the body in its
		* own process, and a retry of that invocation may run it again. `false`
		* (or absent): the step was handed to the queue, and only its queue
		* message's invocation ever runs the body.
		*/
		inline: boolean().optional(),
		/**
		* Queue message id of the orchestrator delivery that wrote this event
		* (spec >= 9). A background step is enqueued again only by a
		* redelivery of this same message, and only while the step has no
		* `step_started`.
		*/
		creatorMessageId: string().optional()
	})
});
/**
* Event created when a hook is first invoked. The World implementation
* atomically creates both the event and the hook entity.
*/
const HookCreatedEventSchema = compile(BaseEventSchema.extend({
	eventType: literal("hook_created"),
	correlationId: string(),
	eventData: object({
		token: string(),
		tokenRetentionUntil: date().optional(),
		metadata: SerializedDataSchema.optional(),
		isWebhook: boolean().optional(),
		isSystem: boolean().optional(),
		/**
		* `createHook({ experimental_force: true })`: when the token belongs to
		* another live run, the World takes it over — journaling
		* `hook_disposed{forceClaimedBy}` in that run's log and re-pointing the
		* token — instead of answering `hook_conflict`. Requires the
		* `hookForceClaim` capability.
		*/
		force: boolean().optional(),
		/**
		* World-written on a forced creation that did take a token over: the
		* run and hook it was taken from, plus what a queue message to that run
		* needs (`workflowName`, `deploymentId`, `runSpecVersion`). Absent when
		* the token was free. The wake-targeting fields are in the LOG, not only
		* on the hook entity, so a replay can republish the victim's wake from
		* the row alone; see `publishForceClaimVictimWake` in @workflow/core.
		*/
		forceClaimedFrom: object({
			runId: string(),
			hookId: string(),
			workflowName: string().optional(),
			deploymentId: string().optional(),
			runSpecVersion: number$1().optional()
		}).optional()
	})
}));
const HookReceivedEventSchema = BaseEventSchema.extend({
	eventType: literal("hook_received"),
	correlationId: string(),
	eventData: object({
		token: string().optional(),
		payload: SerializedDataSchema
	})
});
const HookDisposedEventSchema = BaseEventSchema.extend({
	eventType: literal("hook_disposed"),
	correlationId: string(),
	eventData: object({
		token: string().optional(),
		/**
		* World-written: this disposal was not the run's own. Another run
		* took the hook's token with `experimental_force`, and this names
		* it. The hook consumer rejects the hook's awaiters with
		* `HookForceClaimedError` when it reads this row.
		*/
		forceClaimedBy: object({
			runId: string(),
			hookId: string()
		}).optional()
	}).optional()
});
/**
* Event created by World implementations when a hook_created request
* conflicts with an existing hook token. This event is NOT user-creatable -
* it is only returned by the World when a token conflict is detected.
*
* When the hook consumer sees this event, it should reject any awaited
* promises with a HookTokenConflictError.
*/
const HookConflictEventSchema = BaseEventSchema.extend({
	eventType: literal("hook_conflict"),
	correlationId: string(),
	eventData: object({
		token: string(),
		conflictingRunId: string().optional(),
		/**
		* Set when the creation asked for `force` and the World declined to take
		* the token over. `victim-spec-version`: the run holding the token was
		* started at a spec version below
		* `SPEC_VERSION_SUPPORTS_HOOK_FORCE_CLAIM`, so its runtime would not
		* understand the involuntary disposal — the forced hook gets the
		* ordinary `HookConflictError` it opted out of instead of stranding
		* that run. Absent on a conflict answered by a World that does not
		* implement forcing at all. (A run's `start({ hook })` Hook is taken like
		* any other Hook, so it is never a reason to refuse.)
		*/
		forceRefusedReason: literal("victim-spec-version").optional()
	})
});
/**
* Sealed-log filler event (specVersion >= 7). Written ONLY by the World's
* backend when it seals a slot whose writer allocated the position and died
* before committing (see `SPEC_VERSION_SUPPORTS_SEALED_LOG`). It occupies its
* slot, so density arithmetic and cursors count it, but carries no workflow
* meaning: replay steps over it without delivering it to any consumer and
* without advancing the deterministic clock. NOT user-creatable, and absent
* from `CreateEventSchema` for that reason.
*/
const NoopEventSchema = BaseEventSchema.extend({
	eventType: literal("noop"),
	eventData: object({ sealed: boolean().optional() }).passthrough().optional()
});
const WaitCreatedEventSchema = BaseEventSchema.extend({
	eventType: literal("wait_created"),
	correlationId: string(),
	eventData: object({
		resumeAt: date(),
		/**
		* Queue message id of the orchestrator delivery that wrote this event
		* (spec >= 9). Only that delivery, or a redelivery of the same message,
		* schedules the wait's timer.
		*/
		creatorMessageId: string().optional()
	})
});
const WaitCompletedEventSchema = BaseEventSchema.extend({
	eventType: literal("wait_completed"),
	correlationId: string(),
	eventData: object({ resumeAt: date().optional() }).optional()
});
const AttributeWriterSchema = discriminatedUnion("type", [object({ type: literal("workflow") }), object({
	type: literal("step"),
	stepId: string(),
	attempt: number$1()
})]);
/**
* Event created when workflow or step code changes the run's plaintext
* attributes. The World materializes changes into `run.attributes`.
*/
const AttrSetEventSchema = BaseEventSchema.extend({
	eventType: literal("attr_set"),
	correlationId: string().optional(),
	eventData: object({
		changes: AttributeChangesSchema,
		writer: AttributeWriterSchema,
		allowReservedAttributes: literal(true).optional()
	})
});
/**
* Event created when a workflow run is first created. The World implementation
* atomically creates both the event and the run entity with status 'pending'.
*/
const RunCreatedEventSchema = BaseEventSchema.extend({
	eventType: literal("run_created"),
	eventData: object({
		deploymentId: string(),
		workflowName: string(),
		input: SerializedDataSchema,
		executionContext: record(string(), any()).optional(),
		attributes: record(string(), string()).optional(),
		allowReservedAttributes: literal(true).optional(),
		/**
		* A dynamic run's serialized workflow VM code. The World materializes it
		* onto the run record and does not keep a second copy on the event.
		* Mutually exclusive with `dynamicWorkflowCodeRef`.
		*/
		dynamicWorkflowCode: SerializedDataSchema.optional(),
		/**
		* Ref for dynamic workflow code uploaded before this write. Worlds must
		* validate it against the caller and run before attaching it.
		*/
		dynamicWorkflowCodeRef: string().optional(),
		/**
		* The run's X25519 public key (base64), stamped by SDKs that support
		* sealed (`encp`) envelopes. Persisted onto the run entity so that
		* cross-run writers can seal payloads to this run without holding its
		* symmetric key. Not secret. See `WorkflowRunBaseSchema`.
		*/
		encryptionPublicKey: string().optional(),
		/**
		* Create the run's start Hook (id `startHookId(runId)`) for this token
		* atomically with the run's creation. Only sent to Worlds that declare
		* `capabilities.atomicStartHook`; see `start-hook.ts` for the admission
		* contract. A stored `run_created` keeps it, with `hookId`, as the
		* record of the start Hook's creation: no `hook_created` is written for
		* that Hook, so `run_created` stands for one with `{ token, metadata,
		* tokenRetentionUntil, isWebhook: false }`. A World may strip
		* `metadata` from the stored copy.
		*/
		startHook: StartHookSchema.optional()
	}).refine((value) => value.dynamicWorkflowCode === void 0 || value.dynamicWorkflowCodeRef === void 0, {
		path: ["dynamicWorkflowCodeRef"],
		message: "dynamicWorkflowCode and dynamicWorkflowCodeRef are mutually exclusive"
	})
});
/**
* Event created when a workflow run starts executing.
* Updates the run entity to status 'running'.
*
* The optional eventData carries run creation data for the resilient start path:
* when the run_created event failed (e.g., storage outage during start()), the
* runtime passes the run input through the queue so the server can create the run
* on the run_started call if it doesn't exist yet.
*/
const RunStartedEventSchema = BaseEventSchema.extend({
	eventType: literal("run_started"),
	eventData: object({
		input: SerializedDataSchema.optional(),
		deploymentId: string().optional(),
		workflowName: string().optional(),
		executionContext: record(string(), any()).optional(),
		attributes: record(string(), string()).optional(),
		allowReservedAttributes: literal(true).optional(),
		/**
		* Mirrors `run_created.eventData.encryptionPublicKey`. Carried here for
		* the resilient-start path: when the `run_created` write failed, the
		* server creates the run from this event instead, and without the key
		* the run would silently lose its ability to receive sealed writes.
		*/
		encryptionPublicKey: string().optional(),
		/** Dynamic code carried for resilient run creation. */
		dynamicWorkflowCode: SerializedDataSchema.optional(),
		dynamicWorkflowCodeRef: string().optional(),
		/**
		* Mirrors `run_created.eventData.startHook` for the queued copy of an
		* atomic start. Either write may admit the candidate, and both must
		* reach the same decision; see `start-hook.ts`.
		*/
		startHook: StartHookSchema.optional()
	}).refine((value) => value.dynamicWorkflowCode === void 0 || value.dynamicWorkflowCodeRef === void 0, {
		path: ["dynamicWorkflowCodeRef"],
		message: "dynamicWorkflowCode and dynamicWorkflowCodeRef are mutually exclusive"
	}).optional()
});
/**
* Event created when a workflow run completes successfully.
* Updates the run entity to status 'completed' with output.
*/
const RunCompletedEventSchema = BaseEventSchema.extend({
	eventType: literal("run_completed"),
	eventData: object({ output: SerializedDataSchema.optional() })
});
/**
* Event created when a workflow run fails.
* Updates the run entity to status 'failed' with error.
*/
const RunFailedEventSchema = BaseEventSchema.extend({
	eventType: literal("run_failed"),
	eventData: object({
		error: SerializedDataSchema,
		errorCode: string().optional()
	})
});
/**
* Event created when a workflow run is cancelled.
* Updates the run entity to status 'cancelled'.
*/
const RunCancelledEventSchema = BaseEventSchema.extend({
	eventType: literal("run_cancelled"),
	eventData: object({ cancelReason: string().max(512).optional() }).optional()
});
compile(discriminatedUnion("eventType", [
	RunCreatedEventSchema,
	RunStartedEventSchema,
	RunCompletedEventSchema,
	RunFailedEventSchema,
	RunCancelledEventSchema,
	AttrSetEventSchema,
	StepCreatedEventSchema,
	StepCompletedEventSchema,
	StepFailedEventSchema,
	StepRetryingEventSchema,
	StepStartedEventSchema,
	HookCreatedEventSchema,
	HookReceivedEventSchema,
	HookDisposedEventSchema,
	WaitCreatedEventSchema,
	WaitCompletedEventSchema
]));
const EventSchema = compile(discriminatedUnion("eventType", [
	RunCreatedEventSchema,
	RunStartedEventSchema,
	RunCompletedEventSchema,
	RunFailedEventSchema,
	RunCancelledEventSchema,
	AttrSetEventSchema,
	StepCreatedEventSchema,
	StepCompletedEventSchema,
	StepFailedEventSchema,
	StepRetryingEventSchema,
	StepStartedEventSchema,
	HookCreatedEventSchema,
	HookReceivedEventSchema,
	HookDisposedEventSchema,
	HookConflictEventSchema,
	WaitCreatedEventSchema,
	WaitCompletedEventSchema,
	NoopEventSchema
]).and(object({
	runId: string(),
	eventId: string(),
	createdAt: date(),
	occurredAt: date().optional(),
	specVersion: number$1().optional(),
	/**
	* Lazy hook resume idempotency key, persisted on `hook_received` events so
	* the queue consumer can detect that the producer's concurrent direct write
	* already landed in the run_started preload and skip its own re-ensure.
	* Mirrors {@link CreateEventParams.resumeId}; absent on all other events and
	* on legacy (non-lazy) resumes.
	*/
	resumeId: string().optional()
})));
/** Includes lazy step_started requests that create their step on demand. */
function isChildEntityCreationEvent(event) {
	if (isChildEntityCreationEventType(event.eventType)) return true;
	return event.eventType === "step_started" && typeof event.eventData?.stepName === "string" && event.eventData.input !== void 0;
}
// ../../node_modules/@workflow/world/dist/runs.js
const WorkflowRunStatusSchema = compile(_enum([
	"pending",
	"running",
	"completed",
	"failed",
	"cancelled"
]));
const TerminalWorkflowRunStatusSchema = compile(WorkflowRunStatusSchema.extract([
	"completed",
	"failed",
	"cancelled"
]));
const TERMINAL_WORKFLOW_RUN_STATUSES = TerminalWorkflowRunStatusSchema.options;
function isTerminalWorkflowRunStatus(status) {
	return TERMINAL_WORKFLOW_RUN_STATUSES.includes(status);
}
/**
* Base schema for the Workflow runs. Prefer using WorkflowRunSchema
* which implements a discriminatedUnion for various states.
*
* Note: input/output use SerializedDataSchema to support both:
* - specVersion >= 2: Uint8Array (binary devalue format)
* - specVersion 1: any (legacy JSON format)
*/
const WorkflowRunBaseSchema = compile(object({
	runId: string(),
	status: WorkflowRunStatusSchema,
	deploymentId: string(),
	/**
	* The machine-readable name of the workflow function.
	*
	* This field contains a structured identifier like `workflow//./src/workflows/order//processOrder`
	* that encodes the workflow's module specifier and function name.
	*
	* Use `parseWorkflowName()` from `@workflow/utils/parse-name` to extract:
	* - `shortName`: User-friendly display name (e.g., `"processOrder"`)
	* - `moduleSpecifier`: The module path or package (e.g., `"./src/workflows/order"`)
	* - `functionName`: The full function path (e.g., `"processOrder"`)
	*
	* @example
	* ```ts
	* import { parseWorkflowName } from "@workflow/utils/parse-name";
	*
	* const parsed = parseWorkflowName(run.workflowName);
	* // parsed.shortName → "processOrder"
	* // parsed.moduleSpecifier → "./src/workflows/order"
	* ```
	*/
	workflowName: string(),
	specVersion: number$1().optional(),
	executionContext: record(string(), any()).optional(),
	input: SerializedDataSchema.optional(),
	output: SerializedDataSchema.optional(),
	/**
	* A dynamic run's workflow VM code, serialized through the run-payload
	* pipeline. Compression is conditional on protocol support and benefit;
	* encryption is conditional on the World supplying run key material.
	* Replay reads this opaque payload from the run rather than creation events.
	*/
	dynamicWorkflowCode: SerializedDataSchema.optional(),
	/**
	* The thrown value from a run_failed event, serialized via the workflow
	* serialization pipeline. To display the error to a user, hydrate it via
	* `hydrateRunError` (with the encryption key if encryption is enabled).
	* Observability tools cannot view the error without going through the
	* decryption + hydration pipeline.
	*/
	error: SerializedDataSchema.optional(),
	/**
	* The high-level error category (USER_ERROR, RUNTIME_ERROR, etc.) from a
	* run_failed event. Kept as plaintext metadata for routing and filtering
	* without needing to decrypt the full error payload.
	*/
	errorCode: string().optional(),
	/**
	* Plaintext string-string metadata attached to the run via
	* `setAttributes()` (or, in the future, materialized
	* from `attr_set` events). Stored unencrypted alongside other
	* plaintext fields so observability surfaces can read it without
	* going through the decryption pipeline.
	*
	* Defaults to `{}` after schema parsing so consumers always receive
	* a record regardless of world. World adapters need not initialize
	* the field on disk: `world-local` JSON files written before this
	* field existed, and rows from any other adapter that omits the
	* column, both read as `{}` after Zod parses them.
	*
	* EXPERIMENTAL (MVP): the full Workflow Attributes feature replaces
	* the direct-mutation MVP path with an event-sourced model. See
	* the attributes-mvp changelog entry.
	*/
	attributes: record(string(), string()).default({}),
	/**
	* The run's X25519 public key, base64-encoded (~44 chars).
	*
	* Lets any party that can read this run seal a payload *to* it without
	* being able to read the run's data. This is used for cross-run writes
	* such as a hook resumption from another deployment, or a child workflow
	* writing into a forwarded stream. The matching private scalar is never
	* stored: it is re-derived on demand from the deployment's own key
	* material, so this field is not secret and its presence does not weaken
	* the run's confidentiality.
	*
	* Stamped at run creation by SDKs that support sealed (`encp`) envelopes.
	* **Presence is the writer-side gate**: a run only carries a public key if
	* the runtime that created it could also open sealed payloads, and runs are
	* pinned to their creating deployment. Writers therefore seal iff this
	* field is set, and otherwise fall back to fetching the symmetric per-run
	* key. Absent on runs created by older SDKs, and on worlds that do not
	* implement `getEncryptionKeyForRun` (encryption disabled).
	*/
	encryptionPublicKey: string().optional(),
	/**
	* The start Hook this run was admitted with through `start({ hook })`,
	* echoed by a World that admitted it (see `start-hook.ts`), with its
	* `hookId` (`startHookId(runId)`). Required on the `run_created` response,
	* on `runs.get` and on the `run_started` response. Never forwarded when a
	* run is re-run: a re-run is a new run by intent.
	*/
	startHook: StartHookSchema.optional(),
	expiredAt: date().optional(),
	startedAt: date().optional(),
	completedAt: date().optional(),
	createdAt: date(),
	updatedAt: date()
}));
const WorkflowRunSchema = compile(discriminatedUnion("status", [
	WorkflowRunBaseSchema.extend({
		status: _enum(["pending", "running"]),
		output: _undefined().optional(),
		error: _undefined().optional(),
		completedAt: _undefined().optional()
	}),
	WorkflowRunBaseSchema.extend({
		status: literal("cancelled"),
		output: _undefined().optional(),
		error: _undefined().optional(),
		completedAt: date()
	}),
	WorkflowRunBaseSchema.extend({
		status: literal("completed"),
		output: SerializedDataSchema.optional(),
		error: _undefined().optional(),
		completedAt: date()
	}),
	WorkflowRunBaseSchema.extend({
		status: literal("failed"),
		output: _undefined().optional(),
		error: SerializedDataSchema.optional(),
		completedAt: date()
	})
]));
/**
* Request payload for cancelling many runs in a single operation.
*
* `runIds` must contain 1–{@link BULK_CANCEL_MAX_RUN_IDS} unique IDs.
* `cancelReason` (max 512 chars) is recorded on each run_cancelled event,
* mirroring the single-run {@link CancelRunOptions.cancelReason}.
*/
const BulkCancelWorkflowRunsRequestSchema = compile(object({
	runIds: array(string()).min(1).max(500).refine((ids) => new Set(ids).size === ids.length, { message: "runIds must not contain duplicates" }),
	cancelReason: string().max(512).optional()
}));
/**
* Per-run outcome of a bulk cancellation.
*
* - `cancelled`: the run was transitioned to cancelled by this request.
* - `already_cancelled`: the run was already cancelled (idempotent success).
* - `not_cancellable`: the run is in a terminal, non-cancellable state
*   (e.g. `completed`/`failed`); `status` reports the observed status.
* - `not_found`: no run exists for this ID.
* - `failed`: cancellation failed; `code` is a machine-readable error code
*   and `retryable` indicates whether retrying may succeed.
*/
const BulkCancelWorkflowRunResultSchema = compile(discriminatedUnion("outcome", [
	object({
		runId: string(),
		outcome: literal("cancelled")
	}),
	object({
		runId: string(),
		outcome: literal("already_cancelled")
	}),
	object({
		runId: string(),
		outcome: literal("not_cancellable"),
		status: string()
	}),
	object({
		runId: string(),
		outcome: literal("not_found")
	}),
	object({
		runId: string(),
		outcome: literal("failed"),
		code: string(),
		retryable: boolean()
	})
]));
/**
* Aggregate result of a bulk cancellation. `results` preserves the order of
* the requested `runIds`; `summary` counts each outcome.
*/
const BulkCancelWorkflowRunsResultSchema = compile(object({
	summary: object({
		requested: number$1(),
		cancelled: number$1(),
		alreadyCancelled: number$1(),
		notCancellable: number$1(),
		notFound: number$1(),
		failed: number$1()
	}),
	results: array(BulkCancelWorkflowRunResultSchema)
}));
// ../../node_modules/@workflow/world/dist/steps.js
const StepStatusSchema = compile(_enum([
	"pending",
	"running",
	"completed",
	"failed",
	"cancelled"
]));
/**
* Schema for workflow steps.
*
* Note: input/output use SerializedDataSchema to support both:
* - specVersion >= 2: Uint8Array (binary devalue format)
* - specVersion 1: any (legacy JSON format)
*/
const StepSchema = compile(object({
	runId: string(),
	stepId: string(),
	/**
	* The machine-readable name of the step function.
	*
	* This field contains a structured identifier like `step//./src/workflows/order//processPayment`
	* that encodes the step's module specifier and function name.
	*
	* Use `parseStepName()` from `@workflow/utils/parse-name` to extract:
	* - `shortName`: User-friendly display name (e.g., `"processPayment"`)
	* - `moduleSpecifier`: The module path or package (e.g., `"./src/workflows/order"`)
	* - `functionName`: The full function path (e.g., `"processPayment"` or `"outer/nested"`)
	*
	* @example
	* ```ts
	* import { parseStepName } from "@workflow/utils/parse-name";
	*
	* const parsed = parseStepName(step.stepName);
	* // parsed.shortName → "processPayment"
	* // parsed.moduleSpecifier → "./src/workflows/order"
	* ```
	*/
	stepName: string(),
	status: StepStatusSchema,
	input: SerializedDataSchema.optional(),
	output: SerializedDataSchema.optional(),
	/**
	* The thrown value from a step_retrying or step_failed event, serialized
	* via the workflow serialization pipeline. Tracks the most recent error
	* the step encountered, which may be from a retry attempt (step_retrying)
	* or the final failure (step_failed).
	*
	* To display the error to a user, hydrate it via `hydrateStepError` (with
	* the encryption key if encryption is enabled). Observability tools cannot
	* view the error without going through the decryption + hydration pipeline.
	*/
	error: SerializedDataSchema.optional(),
	attempt: number$1(),
	/**
	* When the step first started executing. Set by the first step_started event
	* and not updated on subsequent retries.
	*/
	startedAt: date().optional(),
	completedAt: date().optional(),
	createdAt: date(),
	updatedAt: date(),
	retryAfter: date().optional(),
	specVersion: number$1().optional()
}));
const TerminalStepStatusSchema = compile(StepStatusSchema.extract([
	"completed",
	"failed",
	"cancelled"
]));
const TERMINAL_STEP_STATUSES = TerminalStepStatusSchema.options;
function isTerminalStepStatus(status) {
	return TERMINAL_STEP_STATUSES.includes(status);
}
// ../../node_modules/@workflow/world/dist/waits.js
const WaitStatusSchema = compile(_enum(["waiting", "completed"]));
const WaitSchema = compile(object({
	waitId: string(),
	runId: string(),
	status: WaitStatusSchema,
	resumeAt: date().optional(),
	completedAt: date().optional(),
	createdAt: date(),
	updatedAt: date(),
	specVersion: number$1().optional()
}));
// ../../node_modules/@workflow/world/dist/analytics.js
/**
* Timezone-naive datetime string, e.g. `2026-07-13 17:09:11.593`: the
* shape ClickHouse-backed analytics endpoints serialize `DateTime64`
* values as. Such values are UTC by convention but carry no designator.
*/
const NAIVE_DATETIME = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/;
/**
* Date coercion that parses timezone-naive strings as UTC.
*
* `z.coerce.date()` delegates to `new Date(value)`, which interprets a
* naive string in the **process's local timezone**. That is only correct
* when the process runs in UTC (e.g. the deployed observability web app's
* server actions) and is wrong by the local UTC offset everywhere else:
* the CLI on a laptop, `workflow web --localUi`, tests. Normalizing naive
* strings to an explicit `Z` designator makes parsing timezone-independent.
* Values that already carry timezone information (a `Z` or `±hh:mm`
* offset), and non-string inputs (Date, epoch number), are forwarded
* without modification before coercion.
*/
const UTCDateSchema = compile(preprocess((value) => {
	if (typeof value === "string" && NAIVE_DATETIME.test(value)) return `${value.replace(" ", "T")}Z`;
	return value;
}, date()));
const NullableDateSchema = compile(UTCDateSchema.nullable().optional());
const NullableStringSchema = compile(string().nullable().optional());
const NullableBooleanSchema = compile(boolean().nullable().optional());
const AnalyticsRunSchema = compile(object({
	runId: string(),
	status: WorkflowRunStatusSchema,
	deploymentId: string(),
	workflowName: string(),
	specVersion: number().optional(),
	attributes: record(string(), string()).default({}),
	createdAt: UTCDateSchema,
	updatedAt: UTCDateSchema,
	startedAt: NullableDateSchema,
	completedAt: NullableDateSchema,
	errorCode: NullableStringSchema,
	workflowCoreVersion: NullableStringSchema,
	workflowEncryptionEnabled: NullableBooleanSchema
}));
const AnalyticsStepSchema = compile(object({
	runId: string(),
	stepId: string(),
	stepName: NullableStringSchema,
	status: StepStatusSchema,
	attempt: number$1().optional(),
	createdAt: UTCDateSchema,
	updatedAt: UTCDateSchema,
	startedAt: NullableDateSchema,
	completedAt: NullableDateSchema,
	retryAfter: NullableDateSchema,
	errorCode: NullableStringSchema,
	workflowCoreVersion: NullableStringSchema,
	workflowEncryptionEnabled: NullableBooleanSchema,
	/** Compute instance of the latest attempt's `step_started`. */
	computeInstanceId: NullableStringSchema
}));
const AnalyticsEventSchema = compile(object({
	runId: string(),
	eventId: string(),
	eventType: EventTypeSchema,
	correlationId: NullableStringSchema,
	entityId: NullableStringSchema,
	stepName: NullableStringSchema,
	workflowName: string(),
	deploymentId: string(),
	specVersion: number().optional(),
	runCreatedAt: UTCDateSchema,
	createdAt: UTCDateSchema,
	region: NullableStringSchema,
	vercelId: NullableStringSchema,
	requestId: NullableStringSchema,
	/** Compute instance that wrote the event. See CreateEventParams. */
	computeInstanceId: NullableStringSchema,
	resumeAt: NullableDateSchema,
	retryAfter: NullableDateSchema,
	errorCode: NullableStringSchema,
	workflowCoreVersion: NullableStringSchema,
	isWebhook: NullableBooleanSchema,
	isSystem: NullableBooleanSchema,
	workflowEncryptionEnabled: NullableBooleanSchema
}));
const AnalyticsHookSchema = compile(object({
	runId: string(),
	hookId: string(),
	status: _enum([
		"created",
		"received",
		"disposed",
		"conflict"
	]),
	createdAt: UTCDateSchema,
	updatedAt: UTCDateSchema,
	receivedAt: NullableDateSchema,
	disposedAt: NullableDateSchema,
	isWebhook: NullableBooleanSchema,
	isSystem: NullableBooleanSchema,
	workflowCoreVersion: NullableStringSchema,
	workflowEncryptionEnabled: NullableBooleanSchema
}));
const AnalyticsWaitSchema = compile(object({
	runId: string(),
	waitId: string(),
	status: WaitStatusSchema,
	resumeAt: NullableDateSchema,
	createdAt: UTCDateSchema,
	updatedAt: UTCDateSchema,
	completedAt: NullableDateSchema,
	workflowCoreVersion: NullableStringSchema,
	workflowEncryptionEnabled: NullableBooleanSchema
}));
const AnalyticsAttributeKeySchema = compile(object({
	key: string(),
	runCount: number(),
	firstSeenAt: UTCDateSchema,
	lastSeenAt: UTCDateSchema
}));
// ../../node_modules/@workflow/world/dist/capabilities.js
const flag = boolean().optional().catch(void 0);
const activeFlag = object({ active: boolean() }).optional().catch(void 0);
/**
* Parses a {@link WorldCapabilities} object received from another process,
* such as a target deployment's health-check response.
*
* Tolerant by design, because the peer may run a newer or older SDK:
*
* - unknown keys are dropped, so a newer peer advertising a capability this
*   build does not know about still parses;
* - a malformed field reads as absent (unsupported), without affecting the
*   others;
* - a value that is not an object at all reads as no capabilities.
*
* Every capability fails closed when absent, so tolerance can only ever turn
* a feature off. The documentation for each field lives on
* {@link WorldCapabilities}.
*/
const WorldCapabilitiesSchema = object({
	invoke: flag,
	hookRetention: activeFlag,
	atomicStartHook: activeFlag,
	maxConcurrency: flag,
	inBandFence: flag,
	hookResumeDedup: flag,
	resolvedHookResume: flag,
	hookForceClaim: flag,
	deploymentAffinity: flag,
	dynamicWorkflowCode: flag
}).optional().catch(void 0);
/** Parses a peer's capabilities; see {@link WorldCapabilitiesSchema}. */
function parseWorldCapabilities(value) {
	const parsed = WorldCapabilitiesSchema.parse(value);
	if (!parsed) return void 0;
	return Object.fromEntries(Object.entries(parsed).filter(([, v]) => v !== void 0));
}
// ../../node_modules/@workflow/world/dist/env-config.js
/**
* Helpers for resolving numeric runtime-tuning constants from environment
* variables.
*
* Several SDK constants (timeouts, retry counts, stream buffering, …) are
* useful to tune per-deployment, most notably to dial them down on a
* dedicated e2e deployment so the test suite exercises edge paths (reconnects,
* batch splitting, retries) that otherwise only trigger after long durations
* or large payloads.
*
* `envNumber` reads `process.env[name]` lazily (so tests and deployments can
* override per invocation), clamps to an optional `[min, max]` range, and
* never throws: an env override is an escape hatch, not a hard requirement,
* so an invalid value falls back to the constant's compiled-in default. A
* misconfigured value warns once per process so the mistake is observable
* without spamming logs.
*/
const WarnedEnvValuesKey = Symbol.for("@workflow/world//warnedEnvValues/v1");
const globalStore = globalThis;
const warnedEnvValues = globalStore[WarnedEnvValuesKey] ??= /* @__PURE__ */ new Set();
/** Warns `[workflow] <message>` once per process for `key`. */
function warnOnce(key, message) {
	if (warnedEnvValues.has(key)) return;
	warnedEnvValues.add(key);
	console.warn(`[workflow] ${message}`);
}
/**
* Resolve a numeric tuning constant from `process.env[name]`, falling back to
* `fallback` when the variable is unset, empty, or invalid. Clamps to
* `[min, max]` when provided.
*/
function envNumber(name, fallback, options = {}) {
	const raw = process.env[name];
	if (raw === void 0 || raw === "") return fallback;
	const { min = 0, max, integer = false } = options;
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || integer && !Number.isInteger(parsed)) {
		warnOnce(`${name}=${raw}`, `Ignoring ${name}: not a ${integer ? "finite integer" : "finite number"}; using default ${fallback}`);
		return fallback;
	}
	if (parsed < min) {
		warnOnce(`${name}=${raw}`, `${name} below minimum ${min}; clamped`);
		return min;
	}
	if (max !== void 0 && parsed > max) {
		warnOnce(`${name}=${raw}`, `${name} above maximum ${max}; clamped`);
		return max;
	}
	return parsed;
}
/**
* Resolve a boolean feature flag from `process.env[name]`.
*
* Matches the convention the runtime flags already use (`WORKFLOW_TURBO`,
* `WORKFLOW_SLOT_IDENTITY`, …): unset or empty takes `fallback`, and the only
* values that force a side are `0` / `false` and `1` / `true`
* (case-insensitive). Anything else falls back rather than throwing (a flag is
* an escape hatch, not a hard requirement) and warns once per process.
*/
function envFlag(name, fallback, env = process.env) {
	const raw = env[name];
	if (raw === void 0 || raw === "") return fallback;
	const normalized = raw.toLowerCase();
	if (normalized === "0" || normalized === "false") return false;
	if (normalized === "1" || normalized === "true") return true;
	warnOnce(`${name}=${raw}`, `Ignoring ${name}: expected 0/1/true/false; using default ${fallback}`);
	return fallback;
}
const DEFAULT_MAX_EVENTS_PER_RUN = 25e3;
function getMaxEventsPerRun() {
	const maxEvents = envNumber("WORKFLOW_MAX_EVENTS", DEFAULT_MAX_EVENTS_PER_RUN, { integer: true });
	return maxEvents > 0 ? maxEvents : DEFAULT_MAX_EVENTS_PER_RUN;
}
/**
* Whether a run is exempt from the default per-run event ceiling: its
* persisted `executionContext` selects the QuickJS VM with a positive
* safe-integer `snapshotThreshold`. Snapshotting keeps resume cost bounded
* regardless of log length, so these runs don't need the ceiling.
*
* Mirrors the Vercel World's server-side policy so runs behave the same
* locally and in production.
*/
function isEventLimitExemptRun(run) {
	const context = run?.executionContext;
	if (context === null || typeof context !== "object") return false;
	const { workflowVm, snapshotThreshold } = context;
	return workflowVm === "quickjs" && typeof snapshotThreshold === "number" && Number.isSafeInteger(snapshotThreshold) && snapshotThreshold > 0;
}
/**
* The event ceiling a World advertises (as `maxEvents`) for a specific
* run. Exempt runs (see {@link isEventLimitExemptRun}) get
* `Number.MAX_SAFE_INTEGER`, which is effectively unlimited while staying a
* positive integer for SDKs that validate one. Other runs get
* {@link getMaxEventsPerRun}.
*
* Use {@link getMaxEventsPerRun} (not this) for page sizes and scan bounds.
*/
function getMaxEventsForRun(run) {
	return isEventLimitExemptRun(run) ? Number.MAX_SAFE_INTEGER : getMaxEventsPerRun();
}
/**
* The spec version a World should stamp on the runs it creates.
*
* | `WORKFLOW_SPEC_VERSION` | `inBandFence` | returns |
* |---|---|---|
* | unset | any | {@link SPEC_VERSION_DEFAULT_MINTED} (8), or {@link SPEC_VERSION_SUPPORTS_SLOT_IDENTITY} (6) with `WORKFLOW_SEALED_LOG=0` |
* | `9` | `true` | {@link SPEC_VERSION_SINGLE_ORCHESTRATOR} |
* | `9` | not `true` | the default, with a warning once per process |
* | `6` to `8` | any | that version |
* | anything else | any | the default, with a warning once per process |
*
* Values are trimmed. When both variables are set, `WORKFLOW_SPEC_VERSION`
* wins and a warning is logged once.
*
* A call with no options never returns 9. A World written to an earlier
* "Building a World" guide, which declares `specVersion: mintedSpecVersion()`,
* keeps creating spec 8 runs whatever the environment says, and only a World
* that implements the fence and passes `{ inBandFence: true }` can create
* spec 9 runs.
*
* The setting gates minting only. The runtime drives runs of every version
* from {@link SPEC_VERSION_SUPPORTS_SLOT_IDENTITY} to
* {@link SPEC_VERSION_MAX_SUPPORTED}: spec 9 runs with the single
* orchestrator, kept to one writer by the World's in-band fence, and earlier
* runs with the spec 8 orchestrator, which needs no fence. Everything that
* reads, routes or writes to an existing run follows the version stamped on
* that run, so changing the setting only affects new runs. (A backend may
* raise a running run across {@link CAPABILITY_ONLY_SPEC_VERSIONS}, never
* across a structural version such as
* {@link SPEC_VERSION_SINGLE_ORCHESTRATOR}, so a run never changes
* orchestrator.)
*
* A function rather than a constant so a World reads the settings where it is
* created.
*/
function mintedSpecVersion(env = process.env, options = {}) {
	const sealedLogRaw = env["WORKFLOW_SEALED_LOG"];
	const sealedLogSet = sealedLogRaw !== void 0 && sealedLogRaw !== "";
	const fallback = envFlag("WORKFLOW_SEALED_LOG", true, env) ? 8 : 6;
	const requested = env["WORKFLOW_SPEC_VERSION"]?.trim();
	if (requested !== void 0 && requested !== "") {
		const version = Number(requested);
		if (/^\d+$/.test(requested) && version >= 6 && version <= 9) {
			if (sealedLogSet) warnOnce(`WORKFLOW_SEALED_LOG+WORKFLOW_SPEC_VERSION`, `WORKFLOW_SPEC_VERSION and WORKFLOW_SEALED_LOG are both set; new runs use WORKFLOW_SPEC_VERSION=${version} and WORKFLOW_SEALED_LOG is ignored.`);
			if (version >= 9 && options.inBandFence !== true) {
				warnOnce(`WORKFLOW_SPEC_VERSION=${requested}:no-fence`, `Ignoring WORKFLOW_SPEC_VERSION=${version}: the World does not declare the in-band writer fence (capabilities.inBandFence) that spec 9 runs need, so new runs use spec ${fallback}.`);
				return fallback;
			}
			return version;
		}
		warnOnce(`WORKFLOW_SPEC_VERSION=${requested}`, `Ignoring WORKFLOW_SPEC_VERSION=${JSON.stringify(requested)}: expected an integer from 6 to 9.`);
	}
	return fallback;
}
/**
* Check if a spec version is legacy (<= SPEC_VERSION_LEGACY or undefined).
* Legacy runs require different handling - they use direct entity mutation
* instead of the event-sourced model.
*
* Checks against SPEC_VERSION_LEGACY (1), not SPEC_VERSION_CURRENT, so that
* intermediate versions (e.g. 2) are not incorrectly treated as legacy when
* SPEC_VERSION_CURRENT is bumped.
*
* @param v - The spec version number, or undefined/null for legacy runs
* @returns true if the run is a legacy run
*/
function isLegacySpecVersion(v) {
	return v === void 0 || v === null || v <= 1;
}
/**
* Check if a spec version requires a newer world (> SPEC_VERSION_MAX_SUPPORTED).
* This happens when a run was created by a newer SDK version.
*
* @param v - The spec version number, or undefined/null for legacy runs
* @returns true if the run requires a newer world version
*/
function requiresNewerWorld(v) {
	if (v === void 0 || v === null) return false;
	return v > 9;
}
// ../../node_modules/@workflow/world/dist/queue.js
/**
* Pattern matching valid queue prefixes:
* - `__wkf_workflow_` (default, no namespace)
* - `__{namespace}_wkf_workflow_` (namespaced)
*
* Namespace must be lowercase alphanumeric starting with a letter.
*/
const QueuePrefix = compile(string().regex(/^__(?:[a-z][a-z0-9]*_)?wkf_workflow_$/, "Must match __wkf_workflow_ or __{namespace}_wkf_workflow_"));
const ValidQueueName = compile(string().regex(/^__(?:[a-z][a-z0-9]*_)?wkf_workflow_.+$/, "Must be a valid queue name with a recognized prefix"));
const QueueNamespace = compile(string().regex(/^[a-z][a-z0-9]*$/, "Must be lowercase alphanumeric, starting with a letter"));
/**
* Resolves the active queue namespace from an explicit argument or the
* `WORKFLOW_QUEUE_NAMESPACE` env var.
*/
function resolveQueueNamespace(namespace) {
	return namespace ?? process.env.WORKFLOW_QUEUE_NAMESPACE ?? void 0;
}
/**
* Builds the workflow queue topic prefix for an optional namespace.
*
* The literal kind argument is retained so existing workflow-only callers keep
* their meaning after removal of the former `'step'` variant.
*
* - `getQueueTopicPrefix('workflow')` → `'__wkf_workflow_'`
* - `getQueueTopicPrefix('workflow', 'custom')` → `'__custom_wkf_workflow_'`
*/
function getQueueTopicPrefix(kind, namespace) {
	if (kind !== "workflow") throw new Error(`Unsupported queue kind: ${kind}`);
	if (namespace !== void 0) {
		QueueNamespace.parse(namespace);
		return `__${namespace}_wkf_workflow_`;
	}
	return "__wkf_workflow_";
}
/**
* Validates a delivery route for {@link Queue.registerRoute}: an absolute path
* on the app's base URL (`/api/agent/queue`), with no query or fragment.
* Returns it unchanged.
*/
function parseQueueRoute(path) {
	if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || /[?#\s]/.test(path)) throw new TypeError(`Invalid queue route "${String(path)}": must be an absolute path such as "/api/agent/queue", without a query or fragment`);
	return path;
}
/**
* The queue namespace a run's messages travel on, as recorded when the run was
* created (`executionContext.queueNamespace`), or `undefined` when it recorded
* none (or an invalid one), in which case the World's default namespace
* applies. A World uses this to re-enqueue a run to its own consumer (see
* `reenqueueActiveRuns`) rather than to the recovering process's prefix.
*/
function getRunQueueNamespace(executionContext) {
	if (typeof executionContext !== "object" || executionContext === null || executionContext instanceof Uint8Array) return;
	const namespace = executionContext.queueNamespace;
	return typeof namespace === "string" && QueueNamespace.safeParse(namespace).success ? namespace : void 0;
}
function parseQueueName(name) {
	const match = name.match(/^(__(?:[a-z][a-z0-9]*_)?wkf_workflow_)(.+)$/);
	if (!match) throw new Error(`Invalid queue name: ${name}`);
	return {
		prefix: QueuePrefix.parse(match[1]),
		id: match[2]
	};
}
const MessageId = compile(string().brand().describe("A stored queue message ID"));
/**
* OpenTelemetry trace context for distributed tracing
*/
const TraceCarrierSchema = compile(record(string(), string()));
/**
* Run creation data carried through the queue for resilient start.
* Only present on the first queue delivery: re-enqueues omit this.
* When the runtime processes the message, it passes this data to the
* run_started event so the server can create the run if it doesn't exist yet.
*/
const RunInputSchema = compile(object({
	input: unknown(),
	deploymentId: string(),
	workflowName: string(),
	specVersion: number$1(),
	executionContext: record(string(), any()).optional(),
	/** Dynamic workflow code carried for resilient run creation. */
	dynamicWorkflowCode: SerializedDataSchema.optional(),
	/** Ref for deferred dynamic workflow code; mutually exclusive with bytes. */
	dynamicWorkflowCodeRef: string().optional(),
	/** Initial plaintext run attributes, for resilient run creation. */
	attributes: record(string(), string()).optional(),
	/**
	* Permits reserved `$`-prefixed keys in `attributes`, mirrored from the
	* `start()` option so resilient run creation validates the same way as
	* the original `run_created` attempt.
	*/
	allowReservedAttributes: literal(true).optional(),
	/**
	* The run's X25519 public key, mirrored from `run_created` so a run the
	* resilient-start path creates can still receive sealed writes.
	*/
	encryptionPublicKey: string().optional(),
	/**
	* The atomic start Hook request, mirrored from `run_created` so the
	* queued copy of the candidate can admit (or be refused) on its own.
	* See `start-hook.ts`.
	*/
	startHook: StartHookSchema.optional(),
	/**
	* The environment the creating client's writes are attributed to, as
	* reported by {@link World.getEnvironment} at `start()` time (on Vercel:
	* `'production' | 'preview' | 'development'`).
	*
	* This exists so the resilient-start path can be checked for a tenant
	* mismatch. `start()` writes `run_created` under the caller's own
	* credentials while pinning the queue message to a deployment, and those
	* two can disagree: if the message is consumed by a deployment in a
	* DIFFERENT environment, that consumer's `run_started` re-creates the run
	* under ITS tenant, so the same client-minted `wrun_` id ends up existing
	* in two environments: one stuck pending forever, the other executing.
	* Carrying the creator's environment lets the consumer compare it against
	* its own and refuse the delivery instead of forking the run.
	*
	* Absent for worlds with no environment dimension (local, Postgres), and
	* for older SDKs. Consumers must treat it as advisory and skip the check
	* when it is missing.
	*/
	environment: string().optional()
}).refine((value) => value.dynamicWorkflowCode === void 0 || value.dynamicWorkflowCodeRef === void 0, {
	path: ["dynamicWorkflowCodeRef"],
	message: "dynamicWorkflowCode and dynamicWorkflowCodeRef are mutually exclusive"
}));
/**
* Legacy lazy hook resume data carried through the queue alongside a workflow
* invocation. Older producers publish this invocation and write no event of
* their own. On receipt, a consumer that understands `hookInput` idempotently
* ensures the `hook_received` event exists (keyed by `resumeId`) before
* replaying, so repeated deliveries converge on exactly one event.
*
* The `payload` is the already-serialized (and possibly encrypted) resume
* payload, and on this path the queue message is its only carrier. Every write
* derived from this message therefore hashes to the same digest under the
* `(runId, resumeId)` constraint.
*/
/**
* Resilient step dispatch data carried through the queue alongside a
* step-execution message ({@link WorkflowInvokePayload.stepId}). Present when
* the producer (the suspension handler dispatching a newly created step)
* parallelized the `step_created` event write with the queue publish: the
* same shape as resilient start (`runInput`) and the resilient hook resume
* (`hookInput`).
*
* When the producer's `step_created` write fails transiently (429 / 5xx /
* transport), the step entity may not exist when this message is consumed. A
* consumer that understands `stepInput` idempotently re-ensures the
* `step_created` event, keyed by the message's `stepId` (the step's
* correlation id, unique per `(runId, correlationId)`), before executing, so
* the producer's write and the consumer's re-ensure converge on exactly one
* event.
*
* The `input` is the already-serialized (and possibly encrypted) step input:
* the identical bytes the producer also sent on the direct `events.create`.
*
* The current `@workflow/core` runtime neither attaches nor reads this field:
* it publishes a step message only after its `step_created` write. The schema
* keeps accepting it so a message that carries it still parses.
*/
const StepDispatchInputSchema = compile(object({ 
/**
* The serialized step input, reused verbatim from the direct write. Always
* binary: producers only attach `stepInput` when the dehydrated input is a
* `Uint8Array` and the run's queue transport preserves bytes (CBOR).
* Validated here so a malformed or transport-mangled payload fails the
* message parse instead of being silently written into a `step_created` as
* non-binary data. `Buffer` is a `Uint8Array` subclass and passes.
*/
input: custom((value) => value instanceof Uint8Array, { message: "stepInput.input must be a Uint8Array" }) }));
/**
* Immutable run identity carried on a step-execution message so the consumer
* can start the step without a blocking `runs.get` round trip. Every field is
* fixed for the life of a run (runs are pinned to their deployment), and the
* producer holds the run row at dispatch time, so the copy can never go
* stale. Run *status* is deliberately NOT carried: liveness is enforced by
* the `step_started` claim itself, which the World rejects on a terminal run.
*
* Consumers that need the full run row for inline replay
* still fetch it lazily; messages without this field (older producers) take
* the legacy `runs.get` prologue.
*/
const RunDispatchContextSchema = compile(object({
	/** The deployment the run is pinned to (`WorkflowRun.deploymentId`). */
	deploymentId: string(),
	/** The run's spec version (`WorkflowRun.specVersion`). */
	specVersion: number$1(),
	/** The run's start time as epoch ms (`WorkflowRun.startedAt`). Numeric so
	*  it survives both queue transports without Date revival concerns. */
	startedAt: number$1().optional(),
	/** The run's lineage root (its `$rootRunId` attribute, or its own id). */
	rootRunId: string().optional()
}));
const HookResumeInputSchema = compile(object({
	/** Stable idempotency key minted once per `resumeHook()` call. */
	resumeId: string(),
	/** The hook being resumed. */
	hookId: string(),
	/**
	* The hook's token, written into the `hook_received` event's `eventData` so
	* the consumer's re-ensured event carries the same token the producer
	* would. Replay validates `eventData.token` against the `createHook` token.
	*/
	token: string(),
	/** The serialized resume payload, reused verbatim from the direct write. */
	payload: unknown(),
	/**
	* Content digest of `payload`, computed once by the producer over the
	* serialized bytes and forwarded verbatim on both the direct `events.create`
	* and this queue message. The consumer forwards it back to the server so both
	* writers of the same `resumeId` record an identical digest on the
	* `(runId, resumeId)` constraint, required because the v4 payload ref is not
	* content-stable server-side.
	*/
	payloadDigest: string(),
	/**
	* The deployment the run is pinned to, from the producer's resume context.
	* Lets the consumer detect a misrouted delivery with a cheap ambient
	* deployment-id comparison BEFORE its hoisted `hook_received` replay-preload
	* write: only a detected mismatch pays for the authoritative run fetch and
	* the deployment-affinity guard. Optional for queued-message compatibility:
	* messages from older producers omit it and skip the pre-write
	* check (the authoritative guard before replay still protects them).
	*/
	deploymentId: string().optional()
}));
/**
* Wall-clock boundaries of a hook-triggered resume, carried on the queue
* message so the SDK can report end-to-end time-to-resume (TTR, entry into
* `resumeHook()` through to the first line of the next durable step) and its
* non-overlapping phase breakdown, as span attributes on that step's
* `step.execute` span. See `runtime/resume-latency.ts` in `@workflow/core`.
*
* Two groups of fields:
*
* - Producer fields (`resumeRequestedAtMs`, `queuePublishRequestedAtMs`,
*   `strategy`) are stamped by `resumeHook()` on the invocation message. They
*   ride along on a deployment-affinity re-route unchanged, so a misrouted
*   delivery's extra hop stays inside `queue_delivery`.
* - Consumer fields (`consumerStartedAtMs`, `replayStartedAtMs`,
*   `nextStepEncounteredAtMs`, `setupSource`) are filled in by the invocation
*   that replayed the resume, and ONLY when it dispatches the next durable
*   step to a separate queue invocation instead of running it inline. They let
*   that invocation report the same single TTR measurement.
*
* Every field is advisory and the whole object is optional, in all three
* directions that matter for a rolling deploy: a new producer's timing is
* ignored by an old consumer, a new consumer reports no TTR for an old
* message, and workflow-server never reads it at all.
*
* `strategy` and `setupSource` are deliberately typed as plain strings rather
* than enums: an unrecognized value from a newer producer must not fail the
* parse of the whole invocation payload (which would wedge the run), since it
* is only ever forwarded to a span attribute.
*/
const HookResumeTimingSchema = compile(object({
	/** Epoch ms at entry into `resumeHook()`: the start of the TTR window. */
	resumeRequestedAtMs: number$1(),
	/** Epoch ms immediately before the queue publish was requested. */
	queuePublishRequestedAtMs: number$1(),
	/**
	* Which `resumeHook()` dispatch path ran. Current producers always report
	* `sequential` (durable write, then wake); older producers may report
	* `lazy` or `parallel`.
	*/
	strategy: string().optional(),
	/** Epoch ms the final consumer's queue handler was entered. */
	consumerStartedAtMs: number$1().optional(),
	/** Epoch ms this invocation's first replay pass began. */
	replayStartedAtMs: number$1().optional(),
	/** Epoch ms replay first encountered a durable step after the resume. */
	nextStepEncounteredAtMs: number$1().optional(),
	/** How the consumer initialized replay state: see `ResumeSetupSource`. */
	setupSource: string().optional()
}));
const WorkflowInvokePayloadSchema = compile(object({
	runId: string(),
	/**
	* The run's persisted spec version (`WorkflowRun.specVersion`), which picks
	* the orchestrator that drives it. A routing hint only: a message without
	* it (from a producer that predates the field, or one the World sends
	* itself) is routed off the run instead, and a step message's
	* `runContext` or a first delivery's `runInput` carries the same value.
	*/
	runSpecVersion: number$1().int().optional().catch(void 0),
	/**
	* Set on a message a World sent to resume a run after it lost its queue
	* (`reenqueueActiveRuns` with `queueLost`, world-local after a restart):
	* every message the run had queued, its step messages and wait timers,
	* died with the queue. A single-orchestrator delivery of it re-sends
	* every open step message and arms every open wait's timer. A consumer
	* that predates the field ignores it, and `.catch(undefined)` keeps a
	* malformed value from failing the parse.
	*/
	recovery: literal(true).optional().catch(void 0),
	/** Process this input and return the handler's result as response data. */
	invoke: literal(true).optional(),
	/** Identifies one input across retries, separately from the queue delivery ID. */
	requestId: string().optional(),
	input: unknown().optional(),
	traceCarrier: TraceCarrierSchema.optional(),
	requestedAt: date().optional(),
	/**
	* Consecutive replay divergences in this recovery chain and latest position
	* (spec <= 8 runs: a spec 9 orchestrator recovers within its delivery and
	* never sends it).
	*
	* `eventIds` is every divergent event id in the chain, oldest first, so the
	* terminal failure can say whether each recovery replay diverged at the same
	* event or wandered. The producer bounds it to the recovery budget plus one.
	* `.catch(undefined)` on the field for the reason `hookResumeTiming` has it:
	* a malformed history must degrade to "no history" rather than fail the
	* parse of every delivery of this message. A consumer that predates the
	* field ignores it; a producer that predates it sends none, and the consumer
	* restarts the history from `eventId`.
	*/
	replayDivergence: object({
		eventId: string(),
		count: number$1().int().positive(),
		eventIds: array(string()).optional().catch(void 0)
	}).optional(),
	/**
	* Re-invocations so far in this chain of stale-snapshot (precondition)
	* rejections. Counted on the message because the in-process restart budget
	* lives in the invocation closure and the queue's delivery count resets on
	* every fresh enqueue, so without this a permanently fenced run would cycle
	* forever instead of failing.
	*/
	preconditionReinvocations: number$1().int().positive().optional(),
	/** Number of times this message has been re-enqueued due to server errors (5xx) */
	serverErrorRetryCount: number$1().int().optional(),
	/** Number of times this message has been re-routed after a deployment mismatch */
	deploymentMismatchRetryCount: number$1().int().nonnegative().optional(),
	/**
	* The wait this message is the delayed continuation for, and which attempt
	* in that wait's chain it is.
	*
	* Present only on wait-continuation messages. It exists so the invocation a
	* continuation wakes can recognize itself as that continuation: if the wait
	* is STILL pending when it replays — the continuation arrived before its
	* deadline — then its own idempotency key is already spent, and re-enqueueing
	* under the same key is silently dropped by the world's dedupe window. The
	* attempt number is what makes the next key fresh, so an early delivery
	* costs one extra hop instead of losing the wait's timer permanently.
	*
	* Counted on the message for the same reason as
	* {@link WorkflowInvokePayloadSchema.shape.preconditionReinvocations}: the
	* budget has to survive across invocations, and a fresh enqueue resets
	* anything the queue tracks itself. Absent on the first continuation, so a
	* producer that predates this field is indistinguishable from attempt 0 and
	* a consumer that predates it simply ignores the field.
	*/
	/**
	* `.catch(undefined)` for the reason `hookResumeTiming` has it: this field
	* must never be able to fail the parse of the invocation payload. A
	* malformed value would otherwise throw on every delivery of the message
	* and burn the run's delivery budget. Degrading to `undefined` reads as
	* "not a continuation", which costs at worst the pre-attempt behavior for
	* that one wait rather than killing the run.
	*/
	waitContinuation: object({
		correlationId: string(),
		attempt: number$1().int().nonnegative(),
		/**
		* The wait's `resumeAt` (epoch ms), set only on an intermediate hop
		* of a spec 9 wait longer than one queue delay: a timer sent to fire
		* before the wait is due, only so that the next hop can be sent (see
		* {@link isIntermediateWaitHop}). Absent on a final hop, the timer
		* due when the wait is.
		*/
		resumeAtMs: number$1().optional(),
		/**
		* The deadline (epoch ms) of this intermediate hop, set beside
		* `resumeAtMs`. Hops are anchored on the wait's deadline, and each
		* is keyed by its own deadline, so the delivery of this hop sends
		* the one after it: one it could not compute from its own clock
		* when it was delivered a little early.
		*/
		hopAtMs: number$1().optional()
	}).optional().catch(void 0),
	/**
	* Waits the orchestrator completes on this delivery whatever their
	* `resumeAt` (spec >= 9): `run.wakeUp()` names them here instead of
	* writing `wait_completed` itself, so the orchestrator writes it in-band,
	* in log order with its own decisions. A wait already completed, or not
	* open, is ignored. The message is an ordinary orchestrator message: a
	* queue that coalesces it into a running delivery drops the names, and
	* the waits then run their full length (`run.wakeUp()` is best-effort
	* there). `.catch(undefined)` so a malformed value degrades to "no waits
	* named" rather than failing the parse.
	*/
	completeWaits: array(string()).optional().catch(void 0),
	/** Step ID for inline step execution in combined handler. If provided, the flow execution
	* will jump directly to execute the step with the given ID before doing an event replay. */
	stepId: string().optional(),
	/** Step name, sent alongside stepId to avoid loading the event log to resolve the name. */
	stepName: string().optional(),
	/**
	* The attempt this step message starts with (spec >= 9). Absent means 1.
	* Set above 1 when a step that ran inline in the orchestrator failed with
	* a retryable error and its retry moved to this message. A message whose
	* `stepAttempt` is above 1 counts as a retry, so its handler reads the
	* log before running the body.
	*/
	stepAttempt: number$1().int().positive().optional(),
	/**
	* Set on a step message the orchestrator sent again (spec >= 9): a
	* re-send of a step whose message a delivery that died may never have
	* sent (`Queue.createQueueHandler`). Normally the step's stable key
	* deduplicates it against the first message. When it does go out as a
	* new message, its handler reads the log before running the body even on
	* the message's first delivery: the re-send was decided from a log that
	* can be older than the step's progress, so the step may already have
	* an outcome.
	*/
	stepResent: boolean().optional(),
	/**
	* Event id of the step's `step_created` (spec >= 9). The step handler
	* reads the step's input from that event when the message does not carry
	* it in {@link WorkflowInvokePayloadSchema.shape.stepInput}.
	*/
	stepCreatedEventId: string().optional(),
	/**
	* When the step's `step_created` was committed, as epoch milliseconds
	* (spec >= 9): the `createdAt` the World answered it with. The step
	* handler passes it on the step's first-attempt `step_started` as
	* `CreateEventParams.stepCreatedAt`, for creation-to-start latency
	* telemetry. Absent on retry messages and from older runtimes.
	* `.catch(undefined)` so a malformed value only drops the telemetry.
	*/
	stepCreatedAt: number$1().optional().catch(void 0),
	/** Run creation data, only present on the first queue delivery from start() */
	runInput: RunInputSchema.optional(),
	/**
	* Legacy lazy hook resume data. A consumer that understands this field
	* idempotently ensures the `hook_received` event exists (keyed by `resumeId`)
	* before replaying.
	*/
	hookInput: HookResumeInputSchema.optional(),
	/**
	* Resilient step dispatch data, only present alongside `stepId` when the
	* producer parallelized the `step_created` write with this queue publish. A
	* consumer that understands this field idempotently ensures the
	* `step_created` event exists (keyed by `stepId`) before executing the step.
	*/
	stepInput: StepDispatchInputSchema.optional(),
	/**
	* Immutable run identity for step-execution messages (`stepId` present).
	* Lets the consumer skip the blocking `runs.get` before starting the step.
	* See {@link RunDispatchContextSchema}.
	*/
	runContext: RunDispatchContextSchema.optional(),
	/**
	* Hook-resume TTR timing. Present on both `resumeHook()` dispatch paths
	* (unlike legacy `hookInput`), and
	* forwarded onto a dispatched step message when the resuming invocation
	* hands the next durable step to another invocation. Purely observational.
	* See {@link HookResumeTimingSchema}.
	*
	* `.catch(undefined)` because this field must never be able to fail the
	* parse of the invocation payload: a malformed value (a NaN boundary, a
	* shape change from a future producer) would otherwise throw on every
	* delivery of that message and burn the run's delivery budget over a
	* telemetry field. Anything unparseable degrades to "no measurement".
	*/
	hookResumeTiming: HookResumeTimingSchema.optional().catch(void 0)
}));
/**
* Health check payload - used to verify that the queue pipeline
* can deliver messages to the combined workflow endpoint.
*/
const HealthCheckPayloadSchema = compile(object({
	__healthCheck: literal(true),
	correlationId: string(),
	/**
	* The run id the caller is about to create, when the probe is being used to
	* prepare a cross-deployment `start()`.
	*
	* The responder runs inside the target deployment, so it can derive that
	* run's public key locally from its own key material and return it in the
	* probe response. That lets the caller seal the workflow arguments without
	* a separate key lookup. Absent for probes issued for other reasons (CLI
	* health command, dashboard), in which case no key is returned.
	*
	* Deliberately not named `runId`: `runId` is the only required field of
	* `WorkflowInvokePayloadSchema`, and 4.x deployments parse queue payloads
	* with a union that tries the invoke schema before the health check. A
	* probe carrying `runId` is read there as "replay this run", which POSTs
	* `run_started` for a run that does not exist yet (404) and retries the
	* delivery, so the probe never answers.
	*/
	probeRunId: string().optional(),
	/**
	* Legacy spelling of {@link probeRunId}, sent by 5.x callers released
	* before the rename. Accepted so those callers still get a public key
	* back from this deployment; never sent.
	*/
	runId: string().optional()
}));
/**
* Health check MUST come first.
*
* Zod unions return the first matching member's output, and `z.object` strips
* keys the matching member doesn't declare. A probe from an older caller can
* carry the legacy `runId`, which also satisfies `WorkflowInvokePayloadSchema`
* (whose only required field is `runId`). With the invoke member first,
* parsing such a probe silently drops `__healthCheck` and `correlationId`, and
* the runtime (which dispatches on `__healthCheck` before falling through to
* the invoke schema) reinterprets the probe as "replay this run".
*
* Ordering health check first is safe in the other direction: it requires
* `__healthCheck: true`, which an invoke payload never carries.
*/
const QueuePayloadSchema = compile(union([HealthCheckPayloadSchema, WorkflowInvokePayloadSchema]));
/**
* The run whose orchestrator a queue message is a delivery for, or
* `undefined` when the message is not an orchestrator delivery.
*
* An orchestrator delivery is a {@link WorkflowInvokePayload} without a
* `stepId`: the start of a run, a wake after a step outcome, a hook resume,
* a cancellation or a timer. A step execution message (`stepId` set), a
* health check (`__healthCheck`, which may carry the `runId` it prepares)
* and an intermediate hop of a long wait's timer
* ({@link isIntermediateWaitHop}) are not, and keep full parallelism.
*
* A run's orchestrator deliveries are serialized only on single-orchestrator
* runs (spec >= 9, see {@link singleOrchestratorRunIdOf}).
*/
function orchestratorRunIdOf(payload) {
	if (typeof payload !== "object" || payload === null) return void 0;
	const message = payload;
	if (message.__healthCheck === true) return void 0;
	if (typeof message.stepId === "string") return void 0;
	if (isIntermediateWaitHop(payload)) return void 0;
	return typeof message.runId === "string" ? message.runId : void 0;
}
/**
* Whether a queue message is an intermediate hop of a long wait's timer
* chain: a timer the runtime sends to fire before its wait is due, because
* the wait is longer than one queue delay, so that the delivery sends the
* next hop. Marked by `waitContinuation.resumeAtMs`, which only such a hop
* carries.
*
* Its delivery is not an orchestrator delivery: it reads only the run's
* status, writes nothing, sends the next hop (the last one an ordinary
* timer) and acknowledges. So it is never serialized behind, or coalesced
* into, a delivery of its run ({@link orchestratorRunIdOf} leaves it out),
* and it must not be: a coalesced hop is never delivered, and the holder's
* re-run, which finds its wait not yet due, would not send the next one.
*/
function isIntermediateWaitHop(payload) {
	if (typeof payload !== "object" || payload === null) return false;
	const continuation = payload.waitContinuation;
	return typeof continuation === "object" && continuation !== null && Number.isFinite(continuation.resumeAtMs);
}
/**
* The spec version of the run a queue message belongs to, as the message
* says it: a first delivery's `runInput.specVersion`, a step message's
* `runContext.specVersion`, or the `runSpecVersion` hint the runtime stamps
* on every other message of a run. `undefined` for a health check, a
* message without a run, and a message from a producer that predates the
* fields. A World treats `undefined` as a run below spec 9: every runtime
* that creates spec 9 runs stamps its messages.
*
* A producer outside that runtime (an older SDK, or another client of the
* World) may still send a message for a spec 9 run that is unstamped or
* stamped below 9, and nothing can prevent it. The World then treats it as a
* message of an earlier run: world-vercel sends it without the run's
* concurrency key, and world-local and world-postgres do not serialize it, so
* it can run beside the run's serialized orchestrator. The runtime still
* routes it to the run's orchestrator (from the run itself, or by handing it
* on once the run is loaded), and the in-band fence refuses the second
* writer's in-band writes, so the run's log stays correct. The cost is wasted
* orchestrator work, which can include running the body of an inline step a
* second time; it does not corrupt the log.
*/
function messageRunSpecVersion(payload) {
	if (typeof payload !== "object" || payload === null) return void 0;
	const message = payload;
	if (message.__healthCheck === true) return void 0;
	if (typeof message.runId !== "string") return void 0;
	const version = (value) => typeof value === "object" && value !== null && typeof value.specVersion === "number" ? value.specVersion : void 0;
	return version(message.runInput) ?? version(message.runContext) ?? (typeof message.runSpecVersion === "number" ? message.runSpecVersion : void 0);
}
/**
* Whether a queue message belongs to a single-orchestrator run (spec >= 9),
* by {@link messageRunSpecVersion}. The handler-result semantics of
* {@link Queue.createQueueHandler} and per-run serialization apply to these
* messages; a message of an earlier run keeps the World's earlier behavior.
*/
function isSingleOrchestratorMessage(payload) {
	const specVersion = messageRunSpecVersion(payload);
	return specVersion !== void 0 && specVersion >= 9;
}
/**
* The run whose orchestrator deliveries a World serializes for this message:
* {@link orchestratorRunIdOf} for a message of a single-orchestrator run
* (spec >= 9), else `undefined`.
*
* A World serializes these per run: at most one delivery for a given run id
* is in flight at a time, the others wait behind it, and step messages are
* never held back by it. That is the queue half of the single-writer
* guarantee; the in-band fence is the other half, and makes an overlap that
* the queue still lets through (a delivery that outlives its lease) safe.
*
* Messages of earlier runs (spec <= 8) are not serialized: a spec 8
* orchestrator can hold an inline step until another wake of the same run
* aborts it, and run-level exclusion would hold that wake back.
*/
function singleOrchestratorRunIdOf(payload) {
	return isSingleOrchestratorMessage(payload) ? orchestratorRunIdOf(payload) : void 0;
}
/**
* What a single-orchestrator continuation message takes from the message it
* replaces, field by field of {@link WorkflowInvokePayload} (see
* {@link singleOrchestratorContinuationPayload}). Typed as a record of every
* payload field, so a new field fails the typecheck until it is classified
* here.
*
* - `'carry'`: copied. The run (`runId`), its identity on step messages
*   (`runContext`), the trace link (`traceCarrier`), and what the message is
*   a wake for: the wait a timer is for (`waitContinuation`), the waits a
*   `run.wakeUp()` names (`completeWaits`), and a legacy hook resume
*   (`hookInput`, which the orchestrator writes deduplicated by its
*   `resumeId`, so a second copy writes nothing).
* - `'stamp'`: `runSpecVersion`, set to the spec version the replaced
*   message carried in any of its fields ({@link messageRunSpecVersion}), so
*   the continuation is routed and serialized as the run's other messages
*   are, even though it drops `runInput`.
* - `'drop'`: not copied. `runInput` marks the run's first orchestrator
*   message, and with a first delivery count it is what selects the
*   runtime's fresh-start path, which assumes a log holding only
*   `run_created`; a continuation always continues a progressed run.
*   `requestedAt` and `hookResumeTiming` measure the request that sent the
*   replaced message. `recovery` asks a delivery to re-send everything a lost
*   queue held, which the replaced message's delivery did. `invoke`,
*   `requestId` and `input` are a request/response invocation, not a
*   continuation. The retry counters (`replayDivergence`,
*   `preconditionReinvocations`, `serverErrorRetryCount`,
*   `deploymentMismatchRetryCount`) belong to runs below spec 9 or to one
*   chain of re-enqueues. The step fields (`stepId` and the rest) are never
*   on an orchestrator message.
*/
const SINGLE_ORCHESTRATOR_CONTINUATION_FIELDS = {
	runId: "carry",
	runContext: "carry",
	traceCarrier: "carry",
	waitContinuation: "carry",
	completeWaits: "carry",
	hookInput: "carry",
	runSpecVersion: "stamp",
	runInput: "drop",
	requestedAt: "drop",
	hookResumeTiming: "drop",
	recovery: "drop",
	invoke: "drop",
	requestId: "drop",
	input: "drop",
	replayDivergence: "drop",
	preconditionReinvocations: "drop",
	serverErrorRetryCount: "drop",
	deploymentMismatchRetryCount: "drop",
	stepId: "drop",
	stepName: "drop",
	stepAttempt: "drop",
	stepResent: "drop",
	stepCreatedEventId: "drop",
	stepCreatedAt: "drop",
	stepInput: "drop"
};
/**
* The payload a World sends when it continues a single-orchestrator run's
* orchestrator message on a new message instead of handing it off (as
* world-vercel does for a message close to its expiry), or `undefined` when
* `payload` is not an orchestrator message of a single-orchestrator run
* ({@link singleOrchestratorRunIdOf}), which a World hands off instead.
*
* Built from an explicit list of fields
* ({@link SINGLE_ORCHESTRATOR_CONTINUATION_FIELDS}), never by copying: the
* replaced message may be the run's start message, and a copy of its
* `runInput` on a message delivered for the first time would take the
* runtime's fresh-start path over a log that already holds the run's
* progress, and could run completed step bodies again.
*/
function singleOrchestratorContinuationPayload(payload) {
	if (singleOrchestratorRunIdOf(payload) === void 0) return void 0;
	const source = payload;
	const continuation = {};
	for (const [field, rule] of Object.entries(SINGLE_ORCHESTRATOR_CONTINUATION_FIELDS)) if (rule === "carry" && source[field] !== void 0) continuation[field] = source[field];
	continuation.runSpecVersion = messageRunSpecVersion(payload);
	return continuation;
}
// ../../node_modules/@workflow/world/dist/hooks.js
/**
* Minimal, immutable slice of a hook's owning run needed to resume it:
* enough for encryption-key resolution, serialization/compression capability
* selection, queue routing, and trace linking, without fetching the full run.
*
* Persisted on new hook records (workflow-server) and also returned inline by
* `getByToken`, so a resume can skip the separate `runs.get`. Deliberately
* excludes the run's mutable state (e.g. status), inputs/outputs, attributes,
* and any secret: only fields that are fixed at hook-creation time.
*/
const HookResumeContextSchema = compile(object({
	deploymentId: string(),
	workflowName: string(),
	runSpecVersion: number$1().optional(),
	workflowCoreVersion: string().optional(),
	nodeVersion: string().optional(),
	traceCarrier: TraceCarrierSchema.optional(),
	encryptionPublicKey: string().optional(),
	hookResumeInputVersion: number$1().optional()
}));
/**
* Backend-attested capabilities for lazy hook resume, computed FRESH on every
* by-token hook lookup and returned inline on {@link HookSchema.resumeCapabilities}.
*
* Response-only and transient: NEVER persisted on the hook entity and NEVER
* part of {@link HookResumeContextSchema}. Recomputing it per response is what
* makes a server rollback or kill switch take effect immediately: a rolled-back
* or kill-switched server stops emitting it, dropping new resumes to the
* sequential path with no stranded hooks. (Contrast with the per-run, persisted
* `hookResumeInputVersion`, which attests the *consumer* and is fixed at run
* creation.)
*/
const HookResumeCapabilitiesSchema = compile(object({ hookResumeDedupVersion: number$1() }));
/**
* Schema for workflow hooks.
*
* Note: metadata uses SerializedDataSchema to support both:
* - specVersion >= 2: Uint8Array (binary devalue format)
* - specVersion 1: any (legacy JSON format)
*/
/**
* Who a force-claimed hook took its token from. Written by the World in the
* same transaction that re-points the token, and returned on the
* `hook_created` response and on every later read of the hook.
*
* `workflowName`, `deploymentId` and `runSpecVersion` are the VICTIM run's:
* the claimer's runtime publishes the victim's wake from them (the victim's
* replay has to read the `hook_disposed{forceClaimedBy}` row the takeover
* left in its log). They are optional only because a World may not have them
* for a legacy victim; when absent the runtime skips the wake and the victim
* reads the row on its next invocation.
*/
const HookClaimedFromSchema = compile(object({
	runId: string(),
	hookId: string(),
	workflowName: string().optional(),
	deploymentId: string().optional(),
	runSpecVersion: number$1().optional()
}));
const HookSchema = compile(object({
	runId: string(),
	hookId: string(),
	token: string(),
	ownerId: string(),
	projectId: string(),
	environment: string(),
	metadata: SerializedDataSchema.optional(),
	createdAt: date(),
	specVersion: number$1().optional(),
	isWebhook: boolean().optional(),
	isSystem: boolean().optional(),
	tokenRetentionUntil: date().optional(),
	resumeContext: HookResumeContextSchema.optional(),
	resumeCapabilities: HookResumeCapabilitiesSchema.optional(),
	claimedFrom: HookClaimedFromSchema.optional()
}));
/**
* Whether the HTTP Worlds should send their requests over Node's core HTTP
* client instead of `fetch` + a custom undici dispatcher.
*
* Read lazily on every call rather than at module load, so a test or a single
* process can exercise both transports.
*
* An explicitly-supplied dispatcher (`createVercelWorld({ dispatcher })`) still
* wins over this flag: passing one is an instruction to use undici, so the
* request goes back through `fetch` with that dispatcher.
*/
function isNodeHttpEnabled(env = process.env) {
	return envFlag("WORKFLOW_NODE_HTTP", false, env);
}
// ../../node_modules/@workflow/world/dist/recovery.js
/**
* Re-enqueue all active (pending/running) workflow runs so they resume
* processing after a world restart. The workflow handler is idempotent
* (event-log replay), so duplicate enqueues are safe.
*
* Each message carries the run's spec version as `runSpecVersion`, which is
* what a World reads to serialize a single-orchestrator run's deliveries.
*
* A run goes back to the queue namespace it recorded when it was created
* (`executionContext.queueNamespace`, see `getRunQueueNamespace`), so a run
* started under another namespace, or by a queue consumer other than the
* Workflow SDK, reaches its own consumer rather than this process's. Runs that
* recorded none use `namespace`.
*
* @param runs - Storage runs interface for listing active runs
* @param enqueue - Queue's enqueue method
* @param label - Log prefix for identifying the world implementation (e.g. "world-local")
* With `queueLost`, each message also carries `recovery: true`: the World's
* queue did not survive the restart (world-local's is in memory), so the
* run's queued step messages and wait timers are gone, and a
* single-orchestrator delivery of the message sends them again. A World
* whose queue persists (world-postgres) leaves it unset: its queued messages
* still arrive.
*
* @param runs - Storage runs interface for listing active runs
* @param enqueue - Queue's enqueue method
* @param label - Log prefix for identifying the world implementation (e.g. "world-local")
* @param namespace - Optional queue namespace. Defaults to WORKFLOW_QUEUE_NAMESPACE.
* @param options.queueLost - Whether the World's queue lost its messages.
*/
async function reenqueueActiveRuns(runs, enqueue, label, namespace, options = {}) {
	const defaultNamespace = resolveQueueNamespace(namespace);
	getQueueTopicPrefix("workflow", defaultNamespace);
	let reenqueued = 0;
	let cursor;
	let hasMore = true;
	while (hasMore) {
		const page = await runs.list({
			status: ["pending", "running"],
			resolveData: "none",
			pagination: { cursor }
		});
		for (const run of page.data) try {
			await enqueue(`${getQueueTopicPrefix("workflow", getRunQueueNamespace(run.executionContext) ?? defaultNamespace)}${run.workflowName}`, {
				runId: run.runId,
				...typeof run.specVersion === "number" && { runSpecVersion: run.specVersion },
				...options.queueLost === true && { recovery: true }
			});
			reenqueued++;
		} catch (err) {
			console.warn(`[${label}] Failed to re-enqueue run ${run.runId}: ${err}`);
		}
		hasMore = page.hasMore;
		cursor = page.cursor ?? void 0;
	}
	if (reenqueued > 0 && isDebugEnabled()) console.debug(`[${label}] Re-enqueued ${reenqueued} active run(s) on startup`);
}
/**
* The `DEBUG` gate, inlined. This is `isWorkflowDebugEnabled()` from
* `@workflow/utils`, hand-rolled for the same reason `env-config.ts` hand-rolls
* `globalSingleton()`: this package deliberately carries no workspace
* dependencies, and the two are equivalent.
*/
function isDebugEnabled() {
	const debug = typeof process !== "undefined" ? process.env.DEBUG : void 0;
	if (typeof debug !== "string") return false;
	return debug.includes("workflow:") || debug === "*";
}
// ../../node_modules/@workflow/world/dist/shared.js
const zodJsonSchema = lazy(() => {
	return union([
		string(),
		number$1(),
		boolean(),
		_null(),
		array(zodJsonSchema),
		record(string(), zodJsonSchema)
	]);
});
const PageInfoSchema = compile(object({
	currentLookbackDays: number$1(),
	maxLookbackDays: number$1(),
	currentWindowStart: date(),
	maxWindowStart: date(),
	upgradeAvailable: boolean()
}));
const paginatedResponseSchemas = /* @__PURE__ */ new WeakMap();
function compilePaginatedResponse(dataSchema) {
	return compile(object({
		data: array(dataSchema),
		cursor: string().nullable(),
		hasMore: boolean(),
		pageInfo: PageInfoSchema.optional()
	}));
}
const PaginatedResponseSchema = (dataSchema) => {
	const cached = paginatedResponseSchemas.get(dataSchema);
	if (cached) return cached;
	const schema = compilePaginatedResponse(dataSchema);
	paginatedResponseSchemas.set(dataSchema, schema);
	return schema;
};
/**
* The {@link ResolveData} an {@link EventsResolveData} asks for on everything
* other than an event-log page's step inputs: `'skip-step-inputs'` is `'all'`.
*/
function entityResolveData(resolveData) {
	return resolveData === "skip-step-inputs" ? "all" : resolveData;
}
/**
* A standard error schema shape for propogating errors from runs and steps
*/
const StructuredErrorSchema = compile(object({
	message: string(),
	stack: string().optional(),
	code: string().optional()
}));
/**
* Leading zeros a slot body must carry.
*
* This is the discriminator against a ULID: a ULID's first 10 characters
* encode milliseconds since the epoch, and `ulid()` never mints a zero
* timestamp. Requiring the same 10 characters to be `0` therefore separates
* the two schemes with no ambiguity, and caps a slot at 10^16 - 1, far above
* any run's event count, and reduced further below to stay in safe-integer
* range.
*/
const SLOT_LEADING_ZEROS = 10;
/**
* Whether a 26-character event id *body* is a slot rather than a ULID.
*
* Takes the body, not the prefixed id, because the same test applies to event
* ids however they are spelled (`evnt_`, the legacy `wevt_`, or bare).
*/
function isSlotBody(body) {
	if (body.length !== 26) return false;
	for (let i = 0; i < SLOT_LEADING_ZEROS; i++) if (body[i] !== "0") return false;
	for (let i = SLOT_LEADING_ZEROS; i < 26; i++) {
		const code = body.charCodeAt(i);
		if (code < 48 || code > 57) return false;
	}
	return true;
}
/** Strips a `<prefix>_` from an event id, if present. */
function stripEventIdPrefix(eventId) {
	const underscore = eventId.indexOf("_");
	return underscore === -1 ? eventId : eventId.slice(underscore + 1);
}
/** Whether a (possibly prefixed) event id is slot-numbered. */
function isSlotEventId(eventId) {
	return isSlotBody(stripEventIdPrefix(eventId));
}
/**
* Formats a slot as a prefixed event id.
*
* @throws if the slot is outside the representable range: a caller that
* overflows must fail loudly rather than mint an id that sorts wrong.
*/
function slotToEventId(slot) {
	if (!Number.isSafeInteger(slot) || slot < 1) throw new RangeError(`Invalid event slot: ${slot}`);
	return `evnt_${String(slot).padStart(26, "0")}`;
}
/**
* Reads the slot out of a (possibly prefixed) event id, or null when the id is
* not slot-numbered.
*/
function eventIdToSlot(eventId) {
	const body = stripEventIdPrefix(eventId);
	if (!isSlotBody(body)) return null;
	const slot = Number(body);
	return Number.isSafeInteger(slot) && slot >= 1 ? slot : null;
}
/**
* Reads the slot out of an event id, for a caller that has no answer without
* one.
*
* Separate from {@link eventIdToSlot} because the two failures are different
* problems. A caller that can act on either scheme asks the question and takes
* `null` as an answer; a caller whose whole computation is positional (a
* precondition snapshot, a density audit) has no correct behavior to fall back
* on, and silently skipping the id would make it report a position it never
* verified. Throwing names the id instead.
*
* @throws if the id is not slot-numbered, i.e. the World minting it does not
* allocate slots.
*/
function requireEventSlot(eventId) {
	const slot = eventIdToSlot(eventId);
	if (slot === null) throw new Error(`Event id is not slot-numbered: ${eventId}. This World allocates event positions the runtime cannot read.`);
	return slot;
}
// ../../node_modules/@workflow/world/dist/snapshots.js
/**
* VM snapshot storage types and helpers backing
* `Storage.experimental_snapshots`.
*
* @experimental Everything exported from this module may change without a
* major version bump. Worlds are not required to implement snapshot
* storage.
*/
/** @experimental See `Storage.experimental_snapshots`. */
const SnapshotMetadataSchema = object({
	/**
	* Pagination cursor for events.list() — the snapshot was taken at
	* this point in the event log. On restore, only events AFTER this
	* cursor need to be fetched.
	*/
	eventsCursor: string().nullable(),
	/** Timestamp when the snapshot was created */
	createdAt: date(),
	/**
	* Number of events the run had processed when the snapshot was taken.
	* Restores see only the delta after `eventsCursor`, so guards that need
	* the TOTAL log size (the server-supplied max-events ceiling) add this
	* to the delta. Optional for snapshots written before the field existed
	* (treated as 0 — the ceiling degrades to delta-only for those, exactly
	* the pre-field behavior).
	*/
	eventCount: number$1().int().nonnegative().optional(),
	/**
	* Number of draws the run's seeded PRNG had consumed when the snapshot
	* was taken. On restore the runtime re-seeds from the run's BASE seed
	* and fast-forwards this many draws, so correlation-id generation
	* continues at the exact position full replay would have reached —
	* keeping ids identical across snapshot generations AND identical to a
	* no-snapshot run (which is what makes concurrent invocations restored
	* from different snapshots of the same run still collide on the world's
	* per-(runId, correlationId) dedup).
	*/
	rngDraws: number$1().int().nonnegative().optional(),
	/**
	* Snapshot-portable token of the engine's host-serde capture root: the
	* container of pristine intrinsics/samples/symbols captured before any
	* user code ran, whose box lives inside the snapshot's memory image. A
	* restore re-adopts it by this token so serde initialization executes
	* no guest code after user code has run. Required to restore (format
	* version >= 2); snapshots without it are treated as a miss.
	*/
	serdeRootPtr: number$1().int().optional(),
	/**
	* The monotonic correlation-id ULID factory's last output when the
	* snapshot was taken (undefined if the run had drawn none). The
	* factory's state lives host-side and does not survive into the memory
	* image; on restore the runtime continues the sequence from this value
	* (same-timestamp base32 increment), so a restored invocation emits
	* the exact ids a full replay would — keeping concurrent invocations
	* of the same run dedupable via per-(runId, correlationId) uniqueness.
	*/
	lastUlid: string().optional(),
	/**
	* Exact engine build (quickjs-wasi package version) that captured the
	* heap image. The image's own QJSS header is identical across builds,
	* so restoring under a different build would pass deserialization and
	* execute as undefined behavior in the interpreter — a real hazard
	* during a rolling deploy that bumps quickjs-wasi, when live snapshots
	* from the old build meet instances running the new one. Readers MUST
	* treat a mismatch (or absence) as a clean miss.
	*/
	engineVersion: string().optional(),
	/**
	* The deterministic replay clock's high-water mark (ms since epoch) at
	* capture. The clock lives host-side; without this a restored VM's
	* `Date.now()` regresses to the run-creation time until the first
	* delta event advances it, so restores initialize the clock to
	* `max(derived, clockMs)`.
	*/
	clockMs: number$1().optional(),
	/**
	* Snapshot format tag. A reader that doesn't recognize the version
	* treats the snapshot as a clean miss (full replay) instead of handing
	* an incompatible heap to the WASM engine.
	*/
	formatVersion: number$1().int().optional()
});
const ENVELOPE_MAGIC = [
	87,
	83,
	78,
	80
];
const ENVELOPE_VERSION = 1;
const ENVELOPE_HEADER_LEN = 9;
/**
* Encode a snapshot's metadata and bytes into one atomic blob.
*
* @experimental See `Storage.experimental_snapshots`.
*/
function encodeSnapshotEnvelope(metadata, data) {
	const metaBytes = new TextEncoder().encode(JSON.stringify(metadata));
	const out = new Uint8Array(ENVELOPE_HEADER_LEN + metaBytes.length + data.length);
	out.set(ENVELOPE_MAGIC, 0);
	out[4] = ENVELOPE_VERSION;
	new DataView(out.buffer).setUint32(5, metaBytes.length, true);
	out.set(metaBytes, ENVELOPE_HEADER_LEN);
	out.set(data, ENVELOPE_HEADER_LEN + metaBytes.length);
	return out;
}
/**
* Decode a snapshot envelope. Returns null for anything that is not a
* well-formed, schema-valid envelope (wrong magic, unknown version,
* truncated, invalid JSON, schema violation) — the caller treats that as
* a clean miss (full replay) rather than restoring from fabricated or
* torn state. Never invents metadata.
*
* @experimental See `Storage.experimental_snapshots`.
*/
function decodeSnapshotEnvelope(bytes) {
	if (bytes.length < ENVELOPE_HEADER_LEN) return null;
	for (let i = 0; i < ENVELOPE_MAGIC.length; i++) if (bytes[i] !== ENVELOPE_MAGIC[i]) return null;
	if (bytes[4] !== ENVELOPE_VERSION) return null;
	const metaLen = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(5, true);
	if (ENVELOPE_HEADER_LEN + metaLen > bytes.length) return null;
	try {
		const metaJson = new TextDecoder().decode(bytes.subarray(ENVELOPE_HEADER_LEN, ENVELOPE_HEADER_LEN + metaLen));
		return {
			metadata: SnapshotMetadataSchema.passthrough().parse(JSON.parse(metaJson)),
			data: bytes.subarray(ENVELOPE_HEADER_LEN + metaLen)
		};
	} catch {
		return null;
	}
}
// ../../node_modules/ulid/dist/node/index.js
const ENCODING = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ENCODING_LEN = 32;
const RANDOM_LEN = 16;
var ULIDErrorCode;
(function(ULIDErrorCode) {
	ULIDErrorCode["Base32IncorrectEncoding"] = "B32_ENC_INVALID";
	ULIDErrorCode["DecodeTimeInvalidCharacter"] = "DEC_TIME_CHAR";
	ULIDErrorCode["DecodeTimeValueMalformed"] = "DEC_TIME_MALFORMED";
	ULIDErrorCode["EncodeTimeNegative"] = "ENC_TIME_NEG";
	ULIDErrorCode["EncodeTimeSizeExceeded"] = "ENC_TIME_SIZE_EXCEED";
	ULIDErrorCode["EncodeTimeValueMalformed"] = "ENC_TIME_MALFORMED";
	ULIDErrorCode["PRNGDetectFailure"] = "PRNG_DETECT";
	ULIDErrorCode["ULIDInvalid"] = "ULID_INVALID";
	ULIDErrorCode["Unexpected"] = "UNEXPECTED";
	ULIDErrorCode["UUIDInvalid"] = "UUID_INVALID";
})(ULIDErrorCode || (ULIDErrorCode = {}));
var ULIDError = class extends Error {
	constructor(errorCode, message) {
		super(`${message} (${errorCode})`);
		this.name = "ULIDError";
		this.code = errorCode;
	}
};
function randomChar(prng) {
	const randomPosition = Math.floor(prng() * ENCODING_LEN) % ENCODING_LEN;
	return ENCODING.charAt(randomPosition);
}
function replaceCharAt(str, index, char) {
	if (index > str.length - 1) return str;
	return str.substr(0, index) + char + str.substr(index + 1);
}
function incrementBase32(str) {
	let done = void 0, index = str.length, char, charIndex, output = str;
	const maxCharIndex = 31;
	while (!done && index-- >= 0) {
		char = output[index];
		charIndex = ENCODING.indexOf(char);
		if (charIndex === -1) throw new ULIDError(ULIDErrorCode.Base32IncorrectEncoding, "Incorrectly encoded string");
		if (charIndex === maxCharIndex) {
			output = replaceCharAt(output, index, ENCODING[0]);
			continue;
		}
		done = replaceCharAt(output, index, ENCODING[charIndex + 1]);
	}
	if (typeof done === "string") return done;
	throw new ULIDError(ULIDErrorCode.Base32IncorrectEncoding, "Failed incrementing string");
}
/**
* Decode time from a ULID
* @param id The ULID
* @returns The decoded timestamp
*/
function decodeTime(id) {
	if (id.length !== 26) throw new ULIDError(ULIDErrorCode.DecodeTimeValueMalformed, "Malformed ULID");
	const time = id.substr(0, 10).toUpperCase().split("").reverse().reduce((carry, char, index) => {
		const encodingIndex = ENCODING.indexOf(char);
		if (encodingIndex === -1) throw new ULIDError(ULIDErrorCode.DecodeTimeInvalidCharacter, `Time decode error: Invalid character: ${char}`);
		return carry += encodingIndex * Math.pow(ENCODING_LEN, index);
	}, 0);
	if (time > 0xffffffffffff) throw new ULIDError(ULIDErrorCode.DecodeTimeValueMalformed, `Malformed ULID: timestamp too large: ${time}`);
	return time;
}
/**
* Detect the best PRNG (pseudo-random number generator)
* @param root The root to check from (global/window)
* @returns The PRNG function
*/
function detectPRNG(root) {
	const rootLookup = detectRoot();
	const globalCrypto = rootLookup && (rootLookup.crypto || rootLookup.msCrypto) || (typeof crypto !== "undefined" ? crypto : null);
	if (typeof globalCrypto?.getRandomValues === "function") return () => {
		const buffer = /* @__PURE__ */ new Uint8Array(1);
		globalCrypto.getRandomValues(buffer);
		return buffer[0] / 256;
	};
	else if (typeof globalCrypto?.randomBytes === "function") return () => globalCrypto.randomBytes(1).readUInt8() / 256;
	else if (crypto?.randomBytes) return () => crypto.randomBytes(1).readUInt8() / 256;
	throw new ULIDError(ULIDErrorCode.PRNGDetectFailure, "Failed to find a reliable PRNG");
}
function detectRoot() {
	if (inWebWorker()) return self;
	if (typeof window !== "undefined") return window;
	if (typeof global !== "undefined") return global;
	if (typeof globalThis !== "undefined") return globalThis;
	return null;
}
function encodeRandom(len, prng) {
	let str = "";
	for (; len > 0; len--) str = randomChar(prng) + str;
	return str;
}
/**
* Encode the time portion of a ULID
* @param now The current timestamp
* @param len Length to generate
* @returns The encoded time
*/
function encodeTime(now, len = 10) {
	if (isNaN(now)) throw new ULIDError(ULIDErrorCode.EncodeTimeValueMalformed, `Time must be a number: ${now}`);
	else if (now > 0xffffffffffff) throw new ULIDError(ULIDErrorCode.EncodeTimeSizeExceeded, `Cannot encode a time larger than 281474976710655: ${now}`);
	else if (now < 0) throw new ULIDError(ULIDErrorCode.EncodeTimeNegative, `Time must be positive: ${now}`);
	else if (Number.isInteger(now) === false) throw new ULIDError(ULIDErrorCode.EncodeTimeValueMalformed, `Time must be an integer: ${now}`);
	let mod, str = "";
	for (let currentLen = len; currentLen > 0; currentLen--) {
		mod = now % ENCODING_LEN;
		str = ENCODING.charAt(mod) + str;
		now = (now - mod) / ENCODING_LEN;
	}
	return str;
}
function inWebWorker() {
	return typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope;
}
/**
* Create a ULID factory to generate monotonically-increasing
*  ULIDs
* @param prng The PRNG to use
* @returns A ulid factory
* @example
*  const ulid = monotonicFactory();
*  ulid(); // "01HNZXD07M5CEN5XA66EMZSRZW"
*/
function monotonicFactory(prng) {
	const currentPRNG = prng || detectPRNG();
	let lastTime = 0, lastRandom;
	return function _ulid(seedTime) {
		const seed = !seedTime || isNaN(seedTime) ? Date.now() : seedTime;
		if (seed <= lastTime) {
			const incrementedRandom = lastRandom = incrementBase32(lastRandom);
			return encodeTime(lastTime, 10) + incrementedRandom;
		}
		lastTime = seed;
		const newRandom = lastRandom = encodeRandom(RANDOM_LEN, currentPRNG);
		return encodeTime(seed, 10) + newRandom;
	};
}
/**
* Generate a ULID
* @param seedTime Optional time seed
* @param prng Optional PRNG function
* @returns A ULID string
* @example
*  ulid(); // "01HNZXD07M5CEN5XA66EMZSRZW"
*/
function ulid(seedTime, prng) {
	const currentPRNG = prng || detectPRNG();
	return encodeTime(!seedTime || isNaN(seedTime) ? Date.now() : seedTime, 10) + encodeRandom(RANDOM_LEN, currentPRNG);
}
// ../../node_modules/@workflow/world/dist/ulid.js
const UlidSchema = compile(string().ulid());
/**
* A workflow run ID: the `wrun_` prefix followed by a 26-char ULID (minted
* client-side in core's `start()`). Validates the exact shape (prefix plus a
* well-formed ULID) rather than a loose length bound, so callers can't smuggle
* arbitrary strings through APIs that persist a run ID verbatim.
*/
const workflowRunIdSchema = compile(templateLiteral(["wrun_", ulid$1()]));
/**
* Extracts a Date from a ULID string, or null if the string is not a valid ULID.
*
* A slot-numbered event id is syntactically a valid ULID (26 zero-padded
* decimal digits are all Crockford characters) whose timestamp component is
* zero, so decoding one would silently yield the Unix epoch. Slots carry no
* time at all, so this returns null for them and callers fall back to a real
* `createdAt`. See `slot-identity.ts`.
*/
function ulidToDate(maybeUlid) {
	if (isSlotBody(maybeUlid)) return null;
	const ulid = UlidSchema.safeParse(maybeUlid);
	if (!ulid.success) return null;
	return new Date(decodeTime(ulid.data));
}
/**
* Validates that a prefixed ULID's embedded timestamp is within acceptable thresholds
* of the current server time. Uses asymmetric thresholds: 24h in the past (to support
* resilient start with queue delays) and 5min in the future (to prevent abuse while
* tolerating clock skew).
*
* @param prefixedUlid - The prefixed ULID to validate (e.g., "wrun_01ARYZ...")
* @param prefix - The prefix to strip (e.g., "wrun_")
* @param pastThresholdMs - Maximum allowed age in the past (default: 24 hours)
* @param futureThresholdMs - Maximum allowed distance in the future (default: 5 minutes)
* @returns null if valid, or an error message string if invalid
*/
function validateUlidTimestamp(prefixedUlid, prefix, pastThresholdMs = 864e5, futureThresholdMs = 3e5) {
	const ulidTimestamp = ulidToDate(prefixedUlid.startsWith(prefix) ? prefixedUlid.slice(prefix.length) : prefixedUlid);
	if (!ulidTimestamp) return `Invalid runId: "${prefixedUlid}" is not a valid ULID`;
	const diffMs = (/* @__PURE__ */ new Date()).getTime() - ulidTimestamp.getTime();
	if (diffMs > 0 && diffMs <= pastThresholdMs) return null;
	if (diffMs <= 0 && -diffMs <= futureThresholdMs) return null;
	return `Invalid runId timestamp: embedded timestamp is ${Math.round(Math.abs(diffMs) / 1e3)}s in the ${diffMs > 0 ? "past" : "future"} (threshold: ${Math.round((diffMs > 0 ? pastThresholdMs : futureThresholdMs) / 1e3)}s)`;
}
export { AnalyticsAttributeKeySchema, AnalyticsEventSchema, AnalyticsHookSchema, AnalyticsRunSchema, AnalyticsStepSchema, AnalyticsWaitSchema, AttributeChangeSchema, AttributeChangesSchema, AttributeKeySchema, AttributeValidationError, AttributeValueSchema, BaseEventSchema, BulkCancelWorkflowRunResultSchema, BulkCancelWorkflowRunsRequestSchema, BulkCancelWorkflowRunsResultSchema, CHILD_ENTITY_CREATION_EVENT_TYPES, EventSchema, EventTypeSchema, HOOK_EVENTS_REQUIRING_EXISTENCE, HOOK_LIFECYCLE_EVENT_TYPES, HealthCheckPayloadSchema, HookClaimedFromSchema, HookCreatedEventSchema, HookResumeCapabilitiesSchema, HookSchema, LegacySerializedDataSchemaV1, MessageId, PaginatedResponseSchema, QueuePayloadSchema, QueuePrefix, RunInputSchema, SINGLE_ORCHESTRATOR_CONTINUATION_FIELDS, START_HOOK_WIRE_CODES, STEP_EVENT_TYPES, SerializedDataSchema, SnapshotMetadataSchema, StartHookSchema, StepSchema, StepStatusSchema, StructuredErrorSchema, TERMINAL_EVENT_CLASSES, TERMINAL_RUN_EVENT_TYPES, TERMINAL_STEP_STATUSES, TERMINAL_WORKFLOW_RUN_STATUSES, TerminalRunEventTypeSchema, TerminalStepStatusSchema, TerminalWorkflowRunStatusSchema, ValidQueueName, WaitSchema, WaitStatusSchema, WorkflowInvokePayloadSchema, WorkflowRunBaseSchema, WorkflowRunSchema, WorkflowRunStatusSchema, WorldCapabilitiesSchema, applyAttributeChanges, classifyEntityEvent, decodeSnapshotEnvelope, decodeTime, encodeSnapshotEnvelope, entityEventClass, entityResolveData, envFlag, envNumber, eventIdToSlot, getEventDataPayloadField, getEventDataRefFields, getMaxEventsForRun, getMaxEventsPerRun, getQueueTopicPrefix, getRunQueueNamespace, isChildEntityCreationEvent, isChildEntityCreationEventType, isEventLimitExemptRun, isHookEventRequiringExistence, isHookLifecycleEventType, isIntermediateWaitHop, isLegacySpecVersion, isNodeHttpEnabled, isSealedNoopEvent, isSingleOrchestratorMessage, isSlotBody, isSlotEventId, isStartHookId, isStepEventType, isTerminalRunEventType, isTerminalStepStatus, isTerminalWorkflowRunStatus, messageRunSpecVersion, mintedSpecVersion, monotonicFactory, orchestratorRunIdOf, parseQueueName, parseQueueRoute, parseWorldCapabilities, readRunRetention, reenqueueActiveRuns, requireEventSlot, requiresNewerWorld, resolveQueueNamespace, singleOrchestratorContinuationPayload, singleOrchestratorRunIdOf, slotToEventId, startHookId, stripEventDataRefs, ulid, ulidToDate, validateAttributeChanges, validateAttributeEventDataSize, validateUlidTimestamp, workflowRunIdSchema };
