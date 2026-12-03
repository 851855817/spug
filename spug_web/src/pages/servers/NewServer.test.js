import React from 'react';
import ReactDOM from 'react-dom';
import {act, Simulate} from 'react-dom/test-utils';
import {http} from 'libs';
import NewServer from './NewServer';

const mockHost = {prepare: jest.fn(), persist: jest.fn()};
const mockPanel = {prepare: jest.fn(), persist: jest.fn()};
jest.mock('libs', () => ({http: {get: jest.fn(), post: jest.fn()}}));
jest.mock('../host/Form', () => ({controller}) => {
  require('react').useImperativeHandle(controller, () => mockHost);
  return <div>SSH 配置</div>;
});
jest.mock('../baota/PanelForm', () => ({controller}) => {
  require('react').useImperativeHandle(controller, () => mockPanel);
  return <div>宝塔配置</div>;
});

let node;
const done = jest.fn();
const hostGroups = [{key: 8, title: '生产', children: []}];
const panelGroups = [{id: 19, name: '生产', parent_id: null}];
const access = {is_supper: true, has: () => true};
beforeAll(() => {
  window.matchMedia = window.matchMedia || (() => ({matches: false, addListener() {}, removeListener() {}}));
});
beforeEach(() => {
  node = document.createElement('div');
  document.body.appendChild(node);
  mockHost.prepare.mockResolvedValue({name: 'server', hostname: '192.0.2.1'});
  mockPanel.prepare.mockResolvedValue({name: 'server', url: 'https://example.test'});
  mockHost.persist.mockResolvedValue({id: 1});
  mockPanel.persist.mockResolvedValue({id: 2});
  http.get.mockReset();
  http.post.mockReset().mockResolvedValue({});
});
afterEach(() => {
  act(() => {ReactDOM.unmountComponentAtNode(node);});
  node.remove();
  jest.clearAllMocks();
});
const render = async (props = {}) => {
  await act(async () => {
    ReactDOM.render(<NewServer hostGroups={hostGroups} panelGroups={panelGroups} access={access} hostReason="" panelReason="" canLink
      onSaved={done} onCancel={jest.fn()} onRefresh={jest.fn()} {...props}/>, node);
  });
  act(() => Simulate.change(document.getElementById('server-base_name'), {target: {value: 'server'}}));
};
const check = label => act(() => {document.querySelector('input[aria-label="' + label + '"]').click();});
const save = async () => {
  const button = [...document.querySelectorAll('.ant-modal-footer button')].find(item => item.classList.contains('ant-btn-primary'));
  await act(async () => Simulate.click(button));
};
test('an optional panel-only configuration never validates or writes SSH', async () => {
  await render();
  check('配置宝塔面板');
  await save();
  expect(mockPanel.prepare).toHaveBeenCalledWith('server');
  expect(mockPanel.persist).toHaveBeenCalledTimes(1);
  expect(mockPanel.persist.mock.calls[0][0].group_id).toBe(19);
  expect(mockHost.prepare).not.toHaveBeenCalled();
  expect(mockHost.persist).not.toHaveBeenCalled();
  expect(http.post).not.toHaveBeenCalled();
  expect(done).toHaveBeenCalledTimes(1);
});
test('all selected sections must validate before either connection is saved', async () => {
  mockPanel.prepare.mockRejectedValueOnce({errorFields: []});
  await render();
  check('配置 SSH'); check('配置宝塔面板');
  await save();
  expect(mockHost.persist).not.toHaveBeenCalled();
  expect(mockPanel.persist).not.toHaveBeenCalled();
  expect(done).not.toHaveBeenCalled();
});

const enterExpiry = value => {
  const input = document.querySelector('input[aria-label="到期时间"]');
  act(() => Simulate.mouseDown(input));
  act(() => Simulate.change(input, {target: {value}}));
  act(() => Simulate.keyDown(input, {which: 13}));
};
const expiryRecord = key => ({can_edit: true, asset: {key, version: 'v1', manual_expiry: null, owner: {id: 9},
  followup: 'contacted', reminder_enabled: false, exempt: false, note: '原备注'}});

test.each([
  [['配置 SSH'], 'host:1', undefined],
  [['配置宝塔面板'], 'panel:2', null],
  [['配置宝塔面板'], 'host:91', 91],
  [['配置 SSH', '配置宝塔面板'], 'host:1', undefined],
])('registers one expiry date for %j under the canonical asset %s', async (selected, key, linkedHost) => {
  if (linkedHost !== undefined) http.get.mockResolvedValueOnce({sources: [{id: 2, linked_host_id: linkedHost}]});
  const endpoint = '/api/ops/expiry/assets/' + key + '/';
  http.get.mockResolvedValueOnce(expiryRecord(key));
  await render();
  enterExpiry('2031-02-10');
  selected.forEach(check);
  await save();
  expect(http.post).toHaveBeenLastCalledWith(endpoint, {version: 'v1', manual_expiry: '2031-02-10', owner_id: 9,
    followup: 'contacted', reminder_enabled: false, exempt: false, note: '原备注'}, expect.any(Object));
  expect(done).toHaveBeenCalledTimes(1);
  if (selected.length === 2) expect(http.post.mock.calls.map(([path]) => path))
    .toEqual(['/api/baota/monitor/link/', endpoint]);
});

