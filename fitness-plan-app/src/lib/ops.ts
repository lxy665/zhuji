import { errorMessage } from '@/lib/errors';
import { estimateDuration, normalizeHHMM, todayStr, uid, validHHMM } from './date';
import { BODY_PARTS } from './library';
import type {
  ActualEntry,
  BodyPart,
  EventStatus,
  ExerciseItem,
  LibraryEntry,
  NewWorkoutInput,
  PlanEvent,
  PlanOp,
  Workout,
  WorkoutItemInput,
} from './types';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function int(v: unknown, fallback: number, min: number, max: number): number {
  const n =
    typeof v === 'number'
      ? v
      : typeof v === 'string' && v.trim() !== ''
        ? Number(v.replace(/[^\d.-]/g, ''))
        : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(max, Math.max(min, n)));
}

function num(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? Math.max(0, Math.min(2000, n)) : undefined;
}

export function normalizeItemInput(raw: WorkoutItemInput): ExerciseItem {
  const action = (raw.action ?? '').trim();
  if (!action) throw new Error('动作名称不能为空');
  const mode = raw.mode === 'time' ? 'time' : 'reps';
  const targetSec = int(raw.targetSec, mode === 'time' ? 60 : 40, 1, 3600);
  return {
    id: uid('item'),
    action,
    mode,
    sets: int(raw.sets, 3, 1, 99),
    ...(mode === 'reps' ? { reps: int(raw.reps, 10, 1, 999) } : {}),
    targetSec,
    restSec: int(raw.restSec, 60, 0, 3600),
    ...(num(raw.weightKg) !== undefined ? { weightKg: num(raw.weightKg) } : {}),
    ...(raw.note ? { note: String(raw.note).trim() } : {}),
  };
}

export function normalizeWorkoutInput(raw: NewWorkoutInput): Workout {
  const name = (raw.name ?? '').trim();
  if (!name) throw new Error('训练名称不能为空');
  if (!Array.isArray(raw.items) || raw.items.length === 0) {
    throw new Error(`训练「${name}」至少要有一个动作`);
  }
  const items = raw.items.map(normalizeItemInput);
  const startRaw = raw.startTime?.trim() ?? '';
  const startTime = validHHMM(startRaw) ? normalizeHHMM(startRaw) : '19:00';
  const durationMin =
    raw.durationMin === undefined ? estimateDuration(items) : int(raw.durationMin, estimateDuration(items), 1, 1440);
  return { id: uid('wk'), name, startTime, durationMin, items };
}

export function statusLabel(status: EventStatus): string {
  switch (status) {
    case 'done':
      return '已完成';
    case 'partial':
      return '部分完成';
    case 'skipped':
      return '跳过';
    default:
      return '未开始';
  }
}

function findEvent(events: PlanEvent[], id: string, errors: string[]): PlanEvent | undefined {
  const ev = events.find((e) => e.id === id);
  if (!ev) errors.push(`找不到训练记录（${id}）`);
  return ev;
}

function clampDate(d: string, errors: string[], label: string): string | undefined {
  const s = d.trim().replace(/[./]/g, '-');
  if (!DATE_RE.test(s)) {
    errors.push(`${label}日期格式应为 YYYY-MM-DD`);
    return undefined;
  }
  return s;
}

function replaceItem(ev: PlanEvent, items: ExerciseItem[]): PlanEvent {
  return {
    ...ev,
    workout: {
      ...ev.workout,
      items,
      durationMin: estimateDuration(items),
    },
  };
}

