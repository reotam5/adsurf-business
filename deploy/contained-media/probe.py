#!/usr/bin/env python3
"""Host-owned contained media probe BROKER SOURCE CANDIDATE. Never auto-installed.
Single request, global flock, durable active marker BEFORE Docker create. Unknown
container identity/reap keeps marker and closes admission until operator review.
Media/API cannot choose image, path, argv, limits or host config. No host codec.
"""

import argparse, hashlib, json, os, re, select, socket, stat, struct, subprocess, time, uuid, fcntl


class ContentRejected(Exception):
    pass


class DockerUncertain(Exception):
    pass


class DockerFailed(Exception):
    pass


MAX = 512 * 1024 * 1024
HEADER = 4096
CLEAN = {'PATH': '/usr/bin:/bin', 'LANG': 'C'}


def cmd(args, timeout=5):
    # docker CLI output is bounded on disk by fsize via no log capture? Popen
    # pipes are drained with explicit cap, avoiding unbounded communicate().
    import selectors, signal

    p = subprocess.Popen(['docker'] + args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=CLEAN, start_new_session=True)
    sel = selectors.DefaultSelector()
    sel.register(p.stdout, 1)
    sel.register(p.stderr, 1)
    out = bytearray()
    err = bytearray()
    deadline = time.monotonic() + timeout
    try:
        while sel.get_map():
            if time.monotonic() > deadline:
                raise DockerUncertain('docker command unknown')
            for key, _ in sel.select(0.05):
                b = os.read(key.fileobj.fileno(), 4096)
                if not b:
                    sel.unregister(key.fileobj)
                    continue
                (out if key.fileobj is p.stdout else err).extend(b)
                if len(out) + len(err) > 65536:
                    raise DockerUncertain('docker response cap')
        if p.wait(timeout=1):
            # The daemon's own reason (missing pinned image, unreachable socket)
            # is the only thing that explains a failed probe run; without it the
            # broker reports a bare failure that reads like a transient blip.
            raise DockerFailed('docker command failed: ' + err.decode('utf-8', 'replace')[:400].strip())
        return out.decode().strip()
    finally:
        sel.close()
        if p.poll() is None:
            os.killpg(p.pid, signal.SIGKILL)
            p.wait()
        p.stdout.close()
        p.stderr.close()


def exact(c, n):
    result = bytearray()
    while len(result) < n:
        b = c.recv(min(65536, n - len(result)))
        if not b:
            raise RuntimeError('torn request')
        result.extend(b)
    return bytes(result)


def send(c, m):
    data = json.dumps(m, allow_nan=False).encode()
    if len(data) > HEADER:
        raise RuntimeError('report cap')
    c.sendall(struct.pack('!I', len(data)) + data)


CONVERT_TARGETS = {'image-jpeg': 'image', 'image-png': 'image', 'video-mp4': 'video', 'audio-aac': 'audio'}
# Optional probe descriptor format hint. 'svg' routes SVG bytes onto the
# explicit contained admission route; the document formats do the same for
# the contained document identity/count child (worker refuses document bytes
# without a hint and refuses a hint whose bytes are not that family).
PROBE_FORMATS = {'svg', 'pdf', 'docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt', 'key', 'pages', 'numbers', 'txt', 'md'}
# Hint kind cross-validation: a hint is only meaningful on the kind it routes
# (svg->image contained admission; document formats->document identity child).
# video, audio and midi take no hint: their bytes are verified in-worker.
HINT_KINDS = {'image': {'svg'}, 'document': {'pdf', 'docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt', 'key', 'pages', 'numbers', 'txt', 'md'}}


def descriptor(m):
    if not isinstance(m, dict) or 'op' not in m:
        raise ValueError('shape')
    if m['op'] == 'probe':
        if set(m) != {'op', 'version', 'requestId', 'kind', 'byteLength', 'sha256'} and set(m) != {'op', 'version', 'requestId', 'kind', 'byteLength', 'sha256', 'format'}:
            raise ValueError('shape')
        if 'format' in m:
            if m['format'] not in PROBE_FORMATS:
                raise ValueError('format')
            if m['format'] not in HINT_KINDS.get(m['kind'], ()):
                raise ValueError('format-kind')
    elif m['op'] == 'convert':
        if set(m) != {'op', 'version', 'requestId', 'kind', 'target', 'byteLength', 'sha256'}:
            raise ValueError('shape')
        if m['target'] not in CONVERT_TARGETS or CONVERT_TARGETS[m['target']] != m['kind']:
            raise ValueError('target')
    else:
        raise ValueError('shape')
    if m['version'] != 1 or str(uuid.UUID(m['requestId'])) != m['requestId']:
        raise ValueError('identity')
    if m['kind'] not in ('image', 'video', 'audio', 'document', 'midi') or type(m['byteLength']) is not int or not 1 <= m['byteLength'] <= MAX:
        raise ValueError('bounds')
    if not isinstance(m['sha256'], str) or not re.fullmatch('[a-f0-9]{64}', m['sha256']):
        raise ValueError('digest')
    return m


