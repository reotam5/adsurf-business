#!/usr/bin/env python3
"""Contained document identity + page counter. Runs INSIDE the worker sandbox
as a separate child process so blocking parser C calls are bounded by real
OS-enforced deadlines: the parent worker SIGKILLs the process group on its
wall deadline and RLIMIT_CPU below kills CPU-bound work even inside a blocked
C extension. A Python-level monotonic check cannot interrupt either.

Fixed /input/blob; argv[1] is a fixed enum, never a path:
  pdf | docx | xlsx | pptx | doc | xls | ppt | key | pages | numbers

Prints exactly one JSON line:
  {"pageCount": int|null, "identity": {"family": str, "format": str|null}}

IDENTITY is structural fact, never the declared hint:
  - pdf:   pikepdf/qpdf open succeeds -> format "pdf"; qpdf is documented as
           "structural, content-preserving transformations" and "knows
           nothing about the semantics of PDF content streams"
           (qpdf.readthedocs.io/en/stable/overview.html): no JS, no render,
           no network, no embedded access. Open failure -> format null.
  - ooxml: ALL of: [Content_Types].xml + _rels/.rels present; exactly one
           root officeDocument relationship with an internal normalized
           target that exists in the package; a [Content_Types].xml override
           for that exact part with the CANONICAL main content type (no
           macro/template aliases); the main part parses with the matching
           document root element. Content types alone are never sufficient.
           Any broken link in that chain -> format null (unknown, retained),
           NOT a guessed type.
  - ole:   olefile compound directory walk; top-level stream WordDocument ->
           "doc", Workbook|Book -> "xls", PowerPoint Document -> "ppt".
           Unparseable container or no identifying stream -> format null.
  - iwork: Index/Document.iwa (modern) or index.xml(.gz) ('09) proves the
           iWork bundle family only; the specific app (key/pages/numbers) is
           NOT distinguishable with a bounded parser -> format always null.
A verified format that contradicts the declared hint, or bytes that cannot
be the declared family at all, exit 2 (content rejection).

PAGECOUNT (positive int 1..100000, always an ACTUAL count, else null):
  - pdf:  page-tree enumeration after a successful open.
  - pptx: only after identity verifies as pptx. Ordered p:sldIdLst entries,
          each resolved through presentation.xml.rels to a slide-type
          relationship whose target is INTERNAL (no TargetMode=External, no
          URI scheme, no backslash, package-normalized, never escaping the
          package), EXISTS in the zip, and itself parses with a p:sld root
          (no DTD). Orphan slide parts not in sldIdLst are NOT counted. Any
          inconsistency (missing rel, external target, missing part,
          non-slide part, duplicate rel id, oversize part) -> null, never a
          count.
  - all other formats: null (pagination unresolved; never invented pages).
null pageCount means unknown: the upload is retained and page-capped
dispatch stays closed. Exit 3 is unexpected infrastructure failure; the
worker maps any non-zero/non-2 outcome to unknown, never to a guess.
"""
import json, os, posixpath, resource, sys

# Hard CPU kill, including inside blocked C calls. The parent worker adds a
# wall-clock deadline with SIGKILL on the whole process group.
resource.setrlimit(resource.RLIMIT_CPU, (20, 20))

# DOC_INPUT exists only so the candidate self-tests can point the counter at
# fixture files. The broker passes a fixed env list (MEDIA_KIND/MEDIA_FORMAT
# only), so in the container this is always the fixed path.
INPUT = os.environ.get('DOC_INPUT') or '/input/blob'
MAX_PAGES = 100000
MAX_XML = 16 * 1024 * 1024          # per XML part, decompressed
MAX_TOTAL_XML = 64 * 1024 * 1024    # all XML parts combined
MAX_ENTRIES = 20000                 # zip entries
MAX_OLE_STREAMS = 50000             # OLE directory streams

CT_NS = '{http://schemas.openxmlformats.org/package/2006/content-types}'
REL_NS = '{http://schemas.openxmlformats.org/package/2006/relationships}'
P_NS = '{http://schemas.openxmlformats.org/presentationml/2006/main}'
R_NS = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
# Exact supported relationship URIs. No suffix/prefix matching: an
# unrecognized relationship type is not evidence of anything.
REL_OFFICEDOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument'
REL_SLIDE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide'
# Canonical main-part content type -> (verified format, required root tag).
# Macro-enabled and template aliases are deliberately absent: they never
# verify as the plain format.
OOXML_MAIN = {
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml':
        ('docx', '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}document'),
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml':
        ('xlsx', '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}workbook'),
    'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml':
        ('pptx', P_NS + 'presentation'),
}
OOXML_FORMATS = ('docx', 'xlsx', 'pptx')
OLE_FORMATS = ('doc', 'xls', 'ppt')
IWORK_FORMATS = ('key', 'pages', 'numbers')
FORMATS = ('pdf',) + OOXML_FORMATS + OLE_FORMATS + IWORK_FORMATS


