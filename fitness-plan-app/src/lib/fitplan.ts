import {
  addDays,
  eachDate,
  estimateDuration,
  isoWeekday,
  normalizeHHMM,
  pad2,
  startOfWeek,
  todayStr,
  uid,
  validHHMM,
} from './date';
import type { ExerciseItem, ExerciseMode, ScheduleEntry, Workout } from './types';

export const FITPLAN_FORMAT = 'fitplan';
export const FITPLAN_VERSION = 1;

export interface FitplanImport {
  planName?: string;
  workouts: Workout[];
  entries: ScheduleEntry[];
  warnings: string[];
}

export class FitplanError extends Error {}

type Dict = Record<string, unknown>;

const ALIASES = {
  rootWorkouts: ['workouts', 'templates', 'plans', '计划', '训练计划', '模板'],
  rootSchedule: ['schedule', 'schedules', '安排', '日程', '排期'],
  rootName: ['name', 'planName', '计划名称', '名称', 'title'],
  name: ['name', '训练名称', '名称', 'title', 'workoutName'],
  startTime: ['startTime', 'start_time', '开始时间', '时间', 'start'],
  durationMin: ['durationMin', 'duration', '时长', '时长分钟', 'durationMinutes'],
  items: ['items', 'exercises', '项目', '动作', '动作列表', 'exerciseList'],
  action: ['action', 'name', '动作', '名称', 'exercise', '动作名称'],
  mode: ['mode', 'type', '类型', '模式'],
  sets: ['sets', '组数', '组'],
  reps: ['reps', '次数', '每组次数', '每组个数', 'rep'],
  targetSec: ['targetSec', 'target', '目标时间', '目标秒', '每组时长', '目标用时'],
  restSec: ['restSec', 'rest', '间歇时间', '间歇', '组间间歇', '休息'],
  weightKg: ['weightKg', 'weight', '重量', '重量kg', '负重'],
  note: ['note', 'notes', '备注', '说明'],
  date: ['date', '日期'],
  dates: ['dates', '日期列表', 'days'],
  range: ['range', 'dateRange', '范围', '日期范围', 'period'],
  from: ['from', 'start', '开始日期', '起', '开始'],
  to: ['to', 'end', '结束日期', '止', '结束'],
  weekdays: ['weekdays', 'weekday', '星期', '周几', '每周', '重复'],
  exclude: ['exclude', 'excludeDates', '排除', '排除日期', 'skip'],
  workoutRef: ['workout', 'plan', 'template', '训练', '计划名称', 'workoutName', '训练内容'],
} as const;

const has = (o: Dict, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function pick(o: Dict, aliases: readonly string[]): unknown {
  for (const key of aliases) {
    if (has(o, key) && o[key] !== undefined && o[key] !== null && o[key] !== '') return o[key];
  }
  return undefined;
}

function asDict(v: unknown, label: string): Dict {
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    throw new FitplanError(`${label} 应该是一个对象`);
  }
  return v as Dict;
}

function asString(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number') return String(v);
  return fallback;
}

function asNumber(v: unknown, fallback: number): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v.replace(/[^\d.-]/g, ''));
    if (Number.isFinite(n) && v.trim() !== '') return n;
  }
  return fallback;
}

/** 支持 45 / "45" / "45s" / "1:30" / "1m30s" / "2分钟" */
export function parseSeconds(v: unknown, fallback: number): number {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, Math.round(v));
  if (typeof v !== 'string') return fallback;
  const s = v.trim().toLowerCase();
  if (!s) return fallback;
  const colon = /^(\d+):(\d{1,2})$/.exec(s);
  if (colon) return Number(colon[1]) * 60 + Number(colon[2]);
  let total = 0;
  let matched = false;
  const m = /(\d+(?:\.\d+)?)\s*(小时|时|h|分钟|分|min|m|秒|s)/g;
  let part: RegExpExecArray | null;
  while ((part = m.exec(s))) {
    matched = true;
    const n = Number(part[1]);
    const unit = part[2];
    if (unit === '小时' || unit === '时' || unit === 'h') total += n * 3600;
    else if (unit === '分钟' || unit === '分' || unit === 'min' || unit === 'm') total += n * 60;
    else total += n;
  }
  if (matched) return Math.round(total);
  const plain = Number(s.replace(/[^\d.-]/g, ''));
  return Number.isFinite(plain) && s !== '' ? Math.round(plain) : fallback;
}

