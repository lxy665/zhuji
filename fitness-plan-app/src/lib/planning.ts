import { addDays } from './date';
import type { AppData, PlanEvent, Workout } from './types';

export type Group = 'legs' | 'push' | 'pull' | 'core' | 'cardio' | 'mobility';
export type Status = 'draft' | 'active' | 'paused' | 'ended';
export type Message = { role: 'user' | 'assistant'; content: string };
export type GoalForm = {
  title: string; description: string; start_date: string; end_date: string;
  status: 'active' | 'paused' | 'ended';
  availability: {
    weekdays: number[]; start_time: string; end_time: string; sessions_per_week: number;
    minutes_per_session: number; minutes_per_week: number; level: 'beginner' | 'intermediate' | 'advanced';
    equipment: string; restrictions: string;
  };
};
export type Profile = Partial<{
  title: string; description: string; start_date: string; end_date: string; weekdays: number[];
  from: string; to: string; sessions: number; minutes: number; weeklyMinutes: number;
  fixedStart: boolean;
  durationWeeks: number;
  clarification: InterviewClarification;
  level: GoalForm['availability']['level']; equipment: string[]; restrictions: string[];
}>;
type InterviewField = Exclude<keyof Profile, 'fixedStart' | 'durationWeeks' | 'clarification'>;
export type InterviewClarification = { field: InterviewField; question: string; options: string[] };
export type DraftTask = {
  id: string; phase: string; workout: Workout; group: Group; equipment: string[];
  priority: 'low' | 'medium' | 'high'; required: boolean; prerequisites: string[]; criteria: string; replacementFor?: string;
};
export type GoalPhase = { key: string; title: string };
export type GuidedGoal = {
  phases?: GoalPhase[];
  id: string; status: Status; goal: GoalForm | null; tasks: DraftTask[]; profile?: Profile;
  eventIds: string[]; messages: Message[]; pausedOn: string | null;
};
export type Slot = { id: string; date: string; minute: number };
export type Busy = { date: string; minute: number; duration: number; group?: Group };
export type Schedule = { goal: GoalForm; tasks: DraftTask[]; busy: Busy[]; preferred?: Slot[];
  fixed_start?: boolean; minimize_changes?: boolean; limits?: Record<string, { after?: string; before?: string }> };
export type ScheduleResult = {
  status: string; slots: Slot[]; valid: boolean; unscheduled: { id: string; reason: string }[];
};

export const requiredProfile: [keyof Profile, string][] = [
  ['title', '你最想达成什么目标？'], ['start_date', '你想从哪一天开始？'],
  ['end_date', '你希望练到哪一天，或持续几周？'], ['sessions', '每周想练几次？'],
  ['weekdays', '一周哪些日子有空？'], ['from', '最早能在几点开始？'],
  ['to', '最晚能练到几点？'], ['minutes', '每次最多能练多少分钟？'],
  ['level', '目前是入门、进阶还是高级？'],
  ['equipment', '有哪些器材？没有也可以。'], ['restrictions', '有哪些必须避开的动作？没有也可以。'],
];

export const MAX_PLANNED_SESSIONS = 84;
const weekdayNames = '一二三四五六日';

function weeklyFrequency(value: unknown): number | undefined {
  if (typeof value === 'string') {
    const match = value.normalize('NFKC').trim().match(/^([1-7一二两三四五六七])\s*(?:次|天|场)?[。！!]?$/);
    if (!match) return undefined;
    value = match[1] === '两' ? 2 : Number(match[1]) || '一二三四五六七'.indexOf(match[1]) + 1;
  }
  return bounded(value, 1, 7) ? value : undefined;
}

