import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { LiquidGlass } from './LiquidGlass';

type Reload = () => Promise<boolean | undefined>;
const Subscribers = createContext<((reload: Reload) => () => void) | undefined>(undefined);
const Actions = createContext<{ run: () => void; pending: boolean; status: string } | undefined>(undefined);

export function useRefreshSubscription() {
  return useContext(Subscribers);
}

export function PageRefresh({ children }: { children: ReactNode }) {
  const clients = useRef(new Set<Reload>());
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState('');
  const subscribe = useCallback((reload: Reload) => {
    clients.current.add(reload);
    return () => { clients.current.delete(reload); };
  }, []);

  async function refresh() {
    if (inFlight.current || !clients.current.size) return;
    inFlight.current = true;
    setPending(true);
    setStatus('');
    try {
      const results = await Promise.allSettled(Array.from(clients.current, reload => reload()));
      if (results.some(item => item.status === 'rejected' || item.value === false)) {
        setStatus('刷新失败，请重试');
      } else if (results.some(item => item.status === 'fulfilled' && item.value === true)) {
        setStatus('已更新 · ' + new Date().toLocaleTimeString('zh-CN', {
          hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Shanghai',
        }));
      }
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return <Subscribers.Provider value={subscribe}>
    <Actions.Provider value={{ run: () => void refresh(), pending, status }}>{children}</Actions.Provider>
  </Subscribers.Provider>;
}

export function RefreshButton({ compact = false }: { compact?: boolean }) {
  const action = useContext(Actions);
  if (!action) return null;
  return <div className="refresh-control">
    <LiquidGlass as="button" shape="pill" edgeWidth={9} type="button" className="secondary refresh-button" onClick={action.run} disabled={action.pending}>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.2 8a7.7 7.7 0 0 1 12.7-2.3L20 8M4 16l2.1 2.3A7.7 7.7 0 0 0 18.8 16" /></svg>
      {action.pending ? '刷新中…' : '刷新数据'}
    </LiquidGlass>
    {!compact ? <span role="status" className="refresh-status">{action.status}</span> : null}
  </div>;
}