const WEEKDAY_MAP: Record<string, number> = {
  '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7,
  mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
  sun: 7, sunday: 7,
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7,
  周一: 1, 周二: 2, 周三: 3, 周四: 4, 周五: 5, 周六: 6, 周日: 7, 周天: 7,
  星期一: 1, 星期二: 2, 星期三: 3, 星期四: 4, 星期五: 5, 星期六: 6, 星期日: 7, 星期天: 7,
};

function parseWeekday(v: unknown): number | null {
  if (typeof v === 'number') {
    const n = Math.round(v);
    return n >= 1 && n <= 7 ? n : null;
  }
  if (typeof v !== 'string') return null;
  const key = v.trim().toLowerCase();
  return WEEKDAY_MAP[key] ?? null;
}

function normalizeDate(v: unknown, label: string): string {
  const s = asString(v).replace(/[./]/g, '-');
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (!m) throw new FitplanError(`${label} 日期格式错误："${asString(v)}"，应为 YYYY-MM-DD`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) {
    throw new FitplanError(`${label} 日期不合法："${asString(v)}"`);
  }
  return `${y}-${pad2(mo)}-${pad2(d)}`;
}

function normalizeMode(v: unknown): ExerciseMode {
  const s = asString(v).toLowerCase();
  if (['time', '计时', '按时间', 'duration'].includes(s)) return 'time';
  return 'reps';
}

function normalizeItem(raw: unknown, index: number, workoutLabel: string): ExerciseItem {
  const o = asDict(raw, `${workoutLabel} 的第 ${index + 1} 个动作`);
  const action = asString(pick(o, ALIASES.action));
  if (!action) throw new FitplanError(`${workoutLabel} 的第 ${index + 1} 个动作缺少动作名称`);
  const mode = normalizeMode(pick(o, ALIASES.mode));
  const sets = Math.max(1, Math.min(99, Math.round(asNumber(pick(o, ALIASES.sets), 3))));
  const targetSec = Math.max(
    1,
    Math.min(3600, parseSeconds(pick(o, ALIASES.targetSec), mode === 'time' ? 60 : 40))
  );
  const restSec = Math.max(0, Math.min(3600, parseSeconds(pick(o, ALIASES.restSec), 60)));
  const repsRaw = pick(o, ALIASES.reps);
  const reps = mode === 'reps' ? Math.max(1, Math.min(999, Math.round(asNumber(repsRaw, 10)))) : undefined;
  const weightRaw = pick(o, ALIASES.weightKg);
  const weight = weightRaw === undefined ? undefined : Math.max(0, asNumber(weightRaw, 0));
  const note = asString(pick(o, ALIASES.note));
  return {
    id: uid('item'),
    action,
    mode,
    sets,
    ...(mode === 'reps' ? { reps } : {}),
    targetSec,
    restSec,
    ...(weight !== undefined ? { weightKg: weight } : {}),
    ...(note ? { note } : {}),
  };
}

function normalizeWorkout(raw: unknown, fallbackName: string): Workout {
  const o = asDict(raw, `训练计划「${fallbackName}」`);
  const name = asString(pick(o, ALIASES.name), fallbackName) || fallbackName;
  const itemsRaw = pick(o, ALIASES.items);
  if (!Array.isArray(itemsRaw) || itemsRaw.length === 0) {
    throw new FitplanError(`训练计划「${name}」缺少 items（动作列表），至少要有一个动作`);
  }
  const items = itemsRaw.map((it, i) => normalizeItem(it, i, `训练计划「${name}」`));
  const startTimeRaw = asString(pick(o, ALIASES.startTime), '19:00');
  const startTime = validHHMM(startTimeRaw) ? normalizeHHMM(startTimeRaw) : normalizeHHMM(startTimeRaw, '19:00');
  const durationGiven = pick(o, ALIASES.durationMin);
  const durationMin =
    durationGiven === undefined
      ? estimateDuration(items)
      : Math.max(1, Math.min(24 * 60, Math.round(asNumber(durationGiven, estimateDuration(items)))));
  return { id: uid('wk'), name, startTime, durationMin, items };
}

function collectWorkouts(root: Dict): { list: Workout[]; byName: Map<string, Workout> } {
  const raw = pick(root, ALIASES.rootWorkouts);
  const list: Workout[] = [];
  const byName = new Map<string, Workout>();
  if (!raw) {
    throw new FitplanError('文件缺少 workouts（训练计划定义）字段');
  }
  if (Array.isArray(raw)) {
    raw.forEach((w, i) => {
      const workout = normalizeWorkout(w, `计划${i + 1}`);
      list.push(workout);
      byName.set(workout.name, workout);
    });
  } else {
    const obj = asDict(raw, 'workouts');
    Object.entries(obj).forEach(([key, w]) => {
      const workout = normalizeWorkout(w, key);
      list.push(workout);
      byName.set(workout.name, workout);
      byName.set(key, workout);
    });
  }
  if (list.length === 0) throw new FitplanError('workouts 里没有任何训练计划');
  return { list, byName };
}

