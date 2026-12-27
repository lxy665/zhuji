import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { EmailPreview } from './EmailPreview';
import { CardTitle } from './CardHelp';
import { ActivityTrend } from './Operations';
import type { AdminSession } from './api';
import { GlassSelect } from './GlassSelect';
import { Card, Metric } from './charts';
import { GlassButton, LiquidGlass } from './LiquidGlass';
import { PagePagination } from './PagePagination';
import { chinaDate, useData } from './useData';

type MetricName = 'sessions' | 'volume';
type Visibility = 'public' | 'invite';
type Challenge = {
  id: string; name: string; owner: string; start_date: string; end_date: string;
  visibility: Visibility; target_metric: MetricName; target: number | string;
};
type ChallengeCard = Challenge & { members: number; reached: number; created_at: string; score_available?: boolean };
type Listing = {
  items: ChallengeCard[]; page: number; pages: number; matches: number;
  total: number; public: number; people: number; by_metric: Partial<Record<MetricName, number>>;
};
type Member = { user_id: string; email: string; alias: string; nickname: string | null; sessions: number; volume: string | number; reached: boolean; left: boolean };
type Detail = Challenge & { members: Member[]; reached: number };
const metricNames = { sessions: '训练场数', volume: '总训练容量' };
const types = { all: '全部挑战', public: '公开挑战', invite: '私有挑战' };
const sortNames = { newest: '创建时间 · 最新', oldest: '创建时间 · 最早', members: '参与人数 · 最多',
  reached: '达标人数 · 最多', rate: '达标率 · 最高', ending: '结束日期 · 最近' };
type Sort = keyof typeof sortNames;
const dateFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
const tonnes = (kg: number | string) => (Number(kg) / 1000).toLocaleString('zh-CN', { maximumFractionDigits: 6 }) + ' 吨';
const goal = (item: Challenge) => item.target_metric === 'sessions' ? item.target + ' 场' : tonnes(item.target);

function ChallengeMembers({ session, challenge, onClose }: { session: AdminSession; challenge: ChallengeCard; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { data, error, pending } = useData<Detail>(session, '/admin/challenges/' + challenge.id, 0, 0, true);
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);
  const active = data?.members.filter(person => !person.left) ?? [];
  return <dialog id="challenge-members-dialog" className="challenge-members-dialog" aria-labelledby="challenge-members-heading" ref={dialog}
    onClose={onClose} onClick={event => {
      if (event.target === event.currentTarget) dialog.current?.close();
    }}>
    <div className="challenge-members-panel">
      <header className="challenge-members-header">
        <div><p>挑战成员</p><CardTitle id="challenge-members-heading" label="挑战成员"
          help="查看每位成员的场数、累计容量与达标状态。达标按本挑战设定的目标判断，已退出成员单独标记。">{challenge.name}</CardTitle></div>
        <GlassButton type="button" onClick={() => dialog.current?.close()}>关闭</GlassButton>
      </header>
      <div className="challenge-detail-summary">
        <span>创建者 <strong>{data?.owner ?? challenge.owner}</strong></span>
        <span>达标人数 / 在榜人数 <strong>{challenge.score_available === false ? '—' : data?.reached ?? challenge.reached} / {data ? active.length : challenge.members}</strong></span>
        {data ? <span>累计 <strong>{tonnes(active.reduce((sum, person) => sum + Number(person.volume), 0))}</strong></span> : null}
      </div>
      {error ? <p className="error" role="alert">{error}</p> : null}
      {pending ? <p role="status">正在加载成员…</p> : null}
      {data ? <div className="table-scroll challenge-table">
        <table>
          <thead><tr><th scope="col">昵称</th><th scope="col">邮箱</th><th scope="col">训练场数</th><th scope="col">总训练容量</th>
            <th scope="col">成员状态</th><th scope="col">达标状态</th></tr></thead>
          <tbody>{data.members.map(person => <tr key={person.user_id}>
            <td>{person.nickname || person.alias}</td>
            <td><EmailPreview session={session} userId={person.user_id} email={person.email} linkToUser /></td>
            <td>{person.left ? '—' : person.sessions + ' 场'}</td>
            <td>{person.left ? '—' : tonnes(person.volume)}</td><td>{person.left ? '已退出' : '已加入'}</td>
            <td>{person.left ? '—' : person.reached ? '已达标' : '未达标'}</td>
          </tr>)}</tbody>
        </table>
        {!data.members.length ? <p className="empty-state">暂无成员</p> : null}
      </div> : null}
    </div>
  </dialog>;
}

function Tile({ challenge, today, onOpen }: {
  challenge: ChallengeCard; today: string; onOpen: () => void;
}) {
  const status = today < challenge.start_date ? '待开始' : today > challenge.end_date ? '已结束' : '进行中';
  return <LiquidGlass as="button" type="button" shape="rounded" radius={22} opacity={.46} edgeWidth={14}
        className="challenge-tile" onClick={onOpen}
        aria-label={'查看 ' + challenge.name + ' 的成员'} aria-haspopup="dialog">
        <span className="challenge-tile-meta">
          <span className="challenge-type" data-visibility={challenge.visibility}>{types[challenge.visibility]}</span>
          <span className="challenge-status" data-active={status === '进行中'}>{status}</span>
        </span>
        <span className="challenge-tile-title">{challenge.name}</span>
        <span className="challenge-tile-goal"><strong>{goal(challenge)}</strong><span>{metricNames[challenge.target_metric]}目标</span></span>
        <span className="challenge-tile-period">{challenge.start_date} 至 {challenge.end_date}</span>
        <span className="challenge-tile-owner">创建者 <strong>{challenge.owner}</strong></span>
        {challenge.created_at ? <span className="challenge-tile-period">创建于 {dateFormat.format(new Date(challenge.created_at))}</span> : null}
        <span className="challenge-tile-members">
          <span>达标人数 / 在榜人数</span><strong>{challenge.score_available === false ? '—' : challenge.reached} / {challenge.members}</strong>
        </span>
    </LiquidGlass>;
}

