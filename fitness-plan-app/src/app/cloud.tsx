import { AccountSheet, EmailLine } from '@/components/AccountSheet';
import { errorMessage } from '@/lib/errors';
import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useRef, useState } from 'react';
import { BackHandler, Image, Pressable, StyleSheet, View } from 'react-native';

import { GlassHighlight } from '@/components/GlassDecor';
import { Button, Card, Screen, Segmented, T, TextField } from '@/components/ui';
import { ApiError } from '@/lib/cloudApi';
import { useCloud } from '@/lib/cloudProvider';
import type { EventPayload, SectionKind } from '@/lib/cloudState';
import { confirmDialog } from '@/lib/dialog';
import { passwordLengthError, passwordPolicyError, passwordPolicyHint } from '@/lib/passwordPolicy';
import { useApp } from '@/lib/store';
import { font, radius, space, useColors } from '@/theme';

const CODE_COOLDOWN_MS = 60_000;

function trainingSummary(event: EventPayload | null | undefined) {
  if (!event) return '无训练记录（已删除或尚未创建）';
  const formatStatus = { pending: '待训练', done: '已完成', partial: '部分完成', skipped: '已跳过' };
  const head = `${event.date} ${event.workout.startTime}  ${event.workout.name} · ${formatStatus[event.status]}`;
  const items = event.workout.items.map((item) => {
    const actual = event.actuals?.[item.id];
    const planned = item.mode === 'time' ? `${item.targetSec} 秒` : `${item.reps ?? '–'} 次`;
    const logged = actual
      ? `，实际 ${actual.sets} 组${actual.reps != null ? ` × ${actual.reps} 次` : ''}${actual.seconds != null ? ` / ${actual.seconds} 秒` : ''}${actual.weightKg != null ? ` / ${actual.weightKg} kg` : ''}`
      : '';
    return `${item.action} · 计划 ${item.sets} 组 × ${planned}${item.weightKg != null ? ` / ${item.weightKg} kg` : ''}${logged}`;
  });
  return [head, ...items].join('\n');
}

