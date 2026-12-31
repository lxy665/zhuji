import { Releases } from './Releases';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router';
import { AdminSession, ApiError, errorText, request } from './api';
import { Challenges } from './Challenges';
import { Directory } from './Directory';
import { BlockedEmails } from './BlockedEmails';
import { Insights } from './Insights';
import { Settings } from './Settings';
import { OperationsPage } from './OperationsPage';
import { PasswordField } from './PasswordField';
import { passwordLengthError, passwordPolicyError, passwordPolicyHint } from './passwordPolicy';
import { PageRefresh, RefreshButton } from './PageRefresh';
import { CommandPalette, GlassNav } from './GlassNavigation';
import { LiquidGlass } from './LiquidGlass';
import { operationsPanes, SearchJump } from './DashboardSearch';
import { CardWheelRouting } from './CardWheelRouting';
import appIcon from './assets/fitplan-icon.png';

function Login({ onLogin, onExpired, notice }: { onLogin: (session: AdminSession) => void; onExpired: () => void; notice: string }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [needsOtp, setNeedsOtp] = useState(false);
  const params = new URLSearchParams(location.hash.slice(1));
  const invite = params.get('invite');
  const [reset, setReset] = useState(() => params.get('reset'));
  const setNewPassword = Boolean(invite || reset);
  const [completed, setCompleted] = useState(false);
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailure('');
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    try {
      const password = String(form.get('password'));
      if (setNewPassword) {
        const invalidPassword = passwordPolicyError(password);
        if (invalidPassword) { setFailure(invalidPassword); return; }
        if (form.get('password') !== form.get('confirm')) { setFailure('两次输入的密码不一致'); return; }
        if (reset) {
          await request('/admin/password-recovery', {
            body:{token:reset,password, ...(form.get('otp') ? {otp:String(form.get('otp'))} : {})},
          });
          history.replaceState(null,'',location.pathname);
          formElement.reset();
          setReset(null);
          setNeedsOtp(false);
          setCompleted(true);
        } else {
          await request('/admin/activate', {body:{token:invite,password}});
          history.replaceState(null,'',location.pathname);
          location.reload();
        }
        return;
      }
      const invalidPassword = passwordLengthError(password);
      if (invalidPassword) { setFailure(invalidPassword); return; }
      const session = await AdminSession.signIn(String(form.get('email')).trim(), password, onExpired,
        form.get('otp') ? String(form.get('otp')) : undefined);
      onLogin(session);
    } catch(error) {
      if (error instanceof ApiError && error.code?.startsWith('mfa_')) setNeedsOtp(true);
      setFailure(errorText(error));
    } finally { setBusy(false); }
  }
  return <>
    <main className="login">
      <LiquidGlass className="login-panel" opacity={.61} radius={22}>
        <div className="brand"><img src={appIcon} className="brand-image" width={40} height={40} alt="" /> 铸己</div>
        <h1>{reset ? '重置管理员密码' : invite ? '激活管理员账号' : '管理员登录'}</h1>
        <form onSubmit={event=>void signIn(event)} className="login-form">
          {!setNewPassword ? <label>邮箱<input name="email" type="email" autoComplete="username" required maxLength={254} /></label> : null}
          <PasswordField label={setNewPassword ? '设置新密码' : '密码'} name="password" autoComplete={setNewPassword?'new-password':'current-password'}
            required />
          {setNewPassword ? <p className="chart-note">{passwordPolicyHint}</p> : null}
          {setNewPassword ? <PasswordField label="确认密码" name="confirm" required autoComplete="new-password" /> : null}
          {needsOtp ? <label>身份验证器验证码<input name="otp" inputMode="numeric" pattern="[0-9]{6}" required autoComplete="one-time-code"/></label> : null}
          {completed && !failure ? <p role="status">密码已更新，请用新密码重新登录。</p> : null}
          {failure || notice ? <p role="alert" className="error">{failure || notice}</p> : null}
          <LiquidGlass as="button" shape="pill" tint="#90B9EF" opacity={.52} edgeWidth={10} type="submit" disabled={busy}>{busy ? '正在处理…' : reset ? '保存新密码' : invite ? '激活账号' : '登录'}</LiquidGlass>
        </form>
      </LiquidGlass>
    </main>
    {!setNewPassword && (import.meta.env.VITE_POLICE_FILING_CODE || import.meta.env.VITE_ICP_FILING) ? (
      <footer className="filing-footer">
        {import.meta.env.VITE_POLICE_FILING_CODE ? (
          <a href={'https://beian.mps.gov.cn/#/query/webSearch?code=' + encodeURIComponent(import.meta.env.VITE_POLICE_FILING_CODE)} target="_blank" rel="noopener noreferrer">
            {import.meta.env.VITE_POLICE_FILING_LABEL || '公安联网备案'}
          </a>
        ) : null}
        {import.meta.env.VITE_ICP_FILING ? (
          <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">{import.meta.env.VITE_ICP_FILING}</a>
        ) : null}
      </footer>
    ) : null}
  </>;
}

