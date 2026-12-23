import hashlib, importlib.util, io, os, pathlib, re, tarfile, tempfile, time, unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('server', pathlib.Path(__file__).with_name('server.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class ServerTests(unittest.TestCase):
    def test_only_fixed_commands(self):
        for x in ['bash', 'deploy main abc', 'deploy ' + 'a' * 40 + ' ' + 'b' * 64 + '; id', 'validate ../../x x']:
            self.assertIsNone(m.COMMAND.fullmatch(x))
        self.assertTrue(m.COMMAND.fullmatch('validate ' + 'a' * 40 + ' ' + 'b' * 64))

    def test_transport_corruption(self):
        with tempfile.TemporaryDirectory() as t:
            with self.assertRaises(ValueError):
                m.receive(io.BytesIO(b'abc'), pathlib.Path(t) / 'bundle', '0' * 64)

    def test_path_traversal_rejected(self):
        with tempfile.TemporaryDirectory() as t:
            p = pathlib.Path(t) / 'bad.tar'
            with tarfile.open(p, 'w') as tar:
                x = tarfile.TarInfo('../../escape')
                x.size = 1
                tar.addfile(x, io.BytesIO(b'x'))
            with self.assertRaises(ValueError):
                m.unpack(p, pathlib.Path(t))

    def test_symlink_rejected(self):
        with tempfile.TemporaryDirectory() as t:
            p = pathlib.Path(t) / 'bad.tar'
            with tarfile.open(p, 'w') as tar:
                for name in ['api.tar.gz', 'manifest.json', 'web.tar.gz']:
                    x = tarfile.TarInfo(name)
                    x.type = tarfile.SYMTYPE
                    x.linkname = '/etc/passwd'
                    tar.addfile(x)
            with self.assertRaises(ValueError):
                m.unpack(p, pathlib.Path(t))


class KeepaliveTests(unittest.TestCase):
    def tearDown(self):
        m.stop_phase_keepalive()
        m._KEEPALIVE['state'][0] = 'working'

    def capture(self, run):
        r, w = os.pipe()
        saved = os.dup(2)
        os.dup2(w, 2)
        os.close(w)
        try:
            run()
        finally:
            os.dup2(saved, 2)
            os.close(saved)
        os.set_blocking(r, False)
        data = b''
        try:
            while True:
                chunk = os.read(r, 65536)
                if not chunk:
                    break
                data += chunk
        except BlockingIOError:
            pass
        os.close(r)
        return data.decode()

    def test_emits_only_fixed_vocabulary(self):
        def run():
            with patch.object(m, 'PHASE_KEEPALIVE_SECONDS', 0.02):
                m._KEEPALIVE['state'][0] = 'verify'
                worker = m.start_phase_keepalive()
                time.sleep(0.11)
                m.stop_phase_keepalive()
                worker.join(1)
            self.assertFalse(worker.is_alive())

        lines = [x for x in self.capture(run).splitlines() if x]
        self.assertGreaterEqual(len(lines), 2)
        pattern = re.compile('RELEASE_PHASE (' + '|'.join(sorted(m.KEEPALIVE_PHASES)) + ')')
        for line in lines:
            self.assertTrue(pattern.fullmatch(line), line)
        self.assertIn('RELEASE_PHASE verify', lines)

    def test_unknown_phase_degrades_to_working(self):
        def run():
            with patch.object(m, 'PHASE_KEEPALIVE_SECONDS', 0.02):
                m._KEEPALIVE['state'][0] = 'dynamic-garbage-not-a-phase'
                worker = m.start_phase_keepalive()
                time.sleep(0.07)
                m.stop_phase_keepalive()
                worker.join(1)

        lines = [x for x in self.capture(run).splitlines() if x]
        self.assertTrue(lines)
        for line in lines:
            self.assertEqual(line, 'RELEASE_PHASE working')

    def test_stop_ends_emission(self):
        with patch.object(m, 'PHASE_KEEPALIVE_SECONDS', 0.02):
            worker = m.start_phase_keepalive()
            time.sleep(0.06)
            m.stop_phase_keepalive()
            worker.join(1)
        self.assertFalse(worker.is_alive())
        self.assertTrue(m._KEEPALIVE['stop'].is_set())

    def test_no_start_means_stop_is_a_noop(self):
        m._KEEPALIVE['stop'] = None
        m.stop_phase_keepalive()
        self.assertIsNone(m._KEEPALIVE['stop'])


if __name__ == '__main__':
    unittest.main()
