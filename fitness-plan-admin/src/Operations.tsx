import { useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router';
import type { AdminSession } from './api';
import { Card, Chart, percent } from './charts';
import { EmailPreview } from './EmailPreview';
import { GlassSelect } from './GlassSelect';
import { GlassButton, LiquidGlass } from './LiquidGlass';
import { PagePagination } from './PagePagination';
import { RegistrationDate, validRegistrationDay } from './RegistrationDate';
import { chinaDate, useData } from './useData';

type Counts = Record<string, number>;
type Entry = {
  date: string; request_id: string; area: string; step: string; outcome: string; status: number;
  ms: number; solver_ms: number | null; version: string | null; account: string | null; user_id: string | null; app_account: boolean;
  detail: string | null; resource: string | null;
};
type Report = {
  items: Entry[]; total: number; page: number; versions: string[]; summary: Counts; challenge_people: number;
  daily: { date: string; counts: Counts }[];
};
const areaNames = { sync: '云同步', agent: 'AI 与目标助手', solver: '初次排程', replan: '训练重规划', share: '计划分享', challenge: '训练挑战' };
type Area = keyof typeof areaNames;
const outcomes: Record<string, string> = {
  success: '成功', feasible: '可行', pending: '已生成草案', accepted: '已接受', rejected: '用户拒绝', undone: '已撤销',
  no_change: '无须变动', infeasible: '约束无解', timeout: '超时', failed: '失败', conflict: '版本或条件冲突',
  rate_limited: '请求限流', denied: '会话或权限校验未通过', invalid: '条件无效', blocked: '无法生成草案',
  before_window: '尚未进入调整窗口', past_deadline: '目标期限已过', fixed_sessions: '已有场次需要保留',
  no_pending: '窗口内暂无待调整场次', multiple: '生成多套方案', single: '仅原预览', fallback: '回退至原预览',
};
const commonOutcomes = ['failed', 'rate_limited', 'denied', 'invalid'];
const businessOutcomes: Record<Area, string[]> = {
  sync: ['success', 'conflict'], agent: ['success'],
  solver: ['feasible', 'infeasible', 'timeout', 'multiple', 'single', 'fallback', 'accepted'],
  replan: ['pending', 'accepted', 'rejected', 'undone', 'no_change', 'infeasible', 'timeout', 'conflict',
    'blocked', 'before_window', 'past_deadline', 'fixed_sessions', 'no_pending', 'multiple', 'single', 'fallback'],
  share: ['success', 'conflict'], challenge: ['success', 'conflict'],
};
function supports(area: Area, outcome: string) {
  return outcome === 'all' || outcome === 'abnormal' || commonOutcomes.includes(outcome) || businessOutcomes[area].includes(outcome);
}
const steps: Record<string, string> = {
  write: '上传修改', read: '拉取修改', workspace: '工作区同步', assistant: 'AI 助教', interview: '目标对话',
  initial: '生成训练日历', preview: '预览', decision: '处理调整草案', compare: '比较方案', comparison_choice: '确认比较方案', create: '创建', copy: '复制计划',
  calendar_copy: '导入日历文件', join: '加入', leave: '退出', board: 'App 榜单回算', admin_board: '后台榜单回算',
};
const details: Record<string, string> = {
  default: '选择原预览', least_change: '选择改动更少', balanced: '选择训练更均衡', preferred: '选择更符合偏好',
  conflict: '需要核对版本或现有条件', idempotency_key_reused: '操作编号复用', session_replaced: '账号已在另一台设备登录',
  internal_error: '服务端异常', database_unavailable: '数据库不可用', challenge_rule_unsupported: '计分规则版本不支持',
  ai_configuration: 'AI 服务配置异常', ai_invalid_response: 'AI 返回格式有误', ai_provider: 'AI 服务异常',
  ai_rate_limited: 'AI 服务限流', ai_timeout: 'AI 请求超时', ai_network: 'AI 连接中断',
  invalid_request: '提交条件有误', rate_limited: '请求频率过高', forbidden: '操作权限不足',
};
const localTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

type DetailFilters = Record<string, string>;

function useDetailParams(initial?: DetailFilters) {
  const [urlParams, setUrlParams] = useSearchParams();
  const [localParams, setLocalParams] = useState(() => new URLSearchParams(initial));
  return {
    params: initial ? localParams : urlParams,
    setParams: (next: URLSearchParams) => {
      if (initial) setLocalParams(next);
      else setUrlParams(next, { preventScrollReset: true });
    },
  };
}

export function DetailsButton({ session, filters, children }: {
  session: AdminSession; filters: DetailFilters; children: ReactNode;
}) {
  const [initial, setInitial] = useState<DetailFilters>();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (initial && !dialog.current?.open) dialog.current?.showModal();
  }, [initial]);
  function close() {
    dialog.current?.close();
    setInitial(undefined);
  }
  return <>
    <GlassButton type="button" className="secondary detail-button" aria-haspopup="dialog"
      onClick={() => setInitial(filters)}>{children}</GlassButton>
    {initial ? createPortal(
      <dialog className="operation-dialog" ref={dialog} aria-label="统计明细" onClose={() => setInitial(undefined)} onCancel={event => { event.preventDefault(); close(); }}
        onClick={event => {
          event.stopPropagation();
          if (event.target === event.currentTarget) close();
        }}>
        <div className="operation-dialog-panel">
          <div className="operation-dialog-tools">
            <GlassButton type="button" className="secondary" autoFocus onClick={close}>关闭</GlassButton>
          </div>
          {initial.record ? <RecordDetails session={session} initial={initial} /> :
            <OperationDetails session={session} initial={initial} />}
        </div>
      </dialog>, document.body) : null}
  </>;
}

