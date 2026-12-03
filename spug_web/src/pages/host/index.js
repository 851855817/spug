/**
 * Copyright (c) OpenSpug Organization. https://github.com/openspug/spug
 * Copyright (c) <spug.dev@gmail.com>
 * Released under the AGPL-3.0 License.
 */
import React, { useEffect } from 'react';
import { observer } from 'mobx-react';
import { Space } from 'antd';
import { CodeOutlined } from '@ant-design/icons';
import { AuthDiv, Breadcrumb, AuthButton } from 'components';
import GroupListSplit from 'components/GroupListSplit';
import { t } from 'libs';
import Group from './Group';
import ComTable from './Table';
import ComForm from './Form';
import ComImport from './Import';
import CloudImport from './CloudImport';
import BatchSync from './BatchSync';
import Detail from './Detail';
import Selector from './Selector';
import store from './store';

export default observer(function () {
  useEffect(() => {
    store.initial().then(() => {
      if (!store.group.key && store.treeData.length) store.group = store.treeData[0];
    }).catch(() => {});
  }, [])

  function openTerminal() {
    window.open('/ssh')
  }

  return (
    <AuthDiv auth="host.host.view">
      <Breadcrumb extra={<Space><AuthButton auth="ops.expiry.view" href="/host/expiry">到期管理</AuthButton>
        <AuthButton auth="host.console.view|host.console.list" type="primary" icon={<CodeOutlined/>}
                    onClick={openTerminal}>{t('Web 终端')}</AuthButton></Space>}>
        <Breadcrumb.Item>{t('首页')}</Breadcrumb.Item>
        <Breadcrumb.Item>{t('主机管理')}</Breadcrumb.Item>
      </Breadcrumb>

      <GroupListSplit preference="host" sidebar={<Group/>}>
        <ComTable/>
      </GroupListSplit>

      <Detail/>
      {store.formVisible && <ComForm/>}
      {store.importVisible && <ComImport/>}
      {store.cloudImport && <CloudImport/>}
      {store.syncVisible && <BatchSync/>}
      {store.selectorVisible &&
        <Selector
          mode="group"
          onlySelf={!store.addByCopy}
          onCancel={() => store.selectorVisible = false}
          onChange={store.updateGroup}
        />}
    </AuthDiv>
  );
})
