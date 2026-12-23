import copy, hashlib, importlib.util, json, pathlib, tempfile, unittest

spec = importlib.util.spec_from_file_location('manifest', pathlib.Path(__file__).with_name('manifest.py'))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class BundleTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.temp.name)
        self.m = {
            'schema': 1,
            'commit': 'a' * 40,
            'scope': {'services': ['api', 'web'], 'schema': 'verify-predecessors-install-del-recover', 'worker': {'service': 'worker', 'image': 'api', 'command': ['node', 'dist/worker.js']}},
            'images': {},
        }
        for s in mod.SERVICES:
            (self.root / (s + '.tar.gz')).write_bytes(b'image-' + s.encode())
            self.m['images'][s] = {'file': s + '.tar.gz', 'sha256': mod.digest(self.root / (s + '.tar.gz')), 'id': 'sha256:' + 'b' * 64}
        self.save()

    def tearDown(self):
        self.temp.cleanup()

    def save(self):
        (self.root / 'manifest.json').write_text(json.dumps(self.m))

    def test_valid(self):
        self.assertEqual(mod.verify(self.root)['commit'], 'a' * 40)

    def test_corrupt(self):
        (self.root / 'api.tar.gz').write_bytes(b'changed')
        with self.assertRaises(ValueError):
            mod.verify(self.root)

    def test_path_traversal(self):
        self.m['images']['api']['file'] = '../../etc/passwd'
        self.save()
        with self.assertRaises(ValueError):
            mod.verify(self.root)

    def test_missing_service(self):
        del self.m['images']['web']
        self.save()
        with self.assertRaises(ValueError):
            mod.verify(self.root)

    def test_wrong_scope(self):
        self.m['scope']['schema'] = 'apply'
        self.save()
        with self.assertRaises(ValueError):
            mod.verify(self.root)

    def test_short_commit(self):
        self.m['commit'] = 'abc123'
        self.save()
        with self.assertRaises(ValueError):
            mod.verify(self.root)

    def test_mutable_tag(self):
        self.m['images']['api']['id'] = 'adsurf-api:latest'
        self.save()
        with self.assertRaises(ValueError):
            mod.verify(self.root)

    def test_extra_fields(self):
        self.m['deploy_command'] = 'arbitrary'
        self.save()
        with self.assertRaises(ValueError):
            mod.verify(self.root)


if __name__ == '__main__':
    unittest.main()
