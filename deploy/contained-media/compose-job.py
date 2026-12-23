#!/usr/bin/env python3
"""adsurf-compose-job: contained composition worker (REVIEW CANDIDATE).

Runs ONLY inside the codec container started by supervisor.py (no network,
read-only rootfs, uid 65532). Port of apps/api/src/node-studio/compose.ts
(buildFfmpegArgs / probeInput / sniffMagic / limits) with the same security
allowlists; no new engine logic.

Modes (argv is fixed by the supervisor, never by a job):
  adsurf-compose-job /input/manifest.json /out/result.mp4   render
  adsurf-compose-job --probe /out/result.mp4                validate output
  adsurf-compose-job --stage /in                            loader: framed stdin -> manifest + inNN
  adsurf-compose-job --emit /out/result.mp4                 stdout: u64 size | bytes | sha256
  adsurf-compose-job --capacity                             stdout: json {diskFreeBytes, memAvailableBytes}
  adsurf-compose-job --keep SECONDS                         keeper: holds the /out tmpfs volume mounted
  (--stage/--emit/--capacity/--keep serve the Docker-managed-volume storage contract;
   frame format: u32be header_len | json {manifest, inputs:[{slot,bytes}]} | raw bytes in slot order)

Contract (supervisor.py stage_inputs / validate_submit):
  manifest = {version:1, jobUuid, leaseUuid, width, height, audioMode,
              [outputSeconds], clips:[{kind:text,text} |
              {kind:video|image|audio, slot, volume, muted}]}
  media inputs are numbered files next to the manifest: in00..in31.
Fixed here: font /fonts/compose.ttf baked in the image; 3s image/title cards
(execution.ts "immutable worker v1"); visual output required (audio-only is
refused by the API and here); output is exactly one mp4.
Stdlib only. Exit 0 = success; any failure is a non-zero exit with one
sanitized line on stderr (supervisor keeps only the last 300 log chars).
"""

import json
import math
import os
import signal
import time
import subprocess
import sys
import uuid

FONT_PATH = '/fonts/compose.ttf'
if os.environ.get('ADSURF_JOB_TMP'):  # isolated-test hooks only; the supervisor never passes env
    FONT_PATH = os.environ.get('ADSURF_TEST_FONT', FONT_PATH)
LIMITS = dict(
    max_inputs=32,
    max_input_bytes=2 * 1024**3,
    max_output_bytes=512 * 1024**2,
    max_clip_seconds=30 * 60,
    max_output_seconds=30 * 60,
    min_wall_ms=10 * 60 * 1000,
    wall_per_output_s_ms=5 * 1000,
    max_wall_ms=40 * 60 * 1000,
    threads=2,
    fps=30,
    image_s=3.0,
    text_s=3.0,
    max_text_chars=4000,
)
FORMAT_ALLOWLIST = {'mov,mp4,m4a,3gp,3g2,mj2', 'mp3', 'wav', 'aac', 'ogg', 'oga', 'matroska,webm', 'webm', 'png_pipe', 'jpeg_pipe', 'webp_pipe', 'image2'}
VIDEO_CODECS = {'h264', 'hevc', 'vp9', 'av1', 'mpeg4', 'png', 'mjpeg', 'webp'}
AUDIO_CODECS = {'aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_s24le', 'pcm_f32le', 'pcm_u8', 'pcm_s16be'}
MOV = 'mov,mp4,m4a,3gp,3g2,mj2'
SAFE_ENV = {'PATH': '/usr/local/bin:/usr/bin:/bin', 'HOME': '/tmp', 'LC_ALL': 'C.UTF-8', 'FONTCONFIG_PATH': '/etc/fonts'}
TMP = os.environ.get('ADSURF_JOB_TMP', '/tmp')  # test hook only; container /tmp is fixed tmpfs


class JobError(Exception):
    pass


def fail(msg):
    print(f'compose-job: {msg}'[:280], file=sys.stderr)
    sys.exit(1)


