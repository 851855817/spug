import React, {useEffect, useRef, useState} from 'react';
import {Alert, Checkbox, Form, Input, Modal, Tag, message} from 'antd';
import {http} from 'libs';
import HostForm from '../host/Form';
import PanelForm from '../baota/PanelForm';
import styles from './NewServer.module.less';

const emptyPanel = {};
const labels = {host: 'SSH', panel: '宝塔面板', link: '同机关联'};
const writeOptions = {deferResourceRefresh: true, classifyWriteErrors: true};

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

export default function NewServer({hostGroup, panelGroups, panelGroup, hostReason, panelReason,
  canLink, onCancel, onSaved, onRefresh}) {
  const [form] = Form.useForm();
  const host = useRef(null);
  const panel = useRef(null);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const [selected, setSelected] = useState({host: false, panel: false});
  const [saved, setSaved] = useState({});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const started = !!(saved.host || saved.panel);
  const both = selected.host && selected.panel;

  useEffect(() => {
    mounted.current = true;
    return () => {mounted.current = false;};
  }, []);

  function select(kind, enabled) {
    setSelected(current => ({...current, [kind]: enabled}));
    setProblem('');
  }

  async function submit() {
    if (inFlight.current || uncertain || (!selected.host && !selected.panel)) return;
    if ((selected.host && !saved.host && hostReason) || (selected.panel && !saved.panel && panelReason) || (both && !canLink)) return;

    inFlight.current = true;
    setSaving(true);
    setProblem('');
    let stage;
    const records = {...saved};
    try {
      const {name} = await form.validateFields();
      const validate = [];
      if (selected.host && !records.host) validate.push(['host', host.current]);
      if (selected.panel && !records.panel) validate.push(['panel', panel.current]);
      const prepared = await Promise.allSettled(validate.map(([, connection]) => connection.prepare(name.trim())));
      if (!mounted.current) return;
      if (prepared.some(item => item.status !== 'fulfilled' || !item.value)) {
        setProblem('请检查所选接入方式的配置后再保存。');
        return;
      }

      for (const [index, [kind, connection]] of validate.entries()) {
        stage = kind;
        const created = await connection.persist(prepared[index].value, writeOptions);
        if (!mounted.current) return;
        if (created === false) {
          setProblem(labels[kind] + '未保存，请检查连接配置。');
          return;
        }
        if (!created?.id) throw new Error('Missing record identifier');
        records[kind] = created.id;
        setSaved({...records});
      }
      if (both) {
        stage = 'link';
        await http.post('/api/baota/monitor/link/', {panel_id: records.panel, host_id: records.host}, writeOptions);
        if (!mounted.current) return;
      }
      message.success('服务器已保存');
      onSaved();
      window.dispatchEvent(new Event('resource-access-changed'));
    } catch (error) {
      if (stage && mounted.current) {
        const unknown = stage !== 'link' && typeof error !== 'string';
        setUncertain(unknown);
        setProblem(unknown ? labels[stage] + '保存结果未确认。请关闭窗口后刷新列表核对，避免重复创建。'
          : labels[stage] + '保存失败。' + (records.host || records.panel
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
    if (started || uncertain) {
      onRefresh();
      window.dispatchEvent(new Event('resource-access-changed'));
    }
  }

  return <Modal open title="新增服务器" width={880} className={styles.modal}
    okText={started ? '继续保存' : '保存服务器'}
    onOk={submit} onCancel={close} maskClosable={false} confirmLoading={saving}
    closable={!saving} keyboard={!saving} cancelButtonProps={{disabled: saving}}
    okButtonProps={{disabled: uncertain || (!selected.host && !selected.panel) || (selected.host && !saved.host && !!hostReason) ||
      (selected.panel && !saved.panel && !!panelReason) || (both && !canLink)}}>
    <Form form={form} name="server-base" layout="vertical" disabled={saving || started}>
      <Form.Item name="name" label="服务器名称" rules={[{required: true, whitespace: true, message: '请输入服务器名称'}]}>
        <Input autoFocus maxLength={100} placeholder="例如：生产服务器"/>
      </Form.Item>
    </Form>
    <p className={styles.hint}>选择需要的连接方式，可仅填一项，也可同时配置。</p>
    <div className={styles.connections}>
      <ConnectionSection kind="host" selected={selected.host} reason={saved.host ? '' : hostReason}
        locked={saving || started} saved={saved.host} onChange={select}>
        <HostForm controller={host} newRecord={{group_ids: hostGroup ? [Number(hostGroup)] : []}} disabled={saving}/>
      </ConnectionSection>
      <ConnectionSection kind="panel" selected={selected.panel} reason={saved.panel ? '' : panelReason}
        locked={saving || started} saved={saved.panel} onChange={select}>
        <PanelForm controller={panel} record={emptyPanel} groups={panelGroups} selectedGroup={panelGroup}
          disabled={saving} onGroupCreated={onRefresh}/>
      </ConnectionSection>
    </div>
    {both && <Alert className={styles.feedback} showIcon type={canLink ? 'info' : 'warning'}
      message={canLink ? '保存后将 SSH 与宝塔关联为同一台服务器。请确认两者属于同一台机器。'
        : '同时接入需要管理员权限，请选用一种接入方式。'}/>}
    {problem && <Alert className={styles.feedback} showIcon type="error" message={problem}/>}
  </Modal>;
}
