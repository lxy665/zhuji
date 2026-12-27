import { Ionicons } from '@expo/vector-icons';
import { Pressable, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { DateField, TimeField } from '@/components/DateTimeField';
import { Button, Card, Row, Screen, T, TextField } from '@/components/ui';
import { productId } from '@/lib/cloudController';
import { useCloud } from '@/lib/cloudProvider';
import { addDays, formatDateCN, formatDateFull, todayStr } from '@/lib/date';
import { errorMessage } from '@/lib/errors';
import { pickTextFile } from '@/lib/files';
import { projectShare, readCalendarShare, shareToken, type ShareAccess, type ShareCopyResult, type SharedPlan, type SlotOverride } from '@/lib/planSharing';
import { rememberShareForSignIn } from '@/lib/shareLanding';
import { useApp } from '@/lib/store';
import { font, useColors } from '@/theme';

export function ShareInbox({ incoming, onLogin, onExit }: {
  incoming?: string; onLogin: (token: string) => void; onExit?: () => void;
}) {
  const router = useRouter();
  const { account, guest, controller, workspace } = useCloud();
  const { data, ready, importCalendarShare } = useApp();
  const colors = useColors();
  const [link, setLink] = useState(incoming ?? '');
  const [access, setAccess] = useState<ShareAccess>();
  const [plan, setPlan] = useState<SharedPlan>();
  const [code, setCode] = useState<string>();
  const [day, setDay] = useState(todayStr());
  const [time, setTime] = useState('');
  const [overrides, setOverrides] = useState<Record<number, SlotOverride>>({});
  const [editSlot, setEditSlot] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [previewed, setPreviewed] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ShareCopyResult>();
  const requestId = useRef(0);
  const applying = useRef(false);
  const today = todayStr();
  const [queuedId, setQueuedId] = useState<string>();
  const [failedId, setFailedId] = useState<string>();
  const operation = useRef<{ id: string; placement: string } | undefined>(undefined);
  const queued = queuedId ? workspace?.calendarShareQueue?.[queuedId] : undefined;
  const savedResult = result ?? (queuedId ? workspace?.calendarShareReceipts?.[queuedId] : undefined);

  const openPlan = useCallback((next: SharedPlan, nextAccess?: ShareAccess, nextCode?: string) => {
    operation.current = undefined;
    setQueuedId(undefined);
    setFailedId(undefined);
    setError('');
    setPlan(next);
    setAccess(nextAccess);
    setCode(nextCode);
    setDay(next.origin ?? todayStr());
    setTime('');
    setOverrides({});
    setEditSlot(undefined);
    setPreviewed(false);
    setResult(undefined);
  }, []);

  const openLink = useCallback(async (value: string) => {
    const token = shareToken(value);
    const sequence = ++requestId.current;
    setError('');
    setPlan(undefined);
    setSaving(false);
    if (!token) { setError('请输入铸己分享链接或分享码'); return; }
    setSaving(true);
    try {
      const next = await controller.planShareRequest<ShareAccess>('preview', { token }, 'public');
      if (sequence === requestId.current) openPlan(next.plan, next, token);
    } catch (failure) {
      if (sequence === requestId.current) setError(errorMessage(failure));
    } finally { if (sequence === requestId.current) setSaving(false); }
  }, [controller, openPlan]);

  useEffect(() => {
    if (incoming) {
      setLink(incoming);
      void openLink(incoming);
    }
    return () => { requestId.current++; };
  }, [incoming, openLink]);

  async function openFile() {
    setSaving(true);
    setError('');
    try {
      const file = await pickTextFile(1_000_000);
      if (file) openPlan(readCalendarShare(file.text));
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setSaving(false); }
  }

  const usable = !!plan && (plan.kind === 'calendar' || (account && access?.permission === 'copy'));
  const placement = useMemo(() => ({ start: day, ...(time ? { first_time: time } : {}), overrides }), [day, time, overrides]);
  const preview = useMemo(() => plan && usable && safeStart(plan, day) && previewed
    ? projectShare(plan, placement, data.events, data.planning) : undefined,
  [plan, usable, day, previewed, placement, data.events, data.planning]);
  function changeSlot(index: number, change: SlotOverride) {
    setOverrides(previous => ({ ...previous, [index]: { ...previous[index], ...change } }));
    setError('');
  }

  async function copy() {
    if (applying.current || !plan || !preview || preview.conflicts.length) return;
    applying.current = true;
    setSaving(true);
    setError('');
    try {
      const signature = JSON.stringify(placement);
      if (operation.current?.placement !== signature || queued?.error) {
        operation.current = { id: productId(), placement: signature };
      }
      const id = operation.current.id;
      if (plan.kind === 'calendar' && account) {
        await controller.queueCalendarShare(plan, placement, id, failedId ?? (queued?.error ? queuedId : undefined));
        setQueuedId(id);
        setFailedId(undefined);
      } else {
        const saved = plan.kind === 'goal'
          ? await controller.planShareRequest<ShareCopyResult>('copy', { ...placement, token: code, operation_id: id }, 'write')
          : await importCalendarShare(plan, placement);
        setResult(saved);
      }
    } catch (failure) { setError(errorMessage(failure)); }
    finally { applying.current = false; setSaving(false); }
  }

  return <Screen edges={onExit ? ['top', 'bottom'] : undefined} bottomPadding={24}>
    <Card style={{ gap: 10 }}>
      <TextField label="分享链接或分享码" placeholder="粘贴铸己的分享链接" value={link} onChangeText={setLink} editable={!saving}
        autoCapitalize="none" autoCorrect={false} />
      <Row style={{ flexWrap: 'wrap' }}>
        <Button title="打开链接" disabled={saving || !link.trim()} onPress={() => void openLink(link)} />
        {account || guest ? <Button title="选择计划文件" variant="secondary" disabled={saving} onPress={() => void openFile()} /> : null}
      </Row>
      {!plan && error ? <T selectable color={colors.danger}>{error}</T> : null}
      {onExit ? <Button title="进入铸己" variant="ghost" disabled={saving} onPress={onExit} /> : null}
    </Card>
    {workspace?.calendarShareQueue && Object.keys(workspace.calendarShareQueue).length ? <Card style={{ gap: 8 }}>
      <T weight="700">日历导入状态</T>
      {Object.entries(workspace.calendarShareQueue).map(([id, job]) => <Card key={id} style={{ gap: 6 }}>
        <T size={font.small}>{job.plan.title} · {job.plan.sessions.length} 场</T>
        <T size={font.small} color={job.error ? colors.danger : colors.textSecondary}>{job.error ?? '已保存到待同步，联网后会加入日历。'}</T>
        {job.error ? <Row style={{ flexWrap: 'wrap' }}>
          <Button title="调整导入安排" compact variant="secondary" onPress={() => {
            openPlan(job.plan); setFailedId(id); setDay(job.placement.start); setTime(job.placement.first_time ?? '');
            setOverrides(job.placement.overrides ?? {}); setPreviewed(true);
          }} />
          <Button title="移除待同步导入" compact variant="ghost" onPress={() => {
            void controller.removeFailedCalendarShare(id).catch(failure => setError(errorMessage(failure)));
          }} />
        </Row> : null}
      </Card>)}
    </Card> : null}
    {plan ? <>
      <Card style={{ gap: 10 }}>
        <T size={font.h3} weight="700">{plan.title}</T>
        <T color={colors.textSecondary}>{plan.sessions.length} 场训练{access ?
          (access.permission === 'copy' ? ' · 允许复制' : ' · 仅预览') : ''}</T>
        {plan.sessions.map((session, index) => <Card key={index} style={{ gap: 4 }}>
          <T weight="600">{session.name}</T>
          <T size={font.small} color={colors.textSecondary}>第 {session.offset + 1} 天 · {session.startTime} · {session.durationMin} 分钟</T>
          {session.items.map((action, ordinal) => <T key={ordinal} size={font.small}>
            {action.action} · {action.sets} 组{action.mode === 'time' ? ' × ' + action.targetSec + ' 秒' :
              action.reps ? ' × ' + action.reps + ' 次' : ''}{action.weightKg != null ? ' · ' + action.weightKg + ' kg' : ''}
          </T>)}
        </Card>)}
        {plan.kind === 'goal' && !account && access?.permission === 'copy' && code ?
          <Button title="登录后复制到我的计划" onPress={() => onLogin(code)} /> : null}
      </Card>
      {savedResult ? <Card style={{ gap: 9 }}>
        <T weight="700">{'已加入 ' + savedResult.count + ' 场训练'}</T>
        <Button title={savedResult.goal_id ? '查看我的训练目标' : '查看日历'} onPress={() => {
          if (savedResult.goal_id) router.replace({ pathname: '/arrange', params: { id: savedResult.goal_id } });
          else router.replace('/calendar');
        }} />
        {plan ? <Button title="再加入一份" variant="secondary" onPress={() => openPlan(plan, access, code)} /> : null}
      </Card> : queued && !queued.error ? null : usable ? <Card style={{ gap: 10 }}>
        <T size={font.h3} weight="700">安排到我的日历</T>
        <DateField label="开始日期" value={day} minDate={plan.kind === 'goal' ? today : undefined}
          onChange={value => { setDay(value); setOverrides({}); setEditSlot(undefined); setPreviewed(false); setError(''); }} disabled={saving} />
        <TimeField label="统一平移时间（选填）" value={time} clearable
          onChange={value => { setTime(value); setPreviewed(false); setError(''); }} disabled={saving} />
        <T size={font.small} color={colors.textSecondary}>改时间时，按首场的时间差平移其余场次。</T>
        <Button title="预览我的日历" disabled={!ready || saving || !safeStart(plan, day)} onPress={() => {
          setError(''); setPreviewed(true);
        }} />
        {!safeStart(plan, day) ? <T color={colors.danger}>请选择有效的开始日期。</T> : null}
        {preview ? <>
          {plan.sessions.map((session, index) => {
            const slot = preview.slots.find(item => item.index === index);
            const start = slot?.date ?? overrides[index]?.date ?? addDays(day, session.offset);
            const expanded = editSlot === index;
            const clock = slot?.time ?? '待调整';
            const dateText = start.slice(0, 4) === day.slice(0, 4) ? formatDateCN(start) : formatDateFull(start);
            return <View key={index} style={{ borderTopWidth: 1, borderTopColor: colors.border }}>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded, disabled: saving }}
                accessibilityLabel={formatDateFull(start) + ' ' + clock + ' ' + session.name + (expanded ? ' 收起' : ' 展开调整')}
                disabled={saving} onPress={() => setEditSlot(expanded ? undefined : index)}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, opacity: pressed ? .65 : 1 })}>
                <T size={font.small} numberOfLines={1} weight="600" style={{ flexShrink: 1 }}>{dateText} {clock}</T>
                <T size={font.small} numberOfLines={1} style={{ flex: 1 }} color={colors.textSecondary}>{session.name}</T>
                <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={colors.primary} />
              </Pressable>
              {expanded ? <View style={{ gap: 10, paddingBottom: 8 }}>
                <T weight="600">{session.name}</T>
                <DateField label="日期" value={start} minDate={day} disabled={saving}
                  onChange={date => changeSlot(index, { date })} />
                <TimeField label="时间" value={slot?.time ?? session.startTime} disabled={saving}
                  onChange={time => changeSlot(index, { time })} />
              </View> : null}
            </View>;
          })}
          {preview.conflicts.map((conflict, index) => <T key={index} color={colors.danger}>{conflict}</T>)}
          {preview.conflicts.length ? <T size={font.small}>可以调整整份计划的开始日期，也可以调整发生冲突的场次。</T> : null}
          <Button title={saving ? '正在保存…' : '确认加入我的日历'} disabled={saving || !!preview.conflicts.length}
            onPress={() => void copy()} />
        </> : null}
        {error ? <T selectable color={colors.danger}>{error}</T> : null}
      </Card> : null}
    </> : null}
  </Screen>;
}

function safeStart(plan: SharedPlan, day: string) {
  return day >= (plan.kind === 'goal' ? todayStr() : '1900-01-01') && day <= addDays(todayStr(), 730);
}

export default function ReceiveShareScreen() {
  const { token } = useLocalSearchParams<{ token?: string }>();
  const router = useRouter();
  return <ShareInbox incoming={token} onLogin={code => {
    rememberShareForSignIn(code);
    router.push('/cloud');
  }} />;
}
