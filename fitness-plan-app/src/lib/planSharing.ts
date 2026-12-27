import { addDays, formatDateFull } from './date';
import { clock, clockText, exerciseGroup, isSilent, type Group, type GuidedGoal } from './planning';
import type { ExerciseItem, PlanEvent } from './types';

type ShareItem = Omit<ExerciseItem, 'id' | 'note'>;
export type ShareSession = {
  offset: number; name: string; startTime: string; durationMin: number;
  items: ShareItem[]; group?: Group; phase: string; requires: number[];
};
export type SharedPlan = {
  version: 1; kind: 'goal' | 'calendar'; id: string; title: string; origin?: string; sessions: ShareSession[];
};
export type SharePermission = 'preview' | 'copy';
export type ShareMetadata = {
  id: string; title: string; permission: SharePermission; status: 'active' | 'expired' | 'revoked';
  created_at: string; expires_at: string;
};
export type ShareAccess = { plan: SharedPlan; permission: SharePermission; expires_at: string };
export type SlotOverride = { date?: string; time?: string };
export type SharePlacement = { start: string; first_time?: string; overrides?: Record<number, SlotOverride> };
export type ShareCopyResult = { goal_id: string | null; count: number; first_day: string; already_copied: boolean };
export type PlannedShareSlot = ShareSession & { index: number; date: string; time: string };

const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const idPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const groups: Group[] = ['legs', 'push', 'pull', 'core', 'cardio', 'mobility'];

export const shareLink = (token: string) => 'fitnessplanapp:///share-plan?token=' + token;
export function shareToken(value: string) {
  const input = value.trim();
  if (tokenPattern.test(input)) return input;
  const match = input.match(/fitnessplanapp:\/\/\/?share-plan\?token=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/);
  return match?.[1];
}

function dayNumber(value: string) {
  return Date.parse(value + 'T00:00:00Z') / 86_400_000;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('训练分享文件格式不正确');
  return value as Record<string, unknown>;
}

function string(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('分享中的训练名称有误');
  return value.trim();
}

function numeric(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error('分享中的训练数值有误');
  }
  return value;
}

function integer(value: unknown, min: number, max: number) {
  const number = numeric(value, min, max);
  if (!Number.isInteger(number)) throw new Error('分享中的训练数值应为整数');
  return number;
}

function item(value: unknown): ShareItem {
  const raw = object(value);
  if (raw.mode !== 'reps' && raw.mode !== 'time') throw new Error('分享中的动作类型有误');
  return {
    action: string(raw.action, 255), mode: raw.mode, sets: integer(raw.sets, 1, 2_000_000_000),
    targetSec: integer(raw.targetSec, 1, 2_000_000_000), restSec: integer(raw.restSec, 0, 2_000_000_000),
    ...(raw.reps != null ? { reps: integer(raw.reps, 1, 2_000_000_000) } : {}),
    ...(raw.weightKg != null ? { weightKg: numeric(raw.weightKg, 0, 999_999_999) } : {}),
  };
}

export function readCalendarShare(text: string): SharedPlan {
  if (text.length > 1_500_000) throw new Error('分享文件过大，请分成较短的日期范围');
  let raw: Record<string, unknown>;
  try { raw = object(JSON.parse(text)); } catch { throw new Error('请选择铸己日历生成的训练分享文件'); }
  if (raw.version !== 1 || raw.kind !== 'calendar' || typeof raw.id !== 'string' || !idPattern.test(raw.id) ||
    typeof raw.origin !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.origin) || !Number.isFinite(dayNumber(raw.origin)) ||
    addDays(raw.origin, 0) !== raw.origin || !Array.isArray(raw.sessions) || !raw.sessions.length || raw.sessions.length > 1000) {
    throw new Error('此文件缺少可导入的日历训练');
  }
  const sessions = raw.sessions.map((entry): ShareSession => {
    const value = object(entry);
    if (typeof value.startTime !== 'string' || !clockPattern.test(value.startTime) || !Array.isArray(value.items) ||
      !value.items.length || value.items.length > 200 || (Array.isArray(value.requires) && value.requires.length)) {
      throw new Error('分享中的训练时间或动作有误');
    }
    const items = value.items.map(item);
    return { offset: integer(value.offset, 0, 3660), name: string(value.name, 255), startTime: value.startTime,
      durationMin: integer(value.durationMin, 1, 1440), items,
      group: exerciseGroup(items.map(action => action.action)), phase: '训练计划', requires: [] };
  }).sort((a, b) => a.offset - b.offset || a.startTime.localeCompare(b.startTime));
  return { version: 1, kind: 'calendar', id: raw.id, title: string(raw.title, 120), origin: raw.origin, sessions };
}