export function readCadenceReply(text: string, question: string, previous: Profile = {}): Profile {
  const answer = text.normalize('NFKC').trim().split(/([,。；;]|但(?:是)?)/)
    .map((part, index) => index % 2 === 0 && /不练|没空|不能|除[了去]?|避开|不行/.test(part) ? '' : part)
    .join('').replace(/^[,。；;]+|[,。；;]+$/g, '').trim();
  const asksFrequency = /(?:每周|一周)[^？?。]{0,16}(?:几次|多少次|几天|多少天)|调整每周次数/.test(question);
  const asksDays = /哪几天|哪些日子|哪些天|可训练日/.test(question);
  const explicit = answer.match(/(?:每周|一周|一个星期|每星期|一星期)\s*(?:最多|至少|大概|想|一般)?\s*(?:训练|练)?\s*([1-7一二两三四五六七])\s*(?:次|天|场)/);
  const short = asksFrequency ? answer.match(/^(?:(?:那就|就|改成|改为|调整为|我(?:想|能)|只|最多|训练|练)\s*)*([1-7一二两三四五六七])\s*(?:次|天|场)?(?:就好|吧|即可|可以)?[。！!]?$/) : null;
  const leading = asksFrequency ? answer.match(/^([1-7一二两三四五六七])\s*(?:次|天|场)[、,，。；;]/) : null;
  const sessions = weeklyFrequency((explicit ?? short ?? leading)?.[1]);
  const availability = explicit ? answer.replace(explicit[0], '') : answer;
  const dayNumber = (symbol: string) => /[天日]/.test(symbol) ? 7 : weekdayNames.indexOf(symbol) + 1;
  const days = new Set<number>();
  const range = answer.match(/(?:周|星期|礼拜)([一二三四五六日天])\s*(?:到|至|[-~～])\s*(?:周|星期|礼拜)?([一二三四五六日天])/);
  if (range && dayNumber(range[1]) <= dayNumber(range[2])) {
    for (let day = dayNumber(range[1]); day <= dayNumber(range[2]); day++) days.add(day);
  }
  if (/周末/.test(answer)) { days.add(6); days.add(7); }
  if (/工作日/.test(answer)) [1, 2, 3, 4, 5].forEach(day => days.add(day));
  if (/每天|天天/.test(answer)) [1, 2, 3, 4, 5, 6, 7].forEach(day => days.add(day));
  for (const match of availability.matchAll(/(?:周|星期|礼拜)([一二三四五六日天](?:[、,，和及与\s]*[一二三四五六日天])*)/g)) {
    for (const symbol of match[1].matchAll(/[一二三四五六日天]/g)) days.add(dayNumber(symbol[0]));
  }
  if (asksDays && !days.size && /^[1-7一二三四五六日天](?:[、,，和及与\s]*[1-7一二三四五六日天])*(?:都可以|也可以|有空)?[。！!]?$/u.test(answer)) {
    for (const symbol of answer.matchAll(/[1-7一二三四五六日天]/g)) days.add(Number(symbol[0]) || dayNumber(symbol[0]));
  }
  const replacesDays = /改为|改成|换成|只有|只在|只练|只能|仅/.test(availability);
  const frequencyOnly = !/[周星礼]/.test(availability) && !!short;
  const addsDays = !replacesDays && (/再加|加上|增加|加练|加(?:周|星期|礼拜)|也可以|也有空|也能|还有/.test(availability)
    || (previous.sessions !== undefined && previous.weekdays && previous.weekdays.length < previous.sessions
      && /增加哪几天/.test(question) && days.size < previous.sessions));
  const weekdays = days.size && !frequencyOnly
    ? [...new Set([...(addsDays ? previous.weekdays ?? [] : []), ...days])].sort()
    : undefined;
  return { ...(sessions !== undefined && { sessions }), ...(weekdays && { weekdays }) };
}

export function asksForTrainingAdvice(text: string): boolean {
  const answer = text.normalize('NFKC').trim().replace(/[。？?！!]+$/, '');
  return /^(?:(?:那|那你|请问|请|你|能不能|可以|能|帮我|给我)\s*)*(?:建议(?:怎么(?:办|练|安排|选|调整|做|改|处理|解决)|什么)?|有(?:什么|没有|无)建议|怎么(?:办|安排|选|调整)(?:比较|更)?(?:好|合适)?|如何调整)(?:呢|吗|吧)?$/.test(answer);
}

export function trainingAdvice(profile: Profile, requested: number | undefined, available: number | undefined): string {
  if (profile.sessions && profile.weekdays && profile.weekdays.length < profile.sessions) {
    const days = profile.weekdays.map(day => '周' + weekdayNames[day - 1]).join('、');
    const extraDay = [5, 3, 6, 2, 4, 1, 7].find(day => !profile.weekdays!.includes(day))!;
    return '如果只有' + days + '有空，建议先按每周 ' + profile.weekdays.length + ' 次安排。想保持每周 '
      + profile.sessions + ' 次的话，可以再加可训练日，比如直接告诉我“加上周' + weekdayNames[extraDay - 1] + '”。';
  }
  if (requested !== undefined && available !== undefined && available < requested) {
    return available > 0
      ? '选定的日期和已有训练扣除后，目前最多还能排 ' + available + ' 场。建议先预览这个版本；如果想保留原场次，可以增加可训练日或延长目标日期。'
      : '目前的日期和每周训练上限下没有剩余位置。建议延长目标日期，或调整可训练日和已有训练的时间。';
  }
  const next = trainingConditionQuestions(profile)[0];
  return next ? '建议先确定这个条件，后面的安排会更贴合你的时间。' + next
    : '建议先按目前的条件预览，再看看哪些训练日需要调整。预览时不会写入日历。';
}

export function trainingConditionQuestions(profile: Profile): string[] {
  if (profile.sessions && profile.weekdays && profile.weekdays.length < profile.sessions) {
    return ['每周计划练 ' + profile.sessions + ' 次，但只有 ' + profile.weekdays.length + ' 个可训练日。想增加哪几天，还是调整每周次数？'];
  }
  if (profile.clarification) return [profile.clarification.question];
  const effective = effectiveTrainingProfile(profile);
  return requiredProfile.filter(([key]) => effective[key] === undefined)
    .filter(([key]) => key !== 'end_date' || !profile.durationWeeks || profile.start_date !== undefined)
    .filter(([key]) => key !== 'to' || !profile.fixedStart || profile.minutes !== undefined)
    .slice(0, 2).map(([, question]) => question);
}

