#!/usr/bin/env python3
"""Container-only parser. Fixed /input/blob, no URLs/paths/argv from client.
Candidate source; image build/install/activation explicitly out of scope.

v2 additions:
- GIF is parsed structurally in Python (block walk, no LZW decode, frame cap),
  reporting animation {animated, frameCount}; ffprobe no longer sees GIF.
- APNG (acTL chunk) and WebP (ANIM/ANMF chunks) get structural animation
  detection alongside the existing ffprobe pass; JPEG reports still.
- SVG is admitted ONLY on the explicit contained admission route: the broker
  sets MEDIA_FORMAT=svg from descriptor format:'svg'. Bytes must then sniff as
  SVG, pass svg_parse.inspect admission (real expat parse + static allowlist,
  never a rewrite), and intrinsic bounds come from the same parse. SVG without
  the hint, or a hint whose bytes are not SVG, is content_rejected.

v3 additions:
- Documents (kind=document, MEDIA_FORMAT=pdf|pptx required) report pageCount:
  a positive int is an ACTUAL count (PDF page tree via pikepdf/qpdf in a
  deadline-killed child; PPTX ordered slide relationships via stdlib zip/XML),
  null is unknown (encrypted/malformed/resource failure). The upload is
  retained on unknown; only page-capped dispatch requires the count.
- MIDI (kind=midi) is validated structurally in Python (SMF header + bounded
  chunk walk), never via ffprobe, and reports identity {family:'smf'} plus
  midi {format, trackCount}. Magic absent = content_rejected; magic present
  but structurally unverifiable = unknown (preserved, not dispatchable).
  No duration is ever computed or guessed.
"""

import hashlib, json, math, os, re, selectors, signal, subprocess, time
import svg_parse
import media_struct

INPUT = '/input/blob'
MAX = 512 * 1024 * 1024
GIF_MAX_FRAMES = 1024
# GIF canvas/frame resource caps: decode-verification must stay inside the
# container envelope, so oversized geometry is a content rejection, not a
# best-effort probe. Total pixels across all frames bounds verifier CPU.
GIF_CANVAS_MAX_PIXELS = 16777216
GIF_MAX_TOTAL_PIXELS = 33554432
PROVENANCE = {'protocol': 'adsurf-contained-media-v1', 'implementation': 'ffprobe-contained', 'revision': 'v3'}
# Document page-count child: a separate process so blocking parser C calls are
# bounded by a real kill deadline, not a Python monotonic check.
DOC_COUNT = '/usr/local/bin/doc_count.py'
PAGE_COUNT_MAX = 100000


class ContentRejected(Exception):
    pass


class ProbeInfrastructure(Exception):
    pass


def fail():
    raise ContentRejected('invalid media')


def run(argv):
    p = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={'PATH': '/usr/local/bin:/usr/bin:/bin', 'LANG': 'C'}, cwd='/tmp', start_new_session=True)
    sel = selectors.DefaultSelector()
    sel.register(p.stdout, selectors.EVENT_READ)
    sel.register(p.stderr, selectors.EVENT_READ)
    output = bytearray()
    total = 0
    deadline = time.monotonic() + 25
    try:
        while sel.get_map():
            if time.monotonic() > deadline:
                raise ProbeInfrastructure('parser deadline')
            for key, _ in sel.select(0.1):
                data = os.read(key.fileobj.fileno(), 4096)
                if not data:
                    sel.unregister(key.fileobj)
                    continue
                total += len(data)
                if total > 32768:
                    raise ProbeInfrastructure('parser output cap')
                if key.fileobj is p.stdout:
                    output.extend(data)
        code = p.wait(timeout=1)
        if code < 0:
            raise ProbeInfrastructure('parser terminated')
        if code != 0:
            fail()
        try:
            return json.loads(output)
        except (ValueError, UnicodeDecodeError):
            raise ProbeInfrastructure('parser report invalid')
    finally:
        sel.close()
        if p.poll() is None:
            os.killpg(p.pid, signal.SIGKILL)
            p.wait()
        p.stdout.close()
        p.stderr.close()


