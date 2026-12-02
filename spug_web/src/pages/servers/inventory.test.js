import {buildServers, filterServers} from './inventory';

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
