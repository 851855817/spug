import React, {useEffect, useRef, useState} from 'react';
import {Alert, Button, Input, Select, Space, Typography} from 'antd';
import {hasPermission, http} from 'libs';
import {useResourceAccess} from 'resources/ResourceAccess';

const FILE_STATES = {added: '新增', changed: '修改', removed: '删除', unknown: '待核实'};

export default function FileIntegrity({run, target}) {
  const access = useResourceAccess();
  const host = target.host?.id;
  const canSave = hasPermission('ops.job.baseline') &&
    access.canAll('host', run.targets.map(row => row.host?.id), 'ops.job.baseline') &&
    target.checks.some(check => check.status === 'ok' && check.value > 0);
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState([]);
  const [selected, setSelected] = useState();
  const [name, setName] = useState('');
  const [comparison, setComparison] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const mounted = useRef(true);
  const pending = useRef(false);
  useEffect(() => () => {mounted.current = false;}, []);

  async function work(action) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setNotice('');
    try {await action();}
    catch (_) {if (mounted.current) setNotice('操作结果未确认，请重新读取基线后核对。');}
    finally {pending.current = false; if (mounted.current) setBusy(false);}
  }

  async function load() {
    const result = await http.get('/api/ops/baselines/', {params: {job: run.job, version: run.version, host_id: host}});
    if (mounted.current) setOptions(result.items || []);
  }

  function save() {
    if (!canSave || !name.trim()) return;
    return work(async () => {
      const baseline = await http.post('/api/ops/baselines/', {run_id: run.id, target_id: target.id, name: name.trim()});
      if (!mounted.current) return;
      setOptions(items => [baseline, ...items]);
      setSelected(baseline.id); setComparison(null); setName(''); setNotice('本次快照已保存为基线。');
    });
  }

  function compare() {
    if (!selected) return;
    setComparison(null);
    return work(async () => {
      const result = await http.get(`/api/ops/runs/${run.id}/diff/`, {params: {baseline_id: selected}});
      const changes = result.items?.find(item => item.host?.id === host)?.changes;
      if (mounted.current && changes) setComparison(changes);
    });
  }

  if (!host || target.state !== 'success') return null;
  if (!open) return <Button size="small" onClick={() => {setOpen(true); work(load);}}>文件基线对比</Button>;
  return <div style={{margin: '12px 0'}}>
    <Space wrap>
      <Select aria-label="文件基线" placeholder="选择本机基线" value={selected} style={{minWidth: 220}}
        options={options.map(item => ({value: item.id, label: item.name}))} disabled={busy}
        onChange={value => {setSelected(value); setComparison(null);}}/>
      <Button onClick={compare} disabled={busy || !selected}>对比快照</Button>
      <Button onClick={() => {setSelected(undefined); setComparison(null); work(load);}} disabled={busy}>刷新基线</Button>
      {canSave && <>
        <Input aria-label="基线名称" maxLength={100} value={name} onChange={event => setName(event.target.value)}
          placeholder="例如：上线后的文件快照" disabled={busy}/>
        <Button onClick={save} disabled={busy || !name.trim()}>保存当前快照</Button>
      </>}
    </Space>
    {notice && <Alert type="info" message={notice} style={{marginTop: 8}}/>}
    {comparison?.map(scope => <div key={scope.key} style={{marginTop: 12}}>
      <Typography.Text strong>{scope.label}</Typography.Text>
      {!scope.complete && <Typography.Text type="warning"> · 覆盖不完整</Typography.Text>}
      {Object.keys(scope.files).length === 0 ? <div>{scope.complete ? '未发现变化' : '没有可确认的变化'}</div> :
        <ul>{Object.entries(scope.files).map(([path, state]) =>
          <li key={path} style={{overflowWrap: 'anywhere'}}>{FILE_STATES[state]} · {path}</li>)}</ul>}
    </div>)}
  </div>;
}