export function estimateTrainingCount(profile: Profile, earliest?: string, occupied: string[] = []): number | undefined {
  const { start_date: start, end_date: end, sessions, weekdays } = profile;
  if (!validDay(start) || !validDay(end) || !bounded(sessions, 1, 7)
    || !weekdays?.length || sessions > weekdays.length || !weekdays.every(d => bounded(d, 1, 7))) return undefined;
  if (end < start || difference(start, end) >= MAX_PLANNED_SESSIONS) return undefined;
  const first = earliest && earliest > start ? earliest : start;
  const used = new Map<string, number>();
  const blocked = new Set(occupied);
  for (const day of occupied) used.set(week(day), (used.get(week(day)) ?? 0) + 1);
  let total = 0;
  for (let date = first; date <= end; date = addDays(date, 1)) {
    const key = week(date);
    const booked = used.get(key) ?? 0;
    if (blocked.has(date) || booked >= sessions || !weekdays.includes(weekday(date))) continue;
    used.set(key, booked + 1);
    total++;
  }
  return total;
}

const validDay = (value: unknown): value is string => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString().slice(0, 10) === value;
const validClock = (value: unknown): value is string => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const bounded = (value: unknown, lower: number, upper: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= lower && value <= upper;
const textList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= 12 && value.every(item => typeof item === 'string' && item.trim().length <= 40);
const nonempty = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;

export function readProfile(previous: Profile, incoming: unknown): Profile {
  if (!incoming || typeof incoming !== 'object') return previous;
  const p = incoming as Profile & { sessions_per_week?: unknown };
  const sessions = weeklyFrequency(p.sessions ?? p.sessions_per_week);
  return {
    ...previous,
    ...(nonempty(p.title, 120) && { title: p.title.trim() }),
    ...(typeof p.description === 'string' && p.description.length <= 1500 && { description: p.description }),
    ...(validDay(p.start_date) && { start_date: p.start_date }),
    ...(validDay(p.end_date) && { end_date: p.end_date }),
    ...(validClock(p.from) && { from: p.from }),
    ...(validClock(p.to) && { to: p.to }),
    ...(bounded(p.minutes, 1, 240) && { minutes: p.minutes }),
    ...(sessions !== undefined && { sessions }),
    ...(bounded(p.durationWeeks, 1, 12) && { durationWeeks: p.durationWeeks }),
    ...(typeof p.fixedStart === 'boolean' && { fixedStart: p.fixedStart }),
    ...(p.clarification && requiredProfile.some(([key]) => key === p.clarification?.field)
      && nonempty(p.clarification.question, 200) && textList(p.clarification.options)
      && { clarification: p.clarification }),
    ...(bounded(p.weeklyMinutes, 1, 1680) && { weeklyMinutes: p.weeklyMinutes }),
    ...(Array.isArray(p.weekdays) && p.weekdays.length > 0 && p.weekdays.every(day => bounded(day, 1, 7))
      && { weekdays: [...new Set(p.weekdays)].sort() }),
    ...(p.level && ['beginner', 'intermediate', 'advanced'].includes(p.level) && { level: p.level }),
    ...(textList(p.equipment) && { equipment: p.equipment.map(x => x.trim()).filter(Boolean) }),
    ...(textList(p.restrictions) && { restrictions: p.restrictions.map(x => x.trim()).filter(Boolean) }),
  };
}

export function effectiveTrainingProfile(profile: Profile): Profile {
  if (profile.durationWeeks && !profile.end_date && validDay(profile.start_date)) {
    profile = { ...profile, end_date: addDays(profile.start_date, profile.durationWeeks * 7 - 1) };
  }
  if (!profile.fixedStart || profile.to || !validClock(profile.from) || !profile.minutes) return profile;
  const end = clock(profile.from) + profile.minutes;
  return end < 1440 ? { ...profile, to: clockText(end) } : profile;
}

export function savedTrainingProfile(goal: GuidedGoal): Profile {
  const base = profileOf(goal);
  if (goal.profile?.fixedStart && goal.profile.to === undefined) delete base.to;
  if (goal.profile?.durationWeeks && goal.profile.end_date === undefined) delete base.end_date;
  return readProfile(base, goal.profile);
}

export function trainingPlanWindowValid(goal: GoalForm) {
  const a = goal.availability;
  return validDay(goal.start_date) && validDay(goal.end_date) && goal.end_date >= goal.start_date
    && difference(goal.start_date, goal.end_date) <= 730 && validClock(a.start_time) && validClock(a.end_time)
    && clock(a.end_time) - clock(a.start_time) >= a.minutes_per_session
    && bounded(a.sessions_per_week, 1, a.weekdays.length) && new Set(a.weekdays).size === a.weekdays.length
    && a.weekdays.every(day => bounded(day, 1, 7)) && a.minutes_per_week >= a.minutes_per_session * a.sessions_per_week;
}

export function goalFromProfile(p: Profile, status: GoalForm['status'] = 'active', manual = false): GoalForm {
  p = effectiveTrainingProfile(p);
  if (p.clarification || requiredProfile.some(([key]) => readProfile({},p)[key] === undefined)) throw new Error('还有训练条件需要确认');
  if (manual && (p.end_date! < p.start_date! || difference(p.start_date!, p.end_date!) > 730)) throw new Error('目标结束日期应在开始日期后两年内');
  if (!manual && (p.end_date! < p.start_date! || difference(p.start_date!, p.end_date!) >= 84)) throw new Error('请选择 12 周以内的有效目标日期');
  if (p.weekdays!.length < p.sessions!) throw new Error('每周训练次数不能超过可训练天数');
  if (clock(p.to!) - clock(p.from!) < p.minutes!) throw new Error('可用时段不足以完成单次训练');
  const weeklyMinutes = p.weeklyMinutes ?? p.sessions! * p.minutes!;
  if (!bounded(weeklyMinutes,1,1680) || (p.description?.length ?? 0)>1500) throw new Error('每周预算或目标描述超出范围');
  if (weeklyMinutes < p.sessions! * p.minutes!) throw new Error('每周训练时长预算不足');
  return {
    title: p.title!, description: p.description ?? '', start_date: p.start_date!, end_date: p.end_date!, status,
    availability: {
      weekdays: p.weekdays!, start_time: p.from!, end_time: p.to!, sessions_per_week: p.sessions!,
      minutes_per_session: p.minutes!, minutes_per_week: weeklyMinutes, level: p.level!,
      equipment: p.equipment!.join('、'), restrictions: p.restrictions!.join('、'),
    },
  };
}

export function profileOf(g: GuidedGoal): Profile {
  if (!g.goal) return {};
  const a = g.goal.availability;
  return { title: g.goal.title, description: g.goal.description, start_date: g.goal.start_date, end_date: g.goal.end_date,
    weekdays: a.weekdays, from: a.start_time.slice(0, 5), to: a.end_time.slice(0, 5), sessions: a.sessions_per_week,
    minutes: a.minutes_per_session, weeklyMinutes: a.minutes_per_week, level: a.level,
    equipment: a.equipment.split('、').filter(Boolean), restrictions: a.restrictions.split('、').filter(Boolean) };
}

export function readTasks(value: unknown, count: number, uid: () => string): DraftTask[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_PLANNED_SESSIONS) throw new Error('助手没有生成有效任务，请重试');
  const keys = value.map(uid);
  const accepted = value.map((t: Record<string, unknown>, index): DraftTask => {
    if (!t || !nonempty(t.phase, 120) || !nonempty(t.name, 120) || !bounded(t.minutes, 1, 240)
      || !['legs', 'push', 'pull', 'core', 'cardio', 'mobility'].includes(String(t.group))
      || !textList(t.equipment) || typeof t.required !== 'boolean' || !['low', 'medium', 'high'].includes(String(t.priority))
      || !Array.isArray(t.prerequisites) || t.prerequisites.some(x => !bounded(x, 0, index - 1))
      || new Set(t.prerequisites).size !== t.prerequisites.length
      || !Array.isArray(t.items) || !t.items.length || t.items.length > 20) throw new Error('助手返回的任务字段有误，请重试');
    return {
      id: keys[index], phase: t.phase, group: t.group as Group, equipment: t.equipment,
      required: t.required, priority: t.priority as DraftTask['priority'],
      prerequisites: t.prerequisites.map(i => keys[i]), criteria: typeof t.criteria === 'string' ? t.criteria.slice(0, 500) : '',
      workout: { id: uid(), name: t.name, startTime: '00:00', durationMin: t.minutes, items: readTaskItems(t.items, uid) },
    };
  });
  if (accepted.filter(x => x.required).length !== count) throw new Error('助手返回的必排训练次数与目标不一致，请重试');
  return accepted;
}

