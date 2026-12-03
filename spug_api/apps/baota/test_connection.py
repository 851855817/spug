import datetime
import hashlib
import importlib
import inspect
import ipaddress
import json
import socket
import ssl
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import requests
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from django.test import SimpleTestCase, TestCase

from apps.baota import tests as legacy
from apps.baota.models import Panel


class LocalPanel:
    """Real local transport; captures only fixture credentials and never contacts a customer."""

    def __init__(self, response=None, status=200, tls=False, headers=None, raw=None, disconnect=False,
                 response_gate=None, trickle=None, keep_alive=False):
        self.received = []
        self.response = response if response is not None else {'version': '13.1.0', 'system': 'Ubuntu 22.04 Linux'}
        self.raw, self.status, self.headers = raw, status, headers or {}
        owner = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1' if keep_alive else 'HTTP/1.0'

            def do_POST(self):
                body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
                owner.received.append((self.path, parse_qs(body.decode()), dict(self.headers)))
                if disconnect:
                    self.connection.shutdown(socket.SHUT_RDWR)
                    self.connection.close()
                    return
                if trickle:
                    payload = owner.raw if owner.raw is not None else json.dumps(owner.response).encode()
                    if trickle == 'headers':
                        wire = (b'HTTP/1.1 200 OK\r\nX-Trickle: ' + b'x' * 60 + b'\r\nContent-Length: '
                                + str(len(payload)).encode() + b'\r\n\r\n' + payload)
                    else:
                        self.send_response(owner.status)
                        self.send_header('Content-Length', str(len(payload)))
                        for key, value in owner.headers.items():
                            self.send_header(key, value)
                        self.end_headers()
                        wire = payload
                    try:
                        for byte in wire:
                            self.wfile.write(bytes([byte]))
                            self.wfile.flush()
                            time.sleep(0.015)
                    except OSError:
                        pass
                    return
                self.send_response(owner.status)
                if keep_alive:
                    payload = owner.raw if owner.raw is not None else json.dumps(owner.response).encode()
                    self.send_header('Content-Length', str(len(payload)))
                for key, value in owner.headers.items():
                    self.send_header(key, value)
                self.end_headers()
                if response_gate is not None:
                    response_gate.wait(timeout=1)
                try:
                    self.wfile.write(owner.raw if owner.raw is not None else json.dumps(owner.response).encode())
                except (BrokenPipeError, ConnectionResetError, ssl.SSLError):
                    pass

            def log_message(self, *args):
                pass

            do_GET = do_POST

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.directory = tempfile.TemporaryDirectory()
        self.pem, self.fingerprint = '', ''
        if tls:
            key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
            name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'localhost')])
            now = datetime.datetime.now(datetime.timezone.utc)
            certificate = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
                           .public_key(key.public_key()).serial_number(x509.random_serial_number())
                           .not_valid_before(now - datetime.timedelta(minutes=1))
                           .not_valid_after(now + datetime.timedelta(days=2))
                           .add_extension(x509.SubjectAlternativeName([
                               x509.DNSName('localhost'), x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]), False)
                           .add_extension(x509.BasicConstraints(ca=True, path_length=None), True)
                           .sign(key, hashes.SHA256()))
            self.pem = certificate.public_bytes(serialization.Encoding.PEM).decode()
            self.fingerprint = certificate.fingerprint(hashes.SHA256()).hex()
            cert_path, key_path = Path(self.directory.name) / 'cert.pem', Path(self.directory.name) / 'key.pem'
            cert_path.write_text(self.pem)
            key_path.write_bytes(key.private_bytes(serialization.Encoding.PEM,
                                                   serialization.PrivateFormat.TraditionalOpenSSL,
                                                   serialization.NoEncryption()))
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(str(cert_path), str(key_path))
            self.server.socket = context.wrap_socket(self.server.socket, server_side=True)
        self.url = '{}://127.0.0.1:{}'.format('https' if tls else 'http', self.server.server_port)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.directory.cleanup()


