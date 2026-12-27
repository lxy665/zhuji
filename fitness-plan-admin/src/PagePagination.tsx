import { useState, type FormEvent } from 'react';
import { GlassButton, LiquidGlass } from './LiquidGlass';

export function lastPage(total: number) {
  return Math.max(1, Math.ceil(total / 20));
}

export function PagePagination({ total, page, onPage, pageCount }: {
  total: number; page: number; onPage: (page: number) => void; pageCount?: number;
}) {
  const [error, setError] = useState('');
  const pages = pageCount ?? lastPage(total);

  function jump(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get('page') ?? '').trim();
    const target = /^\d+$/.test(value) ? Number(value) : NaN;
    if (!Number.isSafeInteger(target) || target < 1 || target > pages) {
      setError('请输入 1 至 ' + pages + ' 之间的页码。');
      return;
    }
    setError('');
    if (target !== page) onPage(target);
  }

  return <nav className="toolbar pagination page-pagination" aria-label="列表分页">
    <span>第 {page} 页 / 共 {pages} 页</span>
    <GlassButton type="button" className="secondary" disabled={page <= 1} onClick={() => onPage(1)}>首页</GlassButton>
    <GlassButton type="button" className="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>上一页</GlassButton>
    <form className="page-pagination__jump" onSubmit={jump}>
      <LiquidGlass as="span" shape="pill" className="liquid-search" opacity={.4} edgeWidth={8}>
        <input aria-label="跳转页码" aria-invalid={!!error} name="page" inputMode="numeric" placeholder="页码"
          maxLength={8} onChange={() => setError('')} />
      </LiquidGlass>
      <GlassButton type="submit" className="secondary">跳转</GlassButton>
    </form>
    <GlassButton type="button" className="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>下一页</GlassButton>
    <GlassButton type="button" className="secondary" disabled={page >= pages} onClick={() => onPage(pages)}>尾页</GlassButton>
    {error ? <p className="error page-pagination__error" role="alert">{error}</p> : null}
  </nav>;
}
