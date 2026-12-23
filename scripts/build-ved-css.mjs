import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import postcss from "postcss";
import prefixSelector from "postcss-prefix-selector";
// Build all fork utilities, then isolate every selector to the editor overlay.
// Portals mount inside that overlay, not document.body.
mkdirSync("apps/web/src/ved-generated", { recursive: true });

execFileSync(
  "node_modules/.bin/tailwindcss",
  ["-i", "apps/web/src/ved-tailwind.css", "-o", "apps/web/src/ved-generated/fork.raw.css", "--minify"],
  { stdio: "inherit" },
);

const css = readFileSync("apps/web/src/ved-generated/fork.raw.css", "utf8");

const result = await postcss([
  prefixSelector({
    prefix: ".ved-editor-veil",
    transform(prefix, selector) {
      if (selector.includes(".ved-editor-veil")) return selector;
      if (selector === ":root" || selector === ":host") return prefix;
      if (selector === "html" || selector === "body") return prefix;
      return `${prefix} ${selector}`;
    },
  }),
]).process(css, { from: undefined });

writeFileSync("apps/web/src/ved-generated/fork.css", result.css);
