#!/usr/bin/env python3
import json

from pathlib import Path
HERE = Path(__file__).resolve().parent
defs = json.load(open(HERE / 'registry-defs.json'))

def tskey(k):
    import re
    return k if re.match(r'^[A-Za-z_$][A-Za-z0-9_$]*$', k) else json.dumps(k)

def tsval(v, ind=6):
    if v is None: return 'undefined'
    if isinstance(v, bool): return 'true' if v else 'false'
    if isinstance(v, (int, float)): return repr(v)
    if isinstance(v, str): return json.dumps(v, ensure_ascii=False)
    if isinstance(v, list):
        return '[' + ', '.join(tsval(x) for x in v) + ']'
    if isinstance(v, dict):
        items = ', '.join(f'{tskey(k)}: {tsval(x)}' for k, x in v.items())
        return '{ ' + items + ' }'
    raise TypeError(v)

HEADER = '''// Image models offered for NEW generations. Scope (user 2026-11-08): ALL Kie
// image-generation models, picker grouped by the company that made the model.
// Pure module (safe in workflow scope). GENERATED from the Kie docs catalogue
// extraction (docs.kie.ai OpenAPI yaml, fetched 2026-11-08); every field name,
// limit and enum comes from the model's docs page (see _docs in the generator).
// The public model id is the provider family name; the server picks the
// text-to-image or edit model id from whether references were supplied. A model
// never silently falls back to another one: unsupported input is rejected.
// Costs: only owner-page-verified prices live in pricing; unverified models
// estimate null and the quote route disables them with a reason.
//
// Rows already created with retired models are settled and shown from their
// stored config and never consult this registry. Legacy ids are byte-identical.
'''

TYPES = '''export type ImageModelId =
IDS;

export type ImageAdvancedParam = {
  key: string;
  label: string;
  type: "enum" | "number" | "boolean" | "string";
  values?: readonly string[];
  min?: number; max?: number; step?: number;
  default?: string | number | boolean;
  maxChars?: number;
  hint?: string;
  textOnly?: boolean;
  editOnly?: boolean;
};

// Declarative, owner-page-verified pricing. Absent => estimate fails closed.
export type ImagePricing = {
  kind: "flat" | "byResolution" | "byQuality" | "perMegapixel" | "usageBased";
  exact: boolean;
  source: string;
  basis: string;
  flat?: number;
  byResolution?: Record<string, number>;
  byQuality?: Record<string, number>;
  // Provider default resolution used when the user leaves it unset.
  defaultResolution?: string;
  // byQuality: advanced parameter carrying the quality value (e.g. ideogram
  // rendering_speed) when it is not the top-level quality parameter, and the
  // documented provider default when unset.
  qualityKey?: string;
  defaultQuality?: string;
  refCredits?: { firstFree: boolean; each: number };
  // perMegapixel: credits = rate x megapixels of the chosen size preset;
  // editFlat replaces the per-megapixel rate while reference images are bound
  // (qwen/image-to-image); defaultSize is the provider/playground default preset.
  rate?: number;
  sizeMegapixels?: Record<string, number>;
  editFlat?: number;
  defaultSize?: string;
};

export type ImageRequest = {
  model: string;
  prompt: string;
  referenceCount: number;
  aspectRatio?: string;
  resolution?: string;
  outputFormat?: string;
  quality?: string;
  numImages?: number;
  advanced?: Record<string, string | number | boolean>;
  // Bound-asset counts per extra reference role (mask, source_image); validated
  // against def.extraRefRoles. referenceCount covers the primary refField role.
  roleCounts?: Record<string, number>;
};

export type ImageModelDef = {
  id: ImageModelId;
  label: string;
  // Company that made the model (picker grouping). makerGroup is the subfamily
  // label for Alibaba (Wan / Qwen / Tongyi).
  maker: string;
  makerGroup?: string;
  maxPrompt?: number;
  minPrompt?: number;
  maxRefs: number;
  refsRequired?: boolean;
  aspectKey?: "aspect_ratio" | "size" | "image_size";
  fixedInput?: Record<string, unknown>;
  // Absent on models with no aspect control (kontext, gpt-image-2).
  aspectRatios: readonly string[];  // always emitted (empty = model takes no aspect/size input)
  aspectRequired?: boolean;
  editAspectRequired?: boolean;
  resolutions?: readonly string[];
  resolutionKey?: string;
  resolutionRequired?: boolean;
  editResolutions?: readonly string[];
  outputFormats?: readonly string[];
  editOutputFormats?: readonly string[];
  qualities?: readonly string[];
  editQualities?: readonly string[];
  qualityRequired?: boolean;
  numImages?: { min: number; max: number; default?: number; key: string };
  textModel: string;
  editModel: string;
  // Absent on text-to-image-only models (maxRefs 0).
  refField?: "image_input" | "image_urls" | "input_urls" | "files_url" | "image_url" | "reference_image_urls" | "input_image";
  // Reference field takes ONE url string, not an array (qwen legacy, kontext).
  refSingle?: boolean;
  // Additional reference roles beyond the primary refField (mask inputs, dual
  // base-image + character-reference models). Declarative: capabilities,
  // validation, task building and the port UI all derive from this list.
  extraRefRoles?: readonly { role: string; field: string; min: number; max: number; required: boolean; single: boolean; label: string }[];
  editAspectRatios?: readonly string[];
  // Ordinary supported settings beyond the curated set, rendered in the
  // "advanced" collapse. Validated server-side; unknown keys are rejected.
  advanced?: readonly ImageAdvancedParam[];
  pricing?: ImagePricing;
  // Set => the model is listed but cannot run; the reason is shown.
  disabledReason?: string;
  // Documented provider inputs/outputs this adapter deliberately does not
  // expose yet (honesty list - never silently accepted or dropped).
  unsupportedModes?: readonly string[];
};
'''

ids = '  | ' + '\n  | '.join(json.dumps(d['id']) for d in defs)
out = [HEADER, TYPES.replace('IDS', ids), '\nexport const IMAGE_MODELS: readonly ImageModelDef[] = [']
for d in defs:
    lines = ['  {']
    docs = d.pop('_docs'); notes = d.pop('_notes', [])
    for n in notes + [f"Docs: {u if u.startswith('http') else 'https://docs.kie.ai/market/' + u}" for u in docs]:
        lines.append(f'    // {n}')
    for k, v in d.items():
        if k in ('aspectRatios', 'aspectRequired', 'editAspectRatios'):
            lines.append(f'    {k}: {tsval(v)},')  # always emit: required type field / meaningful empty
            continue
        if v is None or v == [] or v == {} or v is False: continue
        lines.append(f'    {k}: {tsval(v)},')
    lines.append('  },')
    out.append('\n'.join(lines))
out.append('];')
logic = (HERE / 'logic.ts').read_text()
header = '// GENERATED by scripts/image-registry/emit-ts.py - do not edit by hand.\n// Sources: gen-registry.py (authored models + verified pricing) validated against\n// catalogue-raw.json (docs.kie.ai OpenAPI extraction). Regenerate: python3 gen-registry.py && python3 emit-ts.py\n'
target = HERE / '..' / '..' / 'apps' / 'api' / 'src' / 'image-models.ts'
target.write_text(header + '\n'.join(out) + '\n' + logic)
print('wrote', target)

