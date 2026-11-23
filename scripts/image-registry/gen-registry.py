#!/usr/bin/env python3
# Generates the IMAGE_MODELS registry section of apps/api/src/image-models.ts
# from the docs-extracted catalogue (catalogue-raw.json, frozen extraction of
# 67 docs.kie.ai OpenAPI pages, 2026-11-08 - see README.md) + authored
# per-model overrides. Validates every derived fact against the docs data.
import json, sys

from pathlib import Path
HERE = Path(__file__).resolve().parent
CAT = json.load(open(HERE / 'catalogue-raw.json'))
BASE = 'https://docs.kie.ai/market/'
LEGACY = {'4o': 'https://docs.kie.ai/4o-image-api/generate-4-o-image',
          'kontext': 'https://docs.kie.ai/flux-kontext-api/generate-or-edit-image'}

errors = []
def page(key):
    url = LEGACY.get(key, BASE + key)
    if url not in CAT:
        errors.append(f"MISSING PAGE {key}"); return None
    return CAT[url]

def num(s):
    try: return int(s)
    except: return float(s)

# Advanced param builders from extracted prop info
def adv_enum(prop, label, hint=None, **kw):
    if 'enum' not in prop or not prop['enum']: return None
    d = dict(key='', label=label, type='enum', values=prop['enum'], **kw)
    if 'default' in prop: d['default'] = prop['default']
    if hint: d['hint'] = hint
    return d
def adv_num(prop, label, hint=None, integer=False, **kw):
    d = dict(key='', label=label, type='number', **kw)
    if 'min' in prop: d['min'] = num(prop['min'])
    if 'max' in prop: d['max'] = num(prop['max'])
    if 'default' in prop: d['default'] = num(prop['default'])
    if hint: d['hint'] = hint
    return d
def adv_bool(prop, label, hint=None, **kw):
    d = dict(key='', label=label, type='boolean', **kw)
    if 'default' in prop: d['default'] = prop['default'] == 'true'
    if hint: d['hint'] = hint
    return d
def adv_str(prop, label, hint=None, **kw):
    d = dict(key='', label=label, type='string', **kw)
    if 'maxLength' in prop: d['maxChars'] = num(prop['maxLength'])
    if hint: d['hint'] = hint
    return d

# Hand-verified data for props whose nested enums/defaults the extractor missed
# (verified by direct grep of the fetched OpenAPI yaml 2026-11-08).
ADV_DATA = {
  'seed': {},
  'background': {'enum': ['transparent','opaque','auto'], 'default': 'auto'},
  'rendering_speed': {'enum': ['TURBO','BALANCED','QUALITY'], 'default': 'BALANCED'},
  'style': {'enum': ['AUTO','GENERAL','REALISTIC','DESIGN'], 'default': 'AUTO'},
}

