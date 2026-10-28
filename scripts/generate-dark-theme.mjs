import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const postcss = require("postcss");
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(rootDir, "apps/web/src/style.css");
const outputPath = path.join(rootDir, "apps/web/src/theme-dark.css");
const source = postcss.parse(fs.readFileSync(sourcePath, "utf8"), { from: sourcePath });

function parseColor(value) {
  const normalized = value.toLowerCase();
  if (normalized === "white") return { r: 255, g: 255, b: 255, a: 1 };
  if (normalized === "black") return { r: 0, g: 0, b: 0, a: 1 };
  if (!/^#[\da-f]{3,8}$/i.test(value)) return null;
  let hex = value.slice(1);
  if (hex.length === 3 || hex.length === 4) hex = [...hex].map((ch) => ch + ch).join("");
  if (hex.length !== 6 && hex.length !== 8) return null;
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
    a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
  };
}

function stats(color) {
  const max = Math.max(color.r, color.g, color.b);
  const min = Math.min(color.r, color.g, color.b);
  const delta = max - min;
  let hue = 0;
  if (delta) {
    if (max === color.r) hue = ((color.g - color.b) / delta) % 6;
    else if (max === color.g) hue = (color.b - color.r) / delta + 2;
    else hue = (color.r - color.g) / delta + 4;
    hue = (hue * 60 + 360) % 360;
  }
  return { brightness: (color.r + color.g + color.b) / 3, saturation: max ? delta / max : 0, hue };
}

function toneForHue(hue) {
  if (hue >= 335 || hue < 45) return "accent";
  if (hue < 75) return "warning";
  if (hue < 165) return "success";
  if (hue < 255) return "info";
  if (hue < 325) return "violet";
  return "accent";
}

function colorToken(name, color) {
  if (color.a > 0.97) return `var(--theme-${name})`;
  return `rgb(var(--theme-${name}-rgb) / ${color.a.toFixed(2)})`;
}

function mapBackground(value) {
  const color = parseColor(value.trim());
  if (!color) return null;
  const { brightness, saturation, hue } = stats(color);
  if (brightness < 155) return null;
  if (color.a < 0.7) return null;
  if (saturation > 0.055 && brightness > 195) return colorToken(`${toneForHue(hue)}-surface`, color);
  if (saturation > 0.16) return null;
  const normalized = value.toLowerCase();
  if (["#f8f8f6", "#f8f7f4", "#f7f6f3", "#f8f7f5"].includes(normalized)) return colorToken("page-background", color);
  if (brightness >= 253) return colorToken("surface", color);
  if (brightness >= 245) return colorToken("page-background", color);
  if (brightness >= 220) return colorToken("surface-raised", color);
  return colorToken("surface-soft", color);
}

function mapText(value) {
  const color = parseColor(value.trim());
  if (!color || color.a < 0.85) return null;
  const { brightness, saturation, hue } = stats(color);
  if (brightness > 224) return null;
  if (saturation > 0.18 && brightness >= 82) return colorToken(`${toneForHue(hue)}-text`, color);
  if (brightness < 82) return colorToken("text", color);
  if (brightness < 145) return colorToken("text-secondary", color);
  if (brightness < 205) return colorToken("text-muted", color);
  return colorToken("text-faint", color);
}

