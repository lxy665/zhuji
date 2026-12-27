import { addDays } from './date';
import {
  clockText, readCadenceReply, readProfile, requiredProfile, trainingConditionQuestions,
  type InterviewClarification, type Profile,
} from './planning';

type Field = InterviewClarification['field'];
type LocalReply = { values: Profile; clarify?: InterviewClarification };
const numeral = '[0-9一二两三四五六七八九十零〇]+';
const chineseDigits = '零一二三四五六七八九';
const alternatives: Partial<Record<Field, string[]>> = {
  title: ['增肌', '减脂', '提高耐力'],
  start_date: ['今天开始', '明天开始', '下周一开始'],
  end_date: ['练四周', '练八周', '练十二周'],
  sessions: ['每周两次', '每周三次', '每周四次'],
  weekdays: ['周一、三、五', '周二、四', '周末'],
  from: ['晚上七点开始', '晚上八点开始', '晚上九点开始'],
  to: ['晚上九点前结束', '晚上十点前结束'],
  minutes: ['每次30分钟', '每次45分钟', '每次60分钟'],
  level: ['入门', '进阶', '高级'],
  equipment: ['没有器材', '只有哑铃', '有健身房器材'],
  restrictions: ['没有动作限制', '避免深蹲', '避免跳跃'],
};

function number(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const digit = (char: string) => chineseDigits.indexOf(char === '两' ? '二' : char === '〇' ? '零' : char);
  if (!text.includes('十')) return text.length === 1 ? digit(text) : NaN;
  const [tens, units] = text.split('十');
  return (tens ? digit(tens) : 1) * 10 + (units ? digit(units) : 0);
}

function dateText(year: number, month: number, day: number) {
  return [year, month, day].map((value, index) => String(value).padStart(index === 0 ? 4 : 2, '0')).join('-');
}

function readDates(text: string, today: string, previous: Profile, asked: ReadonlySet<Field>): Profile {
  const values: Profile = {};
  const [nowYear, nowMonth] = today.split('-').map(Number);
  const anchor = previous.start_date && previous.start_date >= today ? previous.start_date : today;
  const [contextYear, contextMonth] = anchor.split('-').map(Number);
  const fullDates = new RegExp(
    '(?:(明年|今年|后年|去年|\\d{4}年)\\s*)?(' + numeral + ')月(?:份)?(?:\\s*(' + numeral + ')(?:日|号))?'
    + '|(\\d{4})[-/](\\d{1,2})[-/](\\d{1,2})|(今天|明天|后天|下周一|本月底|下个月)', 'g',
  );
  const dates = [...text.matchAll(fullDates)].map(match => {
    const [, yearHint, rawMonth, rawDay, isoYear, isoMonth, isoDay, relative] = match;
    const prefix = text.slice(0, match.index);
    if (relative && relative !== '下个月') {
      const days = relative === '今天' ? 0 : relative === '明天' ? 1 : relative === '后天' ? 2
        : 7 - (new Date(today + 'T00:00:00Z').getUTCDay() || 7) + 1;
      const date = relative === '本月底' ? dateText(nowYear, nowMonth, new Date(Date.UTC(nowYear, nowMonth, 0)).getUTCDate()) : addDays(today, days);
      return { match, date, monthOnly: false, end: relative === '本月底' };
    }
    const month = relative === '下个月' ? nowMonth % 12 + 1 : isoMonth ? Number(isoMonth) : number(rawMonth);
    const day = isoDay ? Number(isoDay) : rawDay ? number(rawDay) : 1;
    const [priorYear, priorMonth] = anchor.split('-').map(Number);
    const year = isoYear ? Number(isoYear) : yearHint?.endsWith('年') && /^\d/.test(yearHint) ? parseInt(yearHint, 10)
      : yearHint === '明年' ? nowYear + 1 : yearHint === '后年' ? nowYear + 2 : yearHint === '去年' ? nowYear - 1
      : yearHint === '今年' ? nowYear : relative === '下个月' ? nowYear + (nowMonth === 12 ? 1 : 0)
      : month < priorMonth && (!previous.start_date || /开始|改/.test(text)) ? priorYear + 1 : priorYear;
    if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return undefined;
    if (/\d$/.test(prefix) && !isoYear) return undefined;
    return { match, date: dateText(year, month, day), monthOnly: !rawDay && !isoDay, end: false };
  }).filter(item => item !== undefined);
  for (const [index, item] of dates.entries()) {
    const before = text.slice(0, item.match.index);
    const after = text.slice(item.match.index + item.match[0].length);
    const separated = index > 0 && /到|至|[-~～]/.test(text.slice(dates[index - 1].match.index + dates[index - 1].match[0].length, item.match.index));
    const end = item.end || /(?:到|至|截至|截止(?:到|于)?|结束日期是)\s*$/.test(before)
      || /^(?:结束|截止|为止|之前)/.test(after) || separated
      || (dates.length === 1 && !item.monthOnly && asked.has('end_date') && !asked.has('start_date') && !/开始|起/.test(after));
    const [year, month] = item.date.split('-').map(Number);
    const monthEnd = dateText(year, month, new Date(Date.UTC(year, month, 0)).getUTCDate());
    if (end) {
      let endDate = item.monthOnly ? monthEnd : item.date;
      if (separated && values.start_date && endDate < values.start_date && !/\d{4}|今年|明年|去年|后年/.test(item.match[0])) {
        endDate = dateText(year + 1, month, item.monthOnly ? new Date(Date.UTC(year + 1, month, 0)).getUTCDate() : Number(item.date.slice(-2)));
      }
      values.end_date = endDate;
    } else {
      values.start_date = item.monthOnly && item.date < today && monthEnd >= today ? today : item.date;
      if (item.monthOnly && !/^(?:开始|起)/.test(after) && dates.length === 1) values.end_date = monthEnd;
    }
  }
  if (!dates.length && previous.start_date && (asked.has('start_date') || asked.has('end_date') || /开始|结束|截止/.test(text))) {
    const bareDay = text.match(new RegExp('(?:^|[，,。；;])\\s*(' + numeral + ')(?:日|号)(?:开始|结束|截止)?(?:$|[，,。；;])'));
    if (bareDay) {
      const day = number(bareDay[1]);
      const on = dateText(contextYear, contextMonth, day);
      const end = /结束|截止/.test(bareDay[0]) || (asked.has('end_date') && !asked.has('start_date'));
      if (day >= 1 && day <= new Date(Date.UTC(contextYear, contextMonth, 0)).getUTCDate()) values[end ? 'end_date' : 'start_date'] = on;
    }
  }
  const duration = text.match(new RegExp('(?:持续|周期(?:是|为)?|先练|练|打算用|为期)\\s*(' + numeral + ')\\s*(周|个星期|星期)'))
    ?? (asked.has('end_date') && text.match(new RegExp('(?:^|[,。;])\\s*(' + numeral + ')(周|个星期|星期)(?=[,。;!?]|$)')));
  if (!values.end_date && duration) {
    const weeks = number(duration[1]);
    if (weeks >= 1 && weeks <= 12) values.durationWeeks = weeks;
  }
  return readProfile({}, values);
}

