import { useEffect, useState } from 'react';
import { AdminSession, errorText } from './api';
import { useRefreshSubscription } from './PageRefresh';

export function useData<T>(session: AdminSession, path: string | null, refresh = 0, poll = 0, retain = false, headers?: HeadersInit) {
  const [result, set] = useState<{ path: string; dataPath?: string; data?: T; error?: string }>();
  const cacheKey = path === null ? null : path + JSON.stringify(headers ?? {});
  const subscribe = useRefreshSubscription();
  useEffect(() => {
    if (path === null || cacheKey === null) return;
    const abort = new AbortController();
    let pending: Promise<boolean | undefined> | undefined;
    const load = () => {
      pending ??= session.get<T>(path, abort.signal, headers).then(
        data => {
          if (abort.signal.aborted) return;
          set({ path: cacheKey, dataPath: cacheKey, data });
          return true;
        },
        error => {
          if (abort.signal.aborted) return;
          set(previous => ({
            path: cacheKey, dataPath: previous?.dataPath,
            data: previous?.dataPath === cacheKey || retain ? previous?.data : undefined,
            error: errorText(error),
          }));
          return false;
        },
      ).finally(() => { pending = undefined; });
      return pending;
    };
    void load();
    const unsubscribe = subscribe?.(load);
    const interval = poll ? window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, poll) : undefined;
    return () => { unsubscribe?.(); abort.abort(); window.clearInterval(interval); };
  }, [session, path, cacheKey, refresh, poll, subscribe, retain, headers]);
  return {
    data: result?.dataPath === cacheKey || (retain && path !== null) ? result?.data : undefined,
    error: result?.path === cacheKey ? result?.error : undefined,
    pending: path !== null && result?.path !== cacheKey,
    stale: path !== null && result?.dataPath !== cacheKey,
  };
}

export function chinaDateTime(value: string) {
  return new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

export function chinaDate(offset = 0) {
  return new Date(Date.now() + (8 + 24 * offset) * 3_600_000).toISOString().slice(0, 10);
}

export function download(contents: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function csv(rows: (string | number | null)[][]) {
  return '\ufeff' + rows.map(row => row.map(value => {
    const text = String(value ?? '');
    const guarded = typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
    return '"' + guarded.replaceAll('"', '""') + '"';
  }).join(',')).join('\r\n');
}
