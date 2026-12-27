import { addDays, formatDateFull } from './date';
import {
  busyTimes, clock, clockText, exerciseGroup, isSilent, scheduleLocally, trainingPlanWindowValid,
  type DraftTask, type GoalForm, type GuidedGoal, type Schedule, type Slot,
} from './planning';
import { comparePlans, verifyComparedSlots, type PlanCandidate, type PlanComparison } from './planComparison';
import type { AppData, PlanEvent } from './types';

export type FeedbackKind = 'missed' | 'partial' | 'fatigue' | 'availability' | 'deadline';
export type ReplanInput = {
  id: string; goal_id: string; kind: FeedbackKind; event_id?: string; notes?: string;
  availability?: GoalForm['availability']; deadline?: string;
};
export type ReplanAction = 'accept' | 'reject' | 'undo';
type ReplanStatus = 'pending' | 'infeasible' | 'timeout' | 'no_change' | 'accepted' | 'rejected' | 'undone';
type Brief = { date: string; time: string; name: string; sets: number };
export type ReplanView = {
  id: string; version: number; created_at: string; status: ReplanStatus; kind: FeedbackKind;
  reason: string; message: string;
  issue?: 'before_window' | 'past_deadline' | 'no_pending' | 'fixed_sessions'; feedback: string; first: string; last: string; solver?: string;
  frozen: { id: string; date: string; name: string }[];
  changes: { id: string; before: Brief | null; after: Brief }[];
  evidence: { days: { date: string; sets: number; groups: string[] }[]; consecutive: number;
    recent_sets: number; previous_sets: number; group_days?: Record<string, Record<string, number>> };
  actions: { action: ReplanAction; at: string }[];
  undone_ids?: string[];
  can_compare?: boolean;
  selected_candidate?: string;
};
export type LocalReplan = ReplanView & {
  goalId: string; fingerprint: string; day: string; installed?: string;
  schedule?: Schedule; baseline?: Slot[];
  original: GuidedGoal; updated?: GuidedGoal; before?: Record<string, PlanEvent | null>; after?: Record<string, PlanEvent | null>;
};

export type ReplanCandidate = PlanCandidate & { changes: ReplanView['changes']; actionable: boolean };
export type ReplanComparison = Omit<PlanComparison, 'candidates'> & { candidates: ReplanCandidate[] };

export const triggerNames: Record<FeedbackKind, string> = {
  missed: '漏训', partial: '部分完成', fatigue: '训练疲劳', availability: '时间变化', deadline: '期限变化',
};
export const windowDays = 14;
export function planningDay(now = new Date()): string {
  return new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}

export const unstarted = (event: PlanEvent) => event.status === 'pending' && !event.startedAt && !event.completedAt
  && !event.actualDurationSec && !Object.keys(event.actuals ?? {}).length;

export function trainingEvidence(events: PlanEvent[], goals: GuidedGoal[], today: string): ReplanView['evidence'] {
  const groups = new Map(goals.flatMap(goal => goal.tasks.map(task => [task.id, task.group] as const)));
  const first = addDays(today, -13);
  const week = addDays(today, -6);
  const byDay = new Map<string, { date: string; sets: number; groups: Set<string> }>();
  const groupDays: Record<string, Record<string, number>> = {};
  for (const event of events) {
    if (event.date < first || event.date > today || !['done', 'partial'].includes(event.status)) continue;
    const day = byDay.get(event.date) ?? { date: event.date, sets: 0, groups: new Set<string>() };
    const actualSets = Object.values(event.actuals ?? {}).reduce((sum, action) => sum + action.sets, 0);
    day.sets += actualSets;
    const group = groups.get(event.id) ?? exerciseGroup(event.workout.items.map(item => item.action));
    if (group) {
      day.groups.add(group);
      if (actualSets > 0) {
        const load = groupDays[group] ??= {};
        load[event.date] = (load[event.date] ?? 0) + actualSets;
      }
    }
    byDay.set(event.date, day);
  }
  let consecutive = 0;
  for (let day = byDay.has(today) ? today : addDays(today, -1); byDay.has(day); day = addDays(day, -1)) consecutive++;
  const days = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)).map(day => ({ ...day, groups: [...day.groups].sort() }));
  return { days, consecutive, group_days: groupDays, recent_sets: days.filter(d => d.date >= week).reduce((n, d) => n + d.sets, 0),
    previous_sets: days.filter(d => d.date < week).reduce((n, d) => n + d.sets, 0) };
}