class ConnectionAPITests(TestCase):
    setUp = legacy.BaotaAPITests.setUp
    make_user = legacy.BaotaAPITests.make_user
    authenticate = legacy.BaotaAPITests.authenticate
    request = legacy.BaotaAPITests.request
    group = legacy.BaotaAPITests.group
    panel = legacy.BaotaAPITests.panel

    def local_panel(self, **kwargs):
        server = LocalPanel(**kwargs)
        self.addCleanup(server.close)
        return server

    def configured(self, server=None, **kwargs):
        return self.panel(api_base_url=server.url if server else 'https://api.example.com:8888/proxy',
                          api_key='fixture-api-secret', **kwargs)

    def test_legacy_records_default_to_no_api_configuration(self):
        record = self.panel()
        self.assertIs(record.get('has_api_key'), False)
        self.assertEqual(record.get('api_base_url'), '')
        self.assertEqual(record.get('api_config_revision'), 0)

    def test_api_key_encrypted_never_returned_and_login_entry_is_independent(self):
        record = self.configured()
        self.assertTrue(record.get('has_api_key'))
        self.assertNotIn('api_key', record)
        self.assertNotIn('api_key_ciphertext', record)
        saved = Panel.objects.get(pk=record['id'])
        self.assertNotIn('fixture-api-secret', saved.api_key_ciphertext)
        self.assertEqual(saved.get_api_key(), 'fixture-api-secret')
        self.assertEqual(saved.url, 'https://example.com:8888/secure-entry?from=console')
        self.assertEqual(saved.api_base_url, 'https://api.example.com:8888/proxy')
        self.assertEqual(self.request('get', '/baota/'), [record])

    def test_blank_api_key_preserves_and_clear_is_explicit(self):
        record = self.configured()
        self.assertTrue(record.get('has_api_key'))
        before = Panel.objects.get(pk=record['id']).api_key_ciphertext
        record.update(api_key='', password='', name='renamed')
        saved = self.request('post', '/baota/', record)
        self.assertEqual(Panel.objects.get(pk=record['id']).api_key_ciphertext, before)
        self.assertEqual(saved['api_config_revision'], record['api_config_revision'])
        saved.update(clear_api_key=True)
        cleared = self.request('post', '/baota/', saved)
        self.assertFalse(cleared['has_api_key'])
        self.assertEqual(Panel.objects.get(pk=record['id']).api_key_ciphertext, '')

    def test_invalid_api_addresses_and_conflicting_tls_are_rejected(self):
        group = self.group()
        for address in ['ftp://example.com', '//example.com', 'https://u:p@example.com',
                        'https://example.com?x=1', 'https://example.com?', 'https://example.com#',
                        'https://example.com:bad', 'https://example.com\\@other',
                        'https://example.com\n', 'https://exa mple.com']:
            with self.subTest(address=address):
                self.panel_request_invalid(group, api_base_url=address)
        self.panel_request_invalid(group, api_base_url='https://example.com', tls_fingerprint='invalid')
        self.panel_request_invalid(group, api_base_url='https://example.com', tls_ca='not a CA')
        self.panel_request_invalid(group, api_base_url='https://example.com',
                                   tls_ca='not a CA', tls_fingerprint='a' * 64)

    def panel_request_invalid(self, group, **kwargs):
        return self.request('post', '/baota/', dict(name='bad', group_id=group['id'],
                            url='https://example.com/login', username='a', password='secret', **kwargs), success=False)

    def test_connection_uses_saved_credentials_system_query_and_records_version(self):
        server = self.local_panel()
        record = self.configured(server)
        result = self.request('post', '/baota/connection/', {'id': record['id'], 'api_key': 'ignored'})
        self.assertEqual(result['api_version'], '13.1.0')
        self.assertTrue(result['api_checked_at'])
        path, body, _ = server.received[0]
        self.assertEqual(path, '/system?action=GetSystemTotal')
        timestamp = body['request_time'][0]
        expected = hashlib.md5((timestamp + hashlib.md5(b'fixture-api-secret').hexdigest()).encode()).hexdigest()
        self.assertEqual(body['request_token'], [expected])
        self.assertNotIn('api_key', body)

    def test_configuration_changes_clear_check_but_login_edit_does_not(self):
        server = self.local_panel()
        record = self.configured(server)
        checked = self.request('post', '/baota/connection/', {'id': record['id']})
        checked.update(name='renamed', password='', api_key='')
        saved = self.request('post', '/baota/', checked)
        self.assertEqual(saved['api_checked_at'], checked['api_checked_at'])
        self.assertEqual(saved['api_config_revision'], checked['api_config_revision'])
        saved['api_key'] = 'new-key'
        changed = self.request('post', '/baota/', saved)
        self.assertEqual(changed['api_checked_at'], '')
        self.assertEqual(changed['api_version'], '')
        self.assertEqual(changed['api_config_revision'], saved['api_config_revision'] + 1)

    def test_system_configuration_is_available_without_ssh_or_monitoring(self):
        record = self.configured()
        with patch('apps.baota.connection_views.PanelClient.request', return_value={
            'version': '12.0.1', 'system': 'Debian GNU/Linux 12', 'cpuNum': 4, 'memTotal': 3968,
            'ip': '198.51.100.20', 'memRealUsed': 281, 'unexpected': 'fixture-only',
        }) as request:
            synced = self.request('post', '/baota/connection/', {'id': record['id']})
            listed, = self.request('get', '/baota/')
        request.assert_called_once_with('/system', action='GetSystemTotal')
        expected = {'cpu_cores': 4, 'memory_mb': 3968, 'system': 'Debian GNU/Linux 12',
                    'synced_at': synced['api_checked_at']}
        self.assertEqual(synced['server_configuration'], expected)
        self.assertEqual(listed['server_configuration'], expected)

        saved = self.request('post', '/baota/', dict(listed, name='renamed'))
        self.assertEqual(saved['server_configuration'], expected)
        changed = self.request('post', '/baota/', dict(saved, api_key='changed-key'))
        self.assertIsNone(changed['server_configuration'])
        self.assertIsNone(self.request('get', '/baota/')[0]['server_configuration'])

    def test_system_configuration_omits_invalid_metrics_and_preserves_scope(self):
        record = self.configured()
        with patch('apps.baota.connection_views.PanelClient.request', return_value={
            'version': '13.1.0', 'system': 'Ubuntu 24.04', 'cpuNum': True, 'memTotal': -1,
        }):
            response = self.request('post', '/baota/connection/', {'id': record['id']})
        self.assertIsNone(response['server_configuration']['cpu_cores'])
        self.assertIsNone(response['server_configuration']['memory_mb'])
        self.assertEqual(response['server_configuration']['system'], 'Ubuntu 24.04')
        self.authenticate(self.make_user('unassigned', perms={'panel': ['view', 'test']}))
        self.assertEqual(self.request('get', '/baota/'), [])
        with patch('apps.baota.connection_views.PanelClient.request') as request:
            self.request('post', '/baota/connection/', {'id': record['id']}, success=False)
        request.assert_not_called()

    def test_edit_permission_required_for_connection_and_certificate_checks(self):
        record = self.configured()
        self.authenticate(self.make_user('readonly', perms={'panel': ['view']}))
        self.request('post', '/baota/connection/', {'id': record['id']}, success=False)
        self.request('post', '/baota/certificate/', {'id': record['id']}, success=False)

    def test_unsaved_or_unconfigured_connections_are_rejected(self):
        self.request('post', '/baota/connection/', {}, success=False)
        self.request('post', '/baota/connection/', {'id': 999}, success=False)
        record = self.panel()
        self.request('post', '/baota/connection/', {'id': record['id']}, success=False)

    def test_certificate_inspection_never_sends_api_credentials_or_changes_trust(self):
        server = self.local_panel(tls=True)
        record = self.configured(server)
        result = self.request('post', '/baota/certificate/', {'id': record['id']})
        self.assertEqual(result['fingerprint'], server.fingerprint)
        self.assertIn('localhost', result['subject'])
        self.assertTrue(result['expires_at'])
        self.assertEqual(server.received, [])
        self.assertEqual(Panel.objects.get(pk=record['id']).tls_fingerprint, '')

    def test_connection_race_does_not_mark_new_configuration_checked(self):
        record = self.configured()
        self.assertTrue(record.get('has_api_key'))
        from apps.baota.client import PanelClient

        def concurrent_edit(client, *args, **kwargs):
            Panel.objects.filter(pk=record['id']).update(api_config_revision=record['api_config_revision'] + 1,
                                                       api_base_url='https://changed.example.com')
            return {'version': '13.1.0', 'system': 'Linux'}

        with patch.object(PanelClient, 'request', concurrent_edit):
            self.request('post', '/baota/connection/', {'id': record['id']}, success=False)
        panel = Panel.objects.get(pk=record['id'])
        self.assertEqual(panel.api_checked_at, '')
        self.assertEqual(panel.api_version, '')

    def test_certificate_race_does_not_offer_fingerprint_for_changed_address(self):
        record = self.configured()

        def concurrent_edit(address):
            Panel.objects.filter(pk=record['id']).update(api_config_revision=record['api_config_revision'] + 1)
            return {'fingerprint': 'a' * 64, 'subject': 'CN=old', 'expires_at': 'future'}

        with patch('apps.baota.connection_views.inspect_certificate', concurrent_edit):
            self.request('post', '/baota/certificate/', {'id': record['id']}, success=False)

    def test_ca_is_preserved_on_legacy_edit_and_only_public_status_is_returned(self):
        server = self.local_panel(tls=True)
        record = self.configured(server, tls_ca=server.pem)
        self.assertTrue(record['has_tls_ca'])
        self.assertNotIn('tls_ca', record)
        self.assertNotIn('BEGIN CERTIFICATE', json.dumps(record))
        record.update(password='', name='legacy edit')
        saved = self.request('post', '/baota/', record)
        self.assertTrue(saved['has_tls_ca'])
        self.assertEqual(Panel.objects.get(pk=record['id']).tls_ca, server.pem)

    def test_windows_and_raw_authentication_errors_are_not_recorded(self):
        for response in [{'version': '13.1.0', 'system': 'Windows Server 2022'},
                         {'version': '13.1.0', 'platform': 'macOS'},
                         {'status': False, 'msg': 'fixture-api-secret raw-token raw-body'}]:
            with self.subTest(response=response):
                server = self.local_panel(response=response)
                record = self.configured(server, group_id=self.group(str(len(Panel.objects.all())))['id'])
                result = self.client.post('/baota/connection/', json.dumps({'id': record['id']}),
                                          content_type='application/json')
                self.assertEqual(result.status_code, 200)
                self.assertTrue(result.json()['error'])
                self.assertNotIn('fixture-api-secret', result.content.decode())
                self.assertNotIn('raw-body', result.content.decode())
                self.assertEqual(Panel.objects.get(pk=record['id']).api_version, '')

    def test_unknown_or_absent_os_cannot_be_marked_connected(self):
        for system in [None, '', 'Plan9', 'unknown', {'name': 'Linux'}, 42]:
            with self.subTest(system=system):
                response = {'version': '13.1.0'}
                if system is not None:
                    response['system'] = system
                server = self.local_panel(response=response)
                record = self.configured(server, group_id=self.group(str(Panel.objects.count()))['id'])
                self.request('post', '/baota/connection/', {'id': record['id']}, success=False)
                panel = Panel.objects.get(pk=record['id'])
                self.assertEqual(panel.api_checked_at, '')
                self.assertEqual(panel.api_version, '')

    def test_recognizable_linux_distributions_are_accepted_without_literal_linux(self):
        for system in ['Ubuntu 22.04.5 LTS x86_64', 'CentOS 7.9.2009 x86_64',
                       'Debian GNU/Linux 12', 'Rocky Linux 9.5', 'AlmaLinux 9.4',
                       'Red Hat Enterprise Linux 9', 'openEuler 22.03 LTS', 'Alibaba Cloud Linux 3']:
            with self.subTest(system=system):
                server = self.local_panel(response={'version': '13.1.0', 'system': system})
                record = self.configured(server, group_id=self.group(str(Panel.objects.count()))['id'])
                result = self.request('post', '/baota/connection/', {'id': record['id']})
                self.assertEqual(result['api_version'], '13.1.0')
                self.assertTrue(result['api_checked_at'])


