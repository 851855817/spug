import React, { createContext, useContext } from 'react';
import { Switch } from 'antd';
import useResourceMonitorSources from './useResourceMonitorSources';

const MonitorContext = createContext(null);
export function useResourceMonitorContext(kind) {
  const monitor = useContext(MonitorContext);
  return kind ? monitor?.byKind[kind] : monitor;
}

export function ResourceMonitorProvider({kind, revision, enabled = true, children}) {
  const parent = useContext(MonitorContext);
  const state = useResourceMonitorSources(kind, revision, enabled);
  const source = {...state, kind};
  return <MonitorContext.Provider value={{...source, byKind: {...parent?.byKind, [kind]: source}}}>{children}</MonitorContext.Provider>;
}

export default function ResourceMonitorSwitch({id, canEdit, name, kind}) {
  const monitor = useResourceMonitorContext(kind);
  const source = monitor?.sources[id];
  const error = monitor?.errors[id];
  return <span>
    <Switch size="small" aria-label={`${name || ''}监控`} checked={source?.enabled === true}
      disabled={!canEdit || !monitor?.enabled || !source} loading={!!monitor?.saving[id]}
      onChange={enabled => monitor.save(id, enabled)}/>
    {error && <small role="alert" style={{display: 'block', color: 'var(--kops-error)'}}>保存失败，请重试</small>}
    {monitor?.loadError && <small role="alert" style={{display: 'block', color: 'var(--kops-error)'}}>状态加载失败，请刷新</small>}
  </span>;
}