def run_text(argv):
    p = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={'PATH': '/usr/local/bin:/usr/bin:/bin', 'LANG': 'C'}, cwd='/tmp', start_new_session=True)
    sel = selectors.DefaultSelector()
    sel.register(p.stdout, selectors.EVENT_READ)
    sel.register(p.stderr, selectors.EVENT_READ)
    output = bytearray()
    total = 0
    deadline = time.monotonic() + 25
    try:
        while sel.get_map():
            if time.monotonic() > deadline:
                raise ProbeInfrastructure('parser deadline')
            for key, _ in sel.select(0.1):
                data = os.read(key.fileobj.fileno(), 4096)
                if not data:
                    sel.unregister(key.fileobj)
                    continue
                total += len(data)
                if total > 32768:
                    raise ProbeInfrastructure('parser output cap')
                if key.fileobj is p.stdout:
                    output.extend(data)
        code = p.wait(timeout=1)
        if code < 0:
            raise ProbeInfrastructure('parser terminated')
        if code != 0:
            fail()
        try:
            return output.decode('utf-8')
        except UnicodeDecodeError:
            raise ProbeInfrastructure('parser report invalid')
    finally:
        sel.close()
        if p.poll() is None:
            os.killpg(p.pid, signal.SIGKILL)
            p.wait()
        p.stdout.close()
        p.stderr.close()


def decoded_image_alpha(stream):
    # Alpha CHANNEL presence, not a claim that any pixel is transparent. Read
    # the installed decoder's exact descriptor instead of inferring from MIME,
    # a pixel-format name substring or a default for unknown formats. Palette
    # alpha capability does not prove that this image declares transparency.
    pixel_format = stream.get('pix_fmt')
    if not isinstance(pixel_format, str) or not re.fullmatch('[A-Za-z0-9_]{1,64}', pixel_format):
        return None
    try:
        text = run_text(['ffprobe', '-v', 'error', '-show_pixel_formats', '-show_entries', 'pixel_format=name:pixel_format_flags=alpha,palette:component=', '-of', 'compact'])
    except Exception:
        # Alpha is additive. A bounded descriptor lookup failure leaves it
        # unknown rather than inventing opacity or changing base admission.
        return None
    matches = []
    for line in text.splitlines():
        if not line.startswith('pixel_format|'):
            continue
        fields = line.split('|')[1:]
        # Some ffprobe versions flatten excluded empty component sections onto
        # the parent compact line. They contain no alpha evidence. Accept only
        # this exact trailing section marker, never arbitrary bare segments.
        if len(fields) >= 2 and fields[-1] == '' and fields[-2] == 'component':
            fields.pop()
        while fields and fields[-1] == 'component':
            fields.pop()
        pairs = [field.split('=', 1) for field in fields]
        if any(len(pair) != 2 for pair in pairs):
            return None
        entry = dict(pairs)
        if len(entry) != len(pairs):
            return None
        if entry.get('name') == pixel_format:
            matches.append(entry)
    if len(matches) != 1:
        return None
    entry = matches[0]
    if entry.get('flags:palette') != '0' or entry.get('flags:alpha') not in ('0', '1'):
        return None
    return entry['flags:alpha'] == '1'


