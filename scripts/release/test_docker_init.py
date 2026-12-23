import copy, hashlib, io, json, tarfile, unittest
from unittest.mock import patch
import generation_shutdown as g
import legacy_transition as legacy


class InitDocker:
    def __init__(self):
        self.binary = b'fixed synthetic init executable'
        self.calls = []
        self.diff = 'C /sbin\nA /sbin/docker-init\n'
        self.children = ['7 ', '7 ']
        self.wrapper = ['/sbin/docker-init', '--', 'docker-entrypoint.sh', 'node', 'dist/worker.js']
        self.child = ['node', 'dist/worker.js']
        self.running_binary = self.binary
        self.archive_kind = 'file'
        self.r = {
            'Id': 'b' * 64,
            'Name': '/adsurf-current-worker-1',
            'Image': legacy.LEGACY['worker']['image'],
            'Mounts': [],
            'HostConfig': {'Init': True},
            'Config': {'Cmd': ['node', 'dist/worker.js'], 'Entrypoint': ['docker-entrypoint.sh'], 'Labels': {'com.docker.compose.project': 'adsurf-current', 'com.docker.compose.service': 'worker'}},
            'State': {'Running': True},
        }

    def __call__(self, args, **kw):
        self.calls.append(args)
        if args[:3] == ['docker', 'container', 'diff']:
            return self.diff
        if args[:3] == ['docker', 'container', 'inspect']:
            return json.dumps([self.r])
        if args[:2] == ['docker', 'cp']:
            out = io.BytesIO()
            with tarfile.open(fileobj=out, mode='w') as t:
                n = tarfile.TarInfo('docker-init')
                n.size = 0
                if self.archive_kind == 'symlink':
                    n.type = tarfile.SYMTYPE
                    n.linkname = '/etc/passwd'
                    n.size = 0
                    t.addfile(n)
                else:
                    t.addfile(n, io.BytesIO(b''))
            return out.getvalue()
        if args[:2] == ['docker', 'exec']:
            path = args[-1]
            if path == '/proc/1/cmdline':
                return ('\0'.join(self.wrapper) + '\0').encode()
            if path == '/proc/7/cmdline':
                return ('\0'.join(self.child) + '\0').encode()
            if path == '/proc/1/exe':
                return self.running_binary
            if path == '/proc/1/task/1/children':
                return self.children.pop(0) if len(self.children) > 1 else self.children[0]
        raise AssertionError(args)


class InitTests(unittest.TestCase):
    def check(self, d, fn=g.assert_executable_diff):
        with (
            patch.object(g, 'DOCKER_INIT_SHA256', hashlib.sha256(b'fixed synthetic init executable').hexdigest()),
            patch.object(g.pathlib.Path, 'lstat', return_value=type('Stat', (), {'st_uid': 0, 'st_gid': 0, 'st_mode': 0o100755})()),
            patch.object(g.pathlib.Path, 'is_file', return_value=True),
            patch.object(g.pathlib.Path, 'is_symlink', return_value=False),
            patch.object(g.pathlib.Path, 'read_bytes', return_value=d.binary),
        ):
            return fn(d, d.r)

    def test_exact_daemon_init_with_other_non_executable_diff_passes(self):
        d = InitDocker()
        d.diff += 'C /var\nA /var/lib/owned-data\n'
        self.check(d)

    def test_legacy_init_preflight_passes(self):
        d = InitDocker()
        self.check(d, lambda call, r: legacy.inspect(call, 'worker'))

    def test_terminal_init_uses_copy_and_no_exec_or_start(self):
        d = InitDocker()
        d.r['State']['Running'] = False
        self.check(d)
        self.assertFalse(any(x[:2] == ['docker', 'exec'] or 'start' in x for x in d.calls))

    def test_tampered_file_or_running_executable_refuses(self):
        for field in ['binary', 'running_binary']:
            d = InitDocker()
            setattr(d, field, b'tampered')
            with self.assertRaises(ValueError):
                self.check(d)

    def test_no_init_or_nonboolean_refuses(self):
        for init in [None, False, 1, 'true']:
            d = InitDocker()
            d.r['HostConfig']['Init'] = init
            with self.assertRaises(ValueError):
                self.check(d)

    def test_extra_or_incomplete_diff_refuses(self):
        for diff in [
            'C /sbin\n',
            'A /sbin/docker-init\n',
            'C /sbin\nA /sbin/docker-init\nA /sbin/evil\n',
            'C /sbin\nA /sbin/docker-init\nC /app/apps/api/dist/worker.js\n',
            'C /sbin\nA /sbin/docker-init\nD /usr/local/bin/node\n',
            'C /sbin\nA /sbin/docker-init\nA /sbin/docker-init\n',
        ]:
            d = InitDocker()
            d.diff = diff
            with self.assertRaises(ValueError):
                self.check(d)

    def test_wrong_wrapper_child_or_ambiguous_changed_children_refuses(self):
        for attr, value in [
            ('wrapper', ['node', 'dist/worker.js']),
            ('child', ['node', 'dist/other.js']),
            ('children', ['7 8 ']),
            ('children', ['7 ', '8 ']),
            ('children', ['1 ']),
            ('children', ['07 ']),
        ]:
            d = InitDocker()
            setattr(d, attr, value)
            with self.assertRaises(ValueError):
                self.check(d)

    def test_symlink_archive_refuses(self):
        d = InitDocker()
        d.archive_kind = 'symlink'
        with self.assertRaises(ValueError):
            self.check(d)

    def test_normal_node_pid1_contract_retained(self):
        d = InitDocker()
        d.r['HostConfig']['Init'] = False
        d.wrapper = ['node', 'dist/worker.js']
        self.check(d, g.assert_runtime_process)
        d.wrapper = ['sh', '-c', 'node dist/worker.js']
        with self.assertRaises(ValueError):
            self.check(d, g.assert_runtime_process)

    def test_mount_and_env_still_rejected(self):
        for mutation in [{'Mounts': [{'Destination': '/sbin/docker-init'}]}, {'Config': {'Env': ['NODE_OPTIONS=--import=evil']}}]:
            d = InitDocker()
            d.r.update(mutation)
            with self.assertRaises(ValueError):
                g.assert_executable_config(d.r)


if __name__ == '__main__':
    unittest.main()
