import { cardMaterial } from './liquid-card';
import { GlassButton, LiquidGlass } from './LiquidGlass';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { AdminSession, errorText } from './api';
import { EmailPreview } from './EmailPreview';
import { CardHelp, CardTitle } from './CardHelp';
import { Card, Chart, Metric } from './charts';
import { chinaDate, useData } from './useData';
import { lastPage, PagePagination } from './PagePagination';
import { RefreshButton } from './PageRefresh';
import { RegistrationDate, validRegistrationDay } from './RegistrationDate';

type UserRow = { id: string; email: string; created_at: string; last_login: string|null; last_training: string|null; training: number };
type DirectoryRow = UserRow & { nickname: string | null };
type UserDetail = UserRow & { training_count: number; days_active: number; trend: number[]; events: Record<string, number> };
type View = {id:string; name:string; shared:boolean; mine:boolean; filters: Record<string,string>};
const groups = {all:'全部用户', recent:'新注册', trained:'有过训练', untrained:'满 7 天仍无训练', inactive:'近 30 天未训练', returned:'有过回流'};
const actions: Record<string,string> = {app_open:'打开 App', calendar_open:'查看日历', plan_created:'创建计划', workout_saved:'保存训练',
  ai_open:'打开 AI', ai_suggested:'收到建议', ai_accepted:'采纳 AI 建议', library_changed:'改动动作库', report_open:'查看报告'};

