"""Prepare credentials for the existing OpenSSH-based file transports."""
from contextlib import contextmanager
import os
import shlex
from tempfile import NamedTemporaryFile


@contextmanager
def ssh_command(host, *, accept_new_host=False):
    args = ['ssh', '-p', str(host.port or 22)]
    if accept_new_host:
        args += ['-o', 'StrictHostKeyChecking=no']
    credentials = host.ssh_credentials()
    in_memory = '/dev/shm' if os.path.isdir('/dev/shm') and os.access('/dev/shm', os.W_OK) else None
    with NamedTemporaryFile(mode='w', encoding='utf-8', newline='\n', dir=in_memory) as secret:
        if 'password' in credentials:
            secret.write(credentials['password'] + '\n')
            args = ['sshpass', '-f', secret.name, *args, '-o', 'BatchMode=no',
                    '-o', 'PreferredAuthentications=password', '-o', 'PubkeyAuthentication=no',
                    '-o', 'NumberOfPasswordPrompts=1']
        else:
            secret.write(credentials['pkey'] + '\n')
            args += ['-i', secret.name]
        secret.flush()
        yield shlex.join(args)
