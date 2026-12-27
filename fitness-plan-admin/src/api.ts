export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

type Tokens = { access_token: string };
type Identity = { id: string; email: string; role: 'user' | 'admin' };
type Options = { body?: unknown; token?: string; signal?: AbortSignal; headers?: HeadersInit };

export async function request<T>(path: string, { body, token, signal, headers }: Options = {}): Promise<T> {
  const timeout = AbortSignal.timeout(12000);
  const response = await fetch('/api' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...Object.fromEntries(new Headers(headers)),
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
  }).catch(() => {
    throw new ApiError(0, timeout.aborted ? '请求超时，请稍后重试' : '无法连接服务器，请检查网络后重试');
  });
  if (!response.ok) {
    const fallback = {
      401: '邮箱或密码不正确，或登录已经失效。',
      403: '此账号没有管理员权限。',
      404: '找不到这条记录。',
      422: '请求格式无效，请检查筛选条件或登录信息。',
      429: '操作太频繁，请稍后再试。',
    }[response.status] ?? '服务器暂时无法处理请求，请重试。';
    const problem = await response.json().catch(() => null);
    const code = problem?.error?.code as string | undefined;
    const message = problem?.error?.message;
    throw new ApiError(response.status, typeof message === 'string' && /[\u4e00-\u9fff]/.test(message) ? message : fallback, code);
  }
  const payload = await response.json() as { data: T };
  return payload.data;
}

export class AdminSession {
  private refreshing?: Promise<void>;
  private closed = false;

  private constructor(readonly identity: Identity, private tokens: Tokens, private expire: () => void) {}

  static async signIn(email: string, password: string, expire: () => void, otp?: string): Promise<AdminSession> {
    const tokens = await request<Tokens>('/admin/browser/login', { body: { email, password, ...(otp ? { otp } : {}) } });
    return AdminSession.activate(tokens, expire);
  }

  static async restore(expire: () => void, signal: AbortSignal): Promise<AdminSession> {
    const tokens = await request<Tokens>('/admin/browser/restore', { body: {}, signal });
    return AdminSession.activate(tokens, expire, signal);
  }

  private static async activate(tokens: Tokens, expire: () => void, signal?: AbortSignal): Promise<AdminSession> {
    const identity = await request<Identity>('/admin/auth/me', { token: tokens.access_token, signal });
    if (identity.role !== 'admin') throw new ApiError(403, '此账号没有管理员权限。');
    return new AdminSession(identity, tokens, expire);
  }

  private async refreshAccess() {
    const replacement = await request<Tokens>('/admin/browser/restore', { body: {} });
    if (!this.closed) this.tokens = replacement;
  }

  get<T>(path: string, signal: AbortSignal, headers?: HeadersInit): Promise<T> {
    return this.send<T>(path, signal, undefined, headers);
  }

  post<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.send<T>(path, new AbortController().signal, body);
  }

  private async send<T>(path: string, signal: AbortSignal, body?: unknown, headers?: HeadersInit): Promise<T> {
    if (this.closed) throw new ApiError(401, '登录已失效。');
    const original = this.tokens.access_token;
    try {
      return await request<T>(path, { token: original, signal, body, headers });
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401 || error.code?.startsWith('mfa_') || error.code === 'current_password_invalid' || signal.aborted) throw error;
    }
    try {
      if (!this.closed && this.tokens.access_token === original) {
        this.refreshing ??= this.refreshAccess().finally(() => { this.refreshing = undefined; });
        await this.refreshing;
      }
      if (this.closed) throw new ApiError(401, '登录已失效。');
      return await request<T>(path, { token: this.tokens.access_token, signal, body, headers });
    } catch (error) {
      if (!this.closed && error instanceof ApiError && error.status === 401) {
        this.closed = true;
        this.expire();
      }
      throw error;
    }
  }

  async close() {
    await request('/admin/browser/logout', { body: {} });
    this.closed = true;
  }
}

export function errorText(error: unknown): string {
  return error instanceof Error && /[\u4e00-\u9fff]/.test(error.message) ? error.message : '操作失败，请稍后重试。';
}
