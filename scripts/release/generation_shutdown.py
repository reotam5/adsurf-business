"""Receiver-owned shutdown custody. No uploaded scripts and no provider requests."""

import datetime, hashlib, io, json, os, pathlib, re, tarfile, uuid, math, time, subprocess

ROLES = ('api', 'worker')
LANES = {'api': {'executor', 'invoice', 'http_and_registered_timers'}, 'worker': {'executor'}}
HEX = re.compile(r'[0-9a-f]{64}')


def stamp(value):
    value = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
    if value.tzinfo is None:
        raise ValueError('Timestamp needs timezone')
    result = value.timestamp()
    if not math.isfinite(result):
        raise ValueError('Invalid timestamp')
    return result


def persist(path, value):
    path = pathlib.Path(path)
    raw = (json.dumps(value, sort_keys=True) + '\n').encode()
    tmp = path.with_name(path.name + '.pending')
    with open(tmp, 'xb') as f:
        f.write(raw)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def inventory(call, role, ref=None):
    name = 'adsurf-current-' + role + '-1'
    rows = json.loads(call(['docker', 'container', 'inspect', ref or name], text=True, timeout=15))
    if len(rows) != 1:
        raise ValueError('Missing generation')
    r = rows[0]
    labels = r.get('Config', {}).get('Labels', {})
    if not HEX.fullmatch(r.get('Id', '')) or r.get('Name') != '/' + name or labels.get('com.docker.compose.project') != 'adsurf-current' or labels.get('com.docker.compose.service') != role:
        raise ValueError('Wrong generation role')
    expected = ['node', 'dist/' + ('worker.js' if role == 'worker' else 'node-studio-server.js')]
    if r.get('Config', {}).get('Entrypoint') != ['docker-entrypoint.sh']:
        raise ValueError('Unsupported entrypoint')
    assert_executable_config(r)
    if r.get('Config', {}).get('Cmd') != expected:
        raise ValueError('Unsupported process contract')
    if not re.fullmatch(r'sha256:[0-9a-f]{64}', r.get('Image', '')):
        raise ValueError('Wrong image identity')
    image = json.loads(call(['docker', 'image', 'inspect', r['Image']], text=True, timeout=15))
    if len(image) != 1 or image[0].get('Id') != r['Image']:
        raise ValueError('Image identity changed')
    revision = (image[0].get('Config', {}).get('Labels') or {}).get('org.opencontainers.image.revision')
    if not re.fullmatch(r'[0-9a-f]{40}', revision or ''):
        raise ValueError('Missing immutable image revision')
    stamp(r['State']['StartedAt'])
    if r['State'].get('Running'):
        assert_runtime_process(call, r)
    assert_executable_diff(call, r)
    return {'role': role, 'release': revision, 'containerId': r['Id'], 'imageId': r['Image'], 'startedAt': r['State']['StartedAt'], 'state': r['State']}


def records(raw, started, strict=False):
    values = []
    for line in raw.splitlines():
        try:
            timestamp, body = line.split(' ', 1)
            if stamp(timestamp) < stamp(started):
                continue
            x = json.loads(body)
            if isinstance(x, dict):
                values.append(x)
        except (ValueError, TypeError):
            if strict and 'adsurf_shutdown_v1' in line:
                raise ReadinessError('STARTUP_MALFORMED') from None
            continue
    return values


class ReadinessError(ValueError):
    def __init__(self, code, role=None):
        super().__init__(code)
        self.code = code
        self.role = role


class MissingStartup(ReadinessError):
    def __init__(self, role):
        super().__init__('STARTUP_MISSING', role)


def startup(rows, role):
    found = [r for r in rows if r.get('type') == 'adsurf_shutdown_v1' and r.get('event') == 'startup']
    if any(r.get('role') != role for r in found):
        raise ReadinessError('STARTUP_ROLE_MISMATCH', role)
    if not found:
        raise MissingStartup(role)
    if len(found) != 1:
        raise ReadinessError('STARTUP_DUPLICATE', role)
    x = found[0]
    if (
        not isinstance(x.get('bootId'), str)
        or not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}', x['bootId'])
        or not re.fullmatch(r'[0-9a-f]{40}', x.get('release', ''))
    ):
        raise ValueError('Invalid boot identity')
    if x.get('signal', 'missing') is not None:
        raise ValueError('Invalid startup signal')
    if not isinstance(x.get('lanes'), list) or len(x['lanes']) != len(LANES[role]) or set(x['lanes']) != LANES[role]:
        raise ValueError('Wrong startup lanes')
    return x


