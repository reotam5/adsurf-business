import { Ajv, type ValidateFunction } from "ajv";
import { fullFormats } from "ajv-formats/dist/formats.js";
import type {
  ContractMetric,
  ContractPredicate,
  CapabilityContract,
  CapabilityContext,
  CapabilityIssue,
  CapabilityResult,
  ContractRequestBinding,
  ContractRule,
  ContractSchema,
  ContractSelector,
} from "./capability-contract.js";

// Isomorphic: catalog consumers use this same evaluator. No DB, network, node
// globals, default injection, coercion or stripping of hidden/stale values.
const ajv = new Ajv({
  allErrors: true,
  strict: true,
  allowUnionTypes: true,
  coerceTypes: false,
  useDefaults: false,
  removeAdditional: false,
  ownProperties: true,
});

for (const [name, format] of Object.entries(fullFormats)) ajv.addFormat(name, format);

const compiled = new WeakMap<object, ValidateFunction>();
const blockedKeys = new Set(["__proto__", "prototype", "constructor"]);

function pathParts(path: string): string[] {
  const parts = path.split(".");
  if (!path || parts.some((p) => !p || blockedKeys.has(p))) throw new Error(`Unsafe capability path: ${path}`);
  return parts;
}

export function selectContractValues(root: unknown, path: ContractSelector): unknown[] {
  let values: unknown[] = [root];
  for (const part of pathParts(path)) {
    values = values.flatMap((value) => {
      if (value === null || typeof value !== "object") return [];
      if (part === "*") return Array.isArray(value) ? value : Object.values(value);
      return Object.hasOwn(value, part) ? [(value as Record<string, unknown>)[part]] : [];
    });
  }

  return values;
}

function validator(schema: ContractSchema): ValidateFunction {
  if (typeof schema === "boolean") return ajv.compile(schema);
  let result = compiled.get(schema);
  if (!result) {
    result = ajv.compile(schema);
    if ((result as ValidateFunction & { $async?: boolean }).$async)
      throw new Error("Async capability schemas are not allowed");
    compiled.set(schema, result);
  }

  return result;
}

export function matchesCapabilityCondition(schema: ContractSchema | undefined, context: unknown): boolean {
  return schema === undefined || validator(schema)(context) === true;
}

function schemaIssues(schema: ContractSchema, value: unknown, path: string): CapabilityIssue[] {
  const check = validator(schema);
  if (check(value)) return [];
  let errors = [...(check.errors ?? [])];
  // Guidance only: the complete original schema above remains authoritative.
  // Remove impossible mode-branch diagnostics only for a fully declared root
  // anyOf with exactly one matching required mode discriminator. No oneOf,
  // refs, inferred labels, message parsing or model-specific branch rules.
  if (schema && typeof schema === "object" && value && typeof value === "object" && !Array.isArray(value)) {
    const union = schema.anyOf,
      mode = (value as Record<string, unknown>).mode;
    if (Array.isArray(union) && typeof mode === "string") {
      const modes = union.map((branch) => {
        if (!branch || typeof branch !== "object" || Array.isArray(branch)) return null;
        const b = branch as Record<string, unknown>,
          properties = b.properties as Record<string, unknown> | undefined;
        if (!Array.isArray(b.required) || !b.required.includes("mode") || !properties || typeof properties !== "object")
          return null;
        const d = properties.mode;
        if (!d || typeof d !== "object" || Array.isArray(d)) return null;
        const descriptor = d as Record<string, unknown>;
        if (Object.keys(descriptor).length !== 1) return null;
        if (typeof descriptor.const === "string") return [descriptor.const];
        if (
          Array.isArray(descriptor.enum) &&
          descriptor.enum.length &&
          descriptor.enum.every((v) => typeof v === "string")
        )
          return descriptor.enum as string[];
        return null;
      });
      const matching = modes.flatMap((values, index) => (values?.includes(mode) ? [index] : []));
      if (modes.every((v) => v !== null) && matching.length === 1) {
        const selected = matching[0],
          prefix = `#/anyOf/${selected}/`;
        const selectedErrors = errors.some((e) => e.schemaPath.startsWith(prefix));
        errors = errors.filter((e) => {
          const branch = /^#\/anyOf\/(\d+)(?:\/|$)/.exec(e.schemaPath);
          return branch
            ? Number(branch[1]) === selected
            : !(selectedErrors && e.schemaPath === "#/anyOf" && e.keyword === "anyOf");
        });
      }
    }
  }

  return errors.map((e) => ({
    code: "schema",
    keyword: e.keyword,
    ...(e.keyword === "required" && typeof e.params.missingProperty === "string"
      ? { missingProperty: e.params.missingProperty }
      : {}),
    path: `${path}${e.instancePath}${e.keyword === "required" ? "/" + String(e.params.missingProperty) : ""}`,
    message: e.message ?? "Invalid value",
  }));
}