def run(cmd, timeout_s, capture=True):
    """No shell, sanitized env, own process group killed on timeout."""
    p = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE if capture else subprocess.DEVNULL, stderr=subprocess.PIPE, env=SAFE_ENV, cwd=TMP, start_new_session=True)
    try:
        out, err = p.communicate(timeout=timeout_s)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except OSError:
            p.kill()
        p.communicate()
        raise JobError(f'{os.path.basename(cmd[0])} timed out after {int(timeout_s * 1000)}ms')
    if p.returncode != 0:
        raise JobError(f'{os.path.basename(cmd[0])} exited {p.returncode}: {err.decode("utf-8", "replace")[-300:]}')
    return out.decode('utf-8', 'replace') if capture else ''


def bounded(v, lo, hi):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and lo <= v <= hi


# ----------------------------------------------------------- probe (compose.ts)
def sniff_magic(path, kind):
    with open(path, 'rb') as fh:
        head = fh.read(12)
    n = len(head)
    is_ = lambda sig: head[: len(sig)] == bytes(sig)
    ascii_ = lambda a, b: head[a : min(b, n)].decode('ascii', 'replace')
    ftyp = n >= 8 and ascii_(4, 8) == 'ftyp'
    riff = lambda tag: n >= 12 and ascii_(0, 4) == 'RIFF' and ascii_(8, 12) == tag
    mkv = is_([0x1A, 0x45, 0xDF, 0xA3])
    demuxer = (
        (ftyp and MOV)
        or (mkv and 'matroska,webm')
        or (kind == 'image' and is_([0x89, 0x50, 0x4E, 0x47]) and 'png_pipe')
        or (kind == 'image' and is_([0xFF, 0xD8, 0xFF]) and 'jpeg_pipe')
        or (kind == 'image' and riff('WEBP') and 'webp_pipe')
        or (kind == 'audio' and (ascii_(0, 3) == 'ID3' or is_([0xFF, 0xFB]) or is_([0xFF, 0xF3]) or is_([0xFF, 0xF2])) and 'mp3')
        or (kind == 'audio' and is_([0xFF, 0xF1]) and 'aac')
        or (kind == 'audio' and riff('WAVE') and 'wav')
        or (kind == 'audio' and ascii_(0, 4) == 'OggS' and 'ogg')
        or (kind == 'audio' and ascii_(0, 4) == 'fLaC' and 'flac')
        or None
    )
    kind_ok = (ftyp or mkv) if kind == 'video' else bool(demuxer)
    if not demuxer or not kind_ok:
        raise JobError(f'input magic does not match a safe {kind} container')
    return demuxer


def probe_input(path, kind):
    demuxer = sniff_magic(path, kind)
    cmd = ['ffprobe', '-v', 'error', '-protocol_whitelist', 'file']
    if demuxer == MOV:
        cmd += ['-enable_drefs', '0', '-use_absolute_path', '0']
    cmd += ['-f', demuxer, '-print_format', 'json', '-show_format', '-show_streams', path]
    meta = json.loads(run(cmd, 30))
    fmt = str((meta.get('format') or {}).get('format_name', ''))
    if fmt not in FORMAT_ALLOWLIST:
        raise JobError(f'container not allowed: {fmt}')
    streams = meta.get('streams') if isinstance(meta.get('streams'), list) else []
    v = next((s for s in streams if s.get('codec_type') == 'video'), None)
    a = next((s for s in streams if s.get('codec_type') == 'audio'), None)
    if v and str(v.get('codec_name')) not in VIDEO_CODECS:
        raise JobError(f'video codec not allowed: {v.get("codec_name")}')
    if a and str(a.get('codec_name')) not in AUDIO_CODECS:
        raise JobError(f'audio codec not allowed: {a.get("codec_name")}')
    if kind == 'audio' and not a:
        raise JobError('audio input has no audio stream')
    if kind in ('video', 'image') and not v:
        raise JobError('visual input has no video stream')
    w = h = None
    if v:
        w, h = v.get('width'), v.get('height')
        if not (isinstance(w, int) and isinstance(h, int) and 2 <= w <= 8192 and 2 <= h <= 8192):
            raise JobError(f'invalid frame size: {w}x{h}')
    if kind == 'image':
        return dict(duration=LIMITS['image_s'], hasAudio=False, demuxer=demuxer)
    try:
        dur = float((meta.get('format') or {}).get('duration'))
    except (TypeError, ValueError):
        dur = float('nan')
    if not bounded(dur, 0.1, LIMITS['max_clip_seconds']):
        raise JobError(f'invalid or excessive input duration: {(meta.get("format") or {}).get("duration")}')
    return dict(duration=dur, hasAudio=bool(a), demuxer=demuxer)