def logs(call, generation):
    return call(['docker', 'logs', '--timestamps', '--since', generation['startedAt'], generation['containerId']], text=True, timeout=20)


def verify_shutdown(before, after, raw):
    if any(before[k] != after[k] for k in ['role', 'containerId', 'imageId', 'startedAt']):
        raise ValueError('Generation changed')
    state = after['state']
    if state.get('Running') or state.get('Status') != 'exited' or state.get('ExitCode') != 0 or state.get('OOMKilled'):
        raise ValueError('Not a graceful terminal generation')
    started = stamp(before['startedAt'])
    finished = stamp(state['FinishedAt'])
    if finished < started:
        raise ValueError('Inconsistent generation timestamps')
    times = [stamp(line.split(' ', 1)[0]) for line in raw.splitlines() if 'adsurf_shutdown_v1' in line]
    if not times or any(t < started or t > finished for t in times) or times != sorted(times):
        raise ValueError('Receipt outside generation interval')
    rs = records(raw, before['startedAt'])
    boot = startup(rs, before['role'])
    if boot['release'] != before['release']:
        raise ValueError('Runtime release disagrees with inspected image')
    receipts = [r for r in rs if r.get('type') == 'adsurf_shutdown_v1' and r.get('event') == 'shutdown']
    if len(receipts) != 1:
        raise ValueError('Missing or ambiguous shutdown receipt')
    r = receipts[0]
    if any(r.get(k) != boot.get(k) for k in ['role', 'bootId', 'release']):
        raise ValueError('Wrong shutdown identity')
    if r.get('signal') not in ['SIGTERM', 'SIGINT']:
        raise ValueError('Invalid shutdown signal')
    if (
        r.get('drained') is not True
        or r.get('pending') != []
        or r.get('failed') != []
        or not isinstance(r.get('lanes'), list)
        or len(r['lanes']) != len(LANES[before['role']])
        or set(r['lanes']) != LANES[before['role']]
    ):
        raise ValueError('Incomplete shutdown lanes')
    if rs.index(r) < rs.index(boot):
        raise ValueError('Stale shutdown receipt')
    return {'generation': before, 'boot': boot, 'shutdown': r, 'logSHA256': hashlib.sha256(raw.encode()).hexdigest()}


def drain_group(call, directory, expected_images=None, roles=ROLES):
    directory = pathlib.Path(directory)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if (directory / 'shutdown.json').exists():
        raise ValueError('Existing transaction requires exact resume, never overwrite')
    transaction = {'id': str(uuid.uuid4()), 'phase': 'inventoried', 'generations': {r: inventory(call, r) for r in roles}, 'accepted': {}}
    if expected_images and any(transaction['generations'][r]['imageId'] != expected_images[r] for r in roles):
        raise ValueError('Unexpected served image')
    # Preflight every role BEFORE stopping either. An unsupported old generation
    # needs a separately proven legacy adapter, never an exit-code exception.
    for role, g in transaction['generations'].items():
        if not g['state'].get('Running'):
            raise ValueError('Generation is not running')
        boot = startup(records(logs(call, g), g['startedAt']), role)
        if boot['release'] != g['release']:
            raise ValueError('Wrong startup release')
    persist(directory / 'shutdown.json', transaction)
    deadline = time.monotonic() + 1020
    # Signal both owners first so their bounded drains run concurrently. Never
    # escalate SIGKILL and never replace a generation after an incomplete drain.
    for role in roles:
        g = transaction['generations'][role]
        current = inventory(call, role, g['containerId'])
        if any(current[k] != g[k] for k in ['containerId', 'imageId', 'startedAt']):
            raise ValueError('Generation changed before signal')
        call(['docker', 'container', 'kill', '--signal', 'SIGTERM', g['containerId']], timeout=15)
    for role in roles:
        g = transaction['generations'][role]
        remaining = max(1, int(deadline - time.monotonic()))
        call(['docker', 'container', 'wait', g['containerId']], timeout=remaining)
        proof = verify_shutdown(g, inventory(call, role, g['containerId']), logs(call, g))
        transaction['accepted'][role] = proof
        transaction['phase'] = 'draining'
        persist(directory / 'shutdown.json', transaction)
    transaction['phase'] = 'drained'
    persist(directory / 'shutdown.json', transaction)
    return transaction


