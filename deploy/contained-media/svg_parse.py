#!/usr/bin/env python3
"""Contained SVG admission + intrinsic-size parser (stdlib only).

Real XML parsing via xml.etree.ElementTree (expat), then a strict static-SVG
allowlist walk. Admission REJECTS active/external documents; bytes are never
rewritten, so a stored original is either admitted intact or refused.

Raw-text guards precede the tree walk because the original bytes are served
intact later: constructs the parser discards (processing instructions such as
<?xml-stylesheet?>) or that enable entity/DTD machinery (DOCTYPE) are refused
before parsing. With no DOCTYPE there is no entity expansion; the image's
bundled expat (>=2.4) additionally caps amplification by default.

The worker container has no network and a read-only rootfs, so a parser miss
still cannot fetch anything; admission exists so the original bytes stay inert
when later served, including direct navigation outside the sandboxed media
route.
"""

import math
import re
import xml.etree.ElementTree as ET

MAX_BYTES = 5_000_000
MAX_DIM = 8192
SVG_NS = 'http://www.w3.org/2000/svg'
XLINK_NS = 'http://www.w3.org/1999/xlink'

# Sniffs an SVG document in the first bytes of a file (BOM already stripped by
# the caller). Used only for demux routing; the full admission check is
# inspect(). Deliberately bounded input: callers pass a short head only.
SNIFF = re.compile(r'\A\s*(<\?xml[\s\S]*?\?>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]')

# Static, non-scripting SVG elements. Scripting, embedding, linking and SMIL
# animation are absent on purpose: an admitted v1 SVG is a static document.
ALLOWED_ELEMENTS = frozenset(
    {
        'svg',
        'g',
        'defs',
        'symbol',
        'use',
        'switch',
        'view',
        'path',
        'rect',
        'circle',
        'ellipse',
        'line',
        'polyline',
        'polygon',
        'text',
        'tspan',
        'textPath',
        'image',
        'marker',
        'pattern',
        'mask',
        'clipPath',
        'linearGradient',
        'radialGradient',
        'stop',
        'filter',
        'feBlend',
        'feColorMatrix',
        'feComponentTransfer',
        'feFuncR',
        'feFuncG',
        'feFuncB',
        'feFuncA',
        'feComposite',
        'feConvolveMatrix',
        'feDiffuseLighting',
        'feDistantLight',
        'fePointLight',
        'feSpotLight',
        'feDisplacementMap',
        'feDropShadow',
        'feFlood',
        'feGaussianBlur',
        'feImage',
        'feMerge',
        'feMergeNode',
        'feMorphology',
        'feOffset',
        'feSpecularLighting',
        'feTile',
        'feTurbulence',
        'style',
        'title',
        'desc',
        'metadata',
    }
)
ACTIVE_ELEMENTS = frozenset(
    {
        'script',
        'foreignObject',
        'iframe',
        'object',
        'embed',
        'audio',
        'video',
        'canvas',
        'animate',
        'animateColor',
        'animateTransform',
        'animateMotion',
        'set',
        'discard',
        'a',
        'link',
        'handler',
        'listener',
        'prefetch',
    }
)

_DATA_IMAGE = re.compile(r'\Adata:image/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]*\Z')
_CSS_ESCAPE = re.compile(r'\\([0-9a-fA-F]{1,6})\s?|\\(.)', re.S)
_CSS_COMMENT = re.compile(r'/\*[\s\S]*?\*/')
_XML_DECL = re.compile(r'\A<\?xml[\s\S]*?\?>')
_WS = re.compile(r'\s+')
_PX = re.compile(r'\A\s*([0-9]+(?:\.[0-9]+)?)\s*(?:px)?\s*\Z')


def _css_unescape(text):
    def rep(m):
        if m.group(1) is not None:
            try:
                return chr(int(m.group(1), 16))
            except ValueError:
                return ''
        return m.group(2) or ''

    return _CSS_ESCAPE.sub(rep, text)


def css_issue(css):
    """Normalized CSS scan: comments stripped, escapes resolved, whitespace
    collapsed, so obfuscated url(/@import/expression forms cannot hide. Only
    fragment url(#id) references survive; everything else external is refused.
    """
    t = _css_unescape(_CSS_COMMENT.sub('', css)).lower()
    t = _WS.sub('', t)
    for bad in ('@import', '@font-face', '@namespace', 'expression(', 'javascript:', 'vbscript:', '-moz-binding', 'behavior:', 'image-set('):
        if bad in t:
            return 'active_css'
    for m in re.finditer(r"url\((?:\"([^\"]*)\"|'([^']*)'|([^)]*))\)", t):
        v = (m.group(1) or m.group(2) or m.group(3) or '').strip()
        if not v.startswith('#'):
            return 'external_reference'
    return None


def _split(name):
    if name.startswith('{'):
        ns, _, local = name[1:].partition('}')
        return ns, local
    return '', name


def _attr_issue(elem_local, ns, local, value):
    low = local.lower()
    if low.startswith('on') and ns in ('', SVG_NS):
        return 'event_handler'
    if ns == XLINK_NS and local != 'href':
        # xlink:actuate="onLoad" and friends are load-time behaviour.
        return 'active_content'
    if local == 'href' and ns in ('', SVG_NS, XLINK_NS):
        v = value.strip()
        if v.startswith('#'):
            return None
        if elem_local in ('image', 'feImage') and _DATA_IMAGE.match(v):
            return None
        return 'external_reference'
    if ns not in ('', SVG_NS, XLINK_NS):
        # Editor-namespaced attributes (inkscape:, xml:base, ...) are refused in
        # v1: xml:base rewrites reference resolution and the rest is unreviewed.
        return 'unsupported_attr'
    if low == 'style':
        return css_issue(value)
    # Generic URI-bearing attribute scan: fill/filter/cursor/clip-path/marker*/
    # mask/... presentation attributes all take CSS functional notation, so
    # EVERY remaining attribute value is CSS-normalized and scanned; only
    # fragment url(#id) survives and no scheme URIs appear at all.
    return uri_value_issue(value)