# Verified per-variant owner-page pricing (M3, fetched 2026-11-09; basis strings are
# verbatim quotes from the named source pages). Table wins over per-model pricing kwargs.
PRICING_TABLE = {'flux-2-pro': {'kind': 'byResolution',
                'exact': True,
                'byResolution': {'1K': 5, '2K': 7},
                'source': 'https://kie.ai/flux-2',
                'basis': 'Kie Flux 2 owner page pricingDesc (pro-text-to-image / pro-image-to-image): "5 credits '
                         '(~$0.025) for 1K or 7 credits (~$0.035) for 2K - upload up to 8 reference images at no extra '
                         'cost"'},
 'flux-2-flex': {'kind': 'byResolution',
                 'exact': True,
                 'byResolution': {'1K': 14, '2K': 24},
                 'source': 'https://kie.ai/flux-2',
                 'basis': 'Kie Flux 2 owner page pricingDesc (flex-text-to-image / flex-image-to-image): "14 credits '
                          '(~$0.07) for 1K or 24 credits (~$0.12) for 2K - upload up to 8 reference images at no extra '
                          'cost"'},
 'flux-3-klein-edit-image': {'kind': 'byResolution',
                             'exact': True,
                             'byResolution': {'1K': 1.6, '2K': 2.5, '4K': 6.5},
                             'defaultResolution': '1K',
                             'source': 'https://kie.ai/flux-3',
                             'basis': 'Kie Flux 3 owner page FAQ: 1.6 credits per 1K image (~$0.008), 2.5 per 2K '
                                      '(~$0.0125), 6.5 per 4K (~$0.0325)'},
 'flux-kontext-pro': {'kind': 'flat',
                      'exact': True,
                      'flat': 5,
                      'source': 'https://kie.ai/flux-kontext-api',
                      'basis': 'Kie Flux Kontext owner page: "Pro mode at 5 credits per image (approx $0.025)"'},
 'flux-kontext-max': {'kind': 'flat',
                      'exact': True,
                      'flat': 10,
                      'source': 'https://kie.ai/flux-kontext-api',
                      'basis': 'Kie Flux Kontext owner page: "Max mode at 10 credits per image (approx $0.05)"'},
 'imagen-4': {'kind': 'flat',
              'exact': True,
              'flat': 8,
              'source': 'https://kie.ai/google/imagen4',
              'basis': 'Kie Imagen 4 owner page: "Imagen 4 costs 8 credits per image ($0.04)"'},
 'imagen-4-fast': {'kind': 'flat',
                   'exact': True,
                   'flat': 4,
                   'source': 'https://kie.ai/google/imagen4',
                   'basis': 'Kie Imagen 4 owner page: "Imagen 4 Fast costs 4 credits per image (approx $0.020)"'},
 'imagen-4-ultra': {'kind': 'flat',
                    'exact': True,
                    'flat': 12,
                    'source': 'https://kie.ai/google/imagen4',
                    'basis': 'Kie Imagen 4 owner page: "Imagen 4 Ultra costs 12 credits per image ($0.06)"'},
 'nano-banana': {'kind': 'flat',
                 'exact': True,
                 'flat': 4,
                 'source': 'https://kie.ai/nano-banana',
                 'basis': 'Kie Nano Banana owner page pricingDesc (google/nano-banana + google/nano-banana-edit): '
                          '"Nano Banana API costs 4 credits per image (~$0.02)"'},
 'nano-banana-2-lite': {'kind': 'flat',
                        'exact': True,
                        'flat': 4,
                        'source': 'https://kie.ai/nano-banana-2-lite',
                        'basis': 'Kie Nano Banana 2 Lite owner page: "now just 4 credits ($0.02) for 1K" (1K-only '
                                 'model)'},
 'nano-banana-2': {'kind': 'byResolution',
                   'exact': True,
                   'byResolution': {'1K': 8, '2K': 12, '4K': 18},
                   'defaultResolution': '1K',
                   'source': 'https://kie.ai/nano-banana-2',
                   'basis': 'Kie Nano Banana 2 owner page: "8 credits ($0.04) for 1K, 12 credits ($0.06) for 2K, and '
                            '18 credits ($0.09) for 4K"; docs resolution default 1K'},
 'nano-banana-2-1': {'kind': 'byResolution',
                     'exact': True,
                     'byResolution': {'1K': 4, '2K': 6, '4K': 9},
                     'defaultResolution': '1K',
                     'source': 'https://kie.ai/nano-banana-2-1',
                     'basis': 'Kie Nano Banana 2.1 owner page: "4 credits ($0.02) for 1K, 6 credits ($0.03) for 2K, '
                              'and 9 credits ($0.045) for 4K"; docs resolution default 1K'},
 'nano-banana-pro': {'kind': 'byResolution',
                     'exact': True,
                     'byResolution': {'1K': 18, '2K': 18, '4K': 24},
                     'defaultResolution': '1K',
                     'source': 'https://kie.ai/nano-banana-pro',
                     'basis': 'Kie Nano Banana Pro owner page: 18 credits (~$0.09) for 1K/2K and 24 credits (~$0.12) '
                              'for 4K, flat rate'},
 'gpt-4o-image': {'kind': 'flat',
                  'exact': True,
                  'flat': 6,
                  'source': 'https://kie.ai/4o-image-api',
                  'basis': 'Kie 4o owner page: 6 credits per image (~$0.03), flat all-inclusive'},
 'gpt-image-1-5': {'kind': 'byQuality',
                   'exact': True,
                   'byQuality': {'medium': 4, 'high': 22},
                   'source': 'https://kie.ai/gpt-image-1.5',
                   'basis': 'Kie GPT Image 1.5 owner page: "text-to-image or image-to-image: medium quality 4 credits '
                            '($0.02) per image, high quality 22 credits ($0.11) per image"; quality is docs-required'},
 'gpt-image-2': {'kind': 'byResolution',
                 'exact': True,
                 'byResolution': {'1K': 6, '2K': 10, '4K': 16},
                 'source': 'https://kie.ai/gpt-image-2',
                 'basis': 'Kie GPT Image 2 owner page: "6 credits ($0.03) for 1K, 10 credits ($0.05) for 2K, and 16 '
                          'credits ($0.08) for 4K". Resolution has no documented default and sets the price tier, so '
                          'the registry requires an explicit pick.'},
 'gpt-image-2-5-flare': {'kind': 'byResolution',
                         'exact': True,
                         'byResolution': {'1K': 6, '2K': 10, '4K': 16},
                         'source': 'https://kie.ai/gpt-image-2-5',
                         'basis': 'Kie GPT Image 2.5 owner page pricingDesc (flare text/image-to-image): "6 credits '
                                  '($0.03) for 1K, 10 credits ($0.05) for 2K, and 16 credits ($0.08) for 4K". '
                                  'Resolution required (no documented default; price tier).'},
 'gpt-image-2-5-sunburst': {'kind': 'byResolution',
                            'exact': True,
                            'byResolution': {'1K': 6, '2K': 10, '4K': 16},
                            'source': 'https://kie.ai/gpt-image-2-5',
                            'basis': 'Kie GPT Image 2.5 owner page pricingDesc (sunburst text/image-to-image): "6 '
                                     'credits ($0.03) for 1K, 10 credits ($0.05) for 2K, and 16 credits ($0.08) for '
                                     '4K". Resolution required (no documented default; price tier).'},
 'gpt-image-2-6-economy': {'kind': 'flat',
                           'exact': True,
                           'flat': 5,
                           'source': 'https://kie.ai/gpt-image-2-6',
                           'basis': 'Kie GPT Image 2.6 owner page pricingDesc (economy text/image-to-image): "just 5 '
                                    'credits ($0.025) per 1K image ... 1K only"'},
 'gpt-image-2-6-flare': {'kind': 'usageBased',
                         'exact': False,
                         'source': 'https://kie.ai/gpt-image-2-6',
                         'basis': 'Kie GPT Image 2.6 owner page: token-metered - text input 900 credits/1M tokens '
                                  '($4.50), cached text input 225 ($1.125), image input 1,440 ($7.20), cached image '
                                  'input 360 ($1.80), image output 5,400 ($27.00), 10% below official. Total depends '
                                  'on measured token usage; renders as usage-based, never a fixed estimate.'},
 'gpt-image-2-6-sunburst': {'kind': 'usageBased',
                            'exact': False,
                            'source': 'https://kie.ai/gpt-image-2-6',
                            'basis': 'Kie GPT Image 2.6 owner page: token-metered - text input 900 credits/1M tokens '
                                     '($4.50), cached text input 225 ($1.125), image input 1,440 ($7.20), cached image '
                                     'input 360 ($1.80), image output 5,400 ($27.00), 10% below official. Total '
                                     'depends on measured token usage; renders as usage-based, never a fixed '
                                     'estimate.'},
 'grok-imagine-image-to-image': {'kind': 'flat',
                                 'exact': False,
                                 'flat': 4,
                                 'source': 'https://kie.ai/pricing (grok-imagine, image-to-image: 4 credits per '
                                           'generation, verified 2026-11-05)',
                                 'basis': 'estimate_unit_ambiguity: 4 credits is the official per-GENERATION row, but '
                                          'the owner page says per IMAGE and a task may emit 2 images (text-to-image '
                                          'sibling bills per 2 images); actual settle can exceed this estimate - it is '
                                          'not an upper bound'},
 'grok-imagine-image-2-0': {'kind': 'flat',
                            'exact': True,
                            'flat': 4,
                            'source': 'https://kie.ai/grok-imagine-image-2',
                            'basis': 'Kie Grok Imagine Image 2.0 owner page pricingDesc (text-to-image / image-edit): '
                                     '"4 credits per image (= $0.02)"'},
 'seedream': {'kind': 'flat',
              'exact': True,
              'flat': 3.5,
              'source': 'https://kie.ai/seedream',
              'basis': 'Kie Seedream owner page: "Seedream V3 costs 3.5 credits per image ($0.0175)"'},
 'seedream-4': {'kind': 'flat',
                'exact': True,
                'flat': 5,
                'source': 'https://kie.ai/seedream-api',
                'basis': 'Kie Seedream V4 owner page: "5 credits per image (~$0.025). The price is independent of '
                         'image resolution and is solely determined by the final number of images returned" (numImages '
                         'multiplies)'},
 'seedream-4-5': {'kind': 'flat',
                  'exact': True,
                  'flat': 6.5,
                  'source': 'https://kie.ai/seedream-4-5',
                  'basis': 'Kie Seedream 4.5 owner page: "6.5 credits per image (=$0.0325)"'},
 'seedream-5-lite': {'kind': 'flat',
                     'exact': True,
                     'flat': 5.5,
                     'source': 'https://kie.ai/seedream5-0-lite',
                     'basis': 'Kie Seedream 5.0 Lite owner page: "5.5 credits per image (approx US $0.0275), up to 3K '
                              'resolution text-to-image/edit" (quality-independent per owner page)'},
 'seedream-5-flash': {'kind': 'flat',
                      'exact': True,
                      'flat': 3.24,
                      'source': 'https://kie.ai/seedream-5-0-flash',
                      'basis': 'Kie Seedream 5 Flash owner page: "1K and 2K images are priced the same: 3.24 credits '
                               'per image ($0.0162)"'},
 'seedream-5-pro-image-to-image': {'kind': 'byQuality',
                                   'exact': True,
                                   'byQuality': {'basic': 7, 'high': 14},
                                   'refCredits': {'firstFree': True, 'each': 0.5},
                                   'source': 'https://kie.ai/seedream-5-0-pro',
                                   'basis': 'Kie Seedream 5.0 Pro owner page: 1K(basic) 7 credits ($0.035), 2K(high) '
                                            '14 credits ($0.07) per image; input images 0.5 credits each ($0.0025), '
                                            'first input free'},
 'wan-2-7-image': {'kind': 'flat',
                   'exact': True,
                   'flat': 4.8,
                   'source': 'https://kie.ai/wan-2-7-image',
                   'basis': 'Kie Wan 2.7 Image owner page: 4.8 credits per image (~$0.024)'},
 'wan-2-7-image-pro': {'kind': 'flat',
                       'exact': True,
                       'flat': 12,
                       'source': 'https://kie.ai/wan-2-7-image',
                       'basis': 'Kie Wan 2.7 Image owner page: Pro 12 credits per image (~$0.06)'},
 'qwen': {'kind': 'perMegapixel',
          'exact': False,
          'rate': 4,
          'editFlat': 4,
          'defaultSize': 'square_hd',
          'sizeMegapixels': {'square': 0.262144,
                             'square_hd': 1.048576,
                             'portrait_4_3': 0.786432,
                             'portrait_16_9': 0.589824,
                             'landscape_4_3': 0.786432,
                             'landscape_16_9': 0.589824},
          'source': 'https://kie.ai/qwen-image',
          'basis': 'Kie Qwen Image owner page: "Qwen Image is priced at 4 credits per megapixel" (t2i) and "Qwen '
                   'Image-to-Image costs 4 credits per image (= $0.02)" (edit). Preset dims from the Kie owner-page '
                   'playground config: square 512*512, square_hd 1024*1024, portrait_4_3 768*1024, portrait_16_9 '
                   '576*1024, landscape_4_3 1024*768, landscape_16_9 1024*576. Unset size uses the playground default '
                   'square_hd; per-billing rounding unverified, so the estimate is inexact.'},
 'qwen-image-edit': {'kind': 'perMegapixel',
                     'exact': False,
                     'rate': 6,
                     'defaultSize': 'landscape_4_3',
                     'sizeMegapixels': {'square': 0.262144,
                                        'square_hd': 1.048576,
                                        'portrait_4_3': 0.786432,
                                        'portrait_16_9': 0.589824,
                                        'landscape_4_3': 0.786432,
                                        'landscape_16_9': 0.589824},
                     'source': 'https://kie.ai/qwen/image-edit',
                     'basis': 'Kie Qwen Image Edit owner page: "Price approx $0.03 per megapixel, depending on the '
                              'image aspect ratio" (~6 credits/MP); docs image_size default landscape_4_3. Preset dims '
                              'from the Kie owner-page playground config: square 512*512, square_hd 1024*1024, '
                              'portrait_4_3 768*1024, portrait_16_9 576*1024, landscape_4_3 1024*768, landscape_16_9 '
                              '1024*576. Approximate page wording, so the estimate is inexact.'},
 'qwen2': {'kind': 'flat',
           'exact': False,
           'flat': 6,
           'source': 'https://kie.ai/qwen-image-2',
           'basis': 'Kie Qwen Image 2 owner page pricingDesc (qwen2/text-to-image): "Price approx $0.03 per image, '
                    'depending on the image aspect ratio" (~6 credits/image). Approximate page wording, so the '
                    'estimate is inexact.'},
 'qwen2-image-edit': {'kind': 'flat',
                      'exact': False,
                      'flat': 6,
                      'source': 'https://kie.ai/qwen-image-2',
                      'basis': 'Kie Qwen Image 2 owner page pricingDesc (qwen2/image-edit): "Price approx $0.03 per '
                               'image, depending on the image aspect ratio" (~6 credits/image). Approximate page '
                               'wording, so the estimate is inexact.'},
 'qwen2-1': {'kind': 'byResolution',
             'exact': True,
             'byResolution': {'1K': 4, '2K': 8},
             'defaultResolution': '1K',
             'source': 'https://kie.ai/qwen-image-2.1',
             'basis': 'Kie Qwen-Image-2.1 owner page: "4 credits per 1K image (approx $0.02) and 8 credits per 2K '
                      'image (approx $0.04)"; docs resolution default 1K'},
 'qwen3': {'kind': 'flat',
           'exact': True,
           'flat': 4.8,
           'refCredits': {'firstFree': False, 'each': 0.5},
           'source': 'https://kie.ai/qwen-image-3',
           'basis': 'Kie Qwen Image 3.0 owner page: "text-to-Image costs 4.8 credits per image (approx $0.024) for '
                    '1K/2K output"; edit: "Input images are charged at 0.5 credits per image"'},
 'qwen3-pro': {'kind': 'byResolution',
               'exact': True,
               'byResolution': {'1K': 6.4, '2K': 12},
               'defaultResolution': '1K',
               'refCredits': {'firstFree': False, 'each': 0.5},
               'source': 'https://kie.ai/qwen-image-3',
               'basis': 'Kie Qwen Image 3.0 Pro owner page: "6.4 credits per image (approx $0.032) for 1K output and '
                        '12 credits per image (approx $0.06) for 2K output. Input images cost 0.5 credits per image"; '
                        'docs resolution default 1K'},
 'z-image': {'kind': 'flat',
             'exact': True,
             'flat': 0.8,
             'source': 'https://kie.ai/z-image',
             'basis': 'Kie Z-Image owner page: "flat 0.8 Kie credits per image (approx $0.004) - simple, all-inclusive '
                      'pricing"'},
 'ideogram-v3': {'kind': 'byQuality',
                 'exact': True,
                 'byQuality': {'TURBO': 3.5, 'BALANCED': 7, 'QUALITY': 10},
                 'qualityKey': 'rendering_speed',
                 'defaultQuality': 'BALANCED',
                 'source': 'https://kie.ai/ideogram/v3',
                 'basis': 'Kie Ideogram V3 owner page: "Ideogram V3 costs 3.5 credits ($0.0175) for Turbo, 7 credits '
                          '($0.035) for Balanced, or 10 credits (~$0.05) for Quality per image"; docs rendering_speed '
                          'default BALANCED'},
 'ideogram-v3-edit': {'kind': 'byQuality',
                      'exact': True,
                      'byQuality': {'TURBO': 3.5, 'BALANCED': 7, 'QUALITY': 10},
                      'qualityKey': 'rendering_speed',
                      'defaultQuality': 'BALANCED',
                      'source': 'https://kie.ai/ideogram/v3',
                      'basis': 'Kie Ideogram V3 owner page pricingDesc (v3-edit): "Ideogram V3 costs 3.5 credits '
                               '($0.0175) for Turbo, 7 credits ($0.035) for Balanced, or 10 credits (~$0.05) for '
                               'Quality per image"'},
 'ideogram-character': {'kind': 'byQuality',
                        'exact': True,
                        'byQuality': {'TURBO': 12, 'BALANCED': 18, 'QUALITY': 24},
                        'qualityKey': 'rendering_speed',
                        'defaultQuality': 'BALANCED',
                        'source': 'https://kie.ai/ideogram/character',
                        'basis': 'Kie Ideogram Character owner page: "Ideogram Character costs 12 credits ($0.06) '
                                 'Turbo, 18 credits ($0.09) Balanced, 24 credits ($0.12) Quality"; numImages '
                                 'multiplies'},
 'ideogram-character-edit': {'kind': 'byQuality',
                             'exact': True,
                             'byQuality': {'TURBO': 12, 'BALANCED': 18, 'QUALITY': 24},
                             'qualityKey': 'rendering_speed',
                             'defaultQuality': 'BALANCED',
                             'source': 'https://kie.ai/ideogram/character',
                             'basis': 'Kie Ideogram Character owner page pricingDesc (character-edit): "12 credits '
                                      '($0.06) Turbo, 18 credits ($0.09) Balanced, 24 credits ($0.12) Quality"'},
 'ideogram-character-remix': {'kind': 'byQuality',
                              'exact': True,
                              'byQuality': {'TURBO': 12, 'BALANCED': 18, 'QUALITY': 24},
                              'qualityKey': 'rendering_speed',
                              'defaultQuality': 'BALANCED',
                              'source': 'https://kie.ai/ideogram/character',
                              'basis': 'Kie Ideogram Character owner page pricingDesc (character-remix): "12 credits '
                                       '($0.06) Turbo, 18 credits ($0.09) Balanced, 24 credits ($0.12) Quality"'}}