# ---------------------------------------------------------- manifest + plan
def load_manifest(path):
    if os.path.islink(path) or not os.path.isfile(path) or os.path.getsize(path) > 1024 * 1024:
        raise JobError('manifest is not a bounded regular file')
    with open(path, 'rb') as fh:
        m = json.loads(fh.read())
    allowed = {'version', 'jobUuid', 'leaseUuid', 'width', 'height', 'audioMode', 'outputSeconds', 'clips'}
    if not isinstance(m, dict) or set(m) - allowed or m.get('version') != 1:
        raise JobError('unsupported manifest')
    for k in ('jobUuid', 'leaseUuid'):
        if not isinstance(m.get(k), str) or str(uuid.UUID(m[k])) != m[k]:
            raise JobError(f'manifest {k} invalid')
    w, h = m.get('width'), m.get('height')
    if not (isinstance(w, int) and isinstance(h, int) and 2 <= w <= 8192 and 2 <= h <= 8192):
        raise JobError('manifest dimensions invalid')
    if m.get('audioMode', 'simultaneous') not in ('simultaneous', 'sequential'):
        raise JobError('manifest audioMode invalid')
    if 'outputSeconds' in m and not bounded(m['outputSeconds'], 0.1, LIMITS['max_output_seconds']):
        raise JobError('manifest outputSeconds invalid')
    clips = m.get('clips')
    if not isinstance(clips, list) or not 1 <= len(clips) <= LIMITS['max_inputs']:
        raise JobError('manifest clips invalid')
    slots = []
    for c in clips:
        if not isinstance(c, dict):
            raise JobError('clip invalid')
        if c.get('kind') == 'text':
            if set(c) - {'kind', 'text'} or not isinstance(c.get('text'), str) or len(c['text']) > LIMITS['max_text_chars']:
                raise JobError('text clip invalid')
        elif c.get('kind') in ('video', 'image', 'audio'):
            if set(c) - {'kind', 'slot', 'volume', 'muted'}:
                raise JobError('media clip invalid')
            if not (isinstance(c.get('slot'), int) and not isinstance(c['slot'], bool) and 0 <= c['slot'] < LIMITS['max_inputs']):
                raise JobError('slot invalid')
            if not bounded(c.get('volume', 1), 0, 1):
                raise JobError('volume invalid')
            slots.append(c['slot'])
        else:
            raise JobError('clip kind invalid')
    if len(set(slots)) != len(slots):
        raise JobError('duplicate slot')
    return m


def build_plan(m, input_dir):
    clips, total_bytes = [], 0
    for c in m['clips']:
        e = dict(kind=c['kind'], volume=float(c.get('volume', 1)), muted=c.get('muted') is True)
        if c['kind'] == 'text':
            e.update(text=c['text'], duration=LIMITS['text_s'], hasAudio=False)
        else:
            p = os.path.join(input_dir, f'in{c["slot"]:02d}')
            if os.path.islink(p) or not os.path.isfile(p):
                raise JobError('input missing or not a regular file')
            total_bytes += os.path.getsize(p)
            if total_bytes > LIMITS['max_input_bytes']:
                raise JobError('compose inputs exceed byte cap')
            e.update(path=p, **probe_input(p, c['kind']))
        clips.append(e)
    # API/worker v1: visual output only (execution.ts refuses audio-only).
    if not any(c['kind'] != 'audio' for c in clips):
        raise JobError('audio-only composition is not supported by worker v1')
    return clips


