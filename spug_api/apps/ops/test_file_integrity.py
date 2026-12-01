import hashlib
import json
import os
import shlex
import tempfile
from pathlib import Path
from unittest import skipUnless

from django.test import SimpleTestCase

from . import catalogue, file_integrity
from .runner import parse_probe


class IntegrityTests(SimpleTestCase):
    def test_fixed_probe_accepts_no_paths_and_returns_only_digests(self):
        with self.assertRaises(ValueError):
            catalogue.command('file_integrity', {'path': '/etc/shadow'})
        compile(shlex.split(catalogue.command('file_integrity', {}))[-1], '<integrity>', 'exec')

    @skipUnless(os.name == 'posix', 'Linux file descriptors')
    def test_collect_scope_returns_only_selected_regular_file_digests(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'index.php').write_bytes(b'fixture confidential content')
            (root / 'private.key').write_bytes(b'password')
            snapshot = file_integrity.collect_scope(((directory, 0, ('.php',)),))
        self.assertTrue(snapshot['complete'])
        self.assertEqual(snapshot['files'], {
            str(root / 'index.php'): hashlib.sha256(b'fixture confidential content').hexdigest()})

    def test_unknown_coverage_does_not_claim_deletions_or_additions(self):
        before = {'complete': True, 'files': {'old': 'a', 'edited': 'b'}}
        after = {'complete': False, 'files': {'new': 'a', 'edited': 'c'}}
        self.assertEqual(file_integrity.diff_snapshot(before, after), {'edited': 'changed', 'new': 'added', 'old': 'unknown'})

    def test_parser_rejects_unapproved_paths_and_never_serializes_raw_content(self):
        checks = parse_probe('file_integrity', {'values': {'ssh_files': {'complete': True, 'files': {}}, 'web_files': {
            'complete': True, 'files': {'/var/www/a.php': 'a' * 64, '/etc/shadow': 'sensitive'}}}})
        by_key = {check['key']: check for check in checks}
        self.assertEqual(by_key['web_files']['status'], 'unknown')
        self.assertNotIn('sensitive', json.dumps(checks))
