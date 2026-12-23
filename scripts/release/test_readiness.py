"""Offline readiness timing, continuity, fail-fast and metadata regressions."""

import copy, importlib.util, json, pathlib, subprocess, unittest
from unittest.mock import patch
import generation_shutdown as g
from test_group_transition import Docker, COMMIT, DATE

spec = importlib.util.spec_from_file_location('metadata_receiver', pathlib.Path(__file__).with_name('server.py'))
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)
IMAGES = {r: 'sha256:' + 'd' * 64 for r in g.ROLES}


class Clock:
    def __init__(self):
        self.now = 0
        self.sleeps = []

    def __call__(self):
        return self.now

    def sleep(self, t):
        self.sleeps.append(t)
        self.now += t


class Readiness(unittest.TestCase):
    def run_ready(self, docker, clock):
        return g.ready_group(docker, IMAGES, COMMIT, timeout=1, poll_interval=0.25, clock=clock, sleep=clock.sleep)

    def test_delayed_one_and_both_receipts(self):
        for delayed in [{'api'}, {'worker'}, set(g.ROLES)]:
            docker = Docker()
            clock = Clock()
            seen = {r: 0 for r in g.ROLES}

            def call(args, **kw):
                if args[:2] == ['docker', 'logs']:
                    role = next(r for r, v in docker.r.items() if v['Id'] == args[-1])
                    seen[role] += 1
                    if role in delayed and seen[role] == 1:
                        return ''
                return docker(args, **kw)

            proof = self.run_ready(call, clock)
            self.assertEqual(set(proof), set(g.ROLES))
            self.assertEqual(clock.sleeps, [0.25])
            self.assertEqual(set(proof['api']['generation']), {'role', 'release', 'containerId', 'imageId', 'startedAt'})

    def test_timeout_shared_group_budget(self):
        docker = Docker()
        clock = Clock()

        def call(args, **kw):
            return '' if args[:2] == ['docker', 'logs'] else docker(args, **kw)

        with self.assertRaises(g.ReadinessError) as caught:
            self.run_ready(call, clock)
        self.assertEqual(caught.exception.code, 'STARTUP_TIMEOUT')
        self.assertEqual(clock.now, 1)

    def test_identity_changes_after_one_role_ready_refuse(self):
        for field, value in [('Id', 'e' * 64), ('Image', 'sha256:' + 'e' * 64), ('StartedAt', '2026-11-17T08:00:01Z'), ('Running', False)]:
            docker = Docker()
            clock = Clock()

            def call(args, **kw):
                if args[:2] == ['docker', 'logs'] and args[-1] == docker.r['worker']['Id'] and clock.now == 0:
                    return ''
                return docker(args, **kw)

            def sleep(t):
                clock.sleep(t)
                if field in ['StartedAt', 'Running']:
                    docker.r['api']['State'][field] = value
                else:
                    docker.r['api'][field] = value

            with self.assertRaises(ValueError):
                g.ready_group(call, IMAGES, COMMIT, timeout=1, poll_interval=0.25, clock=clock, sleep=sleep)

    def test_duplicate_invalid_and_wrong_role_fail_without_sleep(self):
        for mode in ['duplicate', 'invalid', 'role', 'malformed', 'release']:
            docker = Docker()
            clock = Clock()

            def call(args, **kw):
                raw = docker(args, **kw)
                if args[:2] != ['docker', 'logs']:
                    return raw
                if mode == 'duplicate':
                    return raw + '\n' + raw
                if mode == 'malformed':
                    return DATE + ' {"type":"adsurf_shutdown_v1", bad'
                row = json.loads(raw.split(' ', 1)[1])
                row.update({'bootId': 'bad'} if mode == 'invalid' else {'role': 'worker'} if mode == 'role' else {'release': 'b' * 40})
                return DATE + ' ' + json.dumps(row)

            with self.assertRaises(ValueError):
                self.run_ready(call, clock)
            self.assertEqual(clock.sleeps, [])

    def test_inventory_errors_not_retried(self):
        docker = Docker()
        clock = Clock()
        docker.r['api']['Config']['Cmd'] = ['sh']
        with self.assertRaises(ValueError):
            self.run_ready(docker, clock)
        self.assertFalse(clock.sleeps)

    def test_command_timeout_never_gets_full_independent_budget(self):
        clock = Clock()
        seen = []

        def call(args, **kwargs):
            seen.append(kwargs['timeout'])
            raise subprocess.TimeoutExpired(args, kwargs['timeout'], output='SECRET')

        with self.assertRaises(g.ReadinessError) as caught:
            self.run_ready(call, clock)
        self.assertEqual(caught.exception.code, 'STARTUP_TIMEOUT')
        self.assertEqual(seen, [1])

    def test_last_command_returning_at_deadline_never_succeeds(self):
        docker = Docker()
        clock = Clock()
        logged = []

        def call(args, **kwargs):
            raw = docker(args, **kwargs)
            if args[:2] == ['docker', 'logs']:
                logged.append(args[-1])
            if len(logged) == 2 and args[:3] == ['docker', 'container', 'diff'] and args[-1] == docker.r['worker']['Id']:
                clock.now = 1
            return raw

        with self.assertRaises(g.ReadinessError) as caught:
            self.run_ready(call, clock)
        self.assertEqual(caught.exception.code, 'STARTUP_TIMEOUT')

    def test_duplicate_on_already_ready_role_refuses(self):
        docker = Docker()
        clock = Clock()

        def call(args, **kwargs):
            raw = docker(args, **kwargs)
            if args[:2] == ['docker', 'logs']:
                if args[-1] == docker.r['worker']['Id'] and not clock.now:
                    return ''
                if args[-1] == docker.r['api']['Id'] and clock.now:
                    return raw + '\n' + raw
            return raw

        with self.assertRaises(g.ReadinessError) as caught:
            self.run_ready(call, clock)
        self.assertEqual(caught.exception.code, 'STARTUP_DUPLICATE')


class Metadata(unittest.TestCase):
    def test_diagnostic_write_and_channel_failure_never_escape(self):
        for fail_at in ['write', 'flush']:

            class BrokenChannel:
                def write(self, value):
                    if fail_at == 'write':
                        raise BrokenPipeError('SECRET')

                def flush(self):
                    if fail_at == 'flush':
                        raise BrokenPipeError('SECRET')

            def persist(*args):
                raise OSError('SECRET')

            with patch.object(server.sys, 'stderr', BrokenChannel()):
                self.assertFalse(server.diagnostic_write(persist, 'unused', {}))

    def test_secrets_and_unknown_codes_never_serialized(self):
        for error in [
            ValueError('SECRET'),
            RuntimeError('SECRET'),
            subprocess.CalledProcessError(2, ['SECRET'], output='SECRET', stderr='SECRET'),
            subprocess.TimeoutExpired(['SECRET'], 2, output='SECRET'),
            g.ReadinessError('SECRET', 'SECRET'),
            server.PhaseFailure('SECRET'),
        ]:
            data = server.failure_metadata('candidate_readiness', error, COMMIT, '123-1')
            self.assertNotIn('SECRET', json.dumps(data))
            self.assertEqual(data['phase'], 'candidate_readiness')

    def test_fixed_readiness_role_and_code(self):
        data = server.failure_metadata('candidate_readiness', g.ReadinessError('STARTUP_TIMEOUT', 'api'), COMMIT, '123-1')
        self.assertEqual(data['code'], 'STARTUP_TIMEOUT')
        self.assertEqual(data['role'], 'api')


if __name__ == '__main__':
    unittest.main()
