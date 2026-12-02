import {useRef, useState} from 'react';
import {message} from 'antd';
import {http} from 'libs';

export default function usePanelLogin() {
  const [openingIds, setOpeningIds] = useState({});
  const opening = useRef(new Set());

  async function openPanel(panel) {
    if (opening.current.has(panel.id)) return;
    if (!panel.api_base_url || !panel.has_api_key) {
      message.info('请先编辑此面板并配置 API 密钥，才能一键登录');
      return;
    }
    const popup = window.open('about:blank', '_blank');
    if (!popup) {
      message.info('请允许浏览器弹出窗口后重试');
      return;
    }
    opening.current.add(panel.id);
    setOpeningIds(value => ({...value, [panel.id]: true}));
    try {
      popup.opener = null;
      const policy = popup.document.createElement('meta');
      policy.name = 'referrer';
      policy.content = 'no-referrer';
      popup.document.head.appendChild(policy);
      popup.document.title = '正在登录宝塔…';
      const result = await http.post('/api/baota/login/', {id: panel.id});
      // Bind navigation to the saved API origin/prefix, even if a response is malformed.
      const expected = new URL(panel.api_base_url.replace(/\/$/, '') + '/login');
      let target;
      try {target = new URL(result.url);} catch (_) { /* handled below */ }
      if (!target || !['http:', 'https:'].includes(target.protocol) || target.username || target.password ||
          target.origin !== expected.origin || target.pathname !== expected.pathname || target.hash ||
          !/^\?tmp_token=[A-Za-z0-9_]{64}$/.test(target.search)) {
        message.error('登录地址校验失败，请刷新列表后重试');
        popup.close();
        return;
      }
      if (!popup.closed) {
        const link = popup.document.createElement('a');
        link.href = target.href;
        link.target = '_self';
        link.rel = 'noreferrer noopener';
        link.referrerPolicy = 'no-referrer';
        popup.document.body.appendChild(link);
        link.click();
      }
    } catch (_) {
      popup.close();
      // The shared HTTP client displays server errors without reflecting ticket data.
    } finally {
      opening.current.delete(panel.id);
      setOpeningIds(value => ({...value, [panel.id]: false}));
    }
  }

  return {openPanel, openingIds};
}
