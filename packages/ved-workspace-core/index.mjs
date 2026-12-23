// Normal build routing for this checkout's core, independent of shared node_modules workspace links.
import { readFileSync, lstatSync, realpathSync, readdirSync } from "node:fs";
import { dirname, resolve, relative, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
export const workspaceRoot = fileURLToPath(new URL("../../", import.meta.url));

const expectedExports = {
  "./*": { types: "./dist/*.d.ts", import: "./dist/*.js" },
  "./*.js": { types: "./dist/*.d.ts", import: "./dist/*.js" },
  "./package.json": "./package.json",
};

function fail() {
  throw new Error("Invalid or unavailable checkout opencut-core build; build this checkout core first");
}

function within(root, path) {
  const r = relative(root, path);
  return r === "" || (!isAbsolute(r) && r !== ".." && !r.startsWith(".." + sep));
}

function realEntry(root, path, directory = false) {
  if (!within(root, path)) fail();
  // No symlink component, including one pointing back inside. Builds should use owned ordinary files.
  let p = root;
  if (lstatSync(p).isSymbolicLink() || !lstatSync(p).isDirectory()) fail();
  for (const part of relative(root, path).split(sep).filter(Boolean)) {
    p = resolve(p, part);
    if (lstatSync(p).isSymbolicLink()) fail();
  }

  const s = lstatSync(path);
  if (directory ? !s.isDirectory() : !s.isFile()) fail();
  if (!within(realpathSync(root), realpathSync(path))) fail();
  return path;
}

function same(a, b) {
  if (typeof a !== typeof b || a === null || b === null) return a === b;
  if (typeof a !== "object") return a === b;
  const ak = Object.keys(a).sort(),
    bk = Object.keys(b).sort();
  return JSON.stringify(ak) === JSON.stringify(bk) && ak.every((k) => same(a[k], b[k]));
}

export function createWorkspaceCoreResolver(repoRoot = workspaceRoot) {
  const coreRoot = resolve(repoRoot, "packages/opencut-core");
  function checked(path, directory = false) {
    try {
      return realEntry(coreRoot, path, directory);
    } catch {
      return fail();
    }
  }

  const packageFile = checked(resolve(coreRoot, "package.json"));
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(packageFile, "utf8"));
  } catch {
    fail();
  }

  if (pkg.name !== "opencut-core" || pkg.type !== "module" || !same(pkg.exports, expectedExports)) fail();
  function resolveCore(specifier) {
    if (specifier !== "opencut-core" && !specifier.startsWith("opencut-core/")) return null;
    if (specifier === "opencut-core/package.json") return checked(packageFile);
    const sub = specifier.slice("opencut-core/".length);
    if (!sub || !sub.split("/").every((s) => /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(s))) fail();
    // Most-specific export pattern first, matching Node's './*.js' over './*'.
    const stem = sub.endsWith(".js") ? sub.slice(0, -3) : sub;
    return checked(resolve(coreRoot, "dist", stem + ".js"));
  }

  function asset(name) {
    if (!["fonts/bundled", "fonts/atlas", "LICENSE-OPENCUT"].includes(name)) fail();
    const path = checked(resolve(coreRoot, name), name !== "LICENSE-OPENCUT");
    function scan(p) {
      for (const entry of readdirSync(p)) {
        const child = resolve(p, entry),
          st = lstatSync(child);
        if (st.isSymbolicLink()) fail();
        if (st.isDirectory()) {
          checked(child, true);
          scan(child);
        } else checked(child);
      }
    }

    if (name !== "LICENSE-OPENCUT") scan(path);
    return path;
  }

  return { coreRoot, resolveCore, asset };
}

export function workspaceCoreEsbuildPlugin() {
  const core = createWorkspaceCoreResolver();
  return {
    name: "checkout-opencut-core",
    setup(build) {
      build.onResolve({ filter: /^opencut-core(?:\/|$)/ }, (args) => ({ path: core.resolveCore(args.path) }));
    },
  };
}

export function workspaceCoreVitePlugin() {
  const core = createWorkspaceCoreResolver();
  return {
    name: "checkout-opencut-core",
    enforce: "pre",
    resolveId(id) {
      return core.resolveCore(id);
    },
  };
}