export function describeOp(op: PlanOp, events: PlanEvent[]): string {
  const ev = 'eventId' in op ? events.find((e) => e.id === op.eventId) : undefined;
  const evName = ev ? `${ev.date}「${ev.workout.name}」` : op && 'eventId' in op ? '(未知训练)' : '';
  switch (op.op) {
    case 'add_event':
      return `新增 ${op.date}「${op.workout.name}」（${op.workout.items?.length ?? 0} 个动作）`;
    case 'patch_event': {
      const bits: string[] = [];
      if (op.date) bits.push(`改到 ${op.date}`);
      if (op.startTime) bits.push(`开始时间 ${op.startTime}`);
      if (op.name) bits.push(`名称改为「${op.name}」`);
      return `调整 ${evName}：${bits.join('，')}`;
    }
    case 'patch_item': {
      const bits: string[] = [];
      if (op.sets !== undefined) bits.push(`${op.sets} 组`);
      if (op.reps !== undefined) bits.push(`${op.reps} 次`);
      if (op.weightKg !== undefined) bits.push(`${op.weightKg} kg`);
      if (op.targetSec !== undefined) bits.push(`每组 ${op.targetSec} 秒`);
      if (op.restSec !== undefined) bits.push(`间歇 ${op.restSec} 秒`);
      if (op.note !== undefined) bits.push(`备注「${op.note}」`);
      return `修改 ${evName} 的「${op.action}」：${bits.join('，') || '无变化'}`;
    }
    case 'add_item':
      return `给 ${evName} 增加「${op.item.action}」`;
    case 'replace_item':
      return `把 ${evName} 的「${op.action}」换成「${op.item.action}」`;
    case 'remove_item':
      return `从 ${evName} 删除「${op.action}」`;
    case 'delete_event':
      return `删除 ${evName}`;
    case 'set_status':
      return `把 ${evName} 标记为「${statusLabel(op.status)}」`;
    case 'add_library_item': {
      const partLabel = BODY_PARTS.find((p) => p.key === op.part)?.label ?? op.part;
      return `把「${op.item.action}」加入模板库 · ${partLabel}`;
    }
    default:
      return '未知操作';
  }
}

export interface ApplyOpsResult {
  events: PlanEvent[];
  applied: number;
  errors: string[];
  descriptions: string[];
}

export function applyOps(events: PlanEvent[], ops: PlanOp[]): ApplyOpsResult {
  let next = events.map((e) => ({ ...e, workout: { ...e.workout, items: e.workout.items.map((i) => ({ ...i })) } }));
  const errors: string[] = [];
  const descriptions: string[] = [];
  let applied = 0;

  for (const op of ops) {
    if (op.op === 'add_library_item') continue;
    const before = next;
    const errorsBefore = errors.length;
    try {
      switch (op.op) {
        case 'add_event': {
          const date = clampDate(op.date, errors, '新增训练 ');
          if (!date) break;
          const workout = normalizeWorkoutInput(op.workout);
          next = [
            ...next,
            {
              id: uid('ev'),
              date,
              workout,
              status: 'pending' as EventStatus,
              createdAt: new Date().toISOString(),
            },
          ];
          break;
        }
        case 'patch_event': {
          const ev = findEvent(next, op.eventId, errors);
          if (!ev) break;
          const date = op.date ? clampDate(op.date, errors, '调整 ') : undefined;
          if (op.date && !date) break;
          const name = op.name?.trim();
          next = next.map((e) =>
            e.id === ev.id
              ? {
                  ...e,
                  date: date ?? e.date,
                  workout: {
                    ...e.workout,
                    ...(name ? { name } : {}),
                    ...(op.startTime && validHHMM(op.startTime)
                      ? { startTime: normalizeHHMM(op.startTime) }
                      : {}),
                  },
                }
              : e
          );
          break;
        }
        case 'patch_item': {
          const ev = findEvent(next, op.eventId, errors);
          if (!ev) break;
          const target = ev.workout.items.find((i) => i.action === op.action);
          if (!target) {
            errors.push(`「${ev.workout.name}」里没有动作「${op.action}」`);
            break;
          }
          const items = ev.workout.items.map((it) => {
            if (it.id !== target.id) return it;
            const mode = it.mode;
            const sets = op.sets === undefined ? it.sets : int(op.sets, it.sets, 1, 99);
            const reps = op.reps === undefined ? it.reps : int(op.reps, it.reps ?? 10, 1, 999);
            const targetSec =
              op.targetSec === undefined ? it.targetSec : int(op.targetSec, it.targetSec, 1, 3600);
            const restSec =
              op.restSec === undefined ? it.restSec : int(op.restSec, it.restSec, 0, 3600);
            const weightKg = op.weightKg === undefined ? it.weightKg : num(op.weightKg);
            return {
              ...it,
              sets,
              ...(mode === 'reps' ? { reps } : {}),
              targetSec,
              restSec,
              ...(weightKg !== undefined ? { weightKg } : {}),
              ...(op.note !== undefined ? { note: op.note || undefined } : {}),
            };
          });
          next = next.map((e) => (e.id === ev.id ? replaceItem(e, items) : e));
          break;
        }
        case 'add_item': {
          const ev = findEvent(next, op.eventId, errors);
          if (!ev) break;
          const item = normalizeItemInput(op.item);
          const items = [...ev.workout.items, item];
          next = next.map((e) => (e.id === ev.id ? replaceItem(e, items) : e));
          break;
        }
        case 'replace_item': {
          const ev = findEvent(next, op.eventId, errors);
          if (!ev) break;
          const target = ev.workout.items.find((i) => i.action === op.action);
          if (!target) {
            errors.push(`「${ev.workout.name}」里没有动作「${op.action}」`);
            break;
          }
          const item = { ...normalizeItemInput(op.item), id: target.id };
          const items = ev.workout.items.map((it) => (it.id === target.id ? item : it));
          next = next.map((e) => (e.id === ev.id ? replaceItem(e, items) : e));
          break;
        }
        case 'remove_item': {
          const ev = findEvent(next, op.eventId, errors);
          if (!ev) break;
          const items = ev.workout.items.filter((i) => i.action !== op.action);
          if (items.length === ev.workout.items.length) {
            errors.push(`「${ev.workout.name}」里没有动作「${op.action}」`);
            break;
          }
          if (items.length === 0) {
            errors.push('不能删除最后一个动作（可以直接删除这场训练）');
            break;
          }
          next = next.map((e) => (e.id === ev.id ? replaceItem(e, items) : e));
          break;
        }
        case 'delete_event': {
          const ev = findEvent(next, op.eventId, errors);
          if (!ev) break;
          if (ev.status !== 'pending') {
            errors.push(`「${ev.date} ${ev.workout.name}」已完成或已记录，不能删除`);
            break;
          }
          next = next.filter((e) => e.id !== op.eventId);
          break;
        }
        case 'set_status': {
          const ev = findEvent(next, op.eventId, errors);
          if (!ev) break;
          next = next.map((e) =>
            e.id === ev.id
              ? {
                  ...e,
                  status: op.status,
                  completedAt: op.status === 'pending' ? undefined : new Date().toISOString(),
                }
              : e
          );
          break;
        }
        default:
          errors.push('不支持的操作');
          break;
      }
    } catch (e) {
      errors.push(errorMessage(e));
    }
    if (next !== before && errors.length === errorsBefore) {
      applied++;
      descriptions.push(describeOp(op, before));
    }
  }

  return { events: next, applied, errors, descriptions };
}

