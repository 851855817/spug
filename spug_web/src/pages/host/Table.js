/**
 * Copyright (c) OpenSpug Organization. https://github.com/openspug/spug
 * Copyright (c) <spug.dev@gmail.com>
 * Released under the AGPL-3.0 License.
 */
import React, { useState } from 'react';
import { observer } from 'mobx-react';
import { Table, Modal, Dropdown, Button, Avatar, Tooltip, Space, Tag, Radio, Input, message } from 'antd';
import { PlusOutlined, DownOutlined, SyncOutlined, FormOutlined, ExportOutlined } from '@ant-design/icons';
import { Action, TableCard, AuthButton, AuthFragment } from 'components';
import ResourceMonitorSwitch, { ResourceMonitorProvider } from 'components/ResourceMonitorSwitch';
import ResourceMonitorButton from 'components/ResourceMonitorButton';
import IPAddress from './IPAddress';
import { http, hasPermission, blobToExcel, humanDate, t } from 'libs';
import store from './store';
import icons from './icons';
import moment from 'moment';
import {useResourceAccess} from 'resources/ResourceAccess';
import {quotaText} from 'resources/access';

function ComTable() {
  const access = useResourceAccess();
  const [loading, setLoading] = useState(false)

  function handleDelete(text) {
    Modal.confirm({
      title: t('删除确认'),
      content: t('确定要删除【{}】?', text['name']),
      onOk: () => {
        return http.delete('/api/host/', {params: {id: text.id}})
          .then(() => {
            message.success(t('删除成功'));
            store.fetchRecords()
          })
      }
    })
  }

  function handleImport(menu) {
    if (menu.key === 'excel') {
      store.importVisible = true
    } else if (menu.key === 'form') {
      store.showForm({group_ids: [store.group.value]})
    } else {
      store.cloudImport = menu.key
    }
  }

  function handleExport() {
    setLoading(true)
    http.post('/api/host/export/', {ids: store.dataSource.map(x => x.id)}, {responseType: 'blob', timeout: 60000})
      .then(res => blobToExcel(res.data, `${humanDate()}_${t('主机列表')}.xlsx`))
      .finally(() => setLoading(false))
  }

  function ExpTime(props) {
    if (!props.value) return null
    let value = moment(props.value)
    const days = value.diff(moment(), 'days')
    if (days > 30) {
      return <span>{t('剩余')} <b style={{color: 'var(--kops-success)'}}>{days}</b> {t('天')}</span>
    } else if (days > 7) {
      return <span>{t('剩余')} <b style={{color: 'var(--kops-warning)'}}>{days}</b> {t('天')}</span>
    } else if (days >= 0) {
      return <span>{t('剩余')} <b style={{color: 'var(--kops-error)'}}>{days}</b> {t('天')}</span>
    } else {
      return <span>{t('过期')} <b style={{color: 'var(--kops-error)'}}>{Math.abs(days)}</b> {t('天')}</span>
    }
  }

  return (
    <ResourceMonitorProvider kind="host" revision={store.rawRecords} enabled={hasPermission('host.host.view')}>
    <TableCard
      tKey="hi"
      rowKey="id"
      title={<Input allowClear value={store.f_word} placeholder={t('输入名称/IP检索')} style={{maxWidth: 250}}
                    onChange={e => store.f_word = e.target.value}/>}
      loading={store.isFetching}
      dataSource={store.dataSource}
      onReload={store.fetchRecords}
      actions={[
        <span>{quotaText(access.quota)}</span>,
        <AuthFragment auth="host.host.add|host.host.import">
          <Dropdown menu={{
            onClick: handleImport,
            items: [
              {
                key: 'form',
                disabled: !hasPermission('host.host.add') || !access.canAdd,
                label: (
                  <Space>
                    <FormOutlined style={{fontSize: 16, marginRight: 4, color: 'var(--kops-primary)'}}/>
                    <span>{t('新建主机')}</span>
                  </Space>
                )
              },
              {
                key: 'excel',
                disabled: !hasPermission('host.host.import') || !access.canAdd,
                label: (
                  <Space>
                    <Avatar shape="square" size={20} src={icons.excel}/>
                    <span>Excel</span>
                  </Space>
                )
              },
              {
                key: 'ali',
                disabled: !hasPermission('host.host.import') || !access.canAdd,
                label: (
                  <Space>
                    <Avatar shape="square" size={20} src={icons.alibaba}/>
                    <span>{t('阿里云')}</span>
                  </Space>
                )
              },
              {
                key: 'tencent',
                disabled: !hasPermission('host.host.import') || !access.canAdd,
                label: (
                  <Space>
                    <Avatar shape="square" size={20} src={icons.tencent}/>
                    <span>{t('腾讯云')}</span>
                  </Space>
                )
              }
            ]
          }}>
            <Button type="primary" disabled={!access.canAdd} title={!access.canAdd ? '服务器额度已用尽，请联系管理员调整额度' : undefined} icon={<PlusOutlined/>}>{t('新建')} <DownOutlined/></Button>
          </Dropdown>
        </AuthFragment>,
        <AuthButton
          auth="host.host.export"
          type="primary"
          loading={loading}
          icon={<ExportOutlined/>}
          onClick={handleExport}>{t('导出')}</AuthButton>,
        <AuthButton
          auth="host.host.verify"
          type="primary"
          icon={<SyncOutlined/>}
          onClick={() => store.showSync()}>{t('验证')}</AuthButton>,
        <Radio.Group value={store.f_status} onChange={e => store.f_status = e.target.value}>
          <Radio.Button value="">{t('全部')}</Radio.Button>
          <Radio.Button value={false}>{t('未验证')}</Radio.Button>
        </Radio.Group>
      ]}
      pagination={{
        showSizeChanger: true,
        showLessItems: true,
        hideOnSinglePage: true,
        showTotal: total => t('共 {} 条', total),
        pageSizeOptions: ['10', '20', '50', '100']
      }}>
      <Table.Column
        showSorterTooltip={false}
        title={t('主机名称')}
        render={info => <Action.Button onClick={() => store.showDetail(info)}>{info.name}</Action.Button>}
        sorter={(a, b) => a.name.localeCompare(b.name)}/>
      <Table.Column title={t('IP地址')} render={info =>
        info.public_ip_address?.length || info.private_ip_address?.length
          ? <div><IPAddress ip={info.public_ip_address} isPublic/><IPAddress ip={info.private_ip_address}/></div>
          : <span title={t('连接地址')}>{info.hostname || '—'}</span>}/>
      <Table.Column title={t('配置信息')} render={info => {
        const configuration = [info.cpu > 0 && t('{}核', info.cpu), info.memory > 0 && t('{}GB', info.memory)].filter(Boolean);
        return info.os_name || configuration.length ? <Space>
          {icons[info.os_type] && <Tooltip title={info.os_name}>
            <Avatar shape="square" size={16} src={icons[info.os_type]}/>
          </Tooltip>}
          <span>{configuration.join(' ') || info.os_name}</span>
        </Space> : <span style={{color: 'var(--kops-muted)'}}>{t('未同步')}</span>;
      }}/>
      <Table.Column hide title={t('到期信息')} dataIndex="expired_time" render={v => <ExpTime value={v}/>}/>
      <Table.Column hide title={t('备注信息')} dataIndex="desc"/>
      <Table.Column
        title={t('监控')}
        width={110}
        render={info => <Space size={8}>
          <ResourceMonitorButton id={info.id} name={info.name}/>
          <ResourceMonitorSwitch id={info.id} name={info.name} canEdit={hasPermission('monitor.server.configure') && access.canManage('host', info.id, 'monitor.server.configure')}/>
        </Space>}/>
      <Table.Column
        title={t('状态')}
        dataIndex="is_verified"
        render={v => v ? <Tag color="green">{t('已验证')}</Tag> : <Tag color="orange">{t('未验证')}</Tag>}/>
      {hasPermission('host.host.edit|host.host.del') && (
        <Table.Column width={160} title={t('操作')} render={info => (
          <Action>
            <Action.Button auth="host.host.edit" disabled={!access.canManage('host', info.id, 'host.host.edit')} onClick={() => store.showForm(info)}>{t('编辑')}</Action.Button>
            <Action.Button danger auth="host.host.del" disabled={!access.canManage('host', info.id, 'host.host.del')} onClick={() => handleDelete(info)}>{t('删除')}</Action.Button>
          </Action>
        )}/>
      )}
    </TableCard>
    </ResourceMonitorProvider>
  )
}

export default observer(ComTable)
