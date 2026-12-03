import io
import json
import shlex
import subprocess
from unittest.mock import patch

from django.test import SimpleTestCase

from . import catalogue, linux_security
from .runner import parse_probe


class LinuxSecurityTests(SimpleTestCase):
    def test_job_uses_fixed_probe_and_refuses_custom_targets_or_shell(self):
        command = shlex.split(catalogue.command('linux_security', {}))
        self.assertEqual(command[:3], ['python3', '-I', '-c'])
        compile(command[3], '<linux-security>', 'exec')
        for params in ({'path': '/'}, {'command': 'anything'}):
            with self.assertRaises(ValueError):
                catalogue.command('linux_security', params)

    def test_incomplete_checks_never_report_clean_and_remote_text_is_discarded(self):
        output = {'values': {'temporary_executables': 2, 'deleted_executables': 0,
                             'additional_root_accounts': 0, 'ssh_password_failures': 12,
                             'clamav_match': 'unknown', 'log': 'unexpected customer data'}}
        checks = {check['key']: check for check in parse_probe('linux_security', output)}
        self.assertEqual(checks['temporary_executables']['status'], 'warning')
        self.assertEqual(checks['deleted_executables']['status'], 'ok')
        self.assertEqual(checks['ssh_password_failures']['status'], 'warning')
        self.assertEqual(checks['clamav_match']['status'], 'unknown')
        self.assertIn('ClamAV', checks['clamav_match']['summary'])
        self.assertNotIn('unexpected customer data', json.dumps(checks))

    def test_accounts_and_logs_only_return_counts(self):
        users = io.BytesIO(b'root:x:0:0:root:/root:/bin/bash\nfixture:x:0:0:fixture:/home/fixture:/bin/bash\n')
        auth_log = io.BytesIO(b'prefix sshd[10]: Failed password for invalid user fixture from 192.0.2.2\n'
                              b'prefix other[12]: Failed password\n')
        with patch.object(linux_security, 'regular_file', side_effect=[users, auth_log]):
            self.assertEqual(linux_security.additional_root_accounts(), 1)
            self.assertEqual(linux_security.ssh_password_failures(), 1)

    def test_clamav_limits_scan_and_distinguishes_match_from_failure(self):
        for exit_code, expected in ((0, False), (1, True), (2, None)):
            with self.subTest(exit_code=exit_code), patch.object(linux_security.os.path, 'isfile', return_value=True), \
                    patch.object(linux_security, 'scan_sample', return_value=['/tmp/fixture']), \
                    patch.object(linux_security.subprocess, 'run', return_value=subprocess.CompletedProcess([], exit_code)) as run:
                self.assertIs(linux_security.clamav_match(), expected)
                args, kwargs = run.call_args
                self.assertEqual(args[0][0], '/usr/bin/clamscan')
                self.assertEqual(args[0][-2:], ['--', '/tmp/fixture'])
                self.assertFalse(kwargs.get('shell', False))
                self.assertLess(kwargs['timeout'], 30)
        with patch.object(linux_security.os.path, 'isfile', return_value=False):
            self.assertIsNone(linux_security.clamav_match())