export type LibraryOp = Extract<PlanOp, { op: 'add_library_item' }>;

export function isLibraryOp(op: PlanOp): op is LibraryOp {
  return op.op === 'add_library_item';
}

export interface ApplyLibraryOpsResult {
  library: LibraryEntry[];
  applied: number;
  errors: string[];
  descriptions: string[];
}

/** 模板库相关操作：新增常用动作 */
export function applyLibraryOps(library: LibraryEntry[], ops: PlanOp[]): ApplyLibraryOpsResult {
  const next = library.map((e) => ({ ...e }));
  const errors: string[] = [];
  const descriptions: string[] = [];
  let applied = 0;

  for (const op of ops) {
    if (op.op !== 'add_library_item') continue;
    const part = BODY_PARTS.some((p) => p.key === op.part) ? (op.part as BodyPart) : undefined;
    if (!part) {
      errors.push(`未知的锻炼部位（${String(op.part)}）`);
      continue;
    }
    let item: ExerciseItem;
    try {
      item = normalizeItemInput(op.item);
    } catch (e) {
      errors.push(errorMessage(e));
      continue;
    }
    if (next.some((e) => e.part === part && e.action === item.action)) {
      errors.push(`模板库「${part}」里已有动作「${item.action}」`);
      continue;
    }
    next.push({
      id: uid('lib'),
      part,
      action: item.action,
      mode: item.mode,
      sets: item.sets,
      ...(item.mode === 'reps' ? { reps: item.reps } : {}),
      targetSec: item.targetSec,
      restSec: item.restSec,
    });
    applied++;
    descriptions.push(describeOp(op, []));
  }

  return { library: next, applied, errors, descriptions };
}

/** 由实际完成情况推断状态 */
export function inferStatus(workout: Workout, actuals: Record<string, ActualEntry>): EventStatus {
  const totalPlanned = workout.items.reduce((s, i) => s + i.sets, 0);
  const totalDone = workout.items.reduce((s, i) => s + (actuals[i.id]?.sets ?? 0), 0);
  if (totalDone <= 0) return 'skipped';
  if (totalDone >= totalPlanned) return 'done';
  return 'partial';
}

export function eventDateOrToday(d?: string): string {
  return d && DATE_RE.test(d) ? d : todayStr();
}