function recoveryLoad(evidence: ReplanView['evidence'], group: DraftTask['group'], nextDay: string, today: string) {
  const groupDays = evidence.group_days?.[group] ?? {};
  const firstRecentDay = addDays(today, -6);
  const recentDays = Object.keys(groupDays).filter(day => day >= firstRecentDay).sort();
  const recentSets = recentDays.reduce((sum, day) => sum + groupDays[day], 0);
  const previousSets = Object.entries(groupDays).reduce((sum, [day, sets]) => sum + (day < firstRecentDay ? sets : 0), 0);
  const higherLoad = recentDays.length >= 2 && previousSets > 0 &&
    recentSets >= previousSets + 3 && recentSets * 4 >= previousSets * 5;
  const latestDay = recentDays.at(-1);
  const closeSessions = recentDays.some((day, index) => index > 0 && day >= addDays(today, -2) &&
    recentDays[index - 1] === addDays(day, -1));
  const shortRecovery = group !== 'cardio' && group !== 'mobility' &&
    (closeSessions || (latestDay !== undefined && addDays(latestDay, 1) === nextDay));
  return { recentSets, previousSets, reduce: higherLoad && shortRecovery };
}

function fingerprint(data: AppData) {
  let hash = 2166136261;
  const text = JSON.stringify([data.events, data.planning]);
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return text.length + ':' + (hash >>> 0);
}

function brief(event: PlanEvent): Brief {
  return { date: event.date, time: event.workout.startTime, name: event.workout.name,
    sets: event.workout.items.reduce((n, item) => n + item.sets, 0) };
}