function readTimes(text: string, asked: ReadonlySet<Field>): LocalReply {
  const values: Profile = {};
  let clarify: InterviewClarification | undefined;
  const times = [...text.matchAll(new RegExp(
    '(上午|早上|中午|下午|晚上|夜间|凌晨)?\\s*(?:(\\d{1,2}):(\\d{2})|(' + numeral + ')(?:点|时)(?:(半|一刻|三刻)|(' + numeral + ')分?)?)', 'g',
  ))];
  let period: string | undefined;
  for (const [index, m] of times.entries()) {
    const [matched, part, h24, m24, hanHour, fraction, hanMinute] = m;
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + matched.length);
    if (/小时$/.test(matched) || /^(?:个?小时|钟头|小时)/.test(after)) continue;
    const next = times[index + 1];
    const continues = index > 0 && /^\s*(?:到|至|[-~～])\s*$/.test(text.slice(times[index - 1].index + times[index - 1][0].length, m.index));
    const range = !!next && /^\s*(?:到|至|[-~～])\s*$/.test(text.slice(m.index + matched.length, next.index));
    period = part ?? (continues ? period : undefined);
    const hour = h24 ? Number(h24) : number(hanHour);
    const minute = m24 ? Number(m24) : fraction === '半' ? 30 : fraction === '一刻' ? 15 : fraction === '三刻' ? 45 : hanMinute ? number(hanMinute) : 0;
    if (!(hour >= 0 && hour < 24 && minute >= 0 && minute < 60)) continue;
    const end = continues || /(?:最晚|不晚于|结束时间(?:是|为)?)\s*$/.test(before) || /^(?:前|结束)/.test(after.trim())
      || (times.length === 1 && asked.has('to') && !asked.has('from') && !/^开始/.test(after.trim()) && !/最早|之后/.test(matched + after));
    const flexible = range || /(?:最早|不早于|从)\s*$/.test(before) || /^\s*(?:之后|以后|才有空|后有空|开始都可以)/.test(after);
    const field = end ? 'to' : 'from';
    const fixed = !flexible && (!asked.has('from') || /固定|准时|开始|安排在|放在|就练/.test(before + after));
    if (!h24 && !period && hour > 0 && hour <= 12) {
      const finish = end ? '前结束' : fixed ? '开始' : '后都可以';
      const base = hour + '点' + (minute ? minute + '分' : '');
      const rangeEnd = range && next && !next[1] && !next[2] ? '到' + next[0].trim() : '';
      clarify ??= { field, question: rangeEnd ? '这段训练时间是在上午还是晚上？'
        : '你说的 ' + hour + ':' + String(minute).padStart(2, '0') + ' 是白天还是晚上？',
        options: [(hour === 12 ? '中午' : '上午') + base + (rangeEnd || finish),
          (hour === 12 ? '凌晨零点' + (minute ? minute + '分' : '') : '晚上' + base) + (rangeEnd || finish)] };
      continue;
    }
    const pm = period && /下午|晚上|夜间/.test(period);
    const resolved = period === '凌晨' && hour === 12 ? 0 : pm && hour < 12 ? hour + 12
      : period === '中午' && hour < 6 ? hour + 12 : hour;
    values[field] = clockText(resolved * 60 + minute);
    if (!end) values.fixedStart = fixed;
  }
  return { values, clarify };
}