# Which extracted props become advanced params, and how. Keyed by prop name.
def build_advanced(props, spec):
    out = []
    for name, (kind, label, hint, kw) in spec:
        prop = props.get(name) or {}
        if not prop.get('enum') and not prop.get('min') and not prop.get('default') and 'maxLength' not in prop:
            if name not in ADV_DATA: continue
            prop = dict(ADV_DATA[name])
        b = {'enum': adv_enum, 'number': adv_num, 'boolean': adv_bool, 'string': adv_str}[kind](prop, label, hint, **kw)
        if b is None:
            errors.append(f"advanced {name}: no data"); continue
        b['key'] = name
        out.append(b)
    return out

SEED = ('seed', ('number', 'シード', '再現用の乱数シード', {}))
NEG = ('negative_prompt', ('string', 'ネガティブプロンプト', None, {}))

# ---- Authored per-model table -------------------------------------------
# ref: (field, single, required_override)  single=True => send string not array
# adv: extra advanced specs beyond auto-detected (rare)
M = []
def model(pub, label, maker, text, edit=None, group=None, ref=None, aspectKey=None,
          editAspect=None, editRes=None, numImagesKey=None, resKey=None, fixedInput=None,
          pricing=None, advanced=None, disabled=None, note=None, maxPrompt=None, minPrompt=None, unsupported=None,
          extra_roles=None):
    M.append(dict(pub=pub, label=label, maker=maker, group=group, text=text, edit=edit,
                  ref=ref, aspectKey=aspectKey, editAspect=editAspect, editRes=editRes,
                  numImagesKey=numImagesKey, resKey=resKey, fixedInput=fixedInput,
                  pricing=pricing, advanced=advanced or [], disabled=disabled, note=note,
                  maxPrompt=maxPrompt, minPrompt=minPrompt, unsupported=unsupported or [],
                  extra_roles=extra_roles or []))

