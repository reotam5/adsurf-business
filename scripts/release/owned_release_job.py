"""Fixed one-shot jobs under the receiver's release lock and durable custody.
Compose config is receiver-generated from existing private config, never caller
YAML. No command, service, path, environment value is accepted from SSH input.
"""

import json, pathlib, uuid, subprocess, datetime
from generation_shutdown import persist

JOBS = {
    'install': ('/app/scripts/install-del-release-schema.mjs', ['--database=adsurf_current'], {'STUDIO_DEL_SCHEMA_APPLY': '1'}),
    'ved-upgrade': ('/app/scripts/install-ved-upgrade-schema.mjs', ['--database=adsurf_current'], {'STUDIO_VED_UPGRADE_APPLY': '1'}),
    'recovery': ('/app/apps/api/dist/recovery-only.js', [], {'STUDIO_RECOVERY_ONLY': '1', 'STUDIO_BACKGROUND_ENABLED': '0', 'STUDIO_BILLING_EFFECTS_ENABLED': 'false'}),
}


def execute(call, config_path, directory, job, release, expected_image, project_directory):
    if job not in JOBS:
        raise ValueError('Unsupported release job')
    entry, args, env = JOBS[job]
    directory = pathlib.Path(directory)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    nonce = uuid.uuid4().hex
    name = 'adsurf-release-' + job + '-' + nonce
    receipt = {
        'job': job,
        'name': name,
        'release': release,
        'phase': 'creating',
        'expectedImage': expected_image,
        'entrypoint': ['node'],
        'command': [entry, *args],
        'nonce': nonce,
        'createdAfter': datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }
    path = directory / (job + '-custody.json')
    persist(path, receipt)
    command = [
        'docker',
        'compose',
        '-p',
        'adsurf-current',
        '--project-directory',
        str(project_directory),
        '-f',
        str(config_path),
        'run',
        '--no-deps',
        '-T',
        '--name',
        name,
        '--entrypoint',
        'node',
        '--label',
        'adsurf.release-job=' + nonce,
    ]
    for k, v in {**env, 'TZ': 'UTC', 'STUDIO_RELEASE_ID': release}.items():
        command += ['-e', k + '=' + v]
    command += ['api', entry, *args]
    # No --rm: terminal state, ID, image and exit must be inspected before removal.
    # A connection failure leaves the persisted unique name as recovery locator.
    try:
        raw = call(command, text=True, timeout=180)
    except subprocess.CalledProcessError as error:
        if job != 'recovery' or error.returncode != 1:
            raise
        raw = error.output
        if isinstance(raw, bytes):
            raw = raw.decode()
    values = json.loads(call(['docker', 'container', 'inspect', name], text=True, timeout=15))
    if len(values) != 1 or values[0].get('Name') != '/' + name:
        raise ValueError('Release job identity missing')
    r = values[0]
    validate_owned(r, receipt)
    from generation_shutdown import assert_executable_diff

    assert_executable_diff(call, r)
    receipt.update(containerId=r['Id'], imageId=r['Image'], state={k: r['State'].get(k) for k in ['Status', 'ExitCode', 'OOMKilled']}, phase='terminal')
    persist(path, receipt)
    if r['State'].get('Running') or r['State'].get('Status') != 'exited' or r['State'].get('ExitCode') not in ([0, 1] if job == 'recovery' else [0]) or r['State'].get('OOMKilled'):
        raise ValueError('Release job did not complete')
    call(['docker', 'container', 'rm', r['Id']], timeout=15)
    remains = call(['docker', 'container', 'ls', '--all', '--quiet', '--no-trunc', '--filter', 'id=' + r['Id']], text=True, timeout=15).strip()
    if remains:
        raise ValueError('Release job removal unconfirmed')
    receipt['phase'] = 'closed'
    persist(path, receipt)
    return raw, receipt


def close_pending(call, directory):
    """Close only receiver-owned one-shots before restoring an old group."""
    for path in pathlib.Path(directory).rglob('*-custody.json'):
        receipt = json.loads(path.read_text())
        if receipt.get('phase') in ['closed', 'closed_after_failure']:
            continue
        name = receipt.get('name', '')
        if not any(name.startswith('adsurf-release-' + job + '-') for job in JOBS):
            raise ValueError('Unknown job custody')
        values = json.loads(call(['docker', 'container', 'inspect', name], text=True, timeout=15))
        if len(values) != 1 or values[0].get('Name') != '/' + name:
            raise ValueError('Job closure identity missing')
        r = values[0]
        validate_owned(r, receipt)
        from generation_shutdown import assert_executable_diff

        assert_executable_diff(call, r)
        if receipt.get('containerId') and receipt['containerId'] != r['Id']:
            raise ValueError('Job generation changed')
        if r['State'].get('Running'):
            call(['docker', 'container', 'stop', '--time', '30', r['Id']], timeout=45)
        after = json.loads(call(['docker', 'container', 'inspect', r['Id']], text=True, timeout=15))[0]
        if after['Id'] != r['Id'] or after['State'].get('Running'):
            raise ValueError('Job not terminal')
        call(['docker', 'container', 'rm', r['Id']], timeout=15)
        remains = call(['docker', 'container', 'ls', '--all', '--quiet', '--no-trunc', '--filter', 'id=' + r['Id']], text=True, timeout=15).strip()
        if remains:
            raise ValueError('Job removal unconfirmed')
        receipt.update(phase='closed_after_failure', containerId=r['Id'])
        persist(path, receipt)


def validate_owned(r, receipt):
    from generation_shutdown import stamp, HEX, assert_executable_config

    config = r.get('Config', {})
    assert_executable_config(r)
    if not HEX.fullmatch(r.get('Id', '')) or r.get('Name') != '/' + receipt['name']:
        raise ValueError('Job generation identifier mismatch')
    if r.get('Image') != receipt['expectedImage'] or config.get('Entrypoint') != receipt['entrypoint'] or config.get('Cmd') != receipt['command']:
        raise ValueError('Release job executable identity mismatch')
    if config.get('Labels', {}).get('adsurf.release-job') != receipt['nonce']:
        raise ValueError('Release job creation nonce mismatch')
    if stamp(r.get('Created', '')) < stamp(receipt['createdAfter']):
        raise ValueError('Release job predates custody')