// Assert attribution is display metadata only. Alternative/negative/conditional
// schemas can report fields from branches the user need not satisfy, so retain
// their rule-level summary rather than guessing an editable target.

function numericAt(context: CapabilityContext, path: string | undefined): number | undefined {
  if (path === undefined) return undefined;
  const values = selectContractValues(context, path);
  if (values.length !== 1 || typeof values[0] !== "number" || !Number.isFinite(values[0]))
    throw new Error(`Missing/non-numeric bound: ${path}`);
  return values[0];
}

function inRange(
  value: number,
  rule: Extract<ContractRule, { kind: "range" | "count" | "sum" | "difference" }>,
  context: CapabilityContext,
): boolean {
  const min = numericAt(context, rule.minPath) ?? rule.min;
  const max = numericAt(context, rule.maxPath) ?? rule.max;
  return (
    Number.isFinite(value) &&
    (min === undefined || (rule.exclusiveMin ? value > min : value >= min)) &&
    (max === undefined || (rule.exclusiveMax ? value < max : value <= max))
  );
}

function expressionEvaluation(expression: ContractPredicate, context: CapabilityContext): boolean {
  expressionPaths(expression); // validate every branch before short-circuit evaluation
  let nodes = 0;
  const bound = (depth: number) => {
    if (++nodes > 2048 || depth > 24) throw new Error("Expression is too large/deep");
  };
  const metric = (m: ContractMetric, depth: number): number => {
    bound(depth);
    let n: number;
    if (typeof m === "number") n = m;
    else if ("path" in m) {
      const values = selectContractValues(context, m.path);
      if (values.length !== 1 || typeof values[0] !== "number") throw new Error("Metric path must select one number");
      n = values[0];
    } else if ("dimension" in m) {
      const values = selectContractValues(context, m.dimension.path);
      if (
        values.length !== 1 ||
        typeof values[0] !== "string" ||
        !/^([1-9][0-9]{0,8})x([1-9][0-9]{0,8})$/.test(values[0])
      )
        throw new Error("Dimension must be strict positive WxH");
      const parts = values[0].split("x");
      n = Number(parts[m.dimension.axis === "width" ? 0 : 1]);
    } else {
      if (!m.multiply.length) throw new Error("Empty metric product");
      n = m.multiply.reduce<number>((product, item) => product * metric(item, depth + 1), 1);
    }
    if (!Number.isFinite(n)) throw new Error("Nonfinite metric");
    return n;
  };
  const predicate = (p: ContractPredicate, depth: number): boolean => {
    bound(depth);
    if ("all" in p) {
      if (!p.all.length) throw new Error("Empty conjunction");
      return p.all.every((item) => predicate(item, depth + 1));
    }

    if ("any" in p) {
      if (!p.any.length) throw new Error("Empty disjunction");
      return p.any.some((item) => predicate(item, depth + 1));
    }

    if ("moduloZero" in p) {
      const n = metric(p.moduloZero.value, depth + 1),
        d = metric(p.moduloZero.divisor, depth + 1);
      return Number.isSafeInteger(n) && Number.isSafeInteger(d) && d > 0 && n % d === 0;
    }

    const l = metric(p.left, depth + 1),
      r = metric(p.right, depth + 1);
    return p.compare === "lte" ? l <= r : p.compare === "gt" ? l > r : l === r;
  };
  return predicate(expression, 0);
}

