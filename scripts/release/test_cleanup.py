"""Finite cleanup checks with fake Docker only. No daemon or production effects."""

import copy, importlib.util, io, json, os, pathlib, sys, tempfile, unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('cleanup_receiver', pathlib.Path(__file__).with_name('server.py'))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
ID = lambda n: 'sha256:' + n * 64
CURRENT = 'a' * 40
INCOMING = 'b' * 40
OLD = 'c' * 40


def image(n='1', commit=OLD, service='api'):
    return {'Id': ID(n), 'RepoTags': ['adsurf-release-' + service + ':' + commit], 'Config': {'Labels': {'org.opencontainers.image.revision': commit, 'org.opencontainers.image.source': r.SOURCE}}}


class Selector(unittest.TestCase):
    def selected(self, x, protected=None):
        return r.old_release_image(x, INCOMING, CURRENT, protected or set())

    def test_owned_old_api(self):
        self.assertTrue(self.selected(image()))

    def test_owned_old_web(self):
        self.assertTrue(self.selected(image(service='web')))

    def test_current_commit_retained(self):
        self.assertFalse(self.selected(image(commit=CURRENT)))

    def test_incoming_commit_retained(self):
        self.assertFalse(self.selected(image(commit=INCOMING)))

    def test_current_id_retained(self):
        self.assertFalse(self.selected(image(), {ID('1')}))

    def test_unknown_source_retained(self):
        x = image()
        x['Config']['Labels']['org.opencontainers.image.source'] = 'https://example.invalid'
        self.assertFalse(self.selected(x))

    def test_revision_mismatch_retained(self):
        x = image()
        x['Config']['Labels']['org.opencontainers.image.revision'] = 'd' * 40
        self.assertFalse(self.selected(x))

    def test_labels_missing_retained(self):
        x = image()
        x['Config']['Labels'] = None
        self.assertFalse(self.selected(x))

    def test_dangling_retained(self):
        x = image()
        x['RepoTags'] = None
        self.assertFalse(self.selected(x))

    def test_multiple_tags_retained(self):
        x = image()
        x['RepoTags'].append('unknown:latest')
        self.assertFalse(self.selected(x))

    def test_worker_and_other_names_retained(self):
        for tag in ['adsurf-release-worker:' + OLD, 'postgres:16', 'caddy:2', 'evil-adsurf-release-api:' + OLD, 'adsurf-release-api:main']:
            x = image()
            x['RepoTags'] = [tag]
            self.assertFalse(self.selected(x))


class FakeDocker:
    def __init__(self):
        self.images = {ID('1'): image(), ID('2'): image('2', CURRENT, 'web'), ID('3'): image('3', OLD, 'web')}
        self.containers = {'d' * 64: ID('2')}
        self.calls = []
        self.removed = []
        self.on_protection = None
        self.protection_reads = 0

    def call(self, args, **kw):
        self.calls.append(args)
        if args[:3] == ['docker', 'container', 'ls']:
            self.protection_reads += 1
            if self.on_protection:
                self.on_protection(self)
            return '\n'.join(self.containers)
        if args[:3] == ['docker', 'image', 'ls']:
            return '\n'.join(self.images)
        if args[:3] == ['docker', 'container', 'inspect']:
            return json.dumps([{'Image': self.containers[args[-1]]}])
        if args[:3] == ['docker', 'image', 'inspect']:
            ref = args[-1]
            if ref == 'compose-worker':
                return json.dumps([image('4', CURRENT)])
            return json.dumps([self.images[ref]])
        if args[:4] == ['docker', 'image', 'rm', '--no-prune']:
            self.removed.append(args[-1])
            del self.images[args[-1]]
            return ''
        raise AssertionError(args)


