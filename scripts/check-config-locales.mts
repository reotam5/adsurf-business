// No network, database, provider requests or application writes.
// Run: node --import tsx scripts/check-config-locales.mts
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { fileURLToPath } from "node:url";
// Catalog imports initialize a lazy DB client but never query it here. A
// non-routable placeholder keeps this offline check independent of secrets.
process.env.DATABASE_URL ??= "postgres://unused:unused@127.0.0.1:1/unused";

const { STUDIO_MODELS } = await import("../apps/api/src/node-studio/catalog.js");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entries = new Map<string, Set<string>>();

// Every collector is named here. A renamed function, file or map silently
// empties its collector, so the floor below fails loudly instead of this
// check quietly covering less while still printing ok.
const requiredCollectors = [
  "catalog: parameter labels, hints and helpers",
  "catalog: model labels",
  "catalog: result action labels",
  "catalog: mode labels",
  "catalog: field labels",
  "catalog: schema titles",
  "catalog: setting option values",
  "catalog: capabilityFieldPresentation labels and helpers",
  "web: capability-* component copy",
  "web: nodes.tsx PARAM_LABEL_JA",
  "web: nodes.tsx PARAM_LABEL_SHORT_JA",
  "web: nodes.tsx VALUE_LABEL_JA",
  "web: nodes.tsx PARAM_VALUE_UNIT_JA",
  "web: editor t() calls and JA strings",
];

const collectors = new Map<string, Set<string>>();
let collector = "";

const add = (value: unknown, source: string) => {
  if (typeof value === "string" && value.trim()) {
    const sources = entries.get(value) ?? new Set();
    sources.add(source);
    entries.set(value, sources);
    const collected = collectors.get(collector) ?? new Set<string>();
    collected.add(value);
    collectors.set(collector, collected);
  }
};

const schema = (value: unknown, source: string): void => {
  collector = "catalog: schema titles";
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((v) => schema(v, source));
    return;
  }

  for (const [key, child] of Object.entries(value)) {
    if (key === "title") add(child, source);
    else schema(child, source);
  }
};

// Enumerate actual declarations, including generated/audited contracts, rather
// than a fixed model list. Transport docs, rule IDs, model brands and saved
// user text are not configuration copy and are deliberately not collected.
const contracts = STUDIO_MODELS.flatMap((model) =>
  model.capabilities?.contract ? [[model.id, model.capabilities.contract] as const] : [],
);

for (const model of STUDIO_MODELS) {
  collector = "catalog: parameter labels, hints and helpers";
  const presentation = (v: unknown): void => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      v.forEach(presentation);
      return;
    }

    for (const [key, value] of Object.entries(v)) {
      if (["label", "hint", "helper"].includes(key)) add(value, `${model.id}:parameters`);
      else if (key !== "doc") presentation(value);
    }
  };
  presentation(model.parameters);
  collector = "catalog: model labels";
  add(model.label, `${model.id}:catalog label`);
  const advanced = model.parameters.advanced;
  if (Array.isArray(advanced))
    for (const field of advanced) {
      add(field.label, `${model.id}:legacy`);
      add(field.hint, `${model.id}:hint`);
    }
}

for (const [id, c] of contracts) {
  collector = "catalog: result action labels";
  for (const action of c.resultActions ?? []) add(action.label, `${id}:result action`);
  collector = "catalog: mode labels";
  for (const m of c.modes) add(m.label, `${id}:mode`);
  for (const f of [...c.roles, ...c.settings]) {
    collector = "catalog: field labels";
    add(f.label, `${id}:field`);
    schema(f.schema, `${id}:schema`);
  }

  schema(c.schema, `${id}:schema`);
  collector = "catalog: setting option values";
  for (const setting of c.settings) {
    const options = (v: unknown): void => {
      if (!v || typeof v !== "object") return;
      if (Array.isArray(v)) {
        v.forEach(options);
        return;
      }

      for (const [k, x] of Object.entries(v)) {
        if (k === "enum" && Array.isArray(x))
          x.filter(
            (v) =>
              typeof v === "string" &&
              !/(?:voice|model|template|persona)/i.test(setting.key) &&
              !/^(?:[\d.:]+(?:[pPkK])?|(?:mp4|mov|png|webp|jpeg|gif|svg))$/.test(v),
          ).forEach((v) => add(v, `${id}:option`));
        else options(x);
      }
    };
    options(setting.schema);
  }
}

// Catalog presentation overrides are user-facing too (e.g. trim helper text).
collector = "catalog: capabilityFieldPresentation labels and helpers";

