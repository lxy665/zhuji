import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { View } from 'react-native';
import { GoalFold, GoalPill } from '@/components/PlanningGlass';
import { Button, Card, Screen, T, TextField } from '@/components/ui';
import { productId } from '@/lib/cloudController';
import { formatDateFull } from '@/lib/date';
import { notify } from '@/lib/dialog';
import { errorMessage } from '@/lib/errors';
import { editPhase, goalPhases, progress } from '@/lib/planning';
import { useApp } from '@/lib/store';
import { font, useColors } from '@/theme';

export default function GoalOverview() {
  const router = useRouter();
  const { id, view } = useLocalSearchParams<{ id: string; view?: string }>();
  const { data, finishPlanning } = useApp();
  const c = useColors();
  const [byStage, setByStage] = useState(view === 'phases');
  const [editing, setEditing] = useState<{ key?: string; title: string }>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const goal = data.planning.find(g => g.id === id);
  if (!goal?.goal) return <Screen><T>暂时找不到这个目标，请返回目标列表刷新。</T></Screen>;
  const info = goal.goal;
  const a = info.availability;
  const phases = goalPhases(goal);
  const score = progress(goal, data.events);
  const events = data.events.filter(e => goal.eventIds.includes(e.id))
    .sort((x,y) => x.date.localeCompare(y.date) || x.workout.startTime.localeCompare(y.workout.startTime));
  const editable = goal.status === 'active' || goal.status === 'paused';
  async function save() {
    if (!editing || !goal || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const updated = editPhase(goal, editing.key, editing.title, productId());
      await finishPlanning(data.planning.map(g => g.id === id ? updated : g), data.events);
      setEditing(undefined);
    } catch (e) { notify('无法保存阶段', errorMessage(e)); }
    finally { setBusy(false); lock.current = false; }
  }
  const editor = editing ? <View style={{gap: 8}}>
    <TextField label="阶段名称" maxLength={120} value={editing.title} onChangeText={title => setEditing({...editing, title})} />
    <Button compact title="保存阶段" disabled={busy || !editing.title.trim()} onPress={() => void save()} />
    <Button compact variant="ghost" title="取消" disabled={busy} onPress={() => setEditing(undefined)} />
  </View> : null;
  const eventLabel = (event: typeof events[number]) =>
    event.status === 'done' ? '已完成' : event.status === 'partial' ? '部分完成' :
    event.status === 'skipped' ? '已跳过' : goal.status === 'paused' ? '已暂停' : '待训练';
  return <Screen bottomPadding={28}>
    <Card style={{gap: 8}}>
      <T size={font.h3} weight="700">{info.title}</T>
      <T color={c.textSecondary}>{formatDateFull(info.start_date)} 至 {formatDateFull(info.end_date)}</T>
      <T>已完成 {score.done} / {score.total} 场 · 每周 {a.sessions_per_week} 次</T>
      <T>周{a.weekdays.map(n => '一二三四五六日'[n-1]).join('、')} · {a.start_time.slice(0,5)}–{a.end_time.slice(0,5)} · 每次 {a.minutes_per_session} 分钟</T>
      {info.description ? <T selectable color={c.textSecondary}>{info.description}</T> : null}
    </Card>
    {events.length ? <View style={{flexDirection:'row', flexWrap:'wrap', gap:8}}>
      <GoalPill title="分享计划" icon="share-outline" onPress={() => router.push({pathname:'/goal-share',params:{id}})} />
      {goal.status === 'active' ? <GoalPill title="反馈与调整" icon="git-compare-outline"
        onPress={() => router.push({pathname:'/replan/[id]',params:{id}})} /> : null}
    </View> : null}
    <Card style={{gap: 12}}>
      <T size={font.h3} weight="700">关联训练 · {events.length} 场</T>
      <View style={{flexDirection:'row', gap:8}}>
        <GoalPill title="按日期" selected={!byStage} onPress={() => setByStage(false)} />
        <GoalPill title="按阶段" selected={byStage} onPress={() => setByStage(true)} />
      </View>
      {!byStage ? <>
        {events.map(e => <Card key={e.id} onPress={() => router.push('/plan/' + e.id)}>
          <T weight="600">{e.workout.name}</T>
          <T color={c.textSecondary} size={font.small}>{formatDateFull(e.date)} · {e.workout.startTime} · {eventLabel(e)}</T>
        </Card>)}
        {editable ? <GoalPill title="管理阶段与任务" icon="layers-outline" onPress={() => setByStage(true)} /> : null}
      </> : <>
        {editable && !editing ? <GoalPill title="添加阶段" icon="add" onPress={() => setEditing({title:''})} /> : null}
        {editing && !editing.key ? editor : null}
        {phases.map(phase => {
          const tasks = goal.tasks.filter(t => t.phase === phase.title);
          const done = tasks.filter(t => events.some(e => e.id === t.id && e.status === 'done')).length;
          return <GoalFold key={phase.key} title={phase.title} initialOpen={phases.length < 3}
            subtitle={tasks.length ? '已完成 ' + done + ' / ' + tasks.length + ' 项' : '暂无任务'}>
            {editing?.key === phase.key ? editor : null}
            {editable && !editing ? <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>
              <GoalPill title="修改阶段名称" onPress={() => setEditing(phase)} />
              {goal.status === 'active' ? <GoalPill title="添加任务" icon="add" primary
                onPress={() => router.push({pathname:'/goal-task',params:{id, phase:phase.title}})} /> : null}
            </View> : null}
            {tasks.map(task => {
              const e = events.find(row => row.id === task.id);
              return <Card key={task.id} style={{gap:5}} onPress={e ? () => router.push('/plan/'+e.id) : undefined}>
                <T weight="600">{task.workout.name}</T>
                <T color={c.textSecondary}>{e ? formatDateFull(e.date) + ' · ' + e.workout.startTime + ' · ' + eventLabel(e) : '未关联日历'}</T>
                <T size={font.small}>{task.workout.durationMin} 分钟 · {{low:'低',medium:'中',high:'高'}[task.priority]}优先级</T>
                {task.criteria ? <T size={font.small}>完成标准 · {task.criteria}</T> : null}
                {task.prerequisites.length ? <T size={font.small}>前置训练 · {task.prerequisites.map(key =>
                  goal.tasks.find(t => t.id === key)?.workout.name ?? '已移除').join('、')}</T> : null}
              </Card>;
            })}
          </GoalFold>;
        })}
      </>}
    </Card>
  </Screen>;
}