def doc_run(fmt):
    # Returns the child's pageCount value, None for unknown (encrypted,
    # malformed, resource failure, deadline), or raises ContentRejected when
    # the bytes cannot be the declared format at all. Unlike run(), a child
    # exit != 2 is NOT a rejection: policy keeps the upload with an unknown
    # count. The 25s wall deadline with process-group SIGKILL is the actual
    # process deadline around pikepdf's blocking C calls; the child also sets
    # RLIMIT_CPU so CPU-bound C work dies even without wall-clock progress.
    p = subprocess.Popen(
        ['python3', DOC_COUNT, fmt],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env={'PATH': '/usr/local/bin:/usr/bin:/bin', 'LANG': 'C', 'DOC_INPUT': INPUT},
        cwd='/tmp',
        start_new_session=True,
    )
    sel = selectors.DefaultSelector()
    sel.register(p.stdout, selectors.EVENT_READ)
    sel.register(p.stderr, selectors.EVENT_READ)
    output = bytearray()
    total = 0
    deadline = time.monotonic() + 25
    try:
        while sel.get_map():
            if time.monotonic() > deadline:
                return None
            for key, _ in sel.select(0.1):
                data = os.read(key.fileobj.fileno(), 4096)
                if not data:
                    sel.unregister(key.fileobj)
                    continue
                total += len(data)
                if total > 4096:
                    return None
                if key.fileobj is p.stdout:
                    output.extend(data)
        code = p.wait(timeout=1)
        if code == 2:
            raise ContentRejected('document format mismatch')
        if code != 0:
            return None
        try:
            out = json.loads(output)
        except (ValueError, UnicodeDecodeError):
            return {}
        if not isinstance(out, dict):
            return {}
        n = out.get('pageCount')
        if n is not None and (isinstance(n, bool) or not isinstance(n, int) or not 1 <= n <= PAGE_COUNT_MAX):
            out['pageCount'] = None
        return out
    finally:
        sel.close()
        if p.poll() is None:
            os.killpg(p.pid, signal.SIGKILL)
            p.wait()
        p.stdout.close()
        p.stderr.close()


IDENT_FAMILIES = ('pdf', 'ooxml', 'ole', 'iwork', 'smf')
IDENT_FORMATS = ('pdf', 'docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt', 'smf')
# SMF structural walk bound. The provider dispatch cap is 256000 bytes (app
# cap; SOC source says "256 KB", decimal/binary unspecified); the probe walk
# is independently bounded at 1MiB - larger files report unknown, never a
# guessed identity.
SMF_MAX_BYTES = 1024 * 1024


def smf_parse(size):
    # Bounded Standard MIDI File structural validation. Returns
    # {'format':0|1|2,'trackCount':int} or None for unknown. Never decodes
    # events, never computes duration.
    if not 1 <= size <= SMF_MAX_BYTES:
        return None
    with open(INPUT, 'rb') as f:
        data = f.read(SMF_MAX_BYTES + 1)
    if len(data) != size or len(data) < 14 or data[:4] != b'MThd':
        return None
    hlen = int.from_bytes(data[4:8], 'big')
    if hlen != 6:
        return None  # provider requires exactly MThd\x00\x00\x00\x06
    fmt = int.from_bytes(data[8:10], 'big')
    ntrk = int.from_bytes(data[10:12], 'big')
    div = int.from_bytes(data[12:14], 'big')
    if fmt > 2 or not 1 <= ntrk <= 10000:
        return None
    if fmt == 0 and ntrk != 1:
        return None
    if div & 0x8000:
        if (div >> 8) & 0xFF not in (0xE2, 0xE3, 0xE7, 0xE8):
            return None  # SMPTE -30/-29/-25/-24
        if (div & 0xFF) < 1:
            return None
    elif not 1 <= div <= 32767:
        return None
    off = 8 + hlen
    tracks = 0
    chunks = 0
    while off < len(data):
        if off + 8 > len(data):
            return None  # torn chunk header
        cid = data[off : off + 4]
        clen = int.from_bytes(data[off + 4 : off + 8], 'big')
        off += 8
        if clen > len(data) - off:
            return None  # torn chunk body
        off += clen
        chunks += 1
        if chunks > 20000:
            return None
        if cid == b'MTrk':
            tracks += 1
    if tracks != ntrk:
        return None  # declared and actual track chunks disagree
    return {'format': fmt, 'trackCount': tracks}