function DetailDates({ start, end, onChange }: {
  start: string; end: string; onChange: (values: DetailFilters) => void;
}) {
  return <div className="operations-date-range">
    <RegistrationDate name="from" label="开始日期" value={start} max={end} onChange={value => onChange({ start: value })} />
    <RegistrationDate name="to" label="结束日期" value={end} min={start} onChange={value => onChange({ end: value })} />
  </div>;
}

export function ActivityTrend({ session, area, start = chinaDate(-29), end = chinaDate() }: {
  session: AdminSession; area: 'share' | 'challenge'; start?: string; end?: string;
}) {
  const report = useData<Report>(session, '/admin/operations?' + new URLSearchParams({ area, start, end }));
  const rows = report.data?.daily ?? [];
  const [selectedDay, selectDay] = useState<string>();
  const selected = selectedDay && selectedDay >= start && selectedDay <= end ? selectedDay : undefined;
  const series = area === 'share'
    ? [['create', '创建链接'], ['preview', '链接预览'], ['copy', '成功复制'], ['calendar_copy', '云端导入日历']]
    : [['create', '创建挑战'], ['join', '加入挑战'], ['leave', '退出挑战']];
  return <Chart title={area === 'share' ? '计划分享使用' : '挑战参与趋势'}
    help={area === 'share' ? '按天查看创建分享链接、打开预览、成功复制计划和云端导入日历的次数。重复提交同一复制操作只计一次。'
      : '按天查看挑战创建、加入和退出次数。下方参与人数按创建或加入挑战的实际账号去重。'} labels={rows.map(row => row.date)}
    series={series.map(([key, label]) => ({ name: label, values: rows.map(row => row.counts[area + '.' + key + '.success'] ?? 0) }))}
    note={report.error ?? (area === 'challenge' ? '期间创建或加入挑战的账号 ' + (report.data?.challenge_people ?? '—') + ' 人'
      : '链接预览按请求计数，成功复制按实际创建的副本计数。')}
    controls={<DetailsButton session={session} filters={{ area, start, end }}>查看明细</DetailsButton>}
    onSelect={index => selectDay(rows[index]?.date)}
    footer={selected ? <DetailsButton session={session} filters={{ area, start: selected, end: selected }}>查看 {selected} 的记录</DetailsButton> : undefined} />;
}

