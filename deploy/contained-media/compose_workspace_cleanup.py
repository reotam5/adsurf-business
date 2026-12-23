"""Offline-only primitive. Caller must enforce API/host quiescence and maintenance."""

import os, stat, re, shutil

_PATTERN = re.compile(r'^studio-compose-(?:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}-)?[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}[A-Za-z0-9_-]{6}$')


def clean_owned_offline(base, uid):
    if not shutil.rmtree.avoids_symlink_attacks:
        raise RuntimeError('safe deletion unavailable')
    b = os.lstat(base)
    if not stat.S_ISDIR(b.st_mode) or b.st_uid != uid or b.st_mode & 0o777 != 0o700:
        raise RuntimeError('unexpected base')
    removed = []
    skipped = []
    for name in os.listdir(base):
        p = os.path.join(base, name)
        s = os.lstat(p)
        if not _PATTERN.fullmatch(name) or not stat.S_ISDIR(s.st_mode) or s.st_uid != uid:
            skipped.append(name)
            continue
        try:
            shutil.rmtree(p)
        except Exception:
            raise RuntimeError('partial cleanup: removed=' + repr(removed) + '; failed=' + repr(name)) from None
        removed.append(name)
    return {'removed': removed, 'skipped': skipped}