function readGoal(text: string, previous: Profile, asked: ReadonlySet<Field>): Profile {
  const explicit = text.match(/(?:目标(?:是|为|改成)|目的(?:是|为))\s*([^,，。；;]+(?:[、,，](?:胸|背|肩|腿|臀|腹))*)/);
  const clause = text.split(/[，,。；;]/).map(part => part.trim()).find(part =>
    /练出|增肌|减脂|塑形|瘦身|提高.{0,10}(?:耐力|力量|体能)|增强.{0,8}(?:耐力|力量|体能)/.test(part));
  if (explicit || clause) {
    const detail = (explicit?.[1] ?? clause!).replace(/^(?:我)?(?:想要|想|希望)(?:把)?/, '').trim();
    const title = /这几个|这三个|这些地方|这几个部位/.test(detail) && previous.title
      ? previous.title.replace(/训练$/, '') + '·' + detail.replace(/^.*?(?=练出|增肌|减脂|提高)/, '') : detail;
    return readProfile({}, { title: title.slice(0, 120), description: detail });
  }
  const target = text.match(/练\s*((?:胸|背|肩|腿|臀|腹)(?:[肌部]?)(?:\s*[、,，和及与]?\s*(?:胸|背|肩|腿|臀|腹)[肌部]?)*)(?=\s*(?:[，,。；;]|[一二三四五六七1-7]个部位|$))/);
  if (target) return { title: target[1].replace(/[、,，和及与\s]/g, '') + '训练' };
  if (asked.has('title') && /^(?:想|希望)?(?:全身训练|力量训练|有氧训练|改善体态|练跑步)$/u.test(text)) return { title: text.replace(/^(?:想|希望)/, '') };
  return {};
}