BFL, GOOG, OAI, XAI, BD, ALI, IDEO = 'Black Forest Labs','Google','OpenAI','xAI','ByteDance','Alibaba','Ideogram'

# --- Black Forest Labs ---
FLUX2_ADV = []
model('flux-2-pro','FLUX 2 Pro',BFL,'flux2/pro-text-to-image','flux2/pro-image-to-image',
      ref=('input_urls',False,None))
model('flux-2-flex','FLUX 2 Flex',BFL,'flux2/flex-text-to-image','flux2/flex-image-to-image',
      ref=('input_urls',False,None))
model('flux-3-klein-edit-image','FLUX 3 Klein',BFL,'flux3/klein-text-to-image','flux3/klein-edit-image',
      ref=('image_urls',False,None),
      unsupported=['width/height explicit size pair (t2i; overrides aspect+resolution)'],
      pricing=dict(kind='byResolution',exact=True,byResolution={'1K':1.6,'2K':2.5,'4K':6.5},defaultResolution='1K',
                   source='https://kie.ai/flux-3',basis='Kie Flux 3 owner page FAQ: 1.6 credits per 1K image (~$0.008), 2.5 per 2K (~$0.0125), 6.5 per 4K (~$0.0325)'),
      note='Legacy id kept byte-identical; now dual-mode (t2i + edit).')