function expressionPaths(expression: ContractPredicate): string[] {
  const paths: string[] = [];
  let nodes = 0;
  const bound = (depth: number) => {
    if (++nodes > 2048 || depth > 24) throw new Error("Expression is too large/deep");
  };
  const object = (v: unknown): Record<string, unknown> => {
    if (!v || typeof v !== "object" || Array.isArray(v) || ![Object.prototype, null].includes(Object.getPrototypeOf(v)))
      throw new Error("Malformed expression object");
    return v as Record<string, unknown>;
  };
  const exact = (v: Record<string, unknown>, keys: string[]) => {
    if (Object.keys(v).length !== keys.length || keys.some((key) => !Object.hasOwn(v, key)))
      throw new Error("Malformed expression fields");
  };
  const path = (v: unknown) => {
    if (typeof v !== "string") throw new Error("Malformed metric path");
    pathParts(v);
    paths.push(v);
  };
  const list = (v: unknown, visit: (x: unknown, depth: number) => void, depth: number) => {
    if (!Array.isArray(v) || !v.length) throw new Error("Empty/malformed expression operands");
    for (const item of v) visit(item, depth + 1);
  };
  const metric = (v: unknown, depth: number): void => {
    bound(depth);
    if (typeof v === "number") {
      if (!Number.isFinite(v)) throw new Error("Nonfinite metric");
      return;
    }

    const m = object(v);
    if (Object.hasOwn(m, "path")) {
      exact(m, ["path"]);
      path(m.path);
    } else if (Object.hasOwn(m, "dimension")) {
      exact(m, ["dimension"]);
      const d = object(m.dimension);
      exact(d, ["path", "axis"]);
      path(d.path);
      if (d.axis !== "width" && d.axis !== "height") throw new Error("Unknown dimension axis");
    } else if (Object.hasOwn(m, "multiply")) {
      exact(m, ["multiply"]);
      list(m.multiply, metric, depth);
    } else throw new Error("Unknown metric operator");
  };
  const predicate = (v: unknown, depth: number): void => {
    bound(depth);
    const p = object(v);
    if (Object.hasOwn(p, "all")) {
      exact(p, ["all"]);
      list(p.all, predicate, depth);
    } else if (Object.hasOwn(p, "any")) {
      exact(p, ["any"]);
      list(p.any, predicate, depth);
    } else if (Object.hasOwn(p, "moduloZero")) {
      exact(p, ["moduloZero"]);
      const m = object(p.moduloZero);
      exact(m, ["value", "divisor"]);
      metric(m.value, depth + 1);
      metric(m.divisor, depth + 1);
    } else {
      exact(p, ["compare", "left", "right"]);
      if (typeof p.compare !== "string" || !["lte", "gt", "eq"].includes(p.compare))
        throw new Error("Unknown comparison operator");
      metric(p.left, depth + 1);
      metric(p.right, depth + 1);
    }
  };
  predicate(expression, 0);
  return paths;
}

function missingFilterFacts(rule: ContractRule, context: CapabilityContext): boolean {
  if ((rule.kind !== "count" && rule.kind !== "sum") || !rule.filters) return false;
  return rule.paths.some((path) => {
    const schema = rule.filters?.[path];
    if (schema === undefined) return false;
    const check = validator(schema);
    return selectContractValues(context, path).some((item) => {
      check(item);
      return (check.errors ?? []).some(
        (e) => e.keyword === "required" && serverFactPath(`${e.instancePath}/${String(e.params.missingProperty)}`),
      );
    });
  });
}

