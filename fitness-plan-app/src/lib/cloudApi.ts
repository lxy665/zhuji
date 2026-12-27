import { Platform } from 'react-native';
import Constants from 'expo-constants';

export const appVersion = Constants.expoConfig?.version ?? 'unknown';
import { errorMessage } from './errors';

export type Account = { id: string; email: string };
export type Tokens = { access_token: string; refresh_token: string };

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string, readonly requestId?: string) {
    super(message);
  }
}

const configuredApi = process.env.EXPO_PUBLIC_API_BASE_URL?.trim().replace(/\/+$/, '');
const localApi = Platform.OS === 'android' ? 'http://10.0.2.2:18080' : '/api';

export const cloudBase = configuredApi || localApi;

export async function request<T>(
  base: string, path: string, options: { body?: unknown; token?: string; signal?: AbortSignal; timeout?: number } = {}
): Promise<T> {
  const abort = new AbortController();
  const cancel = () => abort.abort();
  if (options.signal?.aborted) cancel();
  options.signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, options.timeout ?? 12000);
  try {
    const result = await fetch(base + path, {
      method: options.body === undefined ? 'GET' : 'POST',
      headers: {
        Accept: 'application/json',
        'X-App-Version': appVersion,
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(options.token ? { Authorization: 'Bearer ' + options.token } : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: abort.signal,
    });
    const payload = await result.json().catch(() => null);
    if ((result.ok || result.status === 409) && payload?.data) return payload.data as T;
    const fallback: Record<number, string> = {
      400: '输入内容不正确，请检查后重试',
      401: path === '/auth/login' ? '邮箱或密码错误' : path === '/auth/login/verify' ? '邮箱或验证码错误' : '登录已失效，请重新登录',
      403: '没有权限执行此操作',
      404: '找不到请求的内容',
      409: '数据已发生变化，请刷新后重试',
      422: '输入格式不正确，请检查后重试',
      429: '操作太频繁，请稍后重试',
    };
    throw new ApiError(result.status, errorMessage(payload?.error?.message, fallback[result.status] ?? '服务暂不可用，请稍后重试'),
      payload?.error?.code, result.headers.get('X-Request-ID') ?? undefined);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (abort.signal.aborted) throw new ApiError(0, options.signal?.aborted ? '请求已取消' : '请求超时，请稍后重试');
    throw new ApiError(0, '无法连接服务器，请检查网络后重试');
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', cancel);
  }
}
