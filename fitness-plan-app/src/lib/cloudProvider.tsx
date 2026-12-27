import React, { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { CloudController, productId } from './cloudController';

const Context = createContext<CloudController | null>(null);

export function CloudProvider({ children }: { children: React.ReactNode }) {
  const [controller] = useState(() => new CloudController());
  useEffect(() => {
    void controller.restore();
    let connection = productId();
    let foreground = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    let lastBase = '';
    let lastAccount = '';
    let heartbeat: Promise<unknown> = Promise.resolve();
    const presence = (active: boolean) => {
      const { loaded, base } = controller.getSnapshot();
      if (!loaded) return;
      const body = { connection_id: connection, foreground: active };
      heartbeat = heartbeat.catch(() => {}).then(() => controller.reportPresence(base, body));
      void heartbeat.catch(() => {});
    };
    const unsubscribe = controller.subscribe(() => {
      const { loaded, base, account } = controller.getSnapshot();
      if (!loaded) return;
      if (base !== lastBase || (account?.id ?? '') !== lastAccount) {
        if (lastBase && lastBase !== base && foreground) {
          const oldBase = lastBase;
          const oldBody = { connection_id: connection, foreground: false };
          heartbeat = heartbeat.catch(() => {}).then(() => controller.reportPresence(oldBase, oldBody));
          void heartbeat.catch(() => {});
          connection = productId();
        }
        lastBase = base;
        lastAccount = account?.id ?? '';
        if (foreground) presence(true);
      }
    });
    const interval = setInterval(() => {
      if (foreground) { presence(true); void controller.synchronize(); }
    }, 15000);
    const subscription = AppState.addEventListener('change', (state) => {
      const active = state === 'active';
      if (foreground === active) return;
      foreground = active;
      presence(active);
      if (!active) connection = productId();
      if (active) { controller.track('app_open'); controller.schedule(); }
    });
    return () => { if (foreground) presence(false); clearInterval(interval); subscription.remove(); unsubscribe(); };
  }, [controller]);
  return <Context.Provider value={controller}>{children}</Context.Provider>;
}

export function useCloud() {
  const controller = useContext(Context);
  if (!controller) throw new Error('账号服务尚未初始化');
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return { controller, ...state };
}
