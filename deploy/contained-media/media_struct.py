#!/usr/bin/env python3
"""Shared bounded structural sniffs for PNG/WebP container facts. Chunk-header
walks only, no pixel decode; every indeterminate result is None (unknown),
never a guessed value. Used by probe-worker (metadata) and convert-worker
(source routing + pre-decode bounds)."""
MAX_DIM = 8192


def png_animation(path):
    """APNG advertises an acTL chunk before the first IDAT. Returns
    {'animated': bool, 'frameCount': int|None}, or None when undetermined
    (a malformed or oversized declaration is unknown, never a guessed still).
    """
    try:
        with open(path, 'rb') as f:
            if f.read(8) != b'\x89PNG\r\n\x1a\n':
                return None
            for _ in range(256):
                hdr = f.read(8)
                if len(hdr) != 8:
                    return None
                ln = int.from_bytes(hdr[0:4], 'big')
                fourcc = hdr[4:8]
                if ln > 0x7FFFFFFF:
                    return None
                if fourcc == b'acTL':
                    data = f.read(4)
                    if len(data) != 4:
                        return None
                    n = int.from_bytes(data, 'big')
                    return {'animated': n > 1,
                            'frameCount': n if 1 <= n <= 100000 else None}
                if fourcc == b'IDAT':
                    return {'animated': False, 'frameCount': None}
                f.seek(ln + 4, 1)
            return None
    except OSError:
        return None


def png_canvas(path):
    """IHDR canvas size, or None when absent/implausible."""
    try:
        with open(path, 'rb') as f:
            if f.read(8) != b'\x89PNG\r\n\x1a\n':
                return None
            hdr = f.read(8)
            if len(hdr) != 8 or hdr[4:8] != b'IHDR':
                return None
            if int.from_bytes(hdr[0:4], 'big') < 8:
                return None
            d = f.read(8)
            if len(d) != 8:
                return None
            w = int.from_bytes(d[0:4], 'big')
            h = int.from_bytes(d[4:8], 'big')
            if 1 <= w <= 16777216 and 1 <= h <= 16777216:
                return (w, h)
            return None
    except OSError:
        return None


def webp_structure(path):
    """WebP chunk walk: VP8X carries the canvas size ffprobe cannot report for
    animated files; ANIM declares animation; ANMF chunks carry the frames.
    Returns a dict (fields may be None when undetermined) or None when the
    structure cannot be walked."""
    try:
        with open(path, 'rb') as f:
            if f.read(4) != b'RIFF':
                return None
            if len(f.read(4)) != 4:
                return None
            if f.read(4) != b'WEBP':
                return None
            frames = 0
            anim = False
            width = height = None
            for _ in range(4096):
                hdr = f.read(8)
                if len(hdr) == 0:
                    break
                if len(hdr) != 8:
                    return None
                fourcc = hdr[0:4]
                ln = int.from_bytes(hdr[4:8], 'little')
                if fourcc == b'VP8X':
                    if ln != 10:
                        return None
                    d = f.read(10)
                    if len(d) != 10:
                        return None
                    width = int.from_bytes(d[4:7], 'little') + 1
                    height = int.from_bytes(d[7:10], 'little') + 1
                    continue
                if fourcc == b'ANIM':
                    anim = True
                elif fourcc == b'ANMF':
                    frames += 1
                f.seek(ln + (ln & 1), 1)
            return {'width': width, 'height': height, 'animated': anim,
                    'frameCount': (frames if anim and frames >= 1 else None)}
    except OSError:
        return None