export default function CloudScreen({ requireEntry = false }: { requireEntry?: boolean }) {
  const cloud = useCloud();
  useEffect(() => () => cloud.controller.cancelAdd(), [cloud.controller]);
  const { data, guestData, guestHasData } = useApp();
  const c = useColors();
  const [switching, setSwitching] = useState(false);
  const [email, setEmail] = useState(cloud.adding ? cloud.suggestedEmail ?? '' : cloud.account?.email ?? '');
  useEffect(() => {
    if (cloud.adding && cloud.suggestedEmail) setEmail(cloud.suggestedEmail);
  }, [cloud.adding, cloud.suggestedEmail]);
  const [password, setPassword] = useState('');
  const [page, setPage] = useState<'login' | 'register' | 'password-reset'>('login');
  const registering = page === 'register';
  const resetting = page === 'password-reset';
  const [loginMode, setLoginMode] = useState<'password' | 'code'>('password');
  const requiresCode = page !== 'login' || loginMode === 'code';
  const [code, setCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [sentUntil, setSentUntil] = useState<Record<string, number>>({});
  const [sentScope, setSentScope] = useState('');
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const actionPending = useRef(false);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');

  const codeScope = (address: string) => [address.trim().toLowerCase(), page].join(' ');
  const currentScope = codeScope(email);
  const codeDeadline = sentUntil[currentScope] ?? 0;
  const secondsLeft = Math.max(0, Math.ceil((codeDeadline - now) / 1000));

  useEffect(() => {
    if (!codeDeadline) return;
    const update = () => {
      const time = Date.now();
      setNow(time);
      if (time >= codeDeadline) clearInterval(timer);
    };
    const timer = setInterval(update, 1000);
    update();
    return () => clearInterval(timer);
  }, [codeDeadline]);

  const run = async (action: () => Promise<void>) => {
    if (actionPending.current) return;
    actionPending.current = true;
    setBusy(true);
    setMessage('');
    setNotice('');
    try { await action(); }
    catch (error) { setMessage(errorMessage(error)); }
    finally { actionPending.current = false; setBusy(false); }
  };

  const sendCode = () => void run(async () => {
    if (!email.trim()) throw new Error('请输入邮箱');
    if (Date.now() < codeDeadline) return;
    setSendingCode(true);
    try {
      await cloud.controller.sendEmailCode(email, page);
      setSentScope(currentScope);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 429)) throw error;
      setMessage(error.message);
    } finally {
      setSendingCode(false);
    }
    const issuedAt = Date.now();
    setNow(issuedAt);
    setSentUntil((previous) => ({ ...previous, [currentScope]: issuedAt + CODE_COOLDOWN_MS }));
  });

  const login = () => void run(async () => {
    if (!email.trim()) throw new Error('请输入邮箱');
    if (registering || loginMode === 'password') {
      if (!password) throw new Error('请输入密码');
      const invalidPassword = registering ? passwordPolicyError(password) : passwordLengthError(password);
      if (invalidPassword) throw new Error(invalidPassword);
    }
    if (requiresCode && !/^\d{6}$/.test(code)) throw new Error('请输入 6 位邮箱验证码');
    await cloud.controller.login(email, !registering && loginMode === 'code'
      ? { code }
      : { password, registrationCode: registering ? code : undefined });
    setPassword('');
    setCode('');
    setShowPassword(false);
    setPage('login');
  });

  const resetPassword = () => void run(async () => {
    if (!email.trim()) throw new Error('请输入邮箱');
    if (!/^\d{6}$/.test(code)) throw new Error('请输入 6 位邮箱验证码');
    const invalidPassword = passwordPolicyError(password);
    if (invalidPassword) throw new Error(invalidPassword);
    await cloud.controller.resetPassword(email, code, password);
    openPage('login');
    setNotice('密码已重置，请使用新密码登录。');
  });

  const logout = () => void run(async () => {
    const ok = await confirmDialog('退出账号', '这个账号的待同步记录会保存在本机，重新登录后继续。');
    if (ok) await cloud.controller.logout();
  });

  const changeLoginMode = (mode: typeof loginMode) => {
    if (mode === loginMode) return;
    setLoginMode(mode);
    setPassword('');
    setShowPassword(false);
    setCode('');
    setMessage('');
    setNotice('');
  };

  const openPage = (next: typeof page) => {
    setPage(next);
    setLoginMode('password');
    setPassword('');
    setShowPassword(false);
    setCode('');
    setMessage('');
    setNotice('');
  };

  const replaceFromGuest = () => void run(async () => {
    if (!guestHasData) throw new Error('本机没有可覆盖的游客数据');
    const stamp = cloud.controller.planningStamp();
    const knownGoals = await cloud.controller.goals<{title:string}[]>();
    const names = [...new Set([...knownGoals.map(goal=>goal.title), ...data.planning.map(goal=>goal.goal?.title ?? goal.profile?.title ?? '未命名目标')])];
    const text = `邮箱账号现有 ${data.events.length} 条训练、${data.planning.length} 个目标将被替换。游客有 ${guestData.events.length} 条训练、${guestData.planning.length} 个目标。训练模板、动作库、已校准热量、可同步设置、AI 对话、建议和导入的调整记录也会替换。`
      + (names.length ? '\n将替换的目标：' + names.join('、') : '');
    if (!await confirmDialog('用本机游客数据覆盖此账号', text, '确认覆盖并同步')) return;
    await cloud.controller.replaceWorkspace(guestData, stamp);
    setNotice('已覆盖并同步游客数据');
  });

  useEffect(() => {
    if (page === 'login' || (cloud.account && !cloud.needsLogin && !cloud.adding)) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!busy) openPage('login');
      return true;
    });
    return () => subscription.remove();
  }, [page, busy, cloud.account, cloud.needsLogin, cloud.adding]);

  const entries = Object.entries(cloud.workspace?.entries ?? {});
  const pending = entries.filter(([, item]) => item.pending).length;
  const conflicts = entries.filter(([, item]) => item.conflict || item.error);
  const choice = (key: string, local: boolean) => void (async () => {
    const ok = await confirmDialog(local ? '提交本机版本' : '采用云端版本',
      local ? '将按照当前云端版本号重新提交本机更改。' : '将丢弃这条记录未同步的本机更改。');
    if (ok) cloud.controller.resolve(key, local);
  })();

  if (!cloud.account || cloud.needsLogin || cloud.adding) {
    const sendDisabled = busy || secondsLeft > 0;
    const passwordToggleLabel = showPassword ? '隐藏密码' : '显示密码';
    const passwordField = (
      <TextField label={resetting ? '新密码' : '密码'} accessibilityLabel={resetting ? '新密码' : '密码'}  value={password} onChangeText={setPassword}
        secureTextEntry={!showPassword} autoComplete={(registering || resetting) ? 'new-password' : 'current-password'}
        autoCapitalize="none" autoCorrect={false} placeholder={(registering || resetting) ? '请输入新密码' : '请输入密码'} editable={!busy}
        trailing={
          <Pressable accessibilityRole="button" accessibilityLabel={passwordToggleLabel}
            onPress={() => setShowPassword(!showPassword)} style={[styles.passwordToggle, c.glass.optics && {
              backgroundColor: c.glass.surface, borderColor: c.glass.edge, borderWidth: 1,
              borderRadius: radius.pill, alignItems: 'center',
            }]}>
            {c.glass.optics ? <GlassHighlight pill /> : null}
            <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={21} color={c.textSecondary} />
          </Pressable>
        } />
    );
    return (
      <>
      <Screen edges={requireEntry ? ['top', 'bottom'] : ['bottom']} bottomPadding={space.lg} contentStyle={styles.authScreen}>
        <View style={styles.authHeader}>
          <Image source={require('../../assets/images/icon.png')} style={styles.brandMark} />
          {cloud.adding && !!cloud.suggestedEmail && <T color={c.textSecondary}>快捷登录已失效，请重新验证。</T>}
          <T size={32} weight="700">{resetting ? '找回密码' : registering ? '创建账号' : '登录铸己'}</T>
          <T color={c.textSecondary} style={styles.centerText}>
            {resetting ? '使用注册邮箱设置新密码' : cloud.sessionReplaced ? '此账号已在另一台设备登录，请重新登录' : cloud.needsLogin ? '请重新登录以继续同步' : registering ? '验证邮箱，开启你的训练记录' : '随时查看训练计划和进度'}
          </T>
        </View>

        {page === 'login' ? (
          <Segmented options={[{ label: '密码登录', value: 'password' }, { label: '验证码登录', value: 'code' }]}
            value={loginMode} onChange={changeLoginMode} disabled={busy} />
        ) : null}

        <Card style={styles.authCard}>
          <TextField label="邮箱" accessibilityLabel="邮箱"  value={email} onChangeText={setEmail}
            keyboardType="email-address" autoComplete="email" autoCapitalize="none" autoCorrect={false}
            placeholder="请输入邮箱地址" editable={!busy} />
          {!resetting && (registering || loginMode === 'password') ? passwordField : null}
          {requiresCode ? (
            <>
              <TextField label="邮箱验证码" accessibilityLabel="邮箱验证码"  value={code} onChangeText={setCode}
                placeholder="6 位数字" keyboardType="number-pad" autoComplete="one-time-code" maxLength={6} editable={!busy}
                trailing={
                  <Pressable accessibilityRole="button" aria-disabled={sendDisabled} accessibilityState={{ disabled: sendDisabled }}
                    disabled={sendDisabled} onPress={sendCode}
                    style={({ pressed }) => [styles.sendCode, {
                      backgroundColor: sendDisabled ? c.glass.optics?.disabledFill ?? c.cardAlt : c.glass.optics?.selectedFill ?? c.primarySoft,
                      borderColor: sendDisabled ? c.border : c.glass.optics?.selectedEdge ?? c.primarySoft,
                      borderRadius: c.glass.optics ? radius.pill : radius.sm,
                      opacity: pressed ? 0.75 : 1,
                    }]}>
                    {c.glass.optics ? <GlassHighlight pill strong={!sendDisabled} /> : null}
                    <T size={font.small} weight="600" color={sendDisabled ? c.textSecondary : c.primary}
                      style={styles.countdownText}>
                      {sendingCode ? '发送中…' : secondsLeft > 0 ? secondsLeft + ' 秒后重发' : sentScope === currentScope ? '重新发送' : '发送验证码'}
                    </T>
                  </Pressable>
                } />
              {sentScope === currentScope ? (
                <T size={font.small} color={c.textSecondary}>
                  {resetting ? '如果该邮箱可用于找回密码，请查收重置验证码。' : registering ? '验证码已发送，10 分钟内有效。' : '请在邮箱中查看登录验证码。'}
                </T>
              ) : null}
            </>
          ) : null}
          {resetting ? passwordField : null}
          {registering || resetting ? <T size={font.small} color={c.textSecondary}>{passwordPolicyHint}</T> : null}
          {message ? <View accessibilityRole="alert"><T color={c.danger}>{message}</T></View> : null}
          {!message && !cloud.account && cloud.message ? <T color={c.textSecondary}>{cloud.message}</T> : null}
          {notice ? <View accessibilityLiveRegion="polite"><T color={c.primary}>{notice}</T></View> : null}
          <Button title={resetting ? '重置密码' : registering ? '创建账号' : '登录'}
            onPress={resetting ? resetPassword : login} disabled={busy} style={styles.submit} />
          {page === 'login' && loginMode === 'password' ? (
            <Button title="忘记密码？" variant="ghost" compact disabled={busy}
              onPress={() => openPage('password-reset')} />
          ) : null}
        </Card>

        {page === 'login' && !cloud.adding && !!cloud.saved?.length &&
          <Button disabled={busy || cloud.syncing} variant="secondary" title="切换账号" onPress={() => setSwitching(true)}/>}
        <View style={styles.authFooter}>
          {requireEntry && !cloud.account && !resetting ? (
            <Button title="以游客身份使用" variant="ghost" compact disabled={busy}
              onPress={() => void run(() => cloud.controller.continueAsGuest())} />
          ) : null}
          {resetting ? (
            <Button title="返回登录" variant="ghost" compact disabled={busy} onPress={() => openPage('login')} />
          ) : cloud.account && !cloud.adding ? (
            <Button title="退出当前账号" variant="ghost" compact disabled={busy} onPress={logout} />
          ) : (
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => openPage(registering ? 'login' : 'register')} style={styles.switchPage}>
              <T color={c.textSecondary}>{registering ? '已有账号？' : '没有账号？'}</T>
              <T color={c.primary} weight="600">{registering ? '返回登录' : '立即注册'}</T>
            </Pressable>
          )}
        </View>
      </Screen>
      <AccountSheet open={switching} close={() => setSwitching(false)}
        onLogin={() => { openPage('login'); setEmail(cloud.controller.getSnapshot().suggestedEmail ?? ''); }} />
      </>
    );
  }

  return (
    <Screen contentStyle={{ gap: space.md }}>
      {cloud.account ? (
        <Card style={{ gap: space.sm }}>
          <EmailLine email={cloud.account.email} />
          <T color={c.textSecondary}>{cloud.needsLogin ? '登录已失效，待同步修改保存在本机' : `待上传 ${pending} 条 · 待处理 ${conflicts.length} 条`}</T>
          {cloud.message ? <T color={c.textSecondary}>{cloud.message}</T> : null}
          <Button title={cloud.syncing ? '正在同步' : '立即同步'} disabled={cloud.syncing || cloud.needsLogin || busy}
            onPress={() => void cloud.controller.synchronize()} />
          <Button title="用本机游客数据覆盖此账号" variant="secondary" disabled={!guestHasData || busy || cloud.syncing}
            onPress={replaceFromGuest} />

        </Card>
      ) : null}
      {message ? <T color={c.danger}>{message}</T> : null}
      {notice ? <T color={c.success}>{notice}</T> : null}
      {Object.entries(cloud.workspace?.sections ?? {}).filter(([, section]) => section.conflict).map(([kind]) => (
        <Card key={kind} style={{ gap: space.sm }}>
          <T color={c.danger}>另一台设备也修改了这个分类，请选择保留的版本。</T>
          <T>{({ settings: '设置', chat: 'AI 对话', suggestions: 'AI 建议', templates: '训练模板', library: '动作库', planning: '训练目标', localReplans: '导入的调整记录' } as const)[kind as SectionKind]}</T>
          <Button title="保留本机版本" onPress={() => cloud.controller.resolveSection(kind as SectionKind, true)} />
          <Button title="使用云端版本" variant="secondary" onPress={() => cloud.controller.resolveSection(kind as SectionKind, false)} />
        </Card>
      ))}
      {conflicts.map(([key, entry]) => (
        <Card key={key} style={{ gap: space.sm }}>
          <T color={c.danger} weight="700">{entry.conflict ? '版本冲突' : entry.error}</T>
          <T weight="700">本机修改</T>
          <T>{trainingSummary(entry.desired)}</T>
          <T weight="700">{`云端版本 ${entry.remote?.version ?? '–'}`}</T>
          <T>{trainingSummary(entry.remote?.event)}</T>
          <Button title={entry.conflict ? '采用本机修改' : '重试上传'} onPress={() => choice(key, true)} />
          <Button title="采用云端版本" variant="secondary" onPress={() => choice(key, false)} />
        </Card>
      ))}
    </Screen>
  );
}


const styles = StyleSheet.create({
  authScreen: { flexGrow: 1, width: '100%', maxWidth: 480, alignSelf: 'center', paddingTop: space.xl, gap: space.lg },
  authHeader: { alignItems: 'center', gap: space.sm, marginBottom: space.xs },
  brandMark: { width: 64, height: 64, borderRadius: radius.lg, marginBottom: space.xs },
  centerText: { textAlign: 'center' },
  authCard: { gap: space.lg, borderRadius: radius.xl, padding: space.lg },
  passwordToggle: { minWidth: 44, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center' },
  sendCode: { minHeight: 36, minWidth: 104, borderRadius: radius.sm, borderWidth: 1,
    paddingHorizontal: space.sm, alignItems: 'center', justifyContent: 'center' },
  countdownText: { fontVariant: ['tabular-nums'] },
  submit: { marginTop: space.xs, minHeight: 48, borderRadius: radius.lg },
  authFooter: { marginTop: 'auto', alignItems: 'center', gap: space.xs },
  switchPage: { justifyContent: 'center', alignItems: 'center', flexDirection: 'row', gap: space.xs, minHeight: 44 },
});
