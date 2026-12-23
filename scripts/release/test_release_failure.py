import copy, json, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
import release_transaction as r, owned_release_job as j, generation_shutdown as g
from test_group_transition import Docker, COMMIT


class Failures(unittest.TestCase):
    def summary(self):
        return {
            'type': 'adsurf_recovery_v1',
            'release': COMMIT,
            'cap': 10,
            'blocked': False,
            'lanes': {n: {'attempted': 0, 'completed': 0, 'failed': 0, 'integrityConflicts': 0, 'remainingEligible': 0, 'unknownRetained': 0} for n in ['llm', 'uncertain', 'invoice']},
        }

    def test_recovery_fresh_claim_blocked_then_expired_ready(self):
        first = self.summary()
        first['blocked'] = True
        first['lanes']['invoice']['remainingEligible'] = 1
        second = self.summary()
        second['lanes']['invoice'].update(attempted=1, completed=1)
        with (
            tempfile.TemporaryDirectory() as d,
            patch.object(j, 'execute', side_effect=[(json.dumps(first), {'state': {'ExitCode': 1}}), (json.dumps(second), {'state': {'ExitCode': 0}})]) as execute,
            patch.object(r.time, 'sleep') as sleep,
        ):
            out = r.recover_until_ready(None, None, d, COMMIT, 'image', 'project')
            self.assertFalse(out['blocked'])
            self.assertEqual(execute.call_count, 2)
            sleep.assert_called_once()

    def test_fresh_claim_cannot_silently_activate_after_deadline(self):
        first = self.summary()
        first['blocked'] = True
        first['lanes']['invoice']['remainingEligible'] = 1
        with (
            tempfile.TemporaryDirectory() as d,
            patch.object(j, 'execute', return_value=(json.dumps(first), {'state': {'ExitCode': 1}})),
            patch.object(r.time, 'monotonic', side_effect=[0, 0, 0, 661]),
            patch.object(r.time, 'sleep'),
        ):
            with self.assertRaises(ValueError):
                r.recover_until_ready(None, None, d, COMMIT, 'image', 'project')

    def test_strict_schema_counts(self):
        for mutate in [
            lambda x: x.update(cap=True),
            lambda x: x.update(blocked=0),
            lambda x: x['lanes']['llm'].update(extra=0),
            lambda x: x['lanes']['llm'].update(attempted=11),
            lambda x: x['lanes']['llm'].update(completed=1),
            lambda x: x['lanes']['llm'].update(remainingEligible=True),
            lambda x: x.update(blocked=True),
        ]:
            v = self.summary()
            mutate(v)
            with self.assertRaises(ValueError):
                r.accept_recovery(json.dumps(v), COMMIT)

    def test_ancestor_mount_and_executable_override_refuse_before_signal(self):
        for change in [{'Mounts': [{'Destination': '/'}]}, {'Mounts': [{'Destination': '/usr/local'}]}]:
            docker = Docker()
            docker.r['api'].update(change)
            with tempfile.TemporaryDirectory() as d:
                with self.assertRaises(ValueError):
                    g.drain_group(docker, d)
            self.assertFalse(any(x[:3] == ['docker', 'container', 'kill'] for x in docker.calls))

    def test_adopted_job_name_without_persisted_executable_identity_never_stopped(self):
        with tempfile.TemporaryDirectory() as d:
            record = {
                'name': 'adsurf-release-recovery-' + 'a' * 32,
                'job': 'recovery',
                'phase': 'creating',
                'expectedImage': 'sha256:' + '1' * 64,
                'entrypoint': ['node'],
                'command': ['/app/apps/api/dist/recovery-only.js'],
                'nonce': 'a' * 32,
                'createdAfter': '2026-11-17T00:00:00Z',
            }
            Path(d, 'recovery-custody.json').write_text(json.dumps(record))
            calls = []

            def call(args, **kw):
                calls.append(args)
                return json.dumps([{'Id': 'e' * 64, 'Name': '/' + record['name'], 'Image': 'sha256:' + '9' * 64, 'Config': {}, 'State': {'Running': True}}])

            with self.assertRaises(ValueError):
                j.close_pending(call, d)
            self.assertEqual(len(calls), 1)


class PartialStartup(unittest.TestCase):
    def test_missing_worker_still_drains_started_api(self):
        docker = Docker()
        old = {r: {'containerId': 'f' * 64, 'imageId': 'sha256:' + 'd' * 64, 'startedAt': '2026-11-17T08:00:00Z'} for r in g.ROLES}

        def call(args, **kw):
            if args[:3] == ['docker', 'container', 'ls']:
                return docker.r['api']['Id'] if 'api' in args[-1] else ''
            return docker(args, **kw)

        with tempfile.TemporaryDirectory() as d:
            result = g.close_partial_group(call, d, {r: 'sha256:' + 'd' * 64 for r in g.ROLES}, old)
            self.assertEqual(result['worker']['state'], 'absent')
            self.assertEqual(set(result['runningDrain']['accepted']), {'api'})

    def test_executed_failed_candidate_without_receipt_cannot_rollback(self):
        docker = Docker()
        docker.r['api']['State'].update(Running=False, Status='exited', ExitCode=1)
        old = {r: {'containerId': 'f' * 64, 'imageId': 'sha256:' + 'd' * 64, 'startedAt': '2026-11-17T08:00:00Z'} for r in g.ROLES}

        def call(args, **kw):
            if args[:3] == ['docker', 'container', 'ls']:
                return docker.r['api']['Id'] if 'api' in args[-1] else ''
            return docker(args, **kw)

        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(ValueError):
                g.close_partial_group(call, d, {r: 'sha256:' + 'd' * 64 for r in g.ROLES}, old)


if __name__ == '__main__':
    unittest.main()