export function evaluateCapabilityRule(rule: ContractRule, context: CapabilityContext): boolean {
  if (!matchesCapabilityCondition(rule.when, context)) return true;
  if (missingFilterFacts(rule, context)) return false;
  if (rule.kind === "expression") return expressionEvaluation(rule.expression, context);
  if (rule.kind === "forEach")
    return selectContractValues(context, rule.path).every((item) =>
      rule.rules.every((child) => evaluateCapabilityRule(child, { ...context, item })),
    );
  if (rule.kind === "difference")
    return inRange(numericAt(context, rule.leftPath)! - numericAt(context, rule.rightPath)!, rule, context);
  if (rule.kind === "assert") return matchesCapabilityCondition(rule.schema, context);
  if (rule.kind === "same") {
    const values = rule.paths.flatMap((path) => selectContractValues(context, path));
    return values.every(
      (v) => (typeof v === "string" || (typeof v === "number" && Number.isFinite(v))) && v === values[0],
    );
  }

  if (rule.kind === "unique") {
    const values = rule.paths.flatMap((path) => selectContractValues(context, path));
    if (values.some((v) => typeof v !== "string" && typeof v !== "number")) return false;
    const keys = values.map((v) => (rule.caseInsensitive && typeof v === "string" ? v.toLowerCase() : v));
    return new Set(keys).size === keys.length;
  }

  if (rule.kind === "ordered") {
    const values = selectContractValues(context, rule.path);
    return values.every(
      (value, i) =>
        typeof value === "number" &&
        Number.isFinite(value) &&
        (i === 0 ||
          ((rule.strict ? value > (values[i - 1] as number) : value >= (values[i - 1] as number)) &&
            (rule.minSeparation === undefined || value - (values[i - 1] as number) >= rule.minSeparation - 1e-9))),
    );
  }

  if (rule.kind === "range")
    return selectContractValues(context, rule.path).every((v) => typeof v === "number" && inRange(v, rule, context));
  let total = 0;
  for (const path of rule.paths) {
    const values = selectContractValues(context, path).filter((item) =>
      matchesCapabilityCondition(rule.filters?.[path], item),
    );
    const weight = rule.weights?.[path] ?? 1;
    if (!Number.isFinite(weight)) return false;
    if (rule.kind === "sum" && values.some((v) => typeof v !== "number" || !Number.isFinite(v))) return false;
    total += weight * (rule.kind === "count" ? values.length : (values as number[]).reduce((a, b) => a + b, 0));
  }

  const equals = numericAt(context, rule.equalsPath);
  return inRange(total, rule, context) && (equals === undefined || total === equals);
}

const serverFactPath = (path: string) =>
  /(?:^|[./])(metadata|lineage|contentType|format|sizeBytes)(?:[./]|$)/.test(path);

export function capabilityConditionState(
  schema: ContractSchema | undefined,
  context: unknown,
  phase: "dispatch" | "preview" = "dispatch",
): "match" | "no-match" | "unverified" {
  if (matchesCapabilityCondition(schema, context)) return "match";
  if (
    phase === "preview" &&
    schema !== undefined &&
    schemaIssues(schema, context, "").some((i) => serverFactPath(i.path))
  )
    return "unverified";
  return "no-match";
}

// A sole declared operation is unambiguous after switching models. Preserve
// stored parameters; multiple operations still require an actual supported choice.
export function effectiveCapabilityMode(contract: CapabilityContract | undefined, mode: unknown): string {
  const stored = typeof mode === "string" ? mode : "";
  if (!contract || contract.execution === "constraints" || contract.modes.some((m) => m.id === stored)) return stored;
  const only = contract.modes.length === 1 ? contract.modes[0].id : undefined;
  // Only an UNSET mode (never chosen) resolves to the contract's declared
  // defaultMode. A non-empty stored mode that is no longer declared (saved
  // before a contract update) is returned unchanged so dispatch rejects it
  // instead of silently routing a paid request to another mode's endpoint.
  // Single-mode contracts keep their sole mode; multi-mode contracts with no
  // default also return the empty value so dispatch rejects.
  if (stored === "") return contract.defaultMode ?? only ?? stored;
  return only ?? stored;
}

// Read only mode-discriminated role cardinality, never the provider's full
// schema. This selects between e.g. one-frame/two-frame routes without locally
// predicting format, prompt or settings validity. If all shapes are incomplete,
// the best route remains available for the provider's own validation.
function modeInputDistance(contract: CapabilityContract, context: CapabilityContext, mode: string): number {
  const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const schema = contract.schema;
  if (!object(schema) || !Array.isArray(schema.anyOf)) return 0;
  const branches = schema.anyOf.filter((b) => {
    if (!object(b) || !object(b.properties) || !object(b.properties.mode)) return false;
    const d = b.properties.mode;
    return d.const === mode || (Array.isArray(d.enum) && d.enum.includes(mode));
  });
  if (branches.length !== 1) return 0;
  const branch = branches[0] as Record<string, unknown>,
    properties = branch.properties as Record<string, unknown>;
  if (!object(properties.roles)) return 0;
  const roles = properties.roles,
    defs = object(roles.properties) ? roles.properties : {};
  const required = Array.isArray(roles.required) ? roles.required : [];
  let distance = 0;
  for (const role of contract.roles) {
    if (role.kind === "structured") continue; // Structured fields need a reachable authoring mode before their first item.
    const count = context.roles?.[role.role]?.length ?? 0,
      def = defs[role.role];
    const min = object(def) && typeof def.minItems === "number" ? def.minItems : required.includes(role.role) ? 1 : 0;
    const max = object(def) && typeof def.maxItems === "number" ? def.maxItems : Infinity;
    distance += Math.max(0, min - count) + Math.max(0, count - max);
  }

  return distance;
}

