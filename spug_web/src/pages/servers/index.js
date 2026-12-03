import React, {useCallback, useEffect, useRef, useState} from 'react';
import {observer} from 'mobx-react';
import {Redirect, useHistory, useLocation} from 'react-router-dom';
import {Alert, Avatar, Button, Card, Descriptions, Drawer, Input, Modal, Select, Space, Switch, Tag, Tooltip, message} from 'antd';
import {ExportOutlined, PlusOutlined, ReloadOutlined, SyncOutlined} from '@ant-design/icons';
import {Breadcrumb} from 'components';
import GroupListSplit from 'components/GroupListSplit';
import Table from 'components/ResizableTable';
import ResourceMonitorButton from 'components/ResourceMonitorButton';
import {ResourceMonitorProvider, useResourceMonitorContext} from 'components/ResourceMonitorSwitch';
import {blobToExcel, http, humanDate} from 'libs';
import {useResourceAccess} from 'resources/ResourceAccess';
import {quotaText} from 'resources/access';
import HostDetail from '../host/Detail';
import HostForm from '../host/Form';
import hostIcons from '../host/icons';
import hostStore from '../host/store';
import PanelForm from '../baota/PanelForm';
import {buildGroupTree} from '../baota/helpers';
import usePanelLogin from '../baota/usePanelLogin';
import LinkSettings from '../server-monitor/LinkSettings';
import {buildServers, filterServers, serverAddresses, serverGroupTree} from './inventory';
import NewServer from './NewServer';
import GroupManager from './GroupManager';
import {canCreateGroup, serverGroupOptions, serverGroupPath} from './serverGroups';
import styles from './index.module.less';

const types = [
  {value: '', label: '全部接入方式'}, {value: 'host', label: '仅 SSH'},
  {value: 'panel', label: '仅宝塔'}, {value: 'both', label: 'SSH ＋ 宝塔'},
];

function hardwareSummary(host) {
  return [host.cpu > 0 && host.cpu + ' 核', host.memory > 0 && host.memory + ' GB']
    .filter(Boolean).join(' · ');
}