def midi_report(kind, h, size):
    if kind != 'midi':
        fail()
    r = smf_parse(size)
    print(
        json.dumps(
            {
                'version': 1,
                'status': 'verified',
                'sha256': h.hexdigest(),
                'byteLength': size,
                'kind': 'midi',
                'durationSeconds': None,
                'width': None,
                'height': None,
                'fps': None,
                'hasAudio': False,
                'identity': {'family': 'smf', 'format': 'smf' if r else None},
                'midi': {'format': r['format'] if r else None, 'trackCount': r['trackCount'] if r else None},
                'probe': PROVENANCE,
            },
            allow_nan=False,
        ),
        flush=True,
    )


def text_report(kind, h, size):
    # Bounded full-byte incremental UTF-8 validation. Never execute or render
    # text; do not infer Markdown syntax, pagination or external references.
    import codecs

    decoder = codecs.getincrementaldecoder('utf-8')('strict')
    seen = 0
    try:
        with open(INPUT, 'rb') as f:
            while True:
                chunk = f.read(65536)
                if not chunk:
                    break
                seen += len(chunk)
                text = decoder.decode(chunk, final=False)
                if any(ord(ch) < 32 and ch not in '\t\n\f\r' or ord(ch) == 127 for ch in text):
                    fail()
            decoder.decode(b'', final=True)
        if seen != size:
            fail()
    except UnicodeDecodeError:
        fail()
    print(
        json.dumps(
            {
                'version': 1,
                'status': 'verified',
                'sha256': h.hexdigest(),
                'byteLength': size,
                'kind': 'document',
                'durationSeconds': None,
                'width': None,
                'height': None,
                'fps': None,
                'hasAudio': False,
                'pageCount': None,
                'identity': {'family': 'text', 'format': 'utf8'},
                'probe': PROVENANCE,
            },
            allow_nan=False,
        ),
        flush=True,
    )


def doc_report(kind, h, size, fmt):
    if kind != 'document':
        fail()
    r = doc_run(fmt)
    n = r.get('pageCount')
    ident = r.get('identity') if isinstance(r.get('identity'), dict) else {}
    fam = ident.get('family')
    iform = ident.get('format')
    if fam not in IDENT_FAMILIES or (iform is not None and iform not in IDENT_FORMATS):
        n = None
        fam = None
        iform = None
    print(
        json.dumps(
            {
                'version': 1,
                'status': 'verified',
                'sha256': h.hexdigest(),
                'byteLength': size,
                'kind': 'document',
                'durationSeconds': None,
                'width': None,
                'height': None,
                'fps': None,
                'hasAudio': False,
                'pageCount': n,
                'identity': {'family': fam, 'format': iform},
                'probe': PROVENANCE,
            },
            allow_nan=False,
        ),
        flush=True,
    )


HEIF_BRANDS = {b'heic', b'heix', b'hevc', b'hevx', b'mif1', b'msf1', b'avif'}


def heif_report(kind, h, size):
    # HEIF stills (heic/heif; avif takes the ffprobe path only when single-item,
    # but grids land here too): ffprobe exposes only individual tiles, never the
    # composed image, so dimensions come from libheif's primary item.
    import re

    if kind != 'image':
        fail()
    text = run_text(['heif-info', '/input/blob'])
    primary = re.findall(r'^image: (\d+)x(\d+) \(id=\d+\), primary$', text, re.M)
    if len(primary) != 1:
        fail()
    width = finite(primary[0][0], 1, 8192)
    height = finite(primary[0][1], 1, 8192)
    if int(width) != width or int(height) != height:
        fail()
    print(
        json.dumps(
            {
                'version': 1,
                'status': 'verified',
                'sha256': h.hexdigest(),
                'byteLength': size,
                'kind': 'image',
                'durationSeconds': None,
                'width': int(width),
                'height': int(height),
                'fps': None,
                'hasAudio': False,
                'probe': PROVENANCE,
            },
            allow_nan=False,
        ),
        flush=True,
    )


def finite(v, lo, hi):
    if isinstance(v, bool):
        fail()
    try:
        n = float(v)
    except (ValueError, TypeError):
        fail()
    if not math.isfinite(n) or not lo <= n <= hi:
        fail()
    return n


