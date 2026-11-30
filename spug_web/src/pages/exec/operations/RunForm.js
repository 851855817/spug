import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Form, Select, Typography } from 'antd';
import { hasPermission, http } from 'libs';
import { groupName, hostName, previewHosts } from './helpers';
import {useResourceAccess} from 'resources/ResourceAccess';

const PHP_VERSIONS = ['74', '80', '81', '82', '83', '84', '85'];

export default function RunForm({catalog, onCreated, recheck, onCancelRecheck}) {
  const access = useResourceAccess();
  const jobs = catalog.jobs || [];
  const [job, setJob] = useState(recheck?.job || jobs[0]?.code);
  const [hostIds, setHostIds] = useState(recheck?.hostIds || []);
  const [groupIds, setGroupIds] = useState([]);
  const [phpVersion, setPhpVersion] = useState(recheck ? recheck.params.php_version : '74');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const pending = useRef(false);
  useEffect(() => () => {mounted.current = false;}, []);
  const selectedJob = jobs.find(item => item.code === job);
  const targets = previewHosts(catalog, hostIds, groupIds);
  const unavailableHost = recheck && targets.length !== hostIds.length;
  const unavailableJob = recheck && (!selectedJob || String(selectedJob.version) !== recheck.version ||
    (job === 'php_environment' && !(selectedJob.php_versions || PHP_VERSIONS).includes(phpVersion)));
  const valid = selectedJob && !unavailableHost && !unavailableJob && targets.length > 0 && targets.length <= 50 &&
    access.canAll('host', targets.map(host => host.id), 'ops.job.create');

  async function confirm() {
    if (!mounted.current || !valid || pending.current || (recheck && error) || !hasPermission('ops.job.create')) return;
    const payload = {job, host_ids: [...hostIds], group_ids: [...groupIds], params: job === 'php_environment' ? {php_version: phpVersion} : {},
      execution_mode: 'continuous', confirmed: true};
    pending.current = true; setBusy(true); setError('');
    try {
      const result = await http.post('/api/ops/runs/', payload);
      if (mounted.current && onCreated) onCreated(result.id);
    } catch (_) {
      if (mounted.current) setError('创建结果未确认，请先刷新执行记录核实，再决定是否重新创建。');
    } finally {pending.current = false; if (mounted.current) setBusy(false);}
  }
  return <Form layout="vertical">
    {recheck && <Alert type="info" showIcon message={`复查来源：作业 #${recheck.runId}`}
      description="核对下面的主机名称和地址。确认后按原参数新建一次巡检。"
      action={<Button disabled={busy} onClick={onCancelRecheck}>返回原结果</Button>}/>}
    <Alert showIcon type="info" message="逐台巡检 · 遇错继续" description="点击确认执行后，通过 SSH 自动检查所有所选主机；单台报错显示原因并继续下一台。最多 50 台，可取消未执行项。"/>
    <Form.Item label="标准作业"><Select placeholder="标准作业" style={{width: '100%'}} value={job} disabled={busy || !!recheck} onChange={setJob}
      options={jobs.map(item => ({value: item.code, label: `${item.name} · v${item.version}`}))}/></Form.Item>
    {selectedJob && <Typography.Paragraph type="secondary">{selectedJob.description}</Typography.Paragraph>}
    {job === 'linux_security' && <Alert type="info" showIcon
      message="结果仅覆盖本次检查范围。ClamAV 未安装、日志不可读或扫描超时的项目会标为待核实。"/>}
    <Form.Item label="选择主机"><Select placeholder="选择主机" mode="multiple" showSearch optionFilterProp="label" style={{width: '100%'}} disabled={busy || !!recheck}
      value={hostIds} onChange={setHostIds} options={(catalog.hosts || []).map(host => ({value: host.id, disabled: !access.canManage('host', host.id), label: `${hostName(host)}${access.canManage('host', host.id) ? '' : ' · 只读'}`}))}/></Form.Item>
    {!recheck && <Form.Item label="选择分组（包含子组）"><Select placeholder="选择分组" mode="multiple" showSearch optionFilterProp="label" style={{width: '100%'}} disabled={busy}
      value={groupIds} onChange={setGroupIds} options={(catalog.groups || []).map(group => ({value: group.id, label: groupName(group, catalog.groups)}))}/></Form.Item>}
    <Typography.Paragraph>预估 {targets.length} 台 · 以服务器冻结结果为准</Typography.Paragraph>
    {targets.some(host => !access.canManage('host', host.id)) && <Alert type="warning" message="范围包含只读或未授权主机，请调整选择；不会自动跳过。"/>}
    {targets.length > 50 && <Alert type="error" message="最多选择 50 台主机，请缩小范围。"/>}
    {unavailableHost && <Alert type="warning" message="原作业中的部分主机已变更或不可见，请刷新并核对主机。"/>}
    {unavailableJob && <Alert type="warning" message="原作业的版本或参数已停用，请另建作业。"/>}
    {job === 'php_environment' && <Form.Item label="宝塔 PHP 分支"><Select placeholder="PHP分支" value={phpVersion} disabled={busy || !!recheck} onChange={setPhpVersion} style={{width: 200}}
      options={PHP_VERSIONS.map(version => ({value: version, label: `PHP ${version[0]}.${version.slice(1)}`}))}/></Form.Item>}
    {error && <Alert showIcon type="warning" message={error}/>}
    <Button type="primary" disabled={!valid || busy || Boolean(recheck && error)} loading={busy}
      onClick={confirm}>{recheck ? '确认执行复查' : '确认执行'}</Button>
  </Form>;
}