function panelHardwareSummary(configuration) {
  if (!configuration) return '';
  const {cpu_cores: cores, memory_mb: memory} = configuration;
  const memoryLabel = memory >= 1024 ? Math.round(memory / 1024 * 10) / 10 + ' GB' : memory + ' MB';
  return [cores > 0 && cores + ' 核', memory > 0 && memoryLabel].filter(Boolean).join(' · ');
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

function AddressList({row}) {
  const {publicIPs, privateIPs, endpoints} = serverAddresses(row);
  const sections = [
    {addresses: publicIPs, label: '公', title: '公网 IP', color: 'orange'},
    {addresses: privateIPs, label: '内', title: '内网 IP', color: 'blue'},
    {addresses: endpoints, ...(!row.host && {label: '面板', title: '宝塔面板访问地址'})},
  ];
  return row.addresses.length ? sections.flatMap(({addresses, label, title, color}) =>
    addresses.map(address => <div className={styles.address} key={address}>
      {label && <Tag title={title} className={styles.addressLabel} color={color}>{label}</Tag>}
      <span>{address}</span>
    </div>)) : '—';
}

function ServerMonitorControl({row, access, unavailable, onMissingPanelAPI, compact}) {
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
    const panel = row.panels[0];
    if (enabled && !row.host && (!panel.api_base_url || !panel.has_api_key)) {
      onMissingPanelAPI(panel.id);
      return;
    }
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

  const control = <Switch size="small" aria-label={compact ? row.name + '监控' : '服务器监控'}
    checked={states.some(source => source?.enabled === true)} loading={saving}
    disabled={!ready || !canEdit} onChange={save}/>;
  const error = loadError ? '监控状态加载失败，请刷新' : failed ? '监控设置保存失败，请刷新后重试' : null;
  if (compact) return <Tooltip title={error}>{control}</Tooltip>;
  return <Card size="small">
    <Space>
      <span>服务器监控</span>
      {control}
    </Space>
    {error && <div role="alert">{error}</div>}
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
  const [moveServerKey, setMoveServerKey] = useState(null);
  const [moveDestination, setMoveDestination] = useState();
  const [movingServer, setMovingServer] = useState(false);
  const moveInProgress = useRef(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [newServer, setNewServer] = useState(false);
  const [attachment, setAttachment] = useState(null);
  const [panelForm, setPanelForm] = useState(null);
  const [monitorPanelId, setMonitorPanelId] = useState(null);
  const monitorPanel = panels.find(panel => panel.id === monitorPanelId);
  const canConfigurePanel = !!monitorPanel && access.canManage('panel', monitorPanel.id, 'baota.panel.edit');
  const [association, setAssociation] = useState(null);
  const [matching, setMatching] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [syncingHostId, setSyncingHostId] = useState(null);
  const syncInProgress = useRef(false);
  const [syncingPanelId, setSyncingPanelId] = useState(null);
  const panelSyncInProgress = useRef(false);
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
  const awaitingLinks = canHosts && canPanels && !panelMonitor.ready && !panelMonitor.loadError;
  const allRows = awaitingLinks ? [] : buildServers(hosts, panels, panelMonitor.sources);
  const {tree, groups} = serverGroupTree(hostGroups, panelTree, allRows);
  const selectedGroup = groups.get(group);
  const preferredGroup = selectedGroup?.preferredGroup;
  const unavailable = loading || !!failures.length || (canPanels && panelMonitor.loadError);
  const activeLegacy = allRows.find(row => row.sourceKeys.includes(targetKey));
  const rows = filterServers(allRows, {
    kind, word, groupKeys: selectedGroup?.ids, targetKey,
  });
  const exportIds = rows.filter(row => row.host).map(row => row.host.id);
  const details = allRows.find(row => row.sourceKeys.includes(detailsKey));
  const movingRow = allRows.find(row => row.key === moveServerKey);
  const moveOptions = movingRow ? serverGroupOptions({host: hostGroups, panel: panelTree},
    {host: !!movingRow.host, panel: movingRow.panels.length > 0}, access)
    .filter(option => option.value.startsWith('[')) : [];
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

  async function syncHostConfiguration(id, automatic = false) {
    if (syncInProgress.current) return;
    syncInProgress.current = true;
    setSyncingHostId(id);
    try {
      const record = await hostStore.fetchExtend(id);
      if (!automatic && record) {
        if (record.private_ip_address?.length) message.success('配置信息已同步');
        else message.info('配置信息已同步，未采集到内网 IP');
      }
    } catch (_) {
      if (automatic) message.warning('SSH 已保存，配置信息同步失败。可在服务器列表中重试。');
    } finally {
      syncInProgress.current = false;
      setSyncingHostId(null);
    }
  }

  function syncButton(host, inline = false) {
    if (!access.canManage('host', host.id, 'host.host.verify')) return null;
    return <Button type={inline ? 'link' : 'default'} size={inline ? 'small' : undefined}
      aria-label={'同步' + host.name + '配置'} icon={<SyncOutlined/>}
      loading={syncingHostId === host.id} disabled={loading || (syncingHostId !== null && syncingHostId !== host.id)}
      onClick={() => syncHostConfiguration(host.id)}>同步配置</Button>;
  }

  async function syncPanelConfiguration(id) {
    if (panelSyncInProgress.current) return;
    panelSyncInProgress.current = true;
    setSyncingPanelId(id);
    try {
      await http.post('/api/baota/connection/', {id});
      await refresh();
      message.success('宝塔配置信息已同步');
    } catch (_) {
      // The shared HTTP client shows the API's error.
    } finally {
      panelSyncInProgress.current = false;
      setSyncingPanelId(null);
    }
  }

  function panelSyncButton(panel, inline = false) {
    if (!panel.has_api_key || !panel.api_base_url || !access.canManage('panel', panel.id, 'baota.panel.test')) return null;
    return <Button type={inline ? 'link' : 'default'} size={inline ? 'small' : undefined}
      aria-label={'同步' + panel.name + '配置'} icon={<SyncOutlined/>}
      loading={syncingPanelId === panel.id} disabled={loading || (syncingPanelId !== null && syncingPanelId !== panel.id)}
      onClick={() => syncPanelConfiguration(panel.id)}>同步配置</Button>;
  }

  async function refreshOnboarding(newHostId) {
    await refresh();
    if (newHostId && access.has('host.host.verify')) {
      await syncHostConfiguration(newHostId, true);
    }
  }

  function selectGroup(value) {
    setGroup(value);
    setPage(1);
    if (targetKey) closeDetails();
  }

  function canMoveServer(row) {
    return !!row && sourcesOf(row).every(({kind, id}) => {
      const owned = access.is_supper || (kind === 'host' ? access.hosts : access.panels)
        ?.some(record => record.id === id && record.source === 'owned');
      return owned && (kind === 'host' ? access.canManage(kind, id, 'host.group.move') ||
        access.canManage(kind, id, 'host.host.edit') : access.canManage(kind, id, 'baota.panel.edit'));
    });
  }

  function moveButton(row, inline = false) {
    if (!canMoveServer(row)) return null;
    return <Button type={inline ? 'link' : 'default'} size={inline ? 'small' : undefined} disabled={unavailable || awaitingLinks}
      onClick={() => {setMoveDestination(undefined); setMoveServerKey(row.key);}}>移动分组</Button>;
  }

  async function moveServer() {
    const destination = moveOptions.find(option => option.value === moveDestination);
    if (unavailable || awaitingLinks || !destination || !canMoveServer(movingRow) || moveInProgress.current) return;
    moveInProgress.current = true;
    setMovingServer(true);
    try {
      const result = await http.post('/api/baota/server-groups/membership/', {
        host_id: movingRow.host?.id ?? null, panel_ids: movingRow.panels.map(panel => panel.id),
        destination: destination.path,
      });
      setMoveServerKey(null);
      await refresh();
      selectGroup(JSON.stringify(result.path));
      message.success('服务器已移动至「' + result.path.join(' / ') + '」');
    } catch (_) {
      // The shared HTTP client reports the server's error.
    } finally {
      moveInProgress.current = false;
      setMovingServer(false);
    }
  }

  async function exportHosts() {
    if (exporting || !exportIds.length) return;
    setExporting(true);
    try {
      const response = await http.post('/api/host/export/', {ids: exportIds}, {responseType: 'blob', timeout: 60000});
      blobToExcel(response.data, humanDate() + '_SSH主机列表.xlsx');
    } catch (_) {
      // The shared HTTP client displays export errors.
    } finally {
      setExporting(false);
    }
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

  const columns = [
    {title: '服务器名称', key: 'name', width: 180, sorter: (a, b) => a.name.localeCompare(b.name), showSorterTooltip: false,
      render: (_, row) => <Button type="link" size="small" onClick={() => setDetailsKey(row.key)}>{row.name}</Button>},
    {title: 'IP 地址', key: 'addresses', width: 220, render: (_, row) => <AddressList row={row}/>},
    {title: '配置信息', key: 'configuration', width: 160, render: (_, {host, panels}) => {
      if (!host) {
        const panel = panels[0];
        const configuration = panel.server_configuration;
        const summary = panelHardwareSummary(configuration);
        const configured = panel.has_api_key && panel.api_base_url;
        if (!configured) return <span className={styles.muted}>未配置宝塔 API</span>;
        return <div>
          {summary && <div title="宝塔 API">{summary}</div>}
          {configuration?.system && <div className={styles.muted}>{configuration.system}</div>}
          {!summary && !configuration?.system && <Space size={4} wrap>
            <span className={styles.muted}>{configuration ? '无配置数据' : '未同步'}</span>
            {panelSyncButton(panel, true)}
          </Space>}
        </div>;
      }
      const summary = hardwareSummary(host);
      return <Space size={[6, 2]} wrap>
        {summary || host.os_name ? <>
          {hostIcons[host.os_type] && <Tooltip title={host.os_name}>
            <Avatar shape="square" size={16} src={hostIcons[host.os_type]}/></Tooltip>}
          <span>{summary || host.os_name}</span>
        </> : <span className={styles.muted}>未同步</span>}
        {(!summary || (!host.updated_at && !host.private_ip_address?.length)) && syncButton(host, true)}
      </Space>;
    }},
    {title: '监控', key: 'monitor', width: 110, render: (_, row) => <Space size={6}>
      <ServerMonitor row={row}/>
      {details?.key !== row.key && <ServerMonitorControl row={row} access={access} unavailable={unavailable}
        onMissingPanelAPI={setMonitorPanelId} compact/>}
    </Space>},
    {title: '接入方式', key: 'status', width: 180, render: (_, row) => <Space wrap size={[0, 4]}>
      {row.host && <Tag>SSH</Tag>}
      {!!row.panels.length && <Tag>{row.panels.length > 1 ? '宝塔 × ' + row.panels.length : '宝塔'}</Tag>}
    </Space>},
    {title: '操作', key: 'actions', width: 250, render: (_, row) => <Space wrap size={8}>
      {row.host && terminal(row.host)}
      {row.panels.length === 1 && panelAction(row.panels[0])}
      {row.panels.length > 1 && <Button type="link" size="small" onClick={() => setDetailsKey(row.key)}>打开宝塔…</Button>}
      {moveButton(row, true)}
      <Button type="link" size="small" onClick={() => setDetailsKey(row.key)}>管理</Button>
    </Space>},
  ];

  return <div style={{flex: '1 0 auto', minWidth: 0}}>
    <Breadcrumb><Breadcrumb.Item>首页</Breadcrumb.Item><Breadcrumb.Item>服务器管理</Breadcrumb.Item></Breadcrumb>
    <GroupListSplit preference="servers" defaultWidth={276}
      sidebar={<GroupManager tree={tree} groups={groups} selected={selectedGroup && group} onSelect={selectGroup}
        total={allRows.length} access={access} canHosts={canHosts} canPanels={canPanels} unavailable={loading || !!failures.length}
        onSaved={async value => {await refresh(); selectGroup(value);}}/>}>
    <Card>
      <div className={styles.toolbar}>
        <Input className={styles.search} allowClear aria-label="搜索服务器" placeholder="输入名称/IP检索" value={word}
          onChange={event => {setWord(event.target.value); setPage(1);}}/>
        <Space wrap>
        {access.quota && <span>{quotaText(access.quota)}</span>}
        {(canAddHost || canAddPanel) && <Button type="primary" icon={<PlusOutlined/>}
          disabled={loading} onClick={() => setNewServer(true)}>新增服务器</Button>}
        {canHosts && access.has('host.host.export') && <Button icon={<ExportOutlined/>} title="导出当前筛选结果中的 SSH 主机"
          disabled={!exportIds.length || loading} loading={exporting} onClick={exportHosts}>导出 SSH</Button>}
        <Select aria-label="接入方式" style={{width: 144}} value={kind} options={types}
          onChange={value => {setKind(value); setPage(1);}}/>
        {canLink && <Button disabled={loading || awaitingLinks || !!failures.length || panelMonitor.loadError}
          loading={matching} onClick={matchExisting}>合并同 IP</Button>}
        {access.has('ops.expiry.view') && <Button onClick={() => history.push('/host/expiry')}>到期管理</Button>}
        <Button aria-label="刷新" title="刷新" icon={<ReloadOutlined/>} onClick={refresh} loading={loading}/>
        {targetKey && <Button type="link" onClick={() => {setDetailsKey(null); history.replace('/servers');}}>查看全部服务器</Button>}
        </Space>
      </div>
      {!!failures.length && <Alert showIcon type="warning" style={{marginBottom: 12}}
        message={failures.join('、') + '列表读取失败，请刷新后重试'}/>}
      {panelMonitor.loadError && canPanels && canHosts && <Alert showIcon type="warning" style={{marginBottom: 12}}
        message="关联信息读取失败，刷新后可重新核对服务器归并结果。"/>}
      <Table resizeKey="servers:2" rowKey="key" columns={columns} dataSource={rows} scroll={{x: 1025}} loading={loading || awaitingLinks}
        locale={{emptyText: targetKey && !activeLegacy ? '接入记录不存在或已无权查看' : '没有匹配的服务器'}}
        pagination={{current: selectedPage, pageSize, total: rows.length, showSizeChanger: true, showTotal: total => '共 ' + total + ' 台',
          onChange: (next, size) => {setPage(size === pageSize ? next : 1); setPageSize(size);}}}/>
    </Card>
    </GroupListSplit>
    <Drawer title={details?.name} open={!!details} width="min(560px, 100vw)" onClose={closeDetails}>
      {details && <Space direction="vertical" size="middle" style={{width: '100%'}}>
        <Space wrap>
          <span>分组</span>
          <span>{[...groups.values()].filter(item => item.branches.some(branch =>
            details.groupKeys.includes(branch.kind + ':' + branch.id))).map(item => item.path.join(' / ')).join('、') || '未分组'}</span>
          {moveButton(details)}
        </Space>
        <ServerMonitorControl key={details.key} row={details} access={access}
          unavailable={unavailable} onMissingPanelAPI={setMonitorPanelId}/>
        {details.host && <Card size="small" title="SSH">
          <Descriptions column={1} size="small">
            <Descriptions.Item label="连接地址">{details.host.hostname}:{details.host.port}</Descriptions.Item>
            <Descriptions.Item label="登录用户">{details.host.username}</Descriptions.Item>
          </Descriptions>
          <Space wrap>
            {terminal(details.host)}
            <Button onClick={() => hostStore.showDetail(details.host)}>主机详情</Button>
            {syncButton(details.host)}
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
            <Descriptions.Item label="API">{panel.api_version ? '宝塔 ' + panel.api_version
              : panel.has_api_key && panel.api_base_url ? '已配置' : '未配置'}</Descriptions.Item>
            {panelHardwareSummary(panel.server_configuration) && <Descriptions.Item label="配置信息">
              {panelHardwareSummary(panel.server_configuration)}
            </Descriptions.Item>}
            {panel.server_configuration?.system && <Descriptions.Item label="操作系统">
              {panel.server_configuration.system}
            </Descriptions.Item>}
            {panel.server_configuration?.synced_at && <Descriptions.Item label="配置同步时间">
              {panel.server_configuration.synced_at}
            </Descriptions.Item>}
          </Descriptions>
          <Space wrap>
            {panelAction(panel)}
            {panelSyncButton(panel)}
            {access.canManage('panel', panel.id, 'baota.panel.edit') &&
              <Button onClick={() => setPanelForm({record: panel})}>编辑宝塔</Button>}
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
    {movingRow && <Modal open title={'移动服务器分组 · ' + movingRow.name} zIndex={1010}
      okText="移动" cancelText="取消" confirmLoading={movingServer} maskClosable={false}
      onOk={moveServer} onCancel={() => {if (!moveInProgress.current) setMoveServerKey(null);}}
      okButtonProps={{disabled: unavailable || awaitingLinks || !canMoveServer(movingRow) || !moveDestination}}>
      <Select showSearch aria-label="目标分组" placeholder="选择目标分组" optionFilterProp="label"
        notFoundContent="没有可用分组" style={{width: '100%'}} value={moveDestination} onChange={setMoveDestination}
        options={moveOptions.map(({value, label}) => ({value, label}))} disabled={movingServer}/>
    </Modal>}
    {canHosts && hostStore.detailVisible && hosts.some(host => host.id === hostStore.record.id) && <HostDetail/>}
    {(newServer || attachment) && <NewServer hostGroups={hostGroups} panelGroups={panelGroups}
      preferredGroup={preferredGroup} access={access} attachment={attachment}
      hostReason={newHostReason} panelReason={panelReason}
      canLink={canLink} onCancel={() => {setNewServer(false); setAttachment(null);}} onRefresh={refreshOnboarding}
      onSaved={newHostId => {setNewServer(false); setAttachment(null); refreshOnboarding(newHostId);}}/>}
    {canHosts && hostStore.formVisible && <HostForm onSaved={refresh}/>}
    <Modal open={!!monitorPanel} title="开启监控需要宝塔 API" okText="去配置" zIndex={1010}
      focusTriggerAfterClose={!panelForm?.focusAPI}
      onCancel={() => setMonitorPanelId(null)} onOk={() => {
        if (!canConfigurePanel) return;
        setMonitorPanelId(null);
        setPanelForm({record: monitorPanel, focusAPI: true});
      }} footer={canConfigurePanel ? undefined : <Button type="primary" onClick={() => setMonitorPanelId(null)}>知道了</Button>}>
      {monitorPanel && (canConfigurePanel
        ? `请先为「${monitorPanel.name}」配置宝塔 API。`
        : `请联系管理员为「${monitorPanel.name}」配置宝塔 API。`)}
    </Modal>
    {canPanels && panelForm && <PanelForm record={panelForm.record} focusAPI={panelForm.focusAPI} groups={panelGroups}
      onSaved={() => {setPanelForm(null); refresh();}} onChecked={refresh} onCancel={() => setPanelForm(null)}/>}
    {canLink && association && <LinkSettings
      card={{...association, panel_id: association.id, address: association.url,
        linked_host_id: panelMonitor.sources[association.id]?.linked_host_id}}
      onCancel={() => setAssociation(null)}
      onSaved={() => {setAssociation(null); refresh();}}/>}
  </div>;
});