model('flux-kontext-pro','FLUX Kontext Pro',BFL,'kontext','kontext',ref=('input_image',True,None),
      fixedInput={'model':'flux-kontext-pro'})
model('flux-kontext-max','FLUX Kontext Max',BFL,'kontext','kontext',ref=('input_image',True,None),
      fixedInput={'model':'flux-kontext-max'})

# --- Google ---
I4_ADV=[SEED, NEG]
model('imagen-4','Imagen 4',GOOG,'google/imagen4',advanced=[SEED,NEG])
model('imagen-4-fast','Imagen 4 Fast',GOOG,'google/imagen4-fast',advanced=[SEED,NEG])
model('imagen-4-ultra','Imagen 4 Ultra',GOOG,'google/imagen4-ultra',advanced=[SEED,NEG])
model('nano-banana','Nano Banana',GOOG,'google/nano-banana','google/nano-banana-edit',
      ref=('image_urls',False,None), aspectKey='image_size')
model('nano-banana-2-lite','Nano Banana 2 Lite',GOOG,'google/nano-banana-2-lite','google/nano-banana-2-lite',
      ref=('image_urls',False,False))
model('nano-banana-2','Nano Banana 2',GOOG,'google/nanobanana2','google/nanobanana2',
      ref=('image_input',False,False))
model('nano-banana-2-1','Nano Banana 2.1',GOOG,'google/nanobanana-2-1','google/nanobanana-2-1',
      ref=('image_input',False,False))
model('nano-banana-pro','Nano Banana Pro',GOOG,'google/pro-image-to-image','google/pro-image-to-image',
      ref=('image_input',False,False),
      pricing=dict(kind='byResolution',exact=True,byResolution={'1K':18,'2K':18,'4K':24},defaultResolution='1K',
                   source='https://kie.ai/nano-banana-pro',basis='Kie Nano Banana Pro owner page: 18 credits (~$0.09) for 1K/2K and 24 credits (~$0.12) for 4K, flat rate'))

# --- OpenAI ---
model('gpt-4o-image','GPT-4o Image',OAI,'4o','4o',ref=('files_url',False,False),aspectKey='size',
      pricing=dict(kind='flat',exact=True,flat=6,source='https://kie.ai/4o-image-api',
                   basis='Kie 4o owner page: 6 credits per image (~$0.03), flat all-inclusive'))
GPT26_ADV=[('background',('enum','背景','transparent で背景透過',{})),
           ('complexity',('enum','複雑さ',None,{})),
           ('output_compression',('number','出力圧縮','0-100',{}))]
model('gpt-image-1-5','GPT Image 1.5',OAI,'gpt-image/1-5-text-to-image','gpt-image/1-5-image-to-image',
      ref=('input_urls',False,None))
model('gpt-image-2','GPT Image 2',OAI,'gpt/gpt-image-2-text-to-image','gpt/gpt-image-2-image-to-image',
      ref=('input_urls',False,None),
      advanced=[('background',('enum','背景',None,{}))],
      note='aspect_ratio has no documented enum values; aspect not exposed until values verified.',
      unsupported=['aspect_ratio (docs enum has resolution-conditional exclusions; needs cross-param gating)'])
model('gpt-image-2-5-flare','GPT Image 2.5 Flare',OAI,'gpt/gpt-image-2-5-flare-text-to-image','gpt/gpt-image-2-5-flare-image-to-image',
      ref=('input_urls',False,None),advanced=[('background',('enum','背景',None,{}))])
model('gpt-image-2-5-sunburst','GPT Image 2.5 Sunburst',OAI,'gpt/gpt-image-2-5-sunburst-text-to-image','gpt/gpt-image-2-5-sunburst-image-to-image',
      ref=('input_urls',False,None),advanced=[('background',('enum','背景',None,{}))])
model('gpt-image-2-6-economy','GPT Image 2.6 Economy',OAI,'gpt/gpt-image-2-6-economy-text-to-image','gpt/gpt-image-2-6-economy-image-to-image',
      ref=('input_urls',False,None),advanced=[('background',('enum','背景',None,{}))],
      unsupported=['gif output + frame_count/frame_duration_ms (animation output contract)'])
model('gpt-image-2-6-flare','GPT Image 2.6 Flare',OAI,'gpt/gpt-image-2-6-flare-text-to-image','gpt/gpt-image-2-6-flare-image-to-image',
      ref=('input_urls',False,None),advanced=GPT26_ADV,
      unsupported=['gif/svg output formats + frame_count/frame_duration_ms/svg params (animation/vector output contract)','mask_url (edit; mask role pending)','markup (edit annotation)','moderation (policy, not a model control)'])
model('gpt-image-2-6-sunburst','GPT Image 2.6 Sunburst',OAI,'gpt/gpt-image-2-6-sunburst-text-to-image','gpt/gpt-image-2-6-sunburst-image-to-image',
      ref=('input_urls',False,None),advanced=GPT26_ADV,
      unsupported=['gif/svg output formats + frame_count/frame_duration_ms/svg params (animation/vector output contract)','mask_url (edit; mask role pending)','markup (edit annotation)','moderation (policy, not a model control)'])