class NotDeclaredFormat(Exception):
    pass


def emit(page_count, family, fmt):
    print(json.dumps({'pageCount': page_count,
                      'identity': {'family': family, 'format': fmt}},
                     allow_nan=False), flush=True)


def norm_internal(base, target):
    """Package-internal normalized target path, or None when the target is
    external or escapes the package. External is never fetched or counted."""
    if not target or '\\' in target or '://' in target or ':' in target.split('/')[0]:
        return None
    if target.startswith('/'):
        norm = posixpath.normpath(target.lstrip('/'))
    else:
        norm = posixpath.normpath(posixpath.join(base, target))
    if norm == '.' or norm.startswith('..') or norm.startswith('/'):
        return None
    return norm


def xml_root(data):
    """Root element of a bounded XML part, or None. DTD-bearing parts are
    never fed to a general parser (entity expansion): genuine OOXML parts
    never carry a DTD."""
    if b'<!DOCTYPE' in data or b'<!ENTITY' in data:
        return None
    from xml.etree import ElementTree
    try:
        return ElementTree.fromstring(data)
    except Exception:
        return None


class Package:
    """Bounded read-only view over the zip: entry cap, per-part and total
    decompressed read caps."""
    def __init__(self, z, names):
        self.z = z
        self.names = names
        self.total = 0

    def read(self, name):
        with self.z.open(name) as f:
            data = f.read(MAX_XML + 1)
        if len(data) > MAX_XML:
            raise ValueError('oversize part')
        self.total += len(data)
        if self.total > MAX_TOTAL_XML:
            raise ValueError('total xml cap')
        return data


def open_zip(declared_family):
    import zipfile
    try:
        z = zipfile.ZipFile(INPUT)
    except Exception:
        raise NotDeclaredFormat()  # PK magic but not a readable zip
    names = set(z.namelist())
    if len(names) > MAX_ENTRIES:
        z.close()
        return None  # unbounded structure: unknown, retained
    return z, Package(z, names)


def rels_map(root):
    """Relationship Id -> (raw internal target, type). External relationships
    (TargetMode!=Internal or a URI scheme) map to a None target: they are
    never fetched and never counted. Targets are NOT normalized here; each
    use site normalizes against its own base part directory. Duplicate Ids
    or foreign-namespace children return None for the whole map."""
    if root.tag != REL_NS + 'Relationships':
        return None
    out = {}
    for rel in root:
        if rel.tag != REL_NS + 'Relationship':
            return None
        rid = rel.get('Id')
        if not rid or rid in out:
            return None
        mode = (rel.get('TargetMode') or 'Internal').strip().lower()
        target = rel.get('Target') or ''
        if mode != 'internal' or '://' in target:
            target = None
        out[rid] = (target, rel.get('Type') or '')
    return out


def ooxml_identity(fmt):
    """Returns (format_or_None, pageCount_or_None) for the OOXML family."""
    opened = open_zip('ooxml')
    if opened is None:
        return None, None
    z, pkg = opened
    with z:
        names = pkg.names
        if '[Content_Types].xml' not in names or '_rels/.rels' not in names:
            raise NotDeclaredFormat()  # a zip, but not an OPC package
        try:
            ct_root = xml_root(pkg.read('[Content_Types].xml'))
            rel_root = xml_root(pkg.read('_rels/.rels'))
        except Exception:
            return None, None  # corrupt package parts: unknown, retained
        if ct_root is None or rel_root is None:
            return None, None  # DTD or broken XML: unknown, retained
        if ct_root.tag != CT_NS + 'Types':
            raise NotDeclaredFormat()  # not content types at all
        rels = rels_map(rel_root)
        if rels is None:
            return None, None
        mains = [(rid, v) for rid, v in rels.items()
                 if v[1] == REL_OFFICEDOC]
        if len(mains) != 1:
            return None, None  # zero or ambiguous main document
        _, (raw_target, _) = mains[0]
        if raw_target is None:
            return None, None  # external main document: unknown
        target = norm_internal('', raw_target)  # root rels resolve at package root
        if target is None or target not in names:
            return None, None
        override = None
        for ov in ct_root:
            if ov.tag == CT_NS + 'Override' and ov.get('PartName') == '/' + target:
                override = ov.get('ContentType') or ''
                break
        if override not in OOXML_MAIN:
            return None, None  # not a plain docx/xlsx/pptx (macro/template/none)
        verified, want_root = OOXML_MAIN[override]
        try:
            main_root = xml_root(pkg.read(target))
        except Exception:
            return None, None
        if main_root is None or main_root.tag != want_root:
            return None, None  # main part is not what the override claims
        if verified != fmt:
            raise NotDeclaredFormat()  # real OOXML, but a different format
        if verified == 'pptx':
            return verified, pptx_slide_count(z, pkg)
        return verified, None  # docx/xlsx: pagination unresolved, never invented