def rational(v):
    if not isinstance(v, str) or len(v) > 32 or v.count('/') != 1:
        fail()
    a, b = v.split('/')
    if not a.isdecimal() or not b.isdecimal():
        fail()
    a, b = int(a), int(b)
    if not 1 <= a <= 10**9 or not 1 <= b <= 10**9 or not 0.001 <= a / b <= 240:
        fail()
    return {'numerator': a, 'denominator': b}


def gif_parse():
    # Strict GIF block walk PLUS bounded decode validity: header, logical
    # screen descriptor, graphic control extensions (frame delays),
    # NETSCAPE/ANIMEXTS loop count, image descriptors with in-canvas geometry
    # (a frame must be non-empty and fit the logical screen; offsets cannot
    # overflow into phantom pixels), and each image's LZW code stream is
    # verified with dictionary-growth rules and an output-pixel count. Pixel
    # values are never retained; the verifier rejects empty or truncated
    # streams that structural shape alone would admit. Work is bounded by the
    # declared file size and the pixel budgets; every short read rejects.
    class Truncated(Exception):
        pass

    f = open(INPUT, 'rb')

    def read(n):
        b = f.read(n)
        if len(b) != n:
            raise Truncated()
        return b

    def skip_subblocks():
        while True:
            n = read(1)[0]
            if n == 0:
                return
            read(n)

    def verify_lzw(min_code, expected):
        # Bounded LZW code-stream verification for one image: the stream must
        # decode to at least `expected` pixels under GIF dictionary rules and
        # end on EOI. No pixel data is decoded or retained.
        data = bytearray()
        while True:
            n = read(1)[0]
            if n == 0:
                break
            data += read(n)
        clear = 1 << min_code
        eoi = clear + 1
        sizes = [1] * clear + [0, 0]  # literals are 1 pixel; clear/eoi unused
        codesize = min_code + 1
        nextcode = eoi + 1
        prev = None
        pixels = 0
        acc = 0
        accbits = 0
        i = 0
        nd = len(data)
        while True:
            while accbits < codesize:
                if i >= nd:
                    fail()  # stream ended before EOI: truncated
                acc |= data[i] << accbits
                accbits += 8
                i += 1
            code = acc & ((1 << codesize) - 1)
            acc >>= codesize
            accbits -= codesize
            if code == eoi:
                break
            if code == clear:
                if len(sizes) > clear + 2:
                    del sizes[clear + 2 :]
                codesize = min_code + 1
                nextcode = eoi + 1
                prev = None
                continue
            if prev is None:
                if code >= clear:
                    fail()  # stream must start with a literal
                pixels += 1
                prev = code
            else:
                if code < clear:
                    pixels += 1
                elif code < nextcode:
                    pixels += sizes[code]
                    if sizes[code] < 1:
                        fail()
                elif code == nextcode:
                    pixels += sizes[prev] + 1
                else:
                    fail()  # dictionary reference beyond growth
                if nextcode < 4096:
                    sizes.append(sizes[prev] + 1)
                    nextcode += 1
                    if nextcode == (1 << codesize) and codesize < 12:
                        codesize += 1
                prev = code
            if pixels > expected + 4096:
                fail()  # far more output than the frame holds
        if pixels < expected:
            fail()  # decoder would truncate: empty/short stream

    try:
        if read(6) not in (b'GIF87a', b'GIF89a'):
            fail()
        lsd = read(7)
        width = int.from_bytes(lsd[0:2], 'little')
        height = int.from_bytes(lsd[2:4], 'little')
        packed = lsd[4]
        if packed & 0x80:
            read(3 * (2 ** ((packed & 7) + 1)))
        if not (1 <= width <= 8192 and 1 <= height <= 8192):
            fail()
        if width * height > GIF_CANVAS_MAX_PIXELS:
            fail()
        frames = 0
        delay_cs = 0
        gce = None
        loop = None
        total_pixels = 0
        while True:
            sentinel = read(1)[0]
            if sentinel == 0x3B:
                break
            if sentinel == 0x21:
                label = read(1)[0]
                if label == 0xF9:
                    if read(1)[0] != 4:
                        fail()
                    blk = read(4)
                    gce = int.from_bytes(blk[1:3], 'little')
                    if read(1)[0] != 0:
                        fail()
                elif label == 0xFF:
                    if read(1)[0] != 11:
                        fail()
                    app = read(11)
                    first = True
                    while True:
                        n = read(1)[0]
                        if n == 0:
                            break
                        sub = read(n)
                        if first and app in (b'NETSCAPE2.0', b'ANIMEXTS1.0') and n == 3 and sub[0] == 1:
                            loop = int.from_bytes(sub[1:3], 'little')
                        first = False
                else:
                    skip_subblocks()
            elif sentinel == 0x2C:
                dsc = read(9)
                left = int.from_bytes(dsc[0:2], 'little')
                top = int.from_bytes(dsc[2:4], 'little')
                fw = int.from_bytes(dsc[4:6], 'little')
                fh = int.from_bytes(dsc[6:8], 'little')
                # Frame geometry: non-empty and fully inside the logical
                # screen. 16-bit offsets/wrap arithmetic cannot manufacture
                # pixels the canvas does not have.
                if fw < 1 or fh < 1 or left + fw > width or top + fh > height:
                    fail()
                if dsc[8] & 0x80:
                    read(3 * (2 ** ((dsc[8] & 7) + 1)))
                min_code = read(1)[0]
                if not 2 <= min_code <= 8:
                    fail()  # LZW minimum code size
                total_pixels += fw * fh
                if total_pixels > GIF_MAX_TOTAL_PIXELS:
                    fail()
                verify_lzw(min_code, fw * fh)
                frames += 1
                if frames > GIF_MAX_FRAMES:
                    fail()
                if gce is not None:
                    delay_cs += gce
                    gce = None
            else:
                fail()
        if frames < 1:
            fail()
        if f.read(1):
            fail()  # no trailing bytes after the trailer
        return {'width': width, 'height': height, 'frames': frames, 'loop': loop, 'durationMs': delay_cs * 10}
    except Truncated:
        fail()
    finally:
        f.close()