const recordTitles = { active: '打开 App 的账号', goals: '目标创建明细', plans: '计划执行明细' };
type RecordKind = keyof typeof recordTitles;
const recordHelp: Record<RecordKind, string> = {
  active: '查看所选日期内打开过 App 的账号，每个账号只显示一次。日期取该账号在所选期间最后一次打开 App 的日期。',
  goals: '列出所选日期内创建的训练目标及其当前状态，点击脱敏邮箱可以进入用户详情。',
  plans: '按计划原定训练日期查看具体场次，可按完成、部分完成、跳过、待训练或逾期等状态筛选。',
};
const recordStatuses: Record<string, string> = {
  '': '全部状态', done: '已完成', partial: '部分完成', skipped: '已跳过', pending: '待训练',
  overdue: '到期未完成', future: '未来待训练', active: '进行中', paused: '已暂停', ended: '已结束', draft: '草稿', user: '已打开',
};
export function RecordDetails({ session, initial }: { session: AdminSession; initial?: DetailFilters }) {
  const { params, setParams } = useDetailParams(initial);
  const kind = params.get('record') as RecordKind;
  const created = Object.hasOwn(recordTitles, kind);
  const start = validRegistrationDay(params.get('start')) || chinaDate(-29);
  const end = validRegistrationDay(params.get('end')) || chinaDate();
  const status = params.get('record_status') ?? '';
  const page = params.get('record_page') || '1';
  const query = new URLSearchParams({ kind, start, end, status, page });
  const { data, error, pending } = useData<{items: {account: string; user_id: string; id: string; date: string; status: string}[];
    total: number; page: number}>(session, created ? '/admin/operations/records?' + query : null);
  if (!created) return null;
  function update(values: Record<string, string>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(values)) next.set(key, value);
    setParams(next);
  }
  return <Card title={recordTitles[kind]} help={recordHelp[kind]} className="operations-card operations-card--records">
    <div className="operations-filters">
      <DetailDates start={start} end={end} onChange={values => update({ ...values, record_page: '1' })} />
      {kind === 'plans' ? <GlassSelect aria-label="训练执行状态" value={status}
        onValueChange={value => update({ record_status: value, record_page: '1' })}>
        {['','done','partial','skipped','overdue','pending','future'].map(value =>
          <option key={value} value={value}>{recordStatuses[value]}</option>)}
      </GlassSelect> : null}
    </div>
    {error ? <p role="alert" className="error">{error}</p> : null}
    {pending ? <p role="status">正在读取统计明细…</p> : null}
    {data?.items.length ? <div className="table-scroll operations-table">
      <table><thead><tr><th>日期</th><th>账号</th><th>状态</th><th>记录编号</th></tr></thead><tbody>
      {data.items.map(row => <tr key={row.id}><td>{row.date}</td><td><EmailPreview session={session} userId={row.user_id} email={row.account} linkToUser /></td>
        <td>{recordStatuses[row.status] ?? row.status}</td><td><code>{row.id}</code></td></tr>)}
      </tbody></table>
    </div> : null}
    {data && !data.items.length ? <p className="empty-state">没有符合条件的明细</p> : null}
    {data ? <PagePagination page={data.page} total={data.total} onPage={record_page => update({ record_page: String(record_page) })} /> : null}
  </Card>;
}

