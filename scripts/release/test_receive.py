import unittest, tempfile, pathlib, io, hashlib, signal, os, time, subprocess, sys
from unittest.mock import patch
import server


class Receive(unittest.TestCase):
    def test_success_checksum_and_alarm_restored(self):
        with tempfile.TemporaryDirectory() as d:
            p = pathlib.Path(d) / 'bundle'
            prior = signal.getsignal(signal.SIGALRM)
            server.receive(io.BytesIO(b'abc'), p, hashlib.sha256(b'abc').hexdigest())
            self.assertEqual(p.read_bytes(), b'abc')
            self.assertEqual(signal.getitimer(signal.ITIMER_REAL), (0, 0))
            self.assertEqual(signal.getsignal(signal.SIGALRM), prior)

    def test_checksum_failure_and_size_cap_restore_alarm(self):
        for cap in [2, 100]:
            with self.subTest(cap=cap), tempfile.TemporaryDirectory() as d, patch.object(server, 'LIMIT', cap):
                with self.assertRaises(ValueError):
                    server.receive(io.BytesIO(b'abc'), pathlib.Path(d) / 'bundle', '0' * 64)
                self.assertEqual(signal.getitimer(signal.ITIMER_REAL), (0, 0))

    def test_existing_alarm_refused_without_replacing_owner(self):
        signal.setitimer(signal.ITIMER_REAL, 20)
        try:
            with tempfile.TemporaryDirectory() as d:
                with self.assertRaisesRegex(ValueError, 'Existing receive alarm'):
                    server.receive(io.BytesIO(), pathlib.Path(d) / 'bundle', '0' * 64)
                self.assertFalse((pathlib.Path(d) / 'bundle').exists())
                self.assertGreater(signal.getitimer(signal.ITIMER_REAL)[0], 19)
        finally:
            signal.setitimer(signal.ITIMER_REAL, 0)

    def test_actual_open_stalled_pipe_unwinds_temp_and_lock(self):
        with tempfile.TemporaryDirectory() as d:
            code = """import server,os,pathlib,tempfile,fcntl,signal,sys
root=pathlib.Path(sys.argv[1]);r,w=os.pipe();server.RECEIVE_TICK_SECONDS=.03;server.RECEIVE_IDLE_SECONDS=.12;server.RECEIVE_TOTAL_SECONDS=1
try:
 with open(root/'lock','a')as f:
  fcntl.flock(f,fcntl.LOCK_EX)
  with tempfile.TemporaryDirectory(dir=root,prefix='incoming-')as td:
   with os.fdopen(r,'rb')as stream:server.receive(stream,pathlib.Path(td)/'bundle','0'*64)
except TimeoutError:
 assert not list(root.glob('incoming-*')) and signal.getitimer(signal.ITIMER_REAL)==(0,0)
 with open(root/'lock','r')as f:fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
 print('OWNED_RECEIVE_CLOSED')
finally:os.close(w)
"""
            r = subprocess.run([sys.executable, '-c', code, d], cwd=pathlib.Path(__file__).parent, capture_output=True, text=True, timeout=3)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn('OWNED_RECEIVE_CLOSED', r.stdout)
            self.assertIn('RELEASE_RECEIVE_PROGRESS 0', r.stderr)

    def test_total_deadline_stops_even_progressing_input(self):
        class Slow:
            def read(self, n):
                time.sleep(0.035)
                return b'a'

        with (
            tempfile.TemporaryDirectory() as d,
            patch.object(server, 'RECEIVE_TICK_SECONDS', 0.02),
            patch.object(server, 'RECEIVE_IDLE_SECONDS', 1),
            patch.object(server, 'RECEIVE_TOTAL_SECONDS', 0.12),
        ):
            with self.assertRaisesRegex(TimeoutError, 'total deadline'):
                server.receive(Slow(), pathlib.Path(d) / 'bundle', '0' * 64)
        self.assertEqual(signal.getitimer(signal.ITIMER_REAL), (0, 0))


if __name__ == '__main__':
    unittest.main()
