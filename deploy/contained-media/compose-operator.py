#!/usr/bin/python3
"""Root-only fixed DEV resume. No config/path arguments and no API Docker socket."""

import json, os, stat, subprocess, sys, uuid, tempfile

CONFIG = '/etc/adsurf-dev-media/operator.json'


def trusted(path):
    # Every component root-owned and not group/world writable, no symlinks.
    path = os.path.abspath(path)
    current = '/'
    for part in path.strip('/').split('/'):
        current = os.path.join(current, part)
        s = os.lstat(current)
        if stat.S_ISLNK(s.st_mode) or s.st_uid != 0 or s.st_mode & 0o022:
            raise RuntimeError('untrusted immutable path')
    return path


if os.geteuid() != 0:
    raise RuntimeError('root operator required')
with open(trusted(CONFIG)) as f:
    c = json.load(f)
if c['environment'] != 'dev' or c['compose_project'] != 'adsurf-dev' or c['db_name'] != 'adsurf' or c['db_host'] != 'dev-db':
    raise RuntimeError('DEV config mismatch')
for key in ['http_env']:
    trusted(c[key])
trusted('/opt/adsurf-dev-media/checked-resume.mjs')


def call(*args):
    return subprocess.check_output(args, text=True).strip()


def info(name):
    return json.loads(call('docker', 'inspect', name))[0]


def check_container(i, name, service):
    labels = i['Config'].get('Labels') or {}
    if i['Name'] != '/' + name or labels.get('com.docker.compose.project') != c['compose_project'] or labels.get('com.docker.compose.service') != service:
        raise RuntimeError('container identity mismatch')
    if c['network'] not in i['NetworkSettings']['Networks']:
        raise RuntimeError('DEV network mismatch')


op = sys.argv[1] if len(sys.argv) > 1 else ''
run = lease = owner = actor = old = ''
reason = []
if op == 'list':
    if len(sys.argv) != 2:
        raise RuntimeError('list takes no run identity or stop arguments')
elif op == 'resume':
    op, run, lease, owner, old, actor = sys.argv[1:]
    for v in [run, lease, owner]:
        uuid.UUID(v)
    i = info(old)
    check_container(i, c['api_container'], c['compose_service'])
    if len(old) != 64 or i['Id'] != old or i['State']['Running'] or i['State'].get('Paused') or i['Image'] != c['api_image_id']:
        raise RuntimeError('old API live/unverified/image mismatch')
elif op == 'close-terminal':
    op, run, lease, owner, actor, resolution = sys.argv[1:]
    for v in [run, lease, owner]:
        uuid.UUID(v)
    if not resolution.strip() or len(resolution) > 500:
        raise RuntimeError('explicit resolution reason required')
    reason = [resolution]
else:
    raise RuntimeError('use list, resume or close-terminal')
if op != 'list' and (not actor.strip() or len(actor) > 100):
    raise RuntimeError('operator identity required')
db = info(c['db_container'])
check_container(db, c['db_container'], c['db_service'])
if op == 'resume':
    row = call(
        'docker',
        'exec',
        c['db_container'],
        'psql',
        '-U',
        c['db_user'],
        '-d',
        c['db_name'],
        '-Atc',
        "select row_to_json(r) from(select kie_task_id,compose_owner_token from studio_node_runs where id='%s' and status='running' and compose_paused and compose_put_attempts=5 and compose_put_limit=5 and compose_resume_count=0)r"
        % run,
    )
    r = json.loads(row or 'null')
    if not r or r['kie_task_id'] != lease or r['compose_owner_token'] != owner:
        raise RuntimeError('observed owner/lease changed or ineligible')
helper = 'checked-resume.mjs' if op == 'resume' else 'checked-alerts.mjs'
trusted('/opt/adsurf-dev-media/' + helper)
args = [run, lease, owner, actor, old] if op == 'resume' else [op, run, actor, reason[0] if reason else '', lease, owner]
name = 'adsurf-dev-checked-operator-' + uuid.uuid4().hex
try:
    call(
        'docker',
        'create',
        '--name',
        name,
        '--label',
        'store.adsurf.dev.operator=v1',
        '--user',
        '10001:10001',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--read-only',
        '--network',
        c['network'],
        '--env-file',
        c['http_env'],
        '--env',
        'STUDIO_COMPOSE_SUPERVISOR_SOCKET=/media-runtime/compose.sock',
        '--mount',
        'type=bind,src=/opt/adsurf-dev-media/' + helper + ',dst=/app/apps/api/' + helper + ',readonly',
        '--mount',
        'type=bind,src=' + c['socket_dir'] + ',dst=/media-runtime,readonly',
        '--entrypoint',
        'node',
        c['api_image_id'],
        helper,
        *args,
    )
    print(call('docker', 'start', '-a', name))
    if call('docker', 'inspect', name, '--format', '{{.State.ExitCode}}') != '0':
        raise RuntimeError(op + ' refused')
finally:
    subprocess.run(['docker', 'rm', '-f', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