function readDetails(text: string, asked: ReadonlySet<Field>): LocalReply {
  const values: Profile = {};
  const perSession = text.match(new RegExp('(?:每次|单次)(?:最多|大概|约|最多能|想)?\\s*(?:练)?\\s*(' + numeral
    + ')\\s*(分钟|分(?!钟)|个小时|小时|钟头)(半)?'))
    ?? (asked.has('minutes') && text.match(new RegExp('(?:^|[,。;])\\s*(' + numeral + ')\\s*(分钟|分|个小时|小时|钟头)(半)?(?=[,。;!?]|$)')));
  if (/每次半个?小时/.test(text)
    || (asked.has('minutes') && /(?:^|[,。;])\s*半个?小时(?=[,。;!?]|$)/.test(text))) values.minutes = 30;
  if (perSession) values.minutes = number(perSession[1]) * (/小时|钟头/.test(perSession[2]) ? 60 : 1) + (perSession[3] ? 30 : 0);
  const weekly = text.match(new RegExp('每周(?:总共|总计|最多练|预算)\\s*(' + numeral + ')\\s*(分钟|小时)'));
  if (weekly) values.weeklyMinutes = number(weekly[1]) * (weekly[2] === '小时' ? 60 : 1);
  const level = text.match(/(?:^|[，,。；;])\s*(?:(?:我是|我还是|水平(?:是|为)?|训练水平(?:是|为)?)\s*)?(新手|零基础|初学者|入门|进阶|高级)(?:[，,。；;]|$)/);
  if (level) values.level = level[1] === '高级' ? 'advanced' : level[1] === '进阶' ? 'intermediate' : 'beginner';
  const none = /^(?:没有|无|没)[。！!]?$/u.test(text);
  const list = (value: string) => value.split(/[、及和与]/).map(item => item.trim()).filter(Boolean);
  const equipment = text.match(/(?:只|我|手头|家里)?有\s*([^，,。；;]*?(?:哑铃|杠铃|壶铃|弹力带|单杠|瑜伽垫|训练凳|跑步机|器材|健身房)[^，,。；;]*)/);
  const restriction = text.match(/(?:避免|避开|不做|不能做)\s*([^，,。；;]+)/);
  if (/没有(?:任何)?(?:器材|设备|器械)|无器(?:械|材)|只做徒手/.test(text) || (none && asked.has('equipment') && !asked.has('restrictions'))) values.equipment = [];
  else if (equipment && !/没|无|没有/.test(equipment[0])) values.equipment = list(equipment[1]);
  if (/没有(?:任何)?(?:动作)?限制|没有要避开的动作|无(?:动作)?限制/.test(text) || (none && asked.has('restrictions') && !asked.has('equipment'))) values.restrictions = [];
  else if (restriction && !/没有|不用/.test(text.slice(Math.max(0, (restriction.index ?? 0) - 8), restriction.index))) values.restrictions = list(restriction[1]);
  const clarify = none && asked.has('equipment') && asked.has('restrictions')
    ? { field: 'equipment' as const, question: '你说的「没有」是没有器材，还是没有动作限制？',
        options: ['没有器材', '没有动作限制', '没有器材，也没有动作限制'] } : undefined;
  return { values: readProfile({}, values), clarify };
}

export function readTrainingReply(text: string, previous: Profile, question: string, today: string): LocalReply {
  const answer = text.normalize('NFKC').trim();
  const asked = new Set(requiredProfile.filter(([, label]) => question.includes(label)).map(([key]) => key as Field));
  if (previous.clarification) asked.add(previous.clarification.field);
  const times = readTimes(answer, asked);
  const details = readDetails(answer, asked);
  return {
    values: { ...readCadenceReply(answer, question + (asked.has('sessions') ? '每周想练几次？' : ''), previous),
      ...readGoal(answer, previous, asked), ...readDates(answer, today, previous, asked), ...times.values, ...details.values },
    clarify: times.clarify ?? details.clarify,
  };
}

export function mergeTrainingReply(previous: Profile, local: LocalReply, incoming: unknown, text: string, question: string): Profile {
  const model = readProfile({}, incoming);
  const reported = incoming && typeof incoming === 'object' ? (incoming as { evidence?: Partial<Record<Field, unknown>> }).evidence : undefined;
  const normalized = text.normalize('NFKC');
  const correction = /改|调整|换|其实|现在|重新/.test(normalized);
  const safe = Object.fromEntries(Object.entries(model).filter(([key]) => {
    if (key === 'clarification' || key === 'fixedStart' || key === 'durationWeeks' || key === local.clarify?.field) return false;
    const quote = reported?.[key as Field];
    const grounded = typeof quote === 'string' && quote.trim().length >= 2 && normalized.includes(quote.trim().normalize('NFKC'));
    return grounded && (previous[key as Field] === undefined || correction);
  }));
  const next: Profile = { ...previous, ...safe, ...local.values, clarification: local.clarify };
  if (local.values.durationWeeks !== undefined && local.values.end_date === undefined) next.end_date = undefined;
  if (local.values.end_date !== undefined) next.durationWeeks = undefined;
  if (!next.clarification && previous.clarification && local.values[previous.clarification.field] === undefined
    && safe[previous.clarification.field] === undefined
    && !(previous.clarification.field === 'equipment' && local.values.restrictions !== undefined)) {
    next.clarification = previous.clarification;
  }
  if (next.weeklyMinutes === (previous.minutes ?? 0) * (previous.sessions ?? 0)
    && local.values.weeklyMinutes === undefined && safe.weeklyMinutes === undefined
    && (next.sessions !== previous.sessions || next.minutes !== previous.minutes)) next.weeklyMinutes = undefined;

  const questions = trainingConditionQuestions(next);
  if (!next.clarification && questions[0] && question.includes(questions[0])) {
    const field = requiredProfile.find(([, label]) => label === questions[0])?.[0] as Field | undefined;
    if (field) next.clarification = { field, question: questions[0], options: alternatives[field] ?? [] };
  }
  return next;
}