def output_seconds(clips, audio_mode):
    vis = sum(c['duration'] for c in clips if c['kind'] != 'audio')
    if vis > 0:
        return vis
    au = [c['duration'] for c in clips if c['kind'] == 'audio']
    return (sum(au) if audio_mode == 'sequential' else max(au)) if au else 0


def wall_ms(sec):
    return min(max(LIMITS['min_wall_ms'], sec * LIMITS['wall_per_output_s_ms'] + 120_000), LIMITS['max_wall_ms'])


def build_ffmpeg_args(clips, W, H, audio_mode, out_path, text_files):
    """Line-for-line port of compose.ts buildFfmpegArgs (visual branch only)."""
    visual = [c for c in clips if c['kind'] in ('video', 'image', 'text')]
    audio = [c for c in clips if c['kind'] == 'audio']
    fps = LIMITS['fps']
    args = ['-hide_banner', '-nostats', '-loglevel', 'error', '-y', '-threads', str(LIMITS['threads'])]
    idx_of, idx = {}, 0
    for i, c in enumerate(clips):
        if c['kind'] == 'text':
            continue
        if c['kind'] == 'image':
            args += ['-loop', '1', '-t', str(int(c['duration']))]  # fixed 3s cards (JS String(3) == "3")
        args += ['-protocol_whitelist', 'file']
        if c['demuxer'] == MOV:
            args += ['-enable_drefs', '0', '-use_absolute_path', '0']
        args += ['-f', c['demuxer'], '-i', c['path']]
        idx_of[i] = idx
        idx += 1
    chains, v_labels, a_labels = [], [], []
    for i, c in enumerate(clips):
        if c['kind'] not in ('video', 'image', 'text'):
            continue
        n = len(v_labels)
        d = f'{c["duration"]:.3f}'
        if c['kind'] == 'text':
            chains.append(
                f'color=c=0x111827:s={W}x{H}:r={fps}:d={d},'
                f"drawtext=fontfile='{FONT_PATH}':textfile='{text_files[i]}':fontcolor=white:fontsize={round(H / 12)}:"
                f'x=(w-text_w)/2:y=(h-text_h)/2:borderw=2:bordercolor=black:expansion=none,format=yuv420p,setsar=1[v{n}]'
            )
        else:
            chains.append(
                f'[{idx_of[i]}:v]scale={W}:{H}:force_original_aspect_ratio=decrease,pad={W}:{H}:(ow-iw)/2:(oh-ih)/2,fps={fps},setsar=1,format=yuv420p,trim=duration={d},setpts=PTS-STARTPTS[v{n}]'
            )
        v_labels.append(f'[v{n}]')
        if c['kind'] == 'video' and c['hasAudio']:
            vol = 0 if c['muted'] else max(0.0, min(1.0, c['volume']))
            chains.append(f'[{idx_of[i]}:a]aresample=48000,aformat=channel_layouts=stereo,volume={vol:.3f},atrim=duration={d},asetpts=PTS-STARTPTS[av{n}]')
        else:
            chains.append(f'anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration={d}[av{n}]')
        a_labels.append(f'[av{n}]')
    a_seq = []
    for j, (i, c) in enumerate([(i, c) for i, c in enumerate(clips) if c['kind'] == 'audio']):
        vol = 0 if c['muted'] else max(0.0, min(1.0, c['volume']))
        chains.append(f'[{idx_of[i]}:a]aresample=48000,aformat=channel_layouts=stereo,volume={vol:.3f}[u{j}]')
        a_seq.append(f'[u{j}]')
    total_visual = sum(c['duration'] for c in visual)
    t_cap = min(math.ceil(total_visual) + 1, LIMITS['max_output_seconds'])
    under = None
    if a_seq:
        if audio_mode == 'sequential':
            chains.append(f'{"".join(a_seq)}concat=n={len(a_seq)}:v=0:a=1[useq]')
            under = '[useq]'
        elif len(a_seq) == 1:
            under = a_seq[0]
        else:
            chains.append(f'{"".join(a_seq)}amix=inputs={len(a_seq)}:duration=longest:dropout_transition=0[umix]')
            under = '[umix]'
    chains.append(f'{"".join(v_labels)}concat=n={len(v_labels)}:v=1:a=0[vout]')
    chains.append(f'{"".join(a_labels)}concat=n={len(a_labels)}:v=0:a=1[vaudio]')
    if under:
        chains.append(f'[vaudio]{under}amix=inputs=2:duration=first:dropout_transition=0,atrim=duration={total_visual:.3f}[aout]')
    else:
        chains.append(f'[vaudio]atrim=duration={total_visual:.3f}[aout]')
    args += [
        '-filter_complex',
        ';'.join(chains),
        '-map',
        '[vout]',
        '-map',
        '[aout]',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-c:a',
        'aac',
        '-b:a',
        '160k',
        '-t',
        str(t_cap),
        '-movflags',
        '+faststart',
        out_path,
    ]
    return args


