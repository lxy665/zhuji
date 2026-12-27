import { estimateTrainingKcal, roundEnergy, type EnergyCodes } from './trainingEnergy';
import {
  addDays,
  formatDateCN,
  formatDateWithWeek,
  secondsText,
  startOfWeek,
  todayStr,
} from './date';
import type { ActualEntry, AppData, EventStatus, ExerciseItem, PlanEvent } from './types';

const FOOD = { rice: 116, banana: 89, chicken: 165, cola: 140 };

export const isFinished = (e: PlanEvent) => e.status === 'done' || e.status === 'partial';

/** 某个动作的计划完成量，用于“一键完成”时补齐实际数据 */
export function plannedActual(item: ExerciseItem): ActualEntry {
  return {
    sets: item.sets,
    ...(item.mode === 'reps' ? { reps: item.reps } : {}),
    ...(item.weightKg !== undefined ? { weightKg: item.weightKg } : {}),
    ...(item.mode === 'time' ? { seconds: item.targetSec * item.sets } : {}),
  };
}

/** 把旧数据里“整场已完成”换算成每个动作的实际完成量 */
export function materializedActuals(event: PlanEvent): Record<string, ActualEntry> {
  const out: Record<string, ActualEntry> = { ...(event.actuals ?? {}) };
  if (event.status === 'done') {
    for (const item of event.workout.items) {
      if (!out[item.id]) out[item.id] = plannedActual(item);
    }
  }
  return out;
}

export function actualFor(event: PlanEvent, item: ExerciseItem): ActualEntry | undefined {
  const recorded = event.actuals?.[item.id];
  if (recorded) return recorded;
  if (event.status === 'done') {
    return plannedActual(item);
  }
  return undefined;
}

/** 单个动作的完成情况：完成 / 部分 / 跳过 / 未开始 */
export function itemStatusFor(event: PlanEvent, item: ExerciseItem): EventStatus {
  const act = event.actuals?.[item.id];
  if (!act) {
    if (event.status === 'skipped') return 'skipped';
    if (event.status === 'done') return 'done';
    return 'pending';
  }
  if (act.sets <= 0) return event.status === 'skipped' ? 'skipped' : 'pending';
  if (act.sets >= item.sets) return 'done';
  return 'partial';
}

/** 由每个动作的实际完成量推导整场训练状态 */
export function deriveEventStatus(event: PlanEvent): EventStatus {
  const statuses = event.workout.items.map((item) => itemStatusFor(event, item));
  if (statuses.length === 0) return event.status;
  if (statuses.every((s) => s === 'done')) return 'done';
  if (statuses.some((s) => s === 'done' || s === 'partial')) return 'partial';
  return statuses.every((s) => s === 'skipped') ? 'skipped' : 'pending';
}

/** 已完成的动作数 / 总动作数 */
export function itemProgress(event: PlanEvent): { done: number; total: number; partial: number } {
  const statuses = event.workout.items.map((item) => itemStatusFor(event, item));
  return {
    done: statuses.filter((s) => s === 'done').length,
    partial: statuses.filter((s) => s === 'partial').length,
    total: statuses.length,
  };
}

export function eventProgress(event: PlanEvent): { done: number; total: number } {
  const total = event.workout.items.reduce((s, i) => s + i.sets, 0);
  const done = event.workout.items.reduce((s, i) => s + (actualFor(event, i)?.sets ?? 0), 0);
  return { done, total };
}

export interface DayCell {
  date: string;
  count: number;
  level: 0 | 1 | 2 | 3;
}

export interface PR {
  action: string;
  maxWeight?: number;
  weightReps?: number;
  maxReps?: number;
  maxSetVolume?: number;
}

export interface BadgeInfo {
  key: string;
  label: string;
  hint: string;
  earned: boolean;
  icon: string;
}

export interface FoodEquiv {
  rice: number;
  banana: number;
  chicken: number;
  cola: number;
}

