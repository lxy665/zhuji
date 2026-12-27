import { GlassSelect } from './GlassSelect';
import { DeepSeekCard } from './DeepSeekCard';
import { cardMaterial } from './liquid-card';
import { GlassButton, LiquidGlass } from './LiquidGlass';
import { useState } from 'react';
import { Link } from 'react-router';
import type { AdminSession } from './api';
import { Card, Chart, DeltaValue, Funnel, Metric, percent, ReportExport } from './charts';
import { chinaDate, csv, download, useData } from './useData';
import { RefreshButton } from './PageRefresh';
import { GlassRange } from './GlassRange';
import { MuscleMap } from './MuscleMap';
import { FocusModules } from './FocusModules';
import { CardTitle } from './CardHelp';
import { ActivityTrend, DetailsButton } from './Operations';

type Day = {
  date: string; new: number; total: number; previous_new: number; training: number; training_users: number;
  plan_done: number; plan_partial: number; plan_skipped: number; plan_pending: number; plan_overdue: number; plan_future: number;
  app_open: number; effective: number; duration_median: number | null; version_counts: Record<string, number>;
};
type Movement = { name: string; part: string; users: number; sessions: number; groups: number; planned: number; records: number; dates: Record<string, number> };
type Count = Record<string, number>;
const comparisonChoices = [['default', '原预览'], ['least_change', '改动更少'],
  ['balanced', '训练更均衡'], ['preferred', '更符合偏好']] as const;
type ComparisonReport = { items: {
  area: 'solver' | 'replan'; requests: number; multiple: number; fallback: number; failures: number;
  median_ms: number | null; choices: Record<string, number>;
}[] };
const comparisonArea = { solver: '首次排程', replan: '重规划' };

type Insight = {
  summary: { users: number; new_users: number; first_training: number; training_users: number; training_count: number; new_delta: number; training_before: number };
  training_weeks: { date:string; training:number;training_users:number }[]; previous_plans: number[][];
  planning:{ goals:number[]; solver:Count;solver_latency:number[];adjustments:Record<string,Count> };
  days: Day[]; funnel: number[]; first_delay: number[]; retention: { value: number; total: number; weeks: { week: string; cells: { value: number; total: number }[] }[] };
  frequencies: Record<'all' | 'new' | 'existing', number[]>; returned: Count; product_active: number; effective_active: number;
  dau: number; wau: number; mau: number; feature_usage: Record<string, number[]>; path: number[];
  versions: { labels: string[]; latest: string | null; latest_users: number; total: number };
  weekday: number[]; intervals: number[]; duration: { median: number | null; samples: number; distribution: number[] };
  data_quality: { training_events: number; actual_dates: number; durations: number; actions: number };
  movement: Movement[]; muscles: Count; training_volume: { groups: number; reps: number; seconds: number };
  ai: { requests: number; users: number; success: number; errors: Count; daily: {date: string; requests: number; latency_ms: number | null}[];
    latency_p95_ms: number | null; categories: Record<string, Count>; funnel: number[]; ignored: number; pending: number; outcomes: (Count & { date: string })[];
    models: string[]; comparison: Count };
  sync: Count; sync_daily: (Count & {date: string})[];
};
const features: Record<string, string[]> = {
  calendar: ['日历打开'], plans: ['计划页面打开', '创建计划'], workouts: ['训练页打开', '保存训练'],
  ai: ['AI 页打开', '请求建议', '采纳建议'], library: ['动作库打开', '编辑动作库'], report: ['查看报告'],
};
const typeNames: Record<string, string> = { auto: '自动', manual: '手动', movement: '动作调整', reschedule: '改期', volume: '调整组数', weight: '调整重量', other: '其他' };
const errors: Record<string, string> = { configuration: '服务配置', timeout: '超时', network: '网络', invalid_response: '返回格式', provider: '上游服务', rate_limited: '请求限流' };
const bucketLinks = ['0', '1', '2-3', '4+'];
const metricsForPlans = [['已完成', 'plan_done'], ['部分完成', 'plan_partial'], ['跳过', 'plan_skipped'], ['到期未完成', 'plan_overdue']] as const;

function rowsOf(value: unknown, path: string, rows: (string | number | null)[][]) {
  if (value === null || typeof value === 'string' || typeof value === 'number') { rows.push([path, value]); return; }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) rowsOf(child, path ? path + ' / ' + key : key, rows);
  }
}

