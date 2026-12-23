// Inserts blank lines between declaration blocks. Prettier keeps blank lines
// but never adds them, so block spacing needs its own pass.
// Run: node --import tsx scripts/format-blocks.mts [--check]
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const check = process.argv.includes("--check");
const extensions = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

// Mirrors .prettierignore, plus trees that are generated or vendored.
const skipped = [
  /(^|\/)node_modules\//,
  /(^|\/)dist\//,
  /(^|\/)\.output\//,
  /(^|\/)\.next\//,
  /(^|\/)\.turbo\//,
  /(^|\/)coverage\//,
  /(^|\/)docs\//,
  /(^|\/)vendor\//,
  /(^|\/)local-dev\//,
  /(^|\/)release(-output)?\//,
  /(^|\/)verify-shots\//,
  /(^|\/)soc-qa-[^/]*\//,
  /(^|\/)\.media-runtime\//,
  /(^|\/)apps\/web\/src\/ved-generated\//,
  /(^|\/)apps\/web\/public\/fonts\//,
  /(^|\/)packages\/opencut-core\/fonts\//,
  /\.tsbuildinfo$/,
];

const scriptKind = (file: string): ts.ScriptKind => {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (file.endsWith(".mts")) return ts.ScriptKind.MTS;
  if (file.endsWith(".cts")) return ts.ScriptKind.CTS;
  if (/\.(js|mjs|cjs)$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
};

const files: string[] = [];
const ignored: string[] = [];

// The walk starts at the repository root, not at a list of folders: a folder
// added later (deploy/, or a new package) must not be silently left unformatted.
const collect = (directory: string) => {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    // Dot folders are tool state (.git, .ruff_cache, .turbo), never sources.
    if (entry.isDirectory() && entry.name.startsWith(".")) continue;
    const full = path.join(directory, entry.name);
    const relative = path.relative(root, full).split(path.sep).join("/");
    const probe = entry.isDirectory() ? relative + "/" : relative;
    if (skipped.some((pattern) => pattern.test(probe))) {
      ignored.push(probe);
      continue;
    }

    if (entry.isDirectory()) collect(full);
    else if (extensions.some((extension) => entry.name.endsWith(extension))) files.push(full);
  }
};

collect(root);

// A braced control block is what reads as its own unit; a wrapped one-line
// `if (...) throw ...` stays with its neighbours.
const bracedBlock = (node: ts.Statement) => {
  if (ts.isIfStatement(node))
    return ts.isBlock(node.thenStatement) || (node.elseStatement !== undefined && ts.isBlock(node.elseStatement));
  if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node) || ts.isWhileStatement(node))
    return ts.isBlock(node.statement);
  if (ts.isDoStatement(node)) return ts.isBlock(node.statement);
  return ts.isTryStatement(node) || ts.isSwitchStatement(node);
};

const blankLinesBefore = (file: string, text: string): number[] => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const lines = text.split("\n");
  const lineOf = (position: number) => source.getLineAndCharacterOfPosition(position).line;
  const singleLine = (node: ts.Node) => lineOf(node.getEnd()) === lineOf(node.getStart(source));
  const insert = new Set<number>();

  const separate = (previous: ts.Node, next: ts.Node) => {
    if (ts.isImportDeclaration(previous) || ts.isImportDeclaration(next)) return;
    // A comment written directly above a declaration belongs to it, so the
    // blank line goes before the comment, never between the two.
    const comments = ts.getLeadingCommentRanges(text, next.getFullStart()) ?? [];
    const start = lineOf(comments.length ? comments[0].pos : next.getStart(source));
    if (start !== lineOf(previous.getEnd()) + 1) return;
    if ((lines[start - 1] ?? "").trim() === "") return;
    insert.add(start);
  };

  const visit = (node: ts.Node) => {
    if (ts.isSourceFile(node)) {
      for (let index = 1; index < node.statements.length; index++) {
        const previous = node.statements[index - 1];
        const next = node.statements[index];
        // Runs of one-line constants stay grouped; anything longer is a block.
        if (
          ts.isVariableStatement(previous) &&
          ts.isVariableStatement(next) &&
          singleLine(previous) &&
          singleLine(next)
        )
          continue;
        separate(previous, next);
      }
    }

    if (ts.isBlock(node) || ts.isModuleBlock(node)) {
      for (let index = 1; index < node.statements.length; index++) {
        const previous = node.statements[index - 1];
        if (!ts.isFunctionDeclaration(previous) && !ts.isClassDeclaration(previous) && !bracedBlock(previous)) continue;
        separate(previous, node.statements[index]);
      }
    }

    if (ts.isClassLike(node)) {
      for (let index = 1; index < node.members.length; index++) separate(node.members[index - 1], node.members[index]);
    }

    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...insert].sort((a, b) => a - b);
};

let changed = 0;
const unprocessed: string[] = [];

for (const file of files) {
  const relative = path.relative(root, file).split(path.sep).join("/");
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    unprocessed.push(`${relative}: could not be read (${(error as Error).message})`);
    continue;
  }

  // A file the parser cannot read would come back with no declarations and be
  // skipped without a word, so syntax errors are reported instead of swallowed.
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const syntaxErrors = (source as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics;
  if (syntaxErrors?.length) {
    const first = syntaxErrors[0];
    const at = source.getLineAndCharacterOfPosition(first.start ?? 0);
    unprocessed.push(`${relative}: ${syntaxErrors.length} syntax errors, first at line ${at.line + 1}`);
    continue;
  }

  const blank = blankLinesBefore(file, text);
  if (!blank.length) continue;
  changed += 1;
  if (check) {
    console.log(`${relative}: ${blank.length}`);
    continue;
  }

  const lines = text.split("\n");
  const carriage = text.includes("\r\n") ? "\r" : "";
  for (const index of [...blank].reverse()) lines.splice(index, 0, carriage);
  fs.writeFileSync(file, lines.join("\n"));
}

console.log(`${check ? "would change" : "changed"} ${changed} of ${files.length} files`);

if (ignored.length) console.log(`ignored ${ignored.length} paths: ${ignored.join(", ")}`);

for (const line of unprocessed) console.log(`not processed: ${line}`);

if (check && (changed || unprocessed.length)) process.exitCode = 1;

if (!check && unprocessed.length) process.exitCode = 1;