def sandbox(image, name, directory, kind, target=None, fmt=None):
    if target is None:
        env = ['--env', 'MEDIA_KIND=' + kind]
        if fmt is not None:
            env += ['--env', 'MEDIA_FORMAT=' + fmt]
        return (
            [
                'create',
                '--name',
                name,
                '--label',
                'store.adsurf.media-probe=v1',
                '--pull',
                'never',
                '--network',
                'none',
                '--read-only',
                '--user',
                '65532:65532',
                '--cap-drop',
                'ALL',
                '--security-opt',
                'no-new-privileges=true',
                '--ipc',
                'private',
                '--cgroupns',
                'private',
                '--pids-limit',
                '32',
                '--memory',
                '256m',
                '--memory-swap',
                '256m',
                '--cpus',
                '1',
                '--ulimit',
                'nofile=128:128',
                '--ulimit',
                'core=0:0',
                '--ulimit',
                'fsize=65536:65536',
                '--restart',
                'no',
                '--stop-timeout',
                '2',
                '--init',
                '--no-healthcheck',
                '--log-driver',
                'json-file',
                '--log-opt',
                'max-size=64k',
                '--log-opt',
                'max-file=1',
                '--tmpfs',
                '/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777',
                '--mount',
                'type=bind,src=' + directory + ',dst=/input,readonly,bind-propagation=rprivate,bind-recursive=disabled',
            ]
            + env
            + ['--entrypoint', 'python3', image, '/usr/local/bin/adsurf-media-probe']
        )
    # Convert op: same isolation, plus a broker-owned writable /output for the
    # derivative and headroom for real transcodes. Still no network, no caps,
    # read-only rootfs, non-root, immutable pinned image.
    return [
        'create',
        '--name',
        name,
        '--label',
        'store.adsurf.media-probe=v1',
        '--pull',
        'never',
        '--network',
        'none',
        '--read-only',
        '--user',
        '65532:65532',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges=true',
        '--ipc',
        'private',
        '--cgroupns',
        'private',
        '--pids-limit',
        '64',
        '--memory',
        '2g',
        '--memory-swap',
        '2g',
        '--cpus',
        '4',
        '--ulimit',
        'nofile=128:128',
        '--ulimit',
        'core=0:0',
        '--ulimit',
        'fsize=268435456:268435456',
        '--restart',
        'no',
        '--stop-timeout',
        '2',
        '--init',
        '--no-healthcheck',
        '--log-driver',
        'json-file',
        '--log-opt',
        'max-size=64k',
        '--log-opt',
        'max-file=1',
        '--tmpfs',
        '/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777',
        '--mount',
        'type=bind,src=' + directory + ',dst=/input,readonly,bind-propagation=rprivate,bind-recursive=disabled',
        '--mount',
        'type=bind,src=' + directory + '/out,dst=/output,bind-propagation=rprivate,bind-recursive=disabled',
        '--env',
        'MEDIA_KIND=' + kind,
        '--env',
        'CONVERT_TARGET=' + target,
        '--entrypoint',
        'python3',
        image,
        '/usr/local/bin/adsurf-media-convert',
    ]


