#!/usr/bin/env python3
"""Root-owned forced command. Install only after review. Never run from upload."""

import contextlib, fcntl, hashlib, json, os, pathlib, re, shutil, subprocess, sys, tarfile, tempfile, time, urllib.request, signal, threading

ROOT = pathlib.Path('/var/lib/adsurf-release-pipeline')
BASE = pathlib.Path('/opt/adsurf-releases/current2655/compose.yml')
COMMAND = re.compile(r'(validate|deploy) ([0-9a-f]{40}) ([0-9a-f]{64})')
LIMIT = 2 * 1024**3
EXPECTED_SCHEMA = {
    'studio_ved_schema_installs': ('ved-bootstrap-v24', '120bd417a04ba6e3fa7ce89f70c7cac4b613f3b41899ff199a9396e3927bbff0'),
    'studio_bil_schema_installs': ('residual-route-prep-v5', '483e9623d481effb44dcc407cb7e62b37707ffa9afa6653389371efabdf7f1fd'),
    'studio_del_schema_installs': ('account-deletion-folded-v1', 'e7975f6ad5f58e6c1e229fdf15a792388497d6a176a7c50a73b6b3a8b2efa74b'),
}


def call(args, **kwargs):
    return subprocess.check_output(args, stderr=subprocess.STDOUT, **kwargs)


RECEIVE_IDLE_SECONDS = 120
RECEIVE_TOTAL_SECONDS = 900
RECEIVE_TICK_SECONDS = 5


def receive(stream, dest, expected):
    # A broken upstream WebSocket can leave SSH stdin open forever. Bound the
    # original blocking read itself, not merely the workflow/SSH client. Periodic
    # metadata-only output keeps the response live but is not a delivery proof.
    # POSIX main-thread receiver only; refuse to steal an existing alarm owner.
    if signal.getitimer(signal.ITIMER_REAL) != (0.0, 0.0):
        raise ValueError('Existing receive alarm owner')
    previous = signal.getsignal(signal.SIGALRM)
    started = last = time.monotonic()
    h = hashlib.sha256()
    size = 0

    def tick(signum, frame):
        now = time.monotonic()
        if now - started >= RECEIVE_TOTAL_SECONDS:
            raise TimeoutError('Bundle receive total deadline')
        if now - last >= RECEIVE_IDLE_SECONDS:
            raise TimeoutError('Bundle receive idle deadline')
        os.write(2, ('RELEASE_RECEIVE_PROGRESS ' + str(size) + '\n').encode())

    signal.signal(signal.SIGALRM, tick)
    try:
        signal.setitimer(signal.ITIMER_REAL, RECEIVE_TICK_SECONDS, RECEIVE_TICK_SECONDS)
        with open(dest, 'xb') as out:
            while True:
                chunk = stream.read(1024 * 1024)
                if not chunk:
                    break
                now = time.monotonic()
                if now - started >= RECEIVE_TOTAL_SECONDS:
                    raise TimeoutError('Bundle receive total deadline')
                size += len(chunk)
                last = now
                if size > LIMIT:
                    raise ValueError('Bundle exceeds size cap')
                h.update(chunk)
                out.write(chunk)
        if h.hexdigest() != expected:
            raise ValueError('Bundle transport checksum mismatch')
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)


def unpack(archive, dest):
    with tarfile.open(archive, 'r:') as tar:
        members = tar.getmembers()
        names = [x.name for x in members]
        if sorted(names) != ['api.tar.gz', 'manifest.json', 'web.tar.gz'] or any(not x.isfile() for x in members):
            raise ValueError('Unexpected bundle members')
        if sum(x.size for x in members) > LIMIT or any(x.size > LIMIT for x in members):
            raise ValueError('Expanded bundle exceeds cap')
        for x in members:
            with tar.extractfile(x) as source, open(dest / x.name, 'xb') as target:
                shutil.copyfileobj(source, target)


def schema_check(include_del=False):
    for table, (key, value) in EXPECTED_SCHEMA.items():
        if table == 'studio_del_schema_installs' and not include_del:
            continue
        q = f"SELECT sha256 FROM {table} WHERE id='{key}'"
        actual = call(['docker', 'exec', 'adsurf-business-db-1', 'sh', '-c', 'psql -U "$POSTGRES_USER" -d adsurf_current -At -c "$1"', 'sh', q], text=True).strip()
        if actual != value:
            raise ValueError('Required production schema baseline missing')


