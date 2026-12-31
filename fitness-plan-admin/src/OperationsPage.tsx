import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { FocusModules } from './FocusModules';
import { GlassSelect } from './GlassSelect';
import { GlassButton, LiquidGlass } from './LiquidGlass';
import { cardMaterial } from './liquid-card';
import { operationsPanes, type OperationsPane } from './DashboardSearch';
import { AdminSession, errorText } from './api';
import { Card, Chart, Metric, percent } from './charts';
import { PagePagination } from './PagePagination';
import { DetailsButton, OperationDetails, RecordDetails } from './Operations';
import { chinaDateTime as dateText, csv, download, useData } from './useData';

type Audit = {id:string;actor:string;date:string;event:string};
type Feedback = {id:string; date:string; category:string; body:string; version:string; status:string};
type Status = {versions:{labels:string[]};sync:Record<string,number>; sync_daily:{date:string;sync_ok?:number;sync_failed?:number;sync_conflict?:number}[];
  ai:{requests:number;success:number;daily:{date:string;requests:number;latency_ms:number|null}[]}};
const feedbackNames:Record<string,string>={new:'待处理',reviewing:'处理中',resolved:'已处理',problem:'问题',suggestion:'建议',other:'其他'};
const auditNames:Record<string,string>={login:'登录',logout:'退出','admin_invite_created':'创建管理员邀请','admin_deepseek_key_saved':'更新 DeepSeek API Key','admin_password_recovery_issued':'生成管理员密码重置链接','admin_password_recovery_completed':'重置管理员密码','admin_invite_activated':'接受邀请','admin_invite_revoked':'撤销邀请','admin_enabled':'启用管理员','admin_disabled':'停用管理员','admin_report_exported':'导出报表','admin_other_sessions_revoked':'退出其他设备','admin_mfa_enabled':'启用双重验证','admin_mfa_disabled':'停用双重验证','admin_feedback_updated':'更新反馈状态','password_changed':'修改密码'};
const auditLabel=(name:string)=>{
  if (name.startsWith('admin_email_view:')) return '查看用户完整邮箱';
  if (name.startsWith('admin_user_deleted:')) return '删除用户';
  if (name.startsWith('admin_email_unblocked:')) return '解除邮箱拉黑';
  if (name.startsWith('admin_user_blocked:')) return '拉黑并删除用户';
  return auditNames[name]??name;
};

