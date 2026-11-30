"""Read-only host signal collection. The SSH runner sends this fixed module."""
import json
import os
import re
import signal
import stat
import subprocess


TEMP_DIRS = ('/tmp', '/var/tmp', '/dev/shm')
STARTUP_DIRS = ('/etc/cron.d', '/etc/cron.daily', '/etc/systemd/system')
WEB_DIRS = ('/var/www', '/www/wwwroot')
ENTRY_LIMIT = 4096
LOG_BYTES = 256 * 1024
SCAN_FILES = 96
SCAN_FILE_BYTES = 4 * 1024 * 1024
SCAN_TOTAL_BYTES = 24 * 1024 * 1024
WEB_EXTENSIONS = ('.php', '.phtml', '.phar', '.php5', '.php7')


def regular_file(path):
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        os.close(fd)
        raise OSError('not a regular file')
    return os.fdopen(fd, 'rb')


def additional_root_accounts():
    with regular_file('/etc/passwd') as users:
        data = users.read(LOG_BYTES + 1)
    if len(data) > LOG_BYTES:
        return None
    return sum(fields[0] != b'root' and fields[2] == b'0'
               for fields in (line.split(b':') for line in data.splitlines()) if len(fields) == 7)


def ssh_password_failures():
    for path in ('/var/log/auth.log', '/var/log/secure'):
        try:
            with regular_file(path) as log:
                total = log.seek(0, os.SEEK_END)
                log.seek(max(0, total - LOG_BYTES))
                data = log.read(LOG_BYTES)
        except FileNotFoundError:
            continue
        if total > LOG_BYTES:
            data = data.partition(b'\n')[2]
        return sum(bool(re.search(rb'\bsshd(?:-session)?(?:\[\d+\])?: Failed password\b', line))
                   for line in data.splitlines())
    if os.geteuid() != 0 or not os.path.isfile('/usr/bin/journalctl'):
        return None
    result = subprocess.run(
        ['/usr/bin/journalctl', '--quiet', '--no-pager', '--output=cat', '--since=24 hours ago',
         '--lines=50', '--unit=ssh.service', '--unit=sshd.service', '--grep=^Failed password'],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=4,
        env={'PATH': '/usr/bin:/bin', 'LANG': 'C'},
    )
    return len(result.stdout.splitlines()) if result.returncode == 0 and result.stdout else None


def directory_hits(paths, matches):
    count = 0
    checked = False
    for path in paths:
        try:
            with os.scandir(path) as entries:
                checked = True
                for index, entry in enumerate(entries):
                    if index >= ENTRY_LIMIT:
                        return count or None
                    try:
                        mode = entry.stat(follow_symlinks=False).st_mode
                    except FileNotFoundError:
                        continue
                    if stat.S_ISREG(mode) and matches(mode):
                        count += 1
        except FileNotFoundError:
            continue
    return count if checked else None


def deleted_executables():
    checked = False
    hits = 0
    restricted = False
    with os.scandir('/proc') as processes:
        for index, process in enumerate(processes):
            if index >= ENTRY_LIMIT:
                return hits or None
            if not process.name.isdecimal():
                continue
            try:
                target = os.readlink(os.path.join(process.path, 'exe'))
            except (FileNotFoundError, ProcessLookupError):
                continue
            except PermissionError:
                restricted = True
                continue
            checked = True
            if target.endswith(' (deleted)'):
                hits += 1
    # Restricted process visibility can hide further hits.
    return hits if hits or (checked and not restricted and os.geteuid() == 0) else None


def scan_sample():
    """Choose a small sample of ordinary files without following symbolic links."""
    candidates, total = [], 0

    def add(path, depth, web):
        nonlocal total
        try:
            if not stat.S_ISDIR(os.lstat(path).st_mode):
                return
            with os.scandir(path) as entries:
                for index, entry in enumerate(entries):
                    if index >= 64 or len(candidates) >= SCAN_FILES or total >= SCAN_TOTAL_BYTES:
                        return
                    try:
                        info = entry.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    if depth and stat.S_ISDIR(info.st_mode):
                        add(entry.path, depth - 1, web)
                    elif (stat.S_ISREG(info.st_mode) and 0 < info.st_size <= SCAN_FILE_BYTES and
                          total + info.st_size <= SCAN_TOTAL_BYTES and
                          (not web or entry.name.lower().endswith(WEB_EXTENSIONS))):
                        candidates.append(entry.path)
                        total += info.st_size
        except OSError:
            return

    for path in WEB_DIRS:
        add(path, 1, True)
    for path in TEMP_DIRS:
        add(path, 0, False)
    return candidates


def clamav_match():
    scanner = '/usr/bin/clamscan'
    if not os.path.isfile(scanner):
        return None
    paths = scan_sample()
    if not paths:
        return None
    result = subprocess.run(
        [scanner, '--quiet', '--recursive=no', '--follow-dir-symlinks=0', '--follow-file-symlinks=0',
         '--cross-fs=no', '--max-filesize=4M', '--max-scansize=16M', '--', *paths],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=22,
        env={'PATH': '/usr/bin:/bin', 'LANG': 'C'},
    )
    return {0: False, 1: True}.get(result.returncode)


def collect():
    checks = {
        'temporary_executables': lambda: directory_hits(TEMP_DIRS, lambda mode: bool(mode & 0o111)),
        'deleted_executables': deleted_executables,
        'additional_root_accounts': additional_root_accounts,
        'world_writable_startup_files': lambda: directory_hits(STARTUP_DIRS, lambda mode: bool(mode & stat.S_IWOTH)),
        'ssh_password_failures': ssh_password_failures,
        'clamav_match': clamav_match,
    }
    values = {}
    for name, check in checks.items():
        try:
            values[name] = check()
        except (OSError, subprocess.TimeoutExpired):
            values[name] = None
    return values


if __name__ == '__main__':
    signal.alarm(36)
    print(json.dumps({'values': collect()}))
