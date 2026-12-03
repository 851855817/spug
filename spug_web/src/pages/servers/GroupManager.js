import React, {useEffect, useRef, useState} from 'react';
import {Button, Card, Dropdown, Input, Modal, Select, Tree, message} from 'antd';
import {DownOutlined, FolderOutlined} from '@ant-design/icons';
import {http} from 'libs';
import styles from './index.module.less';

const hostActions = {create: 'add', rename: 'edit', move: 'move', delete: 'del'};
const actions = [
  ['root', '新增根分组'], ['child', '新增子分组'], ['rename', '重命名'],
  ['move', '移动分组'], ['delete', '删除分组'],
];
const rootPath = JSON.stringify([]);
const isPrefix = (parent, path) => parent.every((part, index) => part === path[index]);

export default function GroupManager({tree, groups, selected, onSelect, onSaved, total, access, canHosts, canPanels, unavailable}) {
  const [expanded, setExpanded] = useState([]);
  const [dialog, setDialog] = useState(null);
  const [name, setName] = useState('');
  const [destination, setDestination] = useState();
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const current = groups.get(selected);
  const can = (kind, operation) => access.has(kind === 'host' ? 'host.group.' + hostActions[operation] : 'baota.group.manage');
  const owns = branch => access.is_supper || branch.canManage;
  const rootKinds = ['host', 'panel'].filter(kind => (kind === 'host' ? canHosts : canPanels) && can(kind, 'create'));
  const currentKinds = (current?.branches || []).filter(branch => owns(branch) && can(branch.kind, 'create'))
    .map(branch => branch.kind);
  const isUnique = group => new Set(group?.branches.map(branch => branch.kind)).size === group?.branches.length;
  const canEdit = operation => current && isUnique(current) &&
    current.branches.every(branch => owns(branch) && can(branch.kind, operation));
  const canUseDestination = group => current?.branches.every(source => {
    const parent = group.branches.find(branch => branch.kind === source.kind);
    return parent ? owns(parent) : can(source.kind, 'create');
  });
  const moveTargets = current ? [
    ...(current.path.length > 1 ? [{value: rootPath, label: '顶层分组'}] : []),
    ...[...groups.entries()].filter(([key, group]) => key !== JSON.stringify(current.path.slice(0, -1)) &&
      !isPrefix(current.path, group.path) && isUnique(group) && canUseDestination(group))
      .map(([value, group]) => ({value, label: group.path.join(' / ')})),
  ] : [];
  const enabled = {root: rootKinds.length > 0, child: !!current && isUnique(current) && currentKinds.length > 0,
    rename: canEdit('rename'), move: canEdit('move') && moveTargets.length > 0, delete: canEdit('delete')};
  const canManage = rootKinds.length > 0 || [...groups.values()].some(group => group.branches.some(branch =>
    owns(branch) && Object.keys(hostActions).some(operation => can(branch.kind, operation))));
  const items = actions.map(([key, label]) => ({key, label, disabled: unavailable || !enabled[key], danger: key === 'delete'}));

  useEffect(() => {
    if (!selected) return;
    const path = JSON.parse(selected);
    const ancestors = path.slice(1).map((_, index) => JSON.stringify(path.slice(0, index + 1)));
    setExpanded(keys => [...new Set([...keys, ...ancestors])]);
  }, [selected]);

  function open(key) {
    if (unavailable || !enabled[key]) return;
    setName(key === 'rename' ? current.path[current.path.length - 1] : '');
    setDestination(undefined);
    setDialog({key, selected});
  }

  async function save() {
    const key = dialog?.key;
    if (savingRef.current || !enabled[key] || unavailable || dialog.selected !== selected) return;
    const creating = key === 'root' || key === 'child';
    const action = creating ? 'create' : key;
    const data = {action, groups: creating
      ? Object.fromEntries((key === 'root' ? rootKinds : currentKinds).map(kind => [kind, null]))
      : Object.fromEntries(current.branches.map(branch => [branch.kind, branch.id]))};
    if (creating || action === 'rename') {
      if (!name.trim()) return;
      data.name = name.trim();
    }
    if (key === 'child') data.destination = current.path;
    if (action === 'move') {
      if (!moveTargets.some(option => option.value === destination)) return;
      data.destination = JSON.parse(destination);
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const result = await http.post('/api/baota/server-groups/', data);
      setDialog(null);
      await onSaved(result.path.length ? JSON.stringify(result.path) : undefined);
      message.success(action === 'delete' ? '分组已删除' : '分组已保存');
    } catch (_) {
      // The shared HTTP client shows the error and leaves the dialog open.
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const key = dialog?.key;
  const editsName = key === 'root' || key === 'child' || key === 'rename';
  const groupLabel = current?.path.join(' / ');
  return <Card className={styles.groups} title="分组列表"
    extra={canManage && <Dropdown menu={{items, onClick: ({key}) => open(key)}} trigger={['click']}>
      <Button type="link" size="small">管理分组 <DownOutlined/></Button>
    </Dropdown>}>
    <Tree.DirectoryTree aria-label="服务器分组" showIcon={false} blockNode
      treeData={[{key: 'all', title: '全部服务器', count: total}, ...tree]}
      expandedKeys={expanded} onExpand={setExpanded}
      selectedKeys={[selected || 'all']} onSelect={([key]) => {if (key) onSelect(key === 'all' ? undefined : key);}}
      titleRender={node => <span className={styles.groupItem}>
        <FolderOutlined/>
        <span className={styles.groupName} title={node.title}>{node.title}</span>
        <span className={styles.groupCount}>{node.count}</span>
      </span>}/>
    {dialog && <Modal open title={actions.find(([item]) => item === key)?.[1]}
      onOk={save} onCancel={() => {if (!savingRef.current) setDialog(null);}}
      okText={key === 'delete' ? '删除' : '保存'} cancelText="取消" maskClosable={false}
      confirmLoading={saving} okButtonProps={{danger: key === 'delete',
        disabled: unavailable || !enabled[key] || (editsName && !name.trim()) || (key === 'move' && !destination)}}>
      {key === 'child' && <p>上级分组「{groupLabel}」</p>}
      {editsName && <Input autoFocus aria-label="分组名称" placeholder="输入分组名称" maxLength={50}
        value={name} disabled={saving} onChange={event => setName(event.target.value)} onPressEnter={save}/>}
      {key === 'move' && <Select aria-label="目标分组" placeholder="选择目标分组" style={{width: '100%'}}
        value={destination} onChange={setDestination} options={moveTargets} disabled={saving}/>}
      {key === 'delete' && <p>删除空分组「{groupLabel}」？请先移出服务器并处理子分组。</p>}
    </Modal>}
  </Card>;
}
