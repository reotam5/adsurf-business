#!/usr/bin/env python3
"""Container-only media converter. Fixed /input/blob and /output/data, no
URLs/paths/argv from client. Target is a fixed host enum (MEDIA_KIND +
CONVERT_TARGET pair), never a user string. Same containment contract as
adsurf-media-probe: no network, read-only rootfs, non-root, hard deadlines.
HEIF (heic/heif/avif) goes through libheif because it reassembles grid/tile
items; ffmpeg decodes only the first tile. Originals are never modified.

v2 adds CONVERT_TARGET=image-png (kind image), the EXPLICIT meaning-changing
conversions (SCF conversionPolicy "explicit", never automatic):
- GIF -> PNG: ffmpeg emits the composited first frame (animation flattened).
- WebP -> PNG: ffmpeg cannot composite animated WebP (ANMF) frames, so
  Pillow/libwebp's animation decoder emits the composited first frame. The
  VP8X canvas is bounded BEFORE any decode (<=4096px/<=16MP); still WebP
  without a VP8X chunk takes the ffmpeg path.
- APNG -> PNG: only when the acTL chunk proves actual animation; Pillow
  composites the first frame, IHDR canvas bounded before decode. A still
  PNG is NOT a gated source and is rejected, never pointlessly re-encoded.
- SVG -> PNG: rsvg-convert rasterizes, but only after the SAME contained
  svg_parse admission as the probe, with output dimensions clamped
  (<=4096px per side, <=16MP) from the intrinsic size reported by the parse.
  An SVG without a determinable intrinsic size is rejected, not guessed.
"""

import hashlib, json, os, selectors, signal, subprocess, time
import svg_parse
import media_struct

INPUT = '/input/blob'
OUTPUT = '/output/data'
MAX_IN = 512 * 1024 * 1024
MAX_OUT = 256 * 1024 * 1024
RASTER_MAX_DIM = 4096
RASTER_MAX_PIXELS = 16777216
PROVENANCE = {'protocol': 'adsurf-contained-media-v1', 'implementation': 'ffmpeg-contained', 'revision': 'v2'}


class ContentRejected(Exception):
    pass


class ConvertInfrastructure(Exception):
    pass


def fail():
    raise ContentRejected('invalid media')


def run(argv, deadline_secs):
    p = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={'PATH': '/usr/local/bin:/usr/bin:/bin', 'LANG': 'C'}, cwd='/tmp', start_new_session=True)
    sel = selectors.DefaultSelector()
    sel.register(p.stdout, selectors.EVENT_READ)
    sel.register(p.stderr, selectors.EVENT_READ)
    total = 0
    deadline = time.monotonic() + deadline_secs
    try:
        while sel.get_map():
            if time.monotonic() > deadline:
                raise ConvertInfrastructure('converter deadline')
            for key, _ in sel.select(0.5):
                data = os.read(key.fileobj.fileno(), 4096)
                if not data:
                    sel.unregister(key.fileobj)
                    continue
                total += len(data)
                if total > 65536:
                    raise ConvertInfrastructure('converter output cap')
        code = p.wait(timeout=1)
        if code < 0:
            raise ConvertInfrastructure('converter terminated')
        if code != 0:
            fail()
    finally:
        sel.close()
        if p.poll() is None:
            os.killpg(p.pid, signal.SIGKILL)
            p.wait()
        p.stdout.close()
        p.stderr.close()


