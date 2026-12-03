import React, {useEffect, useState} from 'react';
import {Button, Space} from 'antd';
import {http} from 'libs';
import Editor from '../server-expiry/Editor';
import {API, expiryLabel} from '../server-expiry/common';

export default function ExpiryDate({assetKey}) {
  const [detail, setDetail] = useState(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    let active = true;
    http.get(`${API}assets/${assetKey}/`).then(result => {
      if (active) setDetail(result);
    }, () => {if (active) setFailed(true);});
    return () => {active = false;};
  }, [assetKey, revision]);

  const asset = detail?.asset;
  const status = failed ? '读取失败' : !asset ? '加载中' : asset.expires_on || expiryLabel(asset);
  return <>
    <Space wrap>
      <span>到期时间</span>
      <span>{status}</span>
      {failed && <Button type="link" size="small" onClick={() => {
        setFailed(false); setRevision(current => current + 1);
      }}>重试</Button>}
      {detail?.can_edit && <Button onClick={() => setEditing(true)}>设置到期时间</Button>}
    </Space>
    {editing && <Editor asset={asset} mode="date" onClose={() => setEditing(false)} onSaved={updated => {
      setEditing(false);
      setDetail({...detail, asset: updated});
    }}/>}
  </>;
}
