import { GlassButton, LiquidAppearanceControls, LiquidGlass } from './LiquidGlass';
import { PasswordField } from './PasswordField';
import { passwordPolicyError, passwordPolicyHint } from './passwordPolicy';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { settingsPanes, type SettingsPane } from './DashboardSearch';
import { AdminSession, errorText } from './api';
import { Card } from './charts';
import { CardTitle } from './CardHelp';
import { chinaDateTime as dateText, useData } from './useData';

type Member = {id:string; email:string; enabled:boolean};
type Team = {items:Member[]; invites:{id:string;email:string;expires_at:string}[]; my_id:string;my_email:string;mfa:boolean;last_login:string|null};
export function Settings({session,onLogout,loggingOut}:{session:AdminSession;onLogout:()=>void;loggingOut:boolean}) {
  const [params,setParams] = useSearchParams();
  const pane = settingsPanes.find(([key])=>key===params.get('pane'))?.[0] ?? 'team';
  const setPane = (next: SettingsPane) => {
    setParams(next === 'team' ? {} : { pane: next });
    setMessage('');
  };
  const passwordDialog = useRef<HTMLDialogElement>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  useLayoutEffect(() => {
    if (passwordOpen && !passwordDialog.current?.open) passwordDialog.current?.showModal();
  }, [passwordOpen]);
  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (passwordBusy) return;
    const values = new FormData(event.currentTarget);
    const password = String(values.get('new'));
    const invalidPassword = passwordPolicyError(password);
    if (invalidPassword || password !== String(values.get('confirm'))) {
      setPasswordError(invalidPassword ?? '两次输入的密码不一致');
      return;
    }
    setPasswordBusy(true);
    setPasswordError('');
    try {
      await session.post('/admin/settings/password', { current_password: values.get('current'), new_password: password });
      passwordDialog.current?.close();
      onLogout();
    } catch (error) { setPasswordError(errorText(error)); }
    finally { setPasswordBusy(false); }
  }
  const [refresh,setRefresh]=useState(0);
  const [message,setMessage]=useState('');
  const [invite,setInvite]=useState('');
  const [recovery,setRecovery]=useState('');
  const [adminMode,setAdminMode]=useState<'invite'|'recovery'>('invite');
  const [linkBusy,setLinkBusy]=useState(false);
  const recovering = adminMode === 'recovery';
  const link = recovering ? recovery : invite;
  const linkLabel = recovering ? '重置链接' : '邀请链接';
  const submitLink = form(async values=>{
    if (linkBusy) return;
    setLinkBusy(true);
    (recovering ? setRecovery : setInvite)('');
    try {
      const {token}=await session.post<{token:string}>(
        recovering ? '/admin/settings/password-recovery' : '/admin/settings/invite', {email:values.get('email')});
      (recovering ? setRecovery : setInvite)(location.origin+'/#'+(recovering ? 'reset' : 'invite')+'='+token);
      setMessage(recovering ? '重置链接有效期为 30 分钟，请私下发给对应管理员' : '邀请链接有效期为 24 小时');
    } finally { setLinkBusy(false); }
  });
  const [seed,setSeed]=useState('');
  const team=useData<Team>(session,pane==='team' ? '/admin/settings/team' : null,refresh);
  function form(action:(values:FormData)=>Promise<void>) {
    return (event:FormEvent<HTMLFormElement>)=>{
      event.preventDefault();const values=new FormData(event.currentTarget);
      void run(()=>action(values));
    };
  }
  async function run(action:()=>Promise<void>) {
    try{setMessage('');await action();setRefresh(value=>value+1);}catch(error){setMessage(errorText(error));}
  }
  return <>
    <header className="product-heading"><div><h1>设置</h1><p>管理员账号和界面显示偏好</p></div></header>
    <nav className="segments segmented-wrap no-print" aria-label="设置">
      {settingsPanes.map(([key,label])=>
        <GlassButton key={key} aria-pressed={key===pane} onClick={()=>setPane(key)}>{label}</GlassButton>)}
    </nav>
    {message ? <p role="status" className="product-message">{message}</p> : null}
    {pane==='appearance' ? <Card title="玻璃效果" help="调节后台页面玻璃材质的通透、折射和模糊程度，预览调整后的视觉效果。"><LiquidAppearanceControls /></Card> : null}
    {pane==='team' ? <>
      {team.error?<p role="alert" className="error">{team.error}</p>:null}
      <div className="chart-grid settings-team-grid">
        <Card title="我的管理员账号" help="查看当前管理员邮箱、最近登录和双重验证状态。也可以修改密码、退出当前会话，或让其他设备上的管理会话退出。"><dl className="product-facts settings-account-facts">
          <div><dt>邮箱</dt><dd>{team.data?.my_email ?? session.identity.email}</dd></div>
          <div><dt>最近登录</dt><dd>{team.data?.last_login ? dateText(team.data.last_login) : '—'}</dd></div>
          <div><dt>双重验证</dt><dd>{team.data ? (team.data.mfa ? '已启用' : '未启用') : '—'}</dd></div>
        </dl>
          <div className="settings-account-actions">
            <GlassButton type="button" className="secondary" onClick={()=>void run(async()=>{await session.post('/admin/settings/sessions/revoke-others',{});setMessage('已退出其他设备上的后台会话');})}>退出其他设备</GlassButton>
            <GlassButton type="button" className="secondary" onClick={onLogout} disabled={loggingOut}>退出登录</GlassButton>
            <GlassButton type="button" data-search-key="修改密码" aria-haspopup="dialog" onClick={()=>{setPasswordError('');setPasswordOpen(true);}}>修改密码</GlassButton>
          </div>
        </Card>
        <Card title="双重验证" help="为管理员登录增加一道校验。启用后，登录除了密码，还需输入身份验证器生成的 6 位验证码。">
          <dl className="product-facts"><div><dt>登录验证</dt><dd>{team.data?.mfa ? '已启用' : '未启用'}</dd></div></dl>
          <p className="chart-note settings-form-hint">{team.data?.mfa
            ? '关闭时需要当前密码及身份验证器的验证码。'
            : seed ? '将密钥录入身份验证器，再填写它生成的验证码。' : '验证当前密码后生成密钥，再绑定手机上的身份验证器。'}</p>
          <form className="settings-form" onSubmit={form(async values=>{
            const password=String(values.get('password'));
            if(!seed&&!team.data?.mfa){
              const answer=await session.post<{secret:string}>('/admin/settings/mfa/start',{password});setSeed(answer.secret);return;
            }
            await session.post('/admin/settings/mfa/'+(team.data?.mfa?'disable':'enable'),{password,otp:values.get('otp')});
            setSeed('');setMessage('双重验证设置已更新');
          })}><PasswordField label="当前密码" name="password" autoComplete="current-password" required />
            {seed?<label>在身份验证器中手动录入此密钥<input value={seed} readOnly/></label>:null}
            {seed||team.data?.mfa?<label>6 位验证码<input name="otp" inputMode="numeric" pattern="[0-9]{6}" required/></label>:null}
            <GlassButton>{team.data?.mfa?'关闭双重验证':seed?'确认启用':'生成设置密钥'}</GlassButton>
          </form>
        </Card>
        <Card title="添加管理员" help="邀请新管理员激活账号，或为现有管理员生成一次性密码重置链接。">
          <div className="segments segmented-wrap" role="group" aria-label="管理员账号办理方式">
            <GlassButton type="button" aria-pressed={!recovering} disabled={linkBusy}
              onClick={()=>{setAdminMode('invite');setMessage('');}}>添加管理员</GlassButton>
            <GlassButton type="button" aria-pressed={recovering} disabled={linkBusy} data-search-key="找回其他管理员密码"
              onClick={()=>{setAdminMode('recovery');setMessage('');}}>找回密码</GlassButton>
          </div>
          <p className="chart-note settings-form-hint">{recovering
            ? '对方通过一次性链接设置新密码，已有双重验证继续生效。链接有效期为 30 分钟。'
            : '为指定邮箱生成一次性邀请。链接有效期为 24 小时。'}</p>
          <form key={adminMode} className="settings-form" onSubmit={submitLink}>
            <label>对方邮箱<input name="email" type="email" required disabled={linkBusy}
              placeholder={recovering ? '请输入对方的管理员邮箱' : '请输入对方邮箱地址'} /></label>
            <GlassButton disabled={linkBusy}>{linkBusy ? '正在生成…' : recovering ? '生成重置链接' : '生成一次性链接'}</GlassButton>
          </form>
          {link?<div className="settings-form"><label>{linkLabel}<input readOnly value={link}/></label>
            <GlassButton type="button" className="secondary" onClick={()=>void navigator.clipboard.writeText(link)
              .then(()=>setMessage(linkLabel+'已复制'),()=>setMessage('请手动复制'+linkLabel))}>复制链接</GlassButton></div>:null}
        </Card>
        <Card title="管理员与邀约" help="查看现有管理员及等待激活的邀请，可停用或重新启用其他管理员，也可撤销尚未接受的邀请。"><div className="table-scroll"><table><thead><tr><th>邮箱</th><th>状态</th><th>操作</th></tr></thead><tbody>
        {team.data?.items.map(row=><tr key={row.id}><td>{row.email}</td><td>{row.enabled?'正常':'停用'}</td><td>
          {row.id===team.data?.my_id?<span>当前账号</span>:<GlassButton className="secondary" onClick={()=>void run(async()=>{
            await session.post('/admin/settings/team/'+row.id+'/status',{enabled:!row.enabled});setMessage('管理员状态已更新');
          })}>{row.enabled?'停用':'重新启用'}</GlassButton>}</td></tr>)}
        {team.data?.invites.map(row=><tr key={row.id}><td>{row.email}</td><td>待激活 · {dateText(row.expires_at)} 到期</td><td>
          <GlassButton className="secondary" onClick={()=>void run(async()=>{await session.post('/admin/settings/invite/'+row.id+'/revoke',{});setInvite('');setMessage('邀请已撤销');})}>撤销</GlassButton></td></tr>)}
      </tbody></table></div></Card>
      </div>
      {passwordOpen ? <LiquidGlass as="dialog" ref={passwordDialog} className="settings-password-dialog"
        radius={22} opacity={.78} aria-labelledby="settings-password-heading"
        onClose={()=>setPasswordOpen(false)} onCancel={event=>{if(passwordBusy)event.preventDefault();}}
        onClick={event=>{if(!passwordBusy && event.target===event.currentTarget)passwordDialog.current?.close();}}>
        <div className="settings-password-dialog__content">
          <CardTitle id="settings-password-heading" label="修改密码" help="用当前密码验证后可以设置新密码。保存成功后需要用新密码重新登录。">修改密码</CardTitle>
          <form className="settings-form" onSubmit={event=>void changePassword(event)}>
            <PasswordField label="当前密码" name="current" autoComplete="current-password" required disabled={passwordBusy} />
            <PasswordField label="新密码" name="new" autoComplete="new-password" required disabled={passwordBusy} />
            <p className="chart-note">{passwordPolicyHint}</p>
            <PasswordField label="确认新密码" name="confirm" autoComplete="new-password" required disabled={passwordBusy} />
            {passwordError ? <p role="alert" className="error">{passwordError}</p> : null}
            <div className="toolbar">
              <GlassButton type="button" className="secondary" disabled={passwordBusy} onClick={()=>passwordDialog.current?.close()}>取消</GlassButton>
              <GlassButton type="submit" disabled={passwordBusy}>{passwordBusy?'正在保存…':'保存并重新登录'}</GlassButton>
            </div>
          </form>
        </div>
      </LiquidGlass> : null}
    </>:null}
  </>;
}