def main():
    kind = os.environ.get('MEDIA_KIND')
    target = os.environ.get('CONVERT_TARGET')  # fixed host enums
    if (kind, target) not in (('image', 'image-jpeg'), ('image', 'image-png'), ('video', 'video-mp4'), ('audio', 'audio-aac')):
        fail()
    size = os.stat(INPUT).st_size
    if not 1 <= size <= MAX_IN:
        fail()
    if target == 'image-jpeg':
        # heif-convert picks the output codec from the file extension, so the
        # real write uses a fixed .jpg name and is renamed to the fixed output.
        staged = '/output/data.jpg'
        run(['heif-convert', '-q', '95', INPUT, staged], 120)
        if not os.path.isfile(staged):
            fail()
        os.replace(staged, OUTPUT)
        ctype = 'image/jpeg'
    elif target == 'image-png':
        with open(INPUT, 'rb') as f:
            head = f.read(4096)
        if head[:4] == b'RIFF' and head[8:12] == b'WEBP':
            ws = media_struct.webp_structure(INPUT)
            if ws is not None and ws['width'] is not None and ws['height'] is not None:
                cw, ch = ws['width'], ws['height']
                if not (1 <= cw <= RASTER_MAX_DIM and 1 <= ch <= RASTER_MAX_DIM) or cw * ch > RASTER_MAX_PIXELS:
                    fail()
                try:
                    from PIL import Image

                    with Image.open(INPUT) as im:
                        im.seek(0)  # composited first frame on the full canvas
                        im.convert('RGBA').save(OUTPUT, format='PNG')
                except Exception:
                    fail()
            else:
                run(['ffmpeg', '-v', 'error', '-protocol_whitelist', 'file', '-nostdin', '-i', INPUT, '-frames:v', '1', '-update', '1', '-f', 'image2', '-c:v', 'png', '-y', OUTPUT], 120)
        elif head.startswith(b'\x89PNG\r\n\x1a\n'):
            a = media_struct.png_animation(INPUT)
            if a is None or a['animated'] is not True:
                fail()  # APNG only
            canvas = media_struct.png_canvas(INPUT)
            if canvas is None:
                fail()
            cw, ch = canvas
            if not (1 <= cw <= RASTER_MAX_DIM and 1 <= ch <= RASTER_MAX_DIM) or cw * ch > RASTER_MAX_PIXELS:
                fail()
            try:
                from PIL import Image

                with Image.open(INPUT) as im:
                    im.seek(0)  # composited first frame on the full canvas
                    im.convert('RGBA').save(OUTPUT, format='PNG')
            except Exception:
                fail()
        elif head[:6] in (b'GIF87a', b'GIF89a'):
            # Composited first frame only; the animated original is retained
            # by the API and this derivative is probe-verified like an upload.
            run(['ffmpeg', '-v', 'error', '-protocol_whitelist', 'file', '-nostdin', '-i', INPUT, '-frames:v', '1', '-update', '1', '-f', 'image2', '-c:v', 'png', '-y', OUTPUT], 120)
        else:
            try:
                headtext = head.decode('utf-8', 'ignore').lstrip('\ufeff')
            except Exception:
                fail()
            if not svg_parse.SNIFF.match(headtext):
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
                fail()  # never rasterize unadmitted SVG
            if r['width'] is None or r['height'] is None:
                fail()
            scale = min(1.0, RASTER_MAX_DIM / r['width'], RASTER_MAX_DIM / r['height'], RASTER_MAX_PIXELS / (r['width'] * r['height']))
            rw = max(1, round(r['width'] * scale))
            rh = max(1, round(r['height'] * scale))
            # 96 DPI normalizes physical units to CSS px. No network and a
            # read-only rootfs mean external references cannot resolve even if
            # admission missed one.
            run(['rsvg-convert', '-f', 'png', '-o', OUTPUT, '-d', '96', '-p', '96', '-w', str(rw), '-h', str(rh), '-a', INPUT], 120)
        with open(OUTPUT, 'rb') as f:
            if f.read(8) != b'\x89PNG\r\n\x1a\n':
                fail()
        ctype = 'image/png'
    elif target == 'audio-aac':
        run(['ffmpeg', '-v', 'error', '-protocol_whitelist', 'file', '-nostdin', '-i', INPUT, '-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '256k', '-f', 'adts', '-y', OUTPUT], 180)
        ctype = 'audio/aac'
    else:
        # First video stream + first audio stream when present (optional map);
        # subtitle/data tracks are not model inputs and are intentionally left out.
        run(
            [
                'ffmpeg',
                '-v',
                'error',
                '-protocol_whitelist',
                'file',
                '-nostdin',
                '-i',
                INPUT,
                '-map',
                '0:v:0',
                '-map',
                '0:a:0?',
                '-c:v',
                'libx264',
                '-preset',
                'veryfast',
                '-crf',
                '18',
                '-pix_fmt',
                'yuv420p',
                '-c:a',
                'aac',
                '-b:a',
                '192k',
                '-movflags',
                '+faststart',
                '-f',
                'mp4',
                '-y',
                OUTPUT,
            ],
            840,
        )
        ctype = 'video/mp4'
    if not os.path.isfile(OUTPUT):
        fail()
    osize = os.stat(OUTPUT).st_size
    if not 1 <= osize <= MAX_OUT:
        fail()
    h = hashlib.sha256()
    with open(OUTPUT, 'rb') as f:
        while True:
            b = f.read(1024 * 1024)
            if not b:
                break
            h.update(b)
    print(
        json.dumps({'version': 1, 'status': 'converted', 'target': target, 'kind': kind, 'contentType': ctype, 'sha256': h.hexdigest(), 'byteLength': osize, 'converter': PROVENANCE}, allow_nan=False),
        flush=True,
    )


if __name__ == '__main__':
    try:
        main()
    except ContentRejected:
        raise SystemExit(2)
    except Exception:
        raise SystemExit(3)  # infrastructure is retryable/unavailable, no hostile logs
