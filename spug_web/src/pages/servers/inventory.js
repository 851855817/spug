function panelAddress(url) {
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, '');
  } catch (_) {
    return '';
  }
}

const unique = values => [...new Set(values.filter(Boolean))];

export function serverAddresses({host, panels}) {
  const publicIPs = unique(host?.public_ip_address || []);
  const privateIPs = unique(host?.private_ip_address || []).filter(address => !publicIPs.includes(address));
  const classified = new Set([...publicIPs, ...privateIPs]);
  const endpoints = unique([host?.hostname, ...panels.map(panel => panelAddress(panel.url))])
    .filter(address => !classified.has(address));
  return {publicIPs, privateIPs, endpoints};
}

export function serverGroupTree(hostGroups, panelGroups, rows) {
  const roots = new Map();
  function add(nodes, kind, siblings) {
    for (const group of nodes) {
      const name = group.title ?? group.name;
      const id = kind + ':' + (group.value ?? group.key);
      if (!siblings.has(name)) siblings.set(name, {name, ids: [], branches: [], children: new Map()});
      const node = siblings.get(name);
      node.ids.push(id);
      node.branches.push({kind, id: group.value ?? group.key, canManage: group.can_manage === true});
      add(group.children || [], kind, node.children);
    }
  }
  add(hostGroups, 'host', roots);
  add(panelGroups, 'panel', roots);

  const members = new Map();
  for (const row of rows) {
    for (const id of row.groupKeys) {
      if (!members.has(id)) members.set(id, new Set());
      members.get(id).add(row.key);
    }
  }
  const groups = new Map();
  function flatten(nodes, parent = []) {
    return [...nodes.values()].map(node => {
      const path = [...parent, node.name];
      const key = JSON.stringify(path);
      const children = flatten(node.children, path);
      const ids = new Set(node.ids);
      const records = new Set();
      for (const child of children) {
        groups.get(child.key).ids.forEach(id => ids.add(id));
      }
      ids.forEach(id => members.get(id)?.forEach(row => records.add(row)));
      groups.set(key, {ids, preferredGroup: node.ids[0], branches: node.branches, path});
      return {key, title: node.name, count: records.size, children};
    });
  }
  const tree = flatten(roots);
  return {tree, groups};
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
      addresses: Object.values(serverAddresses(row)).flat(),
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