def ready_group(call, expected_images, expected_release, *, timeout=30, poll_interval=0.25, clock=time.monotonic, sleep=time.sleep):
    if not 0 < timeout <= 60 or not 0 < poll_interval <= 1:
        raise ValueError('Invalid readiness budget')
    started = clock()
    deadline = started + timeout
    bound = {}
    result = {}

    def bounded_call(args, **kwargs):
        remaining = deadline - clock()
        if remaining <= 0:
            raise ReadinessError('STARTUP_TIMEOUT')
        kwargs['timeout'] = min(kwargs.get('timeout', remaining), remaining)
        try:
            return call(args, **kwargs)
        except subprocess.TimeoutExpired:
            raise ReadinessError('STARTUP_TIMEOUT') from None

    def observe(role):
        g = inventory(bounded_call, role)
        if g['imageId'] != expected_images[role] or g['release'] != expected_release or not g['state'].get('Running') or g['state'].get('Restarting') or g['state'].get('OOMKilled'):
            raise ReadinessError('GENERATION_MISMATCH', role)
        identity = {k: g[k] for k in ['containerId', 'imageId', 'startedAt']}
        if role in bound and bound[role] != identity:
            raise ReadinessError('GENERATION_CHANGED', role)
        bound.setdefault(role, identity)
        return g

    while True:
        # Re-inspect every peer each round, including peers whose receipt is ready.
        current = {role: observe(role) for role in ROLES}
        for role, g in current.items():
            try:
                boot = startup(records(logs(bounded_call, g), g['startedAt'], strict=True), role)
            except MissingStartup:
                if role in result:
                    raise ReadinessError('STARTUP_DISAPPEARED', role)
                continue
            if boot['release'] != expected_release:
                raise ReadinessError('STARTUP_RELEASE_MISMATCH', role)
            safe_boot = {k: boot[k] for k in ['type', 'event', 'role', 'bootId', 'release', 'lanes', 'signal']}
            if role in result and result[role]['boot'] != safe_boot:
                raise ReadinessError('STARTUP_CHANGED', role)
            result[role] = {'generation': {k: g[k] for k in ['role', 'release', 'containerId', 'imageId', 'startedAt']}, 'boot': safe_boot}
        if len(result) == len(ROLES):
            for role in ROLES:
                observe(role)
            if clock() >= deadline:
                raise ReadinessError('STARTUP_TIMEOUT')
            return result
        remaining = deadline - clock()
        if remaining <= 0:
            raise ReadinessError('STARTUP_TIMEOUT', next(role for role in ROLES if role not in result))
        sleep(min(poll_interval, remaining))


def configure_roles(config, release):
    if not re.fullmatch(r'[0-9a-f]{40}', release):
        raise ValueError('Invalid release')
    for role in ROLES:
        service = config['services'][role]
        env = service.setdefault('environment', {})
        if isinstance(env, list):
            if any(not isinstance(v, str) or '=' not in v for v in env):
                raise ValueError('Unresolved environment list')
            env = dict(v.split('=', 1) for v in env)
            service['environment'] = env
        if not isinstance(env, dict):
            raise ValueError('Unsupported environment')
        env.update(STUDIO_RELEASE_ID=release, TZ='UTC')
        # API retains task polling and billing timer ownership. Only sync LLM is
        # separately dispatched by worker; do not disable all API execution loops.
        if role == 'worker':
            env.update(STUDIO_BACKGROUND_ENABLED='1', STUDIO_CLEANUP_ENABLED='0')
    return config


