import {buildServers, filterServers, serverAddresses, serverGroupTree} from './inventory';

const hosts = [
  {id: 1, name: '生产', hostname: '192.0.2.1', group_ids: [1]},
  {id: 2, name: '测试', hostname: '192.0.2.2', group_ids: [2]},
];
const panels = [
  {id: 10, name: '生产宝塔', url: 'https://192.0.2.1:8888/private', group_id: 1},
  {id: 11, name: '另一宝塔', url: 'https://192.0.2.2:8888/another', group_id: 2},
  {id: 12, name: '第二个宝塔', url: 'https://192.0.2.3:8888/third', group_id: 2},
];
const associations = {10: {linked_host_id: 1}, 12: {linked_host_id: 1}};

test('groups confirmed connections and never infers identity from matching IPs', () => {
  const rows = buildServers(hosts, panels, associations);
  expect(rows.map(row => [row.key, row.panels.map(panel => panel.id)])).toEqual([
    ['host:1', [10, 12]], ['host:2', []], ['panel:11', [11]],
  ]);
  expect(filterServers(rows, {kind: 'both', word: '第二个'}).map(row => row.key)).toEqual(['host:1']);
  expect(filterServers(rows, {kind: 'panel', word: 'another'})).toEqual([]);
  expect(filterServers(rows, {kind: 'panel', groupKeys: new Set(['panel:2'])}).map(row => row.key)).toEqual(['panel:11']);
});

test('a confirmed link cannot introduce an invisible host into the panel-only view', () => {
  const rows = buildServers([], panels, associations);
  expect(rows.every(row => row.host === null)).toBe(true);
  expect(filterServers(rows, {kind: 'both'})).toEqual([]);
  expect(filterServers(rows, {targetKey: 'panel:12'}).map(row => row.key)).toEqual(['panel:12']);
});

test('an old link for a panel can locate the merged server after association', () => {
  const rows = buildServers(hosts, panels, associations);
  expect(filterServers(rows, {targetKey: 'panel:12'}).map(row => row.key)).toEqual(['host:1']);
  expect(filterServers(rows, {groupKeys: new Set(['host:2'])}).map(row => row.key)).toEqual(['host:2']);
});

test('same-path groups count merged servers once and preserve the complete filter', () => {
  const child = (key, name) => ({key, title: name, children: []});
  const ssh = [{...child(1, '客户'), children: [child(2, '测试')]}];
  const baota = [{...child(1, '客户'), children: [child(2, '测试')]}];
  const rows = buildServers(hosts, panels, associations);
  const {tree, groups} = serverGroupTree(ssh, baota, rows);
  expect(tree).toHaveLength(1);
  expect(tree[0].count).toBe(3);
  expect(tree[0].children[0].count).toBe(3);
  expect([...groups.get(tree[0].key).ids]).toEqual(['host:1', 'panel:1', 'host:2', 'panel:2']);
  expect(filterServers(rows, {groupKeys: groups.get(tree[0].children[0].key).ids}).map(row => row.key))
    .toEqual(['host:1', 'host:2', 'panel:11']);
});

test('address labels rely on saved public and private metadata and do not repeat endpoints', () => {
  expect(serverAddresses({host: {hostname: '192.0.2.1', public_ip_address: ['192.0.2.1'],
    private_ip_address: ['10.0.0.1']}, panels})).toEqual({
    publicIPs: ['192.0.2.1'], privateIPs: ['10.0.0.1'], endpoints: ['192.0.2.2', '192.0.2.3'],
  });
});
