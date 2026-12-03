/**
 * Copyright (c) OpenSpug Organization. https://github.com/openspug/spug
 * Copyright (c) <spug.dev@gmail.com>
 * Released under the AGPL-3.0 License.
 */
import React, { useState, useEffect, useImperativeHandle, useRef } from 'react';
import { observer } from 'mobx-react';
import { UploadOutlined } from '@ant-design/icons';
import { Modal, Form, Input, TreeSelect, Button, Upload, Alert, Radio, message } from 'antd';
import { http, X_TOKEN, t } from 'libs';
import store from './store';
import styles from './index.module.less';
import {useResourceAccess} from 'resources/ResourceAccess';
import {canAssignGroups, canChangeResourceGroups, manageableGroupTree} from 'resources/groupAccess';

export default observer(function ({onSaved, onCancel, controller, newRecord, disabled = false, includeDescription = false} = {}) {
  const access = useResourceAccess();
  const latestAccess = useRef(access);
  latestAccess.current = access;
  const info = newRecord || store.record;
  const canChangeGroups = canChangeResourceGroups(access, 'host', info.id);
  const saveReason = saveBlockReason(access, info.id);
  const [form] = Form.useForm();
  const [authMode, setAuthMode] = useState(info.auth_mode || 'key');
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [fileList, setFileList] = useState(() => info.has_pkey ? [{uid: '0', name: t('独立密钥'), keep: true}] : []);

  useEffect(() => () => {
    latestAccess.current = null;
  }, []);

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
    if (!controller && !canAssignGroups(store.treeData, formData.group_ids || [], policy, info.id ? info.group_ids || [] : [],
      {kind: 'host', id: formData.id})) {
      message.error(t('仅资源归属账号或管理员可选择可管理的分组；原分组可保留'));
      return false;
    }
    return true;
  }

  async function prepare(name) {
    const fields = await form.validateFields();
    const {password, ...values} = fields;
    const formData = {...values, name: name ?? values.name, id: info.id, auth_mode: authMode};
    if (uploading || !allowSave(formData)) return null;
    if (authMode === 'password') {
      const saved = info;
      if (password) {
        formData.password = password;
      } else if (saved.auth_mode === 'password' &&
        String(saved.port || 22) === String(formData.port) &&
        saved.hostname === formData.hostname?.trim() && saved.username === formData.username?.trim()) {
        formData.keep_password = true;
      } else {
        message.error(t('请输入 SSH 密码'));
        return null;
      }
    } else {
      const file = fileList[0];
      if (file?.data) formData.pkey = file.data;
      else if (file?.keep) formData.keep_pkey = true;
    }
    return formData;
  }

  async function persist(payload, requestOptions) {
    if (!allowSave(payload)) return false;
    const saved = await (requestOptions ? http.post('/api/host/', payload, requestOptions) : http.post('/api/host/', payload));
    if (saved !== 'auth fail') return saved;
    message.error(t('SSH 密钥认证失败，请检查目标服务器是否已授权对应公钥'));
    return false;
  }

  useImperativeHandle(controller, () => ({prepare, persist}));

  async function handleSubmit() {
    if (loading || uploading) return;
    setLoading(true);
    try {
      const payload = await prepare();
      const saved = payload && await persist(payload);
      if (!saved) return;
      message.success(t('验证成功'));
      store.formVisible = false;
      Promise.resolve(store.fetchRecords()).catch(() => {});
      if (latestAccess.current?.has('host.host.verify')) {
        Promise.resolve(store.fetchExtend(saved.id)).catch(() => {});
      }
      if (onSaved) onSaved(saved);
    } catch (_) {
      // Validation and request errors are displayed by the form and HTTP client.
    } finally {
      if (latestAccess.current) setLoading(false);
    }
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

  const content = <>
      {saveReason && <Alert showIcon type="warning" message={saveReason} style={{marginBottom: 16}}/>}
      <Form form={form} name={controller ? 'server-ssh' : undefined}
        layout={controller ? 'vertical' : 'horizontal'} disabled={disabled}
        labelCol={controller ? undefined : {span: 5}} wrapperCol={controller ? undefined : {span: 17}}
        initialValues={{...info, port: info.port || 22}}>
        {!controller && <Form.Item required name="group_ids" label={t('主机分组')}
                   rules={info.id ? [] : [{required: true, message: t('请选择分组')}]}
                   extra={!canChangeGroups ? t('管理员分配的资源保留原分组；改组需由资源归属账号或管理员操作。') : undefined}>
          <TreeSelect
            multiple
            disabled={!canChangeGroups}
            treeNodeLabelProp="name"
            treeData={manageableGroupTree(store.treeData, access)}
            showCheckedStrategy={TreeSelect.SHOW_CHILD}
            placeholder={t('请选择分组')}/>
        </Form.Item>}
        {!controller && <Form.Item name="name" label={t('主机名称')} rules={[{required: true, whitespace: true}]}>
          <Input placeholder={t('请输入主机名称')}/>
        </Form.Item>}
        {controller ? <>
          <Form.Item name="hostname" label={t('服务器 IP / 主机名')}
            rules={[{required: true, whitespace: true, message: t('请输入主机名/IP')}]}><Input placeholder={t('主机名/IP')}/></Form.Item>
          <Form.Item name="port" label={t('SSH 端口')}
            rules={[{validator: (_, value) => /^\d+$/.test(String(value)) && Number(value) >= 1 && Number(value) <= 65535
              ? Promise.resolve() : Promise.reject(new Error(t('请输入有效的 SSH 端口')))}]}>
            <Input placeholder={t('端口')}/>
          </Form.Item>
          <Form.Item name="username" label={t('SSH 用户名')}
            rules={[{required: true, whitespace: true, message: t('请输入 SSH 用户名')}]}><Input placeholder={t('用户名')}/></Form.Item>
        </> : <Form.Item required label={t('连接地址')} style={{marginBottom: 0}}>
          <Form.Item name="username" className={styles.formAddress1} style={{width: 'calc(30%)'}} rules={[{required: true, whitespace: true}]}>
            <Input addonBefore="ssh" placeholder={t('用户名')}/>
          </Form.Item>
          <Form.Item name="hostname" className={styles.formAddress2} style={{width: 'calc(40%)'}} rules={[{required: true, whitespace: true}]}>
            <Input addonBefore="@" placeholder={t('主机名/IP')}/>
          </Form.Item>
          <Form.Item name="port" className={styles.formAddress3} style={{width: 'calc(30%)'}}
            rules={[{validator: (_, value) => /^\d+$/.test(String(value)) && Number(value) >= 1 && Number(value) <= 65535
              ? Promise.resolve() : Promise.reject(new Error(t('请输入有效的 SSH 端口')))}]}>
            <Input addonBefore="-p" placeholder={t('端口')}/>
          </Form.Item>
        </Form.Item>}
        <Form.Item label={t('登录方式')} required>
          <Radio.Group value={authMode} disabled={disabled || loading || uploading} onChange={event => setAuthMode(event.target.value)}>
            <Radio value="key">{t('密钥')}</Radio>
            <Radio value="password">{t('密码')}</Radio>
          </Radio.Group>
        </Form.Item>
        {authMode === 'password' ? <Form.Item name="password" label={t('SSH 密码')} preserve={false}
          required={info.auth_mode !== 'password'}
          rules={info.auth_mode === 'password' ? [] : [{required: true, message: t('请输入 SSH 密码')}]}
          extra={info.auth_mode === 'password' ? t('留空沿用已保存的密码。更改连接地址、端口或用户后需重新输入。')
            : t('密码加密保存，平台后续使用此密码连接。')}>
          <Input.Password autoComplete="new-password" maxLength={4096} placeholder={info.auth_mode === 'password'
            ? t('已设置，留空不修改') : t('请输入 SSH 密码')}/>
        </Form.Item> : <Form.Item label={t('独立密钥')}
          extra={access.is_supper ? t('上传私钥，或使用已在目标用户下授权的平台密钥。')
            : t('上传已在目标用户下授权的独立私钥。')}>
          <Upload name="file" fileList={fileList} headers={{'X-Token': X_TOKEN}} beforeUpload={handleUpload}
                  onChange={handleUploadChange} disabled={disabled}>
            {fileList.length === 0 ? <Button loading={uploading} icon={<UploadOutlined/>}>{t('点击上传')}</Button> : null}
          </Upload>
        </Form.Item>}
        {(!controller || includeDescription) && <Form.Item name="desc" label={t('备注信息')}>
          <Input.TextArea placeholder={t('请输入主机备注信息')}/>
        </Form.Item>}
      </Form>
  </>;
  if (controller) return content;
  return <Modal open width={700} maskClosable={false}
    title={info.id ? t('编辑主机') : t('新建主机')} okText={t('验证')}
    onCancel={() => {store.formVisible = false; if (onCancel) onCancel();}}
    confirmLoading={loading} okButtonProps={{disabled: !!saveReason || uploading}}
    onOk={handleSubmit}>{content}</Modal>;
})