def render(manifest_path, out_path):
    manifest_path, out_path = os.path.abspath(manifest_path), os.path.abspath(out_path)
    input_dir = os.path.dirname(manifest_path)
    if os.path.basename(out_path) != 'result.mp4':
        raise JobError('output must be result.mp4')
    m = load_manifest(manifest_path)
    audio_mode = m.get('audioMode', 'simultaneous')
    clips = build_plan(m, input_dir)
    sec = output_seconds(clips, audio_mode)
    if 'outputSeconds' in m:  # API-computed contract; inconsistency is a hard failure, never a guess
        tol = max(0.5, 0.02 * m['outputSeconds'])
        if abs(sec - m['outputSeconds']) > tol:
            raise JobError(f'outputSeconds {m["outputSeconds"]} inconsistent with probed {sec:.3f}')
    if sec > LIMITS['max_output_seconds']:
        raise JobError('output too long')
    if sec * LIMITS['wall_per_output_s_ms'] + 120_000 > LIMITS['max_wall_ms']:
        raise JobError('composition too long for the server time budget')
    W, H = m['width'], m['height']  # as compose.ts: no normalization (parity)
    if W % 2 or H % 2:  # libx264/yuv420p fails on odd sizes in compose.ts too; fail early and honestly
        raise JobError(f'odd output dimensions {W}x{H} are not encodable (yuv420p)')
    if not os.path.isfile(FONT_PATH) and any(c['kind'] == 'text' for c in clips):
        raise JobError('title cards need the baked-in CJK font')
    text_files = {}
    for i, c in enumerate(clips):
        if c['kind'] == 'text':
            tf = os.path.join(TMP, f'txt-{uuid.uuid4()}.txt')
            with open(tf, 'w', encoding='utf-8') as fh:
                fh.write(c['text'])
            text_files[i] = tf
    args = build_ffmpeg_args(clips, W, H, audio_mode, out_path, text_files)
    run(['ffmpeg', *args], wall_ms(sec) / 1000, capture=False)
    size = os.path.getsize(out_path)
    if not 0 < size <= LIMITS['max_output_bytes']:
        raise JobError('compose produced an empty or oversized file')