const catalog = ts.createSourceFile(
  "catalog.ts",
  fs.readFileSync(path.join(root, "apps/api/src/node-studio/catalog.ts"), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);

const catalogVisit = (node: ts.Node) => {
  if (
    ts.isVariableDeclaration(node) &&
    node.name.getText(catalog) === "capabilityFieldPresentation" &&
    node.initializer
  ) {
    const visit = (child: ts.Node) => {
      if (
        ts.isPropertyAssignment(child) &&
        ["label", "helper"].includes(child.name.getText(catalog).replace(/^['"]|['"]$/g, "")) &&
        ts.isStringLiteral(child.initializer)
      )
        add(child.initializer.text, "catalog presentation");

      ts.forEachChild(child, visit);
    };
    visit(node.initializer);
  }

  ts.forEachChild(node, catalogVisit);
};

catalogVisit(catalog);

const editor = path.join(root, "apps/web/src/editor");

// Web presentation maps and literal helper text. Only strings containing JA
// or literal t() calls are copy here; import names, CSS, paths, keys and raw
// enum tokens are not. Nested/dynamic labels are supplied by the registry walk.
for (const filename of fs.readdirSync(editor).filter((f) => /^capability-.*\.tsx?$/.test(f))) {
  collector = "web: capability-* component copy";
  const source = ts.createSourceFile(
    filename,
    fs.readFileSync(path.join(editor, filename), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) &&
      (/[\u3040-\u30ff\u3400-\u9fff]/u.test(node.text) ||
        (ts.isCallExpression(node.parent) &&
          node.parent.arguments[0] === node &&
          /^(?:i18n\.)?t$/.test(node.parent.expression.getText(source))))
    )
      add(node.text, filename);

    ts.forEachChild(node, visit);
  };
  visit(source);
}

function literal(node: ts.Expression | undefined): any {
  if (!node) return undefined;
  if (ts.isStringLiteral(node)) return node.text;
  if (ts.isObjectLiteralExpression(node))
    return Object.fromEntries(
      node.properties.flatMap((p) =>
        ts.isPropertyAssignment(p) ? [[p.name.getText().replace(/^['"]|['"]$/g, ""), literal(p.initializer)]] : [],
      ),
    );

  return undefined;
}

// Legacy Node controls use web-side fallbacks when the catalog omits label.
// Audit all four parameter label/value/unit maps, plus the role/media maps
// used around model configuration. AST values are data, never executed.
const parameterFallbackMaps = new Set([
  "PARAM_LABEL_JA",
  "PARAM_LABEL_SHORT_JA",
  "VALUE_LABEL_JA",
  "PARAM_VALUE_UNIT_JA",
]);

for (const filename of [
  "nodes.tsx",
  "model-ports.ts",
  "named-output.ts",
  "node-label.ts",
  "connection-menu-plan.ts",
  "capability-preview.ts",
  "editor.tsx",
]) {
  const src = ts.createSourceFile(
    filename,
    fs.readFileSync(path.join(editor, filename), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) &&
      ts.isCallExpression(node.parent) &&
      node.parent.arguments[0] === node &&
      /^(?:i18n\.)?t$/.test(node.parent.expression.getText(src))
    ) {
      collector = "web: editor t() calls and JA strings";
      add(node.text, filename + ":translation call");
    }

    if (filename === "nodes.tsx") {
      if (ts.isVariableDeclaration(node) && parameterFallbackMaps.has(node.name.getText(src)) && node.initializer) {
        const sourceName = filename + ":" + node.name.getText(src);
        const map = node.name.getText(src);
        const collect = (child: ts.Node) => {
          if (ts.isStringLiteral(child)) {
            collector = "web: nodes.tsx " + map;
            add(child.text, sourceName);
          }

          ts.forEachChild(child, collect);
        };
        collect(node.initializer);
      }
    } else if (
      ["model-ports.ts", "named-output.ts"].includes(filename) &&
      ts.isStringLiteral(node) &&
      /[\u3040-\u30ff\u3400-\u9fff]/u.test(node.text)
    ) {
      collector = "web: editor t() calls and JA strings";
      add(node.text, filename);
    }

    ts.forEachChild(node, visit);
  };
  visit(src);
}

const source = ts.createSourceFile(
  "i18n.ts",
  fs.readFileSync(path.join(root, "apps/web/src/i18n.ts"), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);

let existing: any;

const find = (node: ts.Node) => {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === "resources") existing = literal(node.initializer);
  ts.forEachChild(node, find);
};

find(source);

const config = JSON.parse(fs.readFileSync(path.join(root, "apps/web/src/config-locales.json"), "utf8"));

if (/kie(?:[\s_-]*ai)?/i.test(JSON.stringify(config)))
  throw new Error("Provider name found in shipped configuration locale keys or values");

const resources = {
  en: { ...existing.en.translation, ...config.en },
  ja: { ...existing.ja.translation, ...config.ja },
};

const silent = requiredCollectors.filter((name) => !collectors.get(name)?.size);

if (silent.length) throw new Error(`Configuration locale collectors contributed nothing: ${silent.join("; ")}`);

const missing: string[] = [];

for (const [key, sources] of entries) {
  for (const lang of ["en", "ja"] as const) {
    const value = resources[lang][key];
    if (typeof value !== "string" || !value.trim())
      missing.push(`${lang}: ${JSON.stringify(key)} (${[...sources].join(", ")})`);
  }
}

if (process.argv.includes("--inventory")) console.log(JSON.stringify([...entries.keys()].sort(), null, 2));
else if (missing.length) {
  console.error(`Missing config translations (${missing.length}):\n${missing.join("\n")}`);
  process.exitCode = 1;
} else console.log(`ok: ${entries.size} configuration labels, modes, schema titles and helpers checked in EN and JA`);