def pptx_slide_count(z, pkg):
    if 'ppt/presentation.xml' not in pkg.names or 'ppt/_rels/presentation.xml.rels' not in pkg.names:
        raise NotDeclaredFormat()
    try:
        pres = xml_root(pkg.read('ppt/presentation.xml'))
        pres_rels_root = xml_root(pkg.read('ppt/_rels/presentation.xml.rels'))
    except Exception:
        return None
    if pres is None or pres.tag != P_NS + 'presentation' or pres_rels_root is None:
        return None
    prels = rels_map(pres_rels_root)
    if prels is None:
        return None
    # Slide-type relationships only. None targets (external) are poisoned:
    # they are never fetched and never counted.
    targets = {}
    for rid, (target, rtype) in prels.items():
        if rtype == REL_SLIDE:
            targets[rid] = target
    lst = pres.find(P_NS + 'sldIdLst')
    if lst is None:
        raise NotDeclaredFormat()  # presentation without a slide list
    count = 0
    seen_ids = set()
    seen_rids = set()
    seen_targets = set()
    for sld in lst.findall(P_NS + 'sldId'):
        # Duplicate slide identity in any form (sldId id, relationship id or
        # resolved target) is an inconsistency: unknown, never double-counted.
        sid = sld.get('id')
        if sid is None or sid in seen_ids:
            return None
        seen_ids.add(sid)
        rid = sld.get(R_NS + 'id')
        if rid is None or rid in seen_rids or rid not in targets:
            return None  # duplicate or unresolved slide relationship: unknown
        seen_rids.add(rid)
        if targets[rid] is None:
            return None  # external slide target: never fetched, never counted
        # presentation.xml.rels targets resolve against the ppt/ base part dir.
        norm = norm_internal('ppt', targets[rid])
        if norm is None or norm not in pkg.names:
            return None  # escapes package or missing part: unknown
        if norm in seen_targets:
            return None  # two relationships to one slide part: unknown
        seen_targets.add(norm)
        try:
            part_root = xml_root(pkg.read(norm))
        except Exception:
            return None  # oversize/corrupt slide part: unknown
        if part_root is None or part_root.tag != P_NS + 'sld':
            return None  # target exists but is not a slide: unknown
        count += 1
        if count > MAX_PAGES:
            return None
    return count if 1 <= count <= MAX_PAGES else None


def pdf_identity():
    try:
        import pikepdf
        try:
            with pikepdf.open(INPUT) as pdf:
                n = len(pdf.pages)
        except pikepdf.PasswordError:
            return None, None  # encrypted: family pdf by magic, format unverified
        except Exception:
            return None, None  # malformed: qpdf repair refused; unknown, retained
    except Exception:
        return None, None
    if not (1 <= n <= MAX_PAGES):
        return 'pdf', None
    return 'pdf', n


def ole_identity(fmt):
    import olefile
    try:
        if not olefile.isOleFile(INPUT):
            raise NotDeclaredFormat()
        ole = olefile.OleFileIO(INPUT)
    except NotDeclaredFormat:
        raise
    except Exception:
        return None  # OLE magic but unparseable container: unknown, retained
    try:
        tops = set()
        for i, path in enumerate(ole.listdir(streams=True, storages=False)):
            if i >= MAX_OLE_STREAMS:
                return None
            if len(path) == 1:
                tops.add(path[0])
    except Exception:
        return None
    finally:
        ole.close()
    if 'WordDocument' in tops:
        verified = 'doc'
    elif 'Workbook' in tops or 'Book' in tops:
        verified = 'xls'
    elif 'PowerPoint Document' in tops:
        verified = 'ppt'
    else:
        return None  # compound file, but not a document format we can name
    if verified != fmt:
        raise NotDeclaredFormat()  # real OLE office doc, but a different one
    return verified


def iwork_identity():
    opened = open_zip('iwork')
    if opened is None:
        return None
    z, pkg = opened
    with z:
        names = pkg.names
        if 'Index/Document.iwa' in names or 'index.xml.gz' in names or 'index.xml' in names:
            return True  # iWork bundle family; specific app not verifiable bounded
    raise NotDeclaredFormat()  # a zip, but no iWork structure


def main():
    fmt = sys.argv[1] if len(sys.argv) == 2 else None
    if fmt not in FORMATS:
        raise SystemExit(3)
    try:
        if fmt == 'pdf':
            verified, pages = pdf_identity()
            emit(pages, 'pdf', verified)
        elif fmt in OOXML_FORMATS:
            verified, pages = ooxml_identity(fmt)
            emit(pages, 'ooxml', verified)
        elif fmt in OLE_FORMATS:
            verified = ole_identity(fmt)
            emit(None, 'ole', verified)
        else:
            iwork_identity()
            emit(None, 'iwork', None)
    except NotDeclaredFormat:
        raise SystemExit(2)
    except Exception:
        raise SystemExit(3)


if __name__ == '__main__':
    main()
