import { DateField, TimeField } from '@/components/DateTimeField';
import { useFocusEffect, useLocalSearchParams, usePreventRemove, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { Keyboard, Pressable, ScrollView, StyleSheet, TextInput, View, type ScrollViewInstance } from 'react-native';
import Motion, { FadeInDown, ReduceMotion } from 'react-native-reanimated';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { PlanComparisonPanel } from '@/components/PlanComparisonPanel';
import { GoalSwipe } from '@/components/GoalSwipe';
import { KeyboardViewport } from '@/components/KeyboardViewport';
import { GlassHighlight, GlassScene } from '@/components/GlassDecor';
import { WorkoutEditor } from '@/components/WorkoutEditor';
import { Button, Card, Screen, T, TextField } from '@/components/ui';
import { GlassPlate, GoalFold, GoalPill, GoalSheet, usePlanningGlass } from '@/components/PlanningGlass';
import { planningDraft, planningJson } from '@/lib/ai';
import { productId } from '@/lib/cloudController';
import { useCloud } from '@/lib/cloudProvider';
import { addDays, todayStr } from '@/lib/date';
import { confirmDialog } from '@/lib/dialog';
import {
  asksForTrainingAdvice, busyTimes, calendarCapacity, clock, clockText, effectiveTrainingProfile, estimateTrainingCount, goalFromProfile, MAX_PLANNED_SESSIONS, profileOf, progress, readProfile, readTaskItems, readTasks, requiredProfile, savedTrainingProfile, trainingAdvice, trainingConditionQuestions,
  scheduleFailureReason, scheduleLocally, shiftAfterPause, visibleGoal, type DraftTask, type GuidedGoal, type Message, type Profile, type Schedule,
  type ScheduleResult,
} from '@/lib/planning';
import { comparePlans, verifyComparedSlots, type PlanComparison } from '@/lib/planComparison';
import { mergeTrainingReply, readTrainingReply } from '@/lib/planningInterview';
import { useApp } from '@/lib/store';
import type { PlanEvent } from '@/lib/types';
import { font, useColors } from '@/theme';

const statusText = { draft: '草稿', active: '进行中', paused: '已暂停', ended: '已结束' };
type ConflictChoice = 'target' | 'keep' | 'calendar';
type Preview = { schedule: Schedule; result: ScheduleResult; protectedTasks: DraftTask[];
  baseEvents: PlanEvent[]; baseGoals: GuidedGoal[]; stamp?: string; comparison?: PlanComparison; selected?: string; };
function samePreviewCalendar(preview: Preview, data: { events: PlanEvent[]; planning: GuidedGoal[] }) {
  return (data.events === preview.baseEvents || JSON.stringify(data.events) === JSON.stringify(preview.baseEvents))
    && (data.planning === preview.baseGoals || JSON.stringify(data.planning) === JSON.stringify(preview.baseGoals));
}
type GoalPanel = 'editor';
type EditSection = 'dates' | 'time' | 'equipment';
type PlanningIssue = { message: string; count?: number; retry?: () => void };
type IssueAction = { label: string; apply: () => void };

class PreviewIssue extends Error {
  constructor(message: string, readonly count: number) { super(message); }
}

function IssueCard({ problem, actions }: { problem: string; actions: IssueAction[] }) {
  const c = useColors();
  return <GlassPlate style={arrangeStyles.issueCard}>
    <View accessibilityLiveRegion="polite">
      <T weight="700">可以这样调整</T>
      <T selectable size={font.small} color={c.textSecondary} style={{ marginTop: 4, lineHeight: 20 }}>{problem}</T>
    </View>
    <View style={arrangeStyles.chips}>
      {actions.map((action, index) => <GoalPill key={action.label} title={action.label} primary={index === 0} onPress={action.apply} />)}
    </View>
  </GlassPlate>;
}

const empty = (): GuidedGoal => ({
  id: productId(), status: 'draft', goal: null, tasks: [], eventIds: [], pausedOn: null,
  messages: [{ role:'assistant', content:'你想达成什么训练目标？打算用多长时间？' }],
});

function eventFor(task: DraftTask, date: string, minute: number, past?: PlanEvent): PlanEvent {
  return past ? { ...past, date, workout: { ...task.workout, startTime: clockText(minute) } }
    : { id:task.id, date, workout:{...task.workout,startTime:clockText(minute)}, status:'pending',createdAt:new Date().toISOString() };
}

function editedTasks(tasks: DraftTask[], value: unknown) {
  if (!Array.isArray(value)) return tasks;
  return tasks.map((task,index) => {
    const edit = value.find(row=>row && row.index===index);
    if (!edit) return task;
    const patch = (next: unknown, previous: string, max: number) =>
      typeof next === 'string' && next.trim() && next.length<=max ? next.trim() : previous;
    const minutes = typeof edit.minutes==='number' && Number.isInteger(edit.minutes) && edit.minutes>0 && edit.minutes<=240
      ? edit.minutes : task.workout.durationMin;
    const prerequisites = Array.isArray(edit.prerequisites) && edit.prerequisites.every((i: unknown)=>typeof i==='number' && tasks[i] && i!==index)
      ? [...new Set<number>(edit.prerequisites)].map(i=>tasks[i].id) : task.prerequisites;
    return {...task,phase:patch(edit.phase,task.phase,120),
      criteria:typeof edit.criteria==='string' ? edit.criteria.slice(0,500) : task.criteria,prerequisites,
      priority: ['low','medium','high'].includes(edit.priority) ? edit.priority as DraftTask['priority'] : task.priority,
      workout:{...task.workout,name:patch(edit.name,task.workout.name,120),durationMin:minutes,
        items:edit.items===undefined ? task.workout.items : readTaskItems(edit.items,productId)}};
  });
}

export default function ArrangeScreen() {
  const c = useColors();
  const glass = usePlanningGlass();
  const router = useRouter();
  const { top } = useSafeAreaInsets();
  const params = useLocalSearchParams<{id?: string}>();
  const cloud = useCloud();
  const {data, ready, saveGoalConversation, finishPlanning, deletePlanningGoal} = useApp();
  const [historical, setHistorical] = useState<{id:string; title:string; status:'active'|'paused'|'ended'}[]>([]);
  const [historyError, setHistoryError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const historySeq = useRef(0);
  const [pendingChanges, setPendingChanges] = useState(false);
  const [manual, setManual] = useState(false);
  const [goal,setGoal] = useState<GuidedGoal>();
  const [profile,setProfile] = useState<Profile>({});
  const [tasks,setTasks] = useState<DraftTask[]>([]);
  const [panel,setPanel] = useState<GoalPanel>();
  const thread = useRef<ScrollViewInstance>(null);
  const followThread = useRef(true);
  const initialMessageCount = useRef(0);
  const [input,setInput] = useState('');
  const [problem,setProblem] = useState<PlanningIssue>();
  const [editSection,setEditSection] = useState<EditSection>();
  const [busy,setBusy] = useState(false);
  const [preview,setPreview] = useState<Preview>();
  const [workoutEditor,setWorkoutEditor] = useState<string>();
  const [endChoice,setEndChoice] = useState(false);
  const [conflicts,setConflicts] = useState<ReturnType<typeof shiftAfterPause>>();
  const [choices,setChoices] = useState<Record<string,ConflictChoice>>({});
  const saving = useRef(false);
  const init = useRef(false);
  const scope = useRef(cloud.account?.id ?? '');
  useEffect(()=>{
    if (!ready || init.current || !params.id) return;
    const existing=data.planning.find(g=>g.id===params.id);
    if (existing) {
      init.current=true; setGoal(existing); setProfile(savedTrainingProfile(existing));
      setTasks(existing.tasks); initialMessageCount.current=existing.messages.length; followThread.current=true;
    }
  },[data.planning,params.id,ready]);

  useEffect(()=>{
    if (!goal || goal.status==='draft') return;
    const current=data.planning.find(item=>item.id===goal.id);
    if (current?.status==='ended' && goal.status!=='ended') open(current);
  },[data.planning,goal]);
  const refresh = useCallback(async (sync = false) => {
    if (!cloud.account) return;
    const request = ++historySeq.current;
    setRefreshing(true);
    try {
      if (sync) await cloud.controller.synchronize();
      const rows = await cloud.controller.goals<typeof historical>();
      if (request === historySeq.current) { setHistorical(rows); setHistoryError(false); }
    } catch { if (request === historySeq.current) setHistoryError(true); }
    finally { if (request === historySeq.current) setRefreshing(false); }
  }, [cloud.account?.id, cloud.controller]);
  const listOpen = !goal;
  useFocusEffect(useCallback(() => {
    if (listOpen) void refresh();
    return () => { historySeq.current++; };
  }, [listOpen, refresh]));
  const currentGoal = data.planning.find(g => g.id === goal?.id);
  const lastSaved = useRef<GuidedGoal | undefined>(undefined);
  useEffect(() => {
    const before = lastSaved.current;
    lastSaved.current = currentGoal;
    if (!goal || !before || before.id !== goal.id || !currentGoal || currentGoal.status === 'draft') return;
    if (JSON.stringify([before.tasks,before.phases,before.eventIds,before.goal]) !==
        JSON.stringify([currentGoal.tasks,currentGoal.phases,currentGoal.eventIds,currentGoal.goal])) open(currentGoal);
  }, [currentGoal,goal]);
  const ai = cloud.controller.aiConfig(data.settings.ai);
  const isCloud = Boolean(cloud.account);
  const configured = isCloud ? Boolean(ai.managedRequest) : Boolean(ai.apiKey.trim());
  const canModify = goal && goal.status !== 'ended';
  const linkEvents = goal ? data.events.filter(e=>goal.eventIds.includes(e.id)) : [];
  const protectedIds = linkEvents.filter(e=>e.status==='done' || e.status==='partial' || Boolean(e.startedAt) || Boolean(e.actuals && Object.keys(e.actuals).length)).map(e=>e.id);
  const done = goal ? progress(goal,data.events) : {done:0,total:0};

  async function run(action:()=>Promise<void>, retry?: () => void) {
    if (saving.current) return;
    saving.current=true; setBusy(true); setProblem(undefined);
    try { await action(); }
    catch(failure) {
      followThread.current = true;
      setProblem({ message: failure instanceof Error ? failure.message : '操作未完成',
        count: failure instanceof PreviewIssue ? failure.count : undefined, retry });
    }
    finally { saving.current=false; setBusy(false); }
  }

  function editConditions(section?: EditSection) {
    Keyboard.dismiss();
    setEditSection(section);
    setPanel('editor');
  }

  function open(existing: GuidedGoal) {
    setManual(false);
    setPendingChanges(false); setGoal(existing); setProfile(savedTrainingProfile(existing)); setTasks(existing.tasks);
    setPanel(undefined); setEndChoice(false); setChoices({}); followThread.current=true; initialMessageCount.current=existing.messages.length; setWorkoutEditor(undefined); setProblem(undefined); setPreview(undefined); setConflicts(undefined); setInput('');
  }

  function remember(updated: GuidedGoal) {
    setGoal(updated);
    saveGoalConversation(updated);
  }

  async function ask(messages: Message[]) {
    if (!configured) throw new Error('请先在设置配置自己的 AI API');
    const reply = isCloud ? JSON.parse((await cloud.controller.planningInterview(messages)).text) : await planningJson(ai,messages);
    if (!reply || typeof reply!=='object' || Array.isArray(reply)) throw new Error('助手草案格式有误，请重试');
    return reply as Record<string,unknown>;
  }

  async function commit(updated: GuidedGoal, events: PlanEvent[], solved?: Preview) {
    const now = cloud.controller.getSnapshot();
    if ((now.account?.id ?? '') !== scope.current) throw new Error('账号已切换，请重新打开目标');
    const list = data.planning.some(g=>g.id===updated.id)
      ? data.planning.map(g=>g.id===updated.id?updated:g) : [...data.planning,updated];
    const comparisonChoice = solved?.comparison?.token && solved.selected
      ? { id: solved.selected, token: solved.comparison.token } : undefined;
    await finishPlanning(list, events, solved ? { schedule: solved.schedule, slots: solved.result.slots, expected: solved.stamp,
      baseEvents: solved.baseEvents, baseGoals: solved.baseGoals, comparisonChoice } : undefined);
    setPendingChanges(false); setGoal(updated); setProfile(savedTrainingProfile(updated)); setTasks(updated.tasks); setPreview(undefined);
    setConflicts(undefined); setEndChoice(false); setPanel(undefined);
  }

  function showOverview(phases = false) {
    if (!goal) return;
    Keyboard.dismiss();
    setPanel(undefined);
    router.push({ pathname: '/goal-overview', params: { id:goal.id, view: phases ? 'phases' : 'dates' } });
  }

  function startManual() {
    setManual(true);
    setProfile(previous => ({start_date:todayStr(), end_date:addDays(todayStr(),27), weekdays:[1,3,5],
      sessions:3, minutes:45, from:'18:00', to:'21:00', level:'beginner', equipment:[], restrictions:[],
      ...previous, clarification:undefined}));
    editConditions('dates');
  }

  function saveManual() {
    if (!goal) return;
    void run(async () => {
      if (!profile.title?.trim()) throw new Error('请填写目标名称');
      const details = goalFromProfile(profile, goal.status === 'paused' ? 'paused' : 'active', true);
      if (goal.eventIds.length && linkEvents.some(e => e.date < details.start_date || e.date > details.end_date)) {
        throw new Error('调整后的日期未覆盖已有训练，请保留所有关联训练的日期');
      }
      const updated: GuidedGoal = { ...goal, goal:details, status:details.status, profile,
        messages: goal.status === 'draft' ? [...goal.messages.filter((_, index) => index > 0), {role:'assistant',content:'目标已保存。可以在训练安排中添加阶段和任务，也可以告诉我想怎么练。'}] : goal.messages };
      await commit(updated, data.events);
      setManual(false);
      showOverview(true);
    });
  }

  function send(replyText = input) {
    if (!goal || !replyText.trim()) return;
    void run(async()=>{
      const text=replyText.trim();
      const messages: Message[]=[...goal.messages,{role:'user',content:text}];
      const previousQuestion = [...goal.messages].reverse().find(message => message.role === 'assistant')?.content ?? '';
      if (asksForTrainingAdvice(text)) {
        const advice = problem ?? conditionProblem;
        remember({ ...goal, profile, messages: [...messages, { role: 'assistant', content: advice
          ? advice.message + ' 可以从下面的选项里选一个，我会按你的选择继续。'
          : trainingAdvice(profile, requiredToSchedule, openSlots) }] });
        if (advice) setProblem(advice);
        setInput('');
        return;
      }
      const today = todayStr();
      const local = readTrainingReply(text, profile, previousQuestion, today);
      const known = { ...profile, ...local.values };
      const recorded: Message={role:'assistant',content:'问答规则：按每周频率和可训练日推算总场次；当前日期 '+today+'；已记录条件 '+JSON.stringify(known)
        +'；阅读最新一条用户消息的全部内容，提取所有明确的条件，即使上一轮没问到。'
        +'使用现有 profile 字段，以描述保存训练部位和目标。每个新增或修改字段都在 profile.evidence 中放该字段对应的用户原文短句；仅引用最新一条用户消息，不能引用助手的话。'
        +'例如 {"profile":{"title":"提升心肺耐力","evidence":{"title":"想提高心肺耐力"}}}。不要重发上轮的条件、猜测未回答的字段或补默认值。'
        +'；现有任务（index 从零起） '+JSON.stringify(tasks.map(t => [t.workout.name.slice(0, 24), t.phase.slice(0, 12)]))
        +'；修改任务时用 task_changes 数组，每项可含 index、name、phase、minutes、priority、prerequisites、criteria、items（完整动作列表）。'};
      if (goal.status === 'draft') {
        if (!configured) throw new Error('请先在设置配置自己的 AI API');
        remember({ ...goal, profile: known, messages });
        setInput('');
      }
      const reply = await ask([...messages.slice(-14), recorded]).catch(failure => {
        if (goal.status === 'draft') return {} as Record<string, unknown>;
        throw failure;
      });
      const info = mergeTrainingReply(profile, local, reply.profile, text, previousQuestion);
      const nextQuestions = trainingConditionQuestions(info);
      if ((cloud.controller.getSnapshot().account?.id ?? '')!==scope.current) throw new Error('账号已切换，请重新打开目标');
      const command=reply.command;
      const selectedEdits=Array.isArray(reply.task_changes) ? reply.task_changes.filter(row=>row && tasks[row.index] && !protectedIds.includes(tasks[row.index].id)) : [];
      setPendingChanges(true);
      setProfile(info); setTasks(editedTasks(tasks,selectedEdits)); setInput(''); setPreview(undefined);
      const answer = command==='pause' ? '请确认是否暂停这个目标。'
        : command==='resume' ? '我会检查顺延后的日期。'
        : command==='end' ? '结束目标前，请选择是否保留剩余训练。'
        : info.clarification ? info.clarification.question
        : nextQuestions.length ? nextQuestions.join(' ')
        : previewConditions(info).shortfall
          ? '已记录训练条件。按当前日历能排的场次显示在下方，你可以按可安排的场次预览，也可以继续调整条件。'
          : '请确认下方的训练条件，再查看训练草案。';
      const updated: GuidedGoal={...goal, profile:info, messages:[...messages,{role:'assistant',content:answer}]};
      if (goal.status!=='draft' && (command==='pause' || command==='resume' || command==='end')) {
        // Commit lifecycle operations with the updated conversation as one unit.
        setGoal(updated);
        if (command==='pause') await pause(updated);
        if (command==='resume') await resume(updated);
        if (command==='end') setEndChoice(true);
      } else remember(updated);
    });
  }

  function plan(useAvailable = false, limit?: number, regenerate = false) {
    if (!goal) return;
    followThread.current = true;
    void run(async () => {
      if (isCloud) await cloud.controller.synchronize();
      const details = goalFromProfile(profile, goal.status === 'paused' ? 'paused' : 'active');
      const future = tasks.filter(task => !protectedIds.includes(task.id));
      const protectedTasks = tasks.filter(task => protectedIds.includes(task.id));
      if (plannedTotal === undefined) throw new Error('请确认起止日期、每周训练次数和可训练日');
      if (!plannedTotal) throw new Error('这个日期范围内没有可安排的训练，请调整目标日期或训练日');
      const requested = plannedTotal - protectedTasks.filter(task => task.required).length;
      if (requested < 0) throw new Error('目标次数不能小于已有实际记录的训练次数');
      if (requested === 0) {
        await commit({ ...goal, goal: details, profile, tasks: protectedTasks,
          status: goal.status === 'draft' ? 'active' : goal.status }, data.events);
        return;
      }

      if (!fit || fit.available === 0 || (fit.shortfall && !useAvailable)) {
        throw new Error(capacityNote || '请先确认训练条件');
      }
      const { start, busy } = fit;
      const count = Math.min(requested, fit.available, limit ?? Infinity);
      const fixed = new Map(linkEvents.filter(event => protectedIds.includes(event.id)).map(event => [event.id, event]));

      const needsDraft = regenerate || future.filter(task => task.required).length !== count;
      const completed = protectedTasks.map(task => task.workout.name);
      const recoveryHint = '可训练日相邻时，请交替安排肌群或符合目标的低强度训练，避免同一肌群连续两天。模板循环的首尾也遵守恢复间隔。';
      const generate = async (retry: boolean) => {
        const note = (retry || regenerate ? '上一份草案在这些日期上无法排完。重新设计训练组合，减少非必要依赖，并避开已有训练导致的恢复冲突。' : '') + recoveryHint;
        if (!isCloud) return planningDraft(ai, goal.messages, details, count, productId, completed, note);
        const reply = await ask([...goal.messages.slice(-13), { role: 'user', content:
          '条件已确认。只返回任务草案；请安排 ' + count + ' 次必排训练。条件：'
          + JSON.stringify(details) + '。已有记录：' + JSON.stringify(completed) + '。排程要求：' + note }]);
        return readTasks(reply.tasks, count, productId);
      };
      let firstFailure: Error | undefined;
      for (let attempt = 0; attempt < (needsDraft ? 2 : 1); attempt++) {
        const drafted = needsDraft ? await generate(attempt > 0).catch(error => { throw firstFailure ?? error; }) : future;
        const pending = drafted.map(task => {
          if (!task.phase.trim() || !task.workout.name.trim()) throw new Error('请填写阶段和训练名称');
          return { ...task, workout: { ...task.workout, items: readTaskItems(task.workout.items, productId) } };
        });
        const allTasks = [...protectedTasks, ...pending];
        const known = new Set(allTasks.map(task => task.id));
        if (allTasks.some(task => task.prerequisites.some(id => !known.has(id)))) {
          throw new Error('部分依赖任务已不存在，请清除依赖或重新生成');
        }
        const lower = [start, ...pending.flatMap(task => task.prerequisites.flatMap(id => {
          const recorded = fixed.get(id);
          return recorded ? [addDays(recorded.date, 1)] : [];
        }))].sort().at(-1)!;
        if (details.end_date < lower) throw new Error('已有训练的前置条件超出目标日期，请调整训练期限');
        const schedule: Schedule = {
          goal: { ...details, start_date: lower },
          tasks: pending.map(task => ({ ...task, prerequisites: task.prerequisites.filter(id => !protectedIds.includes(id)) })),
          preferred: linkEvents.filter(event => pending.some(task => task.id === event.id))
            .map(event => ({ id: event.id, date: event.date, minute: clock(event.workout.startTime) })),
          busy, fixed_start: profile.fixedStart || undefined,
        };
        // The cloud apply endpoint verifies these slots against the same availability window.
        const stamp = isCloud ? cloud.controller.planningStamp() : undefined;
        const result = isCloud && !profile.fixedStart
          ? await cloud.controller.planningSolve(schedule) : scheduleLocally(schedule, profile.fixedStart);
        if (result.valid) {
          setTasks(allTasks);
          setPreview({ schedule, result, protectedTasks, baseEvents: data.events, baseGoals: data.planning, stamp });
          return;
        }
        firstFailure = new PreviewIssue(scheduleFailureReason(schedule, result.status, profile.fixedStart), count);
        if (!needsDraft || attempt || !['INFEASIBLE', 'UNKNOWN'].includes(result.status)) throw firstFailure;
      }
    }, () => plan(useAvailable, limit, regenerate));
  }

  function compareOptions() {
    if (!preview) return;
    void run(async () => {
      const { schedule, result, stamp } = preview;
      if (!samePreviewCalendar(preview, data) ||
        (isCloud && stamp !== cloud.controller.planningStamp())) throw new Error('日历或目标已有变化，请重新预览');
      const comparison = isCloud
        ? await cloud.controller.planningComparison(schedule, result.slots)
        : await comparePlans(schedule, result.slots, []);
      setPreview(current => current === preview ? { ...current, comparison, selected: 'default' } : current);
    });
  }

  function confirmPlan() {
    if (!goal || !preview) return;
    void run(async()=>{
      const details=goalFromProfile(profile,goal.status==='paused'?'paused':'active');
      const selected = preview.comparison?.candidates.find(item => item.id === preview.selected);
      const confirmed = selected ? { ...preview, result: { ...preview.result, slots: selected.slots } } : preview;
      if (!samePreviewCalendar(confirmed, data)) throw new Error('日历或目标已有变化，请重新预览');
      if (!isCloud && selected && !verifyComparedSlots(preview.schedule, preview.result.slots, selected.slots)) {
        throw new Error('方案未通过排程校验，请重新比较');
      }
      const moved=confirmed.result.slots.map(slot=>eventFor(tasks.find(t=>t.id===slot.id)!,slot.date,slot.minute,
        data.events.find(e=>e.id===slot.id)));
      const kept=data.events.filter(e=>!goal.eventIds.includes(e.id) || protectedIds.includes(e.id));
      const updated: GuidedGoal={...goal,status:goal.status==='paused'?'paused':'active',goal:details,profile,tasks,
        messages:[...goal.messages.slice(-999), {role:'assistant', content:'训练计划已更新。点上方「训练安排」可以查看日历场次、分享计划或提交反馈。'}],
        eventIds:[...preview.protectedTasks.map(t=>t.id),...moved.map(e=>e.id)]};
      await commit(updated,[...kept,...moved],confirmed);
    }, confirmPlan);
  }

  async function pause(target: GuidedGoal) {
    if (target.status!=='active') throw new Error('只有进行中的目标可以暂停');
    if (!await confirmDialog('暂停训练目标','剩余训练将进入静默，训练提醒也会暂停。','暂停')) return;
    await commit({...target,status:'paused',pausedOn:todayStr()},data.events);
  }

  async function applyResume(target: GuidedGoal, shifted: ReturnType<typeof shiftAfterPause>, selected: Record<string,ConflictChoice>) {
    if (!target.goal || target.status!=='paused') throw new Error('只有已暂停的目标可以恢复');
    if (shifted.conflicts.some(day=>!selected[day.date])) throw new Error('请选择每个冲突日期的处理方式');
    const fresh=shiftAfterPause(target,data.events,todayStr());
    const signature=(value:typeof shifted)=>JSON.stringify(value.conflicts.map(day=>[day.date,day.existing.map(e=>e.id).sort(),day.own.map(e=>e.id).sort()]));
    if (signature(fresh)!==signature(shifted)) {setConflicts(fresh);setChoices({});throw new Error('日历已变化，请重新选择');}
    const discard=new Set(fresh.conflicts.flatMap(day=>{
      if (selected[day.date]==='target') return day.own.map(e=>e.id);
      if (selected[day.date]==='calendar') return day.existing.filter(e=>e.status==='pending'
        && !Object.keys(e.actuals ?? {}).length).map(e=>e.id);
      return [];
    }));
    if (shifted.conflicts.some(day=>selected[day.date]==='calendar' && day.existing.some(e=>!discard.has(e.id)))) {
      throw new Error('原日历场次含实际训练记录，请选择保留或移除本目标训练');
    }
    const moved=new Map(shifted.moved.map(e=>[e.id,e]));
    const events=data.events.filter(e=>!discard.has(e.id) || (target.eventIds.includes(e.id) && e.status==='partial'))
      .map(e=>discard.has(e.id)?e:moved.get(e.id)??e);
    const end=addDays(target.goal.end_date,shifted.days);
    const ids=target.eventIds.filter(id=>!discard.has(id));
    await commit({...target,status:ids.length?'active':'ended',pausedOn:null,goal:{...target.goal,end_date:end,status:ids.length?'active':'ended'},
      profile:ids.length ? {...profileOf(target),end_date:end}:undefined,messages:ids.length?target.messages:[],eventIds:ids},events);
  }

  async function resume(target: GuidedGoal) {
    if (target.status!=='paused') throw new Error('只有已暂停的目标可以恢复');
    if (!target.eventIds.length && target.goal) {
      const end_date = addDays(target.goal.end_date, shiftAfterPause(target, data.events, todayStr()).days);
      await commit({...target, status:'active', pausedOn:null, goal:{...target.goal,status:'active',end_date},
        profile:{...profileOf(target),end_date}}, data.events);
      return;
    }
    const shifted=shiftAfterPause(target,data.events,todayStr());
    if (shifted.conflicts.length) {
      setConflicts(shifted);setChoices({});
    } else await applyResume(target,shifted,{});
  }

  function end(keep: boolean) {
    if (!goal || !goal.goal) return;
    const current=goal;
    void run(async()=>{
      const picked=await confirmDialog('结束训练目标',keep?'保留剩余训练，之后可以在日历中继续使用。':'移除剩余未训练的日程，已有实际记录保留。','结束目标');
      if (!picked) return;
      const retainedIds=current.eventIds.filter(id=>protectedIds.includes(id));
      await commit({...current,status:'ended',pausedOn:null,messages:[],profile:undefined,eventIds:retainedIds},
        keep ? data.events : data.events.filter(e=>!current.eventIds.includes(e.id) || retainedIds.includes(e.id)));
    });
  }


  const change = <K extends keyof Profile>(key: K, value: Profile[K]) => {
    setProblem(undefined);
    setProfile(p => ({
      ...p, [key]: value,
      ...(p.clarification?.field === key && readProfile({}, { [key]: value })[key] !== undefined
        ? { clarification: undefined } : {}),
      ...((key === 'sessions' || key === 'minutes') && p.weeklyMinutes === (p.minutes ?? 0) * (p.sessions ?? 0)
        ? { weeklyMinutes: undefined } : {}),
    }));
    setPreview(undefined);
  };
  function previewConditions(conditions: Profile) {
    conditions = effectiveTrainingProfile(conditions);
    const original = goal?.goal ? profileOf(goal) : undefined;
    const sameCadence = original && original.start_date === conditions.start_date && original.end_date === conditions.end_date
      && original.sessions === conditions.sessions && original.weekdays?.join(',') === conditions.weekdays?.join(',');
    const protectedRequired = tasks.filter(task => task.required && protectedIds.includes(task.id)).length;
    const existingIds = new Set(goal?.eventIds ?? []);
    const today = todayStr();
    const remaining = estimateTrainingCount(conditions, today, linkEvents.filter(event => protectedIds.includes(event.id)).map(event => event.date));
    const total = goal?.status !== 'draft' && existingIds.size > 0 && sameCadence
      ? Math.max(protectedRequired, goal?.tasks.filter(task => task.required && existingIds.has(task.id)).length ?? 0)
      : remaining === undefined ? undefined : remaining + protectedRequired;
    const requested = total === undefined ? undefined : total - protectedRequired;
    if (conditions.clarification || !requiredProfile.every(([key]) => conditions[key] !== undefined)) {
      return { total, requested, issue: undefined, fit: undefined, shortfall: false };
    }
    try {
      const details = goalFromProfile(conditions);
      if (requested === undefined) return { total, requested, issue: undefined, fit: undefined, shortfall: false };
      const start = details.start_date > today ? details.start_date : today;
      const busy = busyTimes(data.events, data.planning, goal?.eventIds.filter(id => !protectedIds.includes(id)))
        .filter(block => block.date >= addDays(start, -7) && block.date <= addDays(details.end_date, 7));
      const available = calendarCapacity({ ...details, start_date: start }, busy, conditions.fixedStart);
      const shortfall = available < requested;
      return { total, requested, issue: undefined, fit: { start, busy, available, shortfall }, shortfall };
    } catch (failure) {
      return { total, requested, issue: failure instanceof Error ? failure.message : '请检查训练条件',
        fit: undefined, shortfall: false };
    }
  }
  const { total: plannedTotal, requested: requiredToSchedule, fit, issue, shortfall } = previewConditions(profile);
  const openSlots = fit?.available;
  const effectiveProfile = effectiveTrainingProfile(profile);
  const enough = plannedTotal !== undefined && !profile.clarification
    && requiredProfile.every(([key]) => effectiveProfile[key] !== undefined);
  const canPreview = !!fit && enough && ((fit.available > 0 && (requiredToSchedule ?? 0) > 0) || (requiredToSchedule === 0 && (plannedTotal ?? 0) > 0));
  const capacityNote = issue ?? (shortfall
    ? '按当前日历和每周训练上限，还能安排 ' + openSlots + ' 场。'
    : plannedTotal === 0 ? '所选日期内没有可安排的训练。' : '');
  const previewTitle = shortfall ? '按 ' + openSlots + ' 场预览' : '预览训练';
  const extended = !!goal?.goal && !!profile.start_date && !!profile.end_date &&
    profile.end_date > addDays(profile.start_date, 83);
  const conditionProblem = capacityNote && !extended && (goal?.status === 'draft' || pendingChanges || panel === 'editor') && !manual ? { message: capacityNote } : undefined;

  function issueActions(current: PlanningIssue, where?: string): IssueAction[] {
    if (!goal) return [
      { label: '查看云同步', apply: () => router.push('/cloud') },
      { label: '关闭提示', apply: () => setProblem(undefined) },
    ];
    if (where === 'conflicts') return [
      { label: '重新选择冲突处理', apply: () => { setChoices({}); setProblem(undefined); } },
      { label: '取消本次恢复', apply: () => { setConflicts(undefined); setProblem(undefined); } },
    ];
    if (where === 'end') return [
      { label: '重新选择是否保留训练', apply: () => setProblem(undefined) },
      { label: '返回目标', apply: () => { setEndChoice(false); setProblem(undefined); } },
    ];
    if (where === 'preview' && current.retry) return [
      { label: '重新保存计划', apply: current.retry },
      { label: '查看云同步', apply: () => router.push('/cloud') },
      { label: '返回编辑条件', apply: () => { setPreview(undefined); setProblem(undefined); editConditions(); } },
    ];
    const actions: IssueAction[] = [];
    if (current.count !== undefined) {
      actions.push({ label: '重组训练并预览', apply: () => plan(true, current.count, true) });
      if (current.count > 1) {
        const fewer = Math.max(1, current.count - Math.max(1, Math.ceil(current.count / 5)));
        actions.push({ label: '按 ' + fewer + ' 场再预览', apply: () => plan(true, fewer, true) });
      }
    } else if (current.retry) {
      actions.push({ label: '重试训练预览', apply: current.retry });
    } else if (shortfall && canPreview) {
      actions.push({ label: previewTitle, apply: () => plan(true) });
    }

    if (/API|连接|登录|账号|同步|请求超时/.test(current.message) && current.count === undefined) {
      actions.push({ label: '查看 AI 或账号设置', apply: () => router.push('/settings') });
    }
    const start = effectiveProfile.start_date;
    const end = effectiveProfile.end_date;
    if (start && end && /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end)
      && addDays(end, 7) < addDays(start, MAX_PLANNED_SESSIONS)
      && (current.count !== undefined || shortfall || plannedTotal === 0 || /日期|期限|前置/.test(current.message))) {
      actions.push({ label: '结束日期延后一周', apply: () => {
        change('end_date', addDays(end, 7));
        setPreview(undefined);
        editConditions('dates');
      } });
    }
    if (/时段不足/.test(current.message) && profile.from && profile.to) {
      const window = clock(profile.to) - clock(profile.from);
      if (window > 0) actions.push({ label: '改为每次 ' + window + ' 分钟', apply: () => {
        change('minutes', window);
        editConditions('time');
      } });
    }
    if (/每周训练时长预算不足/.test(current.message) && profile.sessions && profile.minutes) {
      const budget = profile.sessions * profile.minutes;
      actions.push({ label: '每周预算改为 ' + budget + ' 分钟', apply: () => {
        change('weeklyMinutes', budget);
        editConditions('time');
      } });
    }
    const section = /器材|动作/.test(current.message) ? 'equipment' : /日期|期限/.test(current.message) ? 'dates' : 'time';
    actions.push({ label: section === 'dates' ? '调整日期' : section === 'equipment' ? '查看器材和限制' : '调整训练日和时段',
      apply: () => { setPreview(undefined); setProblem(undefined); editConditions(section); } });
    return actions;
  }

  const label = (text: string, value: string, onChangeText: (v: string) => void) => (
    <TextField label={text} value={value} onChangeText={onChangeText} editable={!busy} />
  );
  const numberField = (text: string, key: 'minutes' | 'sessions' | 'weeklyMinutes') =>
    <TextField label={text} value={String(profile[key] ?? '')} keyboardType="number-pad" editable={!busy}
      onChangeText={value => change(key, value === '' ? undefined : Number(value))} />;

  function backToList() {
    if (busy) return;
    if (conflicts || endChoice || preview || panel) { closeSheet(); return; }
    Keyboard.dismiss();
    setManual(false);
    setGoal(undefined);
    setPanel(undefined);
    setWorkoutEditor(undefined);
    setProblem(undefined);
    setPreview(undefined);
    setEndChoice(false);
    setConflicts(undefined);
    setInput('');
  }
  usePreventRemove(!!goal, backToList);

  const pageHeader = (
    <View style={[arrangeStyles.pageHeader, { paddingTop: top }]} accessibilityRole="header">
      <Pressable accessibilityRole="button" accessibilityLabel="返回" hitSlop={4}
        onPress={goal ? backToList : () => router.canGoBack() ? router.back() : router.replace('/')} style={arrangeStyles.pageBack}>
        <Ionicons name="chevron-back" size={24} color={c.text} />
      </Pressable>
      <T size={font.h3} weight="700" numberOfLines={1}>我的训练目标</T>
      <View style={{ width: 44 }} />
    </View>
  );

  if (!goal) return (
    <Screen edges={['left', 'right']} header={pageHeader} contentStyle={{ paddingTop: 10 }}>
      <GoalPill title="开始安排训练" icon="add-outline" primary subtleRim disabled={!ready || busy} onPress={() => {
        open(empty());
      }} />
      <GoalPill title="接收计划" icon="download-outline" onPress={() => router.push('/share-plan')} />
      {problem ? <IssueCard problem={problem.message} actions={issueActions(problem)} /> : null}
      {isCloud ? <Button title={refreshing ? '刷新中…' : historyError ? '无法读取云端目标，点击重试' : '刷新目标'}
        compact variant="ghost" disabled={refreshing || busy} onPress={() => void refresh(true)} /> : null}
      {data.planning.filter(visibleGoal).map(item => {
        const score = progress(item, data.events);
        const title = item.goal?.title ?? item.profile?.title ?? '待完成的训练目标';
        return <GoalSwipe key={item.id} title={title} disabled={busy} onRemove={() => void run(async () => {
          if (await deletePlanningGoal(item.id)) setHistorical(rows => rows.filter(row => row.id !== item.id));
        })}>
          <Card onPress={() => open(item)}>
            <T weight="700">{title}</T>
            <T color={c.textSecondary}>{statusText[item.status]} · {score.done} / {score.total} 场</T>
          </Card>
        </GoalSwipe>;
      })}
      {isCloud && ready ? historical.filter(row => !data.planning.some(item => item.id === row.id)).map(row =>
        <GoalSwipe key={row.id} title={row.title} disabled={busy} onRemove={() => void run(async () => {
          if (!await confirmDialog('删除训练目标', '日历训练和已完成记录会保留。', '删除')) return;
          await cloud.controller.goals('/' + row.id + '/remove', {});
          setHistorical(items => items.filter(item => item.id !== row.id));
        })}>
          <Card onPress={() => router.push({pathname:'/goals', params:{id:row.id}})}>
            <T weight="700">{row.title}</T>
            <T color={c.textSecondary}>{statusText[row.status]}</T>
          </Card>
        </GoalSwipe>) : null}
    </Screen>
  );

  const sheet = conflicts ? 'conflicts' : endChoice ? 'end' : preview ? 'preview' : panel;
  const closeSheet = () => {
    if (sheet === 'conflicts') setConflicts(undefined);
    else if (sheet === 'end') setEndChoice(false);
    else if (sheet === 'preview') setPreview(undefined);
    else { setPanel(undefined); setManual(false); setWorkoutEditor(undefined); }
  };

  const targetTitle = profile.title || goal.goal?.title || '帮我安排训练';
  const days = ['一', '二', '三', '四', '五', '六', '日'];
  const weekdays = profile.weekdays?.map(day => days[day - 1]).filter(Boolean).join('、');
  const panelTitle = manual ? '手动创建目标' : sheet === 'conflicts' ? '恢复训练安排' : sheet === 'end' ? '结束目标' :
    sheet === 'preview' ? '训练预览' : '编辑训练条件';

  return (
    <GlassScene style={{ flex: 1 }}>
      <SafeAreaView edges={['bottom', 'left', 'right']} style={{ flex: 1 }}>
      <KeyboardViewport>
        <View style={{ flex: 1 }}
          accessibilityElementsHidden={!!sheet}
          importantForAccessibility={sheet ? 'no-hide-descendants' : 'auto'}>
          {pageHeader}
          <GlassPlate style={arrangeStyles.header}>
            <Pressable accessibilityRole="button" accessibilityLabel="返回目标列表" disabled={busy}
              hitSlop={4} onPress={backToList}
              style={[arrangeStyles.backButton, c.glass.optics && {
                backgroundColor: c.glass.surface, borderRadius: 999,
              }]}>
              {c.glass.optics ? <GlassHighlight pill /> : null}
              <Ionicons name="chevron-back" size={23} color={c.primary} />
            </Pressable>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <T size={font.h3} weight="700">{targetTitle}</T>
              <T size={font.small} color={c.textSecondary}>{statusText[goal.status]}{goal.status !== 'draft' ? ' · ' + done.done + ' / ' + done.total + ' 场' : ''}</T>
            </View>
            {canModify ? <GoalPill title="编辑条件" icon="options-outline" disabled={busy}
              onPress={() => editConditions()} /> : null}
          </GlassPlate>

          <View style={{ paddingHorizontal: 16, paddingTop: 6 }}>
            {goal.status === 'draft' ? <GoalPill title="手动创建目标" icon="create-outline" disabled={busy} onPress={startManual} />
              : <GoalPill title="训练安排" icon="calendar-outline" disabled={busy} onPress={() => showOverview()} />}
          </View>
          <ScrollView ref={thread} style={{ flex: 1 }} contentContainerStyle={arrangeStyles.thread}
            keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
            onScroll={({ nativeEvent }) => {
              followThread.current = nativeEvent.contentSize.height - nativeEvent.layoutMeasurement.height - nativeEvent.contentOffset.y < 64;
            }} scrollEventThrottle={32}
            onContentSizeChange={() => { if (followThread.current) thread.current?.scrollToEnd({ animated: false }); }}>
            {goal.messages.map((message, index) => (
              index === goal.messages.length - 1 && message.role === 'assistant'
                && message.content === profile.clarification?.question ? null :
              <Motion.View key={index} entering={index === goal.messages.length - 1 &&
                goal.messages.length > initialMessageCount.current ? FadeInDown.duration(190).reduceMotion(ReduceMotion.System) : undefined}
                style={[arrangeStyles.bubble, message.role === 'user' && { alignSelf: 'flex-end' }]}>
                <GlassPlate style={{ paddingHorizontal: 13, paddingVertical: 9, borderRadius: 15,
                  ...(message.role === 'user' ? { backgroundColor: glass.outgoing, borderTopRightRadius: 5 } : { borderTopLeftRadius: 5 }) }}>
                  <T selectable style={{ lineHeight: 22 }}>{message.content}</T>
                </GlassPlate>
              </Motion.View>
            ))}
            {(goal.status === 'draft' || pendingChanges) && enough && canModify && !conflicts && !endChoice ?
              <GlassPlate style={arrangeStyles.planCard}>
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                  <T weight="700">{shortfall || issue ? '训练条件待确认' : '训练安排'}</T>
                  <T size={font.small} color={c.textSecondary}>{shortfall ? '原目标 ' : '预计 '}{plannedTotal} 场 · {effectiveProfile.start_date} 至 {effectiveProfile.end_date}</T>
                  <T size={font.small} color={c.textSecondary}>{weekdays ? '周' + weekdays + ' · ' : ''}
                    {profile.fixedStart ? profile.from + ' 开始' : profile.from + '–' + effectiveProfile.to} · 每次 {profile.minutes} 分钟</T>

                </View>
                {canPreview && !shortfall ? <GoalPill title={previewTitle} primary disabled={busy} onPress={() => { Keyboard.dismiss(); plan(shortfall); }} /> : null}
              </GlassPlate> : null}
            {!sheet && canModify && (problem || conditionProblem)
              ? <IssueCard problem={(problem ?? conditionProblem)!.message} actions={issueActions((problem ?? conditionProblem)!)} /> : null}
            {!configured && canModify ?
              <GoalPill title="设置 AI API" onPress={() => router.push('/settings')} /> : null}
          </ScrollView>

          {busy && !sheet ? <View accessibilityLiveRegion="polite" style={arrangeStyles.notice}><T color={c.textSecondary}>正在处理…</T></View> : null}
          {canModify && profile.clarification ? <GlassPlate style={arrangeStyles.clarification}>
            <T selectable weight="700">{profile.clarification.question}</T>
            <View style={arrangeStyles.chips}>
              {profile.clarification.options.map(option => (
                <GoalPill key={option} title={option} disabled={busy || !configured}
                  onPress={() => { followThread.current = true; send(option); }} />
              ))}
            </View>
            <View style={arrangeStyles.replyRow}>
              <TextField label="也可以自己回答" accessibilityLabel="也可以自己回答" value={input} onChangeText={setInput} editable={!busy} style={{ flex: 1 }} />
              <GoalPill title="提交回答" primary disabled={busy || !input.trim() || !configured}
                onPress={() => { followThread.current = true; send(); }} />
            </View>
          </GlassPlate> : canModify ? <GlassPlate style={arrangeStyles.composer}>
            <View style={[arrangeStyles.inputSurface, { backgroundColor: c.glass.optics ? c.glass.strong : glass.surface }]}>
              {c.glass.optics ? <GlassHighlight corner={19} /> : null}
              <TextInput accessibilityLabel="给训练助手留言" placeholder="告诉助手你想调整什么…" placeholderTextColor={c.textSecondary}
                multiline maxLength={2500} value={input} onChangeText={setInput} editable={!busy}
                style={[arrangeStyles.input, { color: c.text }]} />
            </View>
            <GoalPill title="发送" icon="send-outline" primary disabled={busy || !input.trim() || !configured}
              onPress={() => { followThread.current = true; send(); }} />
          </GlassPlate> : null}
        </View>

        <GoalSheet open={Boolean(sheet)} title={panelTitle} busy={busy} onClose={closeSheet}
          footer={sheet === 'editor' && (manual || extended || (goal.status !== 'draft' && !goal.eventIds.length)) ?
            <GoalPill title="保存目标" primary disabled={busy} onPress={saveManual} /> :
            sheet === 'editor' && canPreview ? <GoalPill title={shortfall ? previewTitle : '确认条件并预览训练'} primary disabled={busy}
            onPress={() => { Keyboard.dismiss(); plan(shortfall); }} /> :
            sheet === 'preview' ? <GoalPill title="确认加入日历" primary disabled={busy} onPress={() => { Keyboard.dismiss(); confirmPlan(); }} /> :
              sheet === 'conflicts' ? <GoalPill title="确认恢复计划" primary disabled={busy || conflicts?.conflicts.some(day => !choices[day.date])}
                onPress={() => { if (conflicts) void run(() => applyResume(goal, conflicts, choices)); }} /> : undefined}>
          {problem || (sheet === 'editor' && conditionProblem)
            ? <IssueCard problem={(problem ?? conditionProblem)!.message} actions={issueActions((problem ?? conditionProblem)!, sheet)} /> : null}
          {busy && sheet ? <View accessibilityLiveRegion="polite"><T color={c.textSecondary}>正在处理…</T></View> : null}
          {sheet === 'editor' && canModify ? <>
            <GoalFold key={'dates-' + editSection} initialOpen={editSection === 'dates'} title="目标与日期" subtitle={profile.title || '名称与训练周期'}>
              {label('目标名称', profile.title ?? '', v => change('title', v))}
              {label('目标描述', profile.description ?? '', v => change('description', v))}
              <DateField label="开始日期" value={profile.start_date} maxDate={profile.end_date} disabled={busy} onChange={v => change('start_date', v)} />
              <DateField label="结束日期" value={profile.end_date} minDate={profile.start_date} disabled={busy} onChange={v => change('end_date', v)} />
              {plannedTotal !== undefined ? <T size={font.small} color={c.textSecondary}>按训练日期自动计算 · {plannedTotal} 场</T> : null}
            </GoalFold>
            <GoalFold key={'time-' + editSection} initialOpen={editSection === 'time'} title="训练时间" subtitle={weekdays ? '周' + weekdays : '选择每周训练日和时段'}>
              <View style={arrangeStyles.chips}>{days.map((day, index) => {
                const value = index + 1;
                const selected = Boolean(profile.weekdays?.includes(value));
                return <GoalPill key={day} title={'周' + day} selected={selected} disabled={busy}
                  onPress={() => change('weekdays', selected ? profile.weekdays?.filter(item => item !== value) :
                    [...(profile.weekdays ?? []), value].sort((a, b) => a - b))} />;
              })}</View>
              <View style={arrangeStyles.chips}>
                <GoalPill title="固定开始" selected={profile.fixedStart === true} onPress={() => change('fixedStart', true)} />
                <GoalPill title="可用时段" selected={!profile.fixedStart} onPress={() => change('fixedStart', false)} />
              </View>
              <TimeField label={profile.fixedStart ? '开始时间' : '最早开始'} value={profile.from} disabled={busy} onChange={v => change('from', v)} />
              <TimeField label={profile.fixedStart ? '最晚结束（选填）' : '最晚结束'} value={profile.to} clearable={profile.fixedStart} disabled={busy} onChange={v => change('to', v || undefined)} />
              {numberField('每次分钟', 'minutes')}
              {numberField('每周次数', 'sessions')}
              {numberField('每周分钟预算', 'weeklyMinutes')}
            </GoalFold>
            <GoalFold key={'equipment-' + editSection} initialOpen={editSection === 'equipment'} title="水平与器材" subtitle={profile.equipment?.join('、') || '训练水平、器材和限制'}>
              <View style={arrangeStyles.chips}>{(['beginner', 'intermediate', 'advanced'] as const).map((level, index) =>
                <GoalPill key={level} title={['入门', '进阶', '高级'][index]} selected={profile.level === level}
                  disabled={busy} onPress={() => change('level', level)} />)}</View>
              {label('现有器材（用顿号分隔）', profile.equipment?.join('、') ?? '', v => change('equipment', v.split('、').filter(Boolean)))}
              {label('需避开动作（用顿号分隔）', profile.restrictions?.join('、') ?? '', v => change('restrictions', v.split('、').filter(Boolean)))}
            </GoalFold>
            {goal.status !== 'draft' ? <GoalPill title="阶段与任务管理" icon="layers-outline"
              disabled={busy} onPress={() => showOverview(true)} /> : null}
            {extended ? <T color={c.textSecondary}>超过 12 周的目标可分次添加训练。保存条件会保留已安排的日期和动作。</T> : null}
            {!extended && tasks.some(task => !protectedIds.includes(task.id)) ? <GoalFold title="训练与动作" subtitle={'可编辑 ' + tasks.filter(task => !protectedIds.includes(task.id)).length + ' 场'}>
              {tasks.filter(task => !protectedIds.includes(task.id)).map(task =>
                <GoalFold key={task.id} title={task.workout.name} subtitle={task.workout.durationMin + ' 分钟 · ' + task.workout.items.length + ' 个动作'}>
                  {label('阶段名称', task.phase, value => {
                    setTasks(previous => previous.map(item => item.id === task.id ? { ...item, phase: value } : item));
                    setPreview(undefined);
                  })}
                  {label('任务名称', task.workout.name, value => updateTask(task, { name: value }))}
                  {label('预计分钟', String(task.workout.durationMin), value => updateTask(task, { minutes: Number(value) }))}
                  {label('完成标准', task.criteria, value => updateTask(task, { criteria: value }))}
                  <View style={arrangeStyles.chips}>{(['low', 'medium', 'high'] as const).map((priority, index) =>
                    <GoalPill key={priority} title={['低优先级', '中优先级', '高优先级'][index]} selected={task.priority === priority}
                      disabled={busy} onPress={() => updateTask(task, { priority })} />)}</View>
                  <GoalPill title={workoutEditor === task.id ? '收起动作编辑' : '编辑训练动作'} disabled={busy}
                    onPress={() => setWorkoutEditor(workoutEditor === task.id ? undefined : task.id)} />
                  {workoutEditor === task.id ? <WorkoutEditor value={task.workout} onChange={workout => {
                    setTasks(previous => previous.map(item => item.id === task.id ? { ...item, workout } : item));
                    setPreview(undefined);
                  }} /> : null}
                  <GoalFold title="前置任务" subtitle={task.prerequisites.length + ' 项已选'}>
                    {tasks.filter(other => other.id !== task.id).map(other => <GoalPill key={other.id}
                      title={other.workout.name} selected={task.prerequisites.includes(other.id)} disabled={busy}
                      onPress={() => {
                        setTasks(previous => previous.map(item => item.id !== task.id ? item : {
                          ...item, prerequisites: item.prerequisites.includes(other.id)
                            ? item.prerequisites.filter(id => id !== other.id) : [...item.prerequisites, other.id],
                        }));
                        setPreview(undefined);
                      }} />)}
                  </GoalFold>
                </GoalFold>)}
            </GoalFold> : null}
            {goal.status !== 'draft' ? <GoalFold title="目标管理" subtitle={statusText[goal.status]}>
              <GoalPill title={goal.status === 'paused' ? '恢复目标' : '暂停目标'} disabled={busy}
                onPress={() => void run(() => goal.status === 'paused' ? resume(goal) : pause(goal))} />
              <GoalPill title="结束目标" disabled={busy} onPress={() => setEndChoice(true)} />
            </GoalFold> : null}
          </> : null}
          {sheet === 'preview' && preview ? <>
            <PlanComparisonPanel busy={busy} report={preview.comparison} onCompare={compareOptions}
              selected={preview.selected} onSelect={selected => setPreview(current => current ? { ...current, selected } : current)} />
            {(preview.comparison?.candidates.find(item => item.id === preview.selected)?.slots ?? preview.result.slots).slice().sort((a, b) => a.date.localeCompare(b.date)).map(slot => {
              const task = tasks.find(item => item.id === slot.id);
              if (!task) return null;
              return <GoalFold key={slot.id} title={task.workout.name}
                subtitle={slot.date + ' ' + clockText(slot.minute) + ' · ' + task.workout.durationMin + ' 分钟'}>
                {task.workout.items.map(item => <T key={item.id}>{item.action} · {item.sets} 组
                  {item.weightKg !== undefined ? ' · ' + item.weightKg + ' kg' : ''}</T>)}
              </GoalFold>;
            })}
            {preview.result.unscheduled.map(row => <T key={row.id}>{tasks.find(item => item.id === row.id)?.workout.name} · {row.reason}</T>)}
            <GoalPill title="继续修改" onPress={closeSheet} disabled={busy} />
          </> : null}
          {sheet === 'conflicts' && conflicts ? <>
            <T color={c.textSecondary}>选择每个同日冲突的处理方式。</T>
            {conflicts.conflicts.map((day, index) => <GoalFold key={day.date} title={day.date}
              subtitle={choices[day.date] ? '已选择' : '待选择'} initialOpen={index === 0}>
              <T>目标训练：{day.own.map(event => event.workout.name).join('、')}</T>
              <T>已有训练：{day.existing.map(event => event.workout.name).join('、')}</T>
              {([['target', '删去本目标的冲突训练'], ['keep', '两边都保留'], ['calendar', '删除原日历冲突训练']] as const)
                .map(([choice, title]) => <GoalPill key={choice} title={title} selected={choices[day.date] === choice} disabled={busy}
                  onPress={() => setChoices(previous => ({ ...previous, [day.date]: choice }))} />)}
            </GoalFold>)}
          </> : null}
          {sheet === 'end' ? <>
            <T>结束后是否保留剩余的日历训练？</T>
            <GoalPill title="保留剩余日程" primary disabled={busy} onPress={() => end(true)} />
            <GoalPill title="移除剩余日程" disabled={busy} onPress={() => end(false)} />
          </> : null}
        </GoalSheet>
      </KeyboardViewport>
    </SafeAreaView>
    </GlassScene>
  );


  function updateTask(task:DraftTask,patch:Record<string,unknown>) {
    setTasks(current=>editedTasks(current,[{index:current.findIndex(t=>t.id===task.id),...patch}]));
    setPreview(undefined);
  }
}
const arrangeStyles = StyleSheet.create({
  pageHeader: { paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  pageBack: { width: 44, height: 52, justifyContent: 'center', alignItems: 'center' },
  header: { marginHorizontal: 11, marginTop: 6, padding: 8, flexDirection: 'row', alignItems: 'center', gap: 6 },
  backButton: { width: 42, height: 46, justifyContent: 'center', alignItems: 'center' },
  thread: { padding: 13, paddingBottom: 16, rowGap: 9 },
  bubble: { alignSelf: 'flex-start', maxWidth: '88%' },
  planCard: { padding: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  clarification: { marginHorizontal: 10, marginBottom: 6, padding: 10, gap: 8 },
  replyRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 7 },
  composer: { marginHorizontal: 10, marginBottom: 6, padding: 6, flexDirection: 'row', alignItems: 'flex-end', gap: 7 },
  inputSurface: { flex: 1, borderRadius: 19 },
  input: { minHeight: 46, maxHeight: 120, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  notice: { marginHorizontal: 14, marginBottom: 6 },
  issueCard: { padding: 12, gap: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
});