def probe_output(path):
    """Trusted output check (supervisor probe container; /out is read-only)."""
    path = os.path.abspath(path)
    if os.path.islink(path) or not os.path.isfile(path):
        raise JobError('output is not a regular file')
    if not 0 < os.path.getsize(path) <= LIMITS['max_output_bytes']:
        raise JobError('output size out of bounds')
    with open(path, 'rb') as fh:
        head = fh.read(12)
    if head[4:8] != b'ftyp':
        raise JobError('output is not an mp4')
    meta = json.loads(
        run(['ffprobe', '-v', 'error', '-protocol_whitelist', 'file', '-enable_drefs', '0', '-use_absolute_path', '0', '-f', MOV, '-print_format', 'json', '-show_format', '-show_streams', path], 30)
    )
    if str(meta.get('format', {}).get('format_name')) != MOV:
        raise JobError('output container not allowed')
    streams = meta.get('streams', [])
    v = [s for s in streams if s.get('codec_type') == 'video']
    a = [s for s in streams if s.get('codec_type') == 'audio']
    if len(v) != 1 or v[0].get('codec_name') != 'h264' or len(a) > 1 or any(s.get('codec_name') != 'aac' for s in a) or len(streams) != len(v) + len(a):
        raise JobError('output streams not allowed')
    if not (isinstance(v[0].get('width'), int) and 2 <= v[0]['width'] <= 8192 and isinstance(v[0].get('height'), int) and 2 <= v[0]['height'] <= 8192):
        raise JobError('output frame size invalid')
    try:
        dur = float(meta['format']['duration'])
    except (KeyError, TypeError, ValueError):
        dur = float('nan')
    if not bounded(dur, 0.1, LIMITS['max_output_seconds'] + 2):
        raise JobError('output duration invalid')