// Infer routing from populated inputs, not persisted UI state. Empty alternative
// input families do not expose empty routing choices. With inputs, all
// accepting modes remain real choices. Ties
// are real choices and retain the saved selection. No model IDs or labels here.
export function resolveCapabilityMode(
  contract: CapabilityContract | undefined,
  context: CapabilityContext,
  phase: "dispatch" | "preview" = "dispatch",
): { mode: string; candidates: string[]; conflict: boolean } {
  const fallback = effectiveCapabilityMode(contract, context.mode);
  if (!contract || contract.execution === "constraints") return { mode: fallback, candidates: [], conflict: false };
  if (context.mode && !contract.modes.some((m) => m.id === context.mode))
    return { mode: context.mode, candidates: [], conflict: false };
  const inputs = contract.roles.filter((r) => r.kind !== "text");
  const populated = inputs.filter(
    (r) =>
      (context.roles?.[r.role]?.length ?? 0) > 0 &&
      (context.connectedRoles?.includes(r.role) ||
        contract.modes.some((m) => capabilityConditionState(r.when, { ...context, mode: m.id }, phase) !== "no-match")),
  );
  const eligible = contract.modes.filter((m) => {
    const ctx = { ...context, mode: m.id };
    return (
      capabilityConditionState(m.when, ctx, phase) !== "no-match" &&
      populated.every((r) => capabilityConditionState(r.when, ctx, phase) !== "no-match")
    );
  });
  const scored = eligible.map((m) => ({
    id: m.id,
    missing:
      modeInputDistance(contract, context, m.id) +
      inputs.filter(
        (r) =>
          r.kind !== "structured" &&
          !populated.includes(r) &&
          r.when !== undefined &&
          capabilityConditionState(r.when, { ...context, mode: m.id }, phase) !== "no-match",
      ).length,
  }));
  const best = Math.min(...scored.map((m) => m.missing));
  const accepting = scored.filter((m) => m.missing === best).map((m) => m.id);
  // Equivalent routes are not a product choice. Compare the actual declarative
  // request and its active projections, not mode names. A mode-valued binding
  // remains distinct even when the rest of its mapping is identical.
  const signatures = new Map<string, string[]>();
  for (const mode of accepting) {
    const ctx = { ...context, mode },
      request = contract.requestsByMode?.[mode] ?? contract.request;
    const signature = JSON.stringify({
      request,
      modeValue: request && JSON.stringify(request.bindings).includes('"from":"mode') ? mode : undefined,
      settings: contract.settings
        .filter((s) => capabilityConditionState(s.when, ctx, phase) !== "no-match")
        .map((s) => s.key),
      roles: contract.roles
        .filter((r) => capabilityConditionState(r.when, ctx, phase) !== "no-match")
        .map((r) => r.role),
    });
    const group = signatures.get(signature) ?? [];
    group.push(mode);
    signatures.set(signature, group);
  }

  const candidates = [...signatures.values()].map((group) =>
    group.includes(fallback) ? fallback : group.includes(contract.defaultMode ?? "") ? contract.defaultMode! : group[0],
  );
  const mode =
    candidates.length === 1
      ? candidates[0]
      : candidates.includes(fallback)
        ? fallback
        : candidates.includes(contract.defaultMode ?? "")
          ? contract.defaultMode!
          : (candidates[0] ?? fallback);
  return { mode, candidates, conflict: contract.modes.length > 0 && eligible.length === 0 };
}