export function Directory({ session }: {session:AdminSession}) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [refresh,setRefresh] = useState(0);
  const [editing,setEditing] = useState(false);
  const [message,setMessage] = useState('');
  const filters = new URLSearchParams(params);
  filters.delete('scope');
  const {data,error} = useData<{items:DirectoryRow[]; total:number; page:number}>(session, '/admin/directory?' + filters, refresh);
  const views = useData<{items:View[]}>(session, '/admin/directory-views', refresh);
  const group = params.get('group') ?? 'all';
  useEffect(() => {
    if (data && data.page > lastPage(data.total)) {
      const next = new URLSearchParams(params);
      next.set('page', String(lastPage(data.total)));
      setParams(next, { replace: true });
    }
  }, [data, params, setParams]);
  const update = (fields: Record<string,string>) => {
    const next = new URLSearchParams(params);
    for(const [key,value] of Object.entries(fields)) { if(value) next.set(key,value); else next.delete(key); }
    if(!('page' in fields)) next.delete('page');
    setParams(next);
  };
  const filter = (event:FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    update({q:String(form.get('q') ?? '').trim(),
      start:String(form.get('start') ?? ''), end:String(form.get('end') ?? '')});
  };
  async function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await session.post('/admin/directory-views', { name:String(form.get('name')), group,
        start:params.get('start') ?? '',end:params.get('end') ?? '', shared:form.has('shared') });
      setRefresh(value=>value+1);setEditing(false);setMessage('已保存筛选');
    } catch(error) { setMessage(errorText(error)); }
  }
  return <>
    <header className="product-heading"><div><h1>用户</h1><p>App 注册、最近登录和实际训练情况</p></div>
      <div className="toolbar"><GlassButton type="button" className="secondary" onClick={()=>navigate('/users/blocked')}>已拉黑邮箱</GlassButton>
        <GlassButton className="secondary" onClick={()=>setEditing(!editing)}>保存筛选</GlassButton></div></header>
    <div className="directory-groups" role="group" aria-label="用户分组">{Object.entries(groups).map(([key,label])=>
      <LiquidGlass as="button" shape="pill" opacity={.27} edgeWidth={8} type="button" className="secondary directory-chip" key={key} aria-pressed={group===key}
        onClick={()=>update({group:key,frequency:''})}>{label}</LiquidGlass>)}</div>
    <LiquidGlass as="form" {...cardMaterial} key={params.toString()} className="controls product-card" onSubmit={filter}>
      <label className="fill" data-search-key="查找用户">查找用户<LiquidGlass as="span" shape="pill" className="liquid-search" opacity={.40} edgeWidth={8}><input name="q" placeholder="完整邮箱或账号 ID" defaultValue={params.get('q') ?? ''} /></LiquidGlass></label>
      <RegistrationFilters params={params} />
      <GlassButton type="submit">筛选</GlassButton><GlassButton type="button" className="secondary" onClick={()=>setParams({})}>重置</GlassButton>
    </LiquidGlass>
    {params.get('frequency') ? <p className="chart-note">训练次数筛选：{params.get('frequency')} 次</p> : null}
    {editing ? <LiquidGlass as="form" {...cardMaterial} className="controls product-card" onSubmit={event=>void save(event)}>
      <CardHelp label="保存筛选" text="为当前用户筛选条件取一个名字，之后可以一键恢复，也可以共享给其他管理员。" />
      <label>视图名称<input required name="name" maxLength={80} /></label>
      <LiquidGlass as="label" shape="pill" className="check-label liquid-switch" opacity={.34} edgeWidth={8}><input type="checkbox" name="shared"/> 共享给其他管理员</LiquidGlass><GlassButton>保存</GlassButton></LiquidGlass> : null}
    {views.data?.items.length ? <div className="toolbar saved-views">{views.data.items.map(view=><span className="saved-view" key={view.id}>
      <GlassButton className="secondary" onClick={()=>setParams(Object.fromEntries(Object.entries(view.filters).filter(([key,value])=>key !== 'scope' && value)))}>{view.name}{view.shared?' · 共享':''}</GlassButton>
      {view.mine ? <GlassButton className="link-button" aria-label={'移除 '+view.name} onClick={()=>void session.post('/admin/directory-views/'+view.id+'/remove',{})
        .then(()=>setRefresh(value=>value+1),error=>setMessage(errorText(error)))}>移除</GlassButton> : null}
    </span>)}</div> : null}
    {message ? <p role="status" className="chart-note">{message}</p> : null}
    {error ? <p role="alert" className="error">{error}</p> : null}
    <Card searchKey="App 用户" title={data ? 'App 用户 · '+data.total+' 人' : 'App 用户'}
      help="显示符合当前条件的 App 用户。期间训练按实际完成日期统计，点击查看详情可了解单个账号的训练和功能使用。">
      <div className="table-scroll"><table><thead><tr><th>账号</th><th>昵称</th><th>注册日期</th><th>最近登录</th><th>最近训练</th><th>期间训练</th><th>详情</th></tr></thead>
        <tbody>{data?.items.map(row=><tr key={row.id}><td><EmailPreview session={session} userId={row.id} email={row.email} /></td><td>{row.nickname || '—'}</td><td>{row.created_at}</td><td>{row.last_login ?? '—'}</td><td>{row.last_training ?? '—'}</td>
          <td>{row.training} 次</td><td><Link to={'/users/'+row.id+'?'+params}>查看详情</Link></td></tr>)}</tbody></table></div>
      {!data?.items.length ? <p className="empty-state">{data ? '没有符合筛选条件的用户' : '正在加载用户'}</p> : null}
      {data && data.page <= lastPage(data.total)
        ? <PagePagination key={data.page} page={data.page} total={data.total} onPage={page => update({ page: String(page) })} /> : null}
    </Card>
    {id ? <Details key={id} id={id} session={session} back={'/users?'+params} onRemoved={()=>setRefresh(value=>value+1)}/> : null}
  </>;
}

function RegistrationFilters({ params }: { params: URLSearchParams }) {
  const [start, setStart] = useState(validRegistrationDay(params.get('start')));
  const [end, setEnd] = useState(validRegistrationDay(params.get('end')));
  return <>
    <RegistrationDate name="start" label="注册起始" value={start} max={end} onChange={setStart} />
    <RegistrationDate name="end" label="注册结束" value={end} min={start} onChange={setEnd} />
  </>;
}

