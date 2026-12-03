"""Read-only hardware snapshots from the saved Baota API connection."""
import hashlib

from django.core.cache import cache

SNAPSHOT_TTL = 90 * 24 * 60 * 60


def snapshot_key(panel):
    # A probe finishing after an API edit cannot overwrite the new connection's snapshot.
    identity = repr((panel.pk, panel.api_config_revision, panel.created_at, panel.api_base_url,
                     panel.api_key_ciphertext, panel.tls_ca, panel.tls_fingerprint))
    return 'baota-system:' + hashlib.sha256(identity.encode('utf-8')).hexdigest()


def save_configuration(panel, result, checked_at):
    cores, memory = result.get('cpuNum'), result.get('memTotal')
    system = result.get('system')
    snapshot = {
        'cpu_cores': cores if type(cores) is int and 0 < cores <= 1024 ** 2 else None,
        'memory_mb': memory if type(memory) is int and 0 < memory < 10 ** 12 else None,
        'system': ' '.join(system.split()) if isinstance(system, str) and len(system) <= 200 else '',
        'synced_at': checked_at,
    }
    cache.set(snapshot_key(panel), snapshot, timeout=SNAPSHOT_TTL)
    return snapshot


def read_configurations(panels):
    keys = {snapshot_key(panel): panel.pk for panel in panels if panel.api_base_url and panel.api_key_ciphertext}
    return {keys[key]: value for key, value in cache.get_many(keys).items()} if keys else {}