export function readTaskItems(items: unknown, uid: () => string): Workout['items'] {
  if (!Array.isArray(items) || !items.length || items.length>20) throw new Error('训练须包含 1 到 20 个动作');
  return items.map((item) => {
    if (!item || !nonempty(item.action,120) || (item.mode!=='reps' && item.mode!=='time')
        || !bounded(item.sets,1,20) || !bounded(item.targetSec,1,1800) || !bounded(item.restSec,0,600)
        || (item.mode==='reps' && !bounded(item.reps,1,150))
        || (item.weightKg!==undefined && (typeof item.weightKg!=='number' || !Number.isFinite(item.weightKg)
          || item.weightKg<0 || item.weightKg>999))) throw new Error('训练动作、组数、次数或重量超出范围');
    return {id:typeof item.id==='string' ? item.id : uid(),action:item.action,mode:item.mode,sets:item.sets,
      targetSec:item.targetSec,restSec:item.restSec,...(item.mode==='reps'?{reps:item.reps}:{}),
      ...(item.weightKg!==undefined?{weightKg:item.weightKg}:{}),...(typeof item.note==='string'?{note:item.note.slice(0,250)}:{})};
  });
}

export const clock = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
export const clockText = (minute: number) => [Math.floor(minute/60), minute%60].map(x => String(x).padStart(2,'0')).join(':');
const difference = (first: string, second: string) => Math.round((Date.parse(second)-Date.parse(first))/86_400_000);
const weekday = (day: string) => new Date(day+'T00:00:00Z').getUTCDay() || 7;
const week = (day: string) => addDays(day, 1-weekday(day));
const rest = (group: Group) => group !== 'cardio' && group !== 'mobility';

