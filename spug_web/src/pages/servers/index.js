import React, {useCallback, useEffect, useRef, useState} from 'react';
import {observer} from 'mobx-react';
import {Redirect, useHistory, useLocation} from 'react-router-dom';
import {Alert, Button, Card, Descriptions, Drawer, Dropdown, Input, Modal, Select, Space, Switch, Tag, TreeSelect, message} from 'antd';
import {DownOutlined, PlusOutlined, ReloadOutlined} from '@ant-design/icons';
import {Breadcrumb} from 'components';
import Table from 'components/ResizableTable';
import ResourceMonitorButton from 'components/ResourceMonitorButton';
import {ResourceMonitorProvider, useResourceMonitorContext} from 'components/ResourceMonitorSwitch';
import {http} from 'libs';
import {useResourceAccess} from 'resources/ResourceAccess';
import {quotaText} from 'resources/access';
import HostDetail from '../host/Detail';
import HostForm from '../host/Form';
import hostStore from '../host/store';
import PanelForm from '../baota/PanelForm';
import {buildGroupTree} from '../baota/helpers';
import usePanelLogin from '../baota/usePanelLogin';
import LinkSettings from '../server-monitor/LinkSettings';
import {buildServers, filterServers} from './inventory';
import NewServer from './NewServer';
import {canCreateGroup, serverGroupPath} from './serverGroups';

const types = [
  {value: '', label: '全部接入方式'}, {value: 'host', label: '仅 SSH'},
  {value: 'panel', label: '仅宝塔'}, {value: 'both', label: 'SSH ＋ 宝塔'},
];

function groupedTree(nodes, kind) {
  return nodes.map(node => ({
    title: node.title ?? node.name,
    value: kind + ':' + (node.value ?? node.key),
    children: groupedTree(node.children || [], kind),
  }));
}

function describeGroups(nodes, names, orderedGroups) {
  for (const group of nodes) {
    names.set(group.value, group.title);
    const children = new Set([group.value]);
    orderedGroups.set(group.value, children);
    describeGroups(group.children, names, orderedGroups);
    group.children.forEach(child => orderedGroups.get(child.value).forEach(key => children.add(key)));
  }
}

function firstManageableGroup(groups, access) {
  for (const group of groups) {
    if (access.is_supper || group.can_manage) return group.value ?? group.key;
    const child = firstManageableGroup(group.children || [], access);
    if (child) return child;
  }
}

function sourcesOf(row) {
  return [
    ...row.panels.map(panel => ({kind: 'panel', ...panel})),
    ...(row.host ? [{kind: 'host', ...row.host}] : []),
  ];
}

function ServerMonitor({row}) {
  const panels = useResourceMonitorContext('panel');
  const hosts = useResourceMonitorContext('host');
  const sources = sourcesOf(row);
  const active = source => (source.kind === 'panel' ? panels : hosts).sources[source.id]?.enabled;
  const target = sources.find(active) || sources[0];
  return <ResourceMonitorButton key={target.kind + ':' + target.id} kind={target.kind} id={target.id} name={row.name}/>;
}