# --- xAI ---
# Legacy edit schema has no aspect_ratio; keep the text endpoint's choices only.
model('grok-imagine-image-to-image','Grok Imagine',XAI,'grok-imagine/text-to-image','grok-imagine/image-to-image',
      ref=('image_urls',False,None),editAspect=[],fixedInput={'nsfw_checker':False},
      pricing=dict(kind='flat',exact=False,flat=4,
                   source='https://kie.ai/pricing (grok-imagine, image-to-image: 4 credits per generation, verified 2026-11-05)',
                   basis='estimate_unit_ambiguity: 4 credits is the official per-GENERATION row, but the owner page says per IMAGE and a task may emit 2 images (text-to-image sibling bills per 2 images); actual settle can exceed this estimate - it is not an upper bound'),
      unsupported=['enable_pro (docs schema empty: no type/default/effect documented; possible billing tier with no owner-page price evidence - excluded fail-closed)'],
      note='Legacy id kept byte-identical; now dual-mode. nsfw_checker off: user decision (verified iMessage 2026-11-03 4:17 PM, scoped Grok). t2i aspect required.')
model('grok-imagine-image-2-0','Grok Imagine Image 2.0',XAI,'grok-imagine-image-2-0/text-to-image','grok-imagine-image-2-0/image-to-image',
      ref=('image_urls',False,None),editAspect=None,
      note='Edit endpoint model id is grok-imagine-image-2-0/image-edit (docs page named image-to-image). Edit aspect REQUIRED; t2i aspect optional.')

# --- ByteDance ---
model('seedream','Seedream',BD,'seedream/seedream',aspectKey='image_size',
      advanced=[SEED,('guidance_scale',('number','ガイダンススケール','1-10',{}))])
model('seedream-4','Seedream 4',BD,'seedream/seedream-v4-text-to-image','seedream/seedream-v4-edit',
      ref=('image_urls',False,None),aspectKey='image_size',resKey='image_resolution',
      numImagesKey='max_images',advanced=[SEED])
model('seedream-4-5','Seedream 4.5',BD,'seedream/4-5-text-to-image','seedream/4-5-edit',
      ref=('image_urls',False,None))
model('seedream-5-lite','Seedream 5 Lite',BD,'seedream/5-lite-text-to-image','seedream-5-lite-image-to-image',
      ref=('image_urls',False,None))
model('seedream-5-flash','Seedream 5 Flash',BD,'seedream/5-flash-text-to-image','seedream/5-flash-image-to-image',
      ref=('image_urls',False,None),resKey='size')
model('seedream-5-pro-image-to-image','Seedream 5.0 Pro',BD,'seedream/5-pro-text-to-image','seedream/5-pro-image-to-image',
      ref=('image_urls',False,None),
      pricing=dict(kind='byQuality',exact=True,byQuality={'basic':7,'high':14},
                   refCredits=dict(firstFree=True,each=0.5),
                   source='https://kie.ai/seedream-5-0-pro',
                   basis='Kie Seedream 5.0 Pro owner page: 1K(basic) 7 credits ($0.035), 2K(high) 14 credits ($0.07) per image; input images 0.5 credits each ($0.0025), first input free'),
      note='Legacy id kept byte-identical; now dual-mode. quality basic=1K, high=2K, REQUIRED.')

# --- Alibaba Wan ---
WAN_ADV=[('thinking_mode',('boolean','思考モード',None,{}))]
model('wan-2-7-image','Wan 2.7 Image',ALI,'wan/2-7-image','wan/2-7-image',group='Wan',
      ref=('input_urls',False,False),editAspect=[],numImagesKey='n',
      pricing=dict(kind='flat',exact=True,flat=4.8,source='https://kie.ai/wan-2-7-image',
                   basis='Kie Wan 2.7 Image owner page: 4.8 credits per image (~$0.024)'),
      note='aspect text-only; n provider default 4 -> explicit default 1 always sent.',
      advanced=WAN_ADV, unsupported=['enable_sequential (group mode, n up to 12)','color_palette (3-10 colors; provider rejects its empty default - never sent)','bbox_list (region boxes)','watermark (provider default false applies)'])
model('wan-2-7-image-pro','Wan 2.7 Image Pro',ALI,'wan/2-7-image-pro','wan/2-7-image-pro',group='Wan',
      ref=('input_urls',False,False),editAspect=[],editRes=['1K','2K'],numImagesKey='n',
      pricing=dict(kind='flat',exact=True,flat=12,source='https://kie.ai/wan-2-7-image',
                   basis='Kie Wan 2.7 Image owner page: Pro 12 credits per image (~$0.06)'),
      note='4K text-to-image only; aspect text-only; n provider default 4 -> explicit default 1 always sent.',
      advanced=WAN_ADV, unsupported=['enable_sequential (group mode, n up to 12)','color_palette (3-10 colors; provider rejects its empty default - never sent)','bbox_list (region boxes)','watermark (provider default false applies)'])

# --- Alibaba Qwen ---
QWEN_ADV=[SEED,NEG,('num_inference_steps',('number','推論ステップ数',None,{})),('guidance_scale',('number','ガイダンススケール',None,{})),('acceleration',('enum','高速化',None,{}))]
model('qwen','Qwen Image',ALI,'qwen/text-to-image','qwen/image-to-image',group='Qwen',
      ref=('image_url',True,None),aspectKey='image_size',
      unsupported=['enable_safety_checker (safety policy, not a model control)','num_images (edit endpoint only; per-endpoint param)'],
      advanced=QWEN_ADV+[('strength',('number','変化の強さ','0-1 (i2i)',{'editOnly':True}))])
model('qwen-image-edit','Qwen Image Edit',ALI,'qwen/image-edit',group='Qwen',
      ref=('image_url',True,True),aspectKey='image_size',advanced=QWEN_ADV)
model('qwen2','Qwen Image 2',ALI,'qwen2/text-to-image',group='Qwen',aspectKey='image_size',advanced=[SEED])
model('qwen2-image-edit','Qwen Image 2 Edit',ALI,'qwen2/image-edit',group='Qwen',
      ref=('image_url',False,True),aspectKey='image_size',advanced=[SEED],
      note='image_url is an ARRAY of up to 3 despite the singular name.')
model('qwen2-1','Qwen Image 2.1',ALI,'qwen2-1/text-to-image','qwen2-1/image-to-image',group='Qwen',
      ref=('image_urls',False,None),
      unsupported=['mask_url (optional inpaint mask; mask role pending)'],
      advanced=[SEED,('enhance_prompt',('boolean','プロンプト強化',None,{})),('background',('enum','背景',None,{}))])
model('qwen3','Qwen Image 3',ALI,'qwen3/text-to-image','qwen3/image-to-image',group='Qwen',
      ref=('image_urls',False,None),aspectKey='image_size',
      advanced=[SEED,NEG,('prompt_extend',('boolean','プロンプト拡張',None,{}))])
