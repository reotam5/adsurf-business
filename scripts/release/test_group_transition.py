"""Isolated receiver state-machine tests. Docker calls are simulated, not live."""

import copy, json, tempfile, unittest
from pathlib import Path
import generation_shutdown as g

DATE = '2026-11-17T08:00:00Z'
COMMIT = 'a' * 40


class Docker:
    def __init__(self, legacy=False):
        self.calls = []
        self.legacy = legacy
        self.r = {}
        for i, role in enumerate(g.ROLES):
            self.r[role] = {
                'Id': str(i + 1) * 64,
                'Name': '/adsurf-current-' + role + '-1',
                'Image': 'sha256:' + 'd' * 64,
                'Config': {
                    'Entrypoint': ['docker-entrypoint.sh'],
                    'Cmd': ['node', 'dist/' + ('worker.js' if role == 'worker' else 'node-studio-server.js')],
                    'Labels': {'com.docker.compose.project': 'adsurf-current', 'com.docker.compose.service': role},
                },
                'State': {'Running': True, 'Status': 'running', 'StartedAt': DATE, 'ExitCode': 0, 'OOMKilled': False, 'FinishedAt': DATE},
            }

    def __call__(self, args, **kwargs):
        self.calls.append(args)
        if args[:2] == ['docker', 'exec']:
            role = next(k for k, x in self.r.items() if x['Id'] == args[2])
            return '\0'.join(self.r[role]['Config']['Cmd']) + '\0'
        if args[:3] == ['docker', 'container', 'diff']:
            return ''
        if args[:3] == ['docker', 'image', 'inspect']:
            return json.dumps([{'Id': 'sha256:' + 'd' * 64, 'Config': {'Labels': {'org.opencontainers.image.revision': COMMIT}}}])
        if args[:3] == ['docker', 'container', 'inspect']:
            x = next(x for x in self.r.values() if args[-1] in [x['Id'], x['Name'][1:]])
            return json.dumps([x])
        if args[:3] == ['docker', 'container', 'wait']:
            return '0'
        if args[:3] == ['docker', 'container', 'kill']:
            x = next(x for x in self.r.values() if x['Id'] == args[-1])
            x['State'].update(Running=False, Status='exited')
            return ''
        if args[:2] == ['docker', 'logs']:
            role = next(k for k, x in self.r.items() if x['Id'] == args[-1])
            x = self.r[role]
            if self.legacy:
                return DATE + ' legacy process log'
            boot = {
                'type': 'adsurf_shutdown_v1',
                'event': 'startup',
                'signal': None,
                'role': role,
                'bootId': ('1' if role == 'api' else '2') * 8 + '-2222-4333-8444-555555555555',
                'release': COMMIT,
                'lanes': sorted(g.LANES[role]),
            }
            rows = [boot]
            if not x['State']['Running']:
                rows.append({**boot, 'event': 'shutdown', 'signal': 'SIGTERM', 'drained': True, 'pending': [], 'failed': []})
            return '\n'.join(DATE + ' ' + json.dumps(r) for r in rows)
        raise AssertionError(args)


class Transitions(unittest.TestCase):
    def test_new_to_new_drain_custody_before_switch_and_rollback_group(self):
        with tempfile.TemporaryDirectory() as d:
            for generation in ['old', 'new-rollback']:
                docker = Docker()
                result = g.drain_group(docker, Path(d) / generation, {r: 'sha256:' + 'd' * 64 for r in g.ROLES})
                self.assertEqual(result['phase'], 'drained')
                saved = json.loads((Path(d) / generation / 'shutdown.json').read_text())
                self.assertEqual(set(saved['accepted']), set(g.ROLES))
                self.assertEqual(len([x for x in docker.calls if x[:3] == ['docker', 'container', 'kill']]), 2)

    def test_startup_and_config_bind_actual_release(self):
        docker = Docker()
        proof = g.ready_group(docker, {r: 'sha256:' + 'd' * 64 for r in g.ROLES}, COMMIT)
        self.assertEqual(set(proof), set(g.ROLES))
        config = {'services': {r: {'environment': []} for r in g.ROLES}}
        g.configure_roles(config, COMMIT)
        self.assertEqual(config['services']['api']['environment']['TZ'], 'UTC')
        self.assertEqual(config['services']['worker']['environment']['STUDIO_RELEASE_ID'], COMMIT)
        with self.assertRaises(ValueError):
            g.ready_group(docker, {r: 'sha256:' + 'd' * 64 for r in g.ROLES}, 'b' * 40)

    def test_legacy_preflight_refuses_before_any_signal(self):
        with tempfile.TemporaryDirectory() as d:
            docker = Docker(legacy=True)
            with self.assertRaises(ValueError):
                g.drain_group(docker, d)
            self.assertFalse(any(x[:3] == ['docker', 'container', 'kill'] for x in docker.calls))


if __name__ == '__main__':
    unittest.main()