function ServerMonitorControl({row, access, unavailable}) {
  const {byKind} = useResourceMonitorContext();
  const sources = sourcesOf(row);
  const anchor = row.host ? {kind: 'host', id: row.host.id} : {kind: 'panel', id: row.panels[0].id};
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const canEdit = sources.every(({kind, id}) => access.canManage(kind, id, 'monitor.server.configure'));
  const states = sources.map(({kind, id}) => byKind[kind]?.sources[id]);
  const loadError = sources.some(({kind}) => byKind[kind]?.loadError);
  const ready = !unavailable && !loadError && states.every(Boolean);

  useEffect(() => {
    mounted.current = true;
    return () => {mounted.current = false;};
  }, []);

  async function save(enabled) {
    if (inFlight.current || !ready || !canEdit) return;
    inFlight.current = true;
    setSaving(true);
    setFailed(false);
    try {
      const result = await http.post('/api/baota/monitor/settings/', {
        ...anchor, server: true, enabled, sources: row.sourceKeys,
      });
      if (!Array.isArray(result?.sources)) throw new Error('Missing monitor settings');
      byKind.host.applySources(result.sources.filter(source => source.kind === 'host'));
      byKind.panel.applySources(result.sources.filter(source => source.kind === 'panel'));
    } catch (_) {
      if (mounted.current) setFailed(true);
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  return <Card size="small">
    <Space>
      <label htmlFor="server-monitor-enabled">服务器监控</label>
      <Switch id="server-monitor-enabled" size="small" aria-label="服务器监控"
        checked={states.some(source => source?.enabled === true)} loading={saving}
        disabled={!ready || !canEdit} onChange={save}/>
    </Space>
    {loadError && <div role="alert">监控状态加载失败，请刷新</div>}
    {failed && <div role="alert">监控设置保存失败，请刷新后重试</div>}
  </Card>;
}

export function LegacyServers({location}) {
  const source = location.pathname === '/baota' ? 'panel' : 'host';
  const params = new URLSearchParams(location.search);
  params.set('source', source);
  return <Redirect to={{pathname: '/servers', search: '?' + params.toString(), hash: location.hash}}/>;
}

export default observer(function Servers() {
  const access = useResourceAccess();
  const canHosts = access.has('host.host.view');
  const canPanels = access.has('baota.panel.view');
  const [loading, setLoading] = useState(true);
  const [hostReady, setHostReady] = useState(false);
  const [panelReady, setPanelReady] = useState(false);
  const [failures, setFailures] = useState([]);
  const [panels, setPanels] = useState([]);
  const [panelGroups, setPanelGroups] = useState([]);
  const [monitorRevision, setMonitorRevision] = useState(0);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const version = ++generation.current;
    setLoading(true);
    setMonitorRevision(value => value + 1);
    const errors = [];
    const jobs = [];
    if (canHosts) jobs.push(Promise.all([hostStore.fetchRecords(), hostStore.fetchGroups()]).then(() => {
      if (version === generation.current) setHostReady(true);
    }).catch(() => errors.push('SSH')));
    if (canPanels) jobs.push(Promise.all([http.get('/api/baota/'), http.get('/api/baota/group/')]).then(([records, groups]) => {
      if (version === generation.current) {
        setPanels(records);
        setPanelGroups(groups);
        setPanelReady(true);
      }
    }).catch(() => errors.push('宝塔')));
    await Promise.all(jobs);
    if (version === generation.current) {
      setFailures(errors);
      setLoading(false);
    }
  }, [canHosts, canPanels]);

  useEffect(() => {
    const current = generation;
    refresh();
    return () => {current.current++;};
  }, [refresh]);

  // The shared account context can revoke a record without changing the role.
  const hosts = canHosts && hostReady
    ? hostStore.rawRecords.filter(host => access.is_supper || access.hosts?.some(item => item.id === host.id)) : [];
  const visiblePanels = canPanels && panelReady
    ? panels.filter(panel => access.is_supper || access.panels?.some(item => item.id === panel.id)) : [];
  const hostGroups = canHosts && hostReady ? hostStore.treeData : [];
  return <ResourceMonitorProvider kind="host" revision={monitorRevision} enabled={canHosts}>
    <ResourceMonitorProvider kind="panel" revision={monitorRevision} enabled={canPanels}>
      <Inventory {...{hosts, panels: visiblePanels, hostGroups, panelGroups, loading, failures, refresh, canHosts, canPanels}}/>
    </ResourceMonitorProvider>
  </ResourceMonitorProvider>;
});

