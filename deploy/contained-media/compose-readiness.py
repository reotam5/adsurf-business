#!/usr/bin/env python3
"""Read-only on-host readiness checks. Never signs in, calls provider or starts jobs."""

import argparse, json, os, stat, subprocess

parser = argparse.ArgumentParser()
parser.add_argument('--manual-generation', action='store_true')
parser.add_argument('--all-files', action='store_true')
args = parser.parse_args()
from urllib.parse import urlsplit


def run(*args):
    return subprocess.check_output(args, text=True).strip()


c = json.loads(run('docker', 'inspect', 'adsurf-dev-dev-api-1'))[0]
e = dict(x.split('=', 1) for x in c['Config']['Env'])
mounts = {x['Destination']: x for x in c['Mounts']}
checks = {}
checks['workspace_attached'] = mounts.get('/tmp', {}).get('Source') == '/var/lib/adsurf-dev-media-api-work'
st = os.stat('/var/lib/adsurf-dev-media-api-work')
checks['host_workspace_uid_mode'] = st.st_uid == 10001 and stat.S_IMODE(st.st_mode) == 0o700
flags = set(run('findmnt', '-no', 'OPTIONS', '/var/lib/adsurf-dev-media-api-work').split(','))
checks['host_workspace_flags'] = {'rw', 'noexec', 'nosuid', 'nodev'} <= flags
checks['maintenance_wrapper'] = c['Config']['Entrypoint'] == ['/bin/sh', '/media-start.sh'] and '/media-maintenance' in mounts
u = urlsplit(e.get('STUDIO_COMPOSE_DIRECT_DATABASE_URL', ''))
checks['direct_pg_configured'] = bool(u.scheme in ('postgres', 'postgresql') and u.hostname and u.path not in ('', '/'))
for unit in ['adsurf-dev-compose', 'adsurf-dev-media-probe']:
    checks[unit + '_active'] = run('systemctl', 'is-active', unit) == 'active'
free = os.statvfs('/').f_bavail * os.statvfs('/').f_frsize
minimum = 4 * 1024**3 + 3 * 512 * 1024**2
checks['minimum_disk_admission'] = free >= minimum
for gate in ['RUNS', 'RUNNER', 'BACKGROUND', 'UPLOADS', 'ASSET_WRITES', 'COMPOSE', 'FILES_LIBRARY', 'FILES_REUSE', 'RETENTION', 'PLAN_LAPSE_RETENTION', 'MARKETPLACE_PURCHASES']:
    expected = '1' if (args.manual_generation and gate in ('RUNS', 'BACKGROUND', 'COMPOSE')) or (args.all_files and gate in ('FILES_LIBRARY', 'FILES_REUSE', 'UPLOADS', 'ASSET_WRITES')) else '0'
    checks[gate + '_expected'] = e.get('STUDIO_' + gate + '_ENABLED') == expected
checks['generated_only_expected'] = e.get('STUDIO_FILES_GENERATED_ONLY') == '0' if args.all_files else True
print(
    json.dumps(
        {
            'checks': checks,
            'availableBytes': free,
            'minimumDiskRequiredBytes': minimum,
            'minimumShortfallBytes': max(0, minimum - free),
            'note': 'minimum excludes new build growth and safety allowance; exact source input sizes increase it',
        },
        indent=2,
    )
)

raise SystemExit(0 if all(checks.values()) else 1)
