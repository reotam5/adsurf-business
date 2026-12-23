"""Known legacy cold termination, never a graceful drain attestation.
Only this observed immutable image/entry pair is accepted. No caller paths.
"""

import hashlib, json, pathlib
from generation_shutdown import persist, assert_executable_config, assert_executable_diff, assert_runtime_process

LEGACY = {
    'api': {
        'image': 'sha256:d4cb1d873b87ba0a79cfe7415acb9869c4b844fef26597644b39215cda59d787',
        'cmd': ['node', 'dist/node-studio-server.js'],
        'entry': 'dist/node-studio-server.js',
        'entrySHA256': '3c10f248001daa04fbcea9fe54e6888df033f9747eff3d31dcc0c0f2130b541a',
    },
    'worker': {
        'image': 'sha256:2ab1a414d38bd14983273f5bedc54d1e21163668e704c61b47380b85e0a55997',
        'cmd': ['node', 'dist/worker.js'],
        'entry': 'dist/worker.js',
        'entrySHA256': '5203b174e2e752fcf6dc0f96204f278932065cb0f4439c7d950fa22b90cf31ed',
    },
}


def inspect(call, role, ref=None):
    name = 'adsurf-current-' + role + '-1'
    rows = json.loads(call(['docker', 'container', 'inspect', ref or name], text=True, timeout=15))
    if len(rows) != 1:
        raise ValueError('Missing legacy role')
    r = rows[0]
    assert_executable_config(r)
    assert_executable_diff(call, r)
    c = r.get('Config', {})
    labels = c.get('Labels', {})
    expected = LEGACY[role]
    if (
        r.get('Name') != '/' + name
        or labels.get('com.docker.compose.project') != 'adsurf-current'
        or labels.get('com.docker.compose.service') != role
        or r.get('Image') != expected['image']
        or c.get('Cmd') != expected['cmd']
        or c.get('Entrypoint') != ['docker-entrypoint.sh']
    ):
        raise ValueError('Unsupported legacy generation')
    if r.get('State', {}).get('Running') and r.get('HostConfig', {}).get('Init') is True:
        assert_runtime_process(call, r)
    return r


def terminate_known_legacy(call, directory):
    directory = pathlib.Path(directory)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    before = {role: inspect(call, role) for role in LEGACY}
    for role, r in before.items():
        if not r['State'].get('Running'):
            raise ValueError('Legacy preflight not running')
        raw = call(['docker', 'exec', r['Id'], 'cat', LEGACY[role]['entry']], timeout=15)
        if isinstance(raw, str):
            raw = raw.encode()
        if hashlib.sha256(raw).hexdigest() != LEGACY[role]['entrySHA256']:
            raise ValueError('Legacy entry hash changed')
    receipt = {
        'mode': 'legacy_cold_recovery',
        'phase': 'terminating',
        'drained': None,
        'roles': {role: {'containerId': r['Id'], 'imageId': r['Image'], 'startedAt': r['State']['StartedAt'], 'entrySHA256': LEGACY[role]['entrySHA256']} for role, r in before.items()},
    }
    persist(directory / 'legacy-termination.json', receipt)
    # Stopping API closes public intake. Old work is not asserted settled. The
    # worker is also terminated before a recovery process or new dispatcher starts.
    for role, r in before.items():
        current = inspect(call, role, r['Id'])
        if current['Id'] != r['Id'] or current['State']['StartedAt'] != r['State']['StartedAt']:
            raise ValueError('Legacy generation changed before stop')
        call(['docker', 'container', 'stop', '--time', '1020', r['Id']], timeout=1035)
        after = inspect(call, role, r['Id'])
        if after['Id'] != r['Id'] or after['State'].get('Running') or after['State'].get('Status') not in ['exited', 'dead']:
            raise ValueError('Legacy termination unproved')
        receipt['roles'][role]['terminalState'] = {k: after['State'].get(k) for k in ['Status', 'ExitCode', 'OOMKilled', 'FinishedAt']}
        persist(directory / 'legacy-termination.json', receipt)
    receipt['phase'] = 'terminated_recovery_required'
    persist(directory / 'legacy-termination.json', receipt)
    return receipt
