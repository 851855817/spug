"""Password SSH transport against a local, disposable Paramiko server."""
import os
from pathlib import Path
import shlex
import socket
from tempfile import TemporaryDirectory
import threading
from types import SimpleNamespace
from unittest import skipIf

from cryptography.fernet import Fernet
from django.test import SimpleTestCase, override_settings
import paramiko

from apps.host.models import Host, PASSWORD_PREFIX
from apps.host.transport import ssh_command


class PasswordTransportTests(SimpleTestCase):
    @skipIf(os.environ.get('KOPS_NO_LOOPBACK_TESTS') == '1', 'Loopback disabled by test runner')
    def test_repeated_connections_authenticate_by_password_without_installing_a_key(self):
        attempts, keys, errors = [], [], []
        password = ' fixture password ! '

        class Server(paramiko.ServerInterface):
            def get_allowed_auths(self, username):
                return 'password'

            def check_auth_password(self, username, value):
                attempts.append(username)
                return paramiko.AUTH_SUCCESSFUL if username == 'fixture' and value == password else paramiko.AUTH_FAILED

            def check_auth_publickey(self, username, key):
                keys.append(username)
                return paramiko.AUTH_FAILED

        host_key = paramiko.RSAKey.generate(2048)
        listener = socket.socket()
        listener.bind(('127.0.0.1', 0))
        listener.listen(2)
        listener.settimeout(6)
        port = listener.getsockname()[1]

        def serve():
            try:
                for _ in range(2):
                    connection, _ = listener.accept()
                    with paramiko.Transport(connection) as transport:
                        transport.add_server_key(host_key)
                        transport.start_server(server=Server())
                        for _ in range(100):
                            if not transport.is_active():
                                break
                            threading.Event().wait(0.02)
            except Exception as error:
                errors.append(type(error).__name__)
            finally:
                listener.close()

        worker = threading.Thread(target=serve, daemon=True)
        worker.start()
        with TemporaryDirectory() as directory:
            key = Path(directory) / 'key'
            key.write_bytes(Fernet.generate_key())
            with override_settings(BAOTA_KEY_FILE=str(key)):
                from apps.baota.security import encrypt_secret
                host = Host(hostname='127.0.0.1', port=port, username='fixture',
                            pkey=PASSWORD_PREFIX + encrypt_secret(password))
                for _ in range(2):
                    with host.get_ssh() as client:
                        self.assertTrue(client.ping())
        worker.join(timeout=8)
        self.assertFalse(worker.is_alive())
        self.assertEqual(errors, [])
        self.assertEqual(attempts, ['fixture', 'fixture'])
        self.assertEqual(keys, [])

    def test_external_transport_uses_a_private_temporary_file_instead_of_password_arguments(self):
        password = 'file-only-credential'
        host = SimpleNamespace(port=22, ssh_credentials=lambda: {'password': password})
        with ssh_command(host) as command:
            self.assertNotIn(password, command)
            args = shlex.split(command)
            self.assertEqual(args[0], 'sshpass')
            file = Path(args[args.index('-f') + 1])
            if os.name == 'posix':
                self.assertEqual(file.read_text(), password + '\n')
                self.assertEqual(file.stat().st_mode & 0o777, 0o600)
            else:
                self.assertTrue(file.is_file())
        self.assertFalse(file.exists())
