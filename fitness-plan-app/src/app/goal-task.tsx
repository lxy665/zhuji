import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { DateField } from '@/components/DateTimeField';
import { GoalFold, GoalPill } from '@/components/PlanningGlass';
import { Button, Card, Screen, T, TextField } from '@/components/ui';
import { emptyWorkout, validateWorkout, WorkoutEditor } from '@/components/WorkoutEditor';
import { productId } from '@/lib/cloudController';
import { useCloud } from '@/lib/cloudProvider';
import { addDays, formatDateFull, todayStr } from '@/lib/date';
import { confirmDialog, notify } from '@/lib/dialog';
import { errorMessage } from '@/lib/errors';
import { clock, clockText, exerciseGroup, goalPhases, insertionSchedule, readTaskItems, scheduleLocally,
  type DraftTask, type Group } from '@/lib/planning';
import { useApp } from '@/lib/store';
import type { Detail } from './goals';
import type { GuidedGoal } from '@/lib/planning';
import { font, useColors } from '@/theme';

const groups = { push: '胸肩推类', pull: '背部拉类', legs: '腿臀', core: '核心', cardio: '有氧', mobility: '灵活性' };
const priorities = { low: '低', medium: '中', high: '高' };
const wrap = { flexDirection: 'row', flexWrap: 'wrap', gap: 8 } as const;

export default function GoalTask() {
  const { id, phase, history } = useLocalSearchParams<{id: string; phase: string; history?:string}>();
  const {controller, account} = useCloud();
  const {data} = useApp();
  const [legacy, setLegacy] = useState<GuidedGoal>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!history || !account) return;
    let active = true;
    void controller.goals<Detail>('/' + id).then(old => {
      if (!active) return;
      if (!old.start_date || !old.end_date || !old.availability) throw new Error('请先完善目标条件');
      setLegacy({id, status:old.status, messages:[], eventIds:[], tasks:[], pausedOn:null,
        phases:old.phases.map(p => ({key:p.id,title:p.title})),
        goal:{title:old.title, description:old.description, status:old.status, start_date:old.start_date,
          end_date:old.end_date, availability:old.availability}});
    }).catch(e => { if (active) setError(errorMessage(e)); });
    return () => { active = false; };
  }, [account?.id, controller, id, history]);
  const target = history ? legacy : data.planning.find(g => g.id === id);
  if (!target) return <Screen><T>{error || '正在读取训练目标…'}</T></Screen>;
  return <TaskEditor target={target} phase={phase} history={history} />;
}