def close_partial_group(call, directory, expected_images, old_generations):
    """Close a failed compose up without inventing receipts for absent roles.
    Old roles may still exist only as the exact already-closed generations. New
    running roles use the normal receipt path; a failed executed role without a
    graceful receipt retains the interlock. Never restart over such a role.
    """
    directory = pathlib.Path(directory)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    running = []
    closed = {}
    for role in ROLES:
        name = 'adsurf-current-' + role + '-1'
        ids = call(['docker', 'container', 'ls', '--all', '--quiet', '--no-trunc', '--filter', 'name=^/' + name + '$'], text=True, timeout=15).split()
        if not ids:
            closed[role] = {'state': 'absent'}
            continue
        if len(ids) != 1:
            raise ValueError('Ambiguous partial startup role')
        rows = json.loads(call(['docker', 'container', 'inspect', ids[0]], text=True, timeout=15))
        r = rows[0]
        old = old_generations[role]
        if r.get('Id') == old['containerId']:
            if r.get('Image') != old['imageId'] or r['State'].get('StartedAt') != old['startedAt'] or r['State'].get('Running'):
                raise ValueError('Old generation restarted during cutover')
            closed[role] = {'state': 'prior_terminal', 'containerId': r['Id']}
            continue
        g = inventory(call, role, ids[0])
        if g['imageId'] != expected_images[role]:
            raise ValueError('Unknown partial startup image')
        try:
            startup(records(logs(call, g), g['startedAt']), role)
            activated = True
        except ReadinessError:
            activated = False
        if not activated:
            # Never-activated candidate (crash loop before its startup receipt): a
            # graceful drain can never be proven, so the receipt-only path would keep
            # the interlock forever and block the restore. Force-close with proof.
            closed[role] = {'state': 'new_terminated_ungraceful', 'proof': force_close_candidate(call, g)}
            continue
        if g['state'].get('Running'):
            running.append(role)
            continue
        # Even an exited candidate must prove its drain. Exit 0 is not a receipt.
        proof = verify_shutdown(g, g, logs(call, g))
        closed[role] = {'state': 'new_terminal', 'proof': proof}
    if running:
        closed['runningDrain'] = drain_group(call, directory / 'running', expected_images, roles=tuple(running))
    persist(directory / 'partial-closure.json', closed)
    return closed


def force_close_candidate(call, g):
    """Bounded force-close of a never-activated crash-looping CANDIDATE only.
    This deliberately bends the never-escalate doctrine for candidates: with no
    startup receipt nothing the container ran can belong to a served generation,
    and leaving it alive blocks restoring the previous images (the PR #35
    outage: candidate_close raised INVARIANT_FAILED and rollback never ran).
    'docker stop' bounds the SIGTERM/SIGKILL escalation itself and suppresses
    the restart policy. Old generations and activated candidates keep the
    receipt-only path; anything unexpected still refuses and retains the
    interlock. Never applied to an old/served generation."""
    raw = logs(call, g)
    call(['docker', 'container', 'stop', '--time', '30', g['containerId']], timeout=45)
    after = inventory(call, g['role'], g['containerId'])
    if any(after[k] != g[k] for k in ['containerId', 'imageId', 'startedAt']):
        raise ValueError('Candidate generation changed during force-close')
    state = after['state']
    if state.get('Running') or state.get('Restarting'):
        raise ValueError('Candidate force-close not terminal')
    return {
        'graceful': False,
        'mechanism': 'docker stop --time 30',
        'containerId': g['containerId'],
        'imageId': g['imageId'],
        'startedAt': g['startedAt'],
        'finishedAt': state.get('FinishedAt'),
        'exitCode': state.get('ExitCode'),
        'oomKilled': bool(state.get('OOMKilled')),
        'logSHA256': hashlib.sha256(raw.encode()).hexdigest(),
    }


