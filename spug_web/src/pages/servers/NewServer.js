import React, {useEffect, useRef, useState} from 'react';
import {Alert, Checkbox, DatePicker, Form, Input, Modal, Select, Tag, message} from 'antd';
import moment from 'moment';
import {http} from 'libs';
import HostForm from '../host/Form';
import PanelForm from '../baota/PanelForm';
import {buildGroupTree} from '../baota/helpers';
import {API as EXPIRY_API, validDate} from '../server-expiry/common';
import {canCreateGroup, GroupSelectionError, NEW_GROUP, resolveServerGroup, serverGroupOptions} from './serverGroups';
import styles from './NewServer.module.less';

const newRecord = {};
const labels = {host: 'SSH', panel: '宝塔面板', link: '同机关联', group: '服务器分组'};
const writeOptions = {deferResourceRefresh: true, classifyWriteErrors: true};
const dateFormat = 'YYYY-MM-DD';

async function registerExpiry(records, date) {
  let hostId = records.host;
  if (!hostId) {
    const {sources} = await http.get('/api/baota/monitor/sources/', {params: {kind: 'panel'}});
    const panel = sources.find(source => source.id === records.panel);
    if (!panel) throw new Error('Missing panel record');
    hostId = panel.linked_host_id;
  }
  const key = hostId ? 'host:' + hostId : 'panel:' + records.panel;
  const url = EXPIRY_API + 'assets/' + key + '/';
  const {asset, can_edit: canEdit} = await http.get(url);
  if (!canEdit || asset?.key !== key) throw new Error('Cannot edit expiry date');
  if (asset.manual_expiry === date) return;
  await http.post(url, {
    version: asset.version, manual_expiry: date, owner_id: asset.owner?.id ?? null,
    followup: asset.followup, reminder_enabled: asset.reminder_enabled, exempt: asset.exempt, note: asset.note,
  }, writeOptions);
}

function ConnectionSection({kind, selected, reason, saved, locked, onChange, children}) {
  return <section className={styles.connection} aria-label={labels[kind]}>
    <div className={styles.sectionHeader}>
      <Checkbox checked={selected} disabled={locked || !!reason} aria-label={kind === 'host' ? '配置 SSH' : '配置宝塔面板'}
        onChange={event => onChange(kind, event.target.checked)}>配置{kind === 'host' ? ' SSH' : '宝塔面板'}</Checkbox>
      {saved ? <Tag color="green">已保存</Tag> : reason && <span className={styles.hint}>{reason}</span>}
    </div>
    {selected && !saved && <div className={styles.fields}>{children}</div>}
  </section>;
}

