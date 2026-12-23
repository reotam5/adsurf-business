"""Whole receiver with fake Docker/health/OIDC, concrete receipt parsers."""

import contextlib, hashlib, importlib.util, io, json, os, pathlib, subprocess, sys, tarfile, tempfile, unittest, copy
import yaml, owned_release_job, generation_shutdown
from unittest.mock import patch

HERE = pathlib.Path(__file__).parent
sys.path.insert(0, str(HERE))
spec = importlib.util.spec_from_file_location('receiver_flow', HERE / 'server.py')
receiver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(receiver)
DATE = '2026-11-17T08:00:00Z'
NEW = 'a' * 40
OLD = 'b' * 40
IMAGE = 'sha256:' + '1' * 64
WEB = 'sha256:' + '2' * 64
OLDIMAGE = 'sha256:' + '9' * 64


class Flow(unittest.TestCase):
    def exercise(self, legacy=False, failed_health=False, failure=None, rollback_failure=False, metadata_failure=None):
        import legacy_transition

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            state = root / 'state'
            state.mkdir()
            (state / 'ENABLED').touch()
            base = root / 'compose.yml'
            config = {
                'services': {role: {'image': OLDIMAGE, 'volumes': [], 'environment': {}, 'command': ['node', 'dist/worker.js'] if role == 'worker' else None} for role in ['api', 'web', 'worker']}
            }
            if legacy:
                for role in ['api', 'worker']:
                    config['services'][role]['image'] = legacy_transition.LEGACY[role]['image']
            base.write_text(yaml.safe_dump(config))
            images = {}
            for role in ['api', 'web']:
                data = role.encode()
                (root / (role + '.tar.gz')).write_bytes(data)
                images[role] = {'file': role + '.tar.gz', 'sha256': hashlib.sha256(data).hexdigest(), 'id': IMAGE if role == 'api' else WEB}
            manifest = {
                'schema': 1,
                'commit': NEW,
                'images': images,
                'scope': {'services': ['api', 'web'], 'schema': 'verify-predecessors-install-del-recover', 'worker': {'service': 'worker', 'image': 'api', 'command': ['node', 'dist/worker.js']}},
            }
            (root / 'manifest.json').write_text(json.dumps(manifest))
            buf = io.BytesIO()
            with tarfile.open(fileobj=buf, mode='w') as t:
                for name in ['manifest.json', 'api.tar.gz', 'web.tar.gz']:
                    t.add(root / name, arcname=name)
            body = buf.getvalue()
            if failure == 'disabled':
                (state / 'ENABLED').unlink()
            digest = hashlib.sha256(body).hexdigest()
            calls = []
            current = {}
            jobs = {}

            def group(new=False):
                for i, role in enumerate(['api', 'worker', 'web']):
                    im = (IMAGE if role != 'web' else WEB) if new else config['services'][role]['image']
                    current[role] = {
                        'Id': str(i + 1 if not new else i + 4) * 64,
                        'Name': '/adsurf-current-' + role + '-1',
                        'Image': im,
                        'Config': {
                            'Cmd': ['node', 'dist/' + ('worker.js' if role == 'worker' else 'node-studio-server.js')],
                            'Entrypoint': ['docker-entrypoint.sh'],
                            'Labels': {'com.docker.compose.project': 'adsurf-current', 'com.docker.compose.service': role},
                        },
                        'State': {'Running': True, 'Status': 'running', 'StartedAt': DATE, 'FinishedAt': DATE, 'ExitCode': 0, 'OOMKilled': False},
                    }

            group()

            def find(ref):
                return next(v for v in [*current.values(), *jobs.values()] if ref in [v['Id'], v['Name'][1:]])

            def call(args, **kwargs):
                calls.append(args)
                if failure == 'preflight' and 'config' in args:
                    raise ValueError('compose preflight rejected')
                if failure == 'partial-drain' and args[:3] == ['docker', 'container', 'kill'] and args[-1] == '2' * 64:
                    raise ValueError('worker signal failed')
                if args[:2] == ['docker', 'load']:
                    return ''
                if args[:3] == ['docker', 'image', 'inspect']:
                    im = args[-1]
                    im = IMAGE if im.startswith('adsurf-release-api:') else WEB if im.startswith('adsurf-release-web:') else im
                    return json.dumps(
                        [
                            {
                                'Id': im,
                                'Architecture': 'amd64',
                                'RootFS': {'Layers': ['unexpected'] if failure == 'loaded_layers' else []},
                                'Config': {'Labels': {'org.opencontainers.image.revision': NEW if im in [IMAGE, WEB] else OLD}},
                            }
                        ]
                    )
                if args[:2] == ['docker', 'inspect'] or args[:3] == ['docker', 'container', 'inspect']:
                    return json.dumps([find(args[-1])])
                if args[:3] == ['docker', 'container', 'diff']:
                    return ''
                if args[:2] == ['docker', 'exec']:
                    x = find(args[2])
                    return '\0'.join(x['Config']['Cmd']) + '\0' if args[-1] == '/proc/1/cmdline' else b'legacy-entry'
                if args[:3] in [['docker', 'container', 'stop'], ['docker', 'container', 'kill']]:
                    find(args[-1])['State'].update(Running=False, Status='exited')
                    return ''
                if args[:3] == ['docker', 'container', 'wait']:
                    return '0'
                if args[:2] == ['docker', 'logs']:
                    if failure == 'missing-receipt':
                        return ''
                    x = find(args[-1])
                    # A crash-looping candidate dies before writing any startup receipt.
                    if failure == 'candidate-crashloop' and x['Image'] == IMAGE:
                        return ''
                    role = x['Config']['Labels']['com.docker.compose.service']
                    boot = {
                        'type': 'adsurf_shutdown_v1',
                        'event': 'startup',
                        'signal': None,
                        'role': role,
                        'bootId': '11111111-2222-4333-8444-555555555555',
                        'release': NEW if x['Image'] == IMAGE else OLD,
                        'lanes': ['executor'] if role == 'worker' else ['executor', 'invoice', 'http_and_registered_timers'],
                    }
                    rows = [boot]
                    if not x['State']['Running']:
                        rows.append({**boot, 'event': 'shutdown', 'signal': 'SIGTERM', 'drained': True, 'pending': [], 'failed': []})
                    return '\n'.join(DATE + ' ' + json.dumps(x) for x in rows)
                if args[:3] == ['docker', 'container', 'rm']:
                    jobs.pop(next(k for k, v in jobs.items() if v['Id'] == args[-1]))
                    return ''
                if args[:3] == ['docker', 'container', 'ls']:
                    if args[-1].startswith('name='):
                        name = args[-1][7:-1]
                        return next((v['Id'] for v in current.values() if v['Name'][1:] == name), '')
                    return ''
                if args[:2] == ['docker', 'compose']:
                    if 'config' in args:
                        return ''
                    if 'up' in args:
                        cfg = yaml.safe_load(base.read_text())
                        group(cfg['services']['api']['image'] == IMAGE)
                        return ''
                    if 'run' in args:
                        name = args[args.index('--name') + 1]
                        entry = args[-1] if not args[-1].startswith('--database=') else args[-2]
                        jobs[name] = {
                            'Id': 'e' * 64,
                            'Name': '/' + name,
                            'Image': IMAGE,
                            'Created': '2099-01-01T00:00:00Z',
                            'Config': {
                                'Labels': {'adsurf.release-job': args[args.index('--label') + 1].split('=', 1)[1]},
                                'Entrypoint': ['node'],
                                'Cmd': [entry] + (['--database=adsurf_current'] if entry.endswith(('install-del-release-schema.mjs', 'install-ved-upgrade-schema.mjs')) else []),
                            },
                            'State': {'Running': False, 'Status': 'exited', 'ExitCode': 0, 'OOMKilled': False},
                        }
                        if entry.endswith('install-del-release-schema.mjs'):
                            return 'DEL_SCHEMA_INSTALLED\n'
                        if entry.endswith('install-ved-upgrade-schema.mjs'):
                            if failure == 'ved-upgrade':
                                raise subprocess.CalledProcessError(1, args)
                            return 'VED_UPGRADE_INSTALLED\n'
                        return json.dumps(
                            {
                                'type': 'adsurf_recovery_v1',
                                'release': NEW,
                                'cap': 10,
                                'blocked': False,
                                'lanes': {
                                    r: {'attempted': 0, 'completed': 0, 'failed': 0, 'integrityConflicts': 0, 'remainingEligible': 0, 'unknownRetained': 1} for r in ['llm', 'uncertain', 'invoice']
                                },
                            }
                        )
                raise AssertionError(args)

            inp = type('Input', (), {'buffer': io.BytesIO(b'token\n' + body)})()
            allow = copy.deepcopy(legacy_transition.LEGACY)
            for role in allow:
                allow[role]['entrySHA256'] = hashlib.sha256(b'legacy-entry').hexdigest()

            def identity(_p, role, _c, image):
                return 'adsurf-release-' + role + ':' + NEW, {image}, {'rootfs': {'diff_ids': []}}

            original_persist = generation_shutdown.persist

            def persist(path, value):
                if pathlib.Path(path).name == metadata_failure:
                    raise OSError('SECRET IO FAILURE')
                return original_persist(path, value)

            patches = [
                patch.object(generation_shutdown, 'persist', side_effect=persist),
                patch.object(owned_release_job, 'close_pending', side_effect=ValueError('SECRET') if rollback_failure else owned_release_job.close_pending),
                patch.object(receiver, 'ROOT', state),
                patch.object(receiver, 'BASE', base),
                patch.object(receiver, 'call', side_effect=call),
                patch.object(receiver, 'verify_oidc', return_value='123-1'),
                patch.object(receiver, 'schema_check', side_effect=ValueError('predecessor mismatch') if failure == 'schema' else None),
                patch.object(receiver, 'cleanup_old_images'),
                patch.object(receiver, 'healthy', side_effect=[False, True] if failed_health else [True]),
                patch.object(receiver.shutil, 'disk_usage', return_value=type('Disk', (), {'free': 10 * 1024**3})()),
                patch('archive.identity', side_effect=identity),
                patch.object(legacy_transition, 'LEGACY', allow),
                patch.object(sys, 'stdin', inp),
                patch.dict(os.environ, {'SSH_ORIGINAL_COMMAND': 'deploy ' + NEW + ' ' + digest}),
            ]
            if failure == 'candidate-crashloop':
                patches.append(patch.object(generation_shutdown, 'ready_group', side_effect=generation_shutdown.ReadinessError('GENERATION_CHANGED', 'api')))
            with contextlib.ExitStack() as stack:
                for patcher in patches:
                    stack.enter_context(patcher)
                if failed_health or failure:
                    with self.assertRaises((RuntimeError, ValueError)):
                        receiver.main()
                else:
                    receiver.main()
            transactions = [p for p in state.iterdir() if p.is_dir()]
            if metadata_failure == 'rollback-failure.json':
                transaction = transactions[0]
                self.assertTrue((state / 'WORKER_ACTIVATION_STOP').exists())
                self.assertTrue((transaction / 'failure.json').exists())
                self.assertFalse((transaction / 'rollback-failure.json').exists())
                self.assertFalse((transaction / 'result').exists())
                self.assertEqual(current['api']['Image'], IMAGE)
                return calls
            if metadata_failure:
                transaction = transactions[0]
                self.assertEqual((transaction / 'result').read_text(), 'ROLLED_BACK\n')
                self.assertTrue((state / 'WORKER_ACTIVATION_STOP').exists())
                self.assertEqual(current['api']['Image'], OLDIMAGE)
                self.assertTrue(current['api']['State']['Running'])
                self.assertFalse((transaction / metadata_failure).exists())
                self.assertTrue((transaction / ('rollback.json' if metadata_failure == 'failure.json' else 'failure.json')).exists())
                return calls
            if failed_health:
                saved = json.loads((transactions[0] / 'failure.json').read_text())
                self.assertEqual(saved['phase'], 'public_health')
                self.assertEqual(saved['code'], 'PUBLIC_HEALTH_FAILED')
                if rollback_failure:
                    metadata = json.loads((transactions[0] / 'rollback-failure.json').read_text())
                    self.assertEqual(metadata['phase'], 'close_pending')
                    self.assertNotIn('SECRET', json.dumps(metadata))
                    self.assertTrue((state / 'WORKER_ACTIVATION_STOP').exists())
                    self.assertFalse((transactions[0] / 'rollback.json').exists())
                    return calls
                self.assertEqual(json.loads((transactions[0] / 'rollback.json').read_text())['result'], 'RESTORED')
            if failure == 'partial-drain':
                self.assertEqual(json.loads((transactions[0] / 'failure.json').read_text())['phase'], 'old_close')
            if failure == 'ved-upgrade':
                transaction = transactions[0]
                self.assertEqual(json.loads((transaction / 'failure.json').read_text())['phase'], 'ved_upgrade')
                self.assertEqual((transaction / 'result').read_text(), 'ROLLED_BACK\n')
                self.assertEqual(current['api']['Image'], OLDIMAGE)
                self.assertFalse((state / 'WORKER_ACTIVATION_STOP').exists())
                return calls
            if failure == 'candidate-crashloop':
                transaction = transactions[0]
                self.assertEqual(json.loads((transaction / 'failure.json').read_text())['phase'], 'candidate_readiness')
                closure = json.loads((transaction / 'new-before-rollback' / 'partial-closure.json').read_text())
                for role in ['api', 'worker']:
                    self.assertEqual(closure[role]['state'], 'new_terminated_ungraceful')
                    self.assertIs(closure[role]['proof']['graceful'], False)
                self.assertEqual((transaction / 'result').read_text(), 'ROLLED_BACK\n')
                self.assertEqual(current['api']['Image'], OLDIMAGE)
                self.assertTrue(current['api']['State']['Running'])
                self.assertFalse((state / 'WORKER_ACTIVATION_STOP').exists())
                return calls
            if failure:
                self.assertFalse(any('up' in x or 'run' in x for x in calls))
                return calls
            self.assertFalse((state / 'WORKER_ACTIVATION_STOP').exists())
            run = [x for x in calls if 'run' in x and x[:2] == ['docker', 'compose']]
            self.assertEqual(len(run), 3)
            self.assertFalse(jobs)
            return calls

    def test_rollback_failure_diagnostic_io_keeps_primary_and_interlock(self):
        self.exercise(failed_health=True, rollback_failure=True, metadata_failure='rollback-failure.json')

    def test_primary_diagnostic_io_does_not_bypass_rollback(self):
        self.exercise(failed_health=True, metadata_failure='failure.json')

    def test_rollback_diagnostic_io_keeps_interlock(self):
        self.exercise(failed_health=True, metadata_failure='rollback.json')

    def test_primary_survives_rollback_failure(self):
        self.exercise(failed_health=True, rollback_failure=True)

    def test_partial_drain_never_blindly_restarts(self):
        self.exercise(failure='partial-drain')

    def test_missing_receipt_never_signals_or_runs(self):
        self.exercise(failure='missing-receipt')

    def test_compose_preflight_failure_before_mutation(self):
        self.exercise(failure='preflight')

    def test_predecessor_failure_before_load(self):
        self.exercise(failure='schema')

    def test_disabled_before_receive(self):
        self.exercise(failure='disabled')

    def test_loaded_layers_wrong(self):
        self.exercise(failure='loaded_layers')

    def test_new_to_new(self):
        self.exercise()

    def test_legacy_to_new(self):
        self.exercise(legacy=True)

    def test_new_health_failure_drains_then_rollback(self):
        self.exercise(failed_health=True)

    def test_ved_upgrade_failure_rolls_back_before_candidate(self):
        self.exercise(failure='ved-upgrade')

    def test_crash_looping_candidate_force_closed_then_restored(self):
        self.exercise(failure='candidate-crashloop')


if __name__ == '__main__':
    unittest.main()