model('qwen3-pro','Qwen Image 3 Pro',ALI,'qwen3-pro/text-to-image','qwen3-pro/image-to-image',group='Qwen',
      ref=('image_urls',False,None),aspectKey='image_size',
      advanced=[SEED,NEG,('prompt_extend',('boolean','プロンプト拡張',None,{}))],
      note='Kie model ids are qwen3/pro-text-to-image and qwen3/pro-image-to-image.')

# --- Alibaba Tongyi ---
model('z-image','Z-Image',ALI,'z-image/z-image',group='Tongyi',maxPrompt=1000,
      note='By Tongyi-MAI (Alibaba). t2i only; aspect required.')

# --- Ideogram ---
IDEO_ADV=[('rendering_speed',('enum','レンダリング速度',None,{})),('style',('enum','スタイル',None,{})),
          ('expand_prompt',('boolean','MagicPrompt',None,{})),SEED,NEG]
model('ideogram-v3','Ideogram V3',IDEO,'ideogram/v3-text-to-image',aspectKey='image_size',advanced=IDEO_ADV,
      note='enums hand-verified from raw yaml (nested): rendering_speed TURBO|BALANCED|QUALITY, style AUTO|GENERAL|REALISTIC|DESIGN, image_size 6 presets.')
model('ideogram-v3-remix','Ideogram V3 Remix',IDEO,'ideogram/v3-remix',
      ref=('image_url',True,True),aspectKey='image_size',
      advanced=IDEO_ADV+[('strength',('number','変化の強さ','0-1',{}))],
      disabled='料金未確認: Kie owner page v3-remix variant has empty pricingDesc (family V3 pricing is text-to-image only and does not explicitly cover remix); enable after a verified per-variant owner-page price')
model('ideogram-v3-edit','Ideogram V3 Edit',IDEO,'ideogram/v3-edit',
      ref=('image_url',True,True),
      extra_roles=[('mask','mask_url',True,'マスク画像')],
      advanced=[('rendering_speed',('enum','レンダリング速度',None,{})),('expand_prompt',('boolean','MagicPrompt',None,{})),SEED],
      note='inpainting endpoint: the docs yaml lists no required fields, but the edit operation needs the base image + mask (provider rejects otherwise); mask_url is the inpaint mask input.')
model('ideogram-character','Ideogram Character',IDEO,'ideogram/character',
      ref=('reference_image_urls',False,True),aspectKey='image_size',advanced=IDEO_ADV,
      note='reference_image_urls maxItems=1.')
model('ideogram-character-edit','Ideogram Character Edit',IDEO,'ideogram/character-edit',
      ref=('reference_image_urls',False,True),
      extra_roles=[('source_image','image_url',True,'元画像'),('mask','mask_url',True,'マスク画像')],
      advanced=IDEO_ADV,
      note='docs-required: prompt+image_url+mask_url+reference_image_urls (all three media inputs simultaneously); reference_image_urls maxItems=1; no image_size on this endpoint; style enum AUTO|REALISTIC|FICTION.')
model('ideogram-character-remix','Ideogram Character Remix',IDEO,'ideogram/character-remix',
      ref=('reference_image_urls',False,True),aspectKey='image_size',
      extra_roles=[('source_image','image_url',True,'元画像')],
      advanced=IDEO_ADV+[('strength',('number','変化の強さ','0-1',{}))],
      unsupported=['optional image_urls (up to 5 extra images) and reference_mask_urls inputs not yet wired'],
      note='docs-required: prompt+image_url+reference_image_urls; reference_image_urls maxItems=1; style enum AUTO|REALISTIC|FICTION.')

print(f"authored {len(M)} models")

# ---- Derivation + validation --------------------------------------------
ASPECT_NAMES = ('aspect_ratio','size','image_size')
def find_aspect(props):
    for n in ASPECT_NAMES:
        if n in props and props[n].get('enum'): return n
    return None