export interface Stats {
  todayDone: number;
  todayTotal: number;
  weekDone: number;
  weekTotal: number;
  lastWeekDone: number;
  monthDone: number;
  monthRate: number;
  streak: number;
  totalDone: number;
  doneCount: number;
  partialCount: number;
  skippedCount: number;
  todayKcal: number;
  weekKcal: number;
  totalKcal: number;
  todayFood: FoodEquiv;
  weekFood: FoodEquiv;
  actualSets: number;
  actualReps: number;
  volumeKg: number;
  durationSec: number;
  weeks: { label: string; count: number }[];
  heatmap: DayCell[];
  topActions: [string, number][];
  maxAction: number;
  bodyParts: [string, number][];
  maxPart: number;
  prs: PR[];
  recent: PlanEvent[];
  badges: BadgeInfo[];
  weekReport: string;
}

function foodEquiv(kcal: number): FoodEquiv {
  return {
    rice: Math.round((kcal / FOOD.rice) * 10) / 10,
    banana: Math.round((kcal / FOOD.banana) * 10) / 10,
    chicken: Math.round((kcal / FOOD.chicken) * 10) / 10,
    cola: Math.round((kcal / FOOD.cola) * 10) / 10,
  };
}

export function bodyPartOf(action: string): string {
  const a = action.toLowerCase();
  if (/卧推|飞鸟|夹胸|俯卧撑|胸|chest|bench|push.?up/.test(a)) return '胸';
  if (/划船|引体|下拉|面拉|硬拉|背|row|pull.?up|lat|deadlift/.test(a)) return '背';
  if (/肩推|侧平举|前平举|推举|肩|shoulder|press|raise/.test(a)) return '肩';
  if (/深蹲|腿|箭步|提踵|臀|squat|lunge|calf|hip/.test(a)) return '腿臀';
  if (/弯举|下压|臂|三头|二头|curl|triceps|biceps/.test(a)) return '手臂';
  if (/平板|卷腹|核心|抬腿|plank|crunch|core|abs/.test(a)) return '核心';
  return '其他';
}

/**
 * 一场训练的实际用时：优先训练页计时的总时长；
 * 否则按每个动作实际完成的组数 ×（每组目标用时 + 组间间歇）估算；
 * 最后回退到计划时长。
 */
export function eventDurationSec(event: PlanEvent): number {
  if (event.actualDurationSec && event.actualDurationSec > 0) return event.actualDurationSec;
  if (!isFinished(event)) return 0;
  if (event.actuals) {
    let sec = 0;
    for (const item of event.workout.items) {
      const act = event.actuals[item.id];
      if (!act || act.sets <= 0) continue;
      const work =
        act.seconds && act.seconds > 0
          ? act.seconds
          : act.sets * item.targetSec;
      sec += work + Math.max(0, act.sets - 1) * item.restSec;
    }
    if (sec > 0) return sec;
  }
  return event.workout.durationMin * 60;
}

function recentTrainingForAI(events: PlanEvent[], today: string): string[] {
  const from = addDays(today, -13);
  const days = new Map<string, { sessions: number; sets: number }>();
  for (const event of events) {
    // 按训练记录归属的日历日期统计，补录时间不会改变训练日。
    if (!isFinished(event) || event.date < from || event.date > today) continue;
    const day = days.get(event.date) ?? { sessions: 0, sets: 0 };
    day.sessions++;
    day.sets += eventProgress(event).done;
    days.set(event.date, day);
  }

  let consecutiveDays = 0;
  // 今天尚未训练时，昨天结束的连续训练仍是最近一段。
  for (let date = days.has(today) ? today : addDays(today, -1); days.has(date); date = addDays(date, -1)) {
    consecutiveDays++;
  }

  const dailyLoad = [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, { sessions, sets }]) =>
      `${date} ${sessions} 场（${sets > 0 ? `${sets} 组` : '组数未记录'}）`
    );
  return [
    `近 14 天训练记录（含部分完成）：${dailyLoad.length ? dailyLoad.join('；') : '暂无'}`,
    `截至今天或昨天的连续实际训练：${consecutiveDays} 个日历日（近 14 天内）`,
  ];
}