export function inferredCapabilityContext(
  contract: CapabilityContract | undefined,
  context: CapabilityContext,
  phase: "dispatch" | "preview" = "dispatch",
): CapabilityContext {
  return { ...context, mode: resolveCapabilityMode(contract, context, phase).mode };
}

export function validateCapabilityContext(
  contract: CapabilityContract,
  context: CapabilityContext,
  options: { phase?: "dispatch" | "preview" } = {},
): CapabilityIssue[] {
  context = inferredCapabilityContext(contract, context, options.phase ?? "dispatch");
  if (contract.execution === "constraints")
    return validateCapabilityContext(
      {
        ...contract,
        execution: "replace",
        modes: [{ id: context.mode, label: context.mode }],
        settings: Object.keys(context.settings).map((key) => ({ key, label: key, schema: true })),
        roles: Object.keys(context.roles).map((role) => ({
          role,
          label: role,
          kind: "structured" as const,
          schema: true,
        })),
      },
      context,
      options,
    );
  // A mode the contract does not declare (for example saved before a contract
  // update) is rejected here, never mapped to another mode's request.
  if (contract.modes.length > 0 && !contract.modes.some((m) => m.id === context.mode))
    return [{ code: "unknown_mode", path: "mode", message: "Select a supported capability mode" }];
  const issues: CapabilityIssue[] = [];
  if (resolveCapabilityMode(contract, context, options.phase ?? "dispatch").conflict)
    issues.push({
      code: "input_mode_conflict",
      path: "roles",
      message: "No mode accepts these inputs together. Disconnect a conflicting input or change its settings.",
    });
  // A setting the contract declares required (the provider rejects the task without it, e.g. Seedream
  // quality, 422) must be chosen before dispatch: fail here with a field issue instead of sending a task
  // the provider refuses. Only settings applicable to the current mode/operation are checked. Declared
  // schema defaults are provider-side documentation and are never sent, so they do not satisfy this.
  for (const setting of contract.settings) {
    if (!setting.required || capabilityConditionState(setting.when, context, "dispatch") !== "match") continue;
    const value = context.settings[setting.key];
    if (value === undefined || value === null || value === "")
      issues.push({
        code: "schema",
        path: `settings.${setting.key}`,
        keyword: "required",
        missingProperty: setting.key,
        message: `${setting.label} is required`,
      });
  }

  // All asset references are resolved to server-owned views before validation,
  // including assets inside settings. MIME is not document identity evidence.
  const checkDocuments = (value: unknown, path: string): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => checkDocuments(item, `${path}.${index}`));
      return;
    }

    const asset = value as Record<string, unknown>;
    if ((asset.kind === "document" || asset.kind === "midi") && typeof asset.assetId === "string") {
      const metadata = asset.metadata as Record<string, unknown> | undefined;
      if (metadata?.providerEligibility !== "eligible")
        issues.push({
          code: asset.kind === "midi" ? "midi_identity_unverified" : "document_identity_unverified",
          path: `${path}.metadata.providerEligibility`,
          message:
            asset.kind === "midi"
              ? "MIDI identity is not verified for provider use"
              : "Document identity is not verified for provider use",
          ...(options.phase === "preview" ? { severity: "unverified" as const } : {}),
        });
      return;
    }

    for (const [key, item] of Object.entries(asset)) checkDocuments(item, `${path}.${key}`);
  };
  checkDocuments(context.roles, "roles");
  checkDocuments(context.settings, "settings");
  if (contract.version !== 2)
    return [{ code: "contract_version", path: "", message: "Unsupported capability contract version" }];
  // Model-input acceptance belongs to the provider. Keep document identity security only.
  return issues;
}

// Roles that hold connected inputs but do not apply in the effective mode. Their request
// bindings are not sent, so the provider would silently never see them (Seedream 5 Pro in
// Text mode generated from the prompt alone while an image was connected). Callers raise a
// clear error instead of dropping the input.
export function inactiveRolesWithInputs(
  contract: CapabilityContract,
  context: CapabilityContext,
  connected: readonly string[],
): { role: string; label: string }[] {
  if (contract.execution === "constraints") return [];
  const ctx = { ...context, mode: effectiveCapabilityMode(contract, context.mode) };
  return contract.roles
    .filter(
      (r) =>
        r.kind !== "structured" &&
        r.kind !== "text" &&
        connected.includes(r.role) &&
        capabilityConditionState(r.when, ctx, "dispatch") === "no-match",
    )
    .map((r) => ({ role: r.role, label: r.label }));
}