def uri_value_issue(value):
    t = _css_unescape(_CSS_COMMENT.sub('', value)).lower()
    t = _WS.sub('', t)
    for bad in ('javascript:', 'vbscript:', 'expression(', '-moz-binding', 'behavior:', 'image-set('):
        if bad in t:
            return 'active_content'
    for m in re.finditer(r"url\((?:\"([^\"]*)\"|'([^']*)'|([^)]*))\)", t):
        v = (m.group(1) or m.group(2) or m.group(3) or '').strip()
        if not v.startswith('#'):
            return 'external_reference'
    return None


def inspect(text):
    """One shared parse + admission walk. Returns a dict:
    {'issue': str|None, 'width': int|None, 'height': int|None}.
    issue is None only for an admitted static SVG. width/height are the
    intrinsic pixel size, or (None, None) when the document has none."""
    body = text
    decl = _XML_DECL.match(body)
    if decl:
        enc = re.search(r"encoding\s*=\s*['\"]([^'\"]+)['\"]", decl.group(0), re.I)
        if enc and enc.group(1).lower() not in ('utf-8', 'us-ascii'):
            return {'issue': 'encoding', 'width': None, 'height': None}
        body = body[decl.end() :]
    if '<?' in body:
        return {'issue': 'processing_instruction', 'width': None, 'height': None}
    if re.search(r'<!doctype', body, re.I):
        return {'issue': 'doctype', 'width': None, 'height': None}
    try:
        root = ET.fromstring(body)
    except ET.ParseError:
        return {'issue': 'invalid_xml', 'width': None, 'height': None}
    ns, local = _split(root.tag)
    # The SVG namespace is required: a namespace-less <svg> served as
    # image/svg+xml is generic XML in a browser, not an image.
    if local != 'svg' or ns != SVG_NS:
        return {'issue': 'not_svg', 'width': None, 'height': None}
    for el in root.iter():
        if not isinstance(el.tag, str):
            continue
        ns, local = _split(el.tag)
        if ns not in ('', SVG_NS):
            # Elements in any other namespace (including XHTML, which WOULD
            # execute as HTML script in an XML document) are refused.
            return {'issue': 'foreign_namespace', 'width': None, 'height': None}
        if local in ACTIVE_ELEMENTS:
            return {'issue': 'active_element', 'width': None, 'height': None}
        if local not in ALLOWED_ELEMENTS:
            return {'issue': 'unsupported_element', 'width': None, 'height': None}
        if local == 'style':
            if el.get('type') not in (None, 'text/css'):
                return {'issue': 'active_css', 'width': None, 'height': None}
            # A stylesheet with element children is ambiguous: text after a
            # child lives on its tail, and el.text alone would miss it. Only
            # a flat text stylesheet is admitted, scanned in full.
            if len(list(el)):
                return {'issue': 'active_css', 'width': None, 'height': None}
            issue = css_issue(''.join(el.itertext()))
            if issue:
                return {'issue': issue, 'width': None, 'height': None}
        for aname, avalue in el.attrib.items():
            issue = _attr_issue(local, *_split(aname), avalue)
            if issue:
                return {'issue': issue, 'width': None, 'height': None}
    width, height, size_issue = _intrinsic_size(root)
    if size_issue:
        return {'issue': size_issue, 'width': None, 'height': None}
    return {'issue': None, 'width': width, 'height': height}


def _dim(value):
    if value is None:
        return None
    m = _PX.match(value)
    if not m:
        return None
    return float(m.group(1))


def _intrinsic_size(root):
    """Returns (width, height, issue). issue is set only when a size parses
    numerically but is non-finite (inf/huge-digit overflow) or out of bounds:
    a bounded-numbers rejection, never an exception. Non-numeric units
    (%, em, ...) simply yield no intrinsic size, matching browser fallback."""
    w, h = _dim(root.get('width')), _dim(root.get('height'))
    vw = vh = None
    vb = root.get('viewBox')
    if vb is not None:
        parts = re.split(r'[\s,]+', vb.strip())
        if len(parts) == 4:
            try:
                vals = [float(p) for p in parts]
            except ValueError:
                vals = None  # unparseable viewBox: no intrinsic size, not a crash
            if vals is not None:
                if not all(math.isfinite(v) for v in vals):
                    return None, None, 'invalid_size'
                if vals[2] > 0 and vals[3] > 0:
                    vw, vh = vals[2], vals[3]
    for v in (w, h, vw, vh):
        if v is not None and (not math.isfinite(v) or v > MAX_DIM):
            return None, None, 'invalid_size'
    if w is not None and h is not None:
        pass
    elif vw is not None:
        if w is not None:
            h = w * vh / vw
        elif h is not None:
            w = h * vw / vh
        else:
            w, h = vw, vh
    else:
        return None, None, None
    if not (math.isfinite(w) and math.isfinite(h)):
        return None, None, 'invalid_size'
    w, h = round(w), round(h)
    if 1 <= w <= MAX_DIM and 1 <= h <= MAX_DIM:
        return w, h, None
    return None, None, 'invalid_size'