export default function NewServer({hostGroups, panelGroups, preferredGroup, access, hostReason, panelReason,
  canLink, onCancel, onSaved, onRefresh, attachment}) {
  const [form] = Form.useForm();
  const target = attachment && (attachment.kind === 'host' ? 'panel' : 'host');
  const host = useRef(null);
  const panel = useRef(null);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const groupWriteStarted = useRef(false);
  const linkSaved = useRef(false);
  const [selected, setSelected] = useState(() => ({host: target === 'host', panel: target === 'panel'}));
  const [saved, setSaved] = useState({});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [groupChoice, setGroupChoice] = useState();
  const [groupName, setGroupName] = useState('');
  const [groupProblem, setGroupProblem] = useState('');
  const [savedGroup, setSavedGroup] = useState(null);
  const started = !!(saved.host || saved.panel);
  const both = selected.host && selected.panel;
  const needsLink = both || !!attachment;
  const title = target === 'host' ? '添加并关联 SSH' : target === 'panel' ? '添加并关联宝塔' : '新增服务器';
  const canSetExpiry = !attachment && access.has('ops.expiry.view') && access.has('ops.expiry.edit');
  const blocked = (selected.host && !saved.host && !!hostReason) || (selected.panel && !saved.panel && !!panelReason) ||
    (needsLink && !canLink) || (!!attachment && !started && !attachment.groupPath);
  const selectedKinds = ['host', 'panel'].filter(kind => selected[kind]);
  const availableKinds = selectedKinds.length ? selectedKinds :
    ['host', 'panel'].filter(kind => !(kind === 'host' ? hostReason : panelReason));
  const groups = serverGroupOptions({host: hostGroups, panel: buildGroupTree(panelGroups)}, selected, access);
  const defaultGroup = groups.find(option => availableKinds.some(kind => preferredGroup === kind + ':' + option.ids[kind])) ||
    groups.find(option => selectedKinds.length && availableKinds.every(kind => option.ids[kind])) ||
    groups.find(option => availableKinds.some(kind => option.ids[kind]));
  const value = attachment ? JSON.stringify(attachment.groupPath) : groupChoice ?? defaultGroup?.value;
  const existingGroup = savedGroup || groups.find(option => option.value === value);
  const canMakeNew = availableKinds.length > 0 && availableKinds.every(kind => canCreateGroup(access, kind));
  const newGroup = value === NEW_GROUP;
  const visibleGroups = started && savedGroup && !newGroup ? [savedGroup] : groups;
  const groupOptions = visibleGroups.map(({label, value}) => ({label, value}));
  if (canMakeNew || (started && newGroup)) groupOptions.push({value: NEW_GROUP, label: '新建分组'});

  useEffect(() => {
    mounted.current = true;
    return () => {mounted.current = false;};
  }, []);

  function select(kind, enabled) {
    setSelected(current => ({...current, [kind]: enabled}));
    setProblem('');
    setGroupProblem('');
  }

  async function submit() {
    if (inFlight.current || uncertain || (!selected.host && !selected.panel)) return;
    if (blocked) return;

    inFlight.current = true;
    setSaving(true);
    setProblem('');
    let stage;
    let hasSavedConnection = started;
    const records = attachment ? {[attachment.kind]: attachment.record.id, ...saved} : {...saved};
    try {
      const {name, manualExpiry} = await form.validateFields();
      const path = attachment?.groupPath ?? (newGroup ? [groupName.trim()] : existingGroup?.path);
      if (!path?.[0] || (newGroup && !canMakeNew)) {
        setGroupProblem(newGroup && canMakeNew ? '请输入分组名称。' : '请选择一个可用的服务器分组。');
        return;
      }
      const validate = [];
      if (selected.host && !records.host) validate.push(['host', host.current]);
      if (selected.panel && !records.panel) validate.push(['panel', panel.current]);
      const prepared = await Promise.allSettled(validate.map(([, connection]) => connection.prepare(name.trim())));
      if (!mounted.current) return;
      if (prepared.some(item => item.status !== 'fulfilled' || !item.value)) {
        setProblem('请检查所选接入方式的配置后再保存。');
        return;
      }
      const groupIds = {...existingGroup?.ids};
      for (const [kind] of validate) {
        if (groupIds[kind]) continue;
        stage = 'group';
        groupIds[kind] = await resolveServerGroup(http, kind, path, access, writeOptions,
          () => {
            if (!mounted.current) return false;
            groupWriteStarted.current = true;
            return true;
          });
        if (!mounted.current) return;
      }

      for (const [index, [kind, connection]] of validate.entries()) {
        stage = kind;
        const group = kind === 'host' ? {group_ids: [groupIds.host]} : {group_id: groupIds.panel};
        const payload = {...prepared[index].value, ...group};
        if (needsLink) payload.auto_link = false;
        const created = await connection.persist(payload, writeOptions);
        if (!mounted.current) return;
        if (created === false) {
          setProblem(labels[kind] + '未保存，请检查连接配置。');
          return;
        }
        if (!created?.id) throw new Error('Missing record identifier');
        records[kind] = created.id;
        hasSavedConnection = true;
        setSavedGroup({path, ids: groupIds, value, label: existingGroup?.label || groupName.trim()});
        setSaved({...records});
      }
      if (needsLink && !linkSaved.current) {
        stage = 'link';
        await http.post('/api/baota/monitor/link/', {panel_id: records.panel, host_id: records.host}, writeOptions);
        if (!mounted.current) return;
        linkSaved.current = true;
      }
      if (canSetExpiry && manualExpiry) {
        stage = 'expiry';
        await registerExpiry(records, manualExpiry);
        if (!mounted.current) return;
      }
      message.success(attachment ? '接入已保存并关联' : '服务器已保存');
      onSaved(selected.host ? records.host : undefined);
      window.dispatchEvent(new Event('resource-access-changed'));
    } catch (error) {
      if (stage && mounted.current) {
        if (stage === 'expiry') {
          setProblem('服务器已保存，到期时间未能确认。可继续保存，或关闭后在服务器详情中设置。');
          return;
        }
        if (stage === 'group') {
          const detail = error instanceof GroupSelectionError ? error.message :
            typeof error === 'string' ? error : '分组未能确认，请重试。';
          if (attachment) setProblem(detail);
          else setGroupProblem(detail);
          return;
        }
        const unknown = stage !== 'link' && typeof error !== 'string';
        setUncertain(unknown);
        setProblem(unknown ? labels[stage] + '保存结果未确认。请关闭窗口后刷新列表核对，避免重复创建。'
          : labels[stage] + '保存失败。' + (hasSavedConnection
            ? '已保存的接入会保留，重试时继续处理剩余步骤。' : '请检查错误提示后重试。'));
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  function close() {
    if (inFlight.current) return;
    onCancel();
    if (started || uncertain || groupWriteStarted.current) {
      onRefresh(saved.host);
      window.dispatchEvent(new Event('resource-access-changed'));
    }
  }

  return <Modal open title={title} width={attachment ? 680 : 880} className={styles.modal}
    okText={started ? (attachment ? '重试关联' : '继续保存') : attachment ? '保存并关联' : '保存服务器'}
    onOk={submit} onCancel={close} maskClosable={false} confirmLoading={saving}
    closable={!saving} keyboard={!saving} cancelButtonProps={{disabled: saving}}
    okButtonProps={{disabled: uncertain || (!selected.host && !selected.panel) || !!blocked}}>
    <Form className={attachment ? undefined : styles.base} form={form} name="server-base" layout="vertical"
      initialValues={attachment ? {name: attachment.record.name} : undefined} disabled={saving || started}>
      <Form.Item name="name" label={target === 'panel' ? '面板名称' : target === 'host' ? '主机名称' : '服务器名称'}
        rules={[{required: true, whitespace: true, message: attachment ? '请输入名称' : '请输入服务器名称'}]}>
        <Input autoFocus maxLength={100} placeholder="例如：生产服务器"/>
      </Form.Item>
      {!attachment && <>
        <Form.Item label="所属分组" htmlFor="new-server-group" required
          validateStatus={groupProblem ? 'error' : undefined} help={groupProblem || undefined}>
          <Select id="new-server-group" aria-label="所属分组" placeholder="请选择服务器分组" showSearch optionFilterProp="label"
            value={newGroup || existingGroup ? value : undefined}
            options={groupOptions}
            onChange={choice => {setGroupChoice(choice); setGroupProblem('');}}/>
        </Form.Item>
        {newGroup && <Form.Item label="分组名称" htmlFor="new-server-group-name" required>
          <Input id="new-server-group-name" placeholder="请输入分组名称" value={groupName} maxLength={50}
            onChange={event => {setGroupName(event.target.value); setGroupProblem('');}}/>
        </Form.Item>}
        {canSetExpiry && <Form.Item name="manualExpiry" label="到期时间（选填）"
          getValueProps={value => ({value: value ? moment(value, dateFormat, true) : null})}
          getValueFromEvent={(_, value) => value}
          rules={[{validator: (_, value) => !value || validDate(value)
            ? Promise.resolve() : Promise.reject(new Error('请输入有效的到期日期'))}]}>
          <DatePicker aria-label="到期时间" format={dateFormat} placeholder="请选择到期日期"
            style={{width: '100%'}} allowClear/>
        </Form.Item>}
        {existingGroup && !started && selectedKinds.some(kind => !existingGroup.ids[kind]) &&
          <p className={styles.groupHint}>保存时会补建缺少的同路径分组。</p>}
      </>}
    </Form>
    {attachment ? <>
      {attachment.groupPath && <p className={styles.hint}>沿用服务器分组：{attachment.groupPath.join(' / ')}</p>}
      {!started && target === 'host' && <HostForm controller={host} newRecord={newRecord} disabled={saving} includeDescription/>}
      {!started && target === 'panel' &&
        <PanelForm controller={panel} record={newRecord} groups={panelGroups} disabled={saving} includeDescription/>}
      <Alert className={styles.feedback} showIcon type={blocked ? 'warning' : 'info'}
        message={!attachment.groupPath ? '请先为当前服务器设置分组。' :
          !canLink ? '当前账号无权关联服务器。' : (target === 'host' ? hostReason : panelReason) ||
          (started ? '接入已保存，可继续关联到当前服务器。' : '请确认新接入属于当前服务器。')}/>
    </> : <>
      <p className={styles.hint}>选择需要的连接方式，可仅填一项，也可同时配置。</p>
      <div className={styles.connections}>
        <ConnectionSection kind="host" selected={selected.host} reason={saved.host ? '' : hostReason}
          locked={saving || started} saved={saved.host} onChange={select}>
          <HostForm controller={host} newRecord={newRecord} disabled={saving}/>
        </ConnectionSection>
        <ConnectionSection kind="panel" selected={selected.panel} reason={saved.panel ? '' : panelReason}
          locked={saving || started} saved={saved.panel} onChange={select}>
          <PanelForm controller={panel} record={newRecord} groups={panelGroups} disabled={saving}/>
        </ConnectionSection>
      </div>
    </>}
    {both && <Alert className={styles.feedback} showIcon type={canLink ? 'info' : 'warning'}
      message={canLink ? '保存后将 SSH 与宝塔关联为同一台服务器。请确认两者属于同一台机器。'
        : '同时接入需要管理员权限，请选用一种接入方式。'}/>}
    {problem && <Alert className={styles.feedback} showIcon type="error" message={problem}/>}
  </Modal>;
}