export function exerciseGroup(names: string[]): Group | undefined {
  const known: [RegExp,Group][] = [
    [/深蹲|腿举|硬拉|弓步|腿弯举|臀桥|squat|deadlift|lunge/i,'legs'],
    [/卧推|俯卧撑|推举|bench|push.?up|overhead press/i,'push'],
    [/引体|下拉|划船|pull.?up|row/i,'pull'],
    [/卷腹|平板支撑|腹肌|crunch|plank/i,'core'],
  ];
  const values = new Set(names.flatMap(name=>known.flatMap(([pattern,group])=>pattern.test(name)?[group]:[])));
  return values.size===1 ? [...values][0] : undefined;
}

export function busyTimes(events: PlanEvent[], goals: GuidedGoal[], omit: string[] = []): Busy[] {
  const groups = new Map(goals.flatMap(goal => goal.tasks.map(task => [task.id, task.group] as const)));
  return events.filter(e => !omit.includes(e.id) && e.status !== 'skipped' && (e.status === 'done' || !isSilent(e.id, goals))).map(event => ({
    date: event.date, minute: clock(event.workout.startTime), duration: event.workout.durationMin, group: groups.get(event.id) ?? exerciseGroup(event.workout.items.map(item=>item.action)),
  }));
}

export function fitsTrainingConditions(task: DraftTask, availability: GoalForm['availability']): boolean {
  const kit = availability.equipment.toLowerCase().split('、').map(item => item.trim()).filter(Boolean);
  const blocked = availability.restrictions.toLowerCase().split('、').map(item => item.trim()).filter(Boolean);
  return task.workout.items.length > 0 && task.workout.durationMin <= availability.minutes_per_session
    && task.equipment.every(item => kit.includes(item.trim().toLowerCase()))
    && !task.workout.items.some(item => blocked.some(needle => item.action.toLowerCase().includes(needle)));
}

function firstFreeMinute(start: number, end: number, duration: number, blocks: Busy[], fixedStart: boolean) {
  return (fixedStart ? [start] : [start, ...blocks.map(block => block.minute + block.duration)]).sort((a, b) => a - b).find(minute =>
    minute >= start && minute + duration <= end &&
    blocks.every(block => minute + duration <= block.minute || block.minute + block.duration <= minute));
}

export function calendarCapacity(goal: GoalForm, busy: Busy[], fixedStart = false): number {
  const a = goal.availability;
  const byWeek = new Map<string, number>();
  for (let date = goal.start_date; date <= goal.end_date; date = addDays(date, 1)) {
    if (!a.weekdays.includes(weekday(date))) continue;
    const blocks = busy.filter(block => block.date === date);
    if (blocks.reduce((sum, block) => sum + block.duration, 0) >= a.minutes_per_session
      || firstFreeMinute(clock(a.start_time), clock(a.end_time), 1, blocks, fixedStart) === undefined) continue;
    const key = week(date);
    byWeek.set(key, (byWeek.get(key) ?? 0) + 1);
  }
  return [...byWeek].reduce((sum, [key, days]) => {
    const blocks = busy.filter(block => week(block.date) === key);
    const weeklyMinutes = a.minutes_per_week - blocks.reduce((total, block) => total + block.duration, 0);
    return sum + Math.max(0, Math.min(days, a.sessions_per_week - blocks.length, weeklyMinutes));
  }, 0);
}

function choices(spec: Schedule, task: DraftTask, fixedStart: boolean): Slot[] {
  const a = spec.goal.availability;
  const duration = task.workout.durationMin;
  if (!fitsTrainingConditions(task, a)) return [];
  return Array.from({ length: difference(spec.goal.start_date, spec.goal.end_date) + 1 }, (_, i) => addDays(spec.goal.start_date, i)).flatMap(date => {
    const blocks = spec.busy.filter(x => x.date === date);
    if (!a.weekdays.includes(weekday(date)) || blocks.reduce((sum,x)=>sum+x.duration,0) + duration > a.minutes_per_session
      || (rest(task.group) && spec.busy.some(x => x.group === task.group && Math.abs(difference(x.date,date)) < 2))) return [];
    const limit = spec.limits?.[task.id];
    if ((limit?.after && date <= limit.after) || (limit?.before && date >= limit.before)) return [];
    const ideal = spec.minimize_changes && !fixedStart ? spec.preferred?.find(slot => slot.id === task.id && slot.date === date)?.minute : undefined;
    const from = clock(a.start_time), to = clock(a.end_time);
    const fits = ideal !== undefined && ideal >= from && ideal + duration <= to
      && blocks.every(block => ideal + duration <= block.minute || block.minute + block.duration <= ideal);
    const minute = fits ? ideal : firstFreeMinute(from, to, duration, blocks, fixedStart);
    return minute === undefined ? [] : [{ id: task.id, date, minute }];
  });
}

export function comparisonSlots(spec: Schedule, task: DraftTask) {
  return choices(spec, task, Boolean(spec.fixed_start));
}