def durable(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(data, f)
        f.flush()
        os.fsync(f.fileno())
    fd = os.open(os.path.dirname(path), os.O_DIRECTORY)
    os.fsync(fd)
    os.close(fd)


def handle(c, root, image, uid):
    peer = struct.unpack('3i', c.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1]
    if peer != uid:
        raise ValueError('peer')
    marker = root + '/active.json'
    if os.path.lexists(marker):
        send(c, {'error': 'probe_recovering'})
        return
    c.settimeout(10)
    n = struct.unpack('!I', exact(c, 4))[0]
    if not 1 <= n <= HEADER:
        raise ValueError('header')
    m = descriptor(json.loads(exact(c, n)))
    if os.statvfs(root).f_bavail * os.statvfs(root).f_frsize < MAX + 1024**3:
        send(c, {'error': 'probe_disk_reserve'})
        return
    # Host-generated UUID directory, no caller paths even for valid requestId.
    ident = str(uuid.uuid4())
    directory = root + '/' + ident
    os.mkdir(directory, 0o755)
    os.chmod(directory, 0o755)
    path = directory + '/blob'
    created = False
    uncertain = False
    name = 'adsurf-media-probe-' + ident
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        h = hashlib.sha256()
        remaining = m['byteLength']
        deadline = time.monotonic() + 30
        with os.fdopen(fd, 'wb') as f:
            while remaining:
                if time.monotonic() > deadline:
                    raise RuntimeError('input deadline')
                b = c.recv(min(65536, remaining))
                if not b:
                    raise RuntimeError('torn bytes')
                f.write(b)
                h.update(b)
                remaining -= len(b)
            f.flush()
            os.fsync(f.fileno())
        if h.hexdigest() != m['sha256']:
            raise ValueError('hash mismatch')
        os.chown(path, 65532, 65532)
        os.chmod(path, 0o400)
        target = m.get('target') if m['op'] == 'convert' else None
        fmt = m.get('format') if m['op'] == 'probe' else None
        if target:
            outdir = directory + '/out'
            os.mkdir(outdir, 0o755)
            os.chown(outdir, 65532, 65532)
            os.chmod(outdir, 0o755)
        durable(marker, {'name': name, 'image': image, 'directory': directory})
        created = True  # uncertain create is OWNED and must be recovered, not forgotten
        cid = cmd(sandbox(image, name, directory, m['kind'], target, fmt))
        if not re.fullmatch('[a-f0-9]{64}', cid):
            raise RuntimeError('unknown container identity')
        # Verify actual immutable identity and isolation before start.
        info = json.loads(cmd(['inspect', cid]))[0]
        if info['Id'] != cid or info['Image'] != image or info['Config'].get('Labels', {}).get('store.adsurf.media-probe') != 'v1':
            raise RuntimeError('identity mismatch')
        host = info.get('HostConfig', {})
        want_mem = (2 * 1024 * 1024 * 1024) if target else (256 * 1024 * 1024)
        want_pids = 64 if target else 32
        if (
            host.get('NetworkMode') != 'none'
            or host.get('ReadonlyRootfs') is not True
            or host.get('Privileged')
            or host.get('Memory') != want_mem
            or host.get('MemorySwap') != want_mem
            or host.get('PidsLimit') != want_pids
        ):
            raise RuntimeError('sandbox inspect mismatch')
        if info.get('Config', {}).get('User') != '65532:65532' or 'ALL' not in host.get('CapDrop', []) or 'no-new-privileges=true' not in host.get('SecurityOpt', []):
            raise RuntimeError('sandbox identity mismatch')
        mounts = info.get('Mounts', [])
        inputs = [x for x in mounts if x.get('Destination') == '/input']
        if len(inputs) != 1 or inputs[0].get('RW') is not False or inputs[0].get('Source') != directory:
            raise RuntimeError('input mount mismatch')
        if target:
            outputs = [x for x in mounts if x.get('Destination') == '/output']
            if len(outputs) != 1 or outputs[0].get('RW') is not True or outputs[0].get('Source') != directory + '/out':
                raise RuntimeError('output mount mismatch')
        cmd(['start', cid])
        deadline = time.monotonic() + (900 if target == 'video-mp4' else 180 if target else 30)
        while True:
            if time.monotonic() > deadline:
                raise RuntimeError('probe deadline')
            if select.select([c], [], [], 0)[0]:
                # Client never sends bytes after declared payload. EOF = abort;
                # extra bytes = protocol violation. Both stop worker.
                c.recv(1)
                raise RuntimeError('client cancelled or extra data')
            state = json.loads(cmd(['inspect', cid]))[0]['State']
            if not state['Running']:
                if state.get('ExitCode') == 2:
                    raise ContentRejected('worker content rejection')
                if state.get('ExitCode') != 0:
                    raise RuntimeError('worker infrastructure failure')
                break
            time.sleep(0.05)
        report = json.loads(cmd(['logs', cid]))
        output = None
        if target:
            # Convert reply: the report claims the OUTPUT identity. Verify it
            # against the actual derivative bytes before returning anything.
            expect = {'image-jpeg': 'image/jpeg', 'image-png': 'image/png', 'video-mp4': 'video/mp4', 'audio-aac': 'audio/aac'}[target]
            if report.get('status') != 'converted' or report.get('target') != target or report.get('kind') != m['kind'] or report.get('contentType') != expect:
                raise RuntimeError('report mismatch')
            if not isinstance(report.get('sha256'), str) or not re.fullmatch('[a-f0-9]{64}', report['sha256']):
                raise RuntimeError('report mismatch')
            if type(report.get('byteLength')) is not int or not 1 <= report['byteLength'] <= 268435456:
                raise RuntimeError('report mismatch')
            outpath = directory + '/out/data'
            st = os.lstat(outpath)
            if not stat.S_ISREG(st.st_mode) or st.st_size != report['byteLength']:
                raise RuntimeError('output mismatch')
            oh = hashlib.sha256()
            with open(outpath, 'rb') as f:
                while True:
                    b = f.read(1024 * 1024)
                    if not b:
                        break
                    oh.update(b)
            if oh.hexdigest() != report['sha256']:
                raise RuntimeError('output mismatch')
            with open(outpath, 'rb') as f:
                output = f.read()
            report = {'version': 1, 'status': 'converted', 'target': target, 'kind': m['kind'], 'contentType': expect, 'sha256': report['sha256'], 'byteLength': report['byteLength']}
        elif report.get('sha256') != m['sha256'] or report.get('byteLength') != m['byteLength'] or report.get('kind') != m['kind']:
            raise RuntimeError('report mismatch')
        # Reap + verify before returning proof. Failure leaves durable marker.
        cmd(['rm', '-f', cid])
        names = cmd(['ps', '-a', '--filter', 'name=^/' + name + '$', '--format', '{{.ID}}'])
        if names:
            raise RuntimeError('reap unproven')
        os.unlink(marker)
        created = False
        send(c, report)
        if output is not None:
            c.sendall(output)
    except DockerUncertain:
        uncertain = True
        raise
    finally:
        if created and not uncertain:
            # Best-effort kill/reap; clear marker ONLY on independently proved
            # absence of exact generated name. Unknown CLI outcome stays stuck.
            try:
                # Exact name is host-generated. A clean create failure can
                # leave no container; prove absence BEFORE rm, don't treat rm
                # nonexistent as a new permanent recovery latch. Any ps error
                # or malformed output remains unknown and keeps marker.
                left = cmd(['ps', '-a', '--filter', 'name=^/' + name + '$', '--format', '{{.ID}}'])
                if left:
                    if not re.fullmatch('[a-f0-9]{12,64}', left):
                        raise RuntimeError('ambiguous name match')
                    cmd(['rm', '-f', name])
                    left = cmd(['ps', '-a', '--filter', 'name=^/' + name + '$', '--format', '{{.ID}}'])
                if not left:
                    os.unlink(marker)
                    created = False
            except Exception:
                pass
        if not created:
            try:
                os.unlink(path)
                try:
                    os.unlink(directory + '/out/data')
                except FileNotFoundError:
                    pass
                try:
                    os.rmdir(directory + '/out')
                except (FileNotFoundError, OSError):
                    pass
                os.rmdir(directory)
            except FileNotFoundError:
                pass


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--root', required=True)
    p.add_argument('--socket', required=True)
    p.add_argument('--peer-uid', required=True, type=int)
    p.add_argument('--image', required=True)
    a = p.parse_args()
    if os.geteuid() != 0 or not re.fullmatch('sha256:[a-f0-9]{64}', a.image):
        raise SystemExit('root and immutable image required')
    # The pinned sandbox image is referenced only by digest in this argv, so no
    # container holds it and a routine `docker image prune -a` removes it. Every
    # probe then fails closed for as long as it stays missing, which the API sees
    # only as "admission unavailable". Refuse to serve at all instead.
    try:
        cmd(['image', 'inspect', a.image], timeout=30)
    except DockerFailed:
        raise SystemExit('pinned sandbox image missing: ' + a.image)
    for path in (a.root, os.path.dirname(a.socket)):
        st = os.lstat(path)
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != 0 or st.st_mode & 0o022:
            raise SystemExit('unsafe root directory')
    fd = os.open(a.root + '/broker.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    # Broker lock is exclusively held before replacing its stale socket.
    # Root-only directory and exact type/UID check forbid arbitrary path removal.
    if os.path.lexists(a.socket):
        st = os.lstat(a.socket)
        if not stat.S_ISSOCK(st.st_mode) or st.st_uid != a.peer_uid:
            raise SystemExit('unsafe stale socket')
        os.unlink(a.socket)
    # Existing active marker still fails admission closed until explicit recovery.

    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(a.socket)
    os.chown(a.socket, a.peer_uid, -1)
    os.chmod(a.socket, 0o600)
    srv.listen(1)
    while True:
        c, _ = srv.accept()
        try:
            handle(c, a.root, a.image, a.peer_uid)
        except ContentRejected:
            try:
                send(c, {'error': 'content_rejected'})
            except Exception:
                pass
        except Exception as exc:
            import traceback

            traceback.print_exc()
            print('probe handle error:', repr(exc), flush=True)
            try:
                send(c, {'error': 'probe_unavailable'})
            except Exception:
                pass
        finally:
            c.close()


if __name__ == '__main__':
    main()
