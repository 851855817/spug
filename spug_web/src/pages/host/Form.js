/**
 * Copyright (c) OpenSpug Organization. https://github.com/openspug/spug
 * Copyright (c) <spug.dev@gmail.com>
 * Released under the AGPL-3.0 License.
 */
import React, { useState, useEffect, useRef } from 'react';
import { observer } from 'mobx-react';
import { UploadOutlined } from '@ant-design/icons';
import { Modal, Form, Input, TreeSelect, Button, Upload, Alert, Radio, message } from 'antd';
import { http, X_TOKEN, t } from 'libs';
import store from './store';
import styles from './index.module.less';
import {useResourceAccess} from 'resources/ResourceAccess';
import {canAssignGroups, canChangeResourceGroups, manageableGroupTree} from 'resources/groupAccess';

export default observer(function ({onSaved, onCancel} = {}) {
  const access = useResourceAccess();
  const latestAccess = useRef(access);
  latestAccess.current = access;
  const canChangeGroups = canChangeResourceGroups(access, 'host', store.record.id);
  const saveReason = saveBlockReason(access, store.record.id);
  const [form] = Form.useForm();
  const [authMode, setAuthMode] = useState(store.record.auth_mode || 'key');
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [fileList, setFileList] = useState([]);

  useEffect(() => () => {
    latestAccess.current = null;
  }, []);

  useEffect(() => {
    if (store.record.has_pkey) {
      // 后端不再返回私钥原文，用 keep 标记沿用已保存的独立密钥
      setFileList([{uid: '0', name: t('独立密钥'), keep: true}])
    }
  }, [])

  function saveBlockReason(policy, id) {
    if (!policy) return t('表单已关闭，请重新打开后操作');
    if (!policy.has(id ? 'host.host.edit' : 'host.host.add')) return t(id ? '当前账号缺少编辑主机权限，无法保存' : '当前账号缺少新增主机权限，无法保存');
    if (id && !policy.canManage('host', id, 'host.host.edit')) return t('此主机已变为只读或未授权，无法保存');
    if (!id && !policy.canAdd) return t(policy.quota ? '服务器额度已用尽，无法新增主机，请联系管理员调整' : '服务器额度尚未加载，暂不能新增主机');
    return '';
  }

  function allowSave(formData) {
    const policy = latestAccess.current;
    const reason = saveBlockReason(policy, formData.id);
    if (reason) {message.error(reason); return false;}
    if (!canAssignGroups(store.treeData, formData.group_ids || [], policy, store.record.id ? store.record.group_ids || [] : [],
      {kind: 'host', id: formData.id})) {
      message.error(t('仅资源归属账号或管理员可选择可管理的分组；原分组可保留'));
      return false;
    }
    return true;
  }

  function handleSubmit() {
    const {password, ...fields} = form.getFieldsValue();
    const formData = {...fields, id: store.record.id, auth_mode: authMode};
    if (!allowSave(formData)) return;
    if (authMode === 'password') {
      const saved = store.record;
      if (password) {
        formData.password = password;
      } else if (saved.auth_mode === 'password' &&
        String(saved.port || 22) === String(formData.port) &&
        saved.hostname === formData.hostname?.trim() && saved.username === formData.username?.trim()) {
        formData.keep_password = true;
      } else {
        return message.error(t('请输入 SSH 密码'));
      }
    } else {
      const file = fileList[0];
      if (file?.data) formData.pkey = file.data;
      else if (file?.keep) formData.keep_pkey = true;
    }
    setLoading(true);
    http.post('/api/host/', formData)
      .then(res => {
        if (res === 'auth fail') {
          message.error(t('SSH 密钥认证失败，请检查目标服务器是否已授权对应公钥'));
        } else {
          message.success(t('验证成功'));
          store.formVisible = false;
          store.fetchRecords();
          store.fetchExtend(res.id)
          if (onSaved) onSaved(res);
        }
      }, () => {}).finally(() => {if (latestAccess.current) setLoading(false);});
  }

  function handleUploadChange(v) {
    if (v.fileList.length === 0) {
      setFileList([])
    }
  }

  function handleUpload(file) {
    setUploading(true);
    const formData = new FormData();
    formData.append('file', file);
    http.post('/api/host/parse/', formData)
      .then(res => {
        file.data = res;
        setFileList([file])
      })
      .catch(() => {})
      .finally(() => setUploading(false))
    return false
  }

  const info = store.record;
  return (
    <Modal
      open
      width={700}
      maskClosable={false}
      title={store.record.id ? t('编辑主机') : t('新建主机')}
      okText={t('验证')}
      onCancel={() => {store.formVisible = false; if (onCancel) onCancel();}}
      confirmLoading={loading}
      okButtonProps={{disabled: !!saveReason || uploading}}
      onOk={handleSubmit}>
      {saveReason && <Alert showIcon type="warning" message={saveReason} style={{marginBottom: 16}}/>}
      <Form form={form} labelCol={{span: 5}} wrapperCol={{span: 17}} initialValues={{...info, port: info.port || 22}}>
        <Form.Item required name="group_ids" label={t('主机分组')}
                   extra={!canChangeGroups ? t('管理员分配的资源保留原分组；改组需由资源归属账号或管理员操作。') : undefined}>
          <TreeSelect
            multiple
            disabled={!canChangeGroups}
            treeNodeLabelProp="name"
            treeData={manageableGroupTree(store.treeData, access)}
            showCheckedStrategy={TreeSelect.SHOW_CHILD}
            placeholder={t('请选择分组')}/>
        </Form.Item>
        <Form.Item required name="name" label={t('主机名称')}>
          <Input placeholder={t('请输入主机名称')}/>
        </Form.Item>
        <Form.Item required label={t('连接地址')} style={{marginBottom: 0}}>
          <Form.Item name="username" className={styles.formAddress1} style={{width: 'calc(30%)'}}>
            <Input addonBefore="ssh" placeholder={t('用户名')}/>
          </Form.Item>
          <Form.Item name="hostname" className={styles.formAddress2} style={{width: 'calc(40%)'}}>
            <Input addonBefore="@" placeholder={t('主机名/IP')}/>
          </Form.Item>
          <Form.Item name="port" className={styles.formAddress3} style={{width: 'calc(30%)'}}>
            <Input addonBefore="-p" placeholder={t('端口')}/>
          </Form.Item>
        </Form.Item>
        <Form.Item label={t('登录方式')} required>
          <Radio.Group value={authMode} disabled={loading || uploading} onChange={event => setAuthMode(event.target.value)}>
            <Radio value="key">{t('密钥')}</Radio>
            <Radio value="password">{t('密码')}</Radio>
          </Radio.Group>
        </Form.Item>
        {authMode === 'password' ? <Form.Item name="password" label={t('SSH 密码')} preserve={false}
          required={info.auth_mode !== 'password'}
          extra={info.auth_mode === 'password' ? t('留空沿用已保存的密码。更改连接地址、端口或用户后需重新输入。')
            : t('密码加密保存，平台后续使用此密码连接。')}>
          <Input.Password autoComplete="new-password" maxLength={4096} placeholder={info.auth_mode === 'password'
            ? t('已设置，留空不修改') : t('请输入 SSH 密码')}/>
        </Form.Item> : <Form.Item label={t('独立密钥')}
          extra={access.is_supper ? t('上传私钥，或使用已在目标用户下授权的平台密钥。')
            : t('上传已在目标用户下授权的独立私钥。')}>
          <Upload name="file" fileList={fileList} headers={{'X-Token': X_TOKEN}} beforeUpload={handleUpload}
                  onChange={handleUploadChange}>
            {fileList.length === 0 ? <Button loading={uploading} icon={<UploadOutlined/>}>{t('点击上传')}</Button> : null}
          </Upload>
        </Form.Item>}
        <Form.Item name="desc" label={t('备注信息')}>
          <Input.TextArea placeholder={t('请输入主机备注信息')}/>
        </Form.Item>
      </Form>
    </Modal>
  )
})