export function OperationsPage({ session }: { session: AdminSession }) {
  const [params, setParams] = useSearchParams();
  const pane = operationsPanes.find(([key]) => key === params.get('pane'))?.[0] ?? 'system';
  const [refresh, setRefresh] = useState(0);
  const [message, setMessage] = useState('');
  function setPane(next: OperationsPane) {
    setParams(next === 'system' ? {} : { pane: next });
    setMessage('');
  }
  const [auditEvent,setAuditEvent]=useState('');
  const [actor,setActor]=useState('');
  const [auditPage,setAuditPage]=useState(1);
  const [auditDays,setAuditDays]=useState('30');
  const [category,setCategory]=useState('');
  const [state,setState]=useState('');
  const [version,setVersion]=useState('');
  const [syncVersion,setSyncVersion]=useState('');
  const team=useData<{items:{id:string;email:string}[]}>(session,pane==='audit' ? '/admin/settings/team' : null,refresh);
  const query=new URLSearchParams({event:auditEvent,actor,days:auditDays}); if(!actor)query.delete('actor');
  const log=useData<{items:Audit[];page:number;total:number}>(session,pane==='audit' ? '/admin/settings/audit?'+new URLSearchParams([...query, ['page', String(auditPage)]]) : null,refresh);
  const published=useData<{items:{version:string}[]}>(session,pane==='feedback'?'/admin/releases':null,refresh);
  const feedback=useData<{items:Feedback[]}>(session,pane==='feedback' ? '/admin/feedback?'+new URLSearchParams({category,status:state,version}) : null,refresh);
  const status=useData<Status>(session,pane==='system' ? '/admin/insights?scope=live&version='+encodeURIComponent(syncVersion) : null,refresh,30000);
  const health=useData<{status:string}>(session,pane==='system' ? '/health' : null,0,12000);
  const ready=useData<{status:string;database:string}>(session,pane==='system' ? '/ready' : null,0,12000);
  const release=useData<{version:string}>(session,pane==='system' ? '/version' : null);
  const api=useData<{days:{date:string;requests:number;errors:number;latency:number|null}[]}>(session,pane==='system' ? '/admin/system/report' : null,refresh,30000);
  const apiVersion = release.data?.version ?? '—';
  const sync = status.data?.sync;
  const ai = status.data?.ai;
  const apiReports=api.data?.days ?? [];
  const day=apiReports.reduce((total,row)=>({ requests:total.requests+row.requests, errors:total.errors+row.errors }),{requests:0,errors:0});
  const syncTotal = (sync?.sync_ok ?? 0) + (sync?.sync_failed ?? 0);
  const syncFailures = sync?.sync_failed ?? 0;
  const aiFailures = ai ? ai.requests - ai.success : 0;
  const warnings = [
    health.error ? { text: '当前无法确认后端 API 可用，健康检查未成功。' } : null,
    ready.error ? { text: '当前就绪检查未成功，请检查 API 和数据库连接。' } : null,
    day.requests >= 20 && day.errors / day.requests > .1
      ? { text: '最近 24 小时有 ' + day.errors + ' / ' + day.requests + ' 个 API 请求返回 5xx（' + percent(day.errors, day.requests) + '）。' } : null,
    syncTotal >= 20 && syncFailures / syncTotal > .1 ? {
      text: '近 30 天' + (syncVersion ? ' App ' + syncVersion : '') + '上报同步失败 ' + syncFailures + ' / ' + syncTotal + ' 次（' + percent(syncFailures, syncTotal) + '）。',
      filters: { area: 'sync', outcome: 'failed', version: syncVersion },
    } : null,
    ai && ai.requests >= 20 && aiFailures / ai.requests > .1 ? {
      text: '近 30 天' + (syncVersion ? ' App ' + syncVersion : '') + ' AI 请求失败 ' + aiFailures + ' / ' + ai.requests + ' 次（' + percent(aiFailures, ai.requests) + '）。',
      filters: { area: 'agent', outcome: 'abnormal', version: syncVersion },
    } : null,
  ];
  async function run(action:()=>Promise<void>) {
    try{setMessage('');await action();setRefresh(value=>value+1);}catch(error){setMessage(errorText(error));}
  }
  async function exportAudit() {
    await session.post('/admin/settings/export',{});
    const report = await session.get<{items:Audit[]}>('/admin/settings/audit?' + new URLSearchParams([...query, ['export', 'true']]), new AbortController().signal);
    download(csv([['时间','管理员','操作'],...report.items.map(row=>[dateText(row.date),row.actor,auditLabel(row.event)])]),'铸己-管理操作.csv','text/csv;charset=utf-8');
  }
  const heading = <header className="product-heading"><div><h1>系统运维</h1>
    <p>服务状态、用户反馈和管理操作记录</p></div></header>;
  return <FocusModules heading={heading} centeredStrip>
    <div className="operations-focus-background">
    <nav className="segments segmented-wrap no-print" aria-label="系统运维">
      {operationsPanes.map(([key, label]) =>
        <GlassButton key={key} aria-pressed={key === pane} onClick={() => setPane(key)}>{label}</GlassButton>)}
    </nav>
    {message ? <p role="status" className="product-message">{message}</p> : null}
    </div>
    {pane==='system'?<>
      <div className="operations-focus-background">
      <RecordDetails session={session} />
      <div className="metric-grid"><Metric label="后端 API" value={health.error?'不可用':health.data?'正常':'检查中'} detail={'版本 '+apiVersion}/>
        <Metric label="数据库" value={ready.data?.database==='ok'?'正常':ready.error?'检查失败':'检查中'} detail="通过 API 就绪检查"/>
        <Metric label="近 24 小时接口错误率" value={percent(day.errors,day.requests)}/><Metric label="期间同步冲突" value={sync?.sync_conflict ?? '—'}/>
      </div>
      {warnings.some(Boolean) ? <ul className="operations-warnings" role="alert">{warnings.map(warning => warning ?
        <li key={warning.text}>{warning.text}{warning.filters ? <> <DetailsButton session={session} filters={warning.filters}>查看相关记录</DetailsButton></> : null}</li> : null)}</ul> : null}
      <LiquidGlass {...cardMaterial} className="controls product-card">
        <label>同步 App 版本<GlassSelect value={syncVersion} onValueChange={value=>setSyncVersion(value)}>
        <option value="">全部版本</option>{status.data?.versions.labels.map(tag=><option key={tag}>{tag}</option>)}</GlassSelect></label></LiquidGlass>
      </div>
      <div className="chart-grid">
        <Chart expandable latestFirst title="最近 24 小时 API 错误" help="每小时统计 API 返回 5xx 的次数，用来定位服务端异常集中出现的时间。" labels={apiReports.map(row=>row.date)} series={[{name:'错误次数',values:apiReports.map(row=>row.errors)}]}/>
        <Chart expandable latestFirst title="API 平均耗时" help="每小时统计 API 请求的平均响应时间，单位为毫秒，可用来查看接口在哪个时段变慢。" labels={apiReports.map(row=>row.date)} series={[{name:'毫秒',values:apiReports.map(row=>row.latency)}]}/>
        <Chart expandable title="同步质量趋势" help="按天查看 App 上报的同步成功、失败和版本冲突次数。版本冲突表示提交时云端版本已发生变化。" labels={status.data?.sync_daily.map(row=>row.date)??[]} mode="stack"
          series={['sync_ok','sync_failed','sync_conflict'].map((key,index)=>({name:['成功','失败','冲突'][index],values:status.data?.sync_daily.map(row=>row[key as keyof typeof row] as number ?? 0)??[]}))}/>
      </div>
      <div className="operations-focus-background">
        <OperationDetails session={session} />
      </div>
    </>:null}
    {pane==='feedback'?<>
      <LiquidGlass {...cardMaterial} className="controls product-card">
        <label>App 版本<input list="feedback-versions" placeholder="全部版本" value={version} onChange={event=>setVersion(event.target.value)}/><datalist id="feedback-versions">{published.data?.items.map(r=><option key={r.version} value={r.version}/>)}</datalist></label>
        <label>类别<GlassSelect value={category} onValueChange={value=>setCategory(value)}><option value="">全部</option>
          {['problem','suggestion','other'].map(key=><option key={key} value={key}>{feedbackNames[key]}</option>)}</GlassSelect></label>
        <label>状态<GlassSelect value={state} onValueChange={value=>setState(value)}><option value="">全部</option>
          {['new','reviewing','resolved'].map(key=><option key={key} value={key}>{feedbackNames[key]}</option>)}</GlassSelect></label></LiquidGlass>
      <Card title="App 用户反馈" help="查看用户从 App 提交的问题和建议，可按版本、类别、状态筛选，并更新处理进度。">{!feedback.data?.items.length?<p className="empty-state">{feedback.error??'没有符合条件的反馈'}</p>:null}
        {feedback.data?.items.map(item=><article key={item.id} className="feedback-row"><div><strong>{feedbackNames[item.category]}</strong>
          <p>{item.body}</p><small>{item.version} · {dateText(item.date)}</small></div><GlassSelect aria-label="处理状态" value={item.status}
          onValueChange={value=>{const status=value;void run(async()=>{await session.post('/admin/feedback/'+item.id,{status});});}}>
          {['new','reviewing','resolved'].map(key=><option key={key} value={key}>{feedbackNames[key]}</option>)}</GlassSelect></article>)}
      </Card>
    </>:null}
    {pane==='audit'?<>
      <LiquidGlass {...cardMaterial} className="controls product-card">
        <label>操作<GlassSelect value={auditEvent} onValueChange={value=>{setAuditEvent(value);setAuditPage(1);}}><option value="">全部</option>
        {Object.entries({...auditNames,admin_email_view:'查看用户完整邮箱',admin_user_deleted:'删除用户',admin_user_blocked:'拉黑并删除用户',admin_email_unblocked:'解除邮箱拉黑'}).map(([value,label])=><option key={value} value={value}>{label}</option>)}</GlassSelect></label>
        <label>管理员<GlassSelect value={actor} onValueChange={value=>{setActor(value);setAuditPage(1);}}><option value="">全部</option>{team.data?.items.map(row=><option key={row.id} value={row.id}>{row.email}</option>)}</GlassSelect></label>
        <label>时间<GlassSelect value={auditDays} onValueChange={value=>{setAuditDays(value);setAuditPage(1);}}>{[7,30,90].map(value=><option key={value} value={value}>最近 {value} 天</option>)}</GlassSelect></label>
        <GlassButton className="secondary" onClick={()=>void run(exportAudit)}>导出日志 CSV</GlassButton></LiquidGlass>
      <Card title="操作日志" help="按时间列出管理员操作，例如创建邀请、查看完整邮箱、拉黑用户。可按操作或管理员筛选，并导出 CSV。"><div className="table-scroll"><table><thead><tr><th>时间</th><th>管理员</th><th>操作</th></tr></thead><tbody>
        {log.data?.items.map(row=><tr key={row.id}><td>{dateText(row.date)}</td><td>{row.actor}</td><td>{auditLabel(row.event)}</td></tr>)}</tbody></table></div>
        {!log.data?.items.length ? <p className="empty-state">{log.error ?? (log.pending ? '正在读取操作日志…' : '没有符合条件的操作记录')}</p> : null}
        {log.data ? <PagePagination key={log.data.page} page={log.data.page} total={log.data.total} onPage={setAuditPage} /> : null}</Card>
    </>:null}
  </FocusModules>;
}