def assert_executable_config(r):
    protected = ['/app', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc/ld.so.preload']
    for mount in r.get('Mounts', []):
        dest = mount.get('Destination', '')
        if not dest.startswith('/'):
            raise ValueError('Invalid mount destination')
        if any(dest == p or dest.startswith(p + '/') or p.startswith(dest.rstrip('/') + '/') for p in protected):
            raise ValueError('Runtime executable mount overlap')
    environment = dict(v.split('=', 1) for v in r.get('Config', {}).get('Env', []) if '=' in v)
    if any(environment.get(k) for k in ['NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH']):
        raise ValueError('Unverified executable environment override')


# Exact observed Docker Engine 29.9.1 docker-init 0.19.0, independently
# matched to the root-owned host binary. Engine upgrades fail closed until
# reviewed. This is not an exemption for arbitrary /sbin or executable drift.
DOCKER_INIT_SHA256 = '408ad42545eaa5535f090bf19ef5995aafdd7e4a97b754154412365fdc3286bf'
INIT_DIFF = {'C /sbin', 'A /sbin/docker-init'}


def init_enabled(r):
    value = r.get('HostConfig', {}).get('Init')
    if value is not None and type(value) is not bool:
        raise ValueError('Invalid Docker init contract')
    return value is True


def assert_docker_init_bytes(call, r):
    if not init_enabled(r):
        raise ValueError('Unowned init executable change')
    # Docker exposes its injected mount as an empty regular-file placeholder
    # through docker cp (including on the observed running container). Bind the
    # trusted daemon binary independently, never mistake placeholder bytes for it.
    host = pathlib.Path('/usr/libexec/docker/docker-init')
    stat = host.lstat()
    if not host.is_file() or host.is_symlink() or stat.st_uid != 0 or stat.st_gid != 0 or stat.st_mode & 0o022 or hashlib.sha256(host.read_bytes()).hexdigest() != DOCKER_INIT_SHA256:
        raise ValueError('Unreviewed host Docker init')
    raw = call(['docker', 'cp', r['Id'] + ':/sbin/docker-init', '-'], timeout=15)
    if not isinstance(raw, bytes) or len(raw) > 2 * 1024 * 1024:
        raise ValueError('Invalid init copy')
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as archive:
        members = archive.getmembers()
        if len(members) != 1 or members[0].name != 'docker-init' or not members[0].isfile() or members[0].size != 0:
            raise ValueError('Unexpected init mount placeholder')
    # Running ownership is additionally bound to actual /proc/1/exe bytes in
    # assert_runtime_process. Terminal inspection cannot create that live proof;
    # drain custody and the matching app receipts remain mandatory separately.


def process_args(call, r, path):
    raw = call(['docker', 'exec', r['Id'], 'cat', path], timeout=15)
    if isinstance(raw, bytes):
        raw = raw.decode()
    if not raw.endswith('\0'):
        raise ValueError('Invalid process command record')
    return raw[:-1].split('\0')


def assert_runtime_process(call, r):
    expected = r.get('Config', {}).get('Cmd')
    if not init_enabled(r):
        if process_args(call, r, '/proc/1/cmdline') != expected:
            raise ValueError('PID1 command mismatch')
        return
    assert_docker_init_bytes(call, r)
    if process_args(call, r, '/proc/1/cmdline') != ['/sbin/docker-init', '--', 'docker-entrypoint.sh'] + expected:
        raise ValueError('Docker init command mismatch')
    running = call(['docker', 'exec', r['Id'], 'cat', '/proc/1/exe'], timeout=15)
    if not isinstance(running, bytes) or hashlib.sha256(running).hexdigest() != DOCKER_INIT_SHA256:
        raise ValueError('PID1 init executable mismatch')
    children = call(['docker', 'exec', r['Id'], 'cat', '/proc/1/task/1/children'], text=True, timeout=15).split()
    if len(children) != 1 or not re.fullmatch(r'[2-9][0-9]*|1[0-9]+', children[0]):
        raise ValueError('Docker init needs one owned child')
    if process_args(call, r, '/proc/' + children[0] + '/cmdline') != expected:
        raise ValueError('Docker init child command mismatch')
    again = call(['docker', 'exec', r['Id'], 'cat', '/proc/1/task/1/children'], text=True, timeout=15).split()
    if again != children:
        raise ValueError('Docker init child changed during inspection')


def assert_executable_diff(call, r):
    changes = call(['docker', 'container', 'diff', r['Id']], text=True, timeout=15).splitlines()
    protected = []
    for line in changes:
        if not re.fullmatch(r'[ACD] /.*', line):
            raise ValueError('Invalid executable diff record')
        changed = line[2:]
        if any(
            changed == p or changed.startswith(p + '/') or p.startswith(changed.rstrip('/') + '/')
            for p in ['/app/apps/api/dist', '/app/node_modules', '/app/vendor', '/app/packages', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc/ld.so.preload']
        ):
            protected.append(line)
    if protected:
        if len(protected) != len(INIT_DIFF) or set(protected) != INIT_DIFF:
            raise ValueError('Served executable changed from immutable image')
        assert_docker_init_bytes(call, r)
        if r.get('State', {}).get('Running'):
            assert_runtime_process(call, r)