export function summarizeForAI(data: AppData): string {
  const today = todayStr();
  const stats = computeStats(data);
  const lines = [
    `今天：${today}`,
    `本周：完成 ${stats.weekDone}/${stats.weekTotal} 次；上周 ${stats.lastWeekDone} 次`,
    ...recentTrainingForAI(data.events, today),
    `累计完成：${stats.totalDone} 次（完整 ${stats.doneCount}，部分 ${stats.partialCount}，跳过 ${stats.skippedCount}）`,
    `累计训练量：${stats.actualSets} 组，${stats.actualReps} 次，总容量 ${(stats.volumeKg / 1000).toFixed(2)} 吨，训练时长 ${secondsText(stats.durationSec)}`,
  ];
  if (stats.prs.length) {
    lines.push(
      `主要 PR：${stats.prs
        .slice(0, 4)
        .map((p) => `${p.action}${p.maxWeight ? ` ${p.maxWeight}kg` : ''}${p.maxReps ? ` ${p.maxReps}次` : ''}`)
        .join('；')}`
    );
  }
  return lines.join('\n');
}

export function scheduleForAI(data: AppData, from: string, to: string): string {
  const list = data.events
    .filter((e) => e.date >= from && e.date <= to)
    .sort((a, b) =>
      a.date === b.date
        ? a.workout.startTime.localeCompare(b.workout.startTime)
        : a.date.localeCompare(b.date)
    );
  if (list.length === 0) return `${from} 至 ${to} 没有训练安排。`;
  return list
    .map(
      (e) =>
        `${e.date} ${e.workout.startTime} [id=${e.id}] ${e.workout.name}（${e.status === 'pending' ? '未开始' : e.status === 'done' ? '已完成' : e.status === 'partial' ? '部分完成' : '跳过'}）：` +
        e.workout.items
          .map(
            (i) =>
              `${i.action} ${i.sets}组${i.mode === 'reps' ? `×${i.reps}次` : `×${i.targetSec}秒`}${i.weightKg ? ` ${i.weightKg}kg` : ''}`
          )
          .join('、')
    )
    .join('\n');
}

const STATUS_CN: Record<EventStatus, string> = {
  pending: '未开始',
  done: '已完成',
  partial: '部分完成',
  skipped: '跳过',
};

function sortEvents(list: PlanEvent[]): PlanEvent[] {
  return [...list].sort((a, b) =>
    a.date === b.date
      ? a.workout.startTime.localeCompare(b.workout.startTime)
      : a.date.localeCompare(b.date)
  );
}

function eventLine(e: PlanEvent, withItems: boolean): string {
  const base = `${e.date} ${e.workout.startTime} [id=${e.id}] ${e.workout.name}（${STATUS_CN[e.status]}）`;
  if (!withItems) return base;
  return `${base}：${e.workout.items
    .map(
      (i) =>
        `${i.action} ${i.sets}组${i.mode === 'reps' ? `×${i.reps}次` : `×${i.targetSec}秒`}${i.weightKg ? ` ${i.weightKg}kg` : ''}`
    )
    .join('、')}`;
}

/** 全部日程的紧凑索引（日期、时间、名称、状态、id），不含动作明细 */
export function scheduleIndexForAI(data: AppData, max = 500): string {
  const list = sortEvents(data.events);
  if (!list.length) return '（没有任何训练安排）';
  if (list.length <= max) {
    return [`共 ${list.length} 场训练：`, ...list.map((e) => eventLine(e, false))].join('\n');
  }
  const shown = list.slice(-max);
  return [
    `共 ${list.length} 场训练，以下仅列最近 ${max} 场（更早的 ${list.length - max} 场可用 query_schedule 查询）：`,
    ...shown.map((e) => eventLine(e, false)),
  ].join('\n');
}