export function makeCalendarShare(events: PlanEvent[], from: string, to: string, id: string): SharedPlan {
  const selected = events.filter(event => event.date >= from && event.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date) || a.workout.startTime.localeCompare(b.workout.startTime));
  if (!selected.length) throw new Error('所选日期范围内没有训练');
  const plan = {
    version: 1, kind: 'calendar', id, title: '训练日历分享', origin: from,
    sessions: selected.map(({ date, workout }) => ({
      offset: dayNumber(date) - dayNumber(from), name: workout.name, startTime: workout.startTime,
      durationMin: workout.durationMin, items: workout.items.map(item), requires: [],
    })),
  };
  return readCalendarShare(JSON.stringify(plan));
}

type BusyWorkout = { date: string; start: number; duration: number; name: string; group?: Group };

export function projectShare(plan: SharedPlan, placement: SharePlacement, events: PlanEvent[], goals: GuidedGoal[]):
{ slots: PlannedShareSlot[]; conflicts: string[] } {
  const conflicts: string[] = [];
  const shift = placement.first_time ? clock(placement.first_time) - clock(plan.sessions[0].startTime) : 0;
  const groupsByTask = new Map(goals.flatMap(goal => goal.tasks.map(task => [task.id, task.group] as const)));
  const busy: BusyWorkout[] = events
    .filter(event => event.status !== 'skipped' && (event.status === 'done' || event.status === 'partial' || !isSilent(event.id, goals)))
    .map(event => ({ date: event.date, start: clock(event.workout.startTime), duration: event.workout.durationMin,
      name: event.workout.name, group: groupsByTask.get(event.id) ?? exerciseGroup(event.workout.items.map(action => action.action)) }));
  const slots: PlannedShareSlot[] = [];
  const intendedDates = plan.sessions.map((session, index) => placement.overrides?.[index]?.date ?? addDays(placement.start, session.offset));
  const goalDays = new Set<string>();
  for (const [index, session] of plan.sessions.entries()) {
    const override = placement.overrides?.[index];
    const date = intendedDates[index];
    const start = override?.time ? clock(override.time) : clock(session.startTime) + shift;
    if (date < placement.start || date > addDays(placement.start, plan.kind === 'goal' ? 730 : 3660)) {
      conflicts.push('「' + session.name + '」超出导入日期范围，请重新选择日期。');
    }
    for (const dependency of session.requires) {
      if (intendedDates[dependency] >= date) {
        conflicts.push('「' + session.name + '」需要排在「' + plan.sessions[dependency].name + '」之后。');
      }
    }
    if (start < 0 || start + session.durationMin > 1440 ||
      (plan.kind === 'goal' && start + session.durationMin === 1440)) {
      conflicts.push('「' + session.name + '」超出当天，请调整开始时间。');
      continue;
    }
    const group = session.group ?? exerciseGroup(session.items.map(action => action.action));
    const timeConflict = busy.find(other => other.date === date &&
      start < other.start + other.duration && other.start < start + session.durationMin);
    const restConflict = group && group !== 'cardio' && group !== 'mobility' && busy.find(other =>
      other.group === group && Math.abs(dayNumber(other.date) - dayNumber(date)) <= 1);
    const label = '「' + session.name + '」（' + formatDateFull(date) + ' ' + clockText(start) + '）';
    if (timeConflict) conflicts.push(label + '与「' + timeConflict.name + '」时间重叠。');
    else if (restConflict) conflicts.push(label + '与「' + restConflict.name + '」的恢复间隔不足。');
    if (plan.kind === 'goal' && goalDays.has(date)) conflicts.push(label + '与另一目标场次同日，请选择其他日期。');
    goalDays.add(date);
    slots.push({ ...session, index, date, time: clockText(start) });
    busy.push({ date, start, duration: session.durationMin, name: session.name, group });
  }
  return { slots, conflicts };
}

export function copiedCalendarEvents(slots: PlannedShareSlot[], makeId: () => string): PlanEvent[] {
  const createdAt = new Date().toISOString();
  return slots.map(slot => ({
    id: makeId(), date: slot.date, status: 'pending', createdAt,
    workout: { id: makeId(), name: slot.name, startTime: slot.time, durationMin: slot.durationMin,
      items: slot.items.map(action => ({ ...action, id: makeId() })) },
  }));
}
