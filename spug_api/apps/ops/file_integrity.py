"""Bounded Linux file snapshots. Only approved paths and SHA-256 digests leave the host."""
import hashlib
import json
import os
import re
import signal
import stat
from contextlib import contextmanager


SCOPES = {
    'ssh_files': (('/root/.ssh/authorized_keys', None, ()), ('/etc/ssh/sshd_config', None, ()),
                  ('/etc/ssh/sshd_config.d', 0, ('.conf',))),
    'startup_files': (('/etc/crontab', None, ()), ('/etc/cron.d', 0, ()),
                      ('/etc/systemd/system', 1, ('.service', '.timer', '.conf'))),
    'web_files': (('/var/www', 2, ('.php', '.phtml', '.phar', '.js', '.html')),
                  ('/www/wwwroot', 2, ('.php', '.phtml', '.phar', '.js', '.html'))),
}
MAX_FILES = 64
MAX_ENTRIES = 800
MAX_FILE_BYTES = 1024 * 1024
MAX_SCOPE_BYTES = 16 * MAX_FILE_BYTES
MAX_PATH = 180
NAME = re.compile(r'[A-Za-z0-9_.@+-]{1,100}\Z')
HEX = re.compile(r'[0-9a-f]{64}\Z')


def allowed_file(path, rules):
    if type(path) is not str or len(path) > MAX_PATH:
        return False
    for root, depth, suffixes in rules:
        if depth is None:
            if path == root:
                return True
        elif path.startswith(root + '/'):
            parts = path[len(root) + 1:].split('/')
            if (len(parts) <= depth + 1 and
                    all(NAME.fullmatch(part) and part not in ('.', '..') for part in parts) and
                    (not suffixes or parts[-1].lower().endswith(suffixes))):
                return True
    return False


@contextmanager
def directory(path):
    if not os.path.isabs(path):
        raise ValueError('absolute path required')
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    handle = os.open('/', flags)
    try:
        for piece in path.split('/')[1:]:
            if not piece:
                continue
            child = os.open(piece, flags, dir_fd=handle)
            os.close(handle)
            handle = child
        yield handle
    finally:
        os.close(handle)


def collect_scope(rules):
    files = {}
    complete = True
    visited = 0
    bytes_read = 0

    def snapshot(handle, name, path):
        nonlocal complete, bytes_read
        if not allowed_file(path, rules):
            complete = False
            return
        if len(files) >= MAX_FILES or bytes_read >= MAX_SCOPE_BYTES:
            complete = False
            return
        flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
        try:
            observed = os.stat(name, dir_fd=handle, follow_symlinks=False)
            if not stat.S_ISREG(observed.st_mode):
                complete = False
                return
            with os.fdopen(os.open(name, flags, dir_fd=handle), 'rb') as stream:
                before = os.fstat(stream.fileno())
                limit = min(MAX_FILE_BYTES, MAX_SCOPE_BYTES - bytes_read)
                if (not stat.S_ISREG(before.st_mode) or before.st_size > limit or
                        (before.st_dev, before.st_ino) != (observed.st_dev, observed.st_ino)):
                    complete = False
                    return
                payload = stream.read(limit + 1)
                bytes_read += len(payload)
                after = os.fstat(stream.fileno())
                if len(payload) != before.st_size or (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (
                        after.st_size, after.st_mtime_ns, after.st_ctime_ns):
                    complete = False
                    return
                files[path] = hashlib.sha256(payload).hexdigest()
        except OSError:
            complete = False

    def walk(handle, path, depth, suffixes):
        nonlocal complete, visited
        try:
            with os.scandir(handle) as entries:
                names = []
                for entry in entries:
                    visited += 1
                    if visited > MAX_ENTRIES:
                        complete = False
                        break
                    names.append(entry.name)
            for name in sorted(names):
                if len(files) >= MAX_FILES or bytes_read >= MAX_SCOPE_BYTES or visited > MAX_ENTRIES:
                    complete = False
                    break
                child = path + '/' + name
                try:
                    mode = os.stat(name, dir_fd=handle, follow_symlinks=False).st_mode
                    if stat.S_ISDIR(mode) and depth:
                        fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=handle)
                        try:
                            walk(fd, child, depth - 1, suffixes)
                        finally:
                            os.close(fd)
                    elif not suffixes or name.lower().endswith(suffixes):
                        if stat.S_ISREG(mode):
                            snapshot(handle, name, child)
                        elif stat.S_ISLNK(mode):
                            complete = False
                except OSError:
                    complete = False
        except OSError:
            complete = False

    for path, depth, suffixes in rules:
        try:
            with directory(path if depth is not None else os.path.dirname(path)) as handle:
                if depth is not None:
                    walk(handle, path, depth, suffixes)
                else:
                    name = os.path.basename(path)
                    try:
                        os.stat(name, dir_fd=handle, follow_symlinks=False)
                    except FileNotFoundError:
                        continue
                    snapshot(handle, name, path)
        except FileNotFoundError:
            continue
        except OSError:
            complete = False
    return {'complete': complete, 'files': files}


def valid_snapshot(key, value):
    if (type(value) is not dict or set(value) != {'complete', 'files'} or
            type(value['complete']) is not bool or type(value['files']) is not dict or len(value['files']) > MAX_FILES):
        return False
    return all(allowed_file(path, SCOPES[key]) and type(digest) is str and HEX.fullmatch(digest)
               for path, digest in value['files'].items())


def diff_snapshot(before, after):
    old, new = before['files'], after['files']
    changes = {}
    for path in sorted(old.keys() | new.keys()):
        if path not in old:
            changes[path] = 'added' if before['complete'] else 'unknown'
        elif path not in new:
            changes[path] = 'removed' if after['complete'] else 'unknown'
        elif old[path] != new[path]:
            changes[path] = 'changed'
    return changes


if __name__ == '__main__':
    signal.alarm(35)
    print(json.dumps({'values': {key: collect_scope(rules) for key, rules in SCOPES.items()}}))