export function buildLocalReplan(input: ReplanInput, data: AppData, makeId: () => string, today = planningDay()): LocalReplan {
  const target = data.planning.find(goal => goal.id === input.goal_id);
  if (target?.status !== 'active' || !target.goal) throw new Error('仅进行中的训练目标可以重新规划');
  const original = target.goal;
  const config = { ...original, availability: input.availability ?? original.availability,
    end_date: input.deadline ?? original.end_date };
  if (!trainingPlanWindowValid(config)) throw new Error('训练日期或可用时段无效，请调整后重试');
  const first = [addDays(today, 1), config.start_date].sort()[1];
  const horizon = addDays(today, windowDays);
  const last = [config.end_date, horizon].sort()[0];
  const evidence = trainingEvidence(data.events, data.planning, today);
  const reasons: Record<FeedbackKind, string> = {
    missed: '将漏训作为一场补练，原日期的记录保留。',
    partial: '根据部分完成的实际记录和恢复间隔检查后续安排。',
    fatigue: '根据疲劳反馈、同部位实际训练量和场次间隔检查后续安排。',
    availability: '用更新的可训练日和时段重新安排窗口内的训练。',
    deadline: '用更新的目标结束日期重新安排窗口内的训练。',
  };
  const linked = new Map(data.events.filter(event => target.eventIds.includes(event.id)).map(event => [event.id, event]));
  const moving = new Set([...linked.values()].filter(event => event.date >= first && event.date <= horizon && unstarted(event)).map(event => event.id));
  const view: LocalReplan = {
    id: input.id, version: Math.max(0, ...(data.localReplans ?? []).filter(row => row.goalId === target.id).map(row => row.version))+1,
    goalId: target.id, created_at: new Date().toISOString(), status: 'infeasible', kind: input.kind,
    fingerprint: fingerprint(data), day: today, original: target, reason: reasons[input.kind], message: '',
    first, last, feedback: input.notes ?? '', evidence, actions: [], changes: [],
    frozen: [...linked.values()].filter(event => !moving.has(event.id)).map(e => ({ id:e.id, date:e.date, name:e.workout.name })),
  };
  if (first > horizon) return {
    ...view, issue: 'before_window',
    message: '目标将于' + formatDateFull(first) + '开始，最早可在' + formatDateFull(addDays(first, -windowDays)) + '预览调整。',
  };
  if (first > last) return {
    ...view, issue: 'past_deadline',
    message: '目标期限截至' + formatDateFull(last) + '，当前只调整明天起的训练。请选择新的结束日期后再预览。',
  };
  if (config.end_date < original.end_date && [...linked.values()].some(event => event.date > config.end_date && !moving.has(event.id))) {
    return { ...view, issue: 'fixed_sessions', message: '新期限之前安排不下所有场次，其中有训练已开始、有记录或在本次调整窗口之外。请选择能保留这些场次的结束日期。' };
  }
  const source = input.event_id ? linked.get(input.event_id) : undefined;
  const base = target.tasks.find(t => t.id === source?.id);
  if (input.kind === 'missed' && (!source || !base || source.date > today || (source.status !== 'skipped' && (source.date >= today || !unstarted(source))))) {
    return { ...view, message: '请选择这个目标下的一场漏训。' };
  }
  if (input.kind === 'partial' && source?.status !== 'partial') return { ...view, message: '请选择一场部分完成的训练。' };
  if (input.kind === 'missed' && target.tasks.some(t => t.replacementFor === source?.id && linked.has(t.id))) {
    return { ...view, message: '这条漏训已经安排过补练。可在版本记录中查看。' };
  }
  if (input.kind === 'missed' && target.tasks.length >= 84) return { ...view, message: '目标已达到场次上限。可调整已有未来训练。' };
  let tasks = target.tasks.filter(t => moving.has(t.id)).map(task => ({ ...task, workout: linked.get(task.id)!.workout, required: true }));
  const replacement = input.kind === 'missed' && base && source
    ? { ...base, id: makeId(), replacementFor: source.id, required: true, workout: source.workout } : undefined;
  if (replacement) tasks.push(replacement);
  if (!tasks.length) return { ...view, issue: 'no_pending', message: '未来 14 天内没有可调整的未开始训练。请在目标日历查看下一场未开始的训练，等它进入调整窗口后再预览。' };
  if (input.kind === 'fatigue' || input.kind === 'partial') {
    const fatigue = input.kind === 'fatigue';
    const recentGroup = evidence.days.slice().reverse().flatMap(day => day.groups)
      .find(group => group !== 'cardio' && group !== 'mobility');
    const preferredGroup = base?.group ?? (source ? exerciseGroup(source.workout.items.map(item => item.action)) : recentGroup);
    const ordered = [...tasks].sort((a, b) => linked.get(a.id)!.date.localeCompare(linked.get(b.id)!.date)
      || a.workout.startTime.localeCompare(b.workout.startTime));
    const chosen = ordered.find(task => task.group === preferredGroup) ?? (fatigue ? ordered[0] : undefined);
    if (chosen) {
      const load = recoveryLoad(evidence, chosen.group, linked.get(chosen.id)!.date, today);
      const reduction = fatigue ? (load.reduce ? 2 : 1) : (load.reduce ? 1 : 0);
      if (reduction) {
        if (load.reduce) view.reason = '同部位最近 7 天实做 ' + load.recentSets +
          ' 组，前 7 天为 ' + load.previousSets + ' 组，近期场次间隔也偏短。结合' +
          (fatigue ? '疲劳反馈' : '部分完成记录') + '，建议下一场每个动作最多减 ' + reduction + ' 组，至少保留 1 组。';
        else view.reason = '根据你的疲劳反馈，建议下次训练每个动作减 1 组，至少保留 1 组。';
        const items = chosen.workout.items.map(item => ({ ...item, sets: Math.max(1, item.sets - reduction) }));
        if (items.some((item, index) => item.sets !== chosen.workout.items[index].sets)) {
          tasks = tasks.map(task => task.id === chosen.id ? { ...task, workout: { ...task.workout, items } } : task);
        } else if (fatigue) {
          return { ...view, status: 'no_change', reason: '已根据疲劳反馈核对下一场的组数。',
            message: '下一场已经是每个动作一组。可改为调整训练日期或时段。' };
        } else {
          view.reason = '近期同部位训练量增加且场次间隔偏短。下一场已是每个动作一组，继续检查排程。';
        }
      }
    }
  }
  const ids = new Set(tasks.map(t => t.id));
  if (tasks.some(t => t.prerequisites.some(id => !ids.has(id) && !linked.has(id)))) {
    return { ...view, message: '有前置训练已不在日历，请检查目标下的关联训练。' };
  }
  const limits = Object.fromEntries(tasks.map(task => [task.id, {
    after: task.prerequisites.filter(i => !ids.has(i)).map(i => linked.get(i)!.date).sort().at(-1),
    before: target.tasks.filter(t => linked.has(t.id) && !moving.has(t.id) && t.prerequisites.includes(task.id))
      .map(t => linked.get(t.id)!.date).sort()[0],
  }]));
  const schedule: Schedule = {
    goal: { ...config, start_date: first, end_date: last },
    tasks: tasks.map(t => ({ ...t, prerequisites: t.prerequisites.filter(id => ids.has(id)) })),
    busy: busyTimes(data.events, data.planning, [...moving])
      .filter(block => block.date >= addDays(first, -7) && block.date <= addDays(last, 7)),
    preferred: [...moving].map(id => ({ id, date: linked.get(id)!.date, minute: clock(linked.get(id)!.workout.startTime) })),
    minimize_changes: true, fixed_start: !input.availability && target.profile?.fixedStart, limits,
  };
  const result = scheduleLocally(schedule);
  view.solver = result.status;
  if (!result.valid) return {
    ...view, status: result.status === 'UNKNOWN' ? 'timeout' : 'infeasible',
    message: result.status === 'UNKNOWN' ? '这次排程用时较长。可以重新预览，或增加可训练的日期和时段。'
      : '现有训练日、时段和恢复间隔无法同时容纳这些场次。可以增加可训练的日期、放宽时段，或调整结束日期。',
  };
  let profile = { ...target.profile };
  if (input.deadline) profile = { ...profile, end_date: input.deadline, durationWeeks: undefined };
  if (input.availability) {
    const a = input.availability;
    profile = { ...profile, weekdays: a.weekdays, from: a.start_time, to: a.end_time, sessions: a.sessions_per_week,
      weeklyMinutes: a.minutes_per_week, fixedStart: false };
  }
  const revised = new Map(tasks.map(task => [task.id, task]));
  const updatedTasks: DraftTask[] = target.tasks.map(task => revised.has(task.id) ? { ...task, workout: revised.get(task.id)!.workout } : task);
  if (replacement) updatedTasks.push(replacement);
  const updated = { ...target, goal: config, profile, tasks: updatedTasks, eventIds: [...target.eventIds, ...(replacement ? [replacement.id] : [])] };
  return materializeLocal({ ...view, schedule, baseline: result.slots, updated, can_compare: true }, data, result.slots);
}

