import { useState, type FormEvent } from 'react';
import { type AdminSession, errorText } from './api';
import { GlassButton, LiquidGlass } from './LiquidGlass';
import { cardMaterial } from './liquid-card';
import { chinaDateTime, useData } from './useData';

type Provider = {
  status: 'configured' | 'missing' | 'unreadable';
  model: string;
  source: 'web' | 'environment' | null;
  updated_at: string | null;
};

const path = '/admin/settings/deepseek';
const labels = { configured: '已配置', missing: '未配置', unreadable: '需要重新配置' };

export function DeepSeekCard({ session }: { session: AdminSession }) {
  const { data, error, pending } = useData<Provider>(session, path);
  const [saved, setSaved] = useState<Provider>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const provider = saved ?? data;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const key = String(new FormData(form).get('api_key') ?? '').trim();
    setMessage('');
    setFailure('');
    if (!/^[!-~]{8,256}$/.test(key)) {
      setFailure('请输入有效的 DeepSeek API Key');
      return;
    }
    setBusy(true);
    try {
      setSaved(await session.post<Provider>(path, { api_key: key }));
      form.reset();
      setMessage('已保存，新的 App AI 请求将使用此密钥。');
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return <LiquidGlass as="section" {...cardMaterial} className="product-card deepseek-card"
    aria-labelledby="deepseek-config-heading" data-search-key="DeepSeek 配置">
    <div className="deepseek-card__heading">
      <div>
        <h2 id="deepseek-config-heading">DeepSeek 配置</h2>
        <p>为 App 内的 AI 助教提供共用密钥</p>
      </div>
      <span className="deepseek-card__status" data-state={provider?.status}>
        {provider ? labels[provider.status] : pending ? '正在读取' : '状态不可用'}
      </span>
    </div>
    <div className="deepseek-card__configuration">
      <form className="deepseek-card__form" onSubmit={event=>void save(event)}>
        <label>API Key<input name="api_key" type="password" autoComplete="off" spellCheck={false} required maxLength={256}
          disabled={busy} placeholder={provider?.status === 'configured' ? '输入新的 API Key 以替换' : '输入 DeepSeek API Key'} /></label>
        <GlassButton type="submit" disabled={busy}>{busy ? '正在保存…' : '保存密钥'}</GlassButton>
      </form>
      <div className="deepseek-card__details">
        {provider ? <span>模型 {provider.model}</span> : null}
        {provider?.updated_at ? <span>更新于 {chinaDateTime(provider.updated_at)}</span> : null}
        <span>密钥保存后仅服务器可读取</span>
      </div>
      {failure || (!saved && error) ? <p role="alert" className="error">{failure || error}</p> : null}
      {message ? <p role="status" className="deepseek-card__notice">{message}</p> : null}
    </div>
  </LiquidGlass>;
}