export class CapabilityValidationError extends Error {
  constructor(public readonly issues: CapabilityIssue[]) {
    super(issues.map((i) => `${i.path}: ${i.message}`).join("; "));
  }
}

// Deliberate public projection, never serialize the error/context object.
export function capabilityValidationErrorBody(error: CapabilityValidationError) {
  return {
    error: {
      code: "invalid_capability_inputs",
      message: "Check the highlighted capability inputs",
      issues: error.issues.map(({ code, path, keyword, missingProperty, paths, message, severity }) => ({
        code,
        path,
        ...(keyword ? { keyword } : {}),
        ...(missingProperty ? { missingProperty } : {}),
        ...(paths ? { paths: [...paths] } : {}),
        message,
        ...(severity ? { severity } : {}),
      })),
    },
  };
}

export function assertCapabilityContext(contract: CapabilityContract, context: CapabilityContext): void {
  const issues = validateCapabilityContext(contract, context);
  if (issues.length) throw new CapabilityValidationError(issues);
}

function setPath(root: Record<string, unknown>, path: string, value: unknown): void {
  const parts = pathParts(path);
  if (parts.includes("*")) throw new Error("Request destinations cannot contain wildcards");
  let current = root;
  for (const part of parts.slice(0, -1)) {
    if (
      Object.hasOwn(current, part) &&
      (current[part] === null || typeof current[part] !== "object" || Array.isArray(current[part]))
    )
      throw new Error(`Overlapping request mapping: ${path}`);
    if (!Object.hasOwn(current, part)) current[part] = {};
    current = current[part] as Record<string, unknown>;
  }

  const last = parts.at(-1)!;
  if (Object.hasOwn(current, last)) throw new Error(`Duplicate request mapping: ${path}`);
  current[last] = value;
}

function encodeMappedValue(value: unknown, encode: "string" | "number" | undefined): unknown {
  if (encode === undefined) return value;
  if (encode === "string") {
    if (typeof value !== "number" || !Number.isFinite(value))
      throw new Error("String wire encoding requires a finite number");
    return String(value);
  }

  // Explicit wire encoding only, never validation-time type coercion.
  if (typeof value !== "string" || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value)))
    throw new Error("Numeric wire encoding requires a numeric string");
  return Number(value);
}

function mappedInput(bindings: readonly ContractRequestBinding[], root: unknown): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  for (const binding of bindings) {
    if (!matchesCapabilityCondition(binding.when, root)) continue;
    if ("value" in binding) {
      setPath(input, binding.to, binding.value);
      continue;
    }

    const values = selectContractValues(root, binding.from);
    if (!values.length) continue;
    if (binding.shape === "one" && values.length !== 1)
      throw new Error(`Scalar mapping has ${values.length} values: ${binding.from}`);
    const mapped = values.map((value) =>
      binding.map ? mappedInput(binding.map, value) : encodeMappedValue(value, binding.encode),
    );
    if (binding.map && binding.encode) throw new Error("A projection cannot also use primitive wire encoding");
    if (binding.shape === "join" && mapped.some((v) => typeof v !== "string"))
      throw new Error("Joined mappings require strings");
    setPath(
      input,
      binding.to,
      binding.shape === "many" ? mapped : binding.shape === "join" ? mapped.join(binding.separator ?? "\n") : mapped[0],
    );
  }

  return input;
}