const recoveryNames: Partial<Record<Group, string>> = {
  legs: '腿臀', push: '胸肩推类', pull: '背部拉类', core: '核心',
};

export function scheduleFailureReason(spec: Schedule, status: string, fixedStart = false): string {
  if (status === 'MODEL_INVALID') return '草案的任务或先修关系有误，需要重新生成训练内容。';
  if (status !== 'INFEASIBLE') return '这次求解尚未排完全部训练，可以用同样的条件重新生成。';
  const required = spec.tasks.filter(task => task.required);
  const blocked = required.find(task => !fitsTrainingConditions(task, spec.goal.availability));
  if (blocked) return '「' + blocked.workout.name + '」的动作、器材或预计时长超出了你设置的条件。';
  const slow = required.map(task => ({ task, slots: choices(spec, task, fixedStart) }));
  for (const { task, slots } of slow) {
    if (slots.length) continue;
    const withoutRecovery = { ...spec, busy: spec.busy.map(block => ({ ...block, group: undefined })) };
    const group = recoveryNames[task.group];
    if (group && choices(withoutRecovery, task, fixedStart).length) {
      return '「' + task.workout.name + '」找不到满足' + group + '恢复间隔的日期，已有同类训练占用了附近的时段。';
    }
    return '「' + task.workout.name + '」在当前可训练日找不到连续 ' + task.workout.durationMin
      + ' 分钟的空位。' + (fixedStart ? '你设置的是固定开始时间。' : '');
  }
  for (const [group, name] of Object.entries(recoveryNames)) {
    const related = slow.filter(row => row.task.group === group);
    if (related.length < 2) continue;
    const dates = [...new Set(related.flatMap(row => row.slots.map(slot => slot.date)))].sort();
    let last: string | undefined;
    let room = 0;
    for (const day of dates) {
      if (last && difference(last, day) < 2) continue;
      last = day;
      room++;
    }
    if (room < related.length) return '草案有 ' + related.length + ' 场' + name + '训练，留出恢复间隔后最多能安排 ' + room + ' 场。';
  }
  return '目前排不下全部 ' + required.length + ' 场训练。已有日程、每周上限及恢复间隔需要同时满足。';
}

