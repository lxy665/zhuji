import { PlanComparisonPanel } from '@/components/PlanComparisonPanel';
import { DateField, TimeField } from '@/components/DateTimeField';
import { useCallback, useRef, useState } from 'react';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Keyboard } from 'react-native';

import { Button, Card, Chip, Row, Screen, T, TextField } from '@/components/ui';
import { useCloud } from '@/lib/cloudProvider';
import { comparisonUnavailable, productId } from '@/lib/cloudController';
import { addDays, formatDateFull } from '@/lib/date';
import { notify } from '@/lib/dialog';
import { errorMessage } from '@/lib/errors';
import { clock } from '@/lib/planning';
import { buildLocalReplan, compareLocalRevision, planningDay, triggerNames, unstarted, windowDays,
  type FeedbackKind, type LocalReplan, type ReplanComparison, type ReplanAction, type ReplanInput, type ReplanView } from '@/lib/replanning';
import { useApp } from '@/lib/store';
import { font, space, useColors } from '@/theme';

const names = ['一', '二', '三', '四', '五', '六', '日'];
const statuses: Record<ReplanView['status'], string> = {
  pending: '待确认', no_change: '无需调整', infeasible: '需要调整条件', timeout: '求解超时',
  accepted: '已接受', rejected: '已拒绝', undone: '已撤销',
};
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export default function ReplanScreen() {
  const { id, eventId, kind: incoming } = useLocalSearchParams<{ id: string; eventId?: string; kind?: string }>();
  const { data, ready, changeLocalReplan } = useApp();
  const cloud = useCloud();
  const c = useColors();
  const today = planningDay();
  const goal = data.planning.find(item => item.id === id);
  const initial = (incoming && Object.hasOwn(triggerNames, incoming) ? incoming : 'fatigue') as FeedbackKind;
  const [kind, setKind] = useState<FeedbackKind>(initial);
  const [source, setSource] = useState(eventId);
  const [notes, setNotes] = useState('');
  const [days, setDays] = useState<number[]>();
  const [from, setFrom] = useState<string>();
  const [to, setTo] = useState<string>();
  const [deadline, setDeadline] = useState('');
  const [formOpen, setFormOpen] = useState<boolean | undefined>(eventId || incoming ? true : undefined);
  const [cloudRows, setCloudRows] = useState<ReplanView[]>([]);
  const [selected, setSelected] = useState<string>();
  const [comparison, setComparison] = useState<{ revision: string; report: ReplanComparison; selected: string }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const lastInput = useRef<{ key: string; id: string } | undefined>(undefined);
  const isCloud = !!cloud.account;

  const refresh = useCallback(async () => {
    if (isCloud && id) {
      const { items } = await cloud.controller.rollingReplan<{ items: ReplanView[] }>(id);
      setCloudRows(items);
    }
  }, [cloud.controller, id, isCloud]);
  useFocusEffect(useCallback(() => {
    if (!isCloud || !goal?.goal) return;
    let active = true;
    void refresh().catch(failure => { if (active) setError(errorMessage(failure)); });
    return () => { active = false; };
  }, [refresh, isCloud, Boolean(goal?.goal)]));

  async function execute(work: () => Promise<void>, undo = false) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (failure) {
      const message = errorMessage(failure);
      if (undo) notify('无法撤销', message);
      else setError(message);
    }
    finally { working.current = false; setBusy(false); }
  }

  if (!ready) return <Screen><T>正在读取训练目标…</T></Screen>;
  if (!goal?.goal) return <Screen><T>请先确认训练计划，再提交反馈。</T></Screen>;

  const original = goal.goal;
  const weeklyDays = days ?? original.availability.weekdays;
  const fromTime = from ?? original.availability.start_time.slice(0, 5);
  const toTime = to ?? original.availability.end_time.slice(0, 5);
  const events = data.events.filter(event => goal.eventIds.includes(event.id));
  const replaced = new Set(goal.tasks.filter(task => goal.eventIds.includes(task.id)).map(task => task.replacementFor));
  const sourceEvents = events.filter(event => kind === 'partial' ? event.status === 'partial'
    : kind === 'missed' ? !replaced.has(event.id) && event.date <= today && (event.status === 'skipped' || (event.date < today && unstarted(event)))
    : kind === 'fatigue' && (event.status === 'done' || event.status === 'partial'));
  sourceEvents.sort((a,b) => b.date.localeCompare(a.date));
  const needsSource = kind === 'missed' || kind === 'partial';
  const localRows = (data.localReplans ?? []).filter(revision => revision.goalId === id);
  const importedIds = new Set(isCloud ? localRows.map(row => row.id) : []);
  const rows: ReplanView[] = isCloud ? [...cloudRows, ...localRows] : localRows;
  const pending = rows.reduce<ReplanView | undefined>((latest, row) =>
    !importedIds.has(row.id) && row.status === 'pending' && (!latest || row.version > latest.version) ? row : latest, undefined);
  const current = selected ? rows.find(row => row.id === selected) : pending;
  const editing = (formOpen ?? !current) && goal.status === 'active';
  const imported = !!current && importedIds.has(current.id);
  const compared = current && comparison?.revision === current.id ? comparison : undefined;
  const candidate = compared?.report.candidates.find(item => item.id === compared.selected);
  const canCompare = !editing && !imported && current?.can_compare && ['pending', 'no_change'].includes(current.status);
  const displayedChanges = canCompare && candidate ? candidate.changes : current?.changes ?? [];
  const actionable = !editing && !imported && current &&
    (canCompare && candidate ? candidate.actionable : current.status === 'pending');
  const blocked = busy || goal.status !== 'active' || (needsSource && !sourceEvents.some(event => event.id === source));
  const inputHint = kind === 'availability' ? (
    !weeklyDays.length ? '请至少选择一个训练日。' :
    !timePattern.test(fromTime) || !timePattern.test(toTime) ? '请按 24 小时制填写时间，例如 19:00。' :
    clock(toTime) - clock(fromTime) < original.availability.minutes_per_session
      ? '请把时段设在同一天内，并留出至少 ' + original.availability.minutes_per_session + ' 分钟。' : ''
  ) : kind === 'deadline' ? (
    !deadline ? '请选择新的结束日期。' :
    deadline < original.start_date ? '结束日期不能早于目标开始日期 ' + formatDateFull(original.start_date) + '。' : ''
  ) : '';
  const previousWindowMessage = current?.message === '目标结束日期以内没有未来训练窗口。请延长目标期限后再试。';
  const issue = current?.issue ?? (previousWindowMessage && current
    ? current.first > addDays(planningDay(new Date(current.created_at)), windowDays) ? 'before_window' : 'past_deadline'
    : undefined);
  const message = previousWindowMessage && current
    ? issue === 'before_window'
      ? '目标将于' + formatDateFull(current.first) + '开始，最早可在' + formatDateFull(addDays(current.first, -windowDays)) + '预览调整。'
      : '当时的目标期限截至' + formatDateFull(current.last) + '。如当前期限已到，可调整结束日期后再预览。'
    : current?.message;
  const selectKind = (next: FeedbackKind) => { setKind(next); setSource(undefined); setFormOpen(true); setError(''); };

  function put(row: ReplanView) {
    setCloudRows(items => [row, ...items.filter(item => item.id !== row.id)].sort((a, b) => b.version - a.version));
  }

  function submit() {
    if (blocked || !!inputHint) return;
    const fields: Omit<ReplanInput, 'id'> = { goal_id: id, kind, notes: notes.trim(),
      event_id: sourceEvents.some(event => event.id === source) ? source : undefined };
    if (kind === 'availability') {
      const previous = original.availability;
      fields.availability = { ...previous, weekdays: weeklyDays, start_time: fromTime, end_time: toTime,
        sessions_per_week: Math.min(weeklyDays.length, previous.sessions_per_week) };
    }
    if (kind === 'deadline') fields.deadline = deadline;
    const key = JSON.stringify(fields);
    const attempt = lastInput.current?.key === key ? lastInput.current.id : productId();
    lastInput.current = { key, id: attempt };
    Keyboard.dismiss();
    void execute(async () => {
      const input = { ...fields, id: attempt };
      if (isCloud) put(await cloud.controller.rollingReplan<ReplanView>('preview', input));
      else await changeLocalReplan(buildLocalReplan(input, data, productId));
      setSelected(attempt);
      setFormOpen(false);
      lastInput.current = undefined;
    });
  }

  function compareOptions() {
    if (!current || !canCompare) return;
    Keyboard.dismiss();
    void execute(async () => {
      const report = await (isCloud
        ? cloud.controller.rollingReplan<ReplanComparison>(id + '/' + current.id + '/compare', {})
        : compareLocalRevision(current as LocalReplan, data, [])).catch(error => {
        if (comparisonUnavailable(error)) return { candidates: [], status: 'fallback', elapsed_ms: 0 } satisfies ReplanComparison;
        throw error;
      });
      setComparison({ revision: current.id, report, selected: 'default' });
    });
  }

  function decide(row: ReplanView, action: ReplanAction) {
    const chosen = action === 'accept' && canCompare ? candidate : undefined;
    void execute(async () => {
      if (isCloud) {
        const result = await cloud.controller.rollingReplan<ReplanView>(id + '/' + row.id + '/' + action,
          chosen ? { candidate_id: chosen.id, candidate_token: compared?.report.token } : {});
        if (action === 'undo') {
          const undone = new Set(result.undone_ids ?? [result.id]);
          const lastAction = result.actions.at(-1);
          setCloudRows(items => items.map(item => item.id === result.id ? result :
            undone.has(item.id) && item.status !== 'undone' && lastAction ? {
              ...item, status: 'undone', actions: [...item.actions, lastAction],
            } : item));
        } else put(result);
      } else await changeLocalReplan(row as LocalReplan, action, chosen);
      setComparison(undefined);
      setSelected(row.id);
      setFormOpen(false);
    }, action === 'undo');
  }

  const decisionBar = actionable ? (
    <Card style={{ marginHorizontal: space.lg, marginTop: space.sm, marginBottom: space.sm, padding: space.sm }}>
      <Row>
        <Button title="拒绝调整" variant="secondary" disabled={busy} onPress={() => decide(current, 'reject')} />
        <Button title={displayedChanges.length ? "接受并更新日历" : "接受并更新目标"} style={{ flex: 1 }} disabled={busy} onPress={() => decide(current, 'accept')} />
      </Row>
    </Card>
  ) : undefined;

  return <Screen footer={decisionBar} bottomPadding={space.lg}>
    <Card style={{ gap: 6 }}>
      <T size={font.h3} weight="700">{original.title}</T>
      <T color={c.textSecondary} size={font.small}>默认检查 {formatDateFull(addDays(today,1))} 至 {formatDateFull(addDays(today,windowDays))} 的未来训练。已开始、有实际记录和窗口外的场次保留。</T>
    </Card>
    {goal.status !== 'active' ? <T color={c.textSecondary}>恢复进行中状态后可生成新建议。历史版本仍可查看。</T> : null}
    {editing ? <Card style={{ gap: 10 }}>
      <T weight="700">这次为什么要调整？</T>
      <Row style={{ flexWrap: 'wrap' }}>
        {(Object.entries(triggerNames) as [FeedbackKind, string][]).map(([value, title]) => (
          <Chip key={value} label={title} active={kind === value} onPress={() => selectKind(value)} />
        ))}
      </Row>
      {needsSource || (kind === 'fatigue' && sourceEvents.length) ? <>
        <T size={font.small} color={c.textSecondary}>{needsSource ? '选择对应训练' : '选择最疲劳的一场（选填）'}</T>
        {sourceEvents.length ? <Row style={{ flexWrap: 'wrap' }}>{sourceEvents.slice(0, 12).map(event => (
          <Chip key={event.id} label={formatDateFull(event.date) + ' ' + event.workout.name} active={source === event.id}
            onPress={() => setSource(event.id)} />
        ))}</Row> : <T size={font.small} color={c.textSecondary}>这个目标暂时没有符合条件的场次，可选择其他反馈类型。</T>}
      </> : null}
      {kind === 'availability' ? <>
        <T size={font.small} color={c.textSecondary}>选择能训练的日期和时段</T>
        <Row style={{ flexWrap: 'wrap' }}>{names.map((name, index) => <Chip key={name} label={'周' + name}
          active={weeklyDays.includes(index+1)} onPress={() => setDays(weeklyDays.includes(index+1)
            ? weeklyDays.filter(day => day !== index+1) : [...weeklyDays,index+1].sort())} />)}</Row>
        <Row><TimeField label="最早开始" value={fromTime} onChange={setFrom} style={{ flex: 1 }} />
          <TimeField label="最晚结束" value={toTime} onChange={setTo} style={{ flex: 1 }} /></Row>
      </> : null}
      {kind === 'deadline' ? <DateField label="新的结束日期" value={deadline} minDate={original.start_date} onChange={setDeadline} /> : null}
      <TextField label="补充说明（选填）" value={notes} onChangeText={setNotes} maxLength={600} />
      {inputHint ? <T size={font.small} color={c.textSecondary}>{inputHint}</T> : null}
      <Button title={busy ? '正在处理…' : '预览训练调整'} disabled={blocked || !!inputHint} onPress={submit} />
    </Card> : null}
    {error ? <Card style={{ gap: 10 }}><T selectable color={c.danger}>{error}</T>
      <Row style={{ flexWrap: 'wrap' }}>
        <Button title="刷新版本" compact variant="secondary" disabled={busy} onPress={() => void execute(refresh)} />
        <Button title="重新填写条件" compact variant="secondary" disabled={busy} onPress={() => { setFormOpen(true); setError(''); }} />
      </Row>
    </Card> : null}
    {!editing && current ? <Card style={{ gap: 9 }}>
      <T weight="700">{imported ? '导入版本' : '版本'} {current.version} · {statuses[current.status]}</T>
      {imported ? <T color={c.textSecondary}>这是导入前的调整记录，可查看当时的调整内容。</T> : null}
      <T selectable>{current.reason}</T>
      <T selectable size={font.small} color={c.textSecondary}>{message}</T>
      {canCompare ? <PlanComparisonPanel key={current.id} report={compared?.report} selected={compared?.selected} busy={busy}
        onCompare={compareOptions} onSelect={selected => setComparison(previous => previous ? { ...previous, selected } : previous)} /> : null}
      {actionable ? <T size={font.small} color={c.textSecondary}>{displayedChanges.length ? '确认后将更新日历中的 ' + displayedChanges.length + ' 场训练。' : '确认后更新目标条件，训练场次维持原安排。'}</T> : null}
      {current.feedback ? <T selectable size={font.small}>你的反馈 · {current.feedback}</T> : null}
      <T size={font.small} color={c.textSecondary}>最近 14 天实际训练 {current.evidence.days.length} 天，最近 7 天 {current.evidence.recent_sets} 组，前 7 天 {current.evidence.previous_sets} 组。</T>
      {displayedChanges.map(change => <Card key={change.id} style={{ gap: 3 }}>
        <T weight="700">{change.after.name}</T>
        <T selectable size={font.small}>{change.before ? formatDateFull(change.before.date) + ' ' + change.before.time + ' · ' + change.before.sets + ' 组' : '新增补练'}</T>
        <T selectable size={font.small} color={c.primary}>调整后 {formatDateFull(change.after.date)} {change.after.time} · {change.after.sets} 组</T>
      </Card>)}
      <T size={font.small} color={c.textSecondary}>保留 {current.frozen.length} 场 · 调整 {displayedChanges.length} 场</T>
      {current.actions.map(entry => <T key={entry.at + entry.action} size={font.small} color={c.textSecondary}>
        {entry.action === 'accept' ? '已接受' : entry.action === 'reject' ? '已拒绝' : '已撤销'} · {new Date(entry.at).toLocaleString('zh-CN')}
      </T>)}
      <Row style={{ flexWrap: 'wrap' }}>
        {!imported && current.status === 'accepted'
          ? <Button title={rows.some(row => row.version > current.version && row.status === 'accepted')
            ? "撤销此版本及之后的调整" : "撤销这次调整"} variant="secondary" disabled={busy}
            onPress={() => decide(current, 'undo')} />
          : !imported && ['infeasible','timeout','no_change'].includes(current.status) ? <>
            {goal.status === 'active' && issue !== 'before_window' && issue !== 'no_pending' ? <>
              {current.status === 'timeout' ?
                <Button title="重新填写并预览" variant="secondary" disabled={busy} onPress={() => selectKind(current.kind)} /> : null}
              {issue !== 'past_deadline' && issue !== 'fixed_sessions' ?
                <Button title="调整可训练时间" variant="secondary" disabled={busy} onPress={() => selectKind('availability')} /> : null}
              <Button title="调整目标期限" variant="secondary" disabled={busy} onPress={() => selectKind('deadline')} />
            </> : null}
          </> : null}
      </Row>
    </Card> : null}
    {!editing && goal.status === 'active' ?
      <Button title="提交新的训练反馈" variant="secondary" disabled={busy} onPress={() => setFormOpen(true)} /> : null}
    <Card style={{ gap: 8 }}>
      <T weight="700">调整版本</T>
      {rows.length ? rows.map(row => <Button key={row.id} variant={!editing && current?.id === row.id ? 'primary' : 'secondary'} compact
        title={(importedIds.has(row.id) ? '导入版本 ' : '版本 ') + row.version + ' · ' + triggerNames[row.kind] + ' · ' + statuses[row.status]}
        disabled={busy} onPress={() => { setSelected(row.id); setFormOpen(false); setError(''); }} />) : <T size={font.small} color={c.textSecondary}>还没有调整记录</T>}
    </Card>
  </Screen>;
}