export interface ScheduleQuery {
  from?: string;
  to?: string;
  keyword?: string;
  status?: EventStatus;
  withItems?: boolean;
  limit?: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** AI 的日程查询工具：不受近期窗口限制，可查全部训练 */
export function queryScheduleForAI(data: AppData, q: ScheduleQuery): string {
  const from = q.from && DATE_RE.test(q.from) ? q.from : undefined;
  const to = q.to && DATE_RE.test(q.to) ? q.to : undefined;
  const keyword = q.keyword?.trim().toLowerCase();
  const list = sortEvents(
    data.events
      .filter((e) => (!from || e.date >= from) && (!to || e.date <= to))
      .filter((e) => !q.status || e.status === q.status)
      .filter(
        (e) =>
          !keyword ||
          e.workout.name.toLowerCase().includes(keyword) ||
          e.workout.items.some((i) => i.action.toLowerCase().includes(keyword))
      )
  );
  const cond = [
    from ? `从 ${from}` : '',
    to ? `到 ${to}` : '',
    q.status ? `状态 ${STATUS_CN[q.status] ?? q.status}` : '',
    keyword ? `关键词「${q.keyword?.trim() ?? ''}」` : '',
  ]
    .filter(Boolean)
    .join('，');
  if (!list.length) return `没有符合条件的训练${cond ? `（${cond}）` : ''}。`;
  const limit = Math.min(Math.max(q.limit ?? 200, 1), 400);
  const shown = list.slice(0, limit);
  const head = `匹配 ${list.length} 场${cond ? `（${cond}）` : ''}${shown.length < list.length ? `，以下显示前 ${shown.length} 场` : ''}：`;
  return [head, ...shown.map((e) => eventLine(e, q.withItems !== false))].join('\n');
}

export function weekReportText(data: AppData): string {
  return weekReportFromStats(computeStats(data));
}

function weekReportFromStats(stats: Stats): string {
  const ws = startOfWeek(todayStr());
  const we = addDays(ws, 6);
  const lines = [
    `健身周报 ${formatDateCN(ws)} - ${formatDateCN(we)}`,
    '',
    `完成训练：${stats.weekDone} 次（上周 ${stats.lastWeekDone} 次）`,
    `连续训练：${stats.streak} 个训练日`,
    `本周消耗：约 ${stats.weekKcal} kcal`,
    `累计容量：${(stats.volumeKg / 1000).toFixed(2)} 吨`,
  ];
  if (stats.topActions.length) {
    lines.push(`常练动作：${stats.topActions.slice(0, 3).map(([a, s]) => `${a}（${s} 组）`).join('、')}`);
  }
  if (stats.prs.length) {
    lines.push(`近期 PR：${stats.prs.slice(0, 3).map((p) => p.action).join('、')}`);
  }
  lines.push('', '坚持比强度更重要。');
  return lines.join('\n');
}

export interface WeekDayInfo {
  date: string;
  workouts: { name: string; status: EventStatus }[];
}

export interface WeeklyReport {
  weekStart: string;
  weekEnd: string;
  total: number;
  done: number;
  partial: number;
  skipped: number;
  pending: number;
  rate: number;
  kcal: number;
  durationSec: number;
  actualSets: number;
  actualReps: number;
  volumeKg: number;
  topActions: [string, number][];
  bodyParts: [string, number][];
  days: WeekDayInfo[];
  prevDone: number;
}

/** weekOffset：0 为本周，-1 为上周，以此类推 */
export function computeWeeklyReport(data: AppData, weekOffset = 0, codes: EnergyCodes = {}): WeeklyReport {
  const weekStart = addDays(startOfWeek(todayStr()), weekOffset * 7);
  const weekEnd = addDays(weekStart, 6);
  const prevStart = addDays(weekStart, -7);
  const prevEnd = addDays(weekStart, -1);
  const inRange = (e: PlanEvent, from: string, to: string) => e.date >= from && e.date <= to;
  const list = data.events.filter((e) => inRange(e, weekStart, weekEnd));
  const prev = data.events.filter((e) => inRange(e, prevStart, prevEnd));

  const actionCount = new Map<string, number>();
  const partCount = new Map<string, number>();
  let durationSec = 0;
  let actualSets = 0;
  let actualReps = 0;
  let volumeKg = 0;

  for (const e of list) {
    if (!isFinished(e)) continue;
    durationSec += eventDurationSec(e);
    for (const item of e.workout.items) {
      const act = actualFor(e, item);
      if (!act || act.sets <= 0) continue;
      const reps = act.reps ?? (item.mode === 'reps' ? item.reps ?? 0 : 0);
      actualSets += act.sets;
      actualReps += act.sets * reps;
      volumeKg += act.sets * reps * (act.weightKg ?? 0);
      actionCount.set(item.action, (actionCount.get(item.action) ?? 0) + act.sets);
      const part = bodyPartOf(item.action);
      partCount.set(part, (partCount.get(part) ?? 0) + act.sets);
    }
  }

  const days: WeekDayInfo[] = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(weekStart, i);
    days.push({
      date,
      workouts: list
        .filter((e) => e.date === date)
        .map((e) => ({ name: e.workout.name, status: e.status })),
    });
  }