export function scheduleLocally(spec: Schedule, fixedStart = false): ScheduleResult {
  fixedStart ||= Boolean(spec.fixed_start);
  const a = spec.goal.availability;
  const tasks = new Map(spec.tasks.map(task => [task.id, task]));
  const required = new Set<string>();
  const visiting = new Set<string>();
  function requireTask(id: string) {
    if (required.has(id)) return;
    const task = tasks.get(id);
    if (!task || visiting.has(id)) throw new Error('训练任务的先修关系有误');
    visiting.add(id);
    task.prerequisites.forEach(requireTask);
    visiting.delete(id);
    required.add(id);
  }
  spec.tasks.filter(task => task.required).forEach(task => requireTask(task.id));

  const preferred = new Map(spec.preferred?.map(slot => [slot.id, slot]));
  const options = new Map(spec.tasks.map(task => {
    const ideal = preferred.get(task.id);
    const dates = choices(spec, task, fixedStart);
    if (ideal) dates.sort((a, b) => Math.abs(difference(a.date, ideal.date)) - Math.abs(difference(b.date, ideal.date))
      || Math.abs(a.minute - ideal.minute) - Math.abs(b.minute - ideal.minute));
    return [task.id, dates] as const;
  }));
  const fixed = new Map<string, { count: number; minutes: number }>();
  for (const busy of spec.busy) {
    const key = week(busy.date);
    const used = fixed.get(key) ?? { count: 0, minutes: 0 };
    fixed.set(key, { count: used.count + 1, minutes: used.minutes + busy.duration });
  }

  const adjacent = new Map<string, readonly string[]>();
  const dayWeeks = new Map<string, string>();
  for (const slot of [...options.values()].flat()) {
    if (dayWeeks.has(slot.date)) continue;
    dayWeeks.set(slot.date, week(slot.date));
    adjacent.set(slot.date, [addDays(slot.date, -1), addDays(slot.date, 1)]);
  }
  const dependents = new Set(spec.tasks.flatMap(task => task.prerequisites));
  const previousTwin = new Map<string, string>();
  const latestTwin = new Map<string, string>();
  for (const task of spec.tasks) {
    if (!required.has(task.id) || preferred.has(task.id) || task.prerequisites.length || dependents.has(task.id)) continue;
    const key = JSON.stringify([task.group, task.workout.durationMin, options.get(task.id)?.map(slot => [slot.date, slot.minute])]);
    const previous = latestTwin.get(key);
    if (previous) previousTwin.set(task.id, previous);
    latestTwin.set(key, task.id);
  }
  const selected = new Map<string, Slot>();
  const occupied = new Map<string, Group>();
  const weekly = new Map(fixed);
  const budgetFor = (date: string) => weekly.get(dayWeeks.get(date)!) ?? { count: 0, minutes: 0 };
  function usable(task: DraftTask, slot: Slot) {
    const used = budgetFor(slot.date);
    return !occupied.has(slot.date) && used.count < a.sessions_per_week
      && used.minutes + task.workout.durationMin <= a.minutes_per_week
      && (!rest(task.group) || !adjacent.get(slot.date)?.some(day => occupied.get(day) === task.group))
      && task.prerequisites.every(id => (selected.get(id)?.date ?? '9999') < slot.date);
  }
  function choose(task: DraftTask, slot: Slot) {
    const key = dayWeeks.get(slot.date)!;
    const used = budgetFor(slot.date);
    weekly.set(key, { count: used.count + 1, minutes: used.minutes + task.workout.durationMin });
    occupied.set(slot.date, task.group);
    selected.set(task.id, slot);
    return () => {
      weekly.set(key, used);
      occupied.delete(slot.date);
      selected.delete(task.id);
    };
  }

  const remaining = new Set(required);
  let visits = 0;
  let timedOut = false;
  const deadline = Date.now() + 450;
  function search(): boolean {
    if (!remaining.size) return true;
    if (++visits > 30000 || Date.now() >= deadline) {
      timedOut = true;
      return false;
    }
    let next: DraftTask | undefined;
    let slots: Slot[] = [];
    for (const id of remaining) {
      const task = tasks.get(id)!;
      if (task.prerequisites.some(dep => !selected.has(dep))) continue;
      const twin = previousTwin.get(id);
      if (twin && !selected.has(twin)) continue;
      const after = twin ? selected.get(twin)!.date : '';
      const possible = options.get(id)!.filter(slot => slot.date > after && usable(task, slot));
      if (!possible.length) return false;
      if (!next || possible.length < slots.length) {
        next = task;
        slots = possible;
      }
    }
    if (!next) return false;
    remaining.delete(next.id);
    for (const slot of slots) {
      const undo = choose(next, slot);
      if (search()) return true;
      undo();
      if (timedOut) break;
    }
    remaining.add(next.id);
    return false;
  }

  const availableByWeek = new Map<string, Set<string>>();
  for (const id of required) for (const { date } of options.get(id)!) {
    const key = dayWeeks.get(date)!;
    const dates = availableByWeek.get(key) ?? new Set<string>();
    dates.add(date);
    availableByWeek.set(key, dates);
  }
  const capacity = [...availableByWeek].reduce((sum, [key, dates]) =>
    sum + Math.min(dates.size, Math.max(0, a.sessions_per_week - (fixed.get(key)?.count ?? 0))), 0);
  const overRecovery = ['legs', 'push', 'pull', 'core'].some(group => {
    const ids = [...required].filter(id => tasks.get(id)!.group === group);
    if (ids.length < 2) return false;
    const dates = [...new Set(ids.flatMap(id => options.get(id)!.map(slot => slot.date)))].sort();
    let last = '';
    let max = 0;
    for (const date of dates) {
      if (!last || date > addDays(last, 1)) { max++; last = date; }
    }
    return max < ids.length;
  });
  if (capacity < required.size || overRecovery || !search()) {
    return { valid: false, status: timedOut ? 'UNKNOWN' : 'INFEASIBLE', slots: [], unscheduled: [] };
  }

  const priority = { high: 0, medium: 1, low: 2 };
  const optional = spec.tasks.filter(task => !required.has(task.id)).sort((a, b) => priority[a.priority] - priority[b.priority]);
  let added = true;
  while (added) {
    added = false;
    for (const task of optional) {
      if (selected.has(task.id)) continue;
      const slot = options.get(task.id)!.find(slot => usable(task, slot));
      if (slot) { choose(task, slot); added = true; }
    }
  }
  return {
    valid: true, status: 'FEASIBLE', slots: [...selected.values()].sort((a, b) => a.date.localeCompare(b.date)),
    unscheduled: optional.filter(task => !selected.has(task.id)).map(task => ({ id: task.id, reason: '可用时段或训练约束不足' })),
  };
}

export const isSilent = (id: string, goals: GuidedGoal[]) =>
  goals.some(goal => goal.status === 'paused' && goal.eventIds.includes(id));

export function shiftAfterPause(goal: GuidedGoal, events: PlanEvent[], today: string) {
  const days = Math.max(0, difference(goal.pausedOn ?? today,today));
  const target = events.filter(e=>goal.eventIds.includes(e.id) && e.status !== 'done');
  const rest = events.filter(e=>!target.some(t=>t.id===e.id));
  const moved = target.map(e=>({...e, date:[today,addDays(e.date,days)].sort()[1]}));
  const conflicts = [...new Set(moved.map(e=>e.date))].sort().flatMap(date => {
    const existing = rest.filter(e=>e.date===date);
    return existing.length ? [{date,existing,own:moved.filter(e=>e.date===date)}] : [];
  });
  return { days, moved, conflicts };
}

export function progress(goal: GuidedGoal, events: PlanEvent[]) {
  const replaced = new Set(goal.tasks?.filter(task => goal.eventIds.includes(task.id) && task.replacementFor).map(t => t.replacementFor));
  const expected = goal.eventIds.filter(id => !replaced.has(id));
  const done = events.filter(e => expected.includes(e.id) && e.status === 'done').length;
  return { done, total: expected.length };
}

