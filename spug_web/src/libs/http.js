/**
 * Copyright (c) OpenSpug Organization. https://github.com/openspug/spug
 * Copyright (c) <spug.dev@gmail.com>
 * Released under the AGPL-3.0 License.
 */
import http from 'axios'
import history from './history'
import { X_TOKEN } from './functools';
import { t, langMode } from './i18n';
import { message } from 'antd';

function rejectResponse(config, text, writeUncertain = true) {
  message.error(text);
  return Promise.reject(config?.classifyWriteErrors && writeUncertain ? new Error(text) : text);
}

// response处理
function handleResponse(response) {
  let result;
  let writeUncertain = true;
  if (response.status === 401) {
    result = t('会话过期，请重新登录');
    if (history.location.pathname !== '/') {
      history.push('/', {from: history.location})
    } else {
      return Promise.reject()
    }
  } else if (response.status === 200) {
    if (response.data?.error) {
      result = response.data.error;
      writeUncertain = false;
    } else if (response.data && Object.prototype.hasOwnProperty.call(response.data, 'data')) {
      if (!response.config?.deferResourceRefresh && ['post', 'put', 'patch', 'delete'].includes(response.config?.method) &&
        /^\/api\/(host\/(import\/(cloud\/)?)?|baota\/(monitor\/link\/)?|account\/(user|resources)\/)$/
          .test((response.config?.url || '').split('?')[0])) window.dispatchEvent(new Event('resource-access-changed'));
      return Promise.resolve(response.data.data)
    } else if (response.headers['content-type'] === 'application/octet-stream') {
      return Promise.resolve(response)
    } else if (!response.config.isInternal) {
      return Promise.resolve(response.data)
    } else {
      result = t('无效的数据格式')
    }
  } else {
    result = t('请求失败: {}', `${response.status} ${response.statusText}`)
  }
  return rejectResponse(response.config, result, writeUncertain);
}

// 请求拦截器
http.interceptors.request.use(request => {
  request.isInternal = request.url.startsWith('/api/');
  if (request.isInternal) {
    request.headers['X-Token'] = X_TOKEN;
    request.headers['X-Language'] = langMode
  }
  request.timeout = request.timeout || 30000;
  return request;
});

// 返回拦截器
http.interceptors.response.use(response => {
  return handleResponse(response)
}, error => {
  if (error.response) {
    return handleResponse(error.response)
  }
  const result = t('请求异常: {}', error.message);
  return rejectResponse(error.config, result);
});

export default http;