const Inventory = observer(function Inventory({hosts, panels, hostGroups, panelGroups, loading, failures, refresh, canHosts, canPanels}) {
  const access = useResourceAccess();
  const history = useHistory();
  const location = useLocation();
  const query = new URLSearchParams(location.search);
  const source = query.get('source');
  const legacyId = query.get('id');
  const targetKey = ['host', 'panel'].includes(source) && /^[1-9]\d*$/.test(legacyId || '') ? source + ':' + legacyId : undefined;
  const [detailsKey, setDetailsKey] = useState(null);
  const [kind, setKind] = useState('');
  const [word, setWord] = useState('');
  const [group, setGroup] = useState();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [newServer, setNewServer] = useState(false);
  const [attachment, setAttachment] = useState(null);
  const [panelForm, setPanelForm] = useState(null);
  const [association, setAssociation] = useState(null);
  const [matching, setMatching] = useState(false);
  const {openPanel, openingIds} = usePanelLogin();
  const panelMonitor = useResourceMonitorContext('panel');
  const canLink = access.is_supper && canHosts && canPanels;
  const defaultHostGroup = firstManageableGroup(hostGroups, access);
  const canAddHost = canHosts && access.has('host.host.add');
  const canAddPanel = canPanels && access.has('baota.panel.add');
  const quotaReason = access.canAdd ? '' : '服务器额度不足，请联系管理员';
  const hostReason = !canAddHost ? '需要新增 SSH 主机权限'
    : quotaReason || (failures.includes('SSH') ? 'SSH 分组读取失败，请先刷新' : '');
  const standaloneHostReason = hostReason || (!defaultHostGroup ? '需要可管理的 SSH 分组' : '');
  const newHostReason = canCreateGroup(access, 'host') ? hostReason : standaloneHostReason;
  const panelGroupAvailable = panelGroups.some(item => access.is_supper || item.can_manage);
  const panelReason = !canAddPanel ? '需要新增宝塔面板权限'
    : quotaReason || (failures.includes('宝塔') ? '宝塔分组读取失败，请先刷新' : '') ||
      (!panelGroupAvailable && !access.has('baota.group.manage') ? '需要可管理的宝塔分组，请联系管理员' : '');
  const panelTree = buildGroupTree(panelGroups);
  const groups = [...groupedTree(hostGroups, 'host'), ...groupedTree(panelTree, 'panel')];
  const hostGroupTree = groups.filter(node => node.value.startsWith('host:'));
  const panelGroupTree = groups.filter(node => node.value.startsWith('panel:'));
  const filterTree = [
    ...(hostGroupTree.length ? [{title: 'SSH 分组', value: 'host', selectable: false, children: hostGroupTree}] : []),
    ...(panelGroupTree.length ? [{title: '宝塔分组', value: 'panel', selectable: false, children: panelGroupTree}] : []),
  ];
  const groupNames = new Map(), groupDescendants = new Map();
  describeGroups(groups, groupNames, groupDescendants);

  const awaitingLinks = canHosts && canPanels && !panelMonitor.ready && !panelMonitor.loadError;
  const allRows = awaitingLinks ? [] : buildServers(hosts, panels, panelMonitor.sources);
  const activeLegacy = allRows.find(row => row.sourceKeys.includes(targetKey));
  const rows = filterServers(allRows, {
    kind, word, groupKeys: groupDescendants.get(group), targetKey,
  });
  const details = allRows.find(row => row.sourceKeys.includes(detailsKey));
  const hostGroupPath = details?.host?.group_ids?.map(id => serverGroupPath(hostGroups, id)).find(Boolean);
  const panelGroupPath = serverGroupPath(panelTree, details?.panels[0]?.group_id);
  const attachPanelReason = panelReason || (!hostGroupPath ? '请先为当前服务器设置分组' : '');
  const attachHostReason = newHostReason || (!panelGroupPath ? '请先为当前服务器设置分组' : '');
  const selectedPage = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)));

  useEffect(() => {
    if (targetKey) setDetailsKey(targetKey);
  }, [targetKey]);

  useEffect(() => () => {
    hostStore.formVisible = false;
    hostStore.detailVisible = false;
  }, []);

  function closeDetails() {
    setDetailsKey(null);
    if (targetKey) history.replace('/servers');
  }

  function startLink(panel) {
    if (!canLink) return;
    setAssociation(panel);
  }

  async function matchExisting() {
    if (!canLink || matching) return;
    setMatching(true);
    try {
      const {linked} = await http.post('/api/baota/monitor/link/', {auto_match: true});
      if (linked) {
        message.success('已合并 ' + linked + ' 台服务器');
        await refresh();
      } else {
        message.info('没有找到可唯一匹配的同 IP 记录');
      }
    } catch (_) {
      // The shared HTTP client displays request errors.
    } finally {
      setMatching(false);
    }
  }

  function remove(kind, record) {
    const label = kind === 'host' ? 'SSH 接入' : '宝塔接入';
    Modal.confirm({
      title: '删除' + label + '“' + record.name + '”？',
      content: '将删除所选的接入记录及已保存的连接信息。',
      okText: '删除', cancelText: '取消', okButtonProps: {danger: true},
      onOk: async () => {
        await http.delete(kind === 'host' ? '/api/host/' : '/api/baota/', {params: {id: record.id}});
        await refresh();
      },
    });
  }

  function terminal(host) {
    return access.canManage('host', host.id, 'host.console.view')
      ? <Button type="link" size="small" onClick={() => window.open('/ssh?id=' + host.id, '_blank', 'noopener')}>终端</Button> : null;
  }

  function panelAction(panel) {
    if (panel.has_api_key && panel.api_base_url && access.canManage('panel', panel.id, 'baota.panel.login')) {
      return <Button type="link" size="small" loading={!!openingIds[panel.id]} onClick={() => openPanel(panel)}>打开宝塔</Button>;
    }
    return <a href={panel.url} target="_blank" rel="noopener noreferrer">宝塔登录页</a>;
  }

  const operations = [
    ...(canHosts ? [{key: 'host', label: 'SSH 分组、导入与验证'}] : []),
    ...(canPanels ? [{key: 'panel', label: '宝塔分组与接入列表'}] : []),
  ];
  const chosenPanelGroup = group?.startsWith('panel:') ? Number(group.slice(6)) : undefined;
  const newPanelGroup = panelGroups.find(item => item.id === chosenPanelGroup && (access.is_supper || item.can_manage))?.id ||
    panelGroups.find(item => access.is_supper || item.can_manage)?.id;

  const columns = [
    {title: '服务器名称', key: 'name', width: 200,
      render: (_, row) => <Button type="link" size="small" onClick={() => setDetailsKey(row.key)}>{row.name}</Button>},
    {title: 'IP 地址', key: 'addresses', width: 235, render: (_, row) => row.addresses.join(' · ') || '—'},
    {title: '分组', key: 'groups', width: 200,
      render: (_, row) => [...new Set(row.groupKeys.map(key => groupNames.get(key)).filter(Boolean))].join('、') || '—'},
    {title: '接入方式', key: 'kind', width: 160, render: (_, row) => <>
      {row.host && <Tag>SSH</Tag>}
      {!!row.panels.length && <Tag>{row.panels.length > 1 ? '宝塔 × ' + row.panels.length : '宝塔'}</Tag>}
    </>},
    {title: '监控', key: 'monitor', width: 88, render: (_, row) => <ServerMonitor row={row}/>},
    {title: '操作', key: 'actions', width: 238, render: (_, row) => <Space wrap size={8}>
      {row.host && terminal(row.host)}
      {row.panels.length === 1 && panelAction(row.panels[0])}
      {row.panels.length > 1 && <Button type="link" size="small" onClick={() => setDetailsKey(row.key)}>打开宝塔…</Button>}
      <Button type="link" size="small" onClick={() => setDetailsKey(row.key)}>管理</Button>
    </Space>},
  ];

  return <div style={{flex: '1 0 auto', minWidth: 0}}>
    <Breadcrumb><Breadcrumb.Item>首页</Breadcrumb.Item><Breadcrumb.Item>服务器管理</Breadcrumb.Item></Breadcrumb>
    <Card bodyStyle={{padding: 16}}>
      <Space wrap style={{marginBottom: 14}}>
        <Input allowClear aria-label="搜索服务器" placeholder="搜索名称或 IP" value={word}
          onChange={event => {setWord(event.target.value); setPage(1);}}/>
        <Select aria-label="接入方式" style={{width: 148}} value={kind} options={types}
          onChange={value => {setKind(value); setPage(1);}}/>
        <TreeSelect aria-label="筛选分组" allowClear placeholder="全部分组" style={{width: 168}} value={group} treeData={filterTree}
          onChange={value => {setGroup(value); setPage(1);}}/>
        <Button icon={<ReloadOutlined/>} onClick={refresh} loading={loading}>刷新</Button>
        {(canAddHost || canAddPanel) && <Button type="primary" icon={<PlusOutlined/>}
          disabled={loading} onClick={() => setNewServer(true)}>新增服务器</Button>}
        {canLink && <Button disabled={loading || awaitingLinks || !!failures.length || panelMonitor.loadError}
          loading={matching} onClick={matchExisting}>合并同 IP</Button>}
        {access.has('ops.expiry.view') && <Button onClick={() => history.push('/host/expiry')}>到期管理</Button>}
        <Dropdown menu={{items: operations, onClick: ({key}) => history.push(key === 'host' ? '/host/tools' : '/baota/tools')}}>
          <Button>更多 <DownOutlined/></Button>
        </Dropdown>
        {access.quota && <span>{quotaText(access.quota)}</span>}
        {targetKey && <Button type="link" onClick={() => {setDetailsKey(null); history.replace('/servers');}}>查看全部服务器</Button>}
      </Space>
      {!!failures.length && <Alert showIcon type="warning" style={{marginBottom: 12}}
        message={failures.join('、') + '列表读取失败，请刷新后重试'}/>}
      {panelMonitor.loadError && canPanels && canHosts && <Alert showIcon type="warning" style={{marginBottom: 12}}
        message="关联信息读取失败，刷新后可重新核对服务器归并结果。"/>}
      <Table resizeKey="servers:1" rowKey="key" columns={columns} dataSource={rows} scroll={{x: 1120}} loading={loading || awaitingLinks}
        locale={{emptyText: targetKey && !activeLegacy ? '接入记录不存在或已无权查看' : '没有匹配的服务器'}}
        pagination={{current: selectedPage, pageSize, total: rows.length, showSizeChanger: true, showTotal: total => '共 ' + total + ' 台',
          onChange: (next, size) => {setPage(size === pageSize ? next : 1); setPageSize(size);}}}/>
    </Card>
    <Drawer title={details?.name} open={!!details} width="min(560px, 100vw)" onClose={closeDetails}>
      {details && <Space direction="vertical" size="middle" style={{width: '100%'}}>
        <ServerMonitorControl key={details.key} row={details} access={access}
          unavailable={loading || !!failures.length || (canPanels && panelMonitor.loadError)}/>
        {details.host && <Card size="small" title="SSH">
          <Descriptions column={1} size="small">
            <Descriptions.Item label="连接地址">{details.host.hostname}:{details.host.port}</Descriptions.Item>
            <Descriptions.Item label="登录用户">{details.host.username}</Descriptions.Item>
          </Descriptions>
          <Space wrap>
            {terminal(details.host)}
            <Button onClick={() => hostStore.showDetail(details.host)}>主机详情</Button>
            {access.canManage('host', details.host.id, 'host.host.edit') &&
              <Button onClick={() => hostStore.showForm(details.host)}>编辑 SSH</Button>}
            {access.canManage('host', details.host.id, 'host.host.del') &&
              <Button danger onClick={() => remove('host', details.host)}>删除 SSH</Button>}
          </Space>
        </Card>}
        {details.panels.map(panel => <Card key={panel.id} size="small" title={panel.name + ' · 宝塔'}>
          <Descriptions column={1} size="small">
            <Descriptions.Item label="面板地址">{panel.url}</Descriptions.Item>
            <Descriptions.Item label="登录账号">{panel.username}</Descriptions.Item>
            <Descriptions.Item label="API">{panel.api_checked_at ? '宝塔 ' + panel.api_version : panel.has_api_key ? '待验证' : '未配置'}</Descriptions.Item>
          </Descriptions>
          <Space wrap>
            {panelAction(panel)}
            {access.canManage('panel', panel.id, 'baota.panel.edit') &&
              <Button onClick={() => setPanelForm(panel)}>编辑宝塔</Button>}
            {canLink && <Button onClick={() => startLink(panel)}>关联设置</Button>}
            {access.canManage('panel', panel.id, 'baota.panel.del') &&
              <Button danger onClick={() => remove('panel', panel)}>删除宝塔</Button>}
          </Space>
          {panel.has_api_key && access.canManage('panel', panel.id, 'baota.panel.login') &&
            <a href={panel.url} target="_blank" rel="noopener noreferrer">手动登录</a>}
        </Card>)}
        {canLink && details.host && !details.panels.length && !panelMonitor.loadError &&
          <Button disabled={loading || !!attachPanelReason} title={attachPanelReason || undefined}
          onClick={() => setAttachment({kind: 'host', record: details.host, groupPath: hostGroupPath})}>添加并关联宝塔</Button>}
        {canLink && !details.host && !!details.panels.length && !panelMonitor.loadError &&
          <Button disabled={loading || !!attachHostReason} title={attachHostReason || undefined}
            onClick={() => setAttachment({kind: 'panel', record: details.panels[0], groupPath: panelGroupPath})}>添加并关联 SSH</Button>}
      </Space>}
    </Drawer>
    {canHosts && hostStore.detailVisible && hosts.some(host => host.id === hostStore.record.id) && <HostDetail/>}
    {(newServer || attachment) && <NewServer hostGroups={hostGroups} panelGroups={panelGroups}
      preferredGroup={group} access={access} attachment={attachment}
      hostReason={newHostReason} panelReason={panelReason}
      canLink={canLink} onCancel={() => {setNewServer(false); setAttachment(null);}} onRefresh={refresh}
      onSaved={() => {setNewServer(false); setAttachment(null); refresh();}}/>}
    {canHosts && hostStore.formVisible && <HostForm onSaved={refresh}/>}
    {canPanels && panelForm && <PanelForm record={panelForm} groups={panelGroups} selectedGroup={newPanelGroup}
      onSaved={() => {setPanelForm(null); refresh();}} onChecked={refresh} onCancel={() => setPanelForm(null)}/>}
    {canLink && association && <LinkSettings
      card={{...association, panel_id: association.id, address: association.url,
        linked_host_id: panelMonitor.sources[association.id]?.linked_host_id}}
      onCancel={() => setAssociation(null)}
      onSaved={() => {setAssociation(null); refresh();}}/>}
  </div>;
});
