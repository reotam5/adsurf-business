import { createRequire as __wkfCreateRequire } from "node:module";
if (typeof require === "undefined") globalThis.require = __wkfCreateRequire(import.meta.url);
import { __commonJSMin } from "../../_runtime.mjs";
import { require_ajv, require_code, require_code$1, require_codegen, require_compile, require_core, require_names, require_ref as require_ref$1, require_ref_error, require_scope, require_types as require_types$1, require_util, require_validate, require_validation_error } from "../@ai-sdk/workflow+[...].mjs";
// ../../node_modules/ajv/dist/vocabularies/jtd/metadata.js
var require_metadata = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.checkMetadata = void 0;
	const util_1 = require_util();
	const def = {
		keyword: "metadata",
		schemaType: "object",
		code(cxt) {
			checkMetadata(cxt);
			const { gen, schema, it } = cxt;
			if ((0, util_1.alwaysValidSchema)(it, schema)) return;
			const valid = gen.name("valid");
			cxt.subschema({
				keyword: "metadata",
				jtdMetadata: true
			}, valid);
			cxt.ok(valid);
		}
	};
	function checkMetadata({ it, keyword }, metadata) {
		if (it.jtdMetadata !== metadata) throw new Error(`JTD: "${keyword}" cannot be used in this schema location`);
	}
	exports.checkMetadata = checkMetadata;
	exports.default = def;
}));
// ../../node_modules/ajv/dist/vocabularies/jtd/ref.js
var require_ref = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.hasRef = void 0;
	const compile_1 = require_compile();
	const codegen_1 = require_codegen();
	const ref_error_1 = require_ref_error();
	const names_1 = require_names();
	const ref_1 = require_ref$1();
	const metadata_1 = require_metadata();
	const def = {
		keyword: "ref",
		schemaType: "string",
		code(cxt) {
			(0, metadata_1.checkMetadata)(cxt);
			const { gen, data, schema: ref, parentSchema, it } = cxt;
			const { schemaEnv: { root } } = it;
			const valid = gen.name("valid");
			if (parentSchema.nullable) {
				gen.var(valid, (0, codegen_1._)`${data} === null`);
				gen.if((0, codegen_1.not)(valid), validateJtdRef);
			} else {
				gen.var(valid, false);
				validateJtdRef();
			}
			cxt.ok(valid);
			function validateJtdRef() {
				var _a;
				const refSchema = (_a = root.schema.definitions) === null || _a === void 0 ? void 0 : _a[ref];
				if (!refSchema) throw new ref_error_1.default(it.opts.uriResolver, "", ref, `No definition ${ref}`);
				if (hasRef(refSchema) || !it.opts.inlineRefs) callValidate(refSchema);
				else inlineRefSchema(refSchema);
			}
			function callValidate(schema) {
				const sch = compile_1.compileSchema.call(it.self, new compile_1.SchemaEnv({
					schema,
					root,
					schemaPath: `/definitions/${ref}`
				}));
				const v = (0, ref_1.getValidate)(cxt, sch);
				const errsCount = gen.const("_errs", names_1.default.errors);
				(0, ref_1.callRef)(cxt, v, sch, sch.$async);
				gen.assign(valid, (0, codegen_1._)`${errsCount} === ${names_1.default.errors}`);
			}
			function inlineRefSchema(schema) {
				const schName = gen.scopeValue("schema", it.opts.code.source === true ? {
					ref: schema,
					code: (0, codegen_1.stringify)(schema)
				} : { ref: schema });
				cxt.subschema({
					schema,
					dataTypes: [],
					schemaPath: codegen_1.nil,
					topSchemaRef: schName,
					errSchemaPath: `/definitions/${ref}`
				}, valid);
			}
		}
	};
	function hasRef(schema) {
		for (const key in schema) {
			let sch;
			if (key === "ref" || typeof (sch = schema[key]) == "object" && hasRef(sch)) return true;
		}
		return false;
	}
	exports.hasRef = hasRef;
	exports.default = def;
}));
// ../../node_modules/ajv/dist/runtime/timestamp.js
var require_timestamp = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	const DT_SEPARATOR = /t|\s/i;
	const DATE = /^(\d\d\d\d)-(\d\d)-(\d\d)$/;
	const TIME = /^(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:z|([+-]\d\d)(?::?(\d\d))?)$/i;
	const DAYS = [
		0,
		31,
		28,
		31,
		30,
		31,
		30,
		31,
		31,
		30,
		31,
		30,
		31
	];
	function validTimestamp(str, allowDate) {
		const dt = str.split(DT_SEPARATOR);
		return dt.length === 2 && validDate(dt[0]) && validTime(dt[1]) || allowDate && dt.length === 1 && validDate(dt[0]);
	}
	exports.default = validTimestamp;
	function validDate(str) {
		const matches = DATE.exec(str);
		if (!matches) return false;
		const y = +matches[1];
		const m = +matches[2];
		const d = +matches[3];
		return m >= 1 && m <= 12 && d >= 1 && (d <= DAYS[m] || m === 2 && d === 29 && (y % 100 === 0 ? y % 400 === 0 : y % 4 === 0));
	}
	function validTime(str) {
		const matches = TIME.exec(str);
		if (!matches) return false;
		const hr = +matches[1];
		const min = +matches[2];
		const sec = +matches[3];
		const tzH = +(matches[4] || 0);
		const tzM = +(matches[5] || 0);
		return hr <= 23 && min <= 59 && sec <= 59 || hr - tzH === 23 && min - tzM === 59 && sec === 60;
	}
	validTimestamp.code = "require(\"ajv/dist/runtime/timestamp\").default";
}));
// ../../node_modules/ajv/dist/vocabularies/jtd/error.js
var require_error = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.typeErrorParams = exports.typeErrorMessage = exports.typeError = void 0;
	const codegen_1 = require_codegen();
	function typeError(t) {
		return {
			message: (cxt) => typeErrorMessage(cxt, t),
			params: (cxt) => typeErrorParams(cxt, t)
		};
	}
	exports.typeError = typeError;
	function typeErrorMessage({ parentSchema }, t) {
		return (parentSchema === null || parentSchema === void 0 ? void 0 : parentSchema.nullable) ? `must be ${t} or null` : `must be ${t}`;
	}
	exports.typeErrorMessage = typeErrorMessage;
	function typeErrorParams({ parentSchema }, t) {
		return (0, codegen_1._)`{type: ${t}, nullable: ${!!(parentSchema === null || parentSchema === void 0 ? void 0 : parentSchema.nullable)}}`;
	}
	exports.typeErrorParams = typeErrorParams;
}));
// ../../node_modules/ajv/dist/vocabularies/jtd/type.js
var require_type = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.intRange = void 0;
	const codegen_1 = require_codegen();
	const timestamp_1 = require_timestamp();
	const util_1 = require_util();
	const metadata_1 = require_metadata();
	const error_1 = require_error();
	exports.intRange = {
		int8: [
			-128,
			127,
			3
		],
		uint8: [
			0,
			255,
			3
		],
		int16: [
			-32768,
			32767,
			5
		],
		uint16: [
			0,
			65535,
			5
		],
		int32: [
			-2147483648,
			2147483647,
			10
		],
		uint32: [
			0,
			4294967295,
			10
		]
	};
	const error = {
		message: (cxt) => (0, error_1.typeErrorMessage)(cxt, cxt.schema),
		params: (cxt) => (0, error_1.typeErrorParams)(cxt, cxt.schema)
	};
	function timestampCode(cxt) {
		const { gen, data, it } = cxt;
		const { timestamp, allowDate } = it.opts;
		if (timestamp === "date") return (0, codegen_1._)`${data} instanceof Date `;
		const vts = (0, util_1.useFunc)(gen, timestamp_1.default);
		const allowDateArg = allowDate ? (0, codegen_1._)`, true` : codegen_1.nil;
		const validString = (0, codegen_1._)`typeof ${data} == "string" && ${vts}(${data}${allowDateArg})`;
		return timestamp === "string" ? validString : (0, codegen_1.or)((0, codegen_1._)`${data} instanceof Date`, validString);
	}
	exports.default = {
		keyword: "type",
		schemaType: "string",
		error,
		code(cxt) {
			(0, metadata_1.checkMetadata)(cxt);
			const { data, schema, parentSchema, it } = cxt;
			let cond;
			switch (schema) {
				case "boolean":
				case "string":
					cond = (0, codegen_1._)`typeof ${data} == ${schema}`;
					break;
				case "timestamp":
					cond = timestampCode(cxt);
					break;
				case "float32":
				case "float64":
					cond = (0, codegen_1._)`typeof ${data} == "number"`;
					break;
				default: {
					const sch = schema;
					cond = (0, codegen_1._)`typeof ${data} == "number" && isFinite(${data}) && !(${data} % 1)`;
					if (!it.opts.int32range && (sch === "int32" || sch === "uint32")) {
						if (sch === "uint32") cond = (0, codegen_1._)`${cond} && ${data} >= 0`;
					} else {
						const [min, max] = exports.intRange[sch];
						cond = (0, codegen_1._)`${cond} && ${data} >= ${min} && ${data} <= ${max}`;
					}
				}
			}
			cxt.pass(parentSchema.nullable ? (0, codegen_1.or)((0, codegen_1._)`${data} === null`, cond) : cond);
		}
	};
}));
// ../../node_modules/ajv/dist/vocabularies/jtd/nullable.js
var require_nullable = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.checkNullableObject = exports.checkNullable = void 0;
	const codegen_1 = require_codegen();
	function checkNullable({ gen, data, parentSchema }, cond = codegen_1.nil) {
		const valid = gen.name("valid");
		if (parentSchema.nullable) {
			gen.let(valid, (0, codegen_1._)`${data} === null`);
			cond = (0, codegen_1.not)(valid);
		} else gen.let(valid, false);
		return [valid, cond];
	}
	exports.checkNullable = checkNullable;
	function checkNullableObject(cxt, cond) {
		const [valid, cond_] = checkNullable(cxt, cond);
		return [valid, (0, codegen_1._)`${cond_} && typeof ${cxt.data} == "object" && !Array.isArray(${cxt.data})`];
	}
	exports.checkNullableObject = checkNullableObject;
}));
// ../../node_modules/ajv/dist/vocabularies/jtd/enum.js
var require_enum = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	const codegen_1 = require_codegen();
	const metadata_1 = require_metadata();
	const nullable_1 = require_nullable();
	exports.default = {
		keyword: "enum",
		schemaType: "array",
		error: {
			message: "must be equal to one of the allowed values",
			params: ({ schemaCode }) => (0, codegen_1._)`{allowedValues: ${schemaCode}}`
		},
		code(cxt) {
			(0, metadata_1.checkMetadata)(cxt);
			const { gen, data, schema, schemaValue, parentSchema, it } = cxt;
			if (schema.length === 0) throw new Error("enum must have non-empty array");
			if (schema.length !== new Set(schema).size) throw new Error("enum items must be unique");
			let valid;
			const isString = (0, codegen_1._)`typeof ${data} == "string"`;
			if (schema.length >= it.opts.loopEnum) {
				let cond;
				[valid, cond] = (0, nullable_1.checkNullable)(cxt, isString);
				gen.if(cond, loopEnum);
			} else {
				/* istanbul ignore if */
				if (!Array.isArray(schema)) throw new Error("ajv implementation error");
				valid = (0, codegen_1.and)(isString, (0, codegen_1.or)(...schema.map((value) => (0, codegen_1._)`${data} === ${value}`)));
				if (parentSchema.nullable) valid = (0, codegen_1.or)((0, codegen_1._)`${data} === null`, valid);
			}
			cxt.pass(valid);
			function loopEnum() {
				gen.forOf("v", schemaValue, (v) => gen.if((0, codegen_1._)`${valid} = ${data} === ${v}`, () => gen.break()));
			}
		}
	};
}));
// ../../node_modules/ajv/dist/vocabularies/jtd/elements.js
var require_elements = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	const util_1 = require_util();
	const code_1 = require_code();
	const codegen_1 = require_codegen();
	const metadata_1 = require_metadata();
	const nullable_1 = require_nullable();
	exports.default = {
		keyword: "elements",
		schemaType: "object",
		error: (0, require_error().typeError)("array"),
		code(cxt) {
			(0, metadata_1.checkMetadata)(cxt);
			const { gen, data, schema, it } = cxt;
			if ((0, util_1.alwaysValidSchema)(it, schema)) return;
			const [valid] = (0, nullable_1.checkNullable)(cxt);
			gen.if((0, codegen_1.not)(valid), () => gen.if((0, codegen_1._)`Array.isArray(${data})`, () => gen.assign(valid, (0, code_1.validateArray)(cxt)), () => cxt.error()));
			cxt.ok(valid);
		}
	};
}));
// ../../node_modules/ajv/dist/vocabularies/jtd/properties.js
var require_properties = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.validateProperties = exports.error = void 0;
	const code_1 = require_code();
	const util_1 = require_util();
	const codegen_1 = require_codegen();
	const metadata_1 = require_metadata();
	const nullable_1 = require_nullable();
	const error_1 = require_error();
	var PropError;
	(function(PropError) {
		PropError["Additional"] = "additional";
		PropError["Missing"] = "missing";
	})(PropError || (PropError = {}));
	exports.error = {
		message: (cxt) => {
			const { params } = cxt;
			return params.propError ? params.propError === PropError.Additional ? "must NOT have additional properties" : `must have property '${params.missingProperty}'` : (0, error_1.typeErrorMessage)(cxt, "object");
		},
		params: (cxt) => {
			const { params } = cxt;
			return params.propError ? params.propError === PropError.Additional ? (0, codegen_1._)`{error: ${params.propError}, additionalProperty: ${params.additionalProperty}}` : (0, codegen_1._)`{error: ${params.propError}, missingProperty: ${params.missingProperty}}` : (0, error_1.typeErrorParams)(cxt, "object");
		}
	};
	const def = {
		keyword: "properties",
		schemaType: "object",
		error: exports.error,
		code: validateProperties
	};
	function validateProperties(cxt) {
		(0, metadata_1.checkMetadata)(cxt);
		const { gen, data, parentSchema, it } = cxt;
		const { additionalProperties, nullable } = parentSchema;
		if (it.jtdDiscriminator && nullable) throw new Error("JTD: nullable inside discriminator mapping");
		if (commonProperties()) throw new Error("JTD: properties and optionalProperties have common members");
		const [allProps, properties] = schemaProperties("properties");
		const [allOptProps, optProperties] = schemaProperties("optionalProperties");
		if (properties.length === 0 && optProperties.length === 0 && additionalProperties) return;
		const [valid, cond] = it.jtdDiscriminator === void 0 ? (0, nullable_1.checkNullableObject)(cxt, data) : [gen.let("valid", false), true];
		gen.if(cond, () => gen.assign(valid, true).block(() => {
			validateProps(properties, "properties", true);
			validateProps(optProperties, "optionalProperties");
			if (!additionalProperties) validateAdditional();
		}));
		cxt.pass(valid);
		function commonProperties() {
			const props = parentSchema.properties;
			const optProps = parentSchema.optionalProperties;
			if (!(props && optProps)) return false;
			for (const p in props) if (Object.prototype.hasOwnProperty.call(optProps, p)) return true;
			return false;
		}
		function schemaProperties(keyword) {
			const schema = parentSchema[keyword];
			const allPs = schema ? (0, code_1.allSchemaProperties)(schema) : [];
			if (it.jtdDiscriminator && allPs.some((p) => p === it.jtdDiscriminator)) throw new Error(`JTD: discriminator tag used in ${keyword}`);
			return [allPs, allPs.filter((p) => !(0, util_1.alwaysValidSchema)(it, schema[p]))];
		}
		function validateProps(props, keyword, required) {
			const _valid = gen.var("valid");
			for (const prop of props) {
				gen.if((0, code_1.propertyInData)(gen, data, prop, it.opts.ownProperties), () => applyPropertySchema(prop, keyword, _valid), () => missingProperty(prop));
				cxt.ok(_valid);
			}
			function missingProperty(prop) {
				if (required) {
					gen.assign(_valid, false);
					cxt.error(false, {
						propError: PropError.Missing,
						missingProperty: prop
					}, { schemaPath: prop });
				} else gen.assign(_valid, true);
			}
		}
		function applyPropertySchema(prop, keyword, _valid) {
			cxt.subschema({
				keyword,
				schemaProp: prop,
				dataProp: prop
			}, _valid);
		}
		function validateAdditional() {
			gen.forIn("key", data, (key) => {
				const addProp = isAdditional(key, allProps, "properties", it.jtdDiscriminator);
				const addOptProp = isAdditional(key, allOptProps, "optionalProperties");
				const extra = addProp === true ? addOptProp : addOptProp === true ? addProp : (0, codegen_1.and)(addProp, addOptProp);
				gen.if(extra, () => {
					if (it.opts.removeAdditional) gen.code((0, codegen_1._)`delete ${data}[${key}]`);
					else {
						cxt.error(false, {
							propError: PropError.Additional,
							additionalProperty: key
						}, {
							instancePath: key,
							parentSchema: true
						});
						if (!it.opts.allErrors) gen.break();
					}
				});
			});
		}
		function isAdditional(key, props, keyword, jtdDiscriminator) {
			let additional;
			if (props.length > 8) {
				const propsSchema = (0, util_1.schemaRefOrVal)(it, parentSchema[keyword], keyword);
				additional = (0, codegen_1.not)((0, code_1.isOwnProperty)(gen, propsSchema, key));
				if (jtdDiscriminator !== void 0) additional = (0, codegen_1.and)(additional, (0, codegen_1._)`${key} !== ${jtdDiscriminator}`);
			} else if (props.length || jtdDiscriminator !== void 0) {
				const ps = jtdDiscriminator === void 0 ? props : [jtdDiscriminator].concat(props);
				additional = (0, codegen_1.and)(...ps.map((p) => (0, codegen_1._)`${key} !== ${p}`));
			} else additional = true;
			return additional;
		}
	}
	exports.validateProperties = validateProperties;
	exports.default = def;
}));
// ../../node_modules/ajv/dist/vocabularies/jtd/optionalProperties.js
var require_optionalProperties = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	const properties_1 = require_properties();
	exports.default = {
		keyword: "optionalProperties",
		schemaType: "object",
		error: properties_1.error,
		code(cxt) {
			if (cxt.parentSchema.properties) return;
			(0, properties_1.validateProperties)(cxt);
		}
	};
}));
// ../../node_modules/ajv/dist/vocabularies/jtd/discriminator.js
var require_discriminator = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	const codegen_1 = require_codegen();
	const metadata_1 = require_metadata();
	const nullable_1 = require_nullable();
	const error_1 = require_error();
	const types_1 = require_types$1();
	exports.default = {
		keyword: "discriminator",
		schemaType: "string",
		implements: ["mapping"],
		error: {
			message: (cxt) => {
				const { schema, params } = cxt;
				return params.discrError ? params.discrError === types_1.DiscrError.Tag ? `tag "${schema}" must be string` : `value of tag "${schema}" must be in mapping` : (0, error_1.typeErrorMessage)(cxt, "object");
			},
			params: (cxt) => {
				const { schema, params } = cxt;
				return params.discrError ? (0, codegen_1._)`{error: ${params.discrError}, tag: ${schema}, tagValue: ${params.tag}}` : (0, error_1.typeErrorParams)(cxt, "object");
			}
		},
		code(cxt) {
			(0, metadata_1.checkMetadata)(cxt);
			const { gen, data, schema, parentSchema } = cxt;
			const [valid, cond] = (0, nullable_1.checkNullableObject)(cxt, data);
			gen.if(cond);
			validateDiscriminator();
			gen.elseIf((0, codegen_1.not)(valid));
			cxt.error();
			gen.endIf();
			cxt.ok(valid);
			function validateDiscriminator() {
				const tag = gen.const("tag", (0, codegen_1._)`${data}${(0, codegen_1.getProperty)(schema)}`);
				gen.if((0, codegen_1._)`${tag} === undefined`);
				cxt.error(false, {
					discrError: types_1.DiscrError.Tag,
					tag
				});
				gen.elseIf((0, codegen_1._)`typeof ${tag} == "string"`);
				validateMapping(tag);
				gen.else();
				cxt.error(false, {
					discrError: types_1.DiscrError.Tag,
					tag
				}, { instancePath: schema });
				gen.endIf();
			}
			function validateMapping(tag) {
				gen.if(false);
				for (const tagValue in parentSchema.mapping) {
					gen.elseIf((0, codegen_1._)`${tag} === ${tagValue}`);
					gen.assign(valid, applyTagSchema(tagValue));
				}
				gen.else();
				cxt.error(false, {
					discrError: types_1.DiscrError.Mapping,
					tag
				}, {
					instancePath: schema,
					schemaPath: "mapping",
					parentSchema: true
				});
				gen.endIf();
			}
			function applyTagSchema(schemaProp) {
				const _valid = gen.name("valid");
				cxt.subschema({
					keyword: "mapping",
					schemaProp,
					jtdDiscriminator: schema
				}, _valid);
				return _valid;
			}
		}
	};
}));
// ../../node_modules/ajv/dist/vocabularies/jtd/values.js
var require_values = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	const util_1 = require_util();
	const codegen_1 = require_codegen();
	const metadata_1 = require_metadata();
	const nullable_1 = require_nullable();
	exports.default = {
		keyword: "values",
		schemaType: "object",
		error: (0, require_error().typeError)("object"),
		code(cxt) {
			(0, metadata_1.checkMetadata)(cxt);
			const { gen, data, schema, it } = cxt;
			const [valid, cond] = (0, nullable_1.checkNullableObject)(cxt, data);
			if ((0, util_1.alwaysValidSchema)(it, schema)) gen.if((0, codegen_1.not)((0, codegen_1.or)(cond, valid)), () => cxt.error());
			else {
				gen.if(cond);
				gen.assign(valid, validateMap());
				gen.elseIf((0, codegen_1.not)(valid));
				cxt.error();
				gen.endIf();
			}
			cxt.ok(valid);
			function validateMap() {
				const _valid = gen.name("valid");
				if (it.allErrors) {
					const validMap = gen.let("valid", true);
					validateValues(() => gen.assign(validMap, false));
					return validMap;
				}
				gen.var(_valid, true);
				validateValues(() => gen.break());
				return _valid;
				function validateValues(notValid) {
					gen.forIn("key", data, (key) => {
						cxt.subschema({
							keyword: "values",
							dataProp: key,
							dataPropType: util_1.Type.Str
						}, _valid);
						gen.if((0, codegen_1.not)(_valid), notValid);
					});
				}
			}
		}
	};
}));
// ../../node_modules/ajv/dist/vocabularies/jtd/union.js
var require_union = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.default = {
		keyword: "union",
		schemaType: "array",
		trackErrors: true,
		code: require_code().validateUnion,
		error: { message: "must match a schema in union" }
	};
}));
// ../../node_modules/ajv/dist/vocabularies/jtd/index.js
var require_jtd$1 = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	const ref_1 = require_ref();
	const type_1 = require_type();
	const enum_1 = require_enum();
	const elements_1 = require_elements();
	const properties_1 = require_properties();
	const optionalProperties_1 = require_optionalProperties();
	const discriminator_1 = require_discriminator();
	const values_1 = require_values();
	const union_1 = require_union();
	const metadata_1 = require_metadata();
	exports.default = [
		"definitions",
		ref_1.default,
		type_1.default,
		enum_1.default,
		elements_1.default,
		properties_1.default,
		optionalProperties_1.default,
		discriminator_1.default,
		values_1.default,
		union_1.default,
		metadata_1.default,
		{
			keyword: "additionalProperties",
			schemaType: "boolean"
		},
		{
			keyword: "nullable",
			schemaType: "boolean"
		}
	];
}));
// ../../node_modules/ajv/dist/refs/jtd-schema.js
var require_jtd_schema = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	const shared = (root) => {
		const sch = {
			nullable: { type: "boolean" },
			metadata: {
				optionalProperties: { union: { elements: { ref: "schema" } } },
				additionalProperties: true
			}
		};
		if (root) sch.definitions = { values: { ref: "schema" } };
		return sch;
	};
	const emptyForm = (root) => ({ optionalProperties: shared(root) });
	const refForm = (root) => ({
		properties: { ref: { type: "string" } },
		optionalProperties: shared(root)
	});
	const typeForm = (root) => ({
		properties: { type: { enum: [
			"boolean",
			"timestamp",
			"string",
			"float32",
			"float64",
			"int8",
			"uint8",
			"int16",
			"uint16",
			"int32",
			"uint32"
		] } },
		optionalProperties: shared(root)
	});
	const enumForm = (root) => ({
		properties: { enum: { elements: { type: "string" } } },
		optionalProperties: shared(root)
	});
	const elementsForm = (root) => ({
		properties: { elements: { ref: "schema" } },
		optionalProperties: shared(root)
	});
	const propertiesForm = (root) => ({
		properties: { properties: { values: { ref: "schema" } } },
		optionalProperties: {
			optionalProperties: { values: { ref: "schema" } },
			additionalProperties: { type: "boolean" },
			...shared(root)
		}
	});
	const optionalPropertiesForm = (root) => ({
		properties: { optionalProperties: { values: { ref: "schema" } } },
		optionalProperties: {
			additionalProperties: { type: "boolean" },
			...shared(root)
		}
	});
	const discriminatorForm = (root) => ({
		properties: {
			discriminator: { type: "string" },
			mapping: { values: { metadata: { union: [propertiesForm(false), optionalPropertiesForm(false)] } } }
		},
		optionalProperties: shared(root)
	});
	const valuesForm = (root) => ({
		properties: { values: { ref: "schema" } },
		optionalProperties: shared(root)
	});
	const schema = (root) => ({ metadata: { union: [
		emptyForm,
		refForm,
		typeForm,
		enumForm,
		elementsForm,
		propertiesForm,
		optionalPropertiesForm,
		discriminatorForm,
		valuesForm
	].map((s) => s(root)) } });
	exports.default = {
		definitions: { schema: schema(false) },
		...schema(true)
	};
}));
// ../../node_modules/ajv/dist/compile/jtd/types.js
var require_types = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.jtdForms = void 0;
	exports.jtdForms = [
		"elements",
		"values",
		"discriminator",
		"properties",
		"optionalProperties",
		"enum",
		"type",
		"ref"
	];
}));
// ../../node_modules/ajv/dist/runtime/quote.js
var require_quote = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	const rxEscapable = /[\\"\u0000-\u001f\u007f-\u009f\u00ad\u0600-\u0604\u070f\u17b4\u17b5\u200c-\u200f\u2028-\u202f\u2060-\u206f\ufeff\ufff0-\uffff]/g;
	const escaped = {
		"\b": "\\b",
		"	": "\\t",
		"\n": "\\n",
		"\f": "\\f",
		"\r": "\\r",
		"\"": "\\\"",
		"\\": "\\\\"
	};
	function quote(s) {
		rxEscapable.lastIndex = 0;
		return "\"" + (rxEscapable.test(s) ? s.replace(rxEscapable, (a) => {
			const c = escaped[a];
			return typeof c === "string" ? c : "\\u" + ("0000" + a.charCodeAt(0).toString(16)).slice(-4);
		}) : s) + "\"";
	}
	exports.default = quote;
	quote.code = "require(\"ajv/dist/runtime/quote\").default";
}));
// ../../node_modules/ajv/dist/compile/jtd/serialize.js
var require_serialize = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	const types_1 = require_types();
	const __1 = require_compile();
	const codegen_1 = require_codegen();
	const ref_error_1 = require_ref_error();
	const names_1 = require_names();
	const code_1 = require_code();
	const ref_1 = require_ref();
	const util_1 = require_util();
	const quote_1 = require_quote();
	const genSerialize = {
		elements: serializeElements,
		values: serializeValues,
		discriminator: serializeDiscriminator,
		properties: serializeProperties,
		optionalProperties: serializeProperties,
		enum: serializeString,
		type: serializeType,
		ref: serializeRef
	};
	function compileSerializer(sch, definitions) {
		const _sch = __1.getCompilingSchema.call(this, sch);
		if (_sch) return _sch;
		const { es5, lines } = this.opts.code;
		const { ownProperties } = this.opts;
		const gen = new codegen_1.CodeGen(this.scope, {
			es5,
			lines,
			ownProperties
		});
		const serializeName = gen.scopeName("serialize");
		const cxt = {
			self: this,
			gen,
			schema: sch.schema,
			schemaEnv: sch,
			definitions,
			data: names_1.default.data
		};
		let sourceCode;
		try {
			this._compilations.add(sch);
			sch.serializeName = serializeName;
			gen.func(serializeName, names_1.default.data, false, () => {
				gen.let(names_1.default.json, (0, codegen_1.str)``);
				serializeCode(cxt);
				gen.return(names_1.default.json);
			});
			gen.optimize(this.opts.code.optimize);
			const serializeFuncCode = gen.toString();
			sourceCode = `${gen.scopeRefs(names_1.default.scope)}return ${serializeFuncCode}`;
			const serialize = new Function(`${names_1.default.scope}`, sourceCode)(this.scope.get());
			this.scope.value(serializeName, { ref: serialize });
			sch.serialize = serialize;
		} catch (e) {
			if (sourceCode) this.logger.error("Error compiling serializer, function code:", sourceCode);
			delete sch.serialize;
			delete sch.serializeName;
			throw e;
		} finally {
			this._compilations.delete(sch);
		}
		return sch;
	}
	exports.default = compileSerializer;
	function serializeCode(cxt) {
		let form;
		for (const key of types_1.jtdForms) if (key in cxt.schema) {
			form = key;
			break;
		}
		serializeNullable(cxt, form ? genSerialize[form] : serializeEmpty);
	}
	function serializeNullable(cxt, serializeForm) {
		const { gen, schema, data } = cxt;
		if (!schema.nullable) return serializeForm(cxt);
		gen.if((0, codegen_1._)`${data} === undefined || ${data} === null`, () => gen.add(names_1.default.json, (0, codegen_1._)`"null"`), () => serializeForm(cxt));
	}
	function serializeElements(cxt) {
		const { gen, schema, data } = cxt;
		gen.add(names_1.default.json, (0, codegen_1.str)`[`);
		const first = gen.let("first", true);
		gen.forOf("el", data, (el) => {
			addComma(cxt, first);
			serializeCode({
				...cxt,
				schema: schema.elements,
				data: el
			});
		});
		gen.add(names_1.default.json, (0, codegen_1.str)`]`);
	}
	function serializeValues(cxt) {
		const { gen, schema, data } = cxt;
		gen.add(names_1.default.json, (0, codegen_1.str)`{`);
		const first = gen.let("first", true);
		gen.forIn("key", data, (key) => serializeKeyValue(cxt, key, schema.values, first));
		gen.add(names_1.default.json, (0, codegen_1.str)`}`);
	}
	function serializeKeyValue(cxt, key, schema, first) {
		const { gen, data } = cxt;
		addComma(cxt, first);
		serializeString({
			...cxt,
			data: key
		});
		gen.add(names_1.default.json, (0, codegen_1.str)`:`);
		const value = gen.const("value", (0, codegen_1._)`${data}${(0, codegen_1.getProperty)(key)}`);
		serializeCode({
			...cxt,
			schema,
			data: value
		});
	}
	function serializeDiscriminator(cxt) {
		const { gen, schema, data } = cxt;
		const { discriminator } = schema;
		gen.add(names_1.default.json, (0, codegen_1.str)`{${JSON.stringify(discriminator)}:`);
		const tag = gen.const("tag", (0, codegen_1._)`${data}${(0, codegen_1.getProperty)(discriminator)}`);
		serializeString({
			...cxt,
			data: tag
		});
		gen.if(false);
		for (const tagValue in schema.mapping) {
			gen.elseIf((0, codegen_1._)`${tag} === ${tagValue}`);
			const sch = schema.mapping[tagValue];
			serializeSchemaProperties({
				...cxt,
				schema: sch
			}, discriminator);
		}
		gen.endIf();
		gen.add(names_1.default.json, (0, codegen_1.str)`}`);
	}
	function serializeProperties(cxt) {
		const { gen } = cxt;
		gen.add(names_1.default.json, (0, codegen_1.str)`{`);
		serializeSchemaProperties(cxt);
		gen.add(names_1.default.json, (0, codegen_1.str)`}`);
	}
	function serializeSchemaProperties(cxt, discriminator) {
		const { gen, schema, data } = cxt;
		const { properties, optionalProperties } = schema;
		const props = keys(properties);
		const optProps = keys(optionalProperties);
		const allProps = allProperties(props.concat(optProps));
		let first = !discriminator;
		let firstProp;
		for (const key of props) {
			if (first) first = false;
			else gen.add(names_1.default.json, (0, codegen_1.str)`,`);
			serializeProperty(key, properties[key], keyValue(key));
		}
		if (first) firstProp = gen.let("first", true);
		for (const key of optProps) {
			const value = keyValue(key);
			gen.if((0, codegen_1.and)((0, codegen_1._)`${value} !== undefined`, (0, code_1.isOwnProperty)(gen, data, key)), () => {
				addComma(cxt, firstProp);
				serializeProperty(key, optionalProperties[key], value);
			});
		}
		if (schema.additionalProperties) gen.forIn("key", data, (key) => gen.if(isAdditional(key, allProps), () => serializeKeyValue(cxt, key, {}, firstProp)));
		function keys(ps) {
			return ps ? Object.keys(ps) : [];
		}
		function allProperties(ps) {
			if (discriminator) ps.push(discriminator);
			if (new Set(ps).size !== ps.length) throw new Error("JTD: properties/optionalProperties/disciminator overlap");
			return ps;
		}
		function keyValue(key) {
			return gen.const("value", (0, codegen_1._)`${data}${(0, codegen_1.getProperty)(key)}`);
		}
		function serializeProperty(key, propSchema, value) {
			gen.add(names_1.default.json, (0, codegen_1.str)`${JSON.stringify(key)}:`);
			serializeCode({
				...cxt,
				schema: propSchema,
				data: value
			});
		}
		function isAdditional(key, ps) {
			return ps.length ? (0, codegen_1.and)(...ps.map((p) => (0, codegen_1._)`${key} !== ${p}`)) : true;
		}
	}
	function serializeType(cxt) {
		const { gen, schema, data } = cxt;
		switch (schema.type) {
			case "boolean":
				gen.add(names_1.default.json, (0, codegen_1._)`${data} ? "true" : "false"`);
				break;
			case "string":
				serializeString(cxt);
				break;
			case "timestamp":
				gen.if((0, codegen_1._)`${data} instanceof Date`, () => gen.add(names_1.default.json, (0, codegen_1._)`'"' + ${data}.toISOString() + '"'`), () => serializeString(cxt));
				break;
			default: serializeNumber(cxt);
		}
	}
	function serializeString({ gen, data }) {
		gen.add(names_1.default.json, (0, codegen_1._)`${(0, util_1.useFunc)(gen, quote_1.default)}(${data})`);
	}
	function serializeNumber({ gen, data, self }) {
		const condition = (0, codegen_1._)`${data} === Infinity || ${data} === -Infinity || ${data} !== ${data}`;
		if (self.opts.specialNumbers === void 0 || self.opts.specialNumbers === "fast") gen.add(names_1.default.json, (0, codegen_1._)`"" + ${data}`);
		else gen.if(condition, () => gen.add(names_1.default.json, (0, codegen_1._)`null`), () => gen.add(names_1.default.json, (0, codegen_1._)`"" + ${data}`));
	}
	function serializeRef(cxt) {
		const { gen, self, data, definitions, schema, schemaEnv } = cxt;
		const { ref } = schema;
		const refSchema = definitions[ref];
		if (!refSchema) throw new ref_error_1.default(self.opts.uriResolver, "", ref, `No definition ${ref}`);
		if (!(0, ref_1.hasRef)(refSchema)) return serializeCode({
			...cxt,
			schema: refSchema
		});
		const { root } = schemaEnv;
		const sch = compileSerializer.call(self, new __1.SchemaEnv({
			schema: refSchema,
			root
		}), definitions);
		gen.add(names_1.default.json, (0, codegen_1._)`${getSerialize(gen, sch)}(${data})`);
	}
	function getSerialize(gen, sch) {
		return sch.serialize ? gen.scopeValue("serialize", { ref: sch.serialize }) : (0, codegen_1._)`${gen.scopeValue("wrapper", { ref: sch })}.serialize`;
	}
	function serializeEmpty({ gen, data }) {
		gen.add(names_1.default.json, (0, codegen_1._)`JSON.stringify(${data})`);
	}
	function addComma({ gen }, first) {
		if (first) gen.if(first, () => gen.assign(first, false), () => gen.add(names_1.default.json, (0, codegen_1.str)`,`));
		else gen.add(names_1.default.json, (0, codegen_1.str)`,`);
	}
}));
// ../../node_modules/ajv/dist/runtime/parseJson.js
var require_parseJson = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.parseJsonString = exports.parseJsonNumber = exports.parseJson = void 0;
	const rxParseJson = /position\s(\d+)(?: \(line \d+ column \d+\))?$/;
	function parseJson(s, pos) {
		let endPos;
		parseJson.message = void 0;
		let matches;
		if (pos) s = s.slice(pos);
		try {
			parseJson.position = pos + s.length;
			return JSON.parse(s);
		} catch (e) {
			matches = rxParseJson.exec(e.message);
			if (!matches) {
				parseJson.message = "unexpected end";
				return;
			}
			endPos = +matches[1];
			const c = s[endPos];
			s = s.slice(0, endPos);
			parseJson.position = pos + endPos;
			try {
				return JSON.parse(s);
			} catch (e1) {
				parseJson.message = `unexpected token ${c}`;
				return;
			}
		}
	}
	exports.parseJson = parseJson;
	parseJson.message = void 0;
	parseJson.position = 0;
	parseJson.code = "require(\"ajv/dist/runtime/parseJson\").parseJson";
	function parseJsonNumber(s, pos, maxDigits) {
		let numStr = "";
		let c;
		parseJsonNumber.message = void 0;
		if (s[pos] === "-") {
			numStr += "-";
			pos++;
		}
		if (s[pos] === "0") {
			numStr += "0";
			pos++;
		} else if (!parseDigits(maxDigits)) {
			errorMessage();
			return;
		}
		if (maxDigits) {
			parseJsonNumber.position = pos;
			return +numStr;
		}
		if (s[pos] === ".") {
			numStr += ".";
			pos++;
			if (!parseDigits()) {
				errorMessage();
				return;
			}
		}
		if (c = s[pos], c === "e" || c === "E") {
			numStr += "e";
			pos++;
			if (c = s[pos], c === "+" || c === "-") {
				numStr += c;
				pos++;
			}
			if (!parseDigits()) {
				errorMessage();
				return;
			}
		}
		parseJsonNumber.position = pos;
		return +numStr;
		function parseDigits(maxLen) {
			let digit = false;
			while (c = s[pos], c >= "0" && c <= "9" && (maxLen === void 0 || maxLen-- > 0)) {
				digit = true;
				numStr += c;
				pos++;
			}
			return digit;
		}
		function errorMessage() {
			parseJsonNumber.position = pos;
			parseJsonNumber.message = pos < s.length ? `unexpected token ${s[pos]}` : "unexpected end";
		}
	}
	exports.parseJsonNumber = parseJsonNumber;
	parseJsonNumber.message = void 0;
	parseJsonNumber.position = 0;
	parseJsonNumber.code = "require(\"ajv/dist/runtime/parseJson\").parseJsonNumber";
	const escapedChars = {
		b: "\b",
		f: "\f",
		n: "\n",
		r: "\r",
		t: "	",
		"\"": "\"",
		"/": "/",
		"\\": "\\"
	};
	const CODE_A = "a".charCodeAt(0);
	const CODE_0 = "0".charCodeAt(0);
	function parseJsonString(s, pos) {
		let str = "";
		let c;
		parseJsonString.message = void 0;
		while (true) {
			c = s[pos++];
			if (c === "\"") break;
			if (c === "\\") {
				c = s[pos];
				if (c in escapedChars) {
					str += escapedChars[c];
					pos++;
				} else if (c === "u") {
					pos++;
					let count = 4;
					let code = 0;
					while (count--) {
						code <<= 4;
						c = s[pos];
						if (c === void 0) {
							errorMessage("unexpected end");
							return;
						}
						c = c.toLowerCase();
						if (c >= "a" && c <= "f") code += c.charCodeAt(0) - CODE_A + 10;
						else if (c >= "0" && c <= "9") code += c.charCodeAt(0) - CODE_0;
						else {
							errorMessage(`unexpected token ${c}`);
							return;
						}
						pos++;
					}
					str += String.fromCharCode(code);
				} else {
					errorMessage(`unexpected token ${c}`);
					return;
				}
			} else if (c === void 0) {
				errorMessage("unexpected end");
				return;
			} else if (c.charCodeAt(0) >= 32) str += c;
			else {
				errorMessage(`unexpected token ${c}`);
				return;
			}
		}
		parseJsonString.position = pos;
		return str;
		function errorMessage(msg) {
			parseJsonString.position = pos;
			parseJsonString.message = msg;
		}
	}
	exports.parseJsonString = parseJsonString;
	parseJsonString.message = void 0;
	parseJsonString.position = 0;
	parseJsonString.code = "require(\"ajv/dist/runtime/parseJson\").parseJsonString";
}));
// ../../node_modules/ajv/dist/compile/jtd/parse.js
var require_parse = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	const types_1 = require_types();
	const __1 = require_compile();
	const codegen_1 = require_codegen();
	const ref_error_1 = require_ref_error();
	const names_1 = require_names();
	const code_1 = require_code();
	const ref_1 = require_ref();
	const type_1 = require_type();
	const parseJson_1 = require_parseJson();
	const util_1 = require_util();
	const timestamp_1 = require_timestamp();
	const genParse = {
		elements: parseElements,
		values: parseValues,
		discriminator: parseDiscriminator,
		properties: parseProperties,
		optionalProperties: parseProperties,
		enum: parseEnum,
		type: parseType,
		ref: parseRef
	};
	function compileParser(sch, definitions) {
		const _sch = __1.getCompilingSchema.call(this, sch);
		if (_sch) return _sch;
		const { es5, lines } = this.opts.code;
		const { ownProperties } = this.opts;
		const gen = new codegen_1.CodeGen(this.scope, {
			es5,
			lines,
			ownProperties
		});
		const parseName = gen.scopeName("parse");
		const cxt = {
			self: this,
			gen,
			schema: sch.schema,
			schemaEnv: sch,
			definitions,
			data: names_1.default.data,
			parseName,
			char: gen.name("c")
		};
		let sourceCode;
		try {
			this._compilations.add(sch);
			sch.parseName = parseName;
			parserFunction(cxt);
			gen.optimize(this.opts.code.optimize);
			const parseFuncCode = gen.toString();
			sourceCode = `${gen.scopeRefs(names_1.default.scope)}return ${parseFuncCode}`;
			const parse = new Function(`${names_1.default.scope}`, sourceCode)(this.scope.get());
			this.scope.value(parseName, { ref: parse });
			sch.parse = parse;
		} catch (e) {
			if (sourceCode) this.logger.error("Error compiling parser, function code:", sourceCode);
			delete sch.parse;
			delete sch.parseName;
			throw e;
		} finally {
			this._compilations.delete(sch);
		}
		return sch;
	}
	exports.default = compileParser;
	const undef = (0, codegen_1._)`undefined`;
	function parserFunction(cxt) {
		const { gen, parseName, char } = cxt;
		gen.func(parseName, (0, codegen_1._)`${names_1.default.json}, ${names_1.default.jsonPos}, ${names_1.default.jsonPart}`, false, () => {
			gen.let(names_1.default.data);
			gen.let(char);
			gen.assign((0, codegen_1._)`${parseName}.message`, undef);
			gen.assign((0, codegen_1._)`${parseName}.position`, undef);
			gen.assign(names_1.default.jsonPos, (0, codegen_1._)`${names_1.default.jsonPos} || 0`);
			gen.const(names_1.default.jsonLen, (0, codegen_1._)`${names_1.default.json}.length`);
			parseCode(cxt);
			skipWhitespace(cxt);
			gen.if(names_1.default.jsonPart, () => {
				gen.assign((0, codegen_1._)`${parseName}.position`, names_1.default.jsonPos);
				gen.return(names_1.default.data);
			});
			gen.if((0, codegen_1._)`${names_1.default.jsonPos} === ${names_1.default.jsonLen}`, () => gen.return(names_1.default.data));
			jsonSyntaxError(cxt);
		});
	}
	function parseCode(cxt) {
		let form;
		for (const key of types_1.jtdForms) if (key in cxt.schema) {
			form = key;
			break;
		}
		if (form) parseNullable(cxt, genParse[form]);
		else parseEmpty(cxt);
	}
	const parseBoolean = parseBooleanToken(true, parseBooleanToken(false, jsonSyntaxError));
	function parseNullable(cxt, parseForm) {
		const { gen, schema, data } = cxt;
		if (!schema.nullable) return parseForm(cxt);
		tryParseToken(cxt, "null", parseForm, () => gen.assign(data, null));
	}
	function parseElements(cxt) {
		const { gen, schema, data } = cxt;
		parseToken(cxt, "[");
		const ix = gen.let("i", 0);
		gen.assign(data, (0, codegen_1._)`[]`);
		parseItems(cxt, "]", () => {
			const el = gen.let("el");
			parseCode({
				...cxt,
				schema: schema.elements,
				data: el
			});
			gen.assign((0, codegen_1._)`${data}[${ix}++]`, el);
		});
	}
	function parseValues(cxt) {
		const { gen, schema, data } = cxt;
		parseToken(cxt, "{");
		gen.assign(data, (0, codegen_1._)`{}`);
		parseItems(cxt, "}", () => parseKeyValue(cxt, schema.values));
	}
	function parseItems(cxt, endToken, block) {
		tryParseItems(cxt, endToken, block);
		parseToken(cxt, endToken);
	}
	function tryParseItems(cxt, endToken, block) {
		const { gen } = cxt;
		gen.for((0, codegen_1._)`;${names_1.default.jsonPos}<${names_1.default.jsonLen} && ${jsonSlice(1)}!==${endToken};`, () => {
			block();
			tryParseToken(cxt, ",", () => gen.break(), hasItem);
		});
		function hasItem() {
			tryParseToken(cxt, endToken, () => {}, jsonSyntaxError);
		}
	}
	function parseKeyValue(cxt, schema) {
		const { gen } = cxt;
		const key = gen.let("key");
		parseString({
			...cxt,
			data: key
		});
		parseToken(cxt, ":");
		parsePropertyValue(cxt, key, schema);
	}
	function parseDiscriminator(cxt) {
		const { gen, data, schema } = cxt;
		const { discriminator, mapping } = schema;
		parseToken(cxt, "{");
		gen.assign(data, (0, codegen_1._)`{}`);
		const startPos = gen.const("pos", names_1.default.jsonPos);
		const value = gen.let("value");
		const tag = gen.let("tag");
		tryParseItems(cxt, "}", () => {
			const key = gen.let("key");
			parseString({
				...cxt,
				data: key
			});
			parseToken(cxt, ":");
			gen.if((0, codegen_1._)`${key} === ${discriminator}`, () => {
				parseString({
					...cxt,
					data: tag
				});
				gen.assign((0, codegen_1._)`${data}[${key}]`, tag);
				gen.break();
			}, () => parseEmpty({
				...cxt,
				data: value
			}));
		});
		gen.assign(names_1.default.jsonPos, startPos);
		gen.if((0, codegen_1._)`${tag} === undefined`);
		parsingError(cxt, (0, codegen_1.str)`discriminator tag not found`);
		for (const tagValue in mapping) {
			gen.elseIf((0, codegen_1._)`${tag} === ${tagValue}`);
			parseSchemaProperties({
				...cxt,
				schema: mapping[tagValue]
			}, discriminator);
		}
		gen.else();
		parsingError(cxt, (0, codegen_1.str)`discriminator value not in schema`);
		gen.endIf();
	}
	function parseProperties(cxt) {
		const { gen, data } = cxt;
		parseToken(cxt, "{");
		gen.assign(data, (0, codegen_1._)`{}`);
		parseSchemaProperties(cxt);
	}
	function parseSchemaProperties(cxt, discriminator) {
		const { gen, schema, data } = cxt;
		const { properties, optionalProperties, additionalProperties } = schema;
		parseItems(cxt, "}", () => {
			const key = gen.let("key");
			parseString({
				...cxt,
				data: key
			});
			parseToken(cxt, ":");
			gen.if(false);
			parseDefinedProperty(cxt, key, properties);
			parseDefinedProperty(cxt, key, optionalProperties);
			if (discriminator) {
				gen.elseIf((0, codegen_1._)`${key} === ${discriminator}`);
				const tag = gen.let("tag");
				parseString({
					...cxt,
					data: tag
				});
			}
			gen.else();
			if (additionalProperties) parseEmpty({
				...cxt,
				data: (0, codegen_1._)`${data}[${key}]`
			});
			else parsingError(cxt, (0, codegen_1.str)`property ${key} not allowed`);
			gen.endIf();
		});
		if (properties) {
			const hasProp = (0, code_1.hasPropFunc)(gen);
			const allProps = (0, codegen_1.and)(...Object.keys(properties).map((p) => (0, codegen_1._)`${hasProp}.call(${data}, ${p})`));
			gen.if((0, codegen_1.not)(allProps), () => parsingError(cxt, (0, codegen_1.str)`missing required properties`));
		}
	}
	function parseDefinedProperty(cxt, key, schemas = {}) {
		const { gen } = cxt;
		for (const prop in schemas) {
			gen.elseIf((0, codegen_1._)`${key} === ${prop}`);
			parsePropertyValue(cxt, key, schemas[prop]);
		}
	}
	function parsePropertyValue(cxt, key, schema) {
		parseCode({
			...cxt,
			schema,
			data: (0, codegen_1._)`${cxt.data}[${key}]`
		});
	}
	function parseType(cxt) {
		const { gen, schema, data, self } = cxt;
		switch (schema.type) {
			case "boolean":
				parseBoolean(cxt);
				break;
			case "string":
				parseString(cxt);
				break;
			case "timestamp": {
				parseString(cxt);
				const vts = (0, util_1.useFunc)(gen, timestamp_1.default);
				const { allowDate, parseDate } = self.opts;
				const notValid = allowDate ? (0, codegen_1._)`!${vts}(${data}, true)` : (0, codegen_1._)`!${vts}(${data})`;
				const fail = parseDate ? (0, codegen_1.or)(notValid, (0, codegen_1._)`(${data} = new Date(${data}), false)`, (0, codegen_1._)`isNaN(${data}.valueOf())`) : notValid;
				gen.if(fail, () => parsingError(cxt, (0, codegen_1.str)`invalid timestamp`));
				break;
			}
			case "float32":
			case "float64":
				parseNumber(cxt);
				break;
			default: {
				const t = schema.type;
				if (!self.opts.int32range && (t === "int32" || t === "uint32")) {
					parseNumber(cxt, 16);
					if (t === "uint32") gen.if((0, codegen_1._)`${data} < 0`, () => parsingError(cxt, (0, codegen_1.str)`integer out of range`));
				} else {
					const [min, max, maxDigits] = type_1.intRange[t];
					parseNumber(cxt, maxDigits);
					gen.if((0, codegen_1._)`${data} < ${min} || ${data} > ${max}`, () => parsingError(cxt, (0, codegen_1.str)`integer out of range`));
				}
			}
		}
	}
	function parseString(cxt) {
		parseToken(cxt, "\"");
		parseWith(cxt, parseJson_1.parseJsonString);
	}
	function parseEnum(cxt) {
		const { gen, data, schema } = cxt;
		const enumSch = schema.enum;
		parseToken(cxt, "\"");
		gen.if(false);
		for (const value of enumSch) {
			const valueStr = JSON.stringify(value).slice(1);
			gen.elseIf((0, codegen_1._)`${jsonSlice(valueStr.length)} === ${valueStr}`);
			gen.assign(data, (0, codegen_1.str)`${value}`);
			gen.add(names_1.default.jsonPos, valueStr.length);
		}
		gen.else();
		jsonSyntaxError(cxt);
		gen.endIf();
	}
	function parseNumber(cxt, maxDigits) {
		const { gen } = cxt;
		skipWhitespace(cxt);
		gen.if((0, codegen_1._)`"-0123456789".indexOf(${jsonSlice(1)}) < 0`, () => jsonSyntaxError(cxt), () => parseWith(cxt, parseJson_1.parseJsonNumber, maxDigits));
	}
	function parseBooleanToken(bool, fail) {
		return (cxt) => {
			const { gen, data } = cxt;
			tryParseToken(cxt, `${bool}`, () => fail(cxt), () => gen.assign(data, bool));
		};
	}
	function parseRef(cxt) {
		const { gen, self, definitions, schema, schemaEnv } = cxt;
		const { ref } = schema;
		const refSchema = definitions[ref];
		if (!refSchema) throw new ref_error_1.default(self.opts.uriResolver, "", ref, `No definition ${ref}`);
		if (!(0, ref_1.hasRef)(refSchema)) return parseCode({
			...cxt,
			schema: refSchema
		});
		const { root } = schemaEnv;
		partialParse(cxt, getParser(gen, compileParser.call(self, new __1.SchemaEnv({
			schema: refSchema,
			root
		}), definitions)), true);
	}
	function getParser(gen, sch) {
		return sch.parse ? gen.scopeValue("parse", { ref: sch.parse }) : (0, codegen_1._)`${gen.scopeValue("wrapper", { ref: sch })}.parse`;
	}
	function parseEmpty(cxt) {
		parseWith(cxt, parseJson_1.parseJson);
	}
	function parseWith(cxt, parseFunc, args) {
		partialParse(cxt, (0, util_1.useFunc)(cxt.gen, parseFunc), args);
	}
	function partialParse(cxt, parseFunc, args) {
		const { gen, data } = cxt;
		gen.assign(data, (0, codegen_1._)`${parseFunc}(${names_1.default.json}, ${names_1.default.jsonPos}${args ? (0, codegen_1._)`, ${args}` : codegen_1.nil})`);
		gen.assign(names_1.default.jsonPos, (0, codegen_1._)`${parseFunc}.position`);
		gen.if((0, codegen_1._)`${data} === undefined`, () => parsingError(cxt, (0, codegen_1._)`${parseFunc}.message`));
	}
	function parseToken(cxt, tok) {
		tryParseToken(cxt, tok, jsonSyntaxError);
	}
	function tryParseToken(cxt, tok, fail, success) {
		const { gen } = cxt;
		const n = tok.length;
		skipWhitespace(cxt);
		gen.if((0, codegen_1._)`${jsonSlice(n)} === ${tok}`, () => {
			gen.add(names_1.default.jsonPos, n);
			success === null || success === void 0 || success(cxt);
		}, () => fail(cxt));
	}
	function skipWhitespace({ gen, char: c }) {
		gen.code((0, codegen_1._)`while((${c}=${names_1.default.json}[${names_1.default.jsonPos}],${c}===" "||${c}==="\\n"||${c}==="\\r"||${c}==="\\t"))${names_1.default.jsonPos}++;`);
	}
	function jsonSlice(len) {
		return len === 1 ? (0, codegen_1._)`${names_1.default.json}[${names_1.default.jsonPos}]` : (0, codegen_1._)`${names_1.default.json}.slice(${names_1.default.jsonPos}, ${names_1.default.jsonPos}+${len})`;
	}
	function jsonSyntaxError(cxt) {
		parsingError(cxt, (0, codegen_1._)`"unexpected token " + ${names_1.default.json}[${names_1.default.jsonPos}]`);
	}
	function parsingError({ gen, parseName }, msg) {
		gen.assign((0, codegen_1._)`${parseName}.message`, msg);
		gen.assign((0, codegen_1._)`${parseName}.position`, names_1.default.jsonPos);
		gen.return(undef);
	}
}));
// ../../node_modules/ajv/dist/jtd.js
var require_jtd = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.MissingRefError = exports.ValidationError = exports.CodeGen = exports.Name = exports.nil = exports.stringify = exports.str = exports._ = exports.KeywordCxt = exports.Ajv = void 0;
	const core_1 = require_core();
	const jtd_1 = require_jtd$1();
	const jtd_schema_1 = require_jtd_schema();
	const serialize_1 = require_serialize();
	const parse_1 = require_parse();
	const META_SCHEMA_ID = "JTD-meta-schema";
	var Ajv = class extends core_1.default {
		constructor(opts = {}) {
			super({
				...opts,
				jtd: true
			});
		}
		_addVocabularies() {
			super._addVocabularies();
			this.addVocabulary(jtd_1.default);
		}
		_addDefaultMetaSchema() {
			super._addDefaultMetaSchema();
			if (!this.opts.meta) return;
			this.addMetaSchema(jtd_schema_1.default, META_SCHEMA_ID, false);
		}
		defaultMeta() {
			return this.opts.defaultMeta = super.defaultMeta() || (this.getSchema(META_SCHEMA_ID) ? META_SCHEMA_ID : void 0);
		}
		compileSerializer(schema) {
			const sch = this._addSchema(schema);
			return sch.serialize || this._compileSerializer(sch);
		}
		compileParser(schema) {
			const sch = this._addSchema(schema);
			return sch.parse || this._compileParser(sch);
		}
		_compileSerializer(sch) {
			serialize_1.default.call(this, sch, sch.schema.definitions || {});
			/* istanbul ignore if */
			if (!sch.serialize) throw new Error("ajv implementation error");
			return sch.serialize;
		}
		_compileParser(sch) {
			parse_1.default.call(this, sch, sch.schema.definitions || {});
			/* istanbul ignore if */
			if (!sch.parse) throw new Error("ajv implementation error");
			return sch.parse;
		}
	};
	exports.Ajv = Ajv;
	module.exports = exports = Ajv;
	module.exports.Ajv = Ajv;
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.default = Ajv;
	var validate_1 = require_validate();
	Object.defineProperty(exports, "KeywordCxt", {
		enumerable: true,
		get: function() {
			return validate_1.KeywordCxt;
		}
	});
	var codegen_1 = require_codegen();
	Object.defineProperty(exports, "_", {
		enumerable: true,
		get: function() {
			return codegen_1._;
		}
	});
	Object.defineProperty(exports, "str", {
		enumerable: true,
		get: function() {
			return codegen_1.str;
		}
	});
	Object.defineProperty(exports, "stringify", {
		enumerable: true,
		get: function() {
			return codegen_1.stringify;
		}
	});
	Object.defineProperty(exports, "nil", {
		enumerable: true,
		get: function() {
			return codegen_1.nil;
		}
	});
	Object.defineProperty(exports, "Name", {
		enumerable: true,
		get: function() {
			return codegen_1.Name;
		}
	});
	Object.defineProperty(exports, "CodeGen", {
		enumerable: true,
		get: function() {
			return codegen_1.CodeGen;
		}
	});
	var validation_error_1 = require_validation_error();
	Object.defineProperty(exports, "ValidationError", {
		enumerable: true,
		get: function() {
			return validation_error_1.default;
		}
	});
	var ref_error_1 = require_ref_error();
	Object.defineProperty(exports, "MissingRefError", {
		enumerable: true,
		get: function() {
			return ref_error_1.default;
		}
	});
}));
// ../../node_modules/fast-uri/lib/utils.js
var require_utils = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {(value: string) => boolean} */
	const isUUID = RegExp.prototype.test.bind(/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu);
	/** @type {(value: string) => boolean} */
	const isIPv4 = RegExp.prototype.test.bind(/^(?:(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]\d|\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]\d|\d)$/u);
	/** @type {(value: string) => boolean} */
	const isPort = RegExp.prototype.test.bind(/^\d*$/u);
	/** @type {(value: string) => boolean} */
	const isHexPair = RegExp.prototype.test.bind(/^[\da-f]{2}$/iu);
	/** @type {(value: string) => boolean} */
	const isUnreserved = RegExp.prototype.test.bind(/^[\da-z\-._~]$/iu);
	/** @type {(value: string) => boolean} */
	const isPathCharacter = RegExp.prototype.test.bind(/^[A-Za-z0-9\-._~!$&'()*+,;=:@/]$/u);
	/** @type {(value: string) => boolean} */
	const isQueryFragmentCharacter = RegExp.prototype.test.bind(/^[A-Za-z0-9\-._~!$&'()*+,;=:@/?]$/u);
	/** @type {(value: string) => boolean} */
	const isUserinfoCharacter = RegExp.prototype.test.bind(/^[A-Za-z0-9\-._~!$&'()*+,;=:]$/u);
	/** @type {(value: string) => boolean} */
	const isRegNameCharacter = RegExp.prototype.test.bind(/^[A-Za-z0-9\-._~!$&'()*+,;=]$/u);
	/** @type {(value: string) => boolean} */
	const isLiteralRegName = RegExp.prototype.test.bind(/^[A-Za-z0-9\-._~!$&'()*+,;=]*$/u);
	/**
	* @param {Array<string>} input
	* @returns {string}
	*/
	function stringArrayToHexStripped(input) {
		let acc = "";
		let code = 0;
		let i = 0;
		for (i = 0; i < input.length; i++) {
			code = input[i].charCodeAt(0);
			if (code === 48) continue;
			if (!(code >= 48 && code <= 57 || code >= 65 && code <= 70 || code >= 97 && code <= 102)) return "";
			acc += input[i];
			break;
		}
		for (i += 1; i < input.length; i++) {
			code = input[i].charCodeAt(0);
			if (!(code >= 48 && code <= 57 || code >= 65 && code <= 70 || code >= 97 && code <= 102)) return "";
			acc += input[i];
		}
		return acc;
	}
	/** @type {(value: string) => boolean} */
	const isHextet = RegExp.prototype.test.bind(/^[\dA-Fa-f]{1,4}$/);
	/** @type {(value: string) => boolean} */
	const isIPvFuture = RegExp.prototype.test.bind(/^[vV][\dA-Fa-f]+\.[A-Za-z\d\-._~!$&'()*+,;=:]+$/);
	/** @type {(value: string) => boolean} */
	const isZoneCharacter = RegExp.prototype.test.bind(/^[A-Za-z\d\-._~]$/);
	/**
	* @param {string} value
	* @returns {boolean}
	*/
	const nonSimpleDomain = RegExp.prototype.test.bind(/[^!"$&'()*+,\-.;=_`a-z{}~]/u);
	/** @type {(value: string) => boolean} */
	const nonSimpleDomainChars = RegExp.prototype.test.bind(/[^\d!"$&'()*+,\-.;=_`a-z{}~]/u);
	/** @type {(value: string) => boolean} */
	const numericLastLabel = RegExp.prototype.test.bind(/(?:^|\.)\d+$/u);
	/**
	* True when `new URL('http://' + domain).hostname` may differ from `domain`,
	* i.e. when the caller must fall back to the WHATWG parser.
	*
	* Same purpose as `nonSimpleDomain`, but digits are allowed: for this character
	* set `hostname` is the identity, *except* that an all-numeric final label is
	* read as IPv4 shorthand ("1.2.3" -> "1.2.0.3", "127.1" -> "127.0.0.1",
	* "a.b.1" throws), which is why `nonSimpleDomain` excludes digits outright.
	* Rejecting that one shape lets the common `mail2.example.org` case stay on the
	* fast path.
	*
	* @param {string} domain - must already be lowercased
	* @returns {boolean}
	*/
	function nonSimpleMailtoDomain(domain) {
		return nonSimpleDomainChars(domain) || numericLastLabel(domain);
	}
	/**
	* @param {string} zone
	* @returns {boolean}
	*/
	function isZoneIdentifier(zone) {
		if (zone.length === 0) return false;
		for (let i = 0; i < zone.length; i++) {
			if (isZoneCharacter(zone[i])) continue;
			if (zone[i] === "%" && i + 2 < zone.length && isHexPair(zone.slice(i + 1, i + 3))) {
				i += 2;
				continue;
			}
			return false;
		}
		return true;
	}
	/**
	* Compresses the longest run of zero hextets to "::" per RFC 5952. A run of a
	* single zero hextet is left uncompressed. On ties the leftmost run wins.
	*
	* @param {string[]} hextets
	* @returns {string}
	*/
	function compressIPv6ZeroRun(hextets) {
		let bestStart = -1;
		let bestLength = 0;
		let runStart = -1;
		let runLength = 0;
		for (let i = 0; i < hextets.length; i++) if (hextets[i] === "0") {
			if (runStart === -1) runStart = i;
			runLength++;
			if (runLength > bestLength) {
				bestLength = runLength;
				bestStart = runStart;
			}
		} else {
			runStart = -1;
			runLength = 0;
		}
		if (bestLength < 2) return hextets.join(":");
		const head = hextets.slice(0, bestStart).join(":");
		const tail = hextets.slice(bestStart + bestLength).join(":");
		return head + "::" + tail;
	}
	/**
	* Validates an IPv6 address against the alternatives in RFC 3986 section
	* 3.2.2 and returns the same address with leading hextet zeroes removed.
	* An embedded IPv4 address counts as two hextets and is only valid at the end.
	*
	* @param {string} input
	* @returns {string|undefined}
	*/
	function normalizeIPv6Address(input) {
		const compression = input.indexOf("::");
		if (compression !== -1 && input.indexOf("::", compression + 1) !== -1) return void 0;
		const left = compression === -1 ? input.split(":") : input.slice(0, compression).split(":");
		const right = compression === -1 ? [] : input.slice(compression + 2).split(":");
		if (compression !== -1) {
			if (left.length === 1 && left[0] === "") left.length = 0;
			if (right.length === 1 && right[0] === "") right.length = 0;
		}
		const parts = left.concat(right);
		let hextetCount = 0;
		for (let i = 0; i < parts.length; i++) {
			const part = parts[i];
			if (part === "") return void 0;
			if (part.indexOf(".") !== -1) {
				if (i !== parts.length - 1 || compression !== -1 && right.length === 0 || !isIPv4(part)) return void 0;
				hextetCount += 2;
				continue;
			}
			if (!isHextet(part)) return void 0;
			parts[i] = parseInt(part, 16).toString(16);
			hextetCount++;
		}
		if (compression === -1) {
			if (hextetCount !== 8) return void 0;
			return compressIPv6ZeroRun(parts);
		}
		if (hextetCount >= 8) return void 0;
		const expanded = parts.slice(0, left.length);
		for (let i = hextetCount; i < 8; i++) expanded.push("0");
		for (let i = left.length; i < parts.length; i++) expanded.push(parts[i]);
		return compressIPv6ZeroRun(expanded);
	}
	/**
	* @typedef {Object} NormalizeIPv6Result
	* @property {string} host - The normalized host.
	* @property {string} [escapedHost] - The escaped host.
	* @property {boolean} isIPV6 - Indicates if the host is an IPv6 address.
	* @property {boolean} [isIPVFuture] - Indicates if the host is an IPvFuture literal.
	* @property {boolean} [error] - Indicates if a bracketed IP literal is malformed.
	*/
	/**
	* Validates and normalizes a bracketed IP literal. Raw zone separators remain
	* accepted for backwards compatibility, while encoded separators and zone
	* contents follow RFC 6874.
	*
	* @param {string} host
	* @returns {NormalizeIPv6Result}
	*/
	function normalizeIPv6(host) {
		const bracketed = host[0] === "[" && host[host.length - 1] === "]";
		if ((host[0] === "[" || host[host.length - 1] === "]") && !bracketed) return {
			host,
			isIPV6: false,
			error: true
		};
		let input = bracketed ? host.slice(1, -1) : host;
		if (bracketed && isIPvFuture(input)) {
			input = input.toLowerCase();
			return {
				host: `[${input}]`,
				escapedHost: input,
				isIPV6: false,
				isIPVFuture: true
			};
		}
		if (findToken(input, ":") < 2) return {
			host,
			isIPV6: false,
			error: bracketed
		};
		let zoneIdentifier = "";
		const zoneSeparator = input.indexOf("%");
		if (zoneSeparator !== -1) {
			const separatorLength = input.slice(zoneSeparator, zoneSeparator + 3).toLowerCase() === "%25" ? 3 : 1;
			zoneIdentifier = input.slice(zoneSeparator + separatorLength);
			if (!isZoneIdentifier(zoneIdentifier)) return {
				host,
				isIPV6: false,
				error: true
			};
			input = input.slice(0, zoneSeparator);
		}
		const address = normalizeIPv6Address(input);
		if (address === void 0) return {
			host,
			isIPV6: false,
			error: true
		};
		return {
			host: address + (zoneIdentifier ? "%" + zoneIdentifier : ""),
			escapedHost: address + (zoneIdentifier ? "%25" + zoneIdentifier : ""),
			isIPV6: true
		};
	}
	/**
	* @param {string} str
	* @param {string} token
	* @returns {number}
	*/
	function findToken(str, token) {
		let ind = 0;
		for (let i = 0; i < str.length; i++) if (str[i] === token) ind++;
		return ind;
	}
	/**
	* @param {string} path
	* @returns {string}
	*
	* @see https://datatracker.ietf.org/doc/html/rfc3986#section-5.2.4
	*/
	function removeDotSegments(path) {
		let input = path;
		const output = [];
		let nextSlash = -1;
		let len = 0;
		while (len = input.length) {
			if (len === 1) {
				if (input === ".") break;
				else if (input === "/") {
					output.push("/");
					break;
				} else {
					output.push(input);
					break;
				}
			} else if (len === 2) {
				if (input[0] === ".") {
					if (input[1] === ".") break;
					else if (input[1] === "/") {
						input = input.slice(2);
						continue;
					}
				} else if (input[0] === "/") {
					if (input[1] === ".") {
						output.push("/");
						break;
					}
				}
			} else if (len === 3) {
				if (input === "/..") {
					if (output.length !== 0) output.pop();
					output.push("/");
					break;
				}
			}
			if (input[0] === ".") {
				if (input[1] === ".") {
					if (input[2] === "/") {
						input = input.slice(3);
						continue;
					}
				} else if (input[1] === "/") {
					input = input.slice(2);
					continue;
				}
			} else if (input[0] === "/") {
				if (input[1] === ".") {
					if (input[2] === "/") {
						input = input.slice(2);
						continue;
					} else if (input[2] === ".") {
						if (input[3] === "/") {
							input = input.slice(3);
							if (output.length !== 0) output.pop();
							continue;
						}
					}
				}
			}
			if ((nextSlash = input.indexOf("/", 1)) === -1) {
				output.push(input);
				break;
			} else {
				output.push(input.slice(0, nextSlash));
				input = input.slice(nextSlash);
			}
		}
		return output.join("");
	}
	/**
	* Removes dot segments from the path of a relative reference (a path that does
	* not start with "/") without changing what it resolves to against any base.
	* Unlike `removeDotSegments`, leading ".." segments that cannot be collapsed
	* are kept, the result never becomes root-relative, and a result that would be
	* empty or start with an empty segment is prefixed with "." (an empty path
	* means "same document" and a leading "//" would introduce an authority).
	*
	* @param {string} path
	* @returns {string}
	*/
	function removeDotSegmentsRelative(path) {
		if (path === "" || path[0] === "/") return removeDotSegments(path);
		const segments = path.split("/");
		const last = segments.length - 1;
		/** @type {string[]} */
		const output = [];
		let trailingDirectory = false;
		for (let i = 0; i <= last; i++) {
			const segment = segments[i];
			if (segment === "." || segment === "..") {
				if (segment === "..") {
					if (output.length !== 0 && output[output.length - 1] !== "..") output.pop();
					else output.push("..");
				}
				trailingDirectory = i === last;
			} else output.push(segment);
		}
		if (trailingDirectory && output[output.length - 1] !== "..") output.push("");
		if (output.length === 0 || output[0] === "" || output[0].includes(":")) output.unshift(".");
		return output.join("/");
	}
	/**
	* Encodes a host according to the RFC 3986 host grammar. Valid IP literals
	* have already been checked by `normalizeIPv6`, so their address separators
	* remain literal. Every other host is a reg-name and may contain only
	* unreserved characters, sub-delimiters, and valid percent escapes.
	*
	* @param {string} host
	* @param {boolean} isIP - true for a validated IPv4/IPv6 host
	* @param {boolean} [allowNonAscii=false] - preserve non-ASCII IRI characters
	* @returns {string}
	*/
	const IP_HOST_DELIMS = {
		"@": "%40",
		"/": "%2F",
		"?": "%3F",
		"#": "%23"
	};
	const IP_HOST_DELIM_RE = /[@/?#]/g;
	function encodeHost(host, isIP, allowNonAscii = false) {
		if (!isIP) {
			if (isLiteralRegName(host)) return host;
			return encodeComponent(host, isRegNameCharacter, allowNonAscii);
		}
		IP_HOST_DELIM_RE.lastIndex = 0;
		return host.replace(IP_HOST_DELIM_RE, (ch) => IP_HOST_DELIMS[ch]);
	}
	/**
	* Normalizes percent escapes and optionally decodes only unreserved ASCII bytes.
	* Reserved delimiters such as `%2F` stay escaped; `%2E` is unreserved.
	*
	* @param {string} input
	* @param {boolean} [decodeUnreserved=false]
	* @returns {string}
	*/
	function normalizePercentEncoding(input, decodeUnreserved = false) {
		if (input.indexOf("%") === -1) return input;
		let output = "";
		for (let i = 0; i < input.length; i++) {
			if (input[i] === "%" && i + 2 < input.length) {
				const hex = input.slice(i + 1, i + 3);
				if (isHexPair(hex)) {
					const normalizedHex = hex.toUpperCase();
					const decoded = String.fromCharCode(parseInt(normalizedHex, 16));
					if (decodeUnreserved && isUnreserved(decoded)) output += decoded;
					else output += "%" + normalizedHex;
					i += 2;
					continue;
				}
			}
			output += input[i];
		}
		return output;
	}
	/** Pre-built `%XX` strings for every byte. Avoids per-call hex math/concat. */
	const BYTE_HEX = new Array(256);
	{
		const HEX_DIGITS = "0123456789ABCDEF";
		for (let i = 0; i < 256; i++) BYTE_HEX[i] = "%" + HEX_DIGITS[i >> 4] + HEX_DIGITS[i & 15];
	}
	/**
	* Mirrors the pass-through set of the deprecated `escape()` global:
	* `A-Z a-z 0-9 * + - . / @ _`. Keeps drop-in semantics for ASCII input.
	*
	* @param {number} cp
	* @returns {boolean}
	*/
	function isEscapeSafe(cp) {
		return cp >= 48 && cp <= 57 || cp >= 65 && cp <= 90 || cp >= 97 && cp <= 122 || cp === 42 || cp === 43 || cp === 45 || cp === 46 || cp === 47 || cp === 64 || cp === 95;
	}
	/**
	* RFC 3986 percent-encode a non-ASCII Unicode code point as UTF-8 bytes.
	* Caller handles the ASCII branch inline for speed.
	*
	* @param {number} cp - Unicode code point (>= 0x80, <= 0x10FFFF)
	* @returns {string}
	*/
	function percentEncodeNonAscii(cp) {
		if (cp < 2048) return BYTE_HEX[192 | cp >> 6] + BYTE_HEX[128 | cp & 63];
		if (cp < 65536) return BYTE_HEX[224 | cp >> 12] + BYTE_HEX[128 | cp >> 6 & 63] + BYTE_HEX[128 | cp & 63];
		return BYTE_HEX[240 | cp >> 18] + BYTE_HEX[128 | cp >> 12 & 63] + BYTE_HEX[128 | cp >> 6 & 63] + BYTE_HEX[128 | cp & 63];
	}
	/**
	* Normalizes path data without turning reserved escapes into live path syntax.
	* Valid escapes are uppercased, raw unsafe characters are escaped, and only
	* unreserved bytes that are not `.` are decoded.
	*
	* @param {string} input
	* @returns {string}
	*/
	function normalizePathEncoding(input) {
		let output = "";
		for (let i = 0; i < input.length; i++) {
			const ch = input[i];
			if (ch === "%" && i + 2 < input.length) {
				const hex = input.slice(i + 1, i + 3);
				if (isHexPair(hex)) {
					const normalizedHex = hex.toUpperCase();
					const decoded = String.fromCharCode(parseInt(normalizedHex, 16));
					if (decoded !== "." && isUnreserved(decoded)) output += decoded;
					else output += "%" + normalizedHex;
					i += 2;
					continue;
				}
			}
			if (isPathCharacter(ch)) output += ch;
			else {
				const code = input.charCodeAt(i);
				if (code < 128) output += isEscapeSafe(code) ? ch : BYTE_HEX[code];
				else if (code < 55296 || code > 57343) output += percentEncodeNonAscii(code);
				else if (code <= 56319 && i + 1 < input.length) {
					const low = input.charCodeAt(i + 1);
					if (low >= 56320 && low <= 57343) {
						output += percentEncodeNonAscii(65536 + (code - 55296 << 10) + (low - 56320));
						i++;
					} else output += percentEncodeNonAscii(65533);
				} else output += percentEncodeNonAscii(65533);
			}
		}
		return output;
	}
	/**
	* Serializes a path without rewriting reserved data. Raw RFC 3986 path
	* characters remain literal, valid escapes are preserved and uppercased, and
	* everything else is UTF-8 percent-encoded. In a path-noscheme, a colon in the
	* first segment must be escaped so the result cannot be parsed as a scheme.
	*
	* @param {string} input
	* @param {boolean} [pathNoScheme=false]
	* @returns {string}
	*/
	function serializePathEncoding(input, pathNoScheme = false) {
		let output = "";
		let firstSegment = pathNoScheme && input[0] !== "/";
		for (let i = 0; i < input.length; i++) {
			const ch = input[i];
			if (ch === "%" && i + 2 < input.length) {
				const hex = input.slice(i + 1, i + 3);
				if (isHexPair(hex)) {
					output += "%" + hex.toUpperCase();
					i += 2;
					continue;
				}
			}
			if (ch === "/") firstSegment = false;
			if (isPathCharacter(ch) && (ch !== ":" || !firstSegment)) output += ch;
			else {
				const code = input.charCodeAt(i);
				if (code < 128) output += BYTE_HEX[code];
				else if (code < 55296 || code > 57343) output += percentEncodeNonAscii(code);
				else if (code <= 56319 && i + 1 < input.length) {
					const low = input.charCodeAt(i + 1);
					if (low >= 56320 && low <= 57343) {
						output += percentEncodeNonAscii(65536 + (code - 55296 << 10) + (low - 56320));
						i++;
					} else output += percentEncodeNonAscii(65533);
				} else output += percentEncodeNonAscii(65533);
			}
		}
		return output;
	}
	/**
	* Normalizes the percent-encoding of a query or fragment component.
	*
	* Like `normalizePathEncoding`, but uses the query/fragment character set
	* (which additionally allows `?`) and decodes `.` since it has no dot-segment
	* meaning outside of a path.
	*
	* @param {string} input
	* @returns {string}
	*/
	function normalizeQueryFragmentEncoding(input) {
		let output = "";
		for (let i = 0; i < input.length; i++) {
			const ch = input[i];
			if (ch === "%" && i + 2 < input.length) {
				const hex = input.slice(i + 1, i + 3);
				if (isHexPair(hex)) {
					const normalizedHex = hex.toUpperCase();
					const decoded = String.fromCharCode(parseInt(normalizedHex, 16));
					if (isUnreserved(decoded)) output += decoded;
					else output += "%" + normalizedHex;
					i += 2;
					continue;
				}
			}
			if (isQueryFragmentCharacter(ch)) output += ch;
			else {
				const code = input.charCodeAt(i);
				if (code < 128) output += isEscapeSafe(code) ? ch : BYTE_HEX[code];
				else if (code < 55296 || code > 57343) output += percentEncodeNonAscii(code);
				else if (code <= 56319 && i + 1 < input.length) {
					const low = input.charCodeAt(i + 1);
					if (low >= 56320 && low <= 57343) {
						output += percentEncodeNonAscii(65536 + (code - 55296 << 10) + (low - 56320));
						i++;
					} else output += percentEncodeNonAscii(65533);
				} else output += percentEncodeNonAscii(65533);
			}
		}
		return output;
	}
	/**
	* Percent-encodes a URI component using its RFC 3986 literal character set.
	* Existing valid escapes are preserved and normalized to uppercase hex.
	*
	* @param {string} input
	* @param {(value: string) => boolean} isAllowed
	* @param {boolean} [allowNonAscii=false]
	* @returns {string}
	*/
	function encodeComponent(input, isAllowed, allowNonAscii = false) {
		let output = "";
		for (let i = 0; i < input.length; i++) {
			const ch = input[i];
			if (ch === "%" && i + 2 < input.length) {
				const hex = input.slice(i + 1, i + 3);
				if (isHexPair(hex)) {
					output += "%" + hex.toUpperCase();
					i += 2;
					continue;
				}
			}
			if (isAllowed(ch)) output += ch;
			else {
				const code = input.charCodeAt(i);
				if (code < 128) output += BYTE_HEX[code];
				else if (code < 55296 || code > 57343) output += allowNonAscii ? ch : percentEncodeNonAscii(code);
				else if (code <= 56319 && i + 1 < input.length) {
					const low = input.charCodeAt(i + 1);
					if (low >= 56320 && low <= 57343) {
						output += allowNonAscii ? ch + input[i + 1] : percentEncodeNonAscii(65536 + (code - 55296 << 10) + (low - 56320));
						i++;
					} else output += allowNonAscii ? "�" : percentEncodeNonAscii(65533);
				} else output += allowNonAscii ? "�" : percentEncodeNonAscii(65533);
			}
		}
		return output;
	}
	/**
	* Encodes userinfo while preserving its RFC 3986 §3.2.1 literal characters.
	* In particular, authority delimiters such as `@`, `/`, `?`, and `#` are data.
	*
	* @param {string} input
	* @returns {string}
	*/
	function encodeUserinfo(input) {
		return encodeComponent(input, isUserinfoCharacter);
	}
	/**
	* Encodes query data using the RFC 3986 §3.4 grammar. A literal `#` must be
	* escaped because it would otherwise begin the fragment component.
	*
	* @param {string} input
	* @returns {string}
	*/
	function encodeQuery(input) {
		return encodeComponent(input, isQueryFragmentCharacter);
	}
	/**
	* Encodes fragment data using the RFC 3986 §3.5 grammar.
	*
	* @param {string} input
	* @returns {string}
	*/
	function encodeFragment(input) {
		return encodeComponent(input, isQueryFragmentCharacter);
	}
	/**
	* Escapes a component while preserving existing valid percent escapes.
	*
	* @param {string} input
	* @returns {string}
	*/
	function escapePreservingEscapes(input) {
		let output = "";
		for (let i = 0; i < input.length; i++) {
			const ch = input[i];
			if (ch === "%" && i + 2 < input.length) {
				const hex = input.slice(i + 1, i + 3);
				if (isHexPair(hex)) {
					output += "%" + hex.toUpperCase();
					i += 2;
					continue;
				}
			}
			const code = input.charCodeAt(i);
			if (code < 128) output += isEscapeSafe(code) ? ch : BYTE_HEX[code];
			else if (code < 55296 || code > 57343) output += percentEncodeNonAscii(code);
			else if (code <= 56319 && i + 1 < input.length) {
				const low = input.charCodeAt(i + 1);
				if (low >= 56320 && low <= 57343) {
					output += percentEncodeNonAscii(65536 + (code - 55296 << 10) + (low - 56320));
					i++;
				} else output += percentEncodeNonAscii(65533);
			} else output += percentEncodeNonAscii(65533);
		}
		return output;
	}
	/**
	* Rebuilds the bracketed form of a zoned IPv6 authority from the current
	* `component.host` and its zone identifier (`component.ipv6Zone`), but only
	* when they are consistent and describe a real zoned IPv6 literal that
	* normalizes back to `component.host`. This validates the zone on use, so a
	* caller-supplied `ipv6Zone` that does not match the host (or a host
	* reassigned after `parse`) is never trusted and recomposition falls back to
	* the normal path.
	*
	* @param {import('../types/index').URIComponent} component
	* @returns {string|undefined}
	*/
	function recomposeZonedIPv6Host(component) {
		const zone = component.ipv6Zone;
		if (zone === void 0) return void 0;
		const host = component.host;
		const separator = host.indexOf("%");
		if (separator === -1) return void 0;
		const escaped = host.slice(0, separator) + "%25" + zone;
		const derived = normalizeIPv6("[" + escaped + "]");
		if (derived.isIPV6 === true && derived.host === host) return "[" + escaped + "]";
	}
	/**
	* @param {import('../types/index').URIComponent} component
	* @param {boolean} [allowNonAscii=false] - preserve non-ASCII IRI characters
	* @returns {string|undefined}
	*/
	function recomposeAuthority(component, allowNonAscii = false) {
		const uriTokens = [];
		if (component.userinfo !== void 0) {
			uriTokens.push(encodeUserinfo(component.userinfo));
			uriTokens.push("@");
		}
		if (component.host !== void 0) {
			let host = component.host;
			if (!isIPv4(host)) {
				const zonedHost = recomposeZonedIPv6Host(component);
				if (zonedHost !== void 0) host = zonedHost;
				else {
					let ipV6res = normalizeIPv6(host);
					if (ipV6res.isIPV6 !== true && ipV6res.isIPVFuture !== true) {
						host = normalizePercentEncoding(host, true);
						ipV6res = normalizeIPv6(host);
					}
					if (ipV6res.isIPV6 === true || ipV6res.isIPVFuture === true) host = `[${ipV6res.escapedHost}]`;
					else host = encodeHost(host, false, allowNonAscii);
				}
			}
			uriTokens.push(host);
		}
		if (typeof component.port === "number" || typeof component.port === "string") {
			const port = String(component.port);
			if (!isPort(port)) throw new TypeError("URI port is malformed.");
			uriTokens.push(":");
			uriTokens.push(port);
		}
		return uriTokens.length ? uriTokens.join("") : void 0;
	}
	module.exports = {
		BYTE_HEX,
		percentEncodeNonAscii,
		nonSimpleDomain,
		nonSimpleMailtoDomain,
		recomposeAuthority,
		encodeHost,
		normalizePercentEncoding,
		normalizePathEncoding,
		serializePathEncoding,
		normalizeQueryFragmentEncoding,
		encodeUserinfo,
		encodeQuery,
		encodeFragment,
		escapePreservingEscapes,
		removeDotSegments,
		removeDotSegmentsRelative,
		isIPv4,
		isUUID,
		normalizeIPv6,
		stringArrayToHexStripped
	};
}));
// ../../node_modules/fast-uri/lib/schemes.js
var require_schemes = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { isUUID, BYTE_HEX, percentEncodeNonAscii, nonSimpleMailtoDomain } = require_utils();
	const URN_REG = /^([\da-z][\d\-a-z]{0,31}):((?:[\w!$'()*+,\-./:;=@]|%[\da-f]{2})+)$/iu;
	const supportedSchemeNames = [
		"http",
		"https",
		"ws",
		"wss",
		"urn",
		"urn:uuid",
		"mailto"
	];
	/** @typedef {supportedSchemeNames[number]} SchemeName */
	/**
	* @param {string} name
	* @returns {name is SchemeName}
	*/
	function isValidSchemeName(name) {
		return supportedSchemeNames.indexOf(name) !== -1;
	}
	/**
	* @callback SchemeFn
	* @param {import('../types/index').URIComponent} component
	* @param {import('../types/index').Options} options
	* @returns {import('../types/index').URIComponent}
	*/
	/**
	* @typedef {Object} SchemeHandler
	* @property {SchemeName} scheme - The scheme name.
	* @property {boolean} [domainHost] - Indicates if the scheme supports domain hosts.
	* @property {SchemeFn} parse - Function to parse the URI component for this scheme.
	* @property {SchemeFn} serialize - Function to serialize the URI component for this scheme.
	* @property {boolean} [skipNormalize] - Indicates if normalization should be skipped for this scheme.
	* @property {boolean} [absolutePath] - Indicates if the scheme uses absolute paths.
	* @property {boolean} [unicodeSupport] - Indicates if the scheme supports Unicode.
	*/
	/**
	* @param {import('../types/index').URIComponent} wsComponent
	* @returns {boolean}
	*/
	function wsIsSecure(wsComponent) {
		if (wsComponent.secure === true) return true;
		else if (wsComponent.secure === false) return false;
		else if (wsComponent.scheme) return wsComponent.scheme.length === 3 && (wsComponent.scheme[0] === "w" || wsComponent.scheme[0] === "W") && (wsComponent.scheme[1] === "s" || wsComponent.scheme[1] === "S") && (wsComponent.scheme[2] === "s" || wsComponent.scheme[2] === "S");
		else return false;
	}
	/** @type {SchemeFn} */
	function httpParse(component) {
		if (!component.host) component.error = component.error || "HTTP URIs must have a host.";
		return component;
	}
	/** @type {SchemeFn} */
	function httpSerialize(component) {
		const secure = String(component.scheme).toLowerCase() === "https";
		if (component.port === (secure ? 443 : 80) || component.port === "") component.port = void 0;
		if (!component.path) component.path = "/";
		return component;
	}
	/** @type {SchemeFn} */
	function wsParse(wsComponent) {
		wsComponent.secure = wsIsSecure(wsComponent);
		wsComponent.resourceName = (wsComponent.path || "/") + (wsComponent.query ? "?" + wsComponent.query : "");
		wsComponent.path = void 0;
		wsComponent.query = void 0;
		return wsComponent;
	}
	/** @type {SchemeFn} */
	function wsSerialize(wsComponent) {
		if (wsComponent.port === (wsIsSecure(wsComponent) ? 443 : 80) || wsComponent.port === "") wsComponent.port = void 0;
		if (typeof wsComponent.secure === "boolean") {
			wsComponent.scheme = wsComponent.secure ? "wss" : "ws";
			wsComponent.secure = void 0;
		}
		if (wsComponent.resourceName) {
			const queryIndex = wsComponent.resourceName.indexOf("?");
			const path = queryIndex === -1 ? wsComponent.resourceName : wsComponent.resourceName.slice(0, queryIndex);
			wsComponent.path = path && path !== "/" ? path : void 0;
			wsComponent.query = queryIndex === -1 ? void 0 : wsComponent.resourceName.slice(queryIndex + 1);
			wsComponent.resourceName = void 0;
		}
		wsComponent.fragment = void 0;
		return wsComponent;
	}
	/** @type {SchemeFn} */
	function urnParse(urnComponent, options) {
		if (!urnComponent.path) {
			urnComponent.error = "URN can not be parsed";
			return urnComponent;
		}
		const matches = urnComponent.path.match(URN_REG);
		if (matches && matches[0] === urnComponent.path) {
			const scheme = options.scheme || urnComponent.scheme || "urn";
			urnComponent.nid = matches[1].toLowerCase();
			urnComponent.nss = matches[2];
			const schemeHandler = getSchemeHandler(`${scheme}:${options.nid || urnComponent.nid}`);
			urnComponent.path = void 0;
			if (schemeHandler) urnComponent = schemeHandler.parse(urnComponent, options);
		} else urnComponent.error = urnComponent.error || "URN can not be parsed.";
		return urnComponent;
	}
	/** @type {SchemeFn} */
	function urnSerialize(urnComponent, options) {
		if (urnComponent.nid === void 0) throw new Error("URN without nid cannot be serialized");
		const scheme = options.scheme || urnComponent.scheme || "urn";
		const nid = urnComponent.nid.toLowerCase();
		const schemeHandler = getSchemeHandler(`${scheme}:${options.nid || nid}`);
		if (schemeHandler) urnComponent = schemeHandler.serialize(urnComponent, options);
		const uriComponent = urnComponent;
		const nss = urnComponent.nss;
		uriComponent.path = `${nid || options.nid}:${nss}`;
		options.skipEscape = true;
		return uriComponent;
	}
	/** @type {SchemeFn} */
	function urnuuidParse(urnComponent, options) {
		const uuidComponent = urnComponent;
		uuidComponent.uuid = uuidComponent.nss;
		uuidComponent.nss = void 0;
		if (!options.tolerant && (!uuidComponent.uuid || !isUUID(uuidComponent.uuid))) uuidComponent.error = uuidComponent.error || "UUID is not valid.";
		return uuidComponent;
	}
	/** @type {SchemeFn} */
	function urnuuidSerialize(uuidComponent) {
		const urnComponent = uuidComponent;
		urnComponent.nss = (uuidComponent.uuid || "").toLowerCase();
		return urnComponent;
	}
	const http = {
		scheme: "http",
		domainHost: true,
		parse: httpParse,
		serialize: httpSerialize
	};
	const https = {
		scheme: "https",
		domainHost: http.domainHost,
		parse: httpParse,
		serialize: httpSerialize
	};
	const ws = {
		scheme: "ws",
		domainHost: true,
		parse: wsParse,
		serialize: wsSerialize
	};
	const wss = {
		scheme: "wss",
		domainHost: ws.domainHost,
		parse: ws.parse,
		serialize: ws.serialize
	};
	const urn = {
		scheme: "urn",
		parse: urnParse,
		serialize: urnSerialize,
		skipNormalize: true,
		absolutePath: true
	};
	const urnuuid = {
		scheme: "urn:uuid",
		parse: urnuuidParse,
		serialize: urnuuidSerialize,
		skipNormalize: true
	};
	/**
	* Allow-sets for `encodeWithAllow`, each a `{ all, table, allowNonAscii }`
	* descriptor built by `allowSet`:
	*
	* - `LOCAL_PART` is the intersection of upstream uri-js's VCHAR and
	*   NOT_PATH_NOSCHEME, minus ",": the serializer joins recipients with "," and
	*   `mailtoParse` splits the path on it, so a comma left literal inside a local
	*   part would silently become a recipient delimiter.
	* - `HFNAME` is the qchar allow-set used for header names/values.
	* - `DTEXT` is RFC 6068 dtext-no-obs restricted to characters that are also
	*   safe in a URI path; `DTEXT_IRI` additionally permits non-ASCII for
	*   `unicodeSupport`.
	*/
	const LOCAL_PART_ALLOWED = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~!$'()*+=";
	const HFNAME_ALLOWED = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~!$'()*+,;:@";
	const DTEXT_ALLOWED = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~!$'()*+;:";
	/**
	* @typedef {Object} AllowSet
	* @property {RegExp} all - matches a whole string needing no encoding at all.
	* @property {Uint8Array} table - per-ASCII-code allow lookup for the slow path.
	* @property {boolean} allowNonAscii - pass non-ASCII code points through (IRI).
	*/
	/**
	* `all` deliberately excludes "%" and (for the IRI variant) surrogates, so any
	* input needing escape normalization or surrogate repair falls to the slow path.
	*
	* @param {string} chars
	* @param {boolean} [allowNonAscii=false]
	* @returns {AllowSet}
	*/
	function allowSet(chars, allowNonAscii = false) {
		const table = /* @__PURE__ */ new Uint8Array(128);
		for (let i = 0; i < chars.length; i++) table[chars.charCodeAt(i)] = 1;
		const escaped = chars.replace(/[\\\]^-]/gu, "\\$&");
		const cls = allowNonAscii ? `[${escaped}]|[^\\0-\\x7F\\uD800-\\uDFFF]` : `[${escaped}]`;
		return {
			all: new RegExp(`^(?:${cls})*$`, "u"),
			table,
			allowNonAscii
		};
	}
	const LOCAL_PART = allowSet(LOCAL_PART_ALLOWED);
	const HFNAME = allowSet(HFNAME_ALLOWED);
	const DTEXT = allowSet(DTEXT_ALLOWED);
	const DTEXT_IRI = allowSet(DTEXT_ALLOWED, true);
	const HEX_PAIR = /^[\da-f]{2}$/iu;
	const MAILTO_DOMAIN_LITERAL = /^\[[\x21-\x5A\x5E-\x7E]*\]$/u;
	const MAILTO_DOMAIN_ERROR = "URI mailto has an invalid recipient domain.";
	const MAILTO_AUTHORITY_ERROR = "URI mailto must not have an authority component.";
	const HAS_SURROGATE = /[\uD800-\uDFFF]/u;
	/**
	* @param {string} str
	* @returns {string}
	*/
	function decodeHex(str) {
		if (typeof str !== "string" || str.indexOf("%") === -1) return str;
		try {
			return decodeURIComponent(str);
		} catch {
			return str;
		}
	}
	/**
	* Replaces lone surrogates with U+FFFD, leaving valid pairs intact. Only called
	* when `HAS_SURROGATE` matched, so the scan cost is not on the common path.
	* (`String.prototype.toWellFormed` would do this natively but is Node 20+.)
	*
	* @param {string} input
	* @returns {string}
	*/
	function replaceLoneSurrogates(input) {
		let result = "";
		for (let i = 0; i < input.length; i++) {
			const code = input.charCodeAt(i);
			if (code >= 55296 && code <= 56319 && i + 1 < input.length) {
				const low = input.charCodeAt(i + 1);
				if (low >= 56320 && low <= 57343) {
					result += input[i] + input[i + 1];
					i++;
					continue;
				}
			}
			result += code >= 55296 && code <= 57343 ? "�" : input[i];
		}
		return result;
	}
	/**
	* Percent-encodes everything outside `set`, preserving existing valid escapes
	* (uppercased) and repairing lone surrogates.
	*
	* ASCII uses `BYTE_HEX` rather than `encodeURIComponent`. That is equivalent
	* only because every character `encodeURIComponent` leaves unescaped
	* (`A-Za-z0-9-_.!~*'()`) is present in all of the allow-sets above, so no such
	* character ever reaches the encode branch. Re-check if a set is narrowed.
	*
	* @param {string} input
	* @param {AllowSet} set
	* @returns {string}
	*/
	function encodeWithAllow(input, set) {
		if (set.all.test(input)) return input;
		const table = set.table;
		let result = "";
		for (let i = 0; i < input.length; i++) {
			const code = input.charCodeAt(i);
			if (code < 128) {
				if (table[code] === 1) result += input[i];
				else if (code === 37 && i + 2 < input.length && HEX_PAIR.test(input.slice(i + 1, i + 3))) {
					result += "%" + input.slice(i + 1, i + 3).toUpperCase();
					i += 2;
				} else result += BYTE_HEX[code];
				continue;
			}
			if (code < 55296 || code > 57343) {
				result += set.allowNonAscii ? input[i] : percentEncodeNonAscii(code);
				continue;
			}
			if (code <= 56319 && i + 1 < input.length) {
				const low = input.charCodeAt(i + 1);
				if (low >= 56320 && low <= 57343) {
					result += set.allowNonAscii ? input[i] + input[i + 1] : percentEncodeNonAscii(65536 + (code - 55296 << 10) + (low - 56320));
					i++;
					continue;
				}
			}
			result += set.allowNonAscii ? "�" : percentEncodeNonAscii(65533);
		}
		return result;
	}
	/**
	* @param {string} domain
	* @param {import('../types/index').Options} [options]
	* @param {{error?:string}} [component]
	* @returns {string}
	*/
	function mailtoNormalizeDomain(domain, options, component) {
		const normalizedDomain = String(domain).toLowerCase();
		if (MAILTO_DOMAIN_LITERAL.test(normalizedDomain)) return normalizedDomain;
		if (normalizedDomain !== "" && !nonSimpleMailtoDomain(normalizedDomain)) return normalizedDomain;
		try {
			const parsedDomain = new URL("http://" + normalizedDomain);
			if (parsedDomain.username || parsedDomain.password || parsedDomain.port || parsedDomain.pathname !== "/" || parsedDomain.search || parsedDomain.hash || !parsedDomain.hostname) throw new Error(MAILTO_DOMAIN_ERROR);
			return options && options.unicodeSupport ? normalizedDomain : parsedDomain.hostname;
		} catch {
			if (component) component.error = component.error || MAILTO_DOMAIN_ERROR;
			return normalizedDomain;
		}
	}
	/**
	* Percent-encodes everything in a recipient domain that is not `dtext-no-obs`
	* (RFC 6068). Serialize-only: `mailtoNormalizeDomain` returns the domain
	* verbatim when validation fails, and `MAILTO_DOMAIN_LITERAL` accepts the full
	* RFC 5321 dcontent range (which includes "?", "#", "&" and "/"), so without
	* this an attacker-supplied recipient could inject header fields or a fragment
	* into the serialized URI. `mailtoParse` deliberately reports the raw domain
	* instead, so it must not use this.
	* @param {string} domain
	* @param {import('../types/index').Options} [options]
	* @returns {string}
	*/
	function mailtoEncodeDomain(domain, options) {
		const set = options && options.unicodeSupport ? DTEXT_IRI : DTEXT;
		if (domain.length > 1 && domain[0] === "[" && domain[domain.length - 1] === "]") return "[" + encodeWithAllow(domain.slice(1, -1), set) + "]";
		return encodeWithAllow(domain, set);
	}
	/**
	* @param {import('../types/index').URIComponent} component
	* @param {import('../types/index').Options} options
	* @returns {import('../types/index').URIComponent}
	*/
	function mailtoParse(component, options) {
		const mailtoComponent = component;
		let rawPath = mailtoComponent.path;
		let rawQuery = mailtoComponent.query;
		if (rawPath && HAS_SURROGATE.test(rawPath)) rawPath = replaceLoneSurrogates(rawPath);
		if (rawQuery && HAS_SURROGATE.test(rawQuery)) rawQuery = replaceLoneSurrogates(rawQuery);
		const to = rawPath ? rawPath.indexOf(",") === -1 ? [rawPath] : rawPath.split(",") : [];
		mailtoComponent.path = void 0;
		if (rawQuery) {
			/** @type {Record<string,string>|null} */
			let headers = null;
			let start = 0;
			while (start <= rawQuery.length) {
				let end = rawQuery.indexOf("&", start);
				if (end === -1) end = rawQuery.length;
				const token = rawQuery.slice(start, end);
				start = end + 1;
				const eqIdx = token.indexOf("=");
				if (eqIdx !== token.lastIndexOf("=")) {
					mailtoComponent.error = mailtoComponent.error || "URI mailto has malformed header fields.";
					continue;
				}
				const name = decodeHex(eqIdx === -1 ? token : token.slice(0, eqIdx));
				const normalizedName = name.toLowerCase();
				const value = eqIdx === -1 ? "" : token.slice(eqIdx + 1);
				if (normalizedName === "to") {
					const addrs = value.split(",");
					for (let j = 0; j < addrs.length; j++) to.push(addrs[j]);
					continue;
				}
				if (normalizedName === "subject") {
					mailtoComponent.subject = decodeHex(value);
					continue;
				}
				if (normalizedName === "body") {
					mailtoComponent.body = decodeHex(value);
					continue;
				}
				if (headers === null) headers = Object.create(null);
				headers[name] = decodeHex(value);
			}
			if (headers !== null) mailtoComponent.headers = headers;
		}
		mailtoComponent.query = void 0;
		if (to.length > 0 && (mailtoComponent.userinfo !== void 0 || mailtoComponent.host !== void 0 || mailtoComponent.port !== void 0)) {
			mailtoComponent.userinfo = void 0;
			mailtoComponent.host = void 0;
			mailtoComponent.port = void 0;
			mailtoComponent.error = mailtoComponent.error || MAILTO_AUTHORITY_ERROR;
		}
		for (let i = 0; i < to.length; i++) {
			const rawAddr = to[i];
			const atIdx = rawAddr.lastIndexOf("@");
			if (atIdx < 0) {
				mailtoComponent.error = mailtoComponent.error || MAILTO_DOMAIN_ERROR;
				to[i] = decodeHex(rawAddr);
				continue;
			}
			const local = decodeHex(rawAddr.slice(0, atIdx));
			const domain = mailtoNormalizeDomain(decodeHex(rawAddr.slice(atIdx + 1)), options, mailtoComponent);
			to[i] = local + "@" + domain;
		}
		if (to.length) mailtoComponent.to = to;
		return mailtoComponent;
	}
	/**
	* Encodes a decoded mailto header name. Unlike `encodeWithAllow`, a percent
	* sign is always data here, even when followed by two hex digits. Preserving
	* such a sequence as an existing escape would decode the name again on the
	* next parse and could turn a generic header into `to`, `subject`, or `body`.
	* @param {string} name
	* @returns {string}
	*/
	function mailtoEncodeHeaderName(name) {
		return encodeWithAllow(name.replace(/%/gu, "%25"), HFNAME);
	}
	/**
	* @param {import('../types/index').URIComponent} component
	* @param {import('../types/index').Options} options
	* @returns {import('../types/index').URIComponent}
	*/
	function mailtoSerialize(component, options) {
		const mailtoComponent = component;
		const to = Array.isArray(mailtoComponent.to) ? mailtoComponent.to.slice() : [];
		const sourceHeaders = mailtoComponent.headers && typeof mailtoComponent.headers === "object" ? Object.assign(Object.create(null), mailtoComponent.headers) : Object.create(null);
		const headers = Object.create(null);
		for (const name in sourceHeaders) {
			const normalizedName = name.toLowerCase();
			if (normalizedName === "to") {
				const addrs = String(sourceHeaders[name]).split(",");
				for (let i = 0; i < addrs.length; i++) to.push(addrs[i]);
			} else if (normalizedName === "subject" || normalizedName === "body") headers[normalizedName] = sourceHeaders[name];
			else headers[name] = sourceHeaders[name];
		}
		if (mailtoComponent.subject !== void 0) headers.subject = mailtoComponent.subject;
		if (mailtoComponent.body !== void 0) headers.body = mailtoComponent.body;
		mailtoComponent.headers = headers;
		if (to.length) {
			mailtoComponent.userinfo = void 0;
			mailtoComponent.host = void 0;
			mailtoComponent.port = void 0;
			for (let i = 0; i < to.length; i++) {
				const addr = String(to[i]);
				const atIdx = addr.lastIndexOf("@");
				const rawLocal = atIdx >= 0 ? addr.slice(0, atIdx) : addr;
				const rawDomain = atIdx >= 0 ? addr.slice(atIdx + 1) : "";
				const local = encodeWithAllow(rawLocal, LOCAL_PART);
				const normalizedDomain = mailtoNormalizeDomain(decodeHex(rawDomain), options);
				to[i] = local + "@" + mailtoEncodeDomain(normalizedDomain, options);
			}
			mailtoComponent.path = to.join(",");
			options.skipEscape = true;
		} else mailtoComponent.path = void 0;
		let query = "";
		let count = 0;
		for (const name in headers) {
			if (count++ !== 0) query += "&";
			query += mailtoEncodeHeaderName(name) + "=" + encodeWithAllow(String(headers[name]), HFNAME);
		}
		if (count !== 0) mailtoComponent.query = query;
		else mailtoComponent.headers = void 0;
		return mailtoComponent;
	}
	const SCHEMES = {
		http,
		https,
		ws,
		wss,
		urn,
		"urn:uuid": urnuuid,
		mailto: {
			scheme: "mailto",
			parse: mailtoParse,
			serialize: mailtoSerialize,
			domainHost: false,
			unicodeSupport: true,
			skipNormalize: true,
			absolutePath: true
		}
	};
	Object.setPrototypeOf(SCHEMES, null);
	/**
	* @param {string|undefined} scheme
	* @returns {SchemeHandler|undefined}
	*/
	function getSchemeHandler(scheme) {
		return scheme && (SCHEMES[scheme] || SCHEMES[scheme.toLowerCase()]) || void 0;
	}
	module.exports = {
		wsIsSecure,
		SCHEMES,
		isValidSchemeName,
		getSchemeHandler
	};
}));
// ../../node_modules/fast-uri/index.js
var require_fast_uri = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { normalizeIPv6, removeDotSegments, removeDotSegmentsRelative, recomposeAuthority, normalizePercentEncoding, normalizePathEncoding, serializePathEncoding, normalizeQueryFragmentEncoding, encodeQuery, encodeFragment, encodeHost, isIPv4, nonSimpleDomain } = require_utils();
	const { SCHEMES, getSchemeHandler } = require_schemes();
	const VALID_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*$/u;
	const MALFORMED_SCHEME_ERROR = "URI scheme is malformed.";
	const MALFORMED_HOST_ERROR = "URI host is malformed.";
	const FORBIDDEN_DOMAIN_HOST_CHARACTER = /[\0-\x20"#/:<>?@[\\\]^`{|}\x7F]/u;
	/**
	* RFC 3986 section 3.1 does not allow percent-encoding in a scheme, so the
	* scheme is validated as-is and never decoded. Decoding would let inert input
	* such as `%6Aavascript:` become a live `javascript:` scheme.
	*
	* @param {string} scheme
	* @returns {string}
	*/
	function validateScheme(scheme) {
		const stringScheme = String(scheme);
		if (!VALID_SCHEME.test(stringScheme)) throw new TypeError(MALFORMED_SCHEME_ERROR);
		return stringScheme;
	}
	/**
	* @template {import('./types/index').URIComponent|string} T
	* @param {T} uri
	* @param {import('./types/index').Options} [options]
	* @returns {T}
	*/
	function normalize(uri, options) {
		if (typeof uri === "string") uri = normalizeString(uri, options);
		else if (typeof uri === "object") uri = parse(serialize(uri, options), options);
		return uri;
	}
	/**
	* @param {string} baseURI
	* @param {string} relativeURI
	* @param {import('./types/index').Options} [options]
	* @returns {string}
	*/
	function resolve(baseURI, relativeURI, options) {
		const schemelessOptions = options ? Object.assign({ scheme: "null" }, options) : { scheme: "null" };
		const { parsed: baseParsed, malformedAuthorityOrPort: baseMalformed, malformedReferenceEdge: baseMalformedReferenceEdge, malformedPercentEncoding: baseMalformedPercentEncoding, malformedSchemeSpecific: baseMalformedSchemeSpecific, malformedHost: baseMalformedHost, malformedScheme: baseMalformedScheme } = parseWithStatus(baseURI, schemelessOptions);
		const { parsed: relativeParsed, malformedAuthorityOrPort: relativeMalformed, malformedReferenceEdge: relativeMalformedReferenceEdge, malformedPercentEncoding: relativeMalformedPercentEncoding, malformedSchemeSpecific: relativeMalformedSchemeSpecific, malformedHost: relativeMalformedHost, malformedScheme: relativeMalformedScheme } = parseWithStatus(relativeURI, schemelessOptions);
		if (baseMalformed || relativeMalformed || baseMalformedReferenceEdge || relativeMalformedReferenceEdge || baseMalformedPercentEncoding || relativeMalformedPercentEncoding || baseMalformedSchemeSpecific || relativeMalformedSchemeSpecific || baseMalformedHost || relativeMalformedHost || baseMalformedScheme || relativeMalformedScheme) throw new Error(baseParsed.error || relativeParsed.error || "URI is malformed.");
		const resolved = resolveComponent(baseParsed, relativeParsed, schemelessOptions, true);
		const resolvedSchemeHandler = getSchemeHandler(options && options.scheme || resolved.scheme);
		const resolvedHost = resolved.host;
		if ((resolved.scheme === "http" || resolved.scheme === "https") && !resolvedHost) throw new Error("HTTP URIs must have a host.");
		const resolvedHostIsIP = resolvedHost !== void 0 && resolvedHost !== "" && (isIPv4(resolvedHost) || normalizeIPv6(resolvedHost).isIPV6);
		if (hasForbiddenDomainHost(resolved, options || {}, resolvedSchemeHandler, resolvedHostIsIP)) throw new Error(MALFORMED_HOST_ERROR);
		canonicalizeHost(resolved, options || {}, resolvedSchemeHandler, resolvedHostIsIP);
		const encodedASCIIHost = resolvedHost && resolvedHost.indexOf("%") !== -1 && !/\P{ASCII}/u.test(resolvedHost);
		if (resolved.error && !encodedASCIIHost) throw new Error(resolved.error);
		schemelessOptions.skipEscape = true;
		if (resolvedSchemeHandler && resolvedSchemeHandler.absolutePath) schemelessOptions.absolutePath = true;
		return serialize(resolved, schemelessOptions);
	}
	/**
	* Copies a host component together with its parse-time zone identifier (if
	* any), so downstream recomposition does not re-derive an IPv6 zone from the
	* ambiguous single-"%" component form. The zone is validated on use by
	* `recomposeAuthority` rather than blindly trusted.
	*
	* @param {import('./types/index').URIComponent} target
	* @param {import('./types/index').URIComponent} source
	*/
	function copyHost(target, source) {
		target.host = source.host;
		if (source.ipv6Zone !== void 0) target.ipv6Zone = source.ipv6Zone;
	}
	/**
	* @param {import ('./types/index').URIComponent} base
	* @param {import ('./types/index').URIComponent} relative
	* @param {import('./types/index').Options} [options]
	* @param {boolean} [skipNormalization=false]
	* @returns {import ('./types/index').URIComponent}
	*/
	function resolveComponent(base, relative, options, skipNormalization) {
		/** @type {import('./types/index').URIComponent} */
		const target = {};
		if (!skipNormalization) {
			base = parse(serialize(base, options), options);
			relative = parse(serialize(relative, options), options);
		}
		options = options || {};
		if (!options.tolerant && relative.scheme) {
			target.scheme = relative.scheme;
			target.userinfo = relative.userinfo;
			copyHost(target, relative);
			target.port = relative.port;
			const relativeSchemeHandler = getSchemeHandler(relative.scheme);
			target.path = relativeSchemeHandler && relativeSchemeHandler.absolutePath ? relative.path || "" : removeDotSegments(relative.path || "");
			target.query = relative.query;
		} else {
			if (relative.userinfo !== void 0 || relative.host !== void 0 || relative.port !== void 0) {
				target.userinfo = relative.userinfo;
				copyHost(target, relative);
				target.port = relative.port;
				target.path = removeDotSegments(relative.path || "");
				target.query = relative.query;
			} else {
				if (!relative.path) {
					target.path = base.path;
					if (relative.query !== void 0) target.query = relative.query;
					else target.query = base.query;
				} else {
					if (relative.path[0] === "/") target.path = removeDotSegments(relative.path);
					else {
						const baseHasAuthority = base.userinfo !== void 0 || base.host !== void 0 || base.port !== void 0;
						if (baseHasAuthority && !base.path) target.path = "/" + relative.path;
						else if (!base.path) target.path = relative.path;
						else target.path = base.path.slice(0, base.path.lastIndexOf("/") + 1) + relative.path;
						target.path = base.scheme === void 0 && !baseHasAuthority && target.path[0] !== "/" ? removeDotSegmentsRelative(target.path) : removeDotSegments(target.path);
					}
					target.query = relative.query;
				}
				target.userinfo = base.userinfo;
				copyHost(target, base);
				target.port = base.port;
			}
			target.scheme = base.scheme;
		}
		target.fragment = relative.fragment;
		return target;
	}
	/**
	* @param {import ('./types/index').URIComponent|string} uriA
	* @param {import ('./types/index').URIComponent|string} uriB
	* @param {import ('./types/index').Options} options
	* @returns {boolean}
	*/
	function equal(uriA, uriB, options) {
		const normalizedA = normalizeComparableURI(uriA, options);
		const normalizedB = normalizeComparableURI(uriB, options);
		return normalizedA !== void 0 && normalizedB !== void 0 && normalizedA === normalizedB;
	}
	/**
	* @param {Readonly<import('./types/index').URIComponent>} cmpts
	* @param {import('./types/index').Options} [opts]
	* @returns {string}
	*/
	function serialize(cmpts, opts) {
		const component = {
			host: cmpts.host,
			ipv6Zone: cmpts.ipv6Zone,
			scheme: cmpts.scheme,
			userinfo: cmpts.userinfo,
			port: cmpts.port,
			path: cmpts.path,
			query: cmpts.query,
			nid: cmpts.nid,
			nss: cmpts.nss,
			uuid: cmpts.uuid,
			fragment: cmpts.fragment,
			reference: cmpts.reference,
			resourceName: cmpts.resourceName,
			secure: cmpts.secure,
			to: cmpts.to,
			subject: cmpts.subject,
			body: cmpts.body,
			headers: cmpts.headers,
			error: ""
		};
		const options = Object.assign({}, opts);
		const uriTokens = [];
		if (component.scheme) component.scheme = validateScheme(component.scheme);
		const schemeHandler = getSchemeHandler(options.scheme || component.scheme);
		if (schemeHandler && schemeHandler.serialize) schemeHandler.serialize(component, options);
		const hasAuthority = component.userinfo !== void 0 || component.host !== void 0 || component.port !== void 0;
		const schemelessReference = (component.scheme === void 0 || options.reference === "suffix") && !hasAuthority;
		const pathNoScheme = !options.skipEscape && schemelessReference;
		if (component.path !== void 0) {
			if (!options.skipEscape) component.path = serializePathEncoding(component.path, pathNoScheme);
			else component.path = normalizePercentEncoding(component.path);
		}
		if (options.reference !== "suffix" && component.scheme) {
			component.scheme = validateScheme(component.scheme);
			uriTokens.push(component.scheme, ":");
		}
		const allowNonAsciiHost = options.unicodeSupport === true || Boolean(schemeHandler && schemeHandler.unicodeSupport);
		const authority = recomposeAuthority(component, allowNonAsciiHost);
		if (authority !== void 0) {
			if (options.reference !== "suffix") uriTokens.push("//");
			uriTokens.push(authority);
			if (component.path && component.path[0] !== "/") uriTokens.push("/");
		}
		if (component.path !== void 0) {
			let s = component.path;
			if (!options.absolutePath && (!schemeHandler || !schemeHandler.absolutePath)) s = schemelessReference && s[0] !== "/" ? removeDotSegmentsRelative(s) : removeDotSegments(s);
			if (schemelessReference) s = serializePathEncoding(s, true);
			if (authority === void 0 && s[0] === "/" && s[1] === "/") s = "/%2F" + s.slice(2);
			uriTokens.push(s);
		}
		if (component.query !== void 0) uriTokens.push("?", encodeQuery(component.query));
		if (component.fragment !== void 0) uriTokens.push("#", encodeFragment(component.fragment));
		return uriTokens.join("");
	}
	const URI_PARSE = /^(?:([^#/:?]+):)?(?:\/\/((?:([^#/?@]*)@)?(\[[^#/?\]]+\]|[^#/:?]*)(?::(\d*))?))?([^#?]*)(?:\?([^#]*))?(?:#((?:.|[\n\r])*))?/u;
	const AUTHORITY_PREFIX = /^(?:[^#/:?]+:)?\/\/([^/?#]*)/;
	const AUTHORITY_INTRODUCER_REGION = /^(?:[^#/:?]+:)?([/\\\t\n\r]*)/;
	/**
	* @param {import('./types/index').URIComponent} parsed
	* @param {RegExpMatchArray} matches
	* @returns {string|undefined}
	*/
	function getParseError(parsed, matches) {
		if (matches[2] !== void 0 && parsed.path && parsed.path[0] !== "/") return "URI path must start with \"/\" when authority is present.";
		if (typeof parsed.port === "number" && (parsed.port < 0 || parsed.port > 65535)) return "URI port is malformed.";
	}
	/**
	* Checks percent syntax without decoding the represented octets. RFC 3986
	* percent-encoding is byte-oriented, so sequences such as `%FF` are valid even
	* though they are not independently valid UTF-8.
	*
	* @param {string|undefined} component
	* @returns {boolean}
	*/
	function hasMalformedPercentEncoding(component) {
		if (component === void 0) return false;
		let percent = component.indexOf("%");
		while (percent !== -1) {
			if (percent + 2 >= component.length || !/^[\da-f]{2}$/iu.test(component.slice(percent + 1, percent + 3))) return true;
			percent = component.indexOf("%", percent + 3);
		}
		return false;
	}
	/**
	* Whether the host is a bracketed IP literal (RFC 3986 `IP-literal`).
	* An unterminated `[` is not a literal, so it must still be validated as a
	* reg-name instead of being waved through as an IP.
	*
	* @param {string} host
	* @returns {boolean}
	*/
	function isIPLiteral(host) {
		return host[0] === "[" && host[host.length - 1] === "]";
	}
	/**
	* @param {RegExpMatchArray} matches
	* @returns {boolean}
	*/
	function hasMalformedComponentPercentEncoding(matches) {
		const host = matches[4];
		return hasMalformedPercentEncoding(matches[3]) || host !== void 0 && !isIPLiteral(host) && hasMalformedPercentEncoding(host) || hasMalformedPercentEncoding(matches[6]) || hasMalformedPercentEncoding(matches[7]) || hasMalformedPercentEncoding(matches[8]);
	}
	/**
	* @param {import('./types/index').URIComponent} parsed
	* @param {import('./types/index').Options} options
	* @param {{ domainHost?: boolean, unicodeSupport?: boolean }|undefined} schemeHandler
	* @param {boolean} isIP
	* @returns {boolean} whether host conversion failed
	*/
	function canonicalizeHost(parsed, options, schemeHandler, isIP) {
		const bracketedIPLiteral = parsed.host && parsed.host[0] === "[" && parsed.host[parsed.host.length - 1] === "]";
		if (hasForbiddenDomainHost(parsed, options, schemeHandler, isIP)) {
			parsed.error = parsed.error || MALFORMED_HOST_ERROR;
			return true;
		}
		if (!options.unicodeSupport && (!schemeHandler || !schemeHandler.unicodeSupport) && parsed.host && !isIPLiteral(parsed.host) && (options.domainHost || schemeHandler && schemeHandler.domainHost) && isIP === false && !bracketedIPLiteral && nonSimpleDomain(parsed.host)) {
			let url;
			try {
				url = new URL("http://" + parsed.host);
			} catch (e) {
				parsed.error = parsed.error || "Host's domain name can not be converted to ASCII: " + e;
				return true;
			}
			if (!isHostOnlyURL(url)) {
				parsed.error = parsed.error || MALFORMED_HOST_ERROR;
				return true;
			}
			parsed.host = url.hostname;
		}
		return false;
	}
	/**
	* Whether a domain host contains an ASCII character that RFC 3986 does not
	* allow in a reg-name (unreserved, sub-delims, or pct-encoded). Such a host is
	* rejected instead of being handed to the WHATWG URL parser, which would treat
	* "@" as a userinfo delimiter (silently dropping the data before it) and strip
	* TAB, LF, and CR. Non-ASCII characters remain allowed for IDNs.
	*
	* @param {import('./types/index').URIComponent} parsed
	* @param {import('./types/index').Options} options
	* @param {{ domainHost?: boolean }|undefined} schemeHandler
	* @param {boolean} isIP
	* @returns {boolean}
	*/
	function hasForbiddenDomainHost(parsed, options, schemeHandler, isIP) {
		return Boolean(parsed.host && isIP === false && !isIPLiteral(parsed.host) && (options.domainHost || schemeHandler && schemeHandler.domainHost) && FORBIDDEN_DOMAIN_HOST_CHARACTER.test(parsed.host));
	}
	/**
	* @param {URL} url
	* @returns {boolean}
	*/
	function isHostOnlyURL(url) {
		return url.username === "" && url.password === "" && url.port === "" && url.pathname === "/" && url.search === "" && url.hash === "" && url.hostname !== "";
	}
	/**
	* @param {string} uri
	* @param {import('./types/index').Options} [opts]
	* @returns {{ parsed: import('./types/index').URIComponent, malformedAuthorityOrPort: boolean, malformedReferenceEdge: boolean, malformedPercentEncoding: boolean, malformedSchemeSpecific: boolean, malformedHost: boolean, malformedScheme: boolean }}
	*/
	function parseWithStatus(uri, opts) {
		const options = Object.assign({}, opts);
		/** @type {import('./types/index').URIComponent} */
		const parsed = {
			scheme: void 0,
			userinfo: void 0,
			host: "",
			port: void 0,
			path: "",
			query: void 0,
			fragment: void 0
		};
		let malformedAuthorityOrPort = false;
		const malformedReferenceEdge = uri.length !== 0 && (uri.charCodeAt(0) <= 32 || uri.charCodeAt(uri.length - 1) <= 32);
		let malformedPercentEncoding = false;
		let malformedSchemeSpecific = false;
		let malformedHost = false;
		let malformedIPLiteral = false;
		let malformedScheme = false;
		let isIP = false;
		if (options.reference === "suffix") {
			if (options.scheme) uri = options.scheme + ":" + uri;
			else uri = "//" + uri;
		}
		const authorityMatch = uri.match(AUTHORITY_PREFIX);
		if (authorityMatch !== null && authorityMatch[1].indexOf("\\") !== -1) {
			parsed.error = "URI authority must not contain a literal backslash.";
			malformedAuthorityOrPort = true;
		}
		const introducerMatch = uri.match(AUTHORITY_INTRODUCER_REGION);
		if (introducerMatch !== null) {
			const region = introducerMatch[1];
			const normalizedRegion = region.replace(/[\t\n\r]/g, "");
			if (normalizedRegion.length >= 2) {
				if (normalizedRegion.slice(0, 2) !== "//") {
					parsed.error = parsed.error || "URI authority must not contain a literal backslash.";
					malformedAuthorityOrPort = true;
				} else if (region.length !== normalizedRegion.length) {
					parsed.error = parsed.error || "URI authority introducer must not contain whitespace.";
					malformedAuthorityOrPort = true;
				}
			}
		}
		if (malformedReferenceEdge) parsed.error = parsed.error || "URI must not contain leading or trailing C0 controls or spaces.";
		const matches = uri.match(URI_PARSE);
		if (matches) {
			parsed.scheme = matches[1];
			parsed.userinfo = matches[3];
			parsed.host = matches[4];
			parsed.port = parseInt(matches[5], 10);
			parsed.path = matches[6] || "";
			parsed.query = matches[7];
			parsed.fragment = matches[8];
			if (parsed.scheme !== void 0) {
				if (VALID_SCHEME.test(parsed.scheme)) parsed.scheme = parsed.scheme.toLowerCase();
				else {
					parsed.error = parsed.error || MALFORMED_SCHEME_ERROR;
					malformedScheme = true;
				}
			}
			malformedPercentEncoding = hasMalformedComponentPercentEncoding(matches);
			if (malformedPercentEncoding) parsed.error = parsed.error || "URI contains malformed percent-encoding.";
			if (isNaN(parsed.port)) parsed.port = matches[5];
			const parseError = getParseError(parsed, matches);
			if (parseError !== void 0) {
				parsed.error = parsed.error || parseError;
				malformedAuthorityOrPort = true;
			}
			if (parsed.host) {
				if (isIPv4(parsed.host) === false) {
					const bracketedIPLiteral = isIPLiteral(parsed.host);
					const hasIPLiteralBracket = parsed.host.indexOf("[") !== -1 || parsed.host.indexOf("]") !== -1;
					const ipv6result = normalizeIPv6(parsed.host);
					isIP = ipv6result.isIPV6 || ipv6result.isIPVFuture === true;
					malformedIPLiteral = hasIPLiteralBracket && (!bracketedIPLiteral || ipv6result.error === true);
					parsed.host = isIP ? ipv6result.host : ipv6result.host.toLowerCase();
					if (isIP && ipv6result.isIPV6 === true && parsed.host.indexOf("%") !== -1) parsed.ipv6Zone = parsed.host.slice(parsed.host.indexOf("%") + 1);
					if (malformedIPLiteral) {
						parsed.error = parsed.error || MALFORMED_HOST_ERROR;
						malformedAuthorityOrPort = true;
					}
				} else isIP = true;
			}
			if (parsed.scheme === void 0 && parsed.userinfo === void 0 && parsed.host === void 0 && parsed.port === void 0 && parsed.query === void 0 && !parsed.path) parsed.reference = "same-document";
			else if (parsed.scheme === void 0) parsed.reference = "relative";
			else if (parsed.fragment === void 0) parsed.reference = "absolute";
			else parsed.reference = "uri";
			if (options.reference && options.reference !== "suffix" && options.reference !== parsed.reference) parsed.error = parsed.error || "URI is not a " + options.reference + " reference.";
			const schemeHandler = getSchemeHandler(options.scheme || parsed.scheme);
			if (!malformedIPLiteral) malformedHost = canonicalizeHost(parsed, options, schemeHandler, isIP);
			if (parsed.host !== void 0 && !malformedIPLiteral) {
				let host = parsed.host;
				if (uri.indexOf("%") !== -1 && !isIP) {
					host = normalizePercentEncoding(host, true);
					host = normalizePercentEncoding(host.toLowerCase());
				}
				if (options.scheme !== "null") {
					const allowNonAsciiHost = options.unicodeSupport === true || Boolean(schemeHandler && schemeHandler.unicodeSupport);
					parsed.host = encodeHost(host, isIP, allowNonAsciiHost);
				} else parsed.host = host;
			}
			if (!schemeHandler || schemeHandler && !schemeHandler.skipNormalize) {
				if (parsed.path) parsed.path = normalizePathEncoding(parsed.path);
				if (parsed.query) parsed.query = normalizeQueryFragmentEncoding(parsed.query);
				if (parsed.fragment) parsed.fragment = normalizeQueryFragmentEncoding(parsed.fragment);
			}
			if (schemeHandler && schemeHandler.parse) {
				schemeHandler.parse(parsed, options);
				if (schemeHandler === SCHEMES.urn && parsed.nid === void 0) malformedSchemeSpecific = true;
			}
		} else parsed.error = parsed.error || "URI can not be parsed.";
		return {
			parsed,
			malformedAuthorityOrPort,
			malformedReferenceEdge,
			malformedPercentEncoding,
			malformedSchemeSpecific,
			malformedHost,
			malformedScheme
		};
	}
	/**
	* @param {string} uri
	* @param {import('./types/index').Options} [opts]
	* @returns
	*/
	function parse(uri, opts) {
		return parseWithStatus(uri, opts).parsed;
	}
	/**
	* @param {string} uri
	* @param {import('./types/index').Options} [opts]
	* @returns {string}
	*/
	function normalizeString(uri, opts) {
		return normalizeStringWithStatus(uri, opts).normalized;
	}
	/**
	* @param {string} uri
	* @param {import('./types/index').Options} [opts]
	* @returns {{ normalized: string, malformedAuthorityOrPort: boolean, malformedReferenceEdge: boolean, malformedPercentEncoding: boolean, malformedSchemeSpecific: boolean, malformedHost: boolean, malformedScheme: boolean }}
	*/
	function normalizeStringWithStatus(uri, opts) {
		const { parsed, malformedAuthorityOrPort, malformedReferenceEdge, malformedPercentEncoding, malformedSchemeSpecific, malformedHost, malformedScheme } = parseWithStatus(uri, opts);
		return {
			normalized: malformedAuthorityOrPort || malformedReferenceEdge || malformedPercentEncoding || malformedSchemeSpecific || malformedHost || malformedScheme ? uri : serialize(parsed, opts),
			malformedAuthorityOrPort,
			malformedReferenceEdge,
			malformedPercentEncoding,
			malformedSchemeSpecific,
			malformedHost,
			malformedScheme
		};
	}
	/**
	* @param {import ('./types/index').URIComponent|string} uri
	* @param {import('./types/index').Options} [opts]
	* @returns {string|undefined}
	*/
	function normalizeComparableURI(uri, opts) {
		if (typeof uri !== "string" && typeof uri !== "object") return;
		let value;
		try {
			value = typeof uri === "string" ? uri : serialize(uri, opts);
		} catch {
			return;
		}
		const { normalized, malformedAuthorityOrPort, malformedReferenceEdge, malformedPercentEncoding, malformedSchemeSpecific, malformedHost, malformedScheme } = normalizeStringWithStatus(value, opts);
		return malformedAuthorityOrPort || malformedReferenceEdge || malformedPercentEncoding || malformedSchemeSpecific || malformedHost || malformedScheme ? void 0 : normalized;
	}
	const fastUri = {
		SCHEMES,
		normalize,
		resolve,
		resolveComponent,
		equal,
		serialize,
		parse
	};
	module.exports = fastUri;
	module.exports.default = fastUri;
	module.exports.fastUri = fastUri;
}));
// ../../node_modules/@fastify/ajv-compiler/lib/default-ajv-options.js
var require_default_ajv_options = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const fastUri = require_fast_uri();
	module.exports = Object.freeze({
		coerceTypes: "array",
		useDefaults: true,
		removeAdditional: true,
		uriResolver: fastUri,
		addUsedSchema: false,
		allErrors: false
	});
}));
// ../../node_modules/ajv-formats/dist/formats.js
var require_formats = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.formatNames = exports.fastFormats = exports.fullFormats = void 0;
	function fmtDef(validate, compare) {
		return {
			validate,
			compare
		};
	}
	exports.fullFormats = {
		date: fmtDef(date, compareDate),
		time: fmtDef(getTime(true), compareTime),
		"date-time": fmtDef(getDateTime(true), compareDateTime),
		"iso-time": fmtDef(getTime(), compareIsoTime),
		"iso-date-time": fmtDef(getDateTime(), compareIsoDateTime),
		duration: /^P(?!$)((\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+S)?)?|(\d+W)?)$/,
		uri,
		"uri-reference": /^(?:[a-z][a-z0-9+\-.]*:)?(?:\/?\/(?:(?:[a-z0-9\-._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:(?:[0-9a-f]{1,4}:){6}|::(?:[0-9a-f]{1,4}:){5}|(?:[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){4}|(?:(?:[0-9a-f]{1,4}:){0,1}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){3}|(?:(?:[0-9a-f]{1,4}:){0,2}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){2}|(?:(?:[0-9a-f]{1,4}:){0,3}[0-9a-f]{1,4})?::[0-9a-f]{1,4}:|(?:(?:[0-9a-f]{1,4}:){0,4}[0-9a-f]{1,4})?::)(?:[0-9a-f]{1,4}:[0-9a-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?))|(?:(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4})?::[0-9a-f]{1,4}|(?:(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4})?::)|[Vv][0-9a-f]+\.[a-z0-9\-._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)|(?:[a-z0-9\-._~!$&'"()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})*)*)?(?:\?(?:[a-z0-9\-._~!$&'"()*+,;=:@/?]|%[0-9a-f]{2})*)?(?:#(?:[a-z0-9\-._~!$&'"()*+,;=:@/?]|%[0-9a-f]{2})*)?$/i,
		"uri-template": /^(?:(?:[^\x00-\x20"'<>%\\^`{|}]|%[0-9a-f]{2})|\{[+#./;?&=,!@|]?(?:[a-z0-9_]|%[0-9a-f]{2})+(?::[1-9][0-9]{0,3}|\*)?(?:,(?:[a-z0-9_]|%[0-9a-f]{2})+(?::[1-9][0-9]{0,3}|\*)?)*\})*$/i,
		url: /^(?:https?|ftp):\/\/(?:\S+(?::\S*)?@)?(?:(?!(?:10|127)(?:\.\d{1,3}){3})(?!(?:169\.254|192\.168)(?:\.\d{1,3}){2})(?!172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2})(?:[1-9]\d?|1\d\d|2[01]\d|22[0-3])(?:\.(?:1?\d{1,2}|2[0-4]\d|25[0-5])){2}(?:\.(?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-4]))|(?:(?:[a-z0-9\u{00a1}-\u{ffff}]+-)*[a-z0-9\u{00a1}-\u{ffff}]+)(?:\.(?:[a-z0-9\u{00a1}-\u{ffff}]+-)*[a-z0-9\u{00a1}-\u{ffff}]+)*(?:\.(?:[a-z\u{00a1}-\u{ffff}]{2,})))(?::\d{2,5})?(?:\/[^\s]*)?$/iu,
		email: /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i,
		hostname: /^(?=.{1,253}\.?$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[-0-9a-z]{0,61}[0-9a-z])?)*\.?$/i,
		ipv4: /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/,
		ipv6: /^((([0-9a-f]{1,4}:){7}([0-9a-f]{1,4}|:))|(([0-9a-f]{1,4}:){6}(:[0-9a-f]{1,4}|((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})|:))|(([0-9a-f]{1,4}:){5}(((:[0-9a-f]{1,4}){1,2})|:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})|:))|(([0-9a-f]{1,4}:){4}(((:[0-9a-f]{1,4}){1,3})|((:[0-9a-f]{1,4})?:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(([0-9a-f]{1,4}:){3}(((:[0-9a-f]{1,4}){1,4})|((:[0-9a-f]{1,4}){0,2}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(([0-9a-f]{1,4}:){2}(((:[0-9a-f]{1,4}){1,5})|((:[0-9a-f]{1,4}){0,3}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(([0-9a-f]{1,4}:){1}(((:[0-9a-f]{1,4}){1,6})|((:[0-9a-f]{1,4}){0,4}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(:(((:[0-9a-f]{1,4}){1,7})|((:[0-9a-f]{1,4}){0,5}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:)))$/i,
		regex,
		uuid: /^(?:urn:uuid:)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i,
		"json-pointer": /^(?:\/(?:[^~/]|~0|~1)*)*$/,
		"json-pointer-uri-fragment": /^#(?:\/(?:[a-z0-9_\-.!$&'()*+,;:=@]|%[0-9a-f]{2}|~0|~1)*)*$/i,
		"relative-json-pointer": /^(?:0|[1-9][0-9]*)(?:#|(?:\/(?:[^~/]|~0|~1)*)*)$/,
		byte,
		int32: {
			type: "number",
			validate: validateInt32
		},
		int64: {
			type: "number",
			validate: validateInt64
		},
		float: {
			type: "number",
			validate: validateNumber
		},
		double: {
			type: "number",
			validate: validateNumber
		},
		password: true,
		binary: true
	};
	exports.fastFormats = {
		...exports.fullFormats,
		date: fmtDef(/^\d\d\d\d-[0-1]\d-[0-3]\d$/, compareDate),
		time: fmtDef(/^(?:[0-2]\d:[0-5]\d:[0-5]\d|23:59:60)(?:\.\d+)?(?:z|[+-]\d\d(?::?\d\d)?)$/i, compareTime),
		"date-time": fmtDef(/^\d\d\d\d-[0-1]\d-[0-3]\dt(?:[0-2]\d:[0-5]\d:[0-5]\d|23:59:60)(?:\.\d+)?(?:z|[+-]\d\d(?::?\d\d)?)$/i, compareDateTime),
		"iso-time": fmtDef(/^(?:[0-2]\d:[0-5]\d:[0-5]\d|23:59:60)(?:\.\d+)?(?:z|[+-]\d\d(?::?\d\d)?)?$/i, compareIsoTime),
		"iso-date-time": fmtDef(/^\d\d\d\d-[0-1]\d-[0-3]\d[t\s](?:[0-2]\d:[0-5]\d:[0-5]\d|23:59:60)(?:\.\d+)?(?:z|[+-]\d\d(?::?\d\d)?)?$/i, compareIsoDateTime),
		uri: /^(?:[a-z][a-z0-9+\-.]*:)(?:\/?\/)?[^\s]*$/i,
		"uri-reference": /^(?:(?:[a-z][a-z0-9+\-.]*:)?\/?\/)?(?:[^\\\s#][^\s#]*)?(?:#[^\\\s]*)?$/i,
		email: /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i
	};
	exports.formatNames = Object.keys(exports.fullFormats);
	function isLeapYear(year) {
		return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
	}
	const DATE = /^(\d\d\d\d)-(\d\d)-(\d\d)$/;
	const DAYS = [
		0,
		31,
		28,
		31,
		30,
		31,
		30,
		31,
		31,
		30,
		31,
		30,
		31
	];
	function date(str) {
		const matches = DATE.exec(str);
		if (!matches) return false;
		const year = +matches[1];
		const month = +matches[2];
		const day = +matches[3];
		return month >= 1 && month <= 12 && day >= 1 && day <= (month === 2 && isLeapYear(year) ? 29 : DAYS[month]);
	}
	function compareDate(d1, d2) {
		if (!(d1 && d2)) return void 0;
		if (d1 > d2) return 1;
		if (d1 < d2) return -1;
		return 0;
	}
	const TIME = /^(\d\d):(\d\d):(\d\d(?:\.\d+)?)(z|([+-])(\d\d)(?::?(\d\d))?)?$/i;
	function getTime(strictTimeZone) {
		return function time(str) {
			const matches = TIME.exec(str);
			if (!matches) return false;
			const hr = +matches[1];
			const min = +matches[2];
			const sec = +matches[3];
			const tz = matches[4];
			const tzSign = matches[5] === "-" ? -1 : 1;
			const tzH = +(matches[6] || 0);
			const tzM = +(matches[7] || 0);
			if (tzH > 23 || tzM > 59 || strictTimeZone && !tz) return false;
			if (hr <= 23 && min <= 59 && sec < 60) return true;
			const utcMin = min - tzM * tzSign;
			const utcHr = hr - tzH * tzSign - (utcMin < 0 ? 1 : 0);
			return (utcHr === 23 || utcHr === -1) && (utcMin === 59 || utcMin === -1) && sec < 61;
		};
	}
	function compareTime(s1, s2) {
		if (!(s1 && s2)) return void 0;
		const t1 = (/* @__PURE__ */ new Date("2020-01-01T" + s1)).valueOf();
		const t2 = (/* @__PURE__ */ new Date("2020-01-01T" + s2)).valueOf();
		if (!(t1 && t2)) return void 0;
		return t1 - t2;
	}
	function compareIsoTime(t1, t2) {
		if (!(t1 && t2)) return void 0;
		const a1 = TIME.exec(t1);
		const a2 = TIME.exec(t2);
		if (!(a1 && a2)) return void 0;
		t1 = a1[1] + a1[2] + a1[3];
		t2 = a2[1] + a2[2] + a2[3];
		if (t1 > t2) return 1;
		if (t1 < t2) return -1;
		return 0;
	}
	const DATE_TIME_SEPARATOR = /t|\s/i;
	function getDateTime(strictTimeZone) {
		const time = getTime(strictTimeZone);
		return function date_time(str) {
			const dateTime = str.split(DATE_TIME_SEPARATOR);
			return dateTime.length === 2 && date(dateTime[0]) && time(dateTime[1]);
		};
	}
	function compareDateTime(dt1, dt2) {
		if (!(dt1 && dt2)) return void 0;
		const d1 = new Date(dt1).valueOf();
		const d2 = new Date(dt2).valueOf();
		if (!(d1 && d2)) return void 0;
		return d1 - d2;
	}
	function compareIsoDateTime(dt1, dt2) {
		if (!(dt1 && dt2)) return void 0;
		const [d1, t1] = dt1.split(DATE_TIME_SEPARATOR);
		const [d2, t2] = dt2.split(DATE_TIME_SEPARATOR);
		const res = compareDate(d1, d2);
		if (res === void 0) return void 0;
		return res || compareTime(t1, t2);
	}
	const NOT_URI_FRAGMENT = /\/|:/;
	const URI = /^(?:[a-z][a-z0-9+\-.]*:)(?:\/?\/(?:(?:[a-z0-9\-._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:(?:[0-9a-f]{1,4}:){6}|::(?:[0-9a-f]{1,4}:){5}|(?:[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){4}|(?:(?:[0-9a-f]{1,4}:){0,1}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){3}|(?:(?:[0-9a-f]{1,4}:){0,2}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){2}|(?:(?:[0-9a-f]{1,4}:){0,3}[0-9a-f]{1,4})?::[0-9a-f]{1,4}:|(?:(?:[0-9a-f]{1,4}:){0,4}[0-9a-f]{1,4})?::)(?:[0-9a-f]{1,4}:[0-9a-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?))|(?:(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4})?::[0-9a-f]{1,4}|(?:(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4})?::)|[Vv][0-9a-f]+\.[a-z0-9\-._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)|(?:[a-z0-9\-._~!$&'()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)(?:\?(?:[a-z0-9\-._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?(?:#(?:[a-z0-9\-._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?$/i;
	function uri(str) {
		return NOT_URI_FRAGMENT.test(str) && URI.test(str);
	}
	const BYTE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/gm;
	function byte(str) {
		BYTE.lastIndex = 0;
		return BYTE.test(str);
	}
	const MIN_INT32 = -(2 ** 31);
	const MAX_INT32 = 2 ** 31 - 1;
	function validateInt32(value) {
		return Number.isInteger(value) && value <= MAX_INT32 && value >= MIN_INT32;
	}
	function validateInt64(value) {
		return Number.isInteger(value);
	}
	function validateNumber() {
		return true;
	}
	const Z_ANCHOR = /[^\\]\\Z/;
	function regex(str) {
		if (Z_ANCHOR.test(str)) return false;
		try {
			new RegExp(str);
			return true;
		} catch (e) {
			return false;
		}
	}
}));
// ../../node_modules/ajv-formats/dist/limit.js
var require_limit = /* @__PURE__ */ __commonJSMin(((exports) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.formatLimitDefinition = void 0;
	const ajv_1 = require_ajv();
	const codegen_1 = require_codegen();
	const ops = codegen_1.operators;
	const KWDs = {
		formatMaximum: {
			okStr: "<=",
			ok: ops.LTE,
			fail: ops.GT
		},
		formatMinimum: {
			okStr: ">=",
			ok: ops.GTE,
			fail: ops.LT
		},
		formatExclusiveMaximum: {
			okStr: "<",
			ok: ops.LT,
			fail: ops.GTE
		},
		formatExclusiveMinimum: {
			okStr: ">",
			ok: ops.GT,
			fail: ops.LTE
		}
	};
	exports.formatLimitDefinition = {
		keyword: Object.keys(KWDs),
		type: "string",
		schemaType: "string",
		$data: true,
		error: {
			message: ({ keyword, schemaCode }) => (0, codegen_1.str)`should be ${KWDs[keyword].okStr} ${schemaCode}`,
			params: ({ keyword, schemaCode }) => (0, codegen_1._)`{comparison: ${KWDs[keyword].okStr}, limit: ${schemaCode}}`
		},
		code(cxt) {
			const { gen, data, schemaCode, keyword, it } = cxt;
			const { opts, self } = it;
			if (!opts.validateFormats) return;
			const fCxt = new ajv_1.KeywordCxt(it, self.RULES.all.format.definition, "format");
			if (fCxt.$data) validate$DataFormat();
			else validateFormat();
			function validate$DataFormat() {
				const fmts = gen.scopeValue("formats", {
					ref: self.formats,
					code: opts.code.formats
				});
				const fmt = gen.const("fmt", (0, codegen_1._)`${fmts}[${fCxt.schemaCode}]`);
				cxt.fail$data((0, codegen_1.or)((0, codegen_1._)`typeof ${fmt} != "object"`, (0, codegen_1._)`${fmt} instanceof RegExp`, (0, codegen_1._)`typeof ${fmt}.compare != "function"`, compareCode(fmt)));
			}
			function validateFormat() {
				const format = fCxt.schema;
				const fmtDef = self.formats[format];
				if (!fmtDef || fmtDef === true) return;
				if (typeof fmtDef != "object" || fmtDef instanceof RegExp || typeof fmtDef.compare != "function") throw new Error(`"${keyword}": format "${format}" does not define "compare" function`);
				const fmt = gen.scopeValue("formats", {
					key: format,
					ref: fmtDef,
					code: opts.code.formats ? (0, codegen_1._)`${opts.code.formats}${(0, codegen_1.getProperty)(format)}` : void 0
				});
				cxt.fail$data(compareCode(fmt));
			}
			function compareCode(fmt) {
				return (0, codegen_1._)`${fmt}.compare(${data}, ${schemaCode}) ${KWDs[keyword].fail} 0`;
			}
		},
		dependencies: ["format"]
	};
	const formatLimitPlugin = (ajv) => {
		ajv.addKeyword(exports.formatLimitDefinition);
		return ajv;
	};
	exports.default = formatLimitPlugin;
}));
// ../../node_modules/ajv-formats/dist/index.js
var require_dist = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	const formats_1 = require_formats();
	const limit_1 = require_limit();
	const codegen_1 = require_codegen();
	const fullName = new codegen_1.Name("fullFormats");
	const fastName = new codegen_1.Name("fastFormats");
	const formatsPlugin = (ajv, opts = { keywords: true }) => {
		if (Array.isArray(opts)) {
			addFormats(ajv, opts, formats_1.fullFormats, fullName);
			return ajv;
		}
		const [formats, exportName] = opts.mode === "fast" ? [formats_1.fastFormats, fastName] : [formats_1.fullFormats, fullName];
		addFormats(ajv, opts.formats || formats_1.formatNames, formats, exportName);
		if (opts.keywords) (0, limit_1.default)(ajv);
		return ajv;
	};
	formatsPlugin.get = (name, mode = "full") => {
		const f = (mode === "fast" ? formats_1.fastFormats : formats_1.fullFormats)[name];
		if (!f) throw new Error(`Unknown format "${name}"`);
		return f;
	};
	function addFormats(ajv, list, fs, exportName) {
		var _a;
		var _b;
		(_a = (_b = ajv.opts.code).formats) !== null && _a !== void 0 || (_b.formats = (0, codegen_1._)`require("ajv-formats/dist/formats").${exportName}`);
		for (const f of list) ajv.addFormat(f, fs[f]);
	}
	module.exports = exports = formatsPlugin;
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.default = formatsPlugin;
}));
// ../../node_modules/@fastify/ajv-compiler/lib/validator-compiler.js
var require_validator_compiler = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const Ajv = require_ajv().default;
	const AjvJTD = require_jtd();
	const defaultAjvOptions = require_default_ajv_options();
	var ValidatorCompiler = class {
		constructor(externalSchemas, options) {
			if (options.mode === "JTD") this.ajv = new AjvJTD(Object.assign({}, defaultAjvOptions, options.customOptions));
			else this.ajv = new Ajv(Object.assign({}, defaultAjvOptions, options.customOptions));
			let addFormatPlugin = true;
			if (options.plugins && options.plugins.length > 0) for (const plugin of options.plugins) if (Array.isArray(plugin)) {
				addFormatPlugin = addFormatPlugin && plugin[0].name !== "formatsPlugin";
				plugin[0](this.ajv, plugin[1]);
			} else {
				addFormatPlugin = addFormatPlugin && plugin.name !== "formatsPlugin";
				plugin(this.ajv);
			}
			if (addFormatPlugin) require_dist()(this.ajv);
			options.onCreate?.(this.ajv);
			const sourceSchemas = Object.values(externalSchemas);
			for (const extSchema of sourceSchemas) this.ajv.addSchema(extSchema);
		}
		buildValidatorFunction({ schema }) {
			if (schema.$id) {
				const stored = this.ajv.getSchema(schema.$id);
				if (stored) return stored;
			}
			return this.ajv.compile(schema);
		}
	};
	module.exports = ValidatorCompiler;
}));
// ../../node_modules/@fastify/ajv-compiler/lib/serializer-compiler.js
var require_serializer_compiler = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const AjvJTD = require_jtd();
	const defaultAjvOptions = require_default_ajv_options();
	var SerializerCompiler = class {
		constructor(_externalSchemas, options) {
			this.ajv = new AjvJTD(Object.assign({}, defaultAjvOptions, options));
			/**
			* https://ajv.js.org/json-type-definition.html#ref-form
			* Unlike JSON Schema, JTD does not allow to reference:
			* - any schema fragment other than root level definitions member
			* - root of the schema - there is another way to define a self-recursive schema (see Example 2)
			* - another schema file (but you can still combine schemas from multiple files using JavaScript).
			*
			* So we ignore the externalSchemas parameter.
			*/
		}
		buildSerializerFunction({ schema }) {
			return this.ajv.compileSerializer(schema);
		}
	};
	module.exports = SerializerCompiler;
}));
// ../../node_modules/ajv/dist/standalone/index.js
var require_standalone$1 = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	Object.defineProperty(exports, "__esModule", { value: true });
	const scope_1 = require_scope();
	const code_1 = require_code$1();
	function standaloneCode(ajv, refsOrFunc) {
		if (!ajv.opts.code.source) throw new Error("moduleCode: ajv instance must have code.source option");
		const { _n } = ajv.scope.opts;
		return typeof refsOrFunc == "function" ? funcExportCode(refsOrFunc.source) : refsOrFunc !== void 0 ? multiExportsCode(refsOrFunc, getValidate) : multiExportsCode(ajv.schemas, (sch) => sch.meta ? void 0 : ajv.compile(sch.schema));
		function getValidate(id) {
			const v = ajv.getSchema(id);
			if (!v) throw new Error(`moduleCode: no schema with id ${id}`);
			return v;
		}
		function funcExportCode(source) {
			const usedValues = {};
			const n = source === null || source === void 0 ? void 0 : source.validateName;
			const vCode = validateCode(usedValues, source);
			if (ajv.opts.code.esm) return `"use strict";${_n}export const validate = ${n};${_n}export default ${n};${_n}${vCode}`;
			return `"use strict";${_n}module.exports = ${n};${_n}module.exports.default = ${n};${_n}${vCode}`;
		}
		function multiExportsCode(schemas, getValidateFunc) {
			var _a;
			const usedValues = {};
			let code = (0, code_1._)`"use strict";`;
			for (const name in schemas) {
				const v = getValidateFunc(schemas[name]);
				if (v) {
					const vCode = validateCode(usedValues, v.source);
					const exportSyntax = ajv.opts.code.esm ? (0, code_1._)`export const ${(0, code_1.getEsmExportName)(name)}` : (0, code_1._)`exports${(0, code_1.getProperty)(name)}`;
					code = (0, code_1._)`${code}${_n}${exportSyntax} = ${(_a = v.source) === null || _a === void 0 ? void 0 : _a.validateName};${_n}${vCode}`;
				}
			}
			return `${code}`;
		}
		function validateCode(usedValues, s) {
			if (!s) throw new Error("moduleCode: function does not have \"source\" property");
			if (usedState(s.validateName) === scope_1.UsedValueState.Completed) return code_1.nil;
			setUsedState(s.validateName, scope_1.UsedValueState.Started);
			const scopeCode = ajv.scope.scopeCode(s.scopeValues, usedValues, refValidateCode);
			const code = new code_1._Code(`${scopeCode}${_n}${s.validateCode}`);
			return s.evaluated ? (0, code_1._)`${code}${s.validateName}.evaluated = ${s.evaluated};${_n}` : code;
			function refValidateCode(n) {
				var _a;
				const vRef = (_a = n.value) === null || _a === void 0 ? void 0 : _a.ref;
				if (n.prefix === "validate" && typeof vRef == "function") return validateCode(usedValues, vRef.source);
				else if ((n.prefix === "root" || n.prefix === "wrapper") && typeof vRef == "object") {
					const { validate, validateName } = vRef;
					if (!validateName) throw new Error("ajv internal error");
					const def = ajv.opts.code.es5 ? scope_1.varKinds.var : scope_1.varKinds.const;
					const wrapper = (0, code_1._)`${def} ${n} = {validate: ${validateName}};`;
					if (usedState(validateName) === scope_1.UsedValueState.Started) return wrapper;
					const vCode = validateCode(usedValues, validate === null || validate === void 0 ? void 0 : validate.source);
					return (0, code_1._)`${wrapper}${_n}${vCode}`;
				}
			}
			function usedState(name) {
				var _a;
				return (_a = usedValues[name.prefix]) === null || _a === void 0 ? void 0 : _a.get(name);
			}
			function setUsedState(name, state) {
				const { prefix } = name;
				(usedValues[prefix] = usedValues[prefix] || /* @__PURE__ */ new Map()).set(name, state);
			}
		}
	}
	module.exports = exports = standaloneCode;
	Object.defineProperty(exports, "__esModule", { value: true });
	exports.default = standaloneCode;
}));
// ../../node_modules/@fastify/ajv-compiler/standalone.js
var require_standalone = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const ValidatorSelector = require_ajv_compiler();
	const standaloneCode = require_standalone$1().default;
	function StandaloneValidator(options = { readMode: true }) {
		if (options.readMode === true && !options.restoreFunction) throw new Error("You must provide a restoreFunction options when readMode ON");
		if (options.readMode !== true && !options.storeFunction) throw new Error("You must provide a storeFunction options when readMode OFF");
		if (options.readMode === true) return function wrapper() {
			return function(opts) {
				return options.restoreFunction(opts);
			};
		};
		const factory = ValidatorSelector();
		return function wrapper(externalSchemas, ajvOptions = {}) {
			if (!ajvOptions.customOptions || !ajvOptions.customOptions.code) ajvOptions.customOptions = Object.assign({}, ajvOptions.customOptions, { code: { source: true } });
			const compiler = factory(externalSchemas, ajvOptions);
			return function(opts) {
				const validationFunc = compiler(opts);
				const schemaValidationCode = standaloneCode(compiler[ValidatorSelector.AjvReference].ajv, validationFunc);
				options.storeFunction(opts, schemaValidationCode);
				return validationFunc;
			};
		};
	}
	module.exports = StandaloneValidator;
}));
// ../../node_modules/@fastify/ajv-compiler/index.js
var require_ajv_compiler = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const AjvReference = Symbol.for("fastify.ajv-compiler.reference");
	const ValidatorCompiler = require_validator_compiler();
	const SerializerCompiler = require_serializer_compiler();
	function AjvCompiler(opts) {
		const validatorPool = /* @__PURE__ */ new Map();
		const serializerPool = /* @__PURE__ */ new Map();
		if (opts && opts.jtdSerializer === true) return function buildSerializerFromPool(externalSchemas, serializerOpts) {
			const uniqueAjvKey = getPoolKey({}, serializerOpts);
			if (serializerPool.has(uniqueAjvKey)) return serializerPool.get(uniqueAjvKey);
			const compiler = new SerializerCompiler(externalSchemas, serializerOpts);
			const ret = compiler.buildSerializerFunction.bind(compiler);
			serializerPool.set(uniqueAjvKey, ret);
			return ret;
		};
		return function buildCompilerFromPool(externalSchemas, options) {
			const uniqueAjvKey = getPoolKey(externalSchemas, options.customOptions);
			if (validatorPool.has(uniqueAjvKey)) return validatorPool.get(uniqueAjvKey);
			const compiler = new ValidatorCompiler(externalSchemas, options);
			const ret = compiler.buildValidatorFunction.bind(compiler);
			validatorPool.set(uniqueAjvKey, ret);
			if (options.customOptions.code !== void 0) ret[AjvReference] = compiler;
			return ret;
		};
	}
	function getPoolKey(externalSchemas, options) {
		return `${JSON.stringify(externalSchemas)}${JSON.stringify(options)}`;
	}
	module.exports = AjvCompiler;
	module.exports.default = AjvCompiler;
	module.exports.AjvCompiler = AjvCompiler;
	module.exports.AjvReference = AjvReference;
	module.exports.StandaloneValidator = require_standalone();
}));
export { require_ajv_compiler, require_dist, require_fast_uri, require_formats, require_standalone$1 as require_standalone };