def _read_exact(stream, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = stream.read(min(1 << 20, n - len(buf)))
        if not chunk:
            raise JobError('stage stream ended early')
        buf += chunk
    return bytes(buf)


def stage(dest):
    """Loader: write manifest.json + in00..in31 from a framed stdin stream.
    Exact declared byte counts, O_EXCL|O_NOFOLLOW, no trailing data."""
    dest = os.path.abspath(dest)
    if not os.path.isdir(dest) or os.listdir(dest):
        raise JobError('stage target must be an existing empty directory')
    src = sys.stdin.buffer
    hlen = int.from_bytes(_read_exact(src, 4), 'big')
    if not 2 <= hlen <= 1024 * 1024:
        raise JobError('stage header size invalid')
    head = json.loads(_read_exact(src, hlen))
    if not isinstance(head, dict) or set(head) != {'manifest', 'inputs'} or not isinstance(head['inputs'], list):
        raise JobError('stage header invalid')
    if len(head['inputs']) > LIMITS['max_inputs']:
        raise JobError('too many inputs')
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
    mdata = json.dumps(head['manifest']).encode()
    with os.fdopen(os.open(os.path.join(dest, 'manifest.json'), flags, 0o644), 'wb') as fh:
        fh.write(mdata)
    total, seen = 0, set()
    for i in head['inputs']:
        if not isinstance(i, dict) or set(i) != {'slot', 'bytes'}:
            raise JobError('stage input entry invalid')
        slot, n = i['slot'], i['bytes']
        if not (isinstance(slot, int) and not isinstance(slot, bool) and 0 <= slot < LIMITS['max_inputs']) or slot in seen:
            raise JobError('stage slot invalid')
        if not (isinstance(n, int) and not isinstance(n, bool) and 1 <= n <= 512 * 1024**2):
            raise JobError('stage byte count invalid')
        seen.add(slot)
        total += n
        if total > LIMITS['max_input_bytes']:
            raise JobError('stage aggregate over cap')
        left = n
        with os.fdopen(os.open(os.path.join(dest, f'in{slot:02d}'), flags, 0o644), 'wb') as fh:
            while left:
                chunk = src.read(min(1 << 20, left))
                if not chunk:
                    raise JobError('stage stream ended early')
                fh.write(chunk)
                left -= len(chunk)
            fh.flush()
            os.fsync(fh.fileno())
    if src.read(1):
        raise JobError('stage stream has trailing data')
    # manifest must pass the render-time validation before the renderer ever starts
    m = load_manifest(os.path.join(dest, 'manifest.json'))
    need = {c['slot'] for c in m['clips'] if c['kind'] != 'text'}
    if need != seen:
        raise JobError('staged inputs do not match manifest slots')


def emit(path):
    """Stream the finished result to stdout: u64be size | bytes | sha256(bytes).
    The supervisor re-derives size/hash from what it received (transport check)."""
    import hashlib

    path = os.path.abspath(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    st = os.fstat(fd)
    import stat as _st

    if not _st.S_ISREG(st.st_mode) or st.st_nlink != 1 or not 0 < st.st_size <= LIMITS['max_output_bytes']:
        raise JobError('output is not a bounded regular file')
    out = sys.stdout.buffer
    out.write(st.st_size.to_bytes(8, 'big'))
    h, left = hashlib.sha256(), st.st_size
    with os.fdopen(fd, 'rb') as fh:
        while left:
            chunk = fh.read(min(1 << 20, left))
            if not chunk:
                raise JobError('output shrank while streaming')
            h.update(chunk)
            out.write(chunk)
            left -= len(chunk)
    out.write(h.digest())
    out.flush()


def capacity():
    """UNPROVEN as daemon truth: reports what THIS container sees (rootfs statvfs,
    /proc/meminfo). Whether that equals the Docker daemon's data-root free space and
    available RAM must be proven on each real host before the supervisor relies on it."""
    sv = os.statvfs('/')
    mem = {}
    with open('/proc/meminfo', 'r', encoding='utf-8') as fh:
        for line in fh:
            k, _, v = line.partition(':')
            if k == 'MemAvailable':
                mem = int(v.split()[0]) * 1024
    if not isinstance(mem, int):
        raise JobError('MemAvailable unreadable')
    sys.stdout.write(json.dumps({'diskFreeBytes': sv.f_bavail * sv.f_frsize, 'memAvailableBytes': mem}))


def keep(seconds_s):
    """Holds the Docker-managed tmpfs /out volume MOUNTED for the whole job. A
    local tmpfs volume is unmounted (contents lost) when its last container
    stops, so the supervisor starts this keeper before the renderer and reaps
    it LAST, after probe and emit. It only proves /out is tmpfs, then sleeps; it
    never reads or writes the volume. Exits at its deadline or on SIGTERM."""
    seconds = int(seconds_s)
    if not 1 <= seconds <= 7200:
        raise JobError('keeper duration out of bounds')
    fstype = None
    with open('/proc/self/mountinfo', 'r', encoding='utf-8') as fh:
        for line in fh:
            left, _, right = line.partition(' - ')
            f = left.split()
            if len(f) > 4 and f[4] == '/out':
                fstype = right.split()[0]
    if fstype != 'tmpfs':
        raise JobError('/out is not a tmpfs mount')
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        time.sleep(min(1.0, max(0.0, end - time.monotonic())))


def main(argv):
    try:
        if len(argv) == 3 and argv[1] == '--stage':
            stage(argv[2])
        elif len(argv) == 3 and argv[1] == '--emit':
            emit(argv[2])
        elif len(argv) == 2 and argv[1] == '--capacity':
            capacity()
        elif len(argv) == 3 and argv[1] == '--keep':
            keep(argv[2])
        elif len(argv) == 3 and argv[1] == '--probe':
            probe_output(argv[2])
        elif len(argv) == 3 and not argv[1].startswith('-'):
            render(argv[1], argv[2])
        else:
            fail('usage: adsurf-compose-job MANIFEST OUT | --probe OUT')
    except JobError as e:
        fail(str(e))
    except Exception as e:  # never leak a traceback with paths
        fail(f'{type(e).__name__}: {str(e)[:150]}')


if __name__ == '__main__':
    main(sys.argv)
