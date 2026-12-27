import { DateField, TimeField } from '@/components/DateTimeField';
import { useFocusEffect, useLocalSearchParams, usePreventRemove, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { View } from 'react-native';

import { Button, Card, Row, Screen, T, TextField } from '@/components/ui';
import { useCloud } from '@/lib/cloudProvider';
import { addDays, todayStr } from '@/lib/date';
import { font, space, useColors } from '@/theme';

type GoalStatus = 'active' | 'paused' | 'ended';
type Level = 'beginner' | 'intermediate' | 'advanced';
type Priority = 'low' | 'medium' | 'high';
type Training = { id: string; date: string; status: string };
type Task = {
  id: string; title: string; estimated_minutes: number | null; priority: Priority;
  prerequisites: string[]; completion_criteria: string; status: string; training: Training[];
};
type Phase = { id: string; title: string; tasks: Task[] };
type Availability = {
  weekdays: number[]; start_time: string; end_time: string; sessions_per_week: number;
  minutes_per_session: number; minutes_per_week: number; level: Level; equipment: string; restrictions: string;
};
type Goal = {
  id: string; title: string; status: GoalStatus; start_date: string | null; end_date: string | null;
};
export type Detail = Goal & { description: string; availability: Availability | null; phases: Phase[] };
type GoalDraft = {
  title: string; description: string; start: string; end: string; status: GoalStatus;
  weekdays: number[]; from: string; to: string; sessions: string; minutes: string;
  weeklyMinutes: string; level: Level; equipment: string; restrictions: string;
};
type TaskDraft = {
  id?: string; phase: string; title: string; minutes: string; priority: Priority; prerequisites: string[]; criteria: string;
};

const goalStatuses = { active: '进行中', paused: '已暂停', ended: '已结束' } as const;
const taskStatuses: Record<string, string> = { pending: '待完成', partial: '部分完成', done: '已完成', skipped: '已跳过' };
const levels = { beginner: '入门', intermediate: '进阶', advanced: '高级' } as const;
const priorities = { low: '低', medium: '中', high: '高' } as const;
const days = ['一', '二', '三', '四', '五', '六', '日'];
const emptyGoal = (goal?: Detail): GoalDraft => {
  const a = goal?.availability;
  return {
    title: goal?.title ?? '', description: goal?.description ?? '', status: goal?.status ?? 'active',
    start: goal?.start_date ?? todayStr(), end: goal?.end_date ?? addDays(todayStr(), 28),
    weekdays: a?.weekdays ?? [1, 3, 5], from: a?.start_time.slice(0, 5) ?? '18:00',
    to: a?.end_time.slice(0, 5) ?? '21:00', sessions: String(a?.sessions_per_week ?? 3),
    minutes: String(a?.minutes_per_session ?? 45), weeklyMinutes: String(a?.minutes_per_week ?? 135),
    level: a?.level ?? 'beginner', equipment: a?.equipment ?? '', restrictions: a?.restrictions ?? '',
  };
};
const emptyTask = (phase: Phase, task?: Task): TaskDraft => ({
  id: task?.id, phase: phase.id, title: task?.title ?? '', minutes: String(task?.estimated_minutes ?? 45),
  priority: task?.priority ?? 'medium', prerequisites: task?.prerequisites ?? [], criteria: task?.completion_criteria ?? '',
});
const handleChoice = <Value,>(values: Value[], value: Value) =>
  values.includes(value) ? values.filter((item) => item !== value) : [...values, value];

export default function GoalsScreen() {
  const c = useColors();
  const router = useRouter();
  const { controller, account } = useCloud();
  const { id } = useLocalSearchParams<{id: string}>();
  const [active, setActive] = useState<Detail>();
  const [draft, setDraft] = useState<GoalDraft>();
  const [phaseDraft, setPhaseDraft] = useState<{ id?: string; title: string }>();
  const [taskDraft, setTaskDraft] = useState<TaskDraft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const working = useRef(false);

  usePreventRemove(!!(draft || taskDraft || phaseDraft), () => {
    if (busy) return;
    setError('');
    if (taskDraft) setTaskDraft(undefined);
    else if (phaseDraft) setPhaseDraft(undefined);
    else if (draft) setDraft(undefined);

  });

  async function perform(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '请求失败，请重试');
    } finally {
      setBusy(false);
      working.current = false;
    }
  }

  useFocusEffect(useCallback(() => {
    if (account && id) void perform(async () => setActive(await controller.goals<Detail>('/' + id)));
  }, [account?.id, controller, id]));

  function changeGoal<Key extends keyof GoalDraft>(key: Key, value: GoalDraft[Key]) {
    setDraft((previous) => previous && { ...previous, [key]: value });
  }

  function saveGoal(form: GoalDraft) {
    return perform(async () => {
      const result = await controller.goals<Detail>(active ? '/' + active.id : '', {
        title: form.title.trim(), description: form.description.trim(), status: form.status,
        start_date: form.start.trim(), end_date: form.end.trim(),
        availability: {
          weekdays: [...form.weekdays].sort((a, b) => a - b), start_time: form.from.trim(), end_time: form.to.trim(),
          sessions_per_week: Number(form.sessions), minutes_per_session: Number(form.minutes),
          minutes_per_week: Number(form.weeklyMinutes), level: form.level,
          equipment: form.equipment.trim(), restrictions: form.restrictions.trim(),
        },
      });
      setActive(result);
      setDraft(undefined);
    });
  }

  function savePart(path: string, body: unknown, done?: () => void) {
    return perform(async () => {
      if (!active) return;
      setActive(await controller.goals<Detail>('/' + active.id + '/' + path, body));
      done?.();
    });
  }

  if (!account) return (
    <Screen contentStyle={{ gap: space.md }}>
      <T size={font.h2} weight="700">训练目标</T>
      <T color={c.textSecondary}>用邮箱登录后，可以在不同设备查看和维护训练目标。</T>
      <Button title="登录" onPress={() => router.push('/cloud')} />
    </Screen>
  );

  const allTasks = active?.phases.flatMap((phase) => phase.tasks) ?? [];
  const goalField = (label: string, key: 'title' | 'description' |
    'sessions' | 'minutes' | 'weeklyMinutes' | 'equipment' | 'restrictions', options?: { maxLength?: number; numeric?: boolean; multiline?: boolean }) =>
    <TextField label={label} value={draft?.[key] ?? ''} onChangeText={(value) => changeGoal(key, value)}
      keyboardType={options?.numeric ? 'number-pad' : 'default'} maxLength={options?.maxLength}
      multiline={options?.multiline} editable={!busy} />;

  return (
    <Screen contentStyle={{ gap: space.md }}>
      {error ? <View accessibilityRole="alert"><T color={c.danger}>{error}</T></View> : null}
      {busy ? <T color={c.textSecondary}>正在处理…</T> : null}
      {draft ? <Card style={{ gap: space.md }}>
        <T size={font.h2} weight="700">{active ? '编辑目标' : '新建目标'}</T>
        {goalField('目标名称', 'title', { maxLength: 120 })}
        {goalField('目标描述', 'description', { maxLength: 1500, multiline: true })}
        <DateField label="开始日期" value={draft.start} maxDate={draft.end || undefined} onChange={value => changeGoal('start', value)} disabled={busy} />
        <DateField label="结束日期" value={draft.end} minDate={draft.start || undefined} onChange={value => changeGoal('end', value)} disabled={busy} />
        <T weight="600">目标状态</T>
        <Row gap={space.xs} style={{ flexWrap: 'wrap' }}>
          {(Object.keys(goalStatuses) as GoalStatus[]).map((value) => (
            <Button key={value} compact title={goalStatuses[value]} variant={draft.status === value ? 'primary' : 'secondary'}
              onPress={() => changeGoal('status', value)} disabled={busy} />
          ))}
        </Row>
        <T weight="600">每周可训练日</T>
        <Row gap={space.xs} style={{ flexWrap: 'wrap' }}>
          {days.map((name, index) => <Button key={name} compact title={'周' + name} disabled={busy}
            variant={draft.weekdays.includes(index + 1) ? 'primary' : 'secondary'}
            onPress={() => changeGoal('weekdays', handleChoice(draft.weekdays, index + 1))} />)}
        </Row>
        <TimeField label="可用时段开始" value={draft.from} onChange={value => changeGoal('from', value)} disabled={busy} />
        <TimeField label="可用时段结束" value={draft.to} onChange={value => changeGoal('to', value)} disabled={busy} />
        {goalField('每周训练次数', 'sessions', { numeric: true, maxLength: 1 })}
        {goalField('每次训练分钟数', 'minutes', { numeric: true, maxLength: 3 })}
        {goalField('每周训练分钟预算', 'weeklyMinutes', { numeric: true, maxLength: 4 })}
        <T weight="600">训练水平</T>
        <Row gap={space.xs} style={{ flexWrap: 'wrap' }}>
          {(Object.keys(levels) as Level[]).map((value) => <Button key={value} compact title={levels[value]} disabled={busy}
            variant={draft.level === value ? 'primary' : 'secondary'} onPress={() => changeGoal('level', value)} />)}
        </Row>
        {goalField('可用器材', 'equipment', { maxLength: 500 })}
        {goalField('动作限制', 'restrictions', { maxLength: 500 })}
        <Button title="保存目标" disabled={busy || !draft.title.trim()} onPress={() => void saveGoal(draft)} />
        <Button title="取消" variant="secondary" disabled={busy} onPress={() => { setDraft(undefined); setError(''); }} />
      </Card> : active ? <>
        <Card style={{ gap: space.sm }}>
          <T size={font.h2} weight="700">{active.title}</T>
          <T>{goalStatuses[active.status]} {active.start_date ?? ''} ～ {active.end_date ?? ''}</T>
          {active.description ? <T color={c.textSecondary}>{active.description}</T> : null}
          {active.availability ? <T color={c.textSecondary}>每周 {active.availability.sessions_per_week} 次 · {active.availability.minutes_per_week} 分钟</T> : null}
          <Button title="编辑目标与约束" variant="secondary" disabled={busy} onPress={() => setDraft(emptyGoal(active))} />
        </Card>
        {active.phases.map((phase) => <Card key={phase.id} style={{ gap: space.sm }}>
          <T size={font.h3} weight="700">{phase.title}</T>
          {phase.tasks.map((task) => <Card key={task.id} style={{ gap: space.xs }}>
            <T weight="600">{task.title}</T>
            <T color={c.textSecondary}>{taskStatuses[task.status] ?? task.status} · {task.estimated_minutes ?? '未设置'} 分钟 · {priorities[task.priority]}优先级</T>
            {task.completion_criteria ? <T>完成标准：{task.completion_criteria}</T> : null}
            {task.prerequisites.length ? <T>前置：{task.prerequisites.map((id) => allTasks.find((item) => item.id === id)?.title).filter(Boolean).join('、')}</T> : null}
            {task.training.map((event) => <Row key={event.id} gap={space.xs}>
              <T>{event.date} · {taskStatuses[event.status] ?? event.status}</T>
            </Row>)}
            <Row gap={space.xs} style={{ flexWrap: 'wrap' }}>
              <Button title="编辑任务" compact variant="secondary" disabled={busy} onPress={() => setTaskDraft(emptyTask(phase, task))} />
            </Row>
          </Card>)}
          <Row gap={space.sm} style={{ flexWrap: 'wrap' }}>
            <Button title="编辑阶段" compact variant="secondary" disabled={busy} onPress={() => setPhaseDraft({ id: phase.id, title: phase.title })} />
            <Button title="添加任务草稿" compact disabled={busy} onPress={() => setTaskDraft(emptyTask(phase))} />
          </Row>
          {active.status === 'active' && active.availability && active.start_date && active.end_date ?
            <Button title="添加训练任务" compact disabled={busy}
              onPress={() => router.push({ pathname:'/goal-task', params:{id:active.id, phase:phase.title, history:phase.id} })} /> : null}
        </Card>)}
        <Button title="添加阶段" disabled={busy} onPress={() => setPhaseDraft({ title: '' })} />
        {phaseDraft ? <Card style={{ gap: space.sm }}>
          <T weight="700">{phaseDraft.id ? '编辑阶段' : '添加阶段'}</T>
          <TextField label="阶段名称" maxLength={120} value={phaseDraft.title} editable={!busy}
            onChangeText={(title) => setPhaseDraft({ ...phaseDraft, title })} />
          <Button title="保存阶段" disabled={busy || !phaseDraft.title.trim()}
            onPress={() => void savePart('phases', phaseDraft, () => setPhaseDraft(undefined))} />
          <Button title="取消" variant="secondary" disabled={busy} onPress={() => setPhaseDraft(undefined)} />
        </Card> : null}
        {taskDraft ? <Card style={{ gap: space.sm }}>
          <T weight="700">{taskDraft.id ? '编辑任务' : '添加任务'}</T>
          <TextField label="任务名称" maxLength={120} value={taskDraft.title} editable={!busy}
            onChangeText={(title) => setTaskDraft({ ...taskDraft, title })} />
          <TextField label="预计分钟数" keyboardType="number-pad" maxLength={3} value={taskDraft.minutes}
            editable={!busy} onChangeText={(minutes) => setTaskDraft({ ...taskDraft, minutes })} />
          <Row gap={space.xs} style={{ flexWrap: 'wrap' }}>
            {(Object.keys(priorities) as Priority[]).map((priority) => <Button key={priority} compact title={priorities[priority] + '优先级'}
              disabled={busy} variant={taskDraft.priority === priority ? 'primary' : 'secondary'}
              onPress={() => setTaskDraft({ ...taskDraft, priority })} />)}
          </Row>
          <TextField label="完成标准" maxLength={500} value={taskDraft.criteria} editable={!busy}
            onChangeText={(criteria) => setTaskDraft({ ...taskDraft, criteria })} />
          <T weight="600">前置任务（可选）</T>
          <Row gap={space.xs} style={{ flexWrap: 'wrap' }}>
            {allTasks.filter((task) => task.id !== taskDraft.id).map((task) => <Button key={task.id} compact
              title={task.title} disabled={busy} variant={taskDraft.prerequisites.includes(task.id) ? 'primary' : 'secondary'}
              onPress={() => setTaskDraft({ ...taskDraft, prerequisites: handleChoice(taskDraft.prerequisites, task.id) })} />)}
          </Row>
          <Button title="保存任务" disabled={busy || !taskDraft.title.trim()}
            onPress={() => void savePart('tasks', { id: taskDraft.id, phase_id: taskDraft.phase, title: taskDraft.title,
              estimated_minutes: Number(taskDraft.minutes), priority: taskDraft.priority,
              prerequisites: taskDraft.prerequisites, completion_criteria: taskDraft.criteria }, () => setTaskDraft(undefined))} />
          <Button title="取消" variant="secondary" disabled={busy} onPress={() => setTaskDraft(undefined)} />
        </Card> : null}
      </> : <>
        {!busy && error ? <Button title="重试" onPress={() => void perform(async () =>
          setActive(await controller.goals<Detail>('/' + id)))} /> : null}
      </>}
    </Screen>
  );
}
