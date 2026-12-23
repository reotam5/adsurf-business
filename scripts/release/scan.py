#!/usr/bin/env python3
"""Fail closed on credential files and common literal secrets in tracked code."""

import pathlib, re, subprocess, sys

files = subprocess.check_output(['git', 'ls-files', '-z']).decode().split('\0')
bad = []
patterns = [
    re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----'),
    re.compile(rb'(?<![A-Za-z0-9])(?:sk_live_|sk_test_|rk_live_|rk_test_)[A-Za-z0-9]{16,}'),
    re.compile(rb'gh[pousr]_[A-Za-z0-9]{30,}'),
    re.compile(rb'github_pat_[A-Za-z0-9_]{40,}'),
]
for name in filter(None, files):
    p = pathlib.Path(name)
    if p.name.startswith('.env') and p.name not in ['.env.example', '.env.template']:
        bad.append((name, 'environment file'))
        continue
    if p.suffix.lower() in ['.pem', '.p12', '.pfx', '.key'] or 'id_rsa' == p.name or 'id_ed25519' == p.name:
        bad.append((name, 'private credential file'))
        continue
    if p.is_file():
        data = p.read_bytes()
        if any(pattern.search(data) for pattern in patterns):
            bad.append((name, 'literal secret pattern'))
if bad:
    for name, why in bad:
        print('REJECTED', name, why)
    sys.exit(1)
print('TRACKED_SECRET_PATTERNS_CLEAR')
