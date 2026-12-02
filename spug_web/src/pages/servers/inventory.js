function panelAddress(url) {
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, '');
  } catch (_) {
    return '';
  }
}

export function buildServers(hosts, panels, sources) {
  const rows = new Map(hosts.map(host => [`host:${host.id}`, {
    key: `host:${host.id}`, name: host.name, host, panels: [],
  }]));
  for (const panel of panels) {
    const host = rows.get(`host:${sources[panel.id]?.linked_host_id}`);
    if (host) host.panels.push(panel);
    else rows.set(`panel:${panel.id}`, {
      key: `panel:${panel.id}`, name: panel.name, host: null, panels: [panel],
    });
  }
  return [...rows.values()].map(row => {
    const {host, panels} = row;
    return {
      ...row,
      kind: host ? (panels.length ? 'both' : 'host') : 'panel',
      sourceKeys: [...(host ? [`host:${host.id}`] : []), ...panels.map(panel => `panel:${panel.id}`)],
      addresses: [...new Set([
        ...(host?.public_ip_address || []), ...(host?.private_ip_address || []), host?.hostname,
        ...panels.map(panel => panelAddress(panel.url)),
      ].filter(Boolean))],
      groupKeys: [...new Set([
        ...(host?.group_ids || []).map(id => `host:${id}`),
        ...panels.filter(panel => panel.group_id).map(panel => `panel:${panel.group_id}`),
      ])],
    };
  });
}

export function filterServers(rows, {kind, word = '', groupKeys, targetKey}) {
  const search = word.trim().toLowerCase();
  return rows.filter(row =>
    (!kind || row.kind === kind) &&
    (!targetKey || row.sourceKeys.includes(targetKey)) &&
    (!groupKeys || row.groupKeys.some(key => groupKeys.has(key))) &&
    (!search || [row.name, ...row.panels.map(panel => panel.name), ...row.addresses]
      .some(value => value.toLowerCase().includes(search))));
}