def gif_report(kind, h, size):
    if kind != 'image':
        fail()
    g = gif_parse()
    print(
        json.dumps(
            {
                'version': 1,
                'status': 'verified',
                'sha256': h.hexdigest(),
                'byteLength': size,
                'kind': 'image',
                'durationSeconds': None,
                'width': g['width'],
                'height': g['height'],
                'fps': None,
                'hasAudio': False,
                'animation': {'animated': g['frames'] > 1, 'frameCount': g['frames']},
                'vector': False,
                'probe': PROVENANCE,
            },
            allow_nan=False,
        ),
        flush=True,
    )


def svg_report(kind, h, size):
    if kind != 'image':
        fail()
    if size > svg_parse.MAX_BYTES:
        fail()
    with open(INPUT, 'rb') as f:
        raw = f.read()
    try:
        text = raw.decode('utf-8')
    except UnicodeDecodeError:
        fail()
    if text.startswith('\ufeff'):
        text = text[1:]
    r = svg_parse.inspect(text)
    if r['issue'] is not None:
        fail()  # rejected, never rewritten or salvaged
    print(
        json.dumps(
            {
                'version': 1,
                'status': 'verified',
                'sha256': h.hexdigest(),
                'byteLength': size,
                'kind': 'image',
                'durationSeconds': None,
                'width': r['width'],
                'height': r['height'],
                'fps': None,
                'hasAudio': False,
                'animation': {'animated': False, 'frameCount': None},
                'vector': True,
                'probe': PROVENANCE,
            },
            allow_nan=False,
        ),
        flush=True,
    )