function mapBorder(value) {
  const match = value.match(/(#[\da-f]{3,8}|\bwhite\b|\bblack\b)\s*$/i);
  if (!match) return null;
  const color = parseColor(match[1]);
  if (!color || color.a < 0.7) return null;
  const { brightness, saturation, hue } = stats(color);
  if (brightness < 145) return null;
  if (saturation > 0.055) return value.replace(match[1], colorToken(`${toneForHue(hue)}-border`, color));
  if (brightness > 248 && saturation < 0.025) return null;
  return value.replace(match[1], colorToken("border", color));
}

const generatedRules = [];
source.walkRules((rule) => {
  let parent = rule.parent;
  while (parent && parent.type !== "root") {
    if (parent.type === "atrule" && /keyframes/i.test(parent.name)) return;
    parent = parent.parent;
  }
  const selectors = rule.selectors.filter((selector) => selector !== ":root" && !selector.startsWith(":root "));
  if (!selectors.length) return;
  const mapped = [];
  rule.walkDecls((decl) => {
    let value = null;
    if (decl.prop === "color") value = mapText(decl.value);
    else if (decl.prop === "background" || decl.prop === "background-color") value = mapBackground(decl.value);
    else if (/^border(?:-[a-z]+)?$/.test(decl.prop)) value = mapBorder(decl.value);
    if (value) mapped.push(`${decl.prop}:${value}`);
  });
  if (mapped.length) generatedRules.push(`${selectors.map((selector) => `html[data-theme="dark"] ${selector}`).join(",\n")}{${mapped.join(";")}}`);
});

const themeBase = `/* Generated from the app's light-theme CSS by scripts/generate-dark-theme.mjs. */
:root {
  --theme-page-background: #f8f8f6;
  --theme-surface: #ffffff;
  --theme-surface-rgb: 255 255 255;
  --theme-surface-raised: #fbfaf8;
  --theme-surface-raised-rgb: 251 250 248;
  --theme-surface-soft: #f4f1eb;
  --theme-surface-soft-rgb: 244 241 235;
  --theme-accent: #c95133;
  --theme-accent-text: #c95133;
  --theme-accent-surface: #fff0e9;
  --theme-accent-border: #f1d6cb;
  --theme-success-surface: #eff8f3;
  --theme-success-border: #d7eadd;
  --theme-warning-surface: #fff6e1;
  --theme-warning-border: #ead9ab;
  --theme-info-surface: #eff5fa;
  --theme-info-border: #dbe7ef;
  --theme-violet-surface: #f5f0fa;
  --theme-violet-border: #e5d9ef;
  --theme-text: #242321;
  --theme-text-secondary: #4e4d48;
  --theme-text-muted: #898985;
  --theme-text-faint: #a4a19b;
  --theme-success-text: #39825c;
  --theme-warning-text: #a96829;
  --theme-info-text: #477e9f;
  --theme-violet-text: #765d91;
  --theme-border: #ebeae7;
  --border: #ebeae7;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  color: #eeeae4;
  background: #151413;
  --ink: #eeeae4;
  --muted: #a8a198;
  --line: #393632;
  --paper: #1c1b19;
  --theme-page-background: #151413;
  --theme-surface: #1d1b19;
  --theme-surface-rgb: 29 27 25;
  --theme-surface-raised: #242220;
  --theme-surface-raised-rgb: 36 34 32;
  --theme-surface-soft: #2c2926;
  --theme-surface-soft-rgb: 44 41 38;
  --theme-accent: #ff896b;
  --theme-accent-text: #ff896b;
  --theme-accent-surface: #38231d;
  --theme-page-background-rgb: 21 20 19;
  --theme-surface-raised-rgb: 36 34 32;
  --theme-surface-soft-rgb: 44 41 38;
  --theme-accent-text-rgb: 255 137 107;
  --theme-success-text-rgb: 133 200 155;
  --theme-warning-text-rgb: 233 193 107;
  --theme-info-text-rgb: 140 187 224;
  --theme-violet-text-rgb: 192 164 220;
  --theme-accent-surface-rgb: 56 35 29;
  --theme-accent-border: #674536;
  --theme-accent-border-rgb: 103 69 54;
  --theme-success-surface: #1c2d23;
  --theme-success-surface-rgb: 28 45 35;
  --theme-success-border: #365643;
  --theme-success-border-rgb: 54 86 67;
  --theme-warning-surface: #302919;
  --theme-warning-surface-rgb: 48 41 25;
  --theme-warning-border: #5a4c2a;
  --theme-warning-border-rgb: 90 76 42;
  --theme-info-surface: #1d2932;
  --theme-info-surface-rgb: 29 41 50;
  --theme-info-border: #354c5d;
  --theme-info-border-rgb: 53 76 93;
  --theme-violet-surface: #292231;
  --theme-violet-surface-rgb: 41 34 49;
  --theme-violet-border: #4a3a5b;
  --theme-violet-border-rgb: 74 58 91;
  --theme-text: #eeeae4;
  --theme-text-secondary: #c7c0b8;
  --theme-text-muted: #a49d95;
  --theme-text-faint: #8e8880;
  --theme-success-text: #85c89b;
  --theme-warning-text: #e9c16b;
  --theme-info-text: #8cbbe0;
  --theme-violet-text: #c0a4dc;
  --theme-border: #393632;
  --border: #393632;
}
:root[data-theme="light"] { color-scheme: light; }
body { background-color: var(--theme-page-background); color: var(--theme-text); }

/* Keep soft gradient surfaces legible while preserving decorative artwork. */
html[data-theme="dark"] .auth-art {
  background-color: #171615;
  background-image: radial-gradient(ellipse at 88% 12%, #29231e 0, transparent 44%), radial-gradient(ellipse at 14% 87%, #211f1c 0, transparent 35%);
}
html[data-theme="dark"] .bottom-feature { background: linear-gradient(120deg, #29231f, #211e1b); border-color: #39332e; }
html[data-theme="dark"] .marketing-final-cta { background: linear-gradient(115deg, #33241e, #25211e); border-color: #49332a; }
html[data-theme="dark"] .hero-art-glow { background: radial-gradient(ellipse, #34251f 0, #29221d 43%, transparent 72%); }
html[data-theme="dark"] .billing-account-meter-panel { background: linear-gradient(105deg, #1d1b19 0%, #241f1b 100%); }
html[data-theme="dark"] .billing-credit-meter-track { background: repeating-linear-gradient(90deg, #302b27 0, #302b27 calc(25% - 2px), #1d1b19 calc(25% - 2px), #1d1b19 25%); }
html[data-theme="dark"] .brand-wordmark-frame { display: none; }
html[data-theme="dark"] .brand-lockup-dark { display: flex; }
html[data-theme="dark"] .sidebar-open .sidebar-brand .brand-wordmark-frame { display: none; }
html[data-theme="dark"] .sidebar-open .sidebar-brand > span.brand-lockup-dark { display: flex; }
html[data-theme="dark"] .sidebar-open .sidebar-brand .brand-lockup-dark > span { display: block; }
html[data-theme="dark"] .detail-page.chat-view .chat-input-dock::before {
  background: linear-gradient(180deg, rgb(21 20 19 / 0%) 0%, rgb(21 20 19 / 93%) 48%, #151413 100%);
}
html[data-theme="dark"] .detail-page.chat-view .project-tabs { background: #151413; }
html[data-theme="dark"] .initial-loading { background: #151413; color: #eeeae4; }
html[data-theme="dark"] .skeleton { background: linear-gradient(100deg, #292725 30%, #35322e 48%, #292725 66%); }
html[data-theme="dark"] .route-loading { background: rgb(21 20 19 / 86%); }

.theme-selector { padding: 10px 7px 12px; margin: 2px 0 5px; border-bottom: 1px solid var(--line); }
.theme-selector-title { margin: 0 0 8px; color: var(--muted); font-size: 12px; font-weight: 600; }
.theme-selector-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; }
.theme-choice { min-height: 54px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; padding: 5px 2px; border: 1px solid transparent; border-radius: 7px; color: var(--muted); background: transparent; font: inherit; font-size: 12px; cursor: pointer; }
.theme-choice:hover { background: #f8f6f3; color: var(--theme-text-secondary); }
.theme-choice[aria-pressed="true"] { color: var(--theme-accent); background: var(--theme-accent-surface); border-color: var(--theme-accent-border); font-weight: 600; }
.theme-choice:focus-visible { outline: 2px solid var(--theme-accent); outline-offset: 1px; }
html[data-theme="dark"] .theme-choice:hover { background: #302b27; color: var(--theme-text); }
`;

fs.writeFileSync(outputPath, `${themeBase}\n${generatedRules.join("\n")}\n`);
console.log(`Generated ${generatedRules.length} dark theme override rules at ${path.relative(rootDir, outputPath)}.`);