  const done = list.filter(isFinished).length;
  return {
    weekStart,
    weekEnd,
    total: list.length,
    done,
    partial: list.filter((e) => e.status === 'partial').length,
    skipped: list.filter((e) => e.status === 'skipped').length,
    pending: list.filter((e) => e.status === 'pending').length,
    rate: list.length ? Math.round((done / list.length) * 100) : 0,
    kcal: roundEnergy(list.reduce((sum, event) => sum + estimateTrainingKcal(event, data.settings.body, codes), 0)),
    durationSec,
    actualSets,
    actualReps,
    volumeKg,
    topActions: [...actionCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4),
    bodyParts: [...partCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4),
    days,
    prevDone: prev.filter(isFinished).length,
  };
}

export function computeStats(data: AppData, codes: EnergyCodes = {}): Stats {
  const today = todayStr();
  const ws = startOfWeek(today);
  const we = addDays(ws, 6);
  const lastWs = addDays(ws, -7);
  const lastWe = addDays(ws, -1);
  const inRange = (e: PlanEvent, from: string, to: string) => e.date >= from && e.date <= to;

  const week = data.events.filter((e) => inRange(e, ws, we));
  const lastWeek = data.events.filter((e) => inRange(e, lastWs, lastWe));
  const monthPrefix = today.slice(0, 7);
  const month = data.events.filter((e) => e.date.startsWith(monthPrefix));
  const monthDone = month.filter((e) => isFinished(e)).length;
  const todayEvents = data.events.filter((e) => e.date === today);

  const doneDates = new Set(data.events.filter(isFinished).map((e) => e.date));
  const scheduledDates = new Set(data.events.map((e) => e.date));
  let streak = 0;
  let restRun = 0;
  let cursor = today;
  if (!doneDates.has(today)) cursor = addDays(today, -1);
  while (streak < 3650) {
    if (doneDates.has(cursor)) {
      streak++;
      restRun = 0;
    } else if (scheduledDates.has(cursor)) {
      break;
    } else {
      restRun++;
      if (restRun > 7) break;
    }
    cursor = addDays(cursor, -1);
  }

  const weeks: { label: string; count: number }[] = [];
  for (let i = 7; i >= 0; i--) {
    const s = addDays(ws, -7 * i);
    const e = addDays(s, 6);
    const count = data.events.filter((x) => isFinished(x) && inRange(x, s, e)).length;
    weeks.push({ label: i === 0 ? '本周' : `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`, count });
  }

  const heatmap: DayCell[] = [];
  const heatStart = addDays(today, -83);
  for (let d = heatStart; d <= today; d = addDays(d, 1)) {
    const count = data.events.filter((e) => e.date === d && isFinished(e)).length;
    const level: DayCell['level'] = count === 0 ? 0 : count === 1 ? 1 : count === 2 ? 2 : 3;
    heatmap.push({ date: d, count, level });
  }

  const actionCount = new Map<string, number>();
  const partCount = new Map<string, number>();
  let actualSets = 0;
  let actualReps = 0;
  let volumeKg = 0;
  let durationSec = 0;
  const prMap = new Map<string, PR>();

  const finished = data.events.filter(isFinished);
  for (const e of finished) {
    durationSec += eventDurationSec(e);
    for (const item of e.workout.items) {
      const act = actualFor(e, item);
      if (!act || act.sets <= 0) continue;
      actionCount.set(item.action, (actionCount.get(item.action) ?? 0) + act.sets);
      partCount.set(bodyPartOf(item.action), (partCount.get(bodyPartOf(item.action)) ?? 0) + act.sets);
      actualSets += act.sets;
      const reps = act.reps ?? (item.mode === 'reps' ? item.reps ?? 0 : 0);
      actualReps += act.sets * reps;
      const weight = act.weightKg ?? 0;
      const setVolume = reps * weight;
      volumeKg += act.sets * setVolume;

      const cur = prMap.get(item.action) ?? { action: item.action };
      if (weight > 0 && weight > (cur.maxWeight ?? 0)) {
        cur.maxWeight = weight;
        cur.weightReps = reps;
      }
      if (reps > (cur.maxReps ?? 0)) cur.maxReps = reps;
      if (setVolume > (cur.maxSetVolume ?? 0)) cur.maxSetVolume = setVolume;
      prMap.set(item.action, cur);
    }
  }

  const topActions = [...actionCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const maxAction = topActions[0]?.[1] ?? 1;
  const bodyParts = [...partCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const maxPart = bodyParts[0]?.[1] ?? 1;
  const prs = [...prMap.values()]
    .filter((p) => (p.maxWeight ?? 0) > 0 || (p.maxReps ?? 0) > 0 || (p.maxSetVolume ?? 0) > 0)
    .sort(
      (a, b) =>
        (b.maxWeight ?? 0) - (a.maxWeight ?? 0) || (b.maxSetVolume ?? 0) - (a.maxSetVolume ?? 0)
    )
    .slice(0, 6);

  const recent = [...finished]
    .sort((a, b) => (a.completedAt ?? a.date).localeCompare(b.completedAt ?? b.date))
    .reverse()
    .slice(0, 6);

  const energy = new Map(finished.map((event) => [event.id, estimateTrainingKcal(event, data.settings.body, codes)]));
  const sumEnergy = (events: PlanEvent[]) => roundEnergy(events.reduce((sum, event) => sum + (energy.get(event.id) ?? 0), 0));
  const todayKcal = sumEnergy(todayEvents);
  const weekKcal = sumEnergy(week);
  const totalKcal = sumEnergy(finished);

  const doneCount = data.events.filter((e) => e.status === 'done').length;
  const partialCount = data.events.filter((e) => e.status === 'partial').length;
  const skippedCount = data.events.filter((e) => e.status === 'skipped').length;

  const badges: BadgeInfo[] = [
    { key: 'first', label: '首次训练', hint: '完成 1 次训练', earned: finished.length >= 1, icon: 'flag' },
    { key: 'streak7', label: '连续 7 天', hint: '连续 7 个训练日（休息日不计）', earned: streak >= 7, icon: 'flame' },
    { key: 'sets100', label: '100 组', hint: '累计完成 100 组', earned: actualSets >= 100, icon: 'layers' },
    { key: 'tons10', label: '10 吨', hint: '累计容量 10 吨', earned: volumeKg >= 10000, icon: 'barbell' },
    { key: 'times20', label: '20 次', hint: '累计完成 20 次训练', earned: finished.length >= 20, icon: 'trophy' },
    { key: 'streak30', label: '连续 30 天', hint: '连续 30 个训练日（休息日不计）', earned: streak >= 30, icon: 'diamond' },
  ];

  const result: Stats = {
    todayDone: todayEvents.filter((e) => isFinished(e)).length,
    todayTotal: todayEvents.length,
    weekDone: week.filter((e) => isFinished(e)).length,
    weekTotal: week.length,
    lastWeekDone: lastWeek.filter((e) => isFinished(e)).length,
    monthDone,
    monthRate: month.length ? Math.round((monthDone / month.length) * 100) : 0,
    streak,
    totalDone: finished.length,
    doneCount,
    partialCount,
    skippedCount,
    todayKcal,
    weekKcal,
    totalKcal,
    todayFood: foodEquiv(todayKcal),
    weekFood: foodEquiv(weekKcal),
    actualSets,
    actualReps,
    volumeKg,
    durationSec,
    weeks,
    heatmap,
    topActions,
    maxAction,
    bodyParts,
    maxPart,
    prs,
    recent,
    badges,
    weekReport: '',
  };
  result.weekReport = weekReportFromStats(result);
  return result;
}

export function reportRangeLabel(): string {
  return `${formatDateWithWeek(startOfWeek(todayStr()))} 起`;
}
