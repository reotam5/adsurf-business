// The provider field that carries reference images in the v2 contract must match the legacy registry's
// refField for the same model (a different field name means the provider never receives the images).
import {AUDITED_MODEL_CONTRACTS} from "../src/node-studio/audited-model-contracts.ts";
import {IMAGE_MODELS} from "../src/image-models.ts";
const problems: string[] = []; let checked = 0, skipped: string[] = [];
for (const m of IMAGE_MODELS as readonly Record<string, any>[]) {
  const c = (AUDITED_MODEL_CONTRACTS as Record<string, any>)[m.id];
  if (!c || c.execution === "constraints" || !m.refField || !m.maxRefs) continue;
  const reqs = Object.entries(c.requestsByMode ?? { default: c.request }) as [string, any][];
  const hits = reqs.filter(([, r]) => (r.bindings ?? []).some((b: any) => /^roles\.reference_images/.test(String(b.from ?? ""))));
  if (!hits.length) { skipped.push(m.id); continue; }
  for (const [mode, r] of hits) {
    checked++;
    const b = r.bindings.find((x: any) => /^roles\.reference_images/.test(String(x.from ?? "")));
    const legacyRoot = String(m.refField);
    if (b.to !== legacyRoot && !String(b.to).startsWith(legacyRoot + ".")) problems.push(`${m.id}/${mode}: v2 sends references as "${b.to}", legacy registry uses "${legacyRoot}"`);
  }
}
if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
console.log(`ok: ${checked} reference mappings match the legacy refField` + (skipped.length ? ` (no reference_images binding: ${skipped.join(", ")})` : ""));