function materializeLocal(row: LocalReplan, data: AppData, slots: Slot[]): LocalReplan {
  const before: Record<string, PlanEvent | null> = {}, after: Record<string, PlanEvent | null> = {};
  const revised = new Map(row.schedule!.tasks.map(task => [task.id, task]));
  const linked = new Map(data.events.filter(event => row.original.eventIds.includes(event.id)).map(event => [event.id, event]));
  const changes: ReplanView['changes'] = [];
  for (const slot of slots) {
    const past = linked.get(slot.id);
    const workout = { ...revised.get(slot.id)!.workout, startTime: clockText(slot.minute) };
    const event: PlanEvent = { ...(past ?? { id: slot.id, status: 'pending', createdAt: row.created_at }), date: slot.date, workout };
    if (past && past.date === event.date && JSON.stringify(past.workout) === JSON.stringify(event.workout)) continue;
    before[slot.id] = past ?? null;
    after[slot.id] = event;
    changes.push({ id: slot.id, before: past ? brief(past) : null, after: brief(event) });
  }
  if (!changes.length && sameSnapshot(row.updated?.goal, row.original.goal)) {
    return { ...row, before, after, changes, status: 'no_change', message: '当前安排已经符合这些条件，可以继续原计划。' };
  }
  return { ...row, before, after, changes, status: 'pending', message: '已通过训练日、时长、冲突和恢复间隔检查。' };
}

