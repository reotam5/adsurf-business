#!/usr/bin/env python3
"""Create and verify immutable, secret-free release bundles."""

import argparse, hashlib, json, pathlib, re, subprocess

COMMIT = re.compile(r'[0-9a-f]{40}')
DIGEST = re.compile(r'sha256:[0-9a-f]{64}')
SERVICES = ('api', 'web')


def digest(path):
    h = hashlib.sha256()
    with open(path, 'rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def verify(root):
    root = pathlib.Path(root)
    m = json.loads((root / 'manifest.json').read_text())
    if set(m) != {'schema', 'commit', 'images', 'scope'} or m['schema'] != 1 or not COMMIT.fullmatch(m['commit']):
        raise ValueError('Invalid release identity')
    if m['scope'] != {'services': ['api', 'web'], 'schema': 'verify-predecessors-install-del-recover', 'worker': {'service': 'worker', 'image': 'api', 'command': ['node', 'dist/worker.js']}}:
        raise ValueError('Unsupported release scope')
    if set(m['images']) != set(SERVICES):
        raise ValueError('Missing service')
    for service in SERVICES:
        image = m['images'][service]
        filename = service + '.tar.gz'
        if set(image) != {'file', 'sha256', 'id'} or image['file'] != filename or not DIGEST.fullmatch(image['id']):
            raise ValueError('Invalid image identity')
        if not re.fullmatch('[0-9a-f]{64}', image['sha256']) or digest(root / filename) != image['sha256']:
            raise ValueError('Image archive checksum mismatch')
    return m


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('operation', choices=['create', 'verify'])
    p.add_argument('directory')
    p.add_argument('--commit')
    a = p.parse_args()
    root = pathlib.Path(a.directory)
    if a.operation == 'create':
        if not a.commit or not COMMIT.fullmatch(a.commit):
            raise SystemExit('Full commit SHA required')
        images = {}
        for service in SERVICES:
            name = 'adsurf-release-' + service + ':' + a.commit
            i = json.loads(subprocess.check_output(['docker', 'image', 'inspect', name]))[0]
            if i['Config'].get('Labels', {}).get('org.opencontainers.image.revision') != a.commit:
                raise SystemExit('Image revision label mismatch')
            images[service] = {'file': service + '.tar.gz', 'sha256': digest(root / (service + '.tar.gz')), 'id': i['Id']}
        (root / 'manifest.json').write_text(
            json.dumps(
                {
                    'schema': 1,
                    'commit': a.commit,
                    'images': images,
                    'scope': {'services': ['api', 'web'], 'schema': 'verify-predecessors-install-del-recover', 'worker': {'service': 'worker', 'image': 'api', 'command': ['node', 'dist/worker.js']}},
                },
                indent=2,
            )
            + '\n'
        )
    m = verify(root)
    print('RELEASE_BUNDLE_VERIFIED ' + m['commit'])