defs = []
for m in M:
    tp = page(m['text']); ep = page(m['edit']) if m['edit'] else None
    if tp is None or (m['edit'] and ep is None): continue
    tprops, treq = tp['props'], tp['required']
    eprops, ereq = (ep['props'], ep['required']) if ep else ({}, [])
    ids_t, ids_e = tp['ids'], (ep['ids'] if ep else [])
    d = dict(id=m['pub'], label=m['label'], maker=m['maker'])
    if m['group']: d['makerGroup'] = m['group']
    # kie model ids
    if m['fixedInput'] and 'model' in m['fixedInput']:
        km = m['fixedInput']['model']
        if km not in ids_t: errors.append(f"{m['pub']}: kontext id {km} not in {ids_t}")
        d['textModel'] = d['editModel'] = km
    else:
        if len(ids_t) != 1: errors.append(f"{m['pub']}: text page ids {ids_t}")
        d['textModel'] = ids_t[0]
        d['editModel'] = ids_e[0] if ep else ids_t[0]
    # prompt limits
    mp = m['maxPrompt'] or (num(tprops['prompt']['maxLength']) if 'maxLength' in tprops.get('prompt',{}) else None)
    if ep and 'maxLength' in eprops.get('prompt',{}):
        mp = min(mp or 10**9, num(eprops['prompt']['maxLength']))
    if mp: d['maxPrompt'] = mp
    if m['minPrompt']: d['minPrompt'] = m['minPrompt']
    elif 'min' in tprops.get('prompt',{}): d['minPrompt'] = num(tprops['prompt']['min'])
    # references
    if m['ref']:
        field, single, req_override = m['ref']
        assert field, m['pub']
        refprop = eprops.get(field) or tprops.get(field)
        if not refprop: errors.append(f"{m['pub']}: ref field {field} not found")
        d['refField'] = field
        if single: d['refSingle'] = True
        d['maxRefs'] = num(refprop.get('maxItems',1)) if refprop else 1
        same_page = (not m['edit']) or (m['edit'] == m['text'])
        req = req_override if req_override is not None else (same_page and field in treq)
        if req: d['refsRequired'] = True
    else:
        d['maxRefs'] = 0
    # extra reference roles (mask, dual base-image): declarative, docs-validated.
    # (role, field, required, label); single URL per bound asset, maxItems from docs.
    if m['extra_roles']:
        ers = []
        for role, field, req, label in m['extra_roles']:
            prop = eprops.get(field) or tprops.get(field)
            if not prop:
                errors.append(f"{m['pub']}: extra role field {field} not found in docs")
                continue
            ers.append(dict(role=role, field=field, min=1 if req else 0,
                            max=num(prop.get('maxItems', 1)) if prop.get('maxItems') else 1,
                            required=bool(req), single=True, label=label))
        if ers: d['extraRefRoles'] = ers
    # aspect
    akey = m['aspectKey'] or find_aspect(tprops) or 'aspect_ratio'
    aprop = tprops.get(akey) or {}
    if not aprop.get('enum') and akey == 'image_size':
        aprop = {'enum': ['square','square_hd','portrait_4_3','portrait_16_9','landscape_4_3','landscape_16_9'], 'default': 'square_hd'}  # hand-verified raw yaml (ideogram)
    ratios = aprop.get('enum', [])
    if ratios:
        d['aspectKey'] = akey
        d['aspectRatios'] = ratios
        d['aspectRequired'] = akey in treq
        if ep:
            eaprop = eprops.get(akey) or {}
            eratios = eaprop.get('enum', [])
            if not eratios and ratios and akey == 'image_size':
                eratios = ratios
            if eratios and eratios != ratios: d['editAspectRatios'] = eratios
            if not d.get('aspectRequired') and akey in ereq:
                # edit requires aspect but text doesn't: expose as required overall? keep per-mode
                d['editAspectRequired'] = True
    else:
        d['aspectRatios'] = []
        if akey in treq or find_aspect(tprops):
            errors.append(f"{m['pub']}: aspect {akey} has no enum")
    if m['editAspect'] is not None: d['editAspectRatios'] = m['editAspect']
    # resolution
    rkey = m['resKey'] or 'resolution'
    rprop = tprops.get(rkey)
    if rprop and rprop.get('enum'):
        d['resolutions'] = rprop['enum']
        if rkey != 'resolution': d['resolutionKey'] = rkey
        if rkey in treq: d['resolutionRequired'] = True
        # M3: a resolution-priced model with no documented default bills by tier,
        # so the picker must force an explicit choice (fail closed at quote).
        pt_ = PRICING_TABLE.get(m['pub'])
        if pt_ and pt_.get('kind') == 'byResolution' and 'defaultResolution' not in pt_: d['resolutionRequired'] = True
        if ep:
            er = (eprops.get(rkey) or {}).get('enum')
            if er and er != rprop['enum']: d['editResolutions'] = er
    if m['editRes']: d['editResolutions'] = m['editRes']
    # quality
    qprop = tprops.get('quality') or (eprops.get('quality') if ep else None)
    if qprop and qprop.get('enum'):
        d['qualities'] = qprop['enum']
        ptq_ = PRICING_TABLE.get(m['pub'])
        if ptq_ and ptq_.get('kind') == 'byQuality' and 'defaultQuality' not in ptq_ and not ptq_.get('qualityKey'): d['qualityRequired'] = True
        if 'quality' in treq or 'quality' in ereq: d['qualityRequired'] = True
    # output format (image pipeline only: drop gif/svg)
    fprop = tprops.get('output_format')
    if fprop and fprop.get('enum'):
        keep = [v for v in fprop['enum'] if v in ('png','jpeg','jpg','webp')]
        dropped = [v for v in fprop['enum'] if v not in keep]
        if keep: d['outputFormats'] = keep
        if dropped: d.setdefault('_notes',[]).append(f"output_format {dropped} excluded: animation/vector output is a different pipeline contract")
    # numImages
    nk = m['numImagesKey'] or ('num_images' if 'num_images' in tprops else ('n' if 'n' in tprops else None))
    if nk and nk in tprops and (not ep or nk in eprops):
        p = tprops[nk]
        ni = dict(key=nk, min=num(p.get('min',1)), max=num(p.get('max', p.get('maxItems', 4))))
        if 'enum' in p: ni['min'], ni['max'] = num(p['enum'][0]), num(p['enum'][-1])
        ni['default'] = 1  # always send 1 unless user picks more (provider defaults can multiply the bill)
        d['numImages'] = ni
    # advanced
    spec = list(m['advanced'])
    advs = build_advanced({**tprops, **eprops}, spec) if spec else []
    for a in advs:
        in_t = a['key'] in tprops or a['key'] in ADV_DATA
        in_e = (a['key'] in eprops) if ep else in_t
        if ep:
            if in_t and not in_e: a['textOnly'] = True
            elif in_e and not in_t: a['editOnly'] = True
    d['advanced'] = advs
    if ep:
        eq = (eprops.get('quality') or {}).get('enum')
        if eq and d.get('qualities') and eq != list(d['qualities']): d['editQualities'] = eq
        ef = (eprops.get('output_format') or {}).get('enum')
        if ef:
            ef = [v for v in ef if v in ('png','jpeg','jpg','webp')]
            if ef and d.get('outputFormats') and ef != list(d['outputFormats']): d['editOutputFormats'] = ef
    if m['fixedInput']: d['fixedInput'] = m['fixedInput']
    if m['pricing']: d['pricing'] = m['pricing']
    if m['disabled']: d['disabledReason'] = m['disabled']
    # verified owner-page pricing (M3): table wins over per-model kwargs
    pt = PRICING_TABLE.get(m['pub'])
    if pt: d['pricing'] = pt
    if m['unsupported']: d['unsupportedModes'] = m['unsupported']
    if m['note']: d.setdefault('_notes',[]).append(m['note'])
    d['_docs'] = [m['text']] + ([m['edit']] if m['edit'] and m['edit'] != m['text'] else [])
    # Source-verified ordinary settings; configuration, not policy validation.
    ordinary = json.load(open(HERE / 'ordinary-settings-20261113.json'))['models'].get(d['id'], {})
    existing = {a['key'] for a in d.get('advanced', [])}
    for setting in ordinary.get('advanced', []):
        if setting['key'] not in existing: d.setdefault('advanced', []).append(setting)
    for key, value in ordinary.items():
        if key not in ('sources', 'advanced'): d[key] = value
    defs.append(d)

print(f"derived {len(defs)} defs, {len(errors)} errors")
for e in errors: print("  ERR:", e)
json.dump(defs, open(HERE / 'registry-defs.json','w'), indent=1)
print("wrote", HERE / 'registry-defs.json')