export async function compareLocalRevision(row: LocalReplan, data: AppData, preferredDays: number[], today = planningDay()): Promise<ReplanComparison> {
  if (!row.schedule || !row.baseline || row.fingerprint !== fingerprint(data) || row.day !== today) {
    throw new Error('日历、草案或训练日期已有变化，请重新预览');
  }
  const report = await comparePlans(row.schedule, row.baseline, preferredDays);
  return { ...report, candidates: report.candidates.map(candidate => {
    const variant = materializeLocal(row, data, candidate.slots);
    return { ...candidate, changes: variant.changes, actionable: variant.status === 'pending' };
  }) };
}

function sameSnapshot(left: unknown, right: unknown) {
  const ordered = (_key: string, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value;
  return JSON.stringify(left, ordered) === JSON.stringify(right, ordered);
}

function goalWithoutMessages(goal: GuidedGoal) {
  const { messages, ...details } = goal;
  return details;
}

function undoConflict(version: number, event: PlanEvent, reason: string): never {
  throw new Error('无法撤销版本 ' + version + '。「' + event.workout.name + '」（' +
    formatDateFull(event.date) + ' ' + event.workout.startTime + '）' + reason + '。本次未撤销任何版本。');
}

function undoLocalChain(data: AppData, selected: LocalReplan, today: string): AppData {
  const history = data.localReplans ?? [];
  const chain = history.filter(row => row.goalId === selected.goalId && row.version >= selected.version &&
    row.status === 'accepted').sort((a, b) => b.version - a.version);
  let projected = data.planning.find(goal => goal.id === selected.goalId);
  if (!projected) throw new Error('训练目标不存在。本次未撤销任何版本。');
  const calendar = new Map(data.events.map(event => [event.id, event]));
  const otherGoals = data.planning.filter(goal => goal.id !== selected.goalId);

  for (const row of chain) {
    if (!row.before || !row.after || !row.updated) throw new Error('调整记录不完整。本次未撤销任何版本。');
    for (const [id, previous] of Object.entries(row.before)) {
      const current = calendar.get(id);
      const expected = row.after[id];
      const reference = current ?? expected ?? previous;
      if (current && !unstarted(current)) undoConflict(row.version, current, '已开始、已有实际记录或已标记完成或跳过');
      if (previous && previous.date <= today) undoConflict(row.version, previous, '的训练日期已到或已过');
      if (current && current.date <= today) undoConflict(row.version, current, '的训练日期已到或已过');
      if (reference && !sameSnapshot(current ?? null, expected)) undoConflict(row.version, reference, '在接受调整后已被修改或删除');
    }
    if (!sameSnapshot(goalWithoutMessages(projected), goalWithoutMessages(row.updated))) {
      throw new Error('无法撤销版本 ' + row.version + '。训练目标的条件或任务已有其他修改。本次未撤销任何版本。');
    }
    projected = { ...row.original, messages: projected.messages };
    for (const [id, event] of Object.entries(row.before)) {
      if (event) calendar.set(id, event);
      else calendar.delete(id);
    }
    const goals = [...otherGoals, projected];
    const groups = new Map(goals.flatMap(goal => goal.tasks.map(task => [task.id, task.group] as const)));
    const groupFor = (event: PlanEvent) => groups.get(event.id) ?? exerciseGroup(event.workout.items.map(item => item.action));
    for (const [id, event] of Object.entries(row.before)) {
      const current = row.after[id];
      if (!event || (current && event.date === current.date && event.workout.startTime === current.workout.startTime &&
        event.workout.durationMin === current.workout.durationMin)) continue;
      const start = clock(event.workout.startTime);
      const group = groupFor(event);
      for (const other of calendar.values()) {
        if (other.id === id || other.status === 'skipped' ||
          (other.status !== 'done' && other.status !== 'partial' && isSilent(other.id, goals))) continue;
        const otherStart = clock(other.workout.startTime);
        if (event.date === other.date && start < otherStart + other.workout.durationMin &&
          otherStart < start + event.workout.durationMin) undoConflict(row.version, event, '与「' + other.workout.name + '」时间重叠');
        if (group && group !== 'cardio' && group !== 'mobility' && group === groupFor(other) &&
          other.date >= addDays(event.date, -1) && other.date <= addDays(event.date, 1)) {
          undoConflict(row.version, event, '与「' + other.workout.name + '」的恢复间隔不足');
        }
      }
    }
  }
  const at = new Date().toISOString();
  const ids = new Set(chain.map(row => row.id));
  const restored = projected;
  return { ...data, events: [...calendar.values()],
    planning: data.planning.map(goal => goal.id === selected.goalId ? restored : goal),
    localReplans: history.map(row => ids.has(row.id) ? {
      ...row, status: 'undone', actions: [...row.actions, { action: 'undo', at }],
    } : row) };
}

export function applyLocalReplan(data: AppData, incoming: LocalReplan, action?: ReplanAction, today = planningDay(),
  candidate?: Pick<PlanCandidate, 'id' | 'slots'>): AppData {
  const history = data.localReplans ?? [];
  let row = history.find(revision => revision.id === incoming.id);
  if (!action) {
    if (row) return data;
    if (incoming.fingerprint !== fingerprint(data)) throw new Error('日历已变化，请重新预览');
    return { ...data, localReplans: [incoming, ...history] };
  }
  if (!row) throw new Error('调整版本不存在');
  const status = { accept: 'accepted', reject: 'rejected', undo: 'undone' }[action] as ReplanStatus;
  if (row.status === status) {
    if (candidate && row.selected_candidate !== candidate.id) throw new Error('这个版本已应用另一套方案');
    return data;
  }
  if (action === 'accept' && candidate && (row.status === 'pending' || row.status === 'no_change')) {
    if (!row.schedule || !row.baseline || row.fingerprint !== fingerprint(data) || row.day !== today
      || !verifyComparedSlots(row.schedule, row.baseline, candidate.slots)) throw new Error('方案已变化，请重新比较');
    row = { ...materializeLocal(row, data, candidate.slots), selected_candidate: candidate.id };
  }
  if (row.status !== (action === 'undo' ? 'accepted' : 'pending')) throw new Error('调整状态已经变化');
  if (action === 'undo') return undoLocalChain(data, row, today);
  let next = data;
  if (action === 'accept') {
    if (row.fingerprint !== fingerprint(data) || row.day !== today) {
      throw new Error('日历或目标已有变化，请重新规划。原计划已保留。');
    }
    const desired = row.after!;
    if (Object.keys(desired).some(id => {
      const event = data.events.find(e => e.id === id);
      return (event && (!unstarted(event) || event.date <= today)) || (desired[id] && desired[id].date <= today);
    })) throw new Error('有训练已经开始或变为历史记录，请重新规划。');
    const goal = row.updated!;
    next = { ...data, planning: data.planning.map(g => g.id === row.goalId ? goal : g),
      events: [...data.events.filter(event => !(event.id in desired)), ...Object.values(desired).filter(e => e !== null)] };
  }
  const updated = { ...row, status, installed: action === 'accept' ? fingerprint(next) : row.installed,
    actions: [...row.actions, { action, at: new Date().toISOString() }] };
  return { ...next, localReplans: history.map(revision => revision.id === row.id ? updated : revision) };
}