export function OperationDetails({ session, initial }: { session: AdminSession; initial?: DetailFilters }) {
  const { params, setParams } = useDetailParams(initial);
  const [summaryUndo, setSummaryUndo] = useState<DetailFilters>();
  const requestedArea = params.get('area') ?? '';
  const area = Object.hasOwn(areaNames, requestedArea) ? requestedArea as Area : '';
  const step = params.get('step') ?? '';
  const version = params.get('version') ?? '';
  const requestedOutcome = params.get('outcome') ?? 'all';
  const outcome = requestedOutcome === 'abnormal' || (Object.hasOwn(outcomes, requestedOutcome) &&
    (!area || supports(area, requestedOutcome))) ? requestedOutcome : 'all';
  const [email, setEmail] = useState('');
  const headers = useMemo(() => email ? { 'X-Admin-Email-Filter': encodeURIComponent(email) } : undefined, [email]);
  const start = validRegistrationDay(params.get('start')) || chinaDate(-29);
  const end = validRegistrationDay(params.get('end')) || chinaDate();
  const requestId = params.get('request_id') ?? '';
  function update(values: Record<string, string>) {
    const next = new URLSearchParams(params);
    if (!('page' in values)) next.delete('page');
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value); else next.delete(key);
    }
    setParams(next);
  }
  function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setEmail(String(values.get('email') ?? '').trim());
    update({ request_id: String(values.get('request_id') ?? '').trim() });
  }
  const query = new URLSearchParams({ area, step, outcome: outcome === 'all' ? '' : outcome, version,
    start, end, request_id: requestId, page: params.get('page') || '1' });
  const { data, error, pending } = useData<Report>(session, '/admin/operations?' + query, 0, 0, false, headers);
  const summary = useData<Report>(session, area ? '/admin/operations?' +
    new URLSearchParams({ start, end, version }) : null, 0, 0, true, headers);
  const totals = (area ? summary.data : data)?.summary;
  const replans = Object.entries(totals ?? {}).reduce((sum, [key, value]) => key.startsWith('replan.preview.') ? sum + value : sum, 0);
  const replanFailures = ['infeasible', 'timeout', 'failed'].reduce((sum, state) => sum + (totals?.['replan.preview.' + state] ?? 0), 0);
  const challengesOk = (totals?.['challenge.create.success'] ?? 0) + (totals?.['challenge.join.success'] ?? 0);
  return <Card title="运行明细" help="查看同步、AI、排程、分享和挑战等服务端操作。可按日期、结果、版本、完整邮箱或请求编号查询。" className="operations-card operations-card--runtime">
    <div className="operations-filters operations-detail-filters">
      <GlassSelect aria-label="业务环节" value={area} onValueChange={value => update({ area: value, step: '' })}>
        <option value="">全部业务</option>{Object.entries(areaNames).filter(([value]) => supports(value as Area, outcome)).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </GlassSelect>
      <GlassSelect aria-label="运行结果" value={outcome} onValueChange={value => update({ outcome: value })}>
        <option value="all">全部结果</option><option value="abnormal">异常结果</option>
        {Object.entries(outcomes).filter(([value]) => !area || supports(area, value)).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </GlassSelect>
      <GlassSelect aria-label="运行记录 App 版本" value={version} onValueChange={value => update({ version: value })}>
        <option value="">全部版本</option><option value="unknown">未知版本</option>
        {(data?.versions ?? (version && version !== 'unknown' ? [version] : [])).map(value => <option key={value}>{value}</option>)}
      </GlassSelect>
      <DetailDates start={start} end={end} onChange={update} />
      <form className="toolbar operations-lookup" key={requestId + '|' + email} onSubmit={lookup}>
        <LiquidGlass as="span" className="liquid-search" shape="pill"><input name="email" aria-label="邮箱"
          type="email" placeholder="输入完整邮箱" defaultValue={email} maxLength={254} /></LiquidGlass>
        <LiquidGlass as="span" className="liquid-search" shape="pill"><input name="request_id" aria-label="请求编号"
          placeholder="输入请求编号" pattern="[a-f0-9]{32}" defaultValue={requestId} maxLength={32} /></LiquidGlass>
        <GlassButton type="submit">查询</GlassButton>
        {requestId || email ? <GlassButton type="button" className="secondary"
          onClick={() => { setEmail(''); update({ request_id: '' }); }}>清除</GlassButton> : null}
      </form>
    </div>
    {totals || summaryUndo ? <div className="operations-shortcuts">
      <div className="operations-shortcuts-heading">
        <span>快捷筛选</span>
        {summaryUndo ? <GlassButton type="button" className="secondary detail-button" onClick={() => {
          update(summaryUndo);
          setSummaryUndo(undefined);
        }}>撤销筛选</GlassButton> : null}
      </div>
      <nav className="operations-totals" aria-label="按业务查看运行记录">
      {[
        { label: '同步冲突', count: Object.entries(totals ?? {}).reduce((sum, [key, count]) =>
          key.startsWith('sync.') && key.endsWith('.conflict') ? sum + count : sum, 0),
          filters: { area: 'sync', outcome: 'conflict', step: '' } },
        { label: '重规划预览', count: replans, detail: '失败率 ' + percent(replanFailures, replans),
          filters: { area: 'replan', outcome: 'all', step: 'preview' } },
        { label: '成功复制计划', count: totals?.['share.copy.success'] ?? 0,
          filters: { area: 'share', outcome: 'success', step: 'copy' } },
        { label: '创建及加入挑战', count: challengesOk,
          filters: { area: 'challenge', outcome: 'success', step: 'create_join' } },
      ].map(({ label, count, detail, filters }) => {
        const selected = area === filters.area && outcome === filters.outcome && step === filters.step;
        return <GlassButton key={label} className="secondary operations-total" shape="rounded" radius={17}
          aria-pressed={selected} onClick={() => {
            if (!summaryUndo) setSummaryUndo({ area, outcome, step, request_id: requestId });
            update({ ...filters, request_id: '' });
          }}>
          <span>{label}</span><strong>{totals ? count : '—'}<small> 次</small></strong>
          {detail ? <small>{detail}</small> : null}
        </GlassButton>;
      })}
      </nav>
    </div> : null}
    {error ? <p role="alert" className="error">{error}</p> : null}
    {pending ? <p role="status">正在读取运行记录…</p> : null}
    {data && !data.items.length ? <p className="empty-state">没有符合条件的运行记录</p> : null}
    {data?.items.length ? <div className="table-scroll operations-table">
      <table><thead><tr><th>时间</th><th>环节</th><th>结果</th><th>App 版本</th><th>耗时</th><th>账号</th><th>请求编号</th></tr></thead>
        <tbody>{data.items.map(row => <tr key={row.request_id}>
          <td>{localTime.format(new Date(row.date))}</td>
          <td>{areaNames[row.area as Area]}<small>{steps[row.step]}</small></td>
          <td>{outcomes[row.outcome] ?? row.outcome}{row.detail && details[row.detail] ? <small>{details[row.detail]}</small> : null}</td>
          <td>{row.version || '—'}</td><td>{row.ms} ms{row.solver_ms == null ? null : <small>求解 {row.solver_ms} ms</small>}</td>
          <td>{row.user_id && row.account ? <EmailPreview session={session} userId={row.user_id} email={row.account} scope="operations" linkToUser={row.app_account} /> : row.account || '—'}</td>
          <td><code>{row.request_id}</code>{row.resource ? <small>记录 {row.resource}</small> : null}</td>
        </tr>)}</tbody></table>
    </div> : null}
    {data ? <PagePagination key={data.page} total={data.total} page={data.page} onPage={page => update({ page: String(page) })} /> : null}
  </Card>;
}