function Details({session,id,back,onRemoved}:{session:AdminSession; id:string; back:string; onRemoved:()=>void}) {
  const navigate = useNavigate();
  const [operation,setOperation] = useState<'delete'|'block'>();
  const [confirm,setConfirm] = useState('');
  const [busy,setBusy] = useState(false);
  const word = operation === 'block' ? '拉黑' : '删除';
  const {data,error}=useData<UserDetail>(session,'/admin/directory/'+id);
  const [email,setEmail]=useState('');
  const [message,setMessage]=useState('');
  const close = () => { if (!busy) navigate(back, { replace: true }); };
  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy && !document.querySelector('dialog[open]')) navigate(back, { replace: true });
    };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [back, busy, navigate]);
  async function reveal() {
    try {
      if (email) {setEmail('');return;}
      const info = await session.get<{email:string}>('/admin/directory/'+id+'/email', new AbortController().signal);
      setEmail(info.email);
    } catch(error) {setMessage(errorText(error));}
  }
  async function remove(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!operation || confirm !== word || busy) return;
    setBusy(true);
    try {
      await session.post('/admin/directory/'+id+'/'+operation,{});
      onRemoved();
      navigate(back,{replace:true});
    } catch(error) { setMessage(errorText(error)); }
    finally {setBusy(false);}
  }

  return <div className="drawer-mask" onClick={event => { if (event.target === event.currentTarget) close(); }}><section className="drawer" role="dialog" aria-modal="true" aria-label="用户详情">
    <header className="drawer-header"><CardTitle label="用户详情" help="查看这个账号的基本资料、近期训练、功能使用情况和账号管理操作。">用户详情</CardTitle><div className="toolbar"><RefreshButton compact /><GlassButton type="button" className="secondary" disabled={busy} onClick={close}>关闭</GlassButton></div></header>
    {error ? <p className="error">{error}</p> : null}
    {data ? <>
      <Card title={email || data.email} titleContent={!email ? <EmailPreview session={session} userId={id} email={data.email} /> : undefined} help="显示账号注册、最近登录、最近训练及账号编号。需要核对邮箱时，可点击标题右侧查看完整邮箱。" action={<GlassButton className="secondary" onClick={()=>void reveal()}>{email ? '隐藏完整邮箱':'查看完整邮箱'}</GlassButton>}>
        <dl className="product-facts"><div><dt>注册日期</dt><dd>{data.created_at}</dd></div><div><dt>最近登录</dt><dd>{data.last_login ?? '—'}</dd></div>
          <div><dt>最近训练</dt><dd>{data.last_training ?? '—'}</dd></div><div><dt>账号 ID</dt><dd className="identifier">{data.id}</dd></div></dl>
      </Card>
      <div className="metric-grid"><Metric label="近 30 天训练次数" value={data.training_count}/><Metric label="活跃训练天数" value={data.days_active}/></div>
      <Chart title="近 30 天训练场次" help="按实际训练日期统计这个账号每天已完成或部分完成的训练场次。" labels={data.trend.map((_,index)=>chinaDate(index-29))} mode="bar" series={[{name:'场次',values:data.trend}]}/>
      <Card title="功能使用摘要" help="汇总这个账号打开日历、创建计划、保存训练或使用 AI 等已上报的操作次数。">{Object.keys(data.events).some(key=>key in actions) ?
        <dl className="product-facts">{Object.entries(data.events).filter(([key])=>key in actions).map(([key,value])=>
          <div key={key}><dt>{actions[key]}</dt><dd>{value}</dd></div>)}</dl>: <p className="empty-state">暂无新版 App 功能使用记录</p>}</Card>
      <Card title="管理账号" help="删除会清除账号及服务端数据。拉黑并删除还会禁止该邮箱重新注册，直到管理员解除拉黑。">
        <div className="toolbar">
          <GlassButton tone="danger" className="secondary danger-button" disabled={busy} onClick={()=>{setOperation('delete');setConfirm('');setMessage('');}}>删除用户</GlassButton>
          <GlassButton tone="confirm-danger" className="danger-button solid" disabled={busy} onClick={()=>{setOperation('block');setConfirm('');setMessage('');}}>拉黑并删除</GlassButton>
        </div>
        {operation ? <form className="settings-form" onSubmit={event=>void remove(event)}>
          <p className="error">{operation==='block'
            ? '账号和服务端数据将永久删除，解除拉黑前，此邮箱无法重新注册。'
            : '账号和服务端数据将永久删除。同一邮箱重新注册后会创建空账号。'}</p>
          <label>输入「{word}」确认<input value={confirm} onChange={event=>setConfirm(event.target.value)} disabled={busy}/></label>
          <div className="toolbar"><GlassButton tone="confirm-danger" className="danger-button solid" disabled={confirm!==word||busy}>{busy?'正在处理…':'确认'+word}</GlassButton>
            <GlassButton type="button" className="secondary" disabled={busy} onClick={()=>{setOperation(undefined);setConfirm('');}}>取消</GlassButton></div>
        </form> : null}
      </Card>
    </> : <p className="empty-state">正在加载详情</p>}
    {message ? <p role="status">{message}</p> : null}
  </section></div>;
}