test('a date retry does not recreate connections, repeat linking, or record an already saved date twice', async () => {
  const key = 'host:1';
  http.get.mockResolvedValueOnce(expiryRecord(key));
  http.post.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('lost date response'));
  await render();
  enterExpiry('2031-02-10');
  check('配置 SSH'); check('配置宝塔面板');
  await save();
  expect(document.body.textContent).toContain('服务器已保存，到期时间未能确认');
  expect(done).not.toHaveBeenCalled();
  const detail = expiryRecord(key);
  detail.asset.manual_expiry = '2031-02-10';
  http.get.mockResolvedValueOnce(detail);
  await save();
  expect(mockHost.persist).toHaveBeenCalledTimes(1);
  expect(mockPanel.persist).toHaveBeenCalledTimes(1);
  expect(http.post).toHaveBeenCalledTimes(2);
  expect(done).toHaveBeenCalledTimes(1);
});

test('only users with expiry editing access see the date field', async () => {
  await render({access: {has: code => code !== 'ops.expiry.edit'}});
  expect(document.querySelector('input[aria-label="到期时间"]')).toBeNull();
});
test('retrying the remaining section does not recreate the successful SSH record', async () => {
  mockPanel.persist.mockRejectedValueOnce('面板分组已变化');
  await render();
  check('配置 SSH'); check('配置宝塔面板');
  await save();
  expect(mockHost.persist).toHaveBeenCalledTimes(1);
  expect(mockHost.persist.mock.calls[0][0].group_ids).toEqual([8]);
  expect(mockPanel.persist.mock.calls[0][0].group_id).toBe(19);
  expect(done).not.toHaveBeenCalled();
  await save();
  expect(mockHost.persist).toHaveBeenCalledTimes(1);
  expect(http.post).toHaveBeenCalledWith('/api/baota/monitor/link/', {panel_id: 2, host_id: 1},
    expect.objectContaining({deferResourceRefresh: true}));
  expect(done).toHaveBeenCalledTimes(1);
});

test('a shared group missing on the panel side is created only after both connections validate', async () => {
  mockPanel.prepare.mockRejectedValueOnce({errorFields: []});
  http.get.mockResolvedValueOnce([]).mockResolvedValueOnce(panelGroups);
  await render({panelGroups: []});
  check('配置 SSH'); check('配置宝塔面板');
  await save();
  expect(http.post).not.toHaveBeenCalled();
  await save();
  expect(http.post).toHaveBeenNthCalledWith(1, '/api/baota/group/', {name: '生产', parent_id: null}, expect.any(Object));
  expect(mockHost.persist.mock.calls[0][0].group_ids).toEqual([8]);
  expect(mockPanel.persist.mock.calls[0][0].group_id).toBe(19);
  expect(done).toHaveBeenCalledTimes(1);
});
test('a lost save response blocks blind retry', async () => {
  mockPanel.persist.mockRejectedValueOnce(new Error('Request error: Network Error'));
  await render();
  check('配置宝塔面板');
  await save();
  const button = document.querySelector('.ant-modal-footer .ant-btn-primary');
  expect(button.disabled).toBe(true);
  expect(document.body.textContent).toContain('保存结果未确认');
  expect(done).not.toHaveBeenCalled();
});

test('a successful API response without a record identifier blocks blind retry', async () => {
  mockPanel.persist.mockResolvedValueOnce({});
  await render();
  check('配置宝塔面板');
  await save();
  expect(document.querySelector('.ant-modal-footer .ant-btn-primary').disabled).toBe(true);
  expect(document.body.textContent).toContain('保存结果未确认');
  expect(done).not.toHaveBeenCalled();
});

test.each([
  ['host', '添加并关联宝塔', mockPanel, mockHost, {group_id: 19}, {host_id: 91, panel_id: 2}],
  ['panel', '添加并关联 SSH', mockHost, mockPanel, {group_ids: [8]}, {host_id: 1, panel_id: 91}],
])('adding a connection to an existing %s inherits its group and retries only the association',
  async (kind, title, target, existing, groupPayload, linkPayload) => {
    http.post.mockRejectedValueOnce('fixture link failed');
    await render({attachment: {kind, record: {id: 91, name: '既有服务器'}, groupPath: ['生产']}});
    expect(document.querySelector('.ant-modal-title').textContent).toBe(title);
    expect(document.querySelector('#new-server-group')).toBeNull();
    expect(document.querySelector('input[aria-label="到期时间"]')).toBeNull();
    expect(document.body.textContent).toContain('沿用服务器分组');
    await save();
    expect(target.persist).toHaveBeenCalledWith(expect.objectContaining(groupPayload), expect.any(Object));
    expect(existing.persist).not.toHaveBeenCalled();
    expect(http.post).toHaveBeenCalledWith('/api/baota/monitor/link/', linkPayload, expect.any(Object));
    expect(done).not.toHaveBeenCalled();
    await save();
    expect(target.persist).toHaveBeenCalledTimes(1);
    expect(http.post).toHaveBeenCalledTimes(2);
    expect(done).toHaveBeenCalledTimes(1);
  });