export function parseFitplan(text: string): FitplanImport {
  let json: unknown;
  const cleaned = text.replace(/^﻿/, '').trim();
  if (!cleaned) throw new FitplanError('文件是空的');
  try {
    json = JSON.parse(cleaned);
  } catch {
    throw new FitplanError('不是有效的 JSON 文件，请检查引号和逗号格式。');
  }
  const root = asDict(json, '文件根节点');
  const format = asString(root.format);
  if (format && format !== FITPLAN_FORMAT) {
    throw new FitplanError(`format 应为 "${FITPLAN_FORMAT}"，当前是 "${format}"`);
  }

  const { list: workouts, byName } = collectWorkouts(root);
  const scheduleRaw = pick(root, ALIASES.rootSchedule);
  if (!Array.isArray(scheduleRaw) || scheduleRaw.length === 0) {
    throw new FitplanError('文件缺少 schedule（日程安排）字段，或它为空');
  }

  const warnings: string[] = [];
  const entries: ScheduleEntry[] = [];
  const seen = new Set<string>();
  let total = 0;

  scheduleRaw.forEach((rawEntry, idx) => {
    const label = `schedule 第 ${idx + 1} 条`;
    const entry = asDict(rawEntry, label);
    const ref = pick(entry, ALIASES.workoutRef);
    let workout: Workout | undefined;
    if (typeof ref === 'string') {
      workout = byName.get(ref.trim());
      if (!workout) {
        throw new FitplanError(`${label} 引用了不存在的计划「${ref}」，可选：${[...new Set(workouts.map((w) => w.name))].join('、')}`);
      }
    } else if (ref && typeof ref === 'object') {
      workout = normalizeWorkout(ref, `计划${idx + 1}`);
      byName.set(workout.name, workout);
      if (!workouts.includes(workout)) workouts.push(workout);
    } else {
      throw new FitplanError(`${label} 缺少 workout 字段（要练哪个计划）`);
    }

    let dates: string[] = [];
    const single = pick(entry, ALIASES.date);
    const list = pick(entry, ALIASES.dates);
    const range = pick(entry, ALIASES.range);

    if (single !== undefined) {
      dates.push(normalizeDate(single, label));
    }
    if (Array.isArray(list)) {
      list.forEach((d) => dates.push(normalizeDate(d, label)));
    }
    if (range !== undefined) {
      const r = asDict(range, `${label} 的 range`);
      const from = normalizeDate(pick(r, ALIASES.from), `${label} range.from`);
      const to = normalizeDate(pick(r, ALIASES.to), `${label} range.to`);
      if (to < from) throw new FitplanError(`${label} 的 range 结束日期早于开始日期`);
      const weekdaysRaw = pick(entry, ALIASES.weekdays) ?? pick(r, ALIASES.weekdays);
      if (weekdaysRaw === undefined) {
        throw new FitplanError(`${label} 的 range 缺少 weekdays（例如 ["mon","wed","fri"]）`);
      }
      const arr = Array.isArray(weekdaysRaw) ? weekdaysRaw : [weekdaysRaw];
      const weekdays = new Set<number>();
      arr.forEach((w) => {
        const n = parseWeekday(w);
        if (!n) throw new FitplanError(`${label} 的 weekdays 无法识别："${asString(w)}"`);
        weekdays.add(n);
      });
      eachDate(from, to).forEach((d) => {
        if (weekdays.has(isoWeekday(d))) dates.push(d);
      });
    }

    if (dates.length === 0) {
      throw new FitplanError(`${label} 没有可用的日期，需要 date、dates 或 range+weekdays`);
    }

    const excludeRaw = pick(entry, ALIASES.exclude);
    const exclude = new Set(
      (Array.isArray(excludeRaw) ? excludeRaw : excludeRaw ? [excludeRaw] : []).map((d) =>
        normalizeDate(d, `${label} exclude`)
      )
    );

    dates = [...new Set(dates)].filter((d) => !exclude.has(d)).sort();
    dates.forEach((date) => {
      const key = `${date}__${workout!.name}`;
      if (seen.has(key)) {
        warnings.push(`已跳过重复项：${date} ${workout!.name}`);
        return;
      }
      seen.add(key);
      entries.push({ date, workout: workout! });
      total++;
    });
  });

  if (total > 2000) throw new FitplanError(`一次导入的日程太多（${total} 条），请缩小日期范围`);
  if (entries.length === 0) throw new FitplanError('没有解析出任何日程');
  entries.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  return {
    planName: asString(pick(root, ALIASES.rootName)) || undefined,
    workouts,
    entries,
    warnings,
  };
}

