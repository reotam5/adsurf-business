import copy, json, tempfile, unittest
from pathlib import Path
import generation_shutdown as g

DATE = '2026-11-17T08:00:00Z'
BOOT = '11111111-2222-4333-8444-555555555555'
COMMIT = 'a' * 40


class ReceiverTests(unittest.TestCase):
    def fixture(self, role='api'):
        before = {'release': COMMIT, 'role': role, 'containerId': 'c' * 64, 'imageId': 'sha256:' + 'd' * 64, 'startedAt': DATE, 'state': {'Running': True, 'Status': 'running'}}
        after = copy.deepcopy(before)
        after['state'] = {'Running': False, 'Status': 'exited', 'ExitCode': 0, 'OOMKilled': False, 'FinishedAt': DATE}
        startup = {'type': 'adsurf_shutdown_v1', 'event': 'startup', 'signal': None, 'role': role, 'bootId': BOOT, 'release': COMMIT, 'lanes': sorted(g.LANES[role])}
        shutdown = {**startup, 'event': 'shutdown', 'signal': 'SIGTERM', 'drained': True, 'pending': [], 'failed': []}
        raw = '\n'.join(DATE + ' ' + json.dumps(x) for x in [startup, shutdown])
        return before, after, startup, shutdown, raw

    def test_valid_api_worker_generations(self):
        for role in g.ROLES:
            b, a, s, r, raw = self.fixture(role)
            self.assertEqual(g.verify_shutdown(b, a, raw)['boot'], s)

    def test_missing(self):
        b, a, s, r, _ = self.fixture()
        with self.assertRaises(ValueError):
            g.verify_shutdown(b, a, DATE + ' ' + json.dumps(s))

    def test_stale(self):
        b, a, s, r, raw = self.fixture()
        raw = raw.replace(DATE, '2026-11-16T08:00:00Z')
        with self.assertRaises(ValueError):
            g.verify_shutdown(b, a, raw)

    def test_wrong_generation(self):
        b, a, s, r, raw = self.fixture()
        a['containerId'] = 'e' * 64
        with self.assertRaises(ValueError):
            g.verify_shutdown(b, a, raw)

    def test_wrong_boot(self):
        b, a, s, r, raw = self.fixture()
        r['bootId'] = '99999999-2222-4333-8444-555555555555'
        with self.assertRaises(ValueError):
            g.verify_shutdown(b, a, '\n'.join(DATE + ' ' + json.dumps(x) for x in [s, r]))

    def test_pending_failed_or_missing_lane_refuses(self):
        for update in [{'pending': ['executor']}, {'failed': ['invoice']}, {'lanes': ['executor']}, {'drained': False}]:
            b, a, s, r, raw = self.fixture()
            r.update(update)
            with self.assertRaises(ValueError):
                g.verify_shutdown(b, a, '\n'.join(DATE + ' ' + json.dumps(x) for x in [s, r]))

    def test_exit_oom_refuses_even_valid_receipt(self):
        for update in [{'ExitCode': 137}, {'OOMKilled': True}, {'Running': True}]:
            b, a, s, r, raw = self.fixture()
            a['state'].update(update)
            with self.assertRaises(ValueError):
                g.verify_shutdown(b, a, raw)

    def test_legacy_exit_zero_no_receipt_is_not_proof(self):
        b, a, *_ = self.fixture()
        with self.assertRaises(ValueError):
            g.verify_shutdown(b, a, DATE + ' legacy worker stopped successfully')

    def test_duplicate_and_reordered_refuse(self):
        b, a, s, r, raw = self.fixture()
        for value in [raw + '\n' + DATE + ' ' + json.dumps(r), '\n'.join(DATE + ' ' + json.dumps(x) for x in [r, s])]:
            with self.assertRaises(ValueError):
                g.verify_shutdown(b, a, value)

    def test_startup_signal_duplicate_lanes_and_bad_timestamps_refuse(self):
        for update in [{'signal': 'SIGTERM'}, {'lanes': ['executor', 'invoice', 'http_and_registered_timers', 'executor']}, {'bootId': 'not-a-uuid'}]:
            b, a, boot, end, raw = self.fixture()
            boot.update(update)
            with self.assertRaises(ValueError):
                g.verify_shutdown(b, a, '\n'.join(DATE + ' ' + json.dumps(x) for x in [boot, end]))
        b, a, boot, end, raw = self.fixture()
        a['state']['FinishedAt'] = '2026-11-16T08:00:00Z'
        with self.assertRaises(ValueError):
            g.verify_shutdown(b, a, raw)

    def test_durable_receipt_roundtrip(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'receipt.json'
            g.persist(path, {'phase': 'drained'})
            self.assertEqual(json.loads(path.read_text()), {'phase': 'drained'})
            self.assertFalse(path.with_suffix('.json.pending').exists())


class RecoveryTests(unittest.TestCase):
    def test_unknown_retained_not_endless_block_but_conflicts_are(self):
        from release_transaction import accept_recovery

        result = {
            'type': 'adsurf_recovery_v1',
            'release': COMMIT,
            'cap': 10,
            'blocked': False,
            'lanes': {lane: {'attempted': 1, 'completed': 1, 'failed': 0, 'integrityConflicts': 0, 'remainingEligible': 0, 'unknownRetained': 2} for lane in ['llm', 'uncertain', 'invoice']},
        }
        self.assertEqual(accept_recovery(json.dumps(result), COMMIT), result)
        for field in ['failed', 'integrityConflicts', 'remainingEligible']:
            bad = copy.deepcopy(result)
            bad['lanes']['llm'][field] = 1
            with self.assertRaises(ValueError):
                accept_recovery(json.dumps(bad), COMMIT)


if __name__ == '__main__':
    unittest.main()