def atomic_write(path, data):
    path = pathlib.Path(path)
    temporary = path.with_name(path.name + '.pending')
    with open(temporary, 'wb') as out:
        os.chmod(temporary, 0o600)
        out.write(data)
        out.flush()
        os.fsync(out.fileno())
    os.replace(temporary, path)
    directory = os.open(str(path.parent), os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def durable_unlink(path):
    path = pathlib.Path(path)
    path.unlink()
    directory = os.open(str(path.parent), os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def healthy():
    for _ in range(30):
        try:
            headers = {'User-Agent': 'AdSurfReleaseHealth/1.0'}
            api_request = urllib.request.Request('https://adsurf.store/api/health', headers=headers)
            web_request = urllib.request.Request('https://adsurf.store/', headers=headers)
            with urllib.request.urlopen(api_request, timeout=5) as r:
                api = json.load(r)
            with urllib.request.urlopen(web_request, timeout=5) as r:
                web = r.status == 200
            if api.get('ok') is True and web:
                return True
        except Exception:
            pass
        time.sleep(2)
    return False


def verify_oidc(token, commit, checksum):
    import jwt

    # Bind a short-lived, signed GitHub identity to this exact archive digest.
    client = jwt.PyJWKClient('https://token.actions.githubusercontent.com/.well-known/jwks')
    key = client.get_signing_key_from_jwt(token)
    claims = jwt.decode(
        token, key.key, algorithms=['RS256'], audience='adsurf-deploy:' + checksum, issuer='https://token.actions.githubusercontent.com', options={'require': ['exp', 'iat', 'nbf', 'sub']}
    )
    expected = {
        'repository': 'reotam5/adsurf-business',
        'ref': 'refs/heads/main',
        'sha': commit,
        'event_name': 'push',
        'workflow_ref': 'reotam5/adsurf-business/.github/workflows/release.yml@refs/heads/main',
        'repository_id': '1426564554',
        'repository_owner_id': '41591313',
        'environment': 'production',
        'sub': 'repo:reotam5@41591313/adsurf-business@1426564554:environment:production',
    }
    if any(claims.get(k) != v for k, v in expected.items()):
        raise ValueError('Deployment identity is not reviewed main workflow')
    if time.time() - claims['iat'] > 300:
        raise ValueError('Deployment identity too old')
    if not re.fullmatch(r'[0-9]+', claims.get('run_id', '')) or not re.fullmatch(r'[0-9]+', claims.get('run_attempt', '')):
        raise ValueError('Missing run identity')
    return claims['run_id'] + '-' + claims['run_attempt']


# Only images created by this repository's release build are cleanup candidates.
RELEASE_TAG = re.compile(r'adsurf-release-(api|web):([0-9a-f]{40})')
IMAGE_ID = re.compile(r'sha256:[0-9a-f]{64}')
SOURCE = 'https://github.com/reotam5/adsurf-business'


def docker_ids(kind):
    values = call(['docker', kind, 'ls', '--all', '--quiet', '--no-trunc'], text=True).split()
    pattern = IMAGE_ID if kind == 'image' else re.compile(r'[0-9a-f]{64}')
    if any(not pattern.fullmatch(x) for x in values):
        raise ValueError('Invalid Docker inventory')
    return sorted(set(values))


def image_info(ref):
    values = json.loads(call(['docker', 'image', 'inspect', ref]))
    if len(values) != 1 or not IMAGE_ID.fullmatch(values[0].get('Id', '')):
        raise ValueError('Invalid image inspection')
    return values[0]


def cleanup_protected():
    # Fail closed when current deployment metadata or any container cannot be read.
    current = json.loads((ROOT / 'current.json').read_text())
    if not re.fullmatch(r'[0-9a-f]{40}', current.get('commit', '')) or set(current.get('images', {})) != {'api', 'web'}:
        raise ValueError('Missing current release identity')
    protected = set()
    for value in current['images'].values():
        image_id = value.get('id', '')
        if not IMAGE_ID.fullmatch(image_id):
            raise ValueError('Invalid current release image')
        protected.add(image_id)
    # Include stopped containers, every service, and the canonical Docker identity.
    for container_id in docker_ids('container'):
        values = json.loads(call(['docker', 'container', 'inspect', container_id]))
        if len(values) != 1 or not IMAGE_ID.fullmatch(values[0].get('Image', '')):
            raise ValueError('Invalid container inspection')
        used = values[0]['Image']
        protected.add(used)
        protected.add(image_info(used)['Id'])
    # Also protect compose references even if a service currently has no container.
    import yaml

    config = yaml.safe_load(BASE.read_bytes())
    for service in config['services'].values():
        ref = service.get('image')
        if not isinstance(ref, str) or not ref:
            raise ValueError('Missing compose image reference')
        protected.add(image_info(ref)['Id'])
    return current['commit'], protected


def old_release_image(image, incoming, current, protected):
    image_id = image.get('Id', '')
    tags = image.get('RepoTags') or []
    # Multiple tags or unknown/dangling ownership are retained, never force-removed.
    if image_id in protected or len(tags) != 1:
        return False
    match = RELEASE_TAG.fullmatch(tags[0])
    labels = image.get('Config', {}).get('Labels') or {}
    return bool(match and match[2] not in {incoming, current} and labels.get('org.opencontainers.image.revision') == match[2] and labels.get('org.opencontainers.image.source') == SOURCE)


def cleanup_old_images(commit):
    current, protected = cleanup_protected()
    candidates = []
    for image_id in docker_ids('image'):
        info = image_info(image_id)
        if info['Id'] != image_id:
            raise ValueError('Image inventory identity mismatch')
        if old_release_image(info, commit, current, protected):
            candidates.append(image_id)
    removed = 0
    for image_id in candidates:
        # Re-read ownership, current metadata, compose, and ALL container references
        # immediately before each exact-ID removal. Docker's non-force check is final.
        current, protected = cleanup_protected()
        if not old_release_image(image_info(image_id), commit, current, protected):
            continue
        call(['docker', 'image', 'rm', '--no-prune', image_id])
        removed += 1
    # No volumes, containers, networks, build cache, or parent-image prune is used.
    print('RELEASE_CLEANUP_COMPLETE ' + str(removed), flush=True)


FAILURE_PHASES = {
    'old_close',
    'install',
    'ved_upgrade',
    'schema_verify',
    'recovery',
    'candidate_start',
    'candidate_readiness',
    'public_health',
    'close_pending',
    'candidate_close',
    'restore',
    'rollback_health',
}
PHASE_KEEPALIVE_SECONDS = 20
# Fixed single-token vocabulary; anything else degrades to 'working'.
KEEPALIVE_PHASES = FAILURE_PHASES | {'unpack', 'verify', 'docker_load', 'working'}
_KEEPALIVE = {'state': ['working'], 'stop': None}


def _phase_keepalive(state, stop):
    # The bundle receive has its own progress line, but the post-receive phases
    # (unpack, verify, docker load, owned release jobs, recovery, candidate
    # bring-up, rollback) are silent for minutes at a time. An idle cut on the
    # tunnel path can then drop the ssh client while the receiver keeps working,
    # which the workflow reads as a false failure (run 44555628848 attempt 3).
    # Emit one fixed-vocabulary line on stderr every tick; never dynamic text.
    while not stop.wait(PHASE_KEEPALIVE_SECONDS):
        phase = state[0] if state[0] in KEEPALIVE_PHASES else 'working'
        os.write(2, ('RELEASE_PHASE ' + phase + '\n').encode())


def start_phase_keepalive():
    stop = threading.Event()
    _KEEPALIVE['stop'] = stop
    worker = threading.Thread(target=_phase_keepalive, args=(_KEEPALIVE['state'], stop), daemon=True)
    worker.start()
    return worker


def stop_phase_keepalive():
    stop = _KEEPALIVE['stop']
    if stop is not None:
        stop.set()


READINESS_CODES = {
    'STARTUP_MALFORMED',
    'STARTUP_MISSING',
    'STARTUP_DUPLICATE',
    'STARTUP_ROLE_MISMATCH',
    'GENERATION_MISMATCH',
    'GENERATION_CHANGED',
    'STARTUP_RELEASE_MISMATCH',
    'STARTUP_TIMEOUT',
    'STARTUP_DISAPPEARED',
    'STARTUP_CHANGED',
}


class PhaseFailure(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def failure_metadata(phase, error, commit, run):
    from generation_shutdown import ReadinessError

    code = 'INTERNAL_ERROR'
    if isinstance(error, ReadinessError) and error.code in READINESS_CODES:
        code = error.code
    elif isinstance(error, PhaseFailure) and error.code in {'INSTALL_RESULT_MISSING', 'PUBLIC_HEALTH_FAILED', 'ROLLBACK_HEALTH_FAILED'}:
        code = error.code
    elif isinstance(error, subprocess.CalledProcessError):
        code = 'COMMAND_FAILED'
    elif isinstance(error, subprocess.TimeoutExpired):
        code = 'COMMAND_TIMEOUT'
    elif isinstance(error, ValueError):
        code = 'INVARIANT_FAILED'
    # Never serialize exception strings, dynamic class names, arguments or output.
    value = {'type': 'adsurf_release_failure_v1', 'phase': phase if phase in FAILURE_PHASES else 'unknown', 'code': code, 'release': commit, 'run': run}
    if isinstance(error, ReadinessError) and error.role in {'api', 'worker'}:
        value['role'] = error.role
    if isinstance(error, subprocess.CalledProcessError) and type(error.returncode) is int:
        value['exitCode'] = error.returncode
    return value


def diagnostic_write(persist, path, value):
    try:
        persist(path, value)
        return True
    except Exception:
        # Diagnostic failure must never suppress safety closure/rollback. Keep the
        # durable activation interlock if any required diagnostic could not land.
        try:
            print('RELEASE_DIAGNOSTIC_WRITE_FAILED', file=sys.stderr, flush=True)
        except Exception:
            pass
        return False


def main():
    # No shell, file path or compose argument is accepted from the caller.
    match = COMMAND.fullmatch(os.environ.get('SSH_ORIGINAL_COMMAND', ''))
    if not match:
        raise ValueError('Only fixed validate/deploy command is allowed')
    mode, commit, checksum = match.groups()
    ROOT.mkdir(mode=0o700, exist_ok=True)
    if (ROOT / 'DEL_CUSTODY_STOP').exists():
        raise ValueError('DEL custody stop requires reviewed clearance')
    with open(ROOT / 'release.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if any((ROOT / name).exists() for name in ['DEL_CUSTODY_STOP', 'DEL_ACTIVE_CUSTODY', 'WORKER_ACTIVATION_STOP']):
            raise ValueError('DEL durable custody interlock requires recovery')
        token = sys.stdin.buffer.readline(16384).decode('ascii').strip()
        if mode == 'deploy':
            if not (ROOT / 'ENABLED').is_file():
                raise ValueError('Deployment is not enabled')
            run = verify_oidc(token, commit, checksum)
            if not (ROOT / 'ENABLED').is_file():
                raise ValueError('Deployment is not enabled')
            # Atomically consume authenticated run identity BEFORE the first deletion.
            # A cleanup/disk failure requires a new supported workflow run attempt.
            with open(ROOT / ('used-' + run), 'x') as out:
                out.write(commit + ' ' + checksum + '\n')
            cleanup_old_images(commit)
        # Validate and root rehearsal never clean images. Keep the existing disk floor.
        free = shutil.disk_usage(ROOT).free
        print('RELEASE_DISK_FREE ' + str(free), flush=True)
        if free < 7 * 1024**3:
            raise ValueError('Insufficient safe release disk budget')
        with tempfile.TemporaryDirectory(prefix='incoming-', dir=ROOT) as temp:
            stage = pathlib.Path(temp)
            receive(sys.stdin.buffer, stage / 'bundle.tar', checksum)
            state = _KEEPALIVE['state']
            state[0] = 'unpack'
            start_phase_keepalive()
            unpack(stage / 'bundle.tar', stage)
            state[0] = 'verify'
            # Import verifier ONLY from the root-owned installed directory.
            sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
            from manifest import verify

            m = verify(stage)
            if m['commit'] != commit:
                raise ValueError('Commit identity mismatch')
            schema_check()
            from archive import identity

            runtime_ids = {}
            load_images = mode == 'deploy' or os.environ.get('ADSURF_ROOT_REHEARSAL') == '1'
            for name, image in m['images'].items():
                tag, allowed, config = identity(stage / image['file'], name, commit, image['id'])
                if not load_images:
                    continue
                state[0] = 'docker_load'
                call(['docker', 'load', '-i', str(stage / image['file'])])
                actual = json.loads(call(['docker', 'image', 'inspect', tag]))[0]
                if actual['Id'] not in allowed or actual.get('RootFS', {}).get('Layers') != config['rootfs']['diff_ids']:
                    raise ValueError('Loaded image identity mismatch')
                runtime_ids[name] = actual['Id']
                if actual['Architecture'] != 'amd64' or actual['Config'].get('Labels', {}).get('org.opencontainers.image.revision') != commit:
                    raise ValueError('Loaded image provenance mismatch')
            if mode == 'validate':
                stop_phase_keepalive()
                print('VALIDATED_NO_DEPLOY ' + commit)
                return
            if not (ROOT / 'ENABLED').is_file():
                raise ValueError('Deployment is not enabled')
            import yaml

            original = BASE.read_bytes()
            config = yaml.safe_load(original)
            worker = config['services'].get('worker')
            if not worker or worker.get('command') != ['node', 'dist/worker.js']:
                raise ValueError('Unknown production worker contract')
            current_worker = json.loads(call(['docker', 'inspect', 'adsurf-current-worker-1']))[0]
            labels = current_worker.get('Config', {}).get('Labels', {})
            if (
                labels.get('com.docker.compose.project') != 'adsurf-current'
                or labels.get('com.docker.compose.service') != 'worker'
                or current_worker.get('Config', {}).get('Cmd') != ['node', 'dist/worker.js']
                or current_worker.get('Config', {}).get('Entrypoint') != ['docker-entrypoint.sh']
            ):
                raise ValueError('Worker runtime contract changed')
            previous = yaml.safe_load(original)
            for name in ['api', 'web', 'worker']:
                prior = json.loads(call(['docker', 'inspect', 'adsurf-current-' + name + '-1']))[0]
                previous['services'][name]['image'] = prior['Image']
            rollback = yaml.safe_dump(previous, sort_keys=False).encode()
            for name in ['api', 'web', 'worker']:
                config['services'][name]['image'] = runtime_ids['api' if name == 'worker' else name]
            volumes = config['services']['api'].get('volumes', [])
            known = './release-ved30-save-20261115/video-edit-routes.js:/app/apps/api/dist/node-studio/video-edit-routes.js:ro'
            config['services']['api']['volumes'] = [x for x in volumes if x != known]
            release = ROOT / (str(time.time_ns()) + '-' + commit)
            release.mkdir(mode=0o700)
            (release / 'before.yml').write_bytes(rollback)
            (release / 'original.yml').write_bytes(original)
            (release / 'manifest.json').write_text(json.dumps(m, indent=2) + '\n')
            candidate = release / 'candidate.yml'
            atomic_write(candidate, yaml.safe_dump(config, sort_keys=False).encode())
            call(['docker', 'compose', '-p', 'adsurf-current', '--project-directory', str(BASE.parent), '-f', str(candidate), 'config', '--quiet'])
            from generation_shutdown import configure_roles, drain_group, ready_group, persist, close_partial_group
            from legacy_transition import LEGACY, terminate_known_legacy
            from owned_release_job import execute as release_job
            from release_transaction import recover_until_ready

            configure_roles(config, commit)
            atomic_write(candidate, yaml.safe_dump(config, sort_keys=False).encode())
            atomic_write(ROOT / 'WORKER_ACTIVATION_STOP', json.dumps({'commit': commit, 'transaction': str(release)}).encode())
            legacy_images = {role: json.loads(call(['docker', 'container', 'inspect', 'adsurf-current-' + role + '-1']))[0]['Image'] for role in ['api', 'worker']}
            legacy = all(legacy_images[role] == LEGACY[role]['image'] for role in ['api', 'worker'])
            # Both old ownership generations are terminal BEFORE any installer/recovery.
            # Candidate compose run uses its same immutable API image, fixed entrypoints.
            command = ['docker', 'compose', '-p', 'adsurf-current', '-f', str(BASE), 'up', '-d', '--no-deps', 'api', 'web', 'worker']
            new_started = False
            old_quiesced = False
            phase = state[0] = 'old_close'
            try:
                if legacy:
                    old_proof = terminate_known_legacy(call, release / 'old-generations')
                    old_generations = old_proof['roles']
                else:
                    old_proof = drain_group(call, release / 'old-generations')
                    old_generations = old_proof['generations']
                old_quiesced = True
                phase = state[0] = 'install'
                raw, owned = release_job(call, candidate, release / 'jobs', 'install', commit, runtime_ids['api'], BASE.parent)
                if not any(line in ['DEL_SCHEMA_INSTALLED', 'DEL_SCHEMA_ALREADY_INSTALLED'] for line in raw.splitlines()):
                    raise PhaseFailure('INSTALL_RESULT_MISSING')
                # Pending VED migrations must land BEFORE the candidate's startup gate
                # (assertVedIncrementalSchemaReady) can pass: PR #35 crash-looped here.
                phase = state[0] = 'ved_upgrade'
                raw, owned = release_job(call, candidate, release / 'jobs', 'ved-upgrade', commit, runtime_ids['api'], BASE.parent)
                if not any(line in ['VED_UPGRADE_INSTALLED', 'VED_UPGRADE_ALREADY_INSTALLED'] for line in raw.splitlines()):
                    raise PhaseFailure('INSTALL_RESULT_MISSING')
                phase = state[0] = 'schema_verify'
                schema_check(include_del=True)
                phase = state[0] = 'recovery'
                recovery = recover_until_ready(call, candidate, release / 'jobs', commit, runtime_ids['api'], BASE.parent)
                persist(release / 'recovery.json', recovery)
                phase = state[0] = 'candidate_start'
                atomic_write(BASE, candidate.read_bytes())
                new_started = True
                call(command)
                phase = state[0] = 'candidate_readiness'
                ready = ready_group(call, {'api': runtime_ids['api'], 'worker': runtime_ids['api']}, commit)
                persist(release / 'readiness.json', ready)
                phase = state[0] = 'public_health'
                if not healthy():
                    raise PhaseFailure('PUBLIC_HEALTH_FAILED')
            except Exception as primary:
                # Durable primary diagnosis precedes cleanup. Never replace it with rollback
                # failure metadata or leak application/compose output into a receipt.
                diagnostic_ok = diagnostic_write(persist, release / 'failure.json', failure_metadata(phase, primary, commit, run))
                if not old_quiesced:
                    raise RuntimeError('Old generation closure unresolved; transaction retained') from None
                try:
                    from owned_release_job import close_pending

                    phase = state[0] = 'close_pending'
                    close_pending(call, release / 'jobs')
                    if new_started:
                        phase = state[0] = 'candidate_close'
                        close_partial_group(call, release / 'new-before-rollback', {'api': runtime_ids['api'], 'worker': runtime_ids['api']}, old_generations)
                    phase = state[0] = 'restore'
                    atomic_write(BASE, rollback)
                    call(command)
                    (release / 'result').write_text('ROLLED_BACK\n')
                    phase = state[0] = 'rollback_health'
                    if not healthy():
                        raise PhaseFailure('ROLLBACK_HEALTH_FAILED')
                    rollback_recorded = diagnostic_write(persist, release / 'rollback.json', {'type': 'adsurf_release_rollback_v1', 'result': 'RESTORED', 'release': commit, 'run': run})
                    diagnostic_ok = diagnostic_ok and rollback_recorded
                except Exception as rollback_error:
                    diagnostic_write(persist, release / 'rollback-failure.json', failure_metadata(phase, rollback_error, commit, run))
                    raise RuntimeError('Rollback unresolved; recovery transaction retained') from None
                if not diagnostic_ok:
                    raise RuntimeError('Previous group restored; diagnostic write unresolved, interlock retained') from None
                durable_unlink(ROOT / 'WORKER_ACTIVATION_STOP')
                raise RuntimeError('Release failed and previous API/web/worker group restored') from None
            durable_unlink(ROOT / 'WORKER_ACTIVATION_STOP')
            (release / 'result').write_text('DEPLOYED\n')
            (ROOT / 'current.json').write_text(json.dumps(m) + '\n')
            stop_phase_keepalive()
            print('DEPLOYED ' + commit)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        stop_phase_keepalive()
        # Never print subprocess output: compose can echo credentials on failure.
        print('RELEASE_FAILED ' + type(error).__name__, file=sys.stderr)
        sys.exit(1)
