import copy, json, tempfile, unittest
from unittest.mock import patch
import legacy_transition as t


class Legacy:
    def __init__(self):
        self.calls = []
        self.r = {}
        self.source = {}
        for role, c in t.LEGACY.items():
            self.r[role] = {
                'Id': ('a' if role == 'api' else 'b') * 64,
                'Name': '/adsurf-current-' + role + '-1',
                'Image': c['image'],
                'Config': {'Cmd': c['cmd'], 'Entrypoint': ['docker-entrypoint.sh'], 'Labels': {'com.docker.compose.project': 'adsurf-current', 'com.docker.compose.service': role}},
                'State': {'Running': True, 'Status': 'running', 'StartedAt': '2026-11-17T08:00:00Z', 'ExitCode': 0, 'FinishedAt': '2026-11-17T08:00:00Z'},
            }

    def __call__(self, args, **kw):
        self.calls.append(args)
        if args[:3] == ['docker', 'container', 'diff']:
            return ''
        role = next(k for k, r in self.r.items() if args[-1] in [r['Id'], r['Name'][1:]] or (len(args) > 2 and args[2] == r['Id']))
        if args[:3] == ['docker', 'container', 'inspect']:
            return json.dumps([self.r[role]])
        if args[:2] == ['docker', 'exec']:
            return role.encode()
        if args[:3] == ['docker', 'container', 'stop']:
            self.r[role]['State'].update(Running=False, Status='exited', ExitCode=143)
            return ''
        raise AssertionError(args)


class Tests(unittest.TestCase):
    def test_legacy_to_recovery_is_not_graceful(self):
        import hashlib

        with tempfile.TemporaryDirectory() as d:
            docker = Legacy()
            allow = copy.deepcopy(t.LEGACY)
            for role in allow:
                allow[role]['entrySHA256'] = hashlib.sha256(role.encode()).hexdigest()
            with patch.object(t, 'LEGACY', allow):
                r = t.terminate_known_legacy(docker, d)
            self.assertIsNone(r['drained'])
            self.assertEqual(r['phase'], 'terminated_recovery_required')
            self.assertEqual([x[-1] for x in docker.calls if x[:3] == ['docker', 'container', 'stop']], ['a' * 64, 'b' * 64])

    def test_unknown_image_stops_before_signal(self):
        with tempfile.TemporaryDirectory() as d:
            docker = Legacy()
            docker.r['worker']['Image'] = 'sha256:' + 'f' * 64
            with self.assertRaises(ValueError):
                t.terminate_known_legacy(docker, d)
            self.assertFalse(any(x[:3] == ['docker', 'container', 'stop'] for x in docker.calls))

    def test_wrong_entry_hash_stops_before_signal(self):
        with tempfile.TemporaryDirectory() as d:
            docker = Legacy()
            with self.assertRaises(ValueError):
                t.terminate_known_legacy(docker, d)
            self.assertFalse(any(x[:3] == ['docker', 'container', 'stop'] for x in docker.calls))


if __name__ == '__main__':
    unittest.main()