function TaskEditor({target,phase,history}:{target:GuidedGoal; phase:string; history?:string}) {
  const id = target.id;
  const { data, finishPlanning } = useApp();
  const { account, controller } = useCloud();
  const router = useRouter();
  const c = useColors();
  const a = target?.goal?.availability;
  const first = [todayStr(), target?.goal?.start_date ?? ''].sort()[1];
  const [day, setDay] = useState(first);
  const [manual, setManual] = useState(false);
  const [workout, setWorkout] = useState(() => ({ ...emptyWorkout(), id: productId(),
    durationMin: a?.minutes_per_session ?? 45, startTime: a?.start_time.slice(0, 5) ?? '19:00' }));
  const [group, setGroup] = useState<Group>();
  const [priority, setPriority] = useState<DraftTask['priority']>('medium');
  const [criteria, setCriteria] = useState('');
  const [deps, setDeps] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const latest = useRef(data);
  latest.current = data;
  const inferred = group ?? exerciseGroup(workout.items.map(i => i.action));
  if (!target?.goal || target.status !== 'active' || !goalPhases(target).some(p => p.title === phase))
    return <Screen><T>目标或阶段已变化，请返回训练安排重新选择。</T></Screen>;

  async function preview() {
    if (!target?.goal || lock.current) return;
    lock.current = true;
    setBusy(true);
    const scope = controller.getScope();
    const stamp = controller.planningStamp();
    try {
      const invalid = validateWorkout(workout);
      if (invalid) throw new Error(invalid);
      if (!inferred) throw new Error('请选择训练类型，方便检查肌群恢复时间');
      if (workout.name.trim().length > 120 || !Number.isInteger(workout.durationMin)) throw new Error('名称不超过 120 字，时长请填写整分钟');
      const task: DraftTask = { id: productId(), phase, group: inferred, priority, criteria, required: true,
        prerequisites: deps, equipment: [], workout: { ...workout, name: workout.name.trim(), items: readTaskItems(workout.items, productId) } };
      const now = new Date();
      let schedule = insertionSchedule(target, task, data.events, data.planning, todayStr(), manual ? day : undefined,
        now.getHours() * 60 + now.getMinutes());
      const solve = () => account ? controller.planningSolve(schedule) : scheduleLocally(schedule);
      let result = await solve();
      // Each solver request is bounded to 12 weeks, even for a longer manual goal.
      while (!manual && !result.valid && result.status === 'INFEASIBLE' && schedule.goal.end_date < target.goal.end_date) {
        schedule = insertionSchedule(target, task, data.events, data.planning, addDays(schedule.goal.end_date, 1));
        result = await solve();
      }
      if (!manual && result.slots[0]?.date === todayStr() && result.slots[0].minute < now.getHours()*60 + now.getMinutes()) {
        schedule = insertionSchedule(target, task, data.events, data.planning, addDays(todayStr(),1));
        result = await solve();
      }
      const slot = result.slots[0];
      if (!result.valid || !slot || slot.id !== task.id || (manual && (slot.date !== day || slot.minute !== clock(workout.startTime)))) {
        throw new Error(manual ? '这个时间与已有训练、恢复间隔或每周上限冲突。请换一天或使用自动排程。'
          : '可训练日、每周上限或肌群恢复间隔不足。请调整目标条件或缩短训练时长后再试。');
      }
      if (!await confirmDialog('确认新增训练', phase + ' · ' + task.workout.name + '\n' + formatDateFull(slot.date) + ' ' +
        clockText(slot.minute) + ' · ' + workout.durationMin + ' 分钟\n已有训练保持原来的安排。', '加入日历')) return;
      if (scope !== controller.getScope() || stamp !== controller.planningStamp() ||
        JSON.stringify([data.planning, data.events]) !== JSON.stringify([latest.current.planning, latest.current.events]))
        throw new Error('日历或目标已变化，请重新预览');
      task.workout = { ...task.workout, startTime: clockText(slot.minute) };
      if (history) {
        await controller.planningRequest('history-session', {goal_id:id,phase_id:history,task,slot});
        await controller.synchronize();
        router.back();
        return;
      }
      const updated = { ...target, tasks: [...target.tasks, task], eventIds: [...target.eventIds, task.id] };
      await finishPlanning(data.planning.map(g => g.id === id ? updated : g), [...data.events,
        { id: task.id, date: slot.date, workout: task.workout, status: 'pending', createdAt: new Date().toISOString() }],
        { schedule, slots: [slot] });
      router.back();
    } catch (e) { notify('暂时无法添加', errorMessage(e)); }
    finally { setBusy(false); lock.current = false; }
  }
  return <Screen bottomPadding={28}>
    <Card style={{gap: 10}}>
      <T weight="700">{target.goal.title} · {phase}</T>
      <View style={wrap}>
        <GoalPill title="自动排程" selected={!manual} onPress={() => setManual(false)} />
        <GoalPill title="指定日期和时间" selected={manual} onPress={() => setManual(true)} />
      </View>
      <T color={c.textSecondary} size={font.small}>周{a?.weekdays.map(n => '一二三四五六日'[n-1]).join('、')} · {a?.start_time.slice(0,5)}–{a?.end_time.slice(0,5)} · 每次最多 {a?.minutes_per_session} 分钟</T>
      {manual ? <DateField label="训练日期" value={day} minDate={first} maxDate={target.goal.end_date} onChange={setDay} /> : null}
    </Card>
    <WorkoutEditor value={workout} onChange={setWorkout} hideTime={!manual} />
    <Card style={{gap: 10}}>
      <T weight="600">训练类型</T>
      <View style={wrap}>{(Object.keys(groups) as Group[]).map(k =>
        <GoalPill key={k} selected={inferred === k} title={groups[k]} onPress={() => setGroup(k)} />)}</View>
      <T weight="600">优先级</T>
      <View style={wrap}>{(Object.keys(priorities) as DraftTask['priority'][]).map(k =>
        <GoalPill key={k} selected={priority === k} title={priorities[k]} onPress={() => setPriority(k)} />)}</View>
      <TextField label="完成标准（选填）" maxLength={500} value={criteria} onChangeText={setCriteria} />
      {target.eventIds.length ? <GoalFold title="前置任务" subtitle={'已选 ' + deps.length + ' 项'}>
        {target.tasks.filter(t => target.eventIds.includes(t.id)).map(t =>
          <GoalPill key={t.id} title={t.workout.name + ' · ' + (data.events.find(e => e.id === t.id)?.date ?? '未排期')}
            selected={deps.includes(t.id)} disabled={deps.length >= 32 && !deps.includes(t.id)}
            onPress={() => setDeps(prev => prev.includes(t.id) ? prev.filter(v => v !== t.id) : [...prev, t.id])} />)}
      </GoalFold> : null}
    </Card>
    <Button title={busy ? '正在处理…' : '预览新增训练'} disabled={busy} onPress={() => void preview()} />
  </Screen>;
}
