// Asserts every setting the legacy image/video registries mark required is also
// `required: true` in the v2 audited contract of the same model id. Without this,
// a model can migrate to v2 and silently start omitting a provider-required field.
import {AUDITED_MODEL_CONTRACTS} from "../src/node-studio/audited-model-contracts.ts";
import {IMAGE_MODELS} from "../src/image-models.ts";
import {VIDEO_MODELS} from "../src/video-models.ts";

const pats: Record<string, RegExp> = {
  aspect: /^(aspect_ratio|size|image_size)$/i, quality: /^quality$/i, resolution: /^(resolution|mode|quality|image_size|size)$/i,
  duration: /^duration$/i, audio: /^(generate_audio|generate_audio_switch|sound|audio)$/i,
};
const kindOf = (flag: string) => flag.replace(/^edit/, "").replace(/Required$/, "").replace(/^./, (c) => c.toLowerCase());
const failures: string[] = [];
let checked = 0;
for (const [kind, list] of [["image", IMAGE_MODELS], ["video", VIDEO_MODELS]] as const) {
  for (const m of list as readonly Record<string, any>[]) {
    const contract = (AUDITED_MODEL_CONTRACTS as Record<string, any>)[m.id];
    if (!contract || contract.execution === "constraints") continue;
    for (const flag of Object.keys(m).filter((k) => /Required$/.test(k) && m[k] === true && !/^(refs|prompt)/.test(k))) {
      const k = kindOf(flag); const re = pats[k]; if (!re) continue;
      const key = k === "resolution" && typeof m.resolutionKey === "string" ? m.resolutionKey : k === "aspect" && typeof m.aspectKey === "string" ? m.aspectKey : undefined;
      const settings = contract.settings.filter((s: any) => (key ? s.key === key : re.test(s.key)));
      checked++;
      if (!settings.length) failures.push(`${kind}:${m.id} legacy ${flag} has no v2 setting`);
      else if (!settings.some((s: any) => s.required === true)) failures.push(`${kind}:${m.id} legacy ${flag} but v2 setting ${settings.map((s: any) => s.key).join("/")} is not required`);
    }
  }
}
if (failures.length) { console.error(failures.join("\n")); process.exit(1); }
console.log(`ok: ${checked} legacy-required settings are required in their v2 contracts`);