export function goalPhases(goal: GuidedGoal): GoalPhase[] {
  const phases = [...(goal.phases ?? [])];
  for (const task of goal.tasks) {
    if (!phases.some(p => p.title === task.phase)) {
      let key = task.phase;
      if (phases.some(p => p.key === key)) key = task.id;
      phases.push({ key, title: task.phase });
    }
  }
  return phases;
}

export function editPhase(goal: GuidedGoal, key: string | undefined, name: string, newKey: string): GuidedGoal {
  const phases = goalPhases(goal);
  const title = name.trim();
  if (!title || title.length > 120) throw new Error('请填写 1 至 120 字的阶段名称');
  if (phases.some(p => p.title === title && p.key !== key)) throw new Error('已有同名阶段，请换一个名称');
  if (!key && phases.length >= 168) throw new Error('阶段数量已达上限');
  const prior = phases.find(p => p.key === key);
  if (key && !prior) throw new Error('阶段已变化，请重新打开');
  return { ...goal, phases: prior ? phases.map(p => p === prior ? { ...p, title } : p) : [...phases, {key: newKey, title}],
    tasks: goal.tasks.map(t => t.phase === prior?.title ? { ...t, phase: title } : t) };
}

// Schedule only the added session. Existing sessions remain fixed busy intervals.
export function insertionSchedule(target: GuidedGoal, task: DraftTask, events: PlanEvent[], goals: GuidedGoal[],
  today: string, selected?: string, nowMinute = 0): Schedule {
  if (!target.goal || target.status !== 'active') throw new Error('请在进行中的目标里添加训练');
  if (target.tasks.length >= MAX_PLANNED_SESSIONS) throw new Error('单个目标最多支持 84 项任务');
  if (target.tasks.some(t => t.id === task.id) || events.some(e => e.id === task.id)) throw new Error('训练已经添加');
  const a = target.goal.availability;
  if (!fitsTrainingConditions(task, a)) throw new Error('请检查动作限制、器材和每次训练时长，或先修改目标条件');
  let first = [today, target.goal.start_date].sort().at(-1)!;
  for (const id of task.prerequisites) {
    const event = events.find(e => e.id === id && target.eventIds.includes(id));
    if (!event || event.status === 'skipped') throw new Error('前置训练没有有效日期，请更换前置任务');
    first = [first, addDays(event.date, 1)].sort().at(-1)!;
  }
  const minute = clock(task.workout.startTime);
  const laterToday = first === today && !selected && !target.profile?.fixedStart && clock(a.start_time) < nowMinute
    && nowMinute + task.workout.durationMin <= clock(a.end_time);
  if (!laterToday && first === today && (selected ? minute : clock(a.start_time)) < nowMinute) first = addDays(today, 1);
  if (selected && (selected < first || selected > target.goal.end_date || !a.weekdays.includes(weekday(selected))))
    throw new Error('请选择目标期内、前置训练之后且未过期的可训练日，或改用自动排程');
  if (first > target.goal.end_date) throw new Error('目标期限内没有剩余时间，请先调整结束日期或前置训练');
  if (selected && (minute < clock(a.start_time) || minute + task.workout.durationMin > clock(a.end_time)
    || (target.profile?.fixedStart && minute !== clock(a.start_time)))) throw new Error('请选择目标允许的训练时段，或改用自动排程');
  const start = selected ?? first;
  const end = selected ?? [target.goal.end_date, addDays(first, 83)].sort()[0];
  const busy = busyTimes(events, goals).filter(b => b.date >= addDays(start, -7) && b.date <= addDays(end, 7));
  return {
    goal: { ...target.goal, start_date: start, end_date: end },
    preferred: selected ? [{id: task.id, date: selected, minute}] :
      laterToday ? [{id:task.id, date:today, minute:nowMinute}] : [],
    minimize_changes: !!selected || laterToday,
    tasks: [{ ...task, prerequisites: [] }], busy, fixed_start: !!target.profile?.fixedStart,
  };
}

export const goalOnToday = (item: GuidedGoal, today: string) =>
  (item.status === 'active' || item.status === 'paused') && !!item.goal &&
  item.goal.start_date <= today && today <= item.goal.end_date;

export const visibleGoal = (goal: GuidedGoal) =>
  goal.status !== 'draft' || goal.messages.some(message => message.role === 'user') || Boolean(goal.goal);

export function guestHasData(data: AppData, defaults: AppData): boolean {
  return Boolean(data.events.length || data.templates.length || data.chat.length || data.suggestions.length
    || data.planning.some(visibleGoal)
    || JSON.stringify(data.library.map(({id:_id,...item})=>item)) !== JSON.stringify(defaults.library.map(({id:_id,...item})=>item))
    || Object.keys(data.settings.body).length || data.settings.remindersEnabled || data.settings.reminderMinutes!==defaults.settings.reminderMinutes
    || (data.settings.reminderPresetMinutes !== undefined && (
      data.settings.reminderPresetMinutes.join(',') !== String(defaults.settings.reminderMinutes)
      || data.settings.reminderCustomMinutes !== undefined)));
}