class PanelTransportTests(SimpleTestCase):
    def test_rewrite_template_reader_is_fixed_and_uses_signed_get_body(self):
        self.assertTrue(hasattr(self.client_module.PanelClient, 'read_rewrite_template'))
        server = self.local_panel(raw=b'# template\n', headers={
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': 'attachment; filename=wordpress.conf'})
        client = self.make_client(server)
        rules = client.read_rewrite_template('nginx', 'wordpress')
        self.assertEqual(rules, '# template\n')
        path, body, headers = server.received[0]
        query = parse_qs(urlsplit(path).query)
        self.assertEqual(urlsplit(path).path, '/download')
        self.assertEqual(query, {'filename': ['/www/server/panel/rewrite/nginx/wordpress.conf']})
        self.assertIn('request_time', body)
        expected = hashlib.md5((body['request_time'][0] + hashlib.md5(b'fixture-api-secret').hexdigest()).encode()).hexdigest()
        self.assertEqual(body['request_token'], [expected])
        self.assertNotIn('request_token', path)
        self.assertNotIn('fixture-api-secret', path)
        self.assertEqual(hashlib.sha1(rules.encode()).hexdigest(), hashlib.sha1(b'# template\n').hexdigest())
        before = len(server.received)
        for server_name, name in [('null', 'wordpress'), ('nginx', '../etc/passwd'), ('apache', '/tmp/a')]:
            with self.assertRaises(self.client_module.PanelAPIError):
                client.read_rewrite_template(server_name, name)
        self.assertEqual(len(server.received), before)

    def test_template_download_rejects_json_errors_redirects_and_oversize(self):
        self.assertTrue(hasattr(self.client_module.PanelClient, 'read_rewrite_template'))
        cases = [({'raw': b'{"status":false,"msg":"REMOTE_SECRET"}',
                   'headers': {'Content-Type': 'application/json'}}, {}),
                 ({'status': 302, 'headers': {'Location': 'http://untrusted.invalid'}}, {}),
                 ({'raw': b'x' * 65537, 'headers': {'Content-Type': 'application/octet-stream',
                   'Content-Disposition': 'attachment; filename=wordpress.conf'}}, {})]
        for options, _ in cases:
            server = self.local_panel(**options)
            with self.assertRaises(self.client_module.PanelAPIError) as raised:
                self.make_client(server).read_rewrite_template('nginx', 'wordpress')
            self.assertNotIn('REMOTE_SECRET', str(raised.exception))
            self.assertEqual(len(server.received), 1)

    def test_public_download_reuses_tls_pin_and_total_deadline(self):
        headers = {'Content-Type': 'application/octet-stream',
                   'Content-Disposition': 'attachment; filename=wordpress.conf'}
        server = self.local_panel(tls=True, raw=b'# template\n', headers=headers)
        self.assertEqual(self.make_client(server, tls_fingerprint=server.fingerprint).read_rewrite_template(
            'nginx', 'wordpress'), '# template\n')
        with self.assertRaises(self.client_module.PanelAPIError):
            self.make_client(server, tls_fingerprint='a' * 64).read_rewrite_template('nginx', 'wordpress')
        self.assertEqual(len(server.received), 1)
        server = self.local_panel(trickle='body', raw=b'# ' + b'x' * 60, headers=headers)
        started = time.monotonic()
        with patch('apps.baota.client.DEFAULT_TIMEOUT', (0.05, 0.05)):
            with self.assertRaises(self.client_module.PanelAPIError):
                self.make_client(server).read_rewrite_template('nginx', 'wordpress')
        self.assertLess(time.monotonic() - started, 0.4)
        self.assertEqual(len(server.received), 1)

    def test_issued_certificate_download_scope_never_accepts_private_key_paths(self):
        server = self.local_panel(raw=b'public certificate fixture', headers={
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': 'attachment; filename=fullchain.pem'})
        client = self.make_client(server)
        self.assertEqual(client.read_issued_certificate('rewrite.example.com'), 'public certificate fixture')
        self.assertEqual(parse_qs(urlsplit(server.received[0][0]).query), {
            'filename': ['/www/server/panel/vhost/letsencrypt/rewrite.example.com/fullchain.pem']})
        for name in ('../privkey.pem', 'example.com/privkey.pem', '/etc/passwd', '*.example.com'):
            with self.assertRaises(self.client_module.PanelAPIError):
                client.read_issued_certificate(name)
        self.assertEqual(len(server.received), 1)

    def setUp(self):
        self.assertIsNotNone(importlib.util.find_spec('apps.baota.client'), 'PanelClient is not implemented')
        self.client_module = importlib.import_module('apps.baota.client')

    def local_panel(self, **kwargs):
        server = LocalPanel(**kwargs)
        self.addCleanup(server.close)
        return server

    def make_client(self, server, **kwargs):
        panel = Panel(api_base_url=server.url, **kwargs)
        panel.get_api_key = lambda: 'fixture-api-secret'
        client = self.client_module.PanelClient(panel)
        self.addCleanup(client.close)
        return client

    def test_signing_is_double_md5_and_reserved_fields_cannot_be_overridden(self):
        server = self.local_panel()
        client = self.make_client(server)
        with patch('apps.baota.client.time.time', return_value=1234567890):
            self.assertEqual(client.request('/system', action='GetSystemTotal', params={'x': '1'}), server.response)
        body = server.received[0][1]
        self.assertEqual(body['request_time'], ['1234567890'])
        self.assertEqual(body['request_token'], [hashlib.md5(
            ('1234567890' + hashlib.md5(b'fixture-api-secret').hexdigest()).encode()).hexdigest()])
        for field in ['request_time', 'request_token', 'action']:
            with self.subTest(field=field), self.assertRaises(self.client_module.PanelAPIError):
                client.request('/system', params={field: 'forged'})
        self.assertEqual(len(server.received), 1)

    def test_cross_origin_query_and_unsafe_paths_are_rejected_before_delivery(self):
        server = self.local_panel()
        client = self.make_client(server)
        for path in ['https://evil.example/x', '//evil.example/x', 'system', '/system?x=1',
                     '/system#x', '/\\evil', '/sys\ntem']:
            with self.subTest(path=path), self.assertRaises(self.client_module.PanelAPIError):
                client.request(path)
        self.assertEqual(server.received, [])

    def test_redirect_is_refused_without_following_or_retrying(self):
        target = self.local_panel()
        source = self.local_panel(status=307, headers={'Location': target.url + '/system'})
        with self.assertRaises(self.client_module.PanelAPIError):
            self.make_client(source).request('/system')
        self.assertEqual(len(source.received), 1)
        self.assertEqual(target.received, [])

    def test_redirect_body_is_never_prefetched_by_requests(self):
        gate = threading.Event()
        target = self.local_panel()
        source = self.local_panel(status=307, headers={'Location': target.url + '/system'}, response_gate=gate)
        try:
            with self.assertRaises(self.client_module.PanelAPIError) as raised:
                self.make_client(source).request('/system', timeout=(1, 0.05))
            self.assertIn('重定向', str(raised.exception))
        finally:
            gate.set()
        self.assertEqual(target.received, [])

    def test_response_is_bounded_without_trusting_content_length(self):
        source = self.local_panel(raw=b'x' * (1024 * 1024 + 1))
        with self.assertRaises(self.client_module.PanelAPIError):
            self.make_client(source).request('/system')
        self.assertEqual(len(source.received), 1)

    def test_fingerprint_mismatch_prevents_signed_http_request(self):
        server = self.local_panel(tls=True)
        mismatch = ('0' if server.fingerprint[0] != '0' else '1') + server.fingerprint[1:]
        with self.assertRaises(self.client_module.PanelAPIError):
            self.make_client(server, tls_fingerprint=mismatch).request('/system')
        self.assertEqual(server.received, [])
        result = self.make_client(server, tls_fingerprint=server.fingerprint).request('/system')
        self.assertEqual(result, server.response)
        self.assertEqual(len(server.received), 1)

    def test_system_tls_rejects_self_signed_but_imported_ca_works(self):
        server = self.local_panel(tls=True)
        with self.assertRaises(self.client_module.PanelAPIError):
            self.make_client(server).request('/system')
        self.assertEqual(server.received, [])
        self.assertEqual(self.make_client(server, tls_ca=server.pem).request('/system'), server.response)

    def test_errors_are_redacted_and_mutation_delivery_is_uncertain(self):
        server = self.local_panel()
        client = self.make_client(server)
        for error in [requests.ReadTimeout('fixture-api-secret request_token raw-body'),
                      requests.ConnectionError('fixture-api-secret request_token raw-body')]:
            for mutating in (False, True):
                with self.subTest(error=type(error).__name__, mutating=mutating):
                    with patch.object(client.session, 'post', side_effect=error):
                        with self.assertRaises(self.client_module.PanelAPIError) as raised:
                            client.request('/site', action='AddSite', mutating=mutating)
                    self.assertEqual(raised.exception.uncertain, mutating)
                    self.assertNotIn('fixture-api-secret', str(raised.exception))
                    self.assertNotIn('raw-body', str(raised.exception))

    def test_real_delivery_loss_is_uncertain_without_retry(self):
        server = self.local_panel(disconnect=True)
        with self.assertRaises(self.client_module.PanelAPIError) as raised:
            self.make_client(server).request('/site', action='AddSite', mutating=True)
        self.assertTrue(raised.exception.uncertain)
        self.assertEqual(len(server.received), 1)

    def test_real_read_timeout_is_uncertain_without_retry(self):
        gate = threading.Event()
        server = self.local_panel(response_gate=gate)
        try:
            with self.assertRaises(self.client_module.PanelAPIError) as raised:
                self.make_client(server).request('/site', action='AddSite', mutating=True, timeout=(1, 0.05))
            self.assertTrue(raised.exception.uncertain)
        finally:
            gate.set()
        self.assertEqual(len(server.received), 1)

    def test_total_deadline_interrupts_slow_trickle_inside_header_and_body_reads(self):
        for tls in (False, True):
            for phase in ('headers', 'body'):
                with self.subTest(tls=tls, phase=phase):
                    server = self.local_panel(tls=tls, trickle=phase, raw=b'{"result":"' + b'x' * 60 + b'"}')
                    client = self.make_client(server, tls_fingerprint=server.fingerprint)
                    started = time.monotonic()
                    timeout = (0.15, 0.15) if tls else (0.05, 0.05)
                    with self.assertRaises(self.client_module.PanelAPIError) as raised:
                        client.request('/site', action='AddSite', mutating=True, timeout=timeout)
                    elapsed = time.monotonic() - started
                    self.assertLess(elapsed, sum(timeout) + 0.25, 'A trickling response exceeded its total budget')
                    self.assertTrue(raised.exception.uncertain)
                    self.assertIn('超时', str(raised.exception))
                    self.assertEqual(len(server.received), 1)

    def test_total_deadline_does_not_poison_later_requests_or_leak_threads(self):
        server = self.local_panel(trickle='body', raw=b'{"result":"' + b'x' * 60 + b'"}')
        client = self.make_client(server)
        before = {thread.ident for thread in threading.enumerate()}
        with self.assertRaises(self.client_module.PanelAPIError):
            client.request('/system', timeout=(0.05, 0.05))
        self.assertEqual(client.request('/system', timeout=(1, 2)), {'result': 'x' * 60})
        # Request handlers belong to the fixture; the transport must not create watchdog threads.
        extra = [thread for thread in threading.enumerate() if thread.ident not in before]
        self.assertTrue(all('process_request_thread' in thread.name for thread in extra), extra)

    def test_pooled_keep_alive_connections_receive_a_fresh_deadline(self):
        server = self.local_panel(keep_alive=True, tls=True)
        client = self.make_client(server, tls_fingerprint=server.fingerprint)
        self.assertEqual(client.request('/system', timeout=(0.15, 0.15)), server.response)
        # The first request's short deadline must not affect a later response on the same socket.
        time.sleep(0.35)
        self.assertEqual(client.request('/system', timeout=(1, 1)), server.response)
        self.assertEqual(len(server.received), 2)

    def test_invalid_response_never_exposes_raw_body(self):
        server = self.local_panel(raw=b'fixture-api-secret request_token raw-body')
        with self.assertRaises(self.client_module.PanelAPIError) as raised:
            self.make_client(server).request('/system')
        self.assertNotIn('fixture-api-secret', str(raised.exception))
        self.assertNotIn('raw-body', str(raised.exception))

    def test_false_resource_status_requires_explicit_internal_opt_in(self):
        result = {'status': False, 'type': -1, 'domain': [], 'key': 'fixture-private-key',
                  'csr': '', 'index': 'fixture-index'}
        server = self.local_panel(response=result)
        client = self.make_client(server)
        with self.assertRaises(self.client_module.PanelAPIError) as raised:
            client.request('/site', action='GetSSL')
        self.assertNotIn('fixture-private-key', str(raised.exception))
        self.assertNotIn('fixture-index', str(raised.exception))
        self.assertIn('allow_status_false', inspect.signature(client.request).parameters)
        self.assertEqual(client.request('/site', action='GetSSL', allow_status_false=True), result)

    def test_proxy_prefix_is_kept_separate_from_login_entry(self):
        server = self.local_panel()
        client = self.make_client(server)
        client.base_url += '/proxy'
        client.request('/system', action='GetSystemTotal')
        self.assertEqual(server.received[0][0], '/proxy/system?action=GetSystemTotal')

    def test_close_removes_imported_ca_and_prevents_further_requests(self):
        server = self.local_panel(tls=True)
        client = self.make_client(server, tls_ca=server.pem)
        ca_path = Path(client.verify)
        self.assertTrue(ca_path.exists())
        with client:
            self.assertEqual(client.request('/system'), server.response)
        self.assertFalse(ca_path.exists())
        with self.assertRaises(self.client_module.PanelAPIError):
            client.request('/system')

    def test_timeout_override_must_be_finite_and_positive(self):
        server = self.local_panel()
        client = self.make_client(server)
        for timeout in [None, (2, 3)]:
            self.assertEqual(client.request('/system', timeout=timeout), server.response)
        for timeout in [0, -1, float('inf'), (1, None), (1, float('nan'))]:
            with self.subTest(timeout=timeout), self.assertRaises(self.client_module.PanelAPIError):
                client.request('/system', timeout=timeout)
