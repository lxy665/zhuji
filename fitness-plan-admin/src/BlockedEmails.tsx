import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { AdminSession, errorText } from './api';
import { Card } from './charts';
import { CardTitle } from './CardHelp';
import { GlassButton, LiquidGlass } from './LiquidGlass';
import { lastPage, PagePagination } from './PagePagination';
import { useData } from './useData';

type BlockedEmail = { email: string; blocked_at: string };
type BlockedPage = { items: BlockedEmail[]; total: number; page: number; legacy_count: number };
const dateText = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short',
});

export function BlockedEmails({ session }: { session: AdminSession }) {
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<{ email: string; blocked_at?: string }>();
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const { data, error } = useData<BlockedPage>(session, '/admin/blocked-emails?page=' + page, refresh);

  useLayoutEffect(() => {
    if (selected && !dialog.current?.open) dialog.current?.showModal();
  }, [selected]);

  useLayoutEffect(() => {
    if (data && data.page > lastPage(data.total)) setPage(lastPage(data.total));
  }, [data]);

  function open(entry: { email: string; blocked_at?: string }) {
    setNotice('');
    setFailure('');
    setSelected(entry);
  }

  function confirmLegacy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get('email') ?? '').trim();
    if (email) open({ email });
  }

  async function unblock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || confirming) return;
    setConfirming(true);
    setFailure('');
    try {
      await session.post('/admin/blocked-emails/unblock', selected);
      if (selected.blocked_at && data?.items.length === 1 && page > 1) setPage(page - 1);
      else setRefresh(value => value + 1);
      setNotice('已解除拉黑。该邮箱可以重新注册。');
      setSelected(undefined);
    } catch (failure) {
      setFailure(errorText(failure));
      setRefresh(value => value + 1);
    } finally {
      setConfirming(false);
    }
  }

  return <>
    <header className="product-heading">
      <div><h1>已拉黑邮箱</h1><p>解除拉黑后，用户需重新注册。原账号的数据已删除。</p></div>
      <GlassButton type="button" className="secondary" onClick={()=>navigate('/users')}>返回用户列表</GlassButton>
    </header>
    {notice ? <p role="status" className="product-message">{notice}</p> : null}
    {error ? <p role="alert" className="error">{error}</p> : null}
    <Card searchKey="已拉黑邮箱" title={data ? '拉黑名单 · ' + (data.total + data.legacy_count) + ' 个邮箱' : '拉黑名单'}
      help="列出目前禁止重新注册的邮箱，以及对应的拉黑时间。解除拉黑后，用户可使用该邮箱重新注册。">
      {data?.items.length ? <>
        <div className="table-scroll"><table className="blocked-email-table">
          <thead><tr><th scope="col">邮箱</th><th scope="col">拉黑时间</th><th scope="col">操作</th></tr></thead>
          <tbody>{data.items.map(row => <tr key={row.email}>
            <td>{row.email}</td>
            <td><time dateTime={row.blocked_at}>{dateText.format(new Date(row.blocked_at))}</time></td>
            <td><GlassButton type="button" className="secondary" aria-haspopup="dialog" onClick={() => open(row)}>解除拉黑</GlassButton></td>
          </tr>)}</tbody>
        </table></div>

      </> : !error ? <p className="empty-state">{!data ? '正在加载拉黑名单' : data.legacy_count ? '请在下方按邮箱解除早期拉黑记录' : '暂无拉黑邮箱'}</p> : null}
      {data && data.page <= lastPage(data.total) && data.total > 0
        ? <PagePagination key={data.page} total={data.total} page={data.page} onPage={setPage} /> : null}
    </Card>
    {!!data?.legacy_count ? <Card title={'早期拉黑记录 · ' + data.legacy_count + ' 条'} help="早期记录只保存了邮箱摘要，无法列出地址。可输入已知的完整邮箱查找并解除相应拉黑。">
      <p className="chart-note">早期记录只保存了邮箱摘要，请输入完整邮箱解除拉黑。</p>
      <form className="controls" onSubmit={confirmLegacy}>
        <label className="fill">邮箱<LiquidGlass as="span" shape="pill" className="liquid-search" opacity={.4} edgeWidth={8}>
          <input type="email" name="email" maxLength={254} required placeholder="请输入完整邮箱" />
        </LiquidGlass></label>
        <GlassButton type="submit" aria-haspopup="dialog">解除拉黑</GlassButton>
      </form>
    </Card> : null}
    {selected ? <LiquidGlass as="dialog" ref={dialog} className="account-action-dialog" radius={20} opacity={.85}
      aria-labelledby="unblock-email-title" onCancel={event => { event.preventDefault(); if (!confirming) setSelected(undefined); }}>
      <div className="account-action-dialog__content">
        <CardTitle id="unblock-email-title" label="解除拉黑" help="确认后，该邮箱可以重新注册新账号。原账号及其训练数据仍处于已删除状态。">解除拉黑</CardTitle>
        <form className="settings-form" onSubmit={event => void unblock(event)}>
          <p>允许 <strong>{selected.email}</strong> 重新注册？原账号及数据已删除，重新注册会创建新账号。</p>
          {failure ? <p role="alert" className="error">{failure}</p> : null}
          <div className="toolbar">
            <GlassButton type="button" className="secondary" disabled={confirming} onClick={() => setSelected(undefined)}>取消</GlassButton>
            <GlassButton type="submit" disabled={confirming}>{confirming ? '正在解除…' : '确认解除拉黑'}</GlassButton>
          </div>
        </form>
      </div>
    </LiquidGlass> : null}
  </>;
}