const navigation = [
  { path: '/', label: '概览', lines: 'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z' },
  { path: '/users', label: '用户', lines: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z M22 21v-2a4 4 0 0 0-3-3.9 M17 3.2a4 4 0 0 1 0 7.6' },
  { path: '/training', label: '训练分析', lines: 'M4 18V6 M4 18h16 M8 15v-3 M12 15V8 M16 15V5 M20 15v-5' },
  { path: '/ai', label: 'AI 效果', lines: 'M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2L12 2z M19 2v4 M17 4h4' },
  { path: '/challenges', label: '训练挑战', lines: 'M8 4h8v6a4 4 0 0 1-8 0z M8 6H4v2a4 4 0 0 0 4 4 M16 6h4v2a4 4 0 0 1-4 4 M12 14v5 M8 20h8' },
  { path: '/operations', label: '系统运维', lines: 'M4 5h16v11H4z M8 20h8 M12 16v4 M7 11h3l2-3 2 5 2-2h1' },
  { path: '/releases', label: '版本发布', lines: 'M12 16V3 M6 9l6-6 6 6 M4 14v6h16v-6' },
  { path: '/settings', label: '设置', lines: 'M4 7h16 M4 17h16 M8 4v6 M16 14v6' },
];

function SettingsEntry(props: Parameters<typeof Settings>[0]) {
  const location = useLocation();
  const pane = new URLSearchParams(location.search).get('pane');
  if (operationsPanes.some(([key]) => key === pane)) {
    return <Navigate replace to={{ pathname: '/operations', search: location.search, hash: location.hash }} state={location.state} />;
  }
  return <Settings {...props} />;
}

export function App() {
  const [publishing,setPublishing] = useState('');
  const { pathname } = useLocation();
  const releasesOpen = pathname.replace(/\/$/, '') === '/releases';
  const [session, setSession] = useState<AdminSession>();
  const [notice, setNotice] = useState('');
  const [restoring, setRestoring] = useState(true);
  const [loggingOut, setLoggingOut] = useState(false);
  const toolbar = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = toolbar.current;
    if (!session || !element || typeof ResizeObserver === 'undefined') return;
    const measure = () => element.parentElement?.style.setProperty('--toolbar-clearance', element.offsetHeight + 22 + 'px');
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [session]);
  const expire = useCallback(() => {
    setSession(undefined);
    setNotice('登录已失效，请重新登录。');
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    const params = new URLSearchParams(location.hash.slice(1));
    if (params.has('invite') || params.has('reset')) {
      setRestoring(false);
      return;
    }
    void AdminSession.restore(expire, abort.signal).then(
      restored => { if (!abort.signal.aborted) setSession(restored); },
      () => {},
    ).finally(() => { if (!abort.signal.aborted) setRestoring(false); });
    return () => abort.abort();
  }, [expire]);
  if (restoring) return <main className="login"><p role="status">正在恢复登录状态…</p></main>;
  if (!session) return <Login onLogin={setSession} onExpired={expire} notice={notice} />;
  const logout = () => {
    if (loggingOut) return;
    setLoggingOut(true);
    void session.close().then(() => { setSession(undefined); setNotice(''); },
      () => setNotice('退出请求未成功，请重试。')).finally(() => setLoggingOut(false));
  };
  return <PageRefresh><div className="workspace">
    <LiquidGlass as="aside" className="sidebar" radius={24} opacity={.29} edgeWidth={20}><div className="brand"><img src={appIcon} className="brand-image" width={40} height={40} alt="" /><span>铸己<small>管理后台</small></span></div>
      <GlassNav entries={navigation} />
    </LiquidGlass>
    <div className="main-shell">
      <LiquidGlass as="header" ref={toolbar} className="account-bar" radius={18} opacity={.44} edgeWidth={22} strength={1.30}>
        <div className="page-tools"><CommandPalette entries={navigation} /><RefreshButton />{publishing && !releasesOpen &&
          <NavLink className="release-indicator" to="/releases">{publishing}</NavLink>}</div>
        <div className="account-tools">
          <NavLink className="account-link" to="/settings" title={session.identity.email}>
            <LiquidGlass as="span" shape="circle" className="account-avatar" aria-hidden="true" tint="#A6C8F0" opacity={.68} edgeWidth={7}>{session.identity.email.slice(0,1).toUpperCase()}</LiquidGlass>
            <span className="account-email">{session.identity.email}</span>
          </NavLink>
          <LiquidGlass as="button" shape="pill" onClick={logout} className="secondary" disabled={loggingOut} edgeWidth={9}>退出登录</LiquidGlass>
        </div>
        {notice ? <span className="account-notice" role="status">{notice}</span> : null}
      </LiquidGlass>
      <main className="content"><SearchJump /><CardWheelRouting />
        <Releases key={session.identity.id} session={session} open={releasesOpen} report={setPublishing}/>
        <Routes>
        <Route path="/" element={<Insights key="overview" session={session} mode="overview"/>}/>
        <Route path="/users" element={<Directory session={session}/>}/>
        <Route path="/users/blocked" element={<BlockedEmails session={session}/>}/>
        <Route path="/users/:id" element={<Directory session={session}/>}/>
        <Route path="/training" element={<Insights key="training" session={session} mode="training"/>}/>
        <Route path="/ai" element={<Insights key="ai" session={session} mode="ai"/>}/>
        <Route path="/challenges" element={<Challenges session={session}/>}/>
        <Route path="/operations" element={<OperationsPage session={session} />}/>
        <Route path="/releases" element={null}/>
        <Route path="/settings" element={<SettingsEntry session={session} onLogout={logout} loggingOut={loggingOut}/>}/>
        <Route path="*" element={<Navigate to="/" replace/>}/>
      </Routes></main>
    </div>
  </div></PageRefresh>;
}