def main():
    kind = os.environ.get('MEDIA_KIND')  # fixed host enum, not a user env map
    if kind not in ('image', 'video', 'audio', 'document', 'midi'):
        fail()
    fmt = os.environ.get('MEDIA_FORMAT')  # optional fixed enum (see DOC_FORMATS)
    DOC_FORMATS = ('pdf', 'docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt', 'key', 'pages', 'numbers', 'txt', 'md')
    if fmt not in (None, 'svg') + DOC_FORMATS:
        fail()
    size = os.stat(INPUT).st_size
    if not 1 <= size <= MAX:
        fail()
    h = hashlib.sha256()
    with open(INPUT, 'rb') as f:
        head = f.read(4096)
        h.update(head)
        while True:
            b = f.read(1024 * 1024)
            if not b:
                break
            h.update(b)
    if kind == 'document' and fmt in ('txt', 'md'):
        text_report(kind, h, size)
        return
    try:
        headtext = head.decode('utf-8', 'ignore').lstrip('\ufeff')
    except Exception:
        headtext = ''
    mov = len(head) >= 8 and head[4:8] == b'ftyp'
    demux = (
        'mov'
        if mov
        else 'matroska'
        if head.startswith(b'\x1aE\xdf\xa3')
        else 'gif'
        if head[:6] in (b'GIF87a', b'GIF89a')
        else 'svg'
        if svg_parse.SNIFF.match(headtext)
        else 'png_pipe'
        if head.startswith(b'\x89PNG\r\n\x1a\n')
        else 'jpeg_pipe'
        if head.startswith(b'\xff\xd8\xff')
        else 'webp_pipe'
        if head[:4] == b'RIFF' and head[8:12] == b'WEBP'
        else 'wav'
        if head[:4] == b'RIFF' and head[8:12] == b'WAVE'
        else 'ogg'
        if head.startswith(b'OggS')
        else 'mp3'
        if head.startswith(b'ID3') or head[:2] in (b'\xff\xfb', b'\xff\xf3', b'\xff\xf2')
        else 'aac'
        if head[:2] in (b'\xff\xf1', b'\xff\xf9')
        else 'flac'
        if head.startswith(b'fLaC')
        else 'pdf'
        if head[:4] == b'%PDF'
        else 'zip'
        if head[:4] == b'PK\x03\x04'
        else 'ole'
        if head[:8] == b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'
        else 'midi'
        if head[:4] == b'MThd'
        else None
    )
    allowed = {
        'image': {'png_pipe', 'jpeg_pipe', 'webp_pipe', 'gif', 'svg', 'mov'},
        'video': {'mov', 'matroska'},
        'audio': {'mov', 'matroska', 'wav', 'ogg', 'mp3', 'aac', 'flac'},
        'document': {'pdf', 'zip', 'ole'},
        'midi': {'midi'},
    }
    if demux not in allowed[kind]:
        fail()
    # SVG is admitted ONLY through the explicit contained admission route. The
    # hint never substitutes for parsing: it must match the actual bytes.
    if demux == 'svg' and fmt != 'svg':
        fail()
    if fmt == 'svg' and demux != 'svg':
        fail()
    # Documents are admitted ONLY with an explicit format hint whose family
    # matches the sniffed bytes; identity and counts still come from the
    # child parser, never from the hint.
    if kind == 'document':
        if fmt not in DOC_FORMATS:
            fail()
        want = {'pdf': 'pdf', 'docx': 'zip', 'xlsx': 'zip', 'pptx': 'zip', 'key': 'zip', 'pages': 'zip', 'numbers': 'zip', 'doc': 'ole', 'xls': 'ole', 'ppt': 'ole'}[fmt]
        if demux != want:
            fail()
        doc_report(kind, h, size, fmt)
        return
    if fmt in DOC_FORMATS:
        fail()
    if demux == 'midi':
        midi_report(kind, h, size)
        return
    if demux == 'svg':
        svg_report(kind, h, size)
        return
    if demux == 'gif':
        gif_report(kind, h, size)
        return
    if demux == 'mov' and head[8:12] in HEIF_BRANDS:
        heif_report(kind, h, size)
        return
    args = ['ffprobe', '-v', 'error', '-protocol_whitelist', 'file']
    if mov:
        args += ['-enable_drefs', '0', '-use_absolute_path', '0']
    args += ['-f', demux, '-print_format', 'json', '-show_entries', 'format=duration:stream=codec_type,codec_name,pix_fmt,width,height,avg_frame_rate,duration', INPUT]
    meta = run(args)
    if not isinstance(meta, dict):
        fail()
    streams = meta.get('streams')
    if not isinstance(streams, list) or not 1 <= len(streams) <= 8:
        fail()
    visual = [s for s in streams if s.get('codec_type') == 'video']
    audio = [s for s in streams if s.get('codec_type') == 'audio']
    if len(visual) > 1 or len(audio) > 1 or len(visual) + len(audio) != len(streams):
        fail()
    if visual and visual[0].get('codec_name') not in ('h264', 'hevc', 'vp8', 'vp9', 'av1', 'png', 'mjpeg', 'webp'):
        fail()
    # Multi-item HEIF/AVIF grids: ffprobe reports one stream per tile, so a
    # single-stream check would fail closed on real iPhone files. Grid brands
    # already went down the libheif path above; single-item files only here.
    if audio and audio[0].get('codec_name') not in ('aac', 'mp3', 'opus', 'vorbis', 'pcm_s16le', 'pcm_s24le', 'flac'):
        fail()
    if kind == 'audio' and (not audio or visual):
        fail()
    if kind in ('image', 'video') and not visual:
        fail()
    if kind == 'image' and audio:
        fail()
    width = height = fps = duration = None
    if visual:
        width = visual[0].get('width')
        height = visual[0].get('height')
        # ffprobe reports 0x0 for animated WebP; the VP8X canvas size is the
        # authoritative geometry there.
        if demux == 'webp_pipe':
            ws = media_struct.webp_structure(INPUT)
            if ws is None:
                fail()
            if not isinstance(width, int) or isinstance(width, bool) or width < 1 or not isinstance(height, int) or isinstance(height, bool) or height < 1:
                if ws['width'] is None or ws['height'] is None:
                    fail()
                width, height = ws['width'], ws['height']
        width = finite(width, 1, 8192)
        height = finite(height, 1, 8192)
        if int(width) != width or int(height) != height:
            fail()
        width, height = int(width), int(height)
    if kind != 'image':
        duration = finite(meta.get('format', {}).get('duration'), 0.001, 1800)
    if kind == 'video':
        fps = rational(visual[0].get('avg_frame_rate'))
    report = {
        'version': 1,
        'status': 'verified',
        'sha256': h.hexdigest(),
        'byteLength': size,
        'kind': kind,
        'durationSeconds': duration,
        'width': width,
        'height': height,
        'fps': fps,
        'hasAudio': bool(audio),
    }
    if kind == 'image':
        # Limit absence claims to PNG/JPEG. WebP/HEIF/AVIF may carry
        # container/auxiliary alpha not represented by this stream descriptor.
        alpha = decoded_image_alpha(visual[0]) if demux in ('png_pipe', 'jpeg_pipe') else None
        if alpha is not None:
            report['hasAlpha'] = alpha
        # Structural animation verdicts only; absent means not determined.
        if demux == 'png_pipe':
            a = media_struct.png_animation(INPUT)
        elif demux == 'webp_pipe':
            a = {'animated': ws['animated'], 'frameCount': ws['frameCount']}
        elif demux == 'jpeg_pipe':
            a = {'animated': False, 'frameCount': None}
        else:
            a = None
        if a is not None:
            report['animation'] = a
        report['vector'] = False
    report['probe'] = PROVENANCE
    print(json.dumps(report, allow_nan=False), flush=True)


if __name__ == '__main__':
    try:
        main()
    except ContentRejected:
        raise SystemExit(2)
    except Exception:
        raise SystemExit(3)  # infrastructure is retryable/unavailable, no hostile logs