export function buildCapabilityRequest(
  contract: CapabilityContract,
  context: CapabilityContext,
): { model: string; input: Record<string, unknown> } {
  if (contract.execution === "constraints")
    throw new Error("Constraint-only contracts keep their native provider adapter");
  context = inferredCapabilityContext(contract, context);
  assertCapabilityContext(contract, context);
  const mapping = contract.requestsByMode?.[context.mode] ?? contract.request;
  if (!mapping) throw new Error(`No qualified request mapping for mode ${context.mode}`);
  // Project declared operation/format applicability at the outgoing boundary.
  // This is not validation: stored settings/roles are untouched, unknown conditions
  // remain available, and a no-match never raises a predicted provider error.
  const inactive = new Set(
    contract.settings
      .filter((setting) => capabilityConditionState(setting.when, context, "preview") === "no-match")
      .map((setting) => setting.key),
  );
  const settings = Object.fromEntries(Object.entries(context.settings).filter(([key]) => !inactive.has(key)));
  const inactiveRoles = new Set(
    contract.roles
      .filter((role) => capabilityConditionState(role.when, context, "preview") === "no-match")
      .map((role) => role.role),
  );
  const roles = Object.fromEntries(Object.entries(context.roles).filter(([key]) => !inactiveRoles.has(key)));
  return { model: mapping.model, input: mappedInput(mapping.bindings, { ...context, settings, roles }) };
}

function publicProjectionValue(
  value: unknown,
  projection: NonNullable<import("./capability-contract.js").ContractOutput["publicProjection"]>,
): unknown {
  if (projection === "private") return undefined;
  if (projection === "scalar") {
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    )
      return value;
    throw new Error("Declared scalar public result is not a scalar");
  }

  const project = (item: unknown) => {
    const out: Record<string, unknown> = {};
    for (const [key, path] of Object.entries(projection.fields)) {
      const values = selectContractValues(item, path);
      if (values.length > 1) throw new Error("Public metadata projection must select one scalar per field");
      if (!values.length) continue;
      const v = values[0];
      if (
        v !== null &&
        typeof v !== "string" &&
        typeof v !== "boolean" &&
        !(typeof v === "number" && Number.isFinite(v))
      )
        throw new Error("Public metadata fields must be declared scalars");
      setPath(out, key, v);
    }

    return out;
  };
  if (projection.items) {
    if (!Array.isArray(value)) throw new Error("Public metadata item projection requires an array");
    return value.map(project);
  }

  return project(value);
}

// A wildcard's source array index is identity, never the ordinal after filtering
// absent optional fields. Multiple wildcards need a reviewed correlation model.
function indexedOutputValues(root: unknown, path: string): { index: number; value: unknown }[] {
  const parts = pathParts(path);
  if (parts.filter((p) => p === "*").length > 1) throw new Error("Output collection has ambiguous nested indices");
  let entries: { index: number; value: unknown }[] = [{ index: 0, value: root }];
  for (const part of parts)
    entries = entries.flatMap(({ index, value }) => {
      if (value === null || typeof value !== "object") return [];
      if (part === "*") {
        if (!Array.isArray(value)) throw new Error("Output wildcard requires an ordered array");
        return value.map((value, index) => ({ index, value }));
      }

      return Object.hasOwn(value, part) ? [{ index, value: (value as Record<string, unknown>)[part] }] : [];
    });
  return entries;
}

export function collectCapabilityResults(contract: CapabilityContract, raw: unknown): CapabilityResult[] {
  const results: CapabilityResult[] = [];
  for (const output of contract.outputs ?? []) {
    if (!matchesCapabilityCondition(output.when, raw)) continue;
    const values = indexedOutputValues(raw, output.path);
    if (output.required && !values.length) throw new Error(`Missing required output: ${output.name}`);
    for (const { index, value } of values) {
      if (output.schema) {
        const issues = schemaIssues(output.schema, value, output.path);
        if (issues.length) throw new CapabilityValidationError(issues);
      }

      if (
        (output.transport ?? (output.kind === "structured" ? "value" : "url")) === "url" &&
        (typeof value !== "string" || !value)
      )
        throw new Error(`Invalid media URL at ${output.path}`);
      const publicValue = output.publicProjection ? publicProjectionValue(value, output.publicProjection) : undefined;
      results.push({
        name: output.name,
        index,
        kind: output.kind,
        primary: !!output.primary,
        ...(publicValue === undefined ? {} : { publicValue }),
        ...((output.transport ?? (output.kind === "structured" ? "value" : "url")) === "value"
          ? { value }
          : { url: value as string }),
      });
    }
  }

  const identities = new Set<string>();
  for (const result of results) {
    const key = JSON.stringify([result.name, result.index]);
    if (identities.has(key)) throw new Error("Ambiguous capability output identity");
    identities.add(key);
  }

  return results;
}