export function Challenges({ session }: { session: AdminSession }) {
  const [selected, select] = useState<ChallengeCard>();
  const [visibility, filter] = useState<'all' | Visibility>('all');
  const [sort, setSort] = useState<Sort>('newest');
  const [keyword, setKeyword] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [columns, setColumns] = useState(1);
  const grid = useRef<HTMLDivElement>(null);
  const path = '/admin/challenges?' + new URLSearchParams({ visibility, columns: String(columns), page: String(page), sort, q: query });
  const list = useData<Listing>(session, path, 0, 0, true);
  const pageData = list.stale ? undefined : list.data;
  const today = chinaDate();

  useEffect(() => {
    if (!grid.current) return;
    let previous = 1;
    const resize = new ResizeObserver(([entry]) => {
      const next = Math.max(1, Math.min(5, Math.floor((entry.contentRect.width + 14) / 184)));
      if (next !== previous) {
        previous = next;
        setColumns(next);
        setPage(1);
      }
    });
    resize.observe(grid.current);
    return () => resize.disconnect();
  }, []);

  return <>
    <div className="product-heading"><div><h1>训练挑战</h1></div></div>
    {list.error ? <p className="error" role="alert">{list.error}</p> : null}
    {list.data ? <div className="metric-grid challenge-metrics">
      <Metric label="挑战总数" value={list.data.total} />
      <Metric label="公开挑战" value={list.data.public} />
      <Metric label="私有挑战" value={list.data.total - list.data.public} />
      <Metric label="当前参与用户" value={list.data.people} />
      <Metric label="场数目标挑战" value={list.data.by_metric.sessions ?? 0} />
      <Metric label="容量目标挑战" value={list.data.by_metric.volume ?? 0} />
    </div> : null}
    <Card title="挑战列表" help="按公开或私有分类查看挑战。可按挑战名或创建者搜索，也可按时间、参与人数或达标情况排序，点击卡片查看成员。">
      <div className="challenge-filters">
        <div className="toolbar" aria-label="挑战分类">{(['all','public','invite'] as const).map(value =>
          <GlassButton key={value} type="button" aria-pressed={visibility === value}
            onClick={() => { filter(value); setPage(1); }}>{types[value]}</GlassButton>)}</div>
        <form className="challenge-keyword" role="search" onSubmit={event => {
          event.preventDefault();
          setQuery(keyword.trim());
          setPage(1);
        }}>
          <LiquidGlass as="span" className="liquid-search" shape="pill" opacity={.45} edgeWidth={9}>
            <input type="search" aria-label="搜索挑战" placeholder="挑战名、创建者" value={keyword}
              maxLength={80} onChange={event => setKeyword(event.currentTarget.value)} />
          </LiquidGlass>
          <GlassButton type="submit">搜索</GlassButton>
          <GlassButton type="button" className="secondary" disabled={!keyword && !query}
            onClick={() => { setKeyword(''); setQuery(''); setPage(1); }}>清除</GlassButton>
        </form>
        <GlassSelect value={sort} aria-label="挑战排序" onValueChange={value => {
          if (value in sortNames) { setSort(value as Sort); setPage(1); }
        }}>{Object.entries(sortNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</GlassSelect>
      </div>
      <div className="challenge-tiles" ref={grid} style={{ '--challenge-columns': columns } as CSSProperties}>
        {pageData?.items.map(item => <Tile key={item.id} challenge={item} today={today} onOpen={() => select(item)} />)}
      </div>
      {list.pending ? <p className="empty-state" role="status">正在加载挑战…</p> : null}
      {pageData && !pageData.items.length ? <p className="empty-state">{query ? '没有找到符合关键词的挑战' : '暂无挑战'}</p> : null}
      {pageData ? <PagePagination key={[visibility, columns, sort, query].join(':')}
        total={pageData.matches} page={pageData.page} pageCount={pageData.pages} onPage={setPage} /> : null}
    </Card>
    <ChallengeActivity session={session} />
    {selected ? <ChallengeMembers session={session} challenge={selected} onClose={() => select(undefined)} /> : null}
  </>;
}

function ChallengeActivity({ session }: { session: AdminSession }) {
  const [days, setDays] = useState('30');
  return <div className="challenge-activity">
    <GlassSelect aria-label="挑战参与时间范围" value={days} onValueChange={setDays}>
      <option value="7">近 7 天</option><option value="30">近 30 天</option><option value="90">近 90 天</option>
    </GlassSelect>
    <ActivityTrend area="challenge" session={session} start={chinaDate(1 - Number(days))} />
  </div>;
}