class Inventory(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        (self.root / 'current.json').write_text(json.dumps({'commit': CURRENT, 'images': {'api': {'id': ID('8')}, 'web': {'id': ID('9')}}}))
        self.base = self.root / 'compose.yml'
        self.base.write_text('services:\n  worker:\n    image: compose-worker\n')
        self.fake = FakeDocker()
        self.stack = __import__('contextlib').ExitStack()
        self.stack.enter_context(patch.object(r, 'ROOT', self.root))
        self.stack.enter_context(patch.object(r, 'BASE', self.base))
        self.stack.enter_context(patch.object(r, 'call', side_effect=self.fake.call))

    def tearDown(self):
        self.stack.close()
        self.tmp.cleanup()

    def test_exact_id_no_force_no_parent_prune(self):
        r.cleanup_old_images(INCOMING)
        self.assertEqual(self.fake.removed, [ID('1'), ID('3')])
        self.assertEqual(self.fake.protection_reads, 3)

    def test_stopped_container_retained(self):
        self.fake.containers['e' * 64] = ID('1')
        r.cleanup_old_images(INCOMING)
        self.assertEqual(self.fake.removed, [ID('3')])

    def test_new_reference_before_delete_retained(self):
        def race(f):
            if f.protection_reads == 2:
                f.containers['e' * 64] = ID('1')

        self.fake.on_protection = race
        r.cleanup_old_images(INCOMING)
        self.assertEqual(self.fake.removed, [ID('3')])

    def test_retag_before_delete_retained(self):
        def race(f):
            if f.protection_reads == 2:
                f.images[ID('1')]['RepoTags'].append('unknown:latest')

        self.fake.on_protection = race
        r.cleanup_old_images(INCOMING)
        self.assertEqual(self.fake.removed, [ID('3')])

    def test_current_manifest_ids_protected(self):
        current = json.loads((self.root / 'current.json').read_text())
        current['images']['api']['id'] = ID('1')
        (self.root / 'current.json').write_text(json.dumps(current))
        r.cleanup_old_images(INCOMING)
        self.assertEqual(self.fake.removed, [ID('3')])

    def test_compose_not_running_image_protected(self):
        self.base.write_text('services:\n  api:\n    image: ' + ID('1') + '\n')
        r.cleanup_old_images(INCOMING)
        self.assertEqual(self.fake.removed, [ID('3')])

    def test_malformed_current_image_fails_before_remove(self):
        current = json.loads((self.root / 'current.json').read_text())
        current['images']['api']['id'] = 'mutable:latest'
        (self.root / 'current.json').write_text(json.dumps(current))
        with self.assertRaises(ValueError):
            r.cleanup_old_images(INCOMING)
        self.assertEqual(self.fake.removed, [])

    def test_unknown_manifest_fails_before_remove(self):
        (self.root / 'current.json').unlink()
        with self.assertRaises(FileNotFoundError):
            r.cleanup_old_images(INCOMING)
        self.assertEqual(self.fake.removed, [])

    def test_inventory_failure_aborts_before_remove(self):
        with patch.object(r, 'docker_ids', side_effect=RuntimeError('inventory unavailable')):
            with self.assertRaises(RuntimeError):
                r.cleanup_old_images(INCOMING)
        self.assertEqual(self.fake.removed, [])

    def test_remove_failure_aborts(self):
        original = self.fake.call

        def fail(args, **kw):
            if args[:3] == ['docker', 'image', 'rm']:
                raise RuntimeError('Docker refused')
            return original(args, **kw)

        with patch.object(r, 'call', side_effect=fail):
            with self.assertRaises(RuntimeError):
                r.cleanup_old_images(INCOMING)
        self.assertEqual(self.fake.removed, [])


class Admission(unittest.TestCase):
    def exercise(self, mode='deploy', enabled=True, used=False, oidc_error=False, cleanup_error=False, free=10 * 1024**3, rehearsal=False, disable_during_auth=False):
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d)
            if enabled:
                (root / 'ENABLED').touch()
            if used:
                (root / 'used-123-1').touch()
            events = []

            def cleanup(commit):
                self.assertTrue((root / 'used-123-1').is_file())
                events.append('cleanup')
                with open(root / 'release.lock', 'a') as other:
                    with self.assertRaises(BlockingIOError):
                        r.fcntl.flock(other, r.fcntl.LOCK_EX | r.fcntl.LOCK_NB)
                if cleanup_error:
                    raise RuntimeError('cleanup failure')

            def disk(path):
                events.append('disk')
                return type('Disk', (), {'free': free})()

            def receive(*args):
                events.append('receive')
                raise EOFError('test stop before unpack')

            def oidc(*args):
                events.append('oidc')
                if disable_during_auth:
                    (root / 'ENABLED').unlink()
                if oidc_error:
                    raise ValueError('invalid identity')
                return '123-1'

            stdin = type('Input', (), {'buffer': io.BytesIO(b'token\narchive')})()
            with (
                patch.object(r, 'ROOT', root),
                patch.object(r, 'verify_oidc', side_effect=oidc),
                patch.object(r, 'cleanup_old_images', side_effect=cleanup),
                patch.object(r.shutil, 'disk_usage', side_effect=disk),
                patch.object(r, 'receive', side_effect=receive),
                patch.object(sys, 'stdin', stdin),
                patch.dict(os.environ, {'SSH_ORIGINAL_COMMAND': mode + ' ' + INCOMING + ' ' + 'f' * 64, 'ADSURF_ROOT_REHEARSAL': '1' if rehearsal else '0'}),
            ):
                with self.assertRaises((EOFError, ValueError, RuntimeError, FileExistsError)):
                    r.main()
            return events, (root / 'used-123-1').is_file()

    def test_order_auth_marker_cleanup_disk_receive(self):
        self.assertEqual(self.exercise()[0], ['oidc', 'cleanup', 'disk', 'receive'])

    def test_disabled_no_delete(self):
        self.assertEqual(self.exercise(enabled=False)[0], [])

    def test_disable_during_auth_no_delete(self):
        self.assertEqual(self.exercise(disable_during_auth=True)[0], ['oidc'])

    def test_invalid_oidc_no_delete(self):
        self.assertEqual(self.exercise(oidc_error=True)[0], ['oidc'])

    def test_replay_no_delete(self):
        self.assertEqual(self.exercise(used=True)[0], ['oidc'])

    def test_low_space_after_cleanup_not_before(self):
        self.assertEqual(self.exercise(free=0)[0], ['oidc', 'cleanup', 'disk'])

    def test_cleanup_failure_consumed_no_receive(self):
        self.assertEqual(self.exercise(cleanup_error=True), (['oidc', 'cleanup'], True))

    def test_validate_never_cleans(self):
        self.assertEqual(self.exercise(mode='validate')[0], ['disk', 'receive'])

    def test_root_rehearsal_never_cleans(self):
        self.assertEqual(self.exercise(mode='validate', rehearsal=True)[0], ['disk', 'receive'])


if __name__ == '__main__':
    unittest.main()