function workoutToJson(w: Workout): Dict {
  return {
    name: w.name,
    startTime: w.startTime,
    durationMin: w.durationMin,
    items: w.items.map((it) => ({
      action: it.action,
      mode: it.mode,
      sets: it.sets,
      ...(it.mode === 'reps' ? { reps: it.reps } : {}),
      targetSec: it.targetSec,
      restSec: it.restSec,
      ...(it.weightKg !== undefined ? { weightKg: it.weightKg } : {}),
      ...(it.note ? { note: it.note } : {}),
    })),
  };
}

export function buildFitplan(
  workouts: Workout[],
  dates: { date: string; workoutName: string }[] = [],
  planName?: string
): string {
  const names = new Set<string>();
  const workoutMap: Record<string, Dict> = {};
  workouts.forEach((w, i) => {
    let key = w.name || `计划${i + 1}`;
    if (names.has(key)) key = `${key} (${i + 1})`;
    names.add(key);
    workoutMap[key] = workoutToJson(w);
  });
  const doc = {
    format: FITPLAN_FORMAT,
    version: FITPLAN_VERSION,
    ...(planName ? { name: planName } : {}),
    workouts: workoutMap,
    schedule: dates.map((d) => ({ date: d.date, workout: d.workoutName })),
  };
  return JSON.stringify(doc, null, 2);
}

export function sampleFitplan(): string {
  const monday = addDays(startOfWeek(todayStr()), 7);
  const end = addDays(monday, 27);
  const doc = {
    format: FITPLAN_FORMAT,
    version: FITPLAN_VERSION,
    name: '示例：推拉腿四周计划',
    workouts: {
      push: {
        name: '推 · 胸肩三头',
        startTime: '19:30',
        durationMin: 60,
        items: [
          { action: '杠铃卧推', mode: 'reps', sets: 4, reps: 10, targetSec: 40, restSec: 90, weightKg: 40, note: '最后 1 组力竭' },
          { action: '上斜哑铃卧推', mode: 'reps', sets: 3, reps: 12, targetSec: 40, restSec: 75, weightKg: 14 },
          { action: '哑铃肩推', mode: 'reps', sets: 3, reps: 12, targetSec: 40, restSec: 75 },
          { action: '绳索下压', mode: 'reps', sets: 3, reps: 15, targetSec: 30, restSec: 60 },
        ],
      },
      pull: {
        name: '拉 · 背二头',
        startTime: '19:30',
        durationMin: 55,
        items: [
          { action: '引体向上', mode: 'reps', sets: 4, reps: 8, targetSec: 40, restSec: 120 },
          { action: '杠铃划船', mode: 'reps', sets: 4, reps: 10, targetSec: 45, restSec: 90, weightKg: 50 },
          { action: '面拉', mode: 'reps', sets: 3, reps: 15, targetSec: 30, restSec: 60 },
          { action: '哑铃弯举', mode: 'reps', sets: 3, reps: 12, targetSec: 30, restSec: 60 },
        ],
      },
      legs: {
        name: '腿 · 下肢 + 核心',
        startTime: '19:30',
        durationMin: 65,
        items: [
          { action: '杠铃深蹲', mode: 'reps', sets: 5, reps: 8, targetSec: 45, restSec: 120, weightKg: 60 },
          { action: '罗马尼亚硬拉', mode: 'reps', sets: 3, reps: 10, targetSec: 45, restSec: 90, weightKg: 50 },
          { action: '箭步蹲', mode: 'reps', sets: 3, reps: 12, targetSec: 50, restSec: 75 },
          { action: '平板支撑', mode: 'time', sets: 3, targetSec: 60, restSec: 60 },
        ],
      },
    },
    schedule: [
      { range: { from: monday, to: end }, weekdays: ['mon', 'thu'], workout: 'push' },
      { range: { from: monday, to: end }, weekdays: ['tue', 'fri'], workout: 'pull' },
      { range: { from: monday, to: end }, weekdays: ['sat'], workout: 'legs' },
    ],
  };
  return JSON.stringify(doc, null, 2);
}