export function Insights({ session, mode }: { session: AdminSession; mode: 'overview' | 'training' | 'ai' }) {
  const [range, setRange] = useState(30);
  const [start, setStart] = useState(chinaDate(-29));
  const [end, setEnd] = useState(chinaDate());
  const [growth, setGrowth] = useState<'new'|'total'>('new');
  const [windows, setWindows] = useState(7);
  const [version, setVersion] = useState('');
  const [model, setModel] = useState('');
  const [suggestionType, setSuggestionType] = useState('');
  const [frequency, setFrequency] = useState<'all'|'new'|'existing'>('all');
  const [training, setTraining] = useState<'training'|'training_users'>('training');
  const [groupBy, setGroupBy] = useState<'daily'|'weekly'>('daily');
  const [countMode, setCountMode] = useState<'count'|'share'>('count');
  const [heatBy, setHeatBy] = useState<'training'|'training_users'>('training_users');
  const [sortMoves, setSortMoves] = useState<'users'|'sessions'>('users');
  const [movement, setMovement] = useState('');
  const [tasks, setTasks] = useState('');
  const [muscle, setMuscle] = useState('');
  const [detail, setDetail] = useState<'funnel'|'retention'|null>(null);
  const [selectedDay, setSelectedDay] = useState('');
  const [resultText, setResultText] = useState('');
  const parameters = new URLSearchParams({ start, end, version, model, window: String(windows), suggestion_type: suggestionType, tasks });
  const { data, error, pending, stale } = useData<Insight>(session, '/admin/insights?' + parameters, 0, 0, true);
  const comparison = useData<ComparisonReport>(session, mode === 'ai' ? '/admin/operations/plan-comparisons?' +
    new URLSearchParams({ start, end, version }) : null);
  const comparisons = comparison.data?.items ?? [];
  const { data: online } = useData<{ online: number }>(session, mode === 'overview' ? '/admin/online' : null, 0, 8000);
  const title = { overview: '概览', training: '训练分析', ai: 'AI 效果' }[mode];

  function pickRange(days: number) {
    setRange(days); setEnd(chinaDate()); setStart(chinaDate(1 - days));
  }
  async function exportModule(onlyChart: boolean) {
    if (!data || stale) return;
    const output: (string | number | null)[][] = [['起始日期', start], ['结束日期', end], ['指标', '数值']];
    const section = onlyChart ? (mode === 'ai' ? data.ai.daily : data.days) : mode === 'overview' ?
      { summary: data.summary, days: data.days, funnel: data.funnel, retention: data.retention, active: data.feature_usage, versions: data.versions }
      : mode === 'training' ? { days: data.days, movements: data.movement, duration: data.duration, metrics: data.training_volume, intervals: data.intervals }
      : data.ai;
    try {
      await session.post('/admin/settings/export', {});
      rowsOf(section, '', output);
      download(csv(output), '铸己-' + title + '-' + end + '.csv', 'text/csv;charset=utf-8');
      setResultText('已导出');
    } catch { setResultText('导出失败，请重试'); }
  }
  const days = data?.days ?? [];
  const labels = days.map(day => day.date);
  const rank = [...(data?.movement ?? [])].sort((a,b) => b[sortMoves] - a[sortMoves]).slice(0,8);
  const pickedMove = data?.movement.find(row => row.name === movement);
  const trend = groupBy === 'daily' ? labels : (data?.training_weeks ?? []).map(week => week.date);
  const trendValues = groupBy === 'daily' ? days.map(day => day[training]) :
    (data?.training_weeks ?? []).map(week => week[training]);
  const solver = data?.planning.solver ?? {};
  const solverTotal = Object.values(solver).reduce((sum, value) => sum + value, 0);
  const triggers = data?.planning.adjustments ?? {};
  const adjustments = Object.entries(triggers);
  const triggerNames: Record<string,string> = {recent_training:'训练完成',scheduled_review:'定期回顾',manual_adjustment:'用户主动请求',missed:'漏训',partial:'部分完成',fatigue:'训练疲劳',availability:'时间变化',deadline:'期限变化',other:'其他'};
  const solverNames: Record<string,string> = {solver_feasible:'已获可行解',solver_infeasible:'确认无解',solver_timeout:'超时未找到',solver_error:'系统错误'};

  const heading = <header className="product-heading"><div><h1>{title}</h1>
      <p>{mode === 'overview' ? '看用户从注册到首次训练，以及之后有没有回来。' : mode === 'training' ? '从实际执行看训练参与、训练量和动作分布。' : '查看 AI 请求、建议采纳和后续训练执行。'}</p>
    </div><div className="toolbar summary-actions no-print">
      <GlassRange range={range} start={start} end={end} onPreset={pickRange} onCustom={(first, last) => {
        setRange(0); setStart(first); setEnd(last);
      }} />
      <LiquidGlass as="button" shape="pill" edgeWidth={9} className="secondary" onClick={() => void exportModule(true)} disabled={!data || stale}>趋势 CSV</LiquidGlass>
      <LiquidGlass as="button" shape="pill" edgeWidth={9} className="secondary" onClick={() => void exportModule(false)} disabled={!data || stale}>模块 CSV</LiquidGlass>
      <LiquidGlass as="button" shape="pill" edgeWidth={9} className="secondary" onClick={() => window.print()} disabled={!data || stale}>打印版</LiquidGlass>
      {resultText ? <small role="status">{resultText}</small> : null}
    </div></header>;

  return <ReportExport.Provider value={stale ? null : () => session.post('/admin/settings/export', {})}>
    <FocusModules heading={heading}>
    <p className="print-only">{start} 至 {end}</p>
    {error ? <p role="alert" className="error">{error}</p> : null}
    <p className="stats-updating" role="status">{pending ? (data ? '正在更新时间范围' : '正在加载统计') : ''}</p>
    {data && mode === 'overview' ? <>
      <div className="metric-grid">
        <Metric label="App 用户总数" value={data.summary.users} />
        <Metric label="期间新增用户" value={data.summary.new_users} detail={<>较上一等长区间 <DeltaValue value={data.summary.new_delta} /></>} />
        <Metric label="首次实际训练用户" value={data.summary.first_training} detail="所选时段内首次记录训练" />
        <Metric label="实时在线人数" value={online?.online ?? '—'} />
      </div>
      <div className="chart-grid overview-lead">
        <Chart title="注册增长" help="按天显示新注册的 App 账号，并与上一段等长时间对比。切换到累计用户后，可查看截至每一天的注册账号总数。" controls={<div className="segments">
          <GlassButton aria-pressed={growth === 'new'} onClick={() => setGrowth('new')}>新增用户</GlassButton>
          <GlassButton aria-pressed={growth === 'total'} onClick={() => setGrowth('total')}>累计用户</GlassButton>
        </div>} labels={labels} series={growth === 'new' ? [
          { name: '新增', values: days.map(day => day.new) }, {name: '上一周期', values: days.map(day => day.previous_new), color: '#94a9c9'}
        ] : [{name: '累计用户', values: days.map(day => day.total)}]}
          footer={<Link to={'/users?' + new URLSearchParams({ start, end })}>查看期间注册用户</Link>} />
        <Funnel title="首次训练转化" help="跟踪所选日期注册且已满 7 天的账号。依次看注册后 7 天内首次同步计划，以及同步后同一观察期内完成首次实际训练的人数。" labels={['注册', '首次同步计划', '首次实际训练']} values={data.funnel}
           onSelect={() => setDetail('funnel')} />
      </div>
      <div className="metric-grid">
        <Metric label="训练用户" value={data.summary.training_users} /><Metric label="实际训练场次" value={data.summary.training_count} />
        <Metric label="期间打开 App" value={data.product_active} detail={<>{'日活 ' + data.dau + ' · 周活 ' + data.wau + ' · 月活 ' + data.mau} <DetailsButton session={session} filters={{ record: 'active', start, end }}>明细</DetailsButton></>} />
        <Metric label="首次训练后 7 天内再练" value={percent(data.retention.value,data.retention.total)} />
      </div>
      <div className="chart-grid">
        <Chart title="训练频率分布" help="按所选日期内的实际训练场次给账号分组。0 次表示这段时间没有实际训练记录，切换上方选项可只查看新注册或已有账号。" className="overview-frequency" controls={<div className="segments">
          {([['all','全体'],['new','新注册'],['existing','已有账号']] as const).map(([key,label]) =>
            <GlassButton key={key} aria-pressed={frequency === key} onClick={() => setFrequency(key)}>{label}</GlassButton>)}
        </div>} labels={['0 次','1 次','2–3 次','4 次及以上']} series={[{name:'人数',values:data.frequencies[frequency]}]} mode="bar"
          footer={<div className="inline-links">{bucketLinks.map((bucket,index) => <LiquidGlass as={Link} shape="pill" className="glass-action-link" opacity={.32} edgeWidth={7} shadow={.25} key={bucket} to={
            '/users?' + new URLSearchParams({frequency:bucket,training_start:start,training_end:end,
              ...(frequency === 'new' ? { start,end } : frequency === 'existing' ? { end: new Date(new Date(start).getTime() - 86_400_000).toISOString().slice(0,10) } : {})})
          }>{['0 次','1 次','2–3 次','4 次以上'][index]}</LiquidGlass>)}</div>} />
        <Card title="按首次训练周看留存" help="把首次实际训练发生在同一周的用户分为一组。每格显示该组在首练后第几周再次训练的比例，按已完整经过该周的用户计算。" className="overview-retention" expandable={data.retention.weeks.length > 0} action={<GlassButton className="link-button" onClick={() => setDetail('retention')}>四周热力图</GlassButton>}>
          <HeatRetention data={data.retention} />
        </Card>
        <ActivityTrend session={session} area="share" start={start} end={end} />
        <Chart title="产品活跃" help="每天按账号去重。打开 App 记录启动人数，有有效操作统计执行了保存训练、创建计划或使用助教等操作的账号数。" labels={labels} series={[{name:'打开 App',values:days.map(day=>day.app_open)},{name:'有有效操作',values:days.map(day=>day.effective)}]} />
        <Chart title="功能使用" help="按功能展示曾打开、操作或完成对应步骤的人数。每项按账号去重，空缺表示该功能没有对应步骤。" labels={Object.keys(features).map(key => features[key][0].replace('打开',''))} mode="bar"
          series={['打开','操作','完成'].map((name,index) => ({name,values:Object.keys(features).map(key => data.feature_usage[key]?.[index] ?? null)}))}
           />
        <Funnel title="日历到训练保存" help="按事件顺序查看有多少账号打开 App、打开日历、打开训练并保存训练。每一级表示已经走到该步骤的账号数。" labels={['打开 App','打开日历','打开训练','保存训练']} values={data.path}  />
        <Chart title="版本活跃分布" help="按日期和 App 版本统计有活动记录的账号。同一账号当天使用多个版本时，可分别计入相应版本。" labels={labels} mode="stack"
          series={data.versions.labels.map(version => ({name:version,values:days.map(day=>day.version_counts[version] ?? 0)}))}
          note={'最新采集版本 ' + (data.versions.latest ?? '—') + '，期间覆盖率 ' + percent(data.versions.latest_users,data.versions.total)} />
        <Chart title="训练回流趋势" help="相邻两次实际训练相隔至少 30 天时，较晚那次训练计作一次回流。同一账号在所选期间可以多次回流。" labels={labels} series={[{name:'回流人次',values:labels.map(day=>data.returned[day] ?? 0)}]}
          note="上次训练至少间隔 30 天。" footer={<div className="inline-links"><LiquidGlass as={Link} shape="pill" className="glass-action-link" opacity={.32} edgeWidth={7} shadow={.25} to={'/users?' + new URLSearchParams({group:'returned',training_start:start,training_end:end})}>查看回流用户</LiquidGlass></div>} />
      </div>
    </> : null}
    {data && mode === 'training' ? <>
      <div className="metric-grid"><Metric label="实际训练场次" value={data.summary.training_count} detail={<>较上一周期 <DeltaValue value={data.summary.training_count-data.summary.training_before} /></>} />
        <Metric label="有训练的用户" value={data.summary.training_users}/><Metric label="单次时长中位数" value={data.duration.median === null ? '—' : Math.round(data.duration.median/60)+' 分钟'}/>
        <Metric label="实际组数" value={data.training_volume.groups}/></div>
      <dl className="insight-facts" aria-label="训练量补充" data-search-key="训练量补充">
        <div><dt>实际次数</dt><dd>{data.training_volume.reps}</dd></div>
        <div><dt>计时动作时长</dt><dd>{Math.round(data.training_volume.seconds/60)} 分钟</dd></div>
      </dl>
      <div className="chart-grid">
        <Chart title="实际训练趋势" help="按实际完成时间统计已完成和部分完成的训练。可按天或周查看场次，也可查看有训练记录的去重人数。" controls={<div className="toolbar chart-switch"><div className="segments">
          <GlassButton aria-pressed={training === 'training'} onClick={() => setTraining('training')}>训练场次</GlassButton>
          <GlassButton aria-pressed={training === 'training_users'} onClick={() => setTraining('training_users')}>训练人数</GlassButton>
        </div><GlassSelect aria-label="训练统计粒度" value={groupBy} onValueChange={value=>setGroupBy(value as typeof groupBy)}><option value="daily">按日</option><option value="weekly">按周</option></GlassSelect></div>}
          labels={trend} mode="bar" series={[{name:training === 'training' ? '场次' : '人数',values:trendValues}]} />
        <Chart title="计划执行情况" help="按原定训练日期查看已完成、部分完成、跳过和到期未完成的场次。占比以这四类场次之和为分母。" controls={<div className="toolbar">
          <DetailsButton session={session} filters={{ record: 'plans', start, end }}>查看计划执行明细</DetailsButton>
          <div className="segments">
            <GlassButton aria-pressed={countMode === 'count'} onClick={() => setCountMode('count')}>数量</GlassButton>
            <GlassButton aria-pressed={countMode === 'share'} onClick={() => setCountMode('share')}>占比</GlassButton>
          </div>
        </div>} labels={labels} mode="stack" unit={countMode === 'share' ? 'percent' : 'sessions'} segmentTooltip series={metricsForPlans.map(([name,key])=>({name,values:days.map(day=>{
          const sum=metricsForPlans.reduce((value,[,metric])=>value+day[metric],0);
          return countMode === 'count' ? day[key] : sum ? 100*day[key]/sum : null;
        })}))}

        footer={<div className="chart-footer"><p className="chart-note">上一等长周期：完成 {data.previous_plans.reduce((sum,row)=>sum+row[0],0)} 项 · 部分完成 {data.previous_plans.reduce((sum,row)=>sum+row[1],0)} 项 · 跳过 {data.previous_plans.reduce((sum,row)=>sum+row[2],0)} 项</p><p className="chart-note">此范围内未来待训练 {days.reduce((sum,row)=>sum+row.plan_future,0)} 项。</p>
        </div>} />
        <Card title="训练日历" help="用颜色深浅表示每天的实际训练人数或场次，颜色越深表示值越高。点击日期可查看具体数值。" expandable={days.length > 1} action={<GlassSelect aria-label="热力图指标" value={heatBy} onValueChange={value=>setHeatBy(value as typeof heatBy)}><option value="training_users">实际人数</option><option value="training">训练场次</option></GlassSelect>}>
          <div className="calendar-heat">{days.map(day=><GlassButton key={day.date} shape="rounded" radius={8} edgeWidth={5} tint="#3879EF"
            opacity={day[heatBy] ? .15+.65*day[heatBy]/Math.max(1,...days.map(item=>item[heatBy])) : .08}
            aria-pressed={day.date === selectedDay} onClick={()=>setSelectedDay(day.date)} title={day.date+' · '+day[heatBy]}>
            {day.date.slice(8)}
          </GlassButton>)}</div><p className="chart-note">{selectedDay ? selectedDay+' · '+days.find(day=>day.date===selectedDay)?.[heatBy] : '点击日期可查看具体值'}</p>
        </Card>
        <Chart title="实际训练用时分布" help="把填写了实际用时的训练按时长分组。每根柱子表示落在该时长区间的训练记录数。" labels={['30 分钟以内','30–60 分钟','60 分钟以上']} mode="bar" series={[{name:'记录数',values:data.duration.distribution}]}
          note={data.duration.samples + ' 条训练记录填写了时长。'}/>
        <Chart title="一周训练节奏" help="将所选时段按周一到周日分组，显示每种星期的平均训练人数。每天先按账号去重，再对同一星期取平均。" labels={['一','二','三','四','五','六','日']} mode="bar" series={[{name:'平均训练人数',values:data.weekday}]} />
        <Chart title="实际训练日期间隔" help="对每个用户的实际训练日期去重，再统计相邻两个训练日之间相隔多少天。同一天练多场只算一个训练日。" labels={['间隔 1 天','间隔 2–3 天','间隔 4–7 天','超过 7 天']} mode="bar" series={[{name:'间隔数',values:data.intervals}]}
           />
        <Card expandable title="热门动作" help="按做过该动作的人数或包含该动作的实际训练场次排序。点击动作名称可查看它随时间的使用趋势。" action={<GlassSelect aria-label="排序动作" value={sortMoves} onValueChange={value=>setSortMoves(value as typeof sortMoves)}><option value="users">做过的人数</option><option value="sessions">实际场次</option></GlassSelect>}>
          <div className="action-ranking">{rank.map(item=><GlassButton key={item.name} shape="rounded" radius={10} opacity={.33} onClick={()=>setMovement(item.name)}><span>{item.name}</span><i style={{width:percent(item[sortMoves],rank[0][sortMoves])}}/><b>{item[sortMoves]}</b></GlassButton>)}</div>
          {!rank.length ? <p className="empty-state">所选范围暂无动作记录</p> : null}</Card>
        {pickedMove ? <Chart title={pickedMove.name+' · 实际使用趋势'} help="每天记录了多少次这个动作。下方汇总所选期间的计划组数、实做组数和刷新个人纪录的人数。" searchKey="计划组数与实际组数" labels={labels} series={[{name:'场次',values:labels.map(date=>pickedMove.dates[date] ?? 0)}]}
          note={'计划 '+pickedMove.planned+' 组，记录实际 '+pickedMove.groups+' 组；有 '+pickedMove.records+' 人刷新了个人纪录。'}/> :
          <Chart title="计划组数与实际组数" help="对有实际动作记录的训练，比较计划中写的组数和用户记录的实做组数。点击动作可切换到它的使用趋势。" labels={rank.map(item=>item.name)} mode="bar" series={[{name:'计划',values:rank.map(item=>item.planned)},{name:'实际',values:rank.map(item=>item.groups)}]}
            onSelect={index=>setMovement(rank[index]?.name ?? '')}  />}
        <Card expandable title="肌群训练量" help="按动作归属的主要肌群汇总实际完成的组数。点击人体图或部位名称可查看该部位的组数和常见动作。">
          <div className="anatomy"><MuscleMap values={data.muscles} selected={muscle} onSelect={setMuscle} /><div>{Object.entries(data.muscles).map(([part,value])=><GlassButton key={part} className="body-stat" aria-pressed={part===muscle} onClick={()=>setMuscle(part)}>{part}<strong>{value} 组</strong></GlassButton>)}
              {muscle ? <p className="chart-note">{muscle} · {data.muscles[muscle] ?? 0} 组{data.movement.filter(item=>item.part===muscle).slice(0,3).map(item=>' · '+item.name)}</p> : <p className="chart-note">点选部位查看组数</p>}</div></div>
        </Card>
        <Chart title="个人纪录达成人数" help="按动作统计所选时期内刷新自身历史最佳负重、次数或计时时长的用户人数。同一用户在同一动作中只算一次。" labels={rank.map(item=>item.name)} mode="bar" series={[{name:'达成人数',values:rank.map(item=>item.records)}]}
           />
      </div>
    </> : null}
    {mode === 'ai' ? <DeepSeekCard session={session} /> : null}
    {data && mode === 'ai' ? <>
      <LiquidGlass {...cardMaterial} className="controls product-card">
        <label>App 版本<GlassSelect value={version} onValueChange={value=>setVersion(value)}><option value="">全部</option>
        {data.versions.labels.map(ver=><option key={ver}>{ver}</option>)}</GlassSelect></label><label>模型<GlassSelect value={model} onValueChange={value=>setModel(value)}><option value="">全部</option>
        {data.ai.models.map(value=><option key={value}>{value}</option>)}</GlassSelect></label></LiquidGlass>
      <div className="metric-grid"><Metric label="AI 使用人数" value={data.ai.users}/><Metric label="请求次数" value={data.ai.requests}/>
        <Metric label="请求成功率" value={percent(data.ai.success,data.ai.requests)}/>
        <Metric label="已处理建议采纳率" value={percent(data.ai.funnel[1],data.ai.funnel[1]+data.ai.ignored)} detail={'待处理 '+data.ai.pending+' 条'}/></div>
      <div className="chart-grid ai-chart-grid">
        <Funnel title="建议执行转化" help="跟踪 AI 建议从生成、采纳、写入训练计划到记录实际训练的过程。每一步显示到达该步骤的建议条数。" values={data.ai.funnel} labels={['建议生成','用户采纳','修改计划','记录实际训练']} />
        <Chart title="每日 AI 使用" help="按日期统计 AI 请求次数。一次用户操作可能触发多次请求，可用页面上的版本和模型筛选范围。" labels={labels} series={[{name:'请求',values:data.ai.daily.map(item=>item.requests)}]} />
        <Chart title="建议处理趋势" help="按发生日期统计建议生成、采纳和忽略的条数。同一条建议先生成再采纳，会分别计入对应日期和类别。" labels={labels} mode="stack" series={([['已采纳','ai_accepted'],['已忽略','ai_ignored'],['已生成','ai_suggested']] as const).map(([name,key])=>({name,values:data.ai.outcomes.map(item=>Number(item[key] ?? 0))}))} />
        <Chart title="建议类型与采纳" help="按动作调整、改期、组数、重量等类型，比较各类建议的生成、采纳和忽略条数。" labels={Object.keys(data.ai.categories).map(key=>typeNames[key] ?? key)} mode="bar"
          series={['generated','accepted','ignored'].map((key,index)=>({name:['生成','采纳','忽略'][index],values:Object.values(data.ai.categories).map(row=>row[key] ?? 0)}))}
          />
        <Chart title="请求耗时" help="折线显示各天请求耗时的中位数。P95 表示所选期间约 95% 的请求在这个时长内返回，单位为毫秒。" labels={labels} series={[{name:'中位数 · 毫秒',values:data.ai.daily.map(item=>item.latency_ms)}]}
          note={'P95：'+(data.ai.latency_p95_ms ?? '—')+' 毫秒'} />
        <Chart expandable title="失败原因" help="按失败类别统计 AI 请求次数，例如网络、超时或返回格式异常。下方链接可查看对应请求记录。" labels={Object.keys(data.ai.errors).map(key=>errors[key] ?? key)} mode="bar"
          series={[{name:'请求数',values:Object.values(data.ai.errors)}]}
          footer={<DetailsButton session={session} filters={{ area: 'agent', start, end, version, outcome: 'abnormal' }}>查看失败记录</DetailsButton>} />
        <div className="insight-summary-pair">
        <section className="insight-summary" data-search-key="采纳前后对比">
          <header><CardTitle label="采纳前后对比" help="以采纳建议的日期为分界，比较前后相同天数内的实际训练场次与计划完成率。完成率为已完成计划占该时段全部计划的比例。">采纳前后对比</CardTitle><div className="toolbar">
            <GlassSelect aria-label="前后对比时间" value={windows} onValueChange={value=>setWindows(Number(value))}>
              {[7,14,30].map(value=><option key={value} value={value}>前后各 {value} 天</option>)}</GlassSelect>
            <GlassSelect aria-label="建议类型" value={suggestionType} onValueChange={value=>setSuggestionType(value)}><option value="">全部类型</option>
              {Object.keys(data.ai.categories).map(key=><option key={key} value={key}>{typeNames[key] ?? key}</option>)}</GlassSelect>
          </div></header>
          <dl className="insight-facts">
            <div><dt>实际场次</dt><dd>{data.ai.comparison.before ?? '—'} → {data.ai.comparison.after ?? '—'}</dd>
              <dd className="insight-delta"><DeltaValue value={data.ai.comparison.after - data.ai.comparison.before} /></dd></div>
            <div><dt>计划完成率</dt><dd>{percent(data.ai.comparison.complete_before,data.ai.comparison.plans_before)} → {percent(data.ai.comparison.complete_after,data.ai.comparison.plans_after)}</dd>
              <dd className="insight-delta"><DeltaValue value={100 * (data.ai.comparison.complete_after / data.ai.comparison.plans_after - data.ai.comparison.complete_before / data.ai.comparison.plans_before)} unit="百分点" /></dd></div>
          </dl>
        </section>
        <section className="insight-summary" data-search-key="排程表现">
          <header><CardTitle label="排程表现" help="按任务规模查看初次排程和重规划的求解结果。可行率等于找到可用方案的次数除以全部求解次数。">排程表现</CardTitle><GlassSelect aria-label="任务数量分组" value={tasks} onValueChange={value=>setTasks(value)}>
            <option value="">全部任务规模</option><option value="small">少量任务</option><option value="medium">中等规模</option><option value="large">大量任务</option>
          </GlassSelect></header>
          {solverTotal ? <dl className="insight-facts">{Object.entries(solverNames).map(([key,label])=>
            <div key={key}><dt>{label}</dt><dd>{solver[key]??0}</dd></div>)}
            <div><dt>可行率</dt><dd>{percent(solver.solver_feasible??0,solverTotal)}</dd></div>
          </dl> : <p className="chart-note">所选范围暂无排程记录</p>}
        </section>
        </div>
        <Funnel title="目标推进" help="选定日期内创建的目标构成同一批次。依次统计建立目标、关联已确认日历、完成首个阶段和完成整项目标的数量。" labels={['建立目标','确认计划','完成首个阶段','完成目标']} values={data.planning.goals}
          action={<DetailsButton session={session} filters={{ record: 'goals', start, end }}>查看目标创建明细</DetailsButton>} />
        <Chart title="排程耗时分布" controls={<div className="toolbar">
          <DetailsButton session={session} filters={{ area: 'solver', start, end, version }}>初次排程明细</DetailsButton>
          <DetailsButton session={session} filters={{ area: 'replan', start, end, version }}>重规划明细</DetailsButton>
        </div>} help="将初次排程和重规划的实际求解时间分段。每根柱子表示该耗时区间的求解次数。" mode="bar" labels={['小于 0.5 秒','0.5–1 秒','1–2 秒','2 秒以上']}
          series={solverTotal?[{name:'运行次数',values:[0,1,2,3].map(index=>data.planning.solver_latency.filter(value=>
            (value<500?0:value<1000?1:value<2000?2:3)===index).length)}]:[]}/>
        <Chart title="方案比较运行" mode="bar" expandable
          help="按选定日期和 App 版本统计首次排程及重规划的方案比较请求。多方案率的分母是比较请求总数，耗时中位数取成功返回的请求。回退是服务端搜索结束时仅保留原预览。"
          labels={['比较请求', '生成多套', '服务端回退', '请求失败']}
          series={comparisons.map(row => ({ name: comparisonArea[row.area], values: [row.requests, row.multiple, row.fallback, row.failures] }))}
          note={comparison.error ?? (comparison.pending ? '正在加载方案比较' : undefined)}
          footer={comparisons.length ? <dl className="insight-facts">
            {comparisons.map(row => <div key={row.area}><dt>{comparisonArea[row.area]} · 多方案率</dt>
              <dd>{percent(row.multiple, row.requests)}</dd><dd className="chart-note">
                耗时中位数 {row.median_ms === null ? '—' : row.median_ms + ' 毫秒'}
              </dd></div>)}
          </dl> : undefined} />
        <Chart title="方案最终选择" mode="bar" expandable
          help="只统计比较后成功确认并实际写入的方案。查看、切换候选和重试同一次确认均不会增加次数。游客本机操作不上报。"
          labels={comparisonChoices.map(([, label]) => label)}
          series={comparisons.map(row => ({ name: comparisonArea[row.area], values: comparisonChoices.map(([key]) => row.choices[key] ?? 0) }))} />
        <Chart title="调整触发原因" help="按发起原因统计调整次数、生成草案次数和采纳次数，例如疲劳、漏训、时间变化或用户主动调整。" mode="bar" labels={adjustments.map(([key]) => triggerNames[key] ?? key)}
          series={['started','generated','accepted'].map((key,index)=>({name:['发起','生成成功','采纳'][index],values:adjustments.map(([, item]) => item[key] ?? 0)}))} />
        <Chart title="调整转化率" help="按调整原因比较草案生成率和采纳率。两者都以该原因的发起次数为分母。"
          mode="bar" unit="percent" segmentTooltip labels={adjustments.map(([key]) => triggerNames[key] ?? key)}
          series={[{ name: '草案生成率', values: adjustments.map(([, item]) => item.started ? 100 * (item.generated ?? 0) / item.started : null) },
            { name: '发起后采纳率', values: adjustments.map(([, item]) => item.started ? 100 * (item.accepted ?? 0) / item.started : null) }]} />
      </div>
    </> : null}
    </FocusModules>
    {data && detail ? <div className="drawer-mask" onClick={()=>setDetail(null)}>
      <section className="drawer" role="dialog" aria-modal="true" aria-label={detail} onClick={event=>event.stopPropagation()}>
        <div className="drawer-header"><CardTitle label={detail==='funnel'?'首次训练耗时':'训练留存'}
          help={detail==='funnel' ? '查看所选期间的新注册账号在注册后多久留下首次实际训练记录。' :
            '按首次训练发生的周查看用户在之后四周内再次训练的比例，分母只含已经完整经过对应一周的用户。'}>
          {detail==='funnel'?'首次训练耗时':'训练留存'}</CardTitle><div className="toolbar"><RefreshButton compact /><GlassButton className="secondary" onClick={()=>setDetail(null)}>关闭</GlassButton></div></div>
        {detail==='funnel'? <Chart mode="bar" title="注册到首次实际训练" help="按注册后第几天首次留下实际训练记录统计用户数。观察满 7 天后仍未在这 7 天内记录的用户进入最后一组。" labels={['当天','1–3 天','4–7 天','满 7 天仍无记录']}
          series={[{name:'用户数',values:data.first_delay}]} /> : <HeatRetention data={data.retention}/>}
      </section>
    </div> : null}
  </ReportExport.Provider>;
}

function HeatRetention({ data }: { data: Insight['retention'] }) {
  if (!data.weeks.length) return <p className="empty-state">所选范围暂无首次训练记录</p>;
  return <div className="heat-table"><div>首次周</div>{[1,2,3,4].map(value=><div key={value}>第 {value} 周</div>)}
    {data.weeks.flatMap(week=>[<span key={week.week}>{week.week.slice(5)}</span>, ...week.cells.map((cell,index)=>
      <span key={week.week+'-'+index} title={cell.value+' / '+cell.total} style={{background:'rgba(53,122,238,'+(cell.total ? .12+.6*cell.value/cell.total : .035)+')'}}>
        {percent(cell.value,cell.total)}
      </span>)])}
  </div>;
}
