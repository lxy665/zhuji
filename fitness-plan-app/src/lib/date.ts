export const WEEKDAY_CN = ['一', '二', '三', '四', '五', '六', '日'];
export const WEEKDAY_FULL_CN = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function todayStr(): string {
  return toDateStr(new Date());
}

export function parseDateStr(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function addDays(dateStr: string, days: number): string {
  const d = parseDateStr(dateStr);
  d.setDate(d.getDate() + days);
  return toDateStr(d);
}

/** 1 = 周一 ... 7 = 周日 */
export function isoWeekday(dateStr: string): number {
  const w = parseDateStr(dateStr).getDay();
  return w === 0 ? 7 : w;
}

/** 返回该日期所在周的周一 */
export function startOfWeek(dateStr: string): string {
  return addDays(dateStr, -(isoWeekday(dateStr) - 1));
}

export function eachDate(from: string, to: string): string[] {
  const out: string[] = [];
  let cur = from;
  let guard = 0;
  while (cur <= to && guard < 4000) {
    out.push(cur);
    cur = addDays(cur, 1);
    guard++;
  }
  return out;
}

export function isSameMonth(a: string, b: string): boolean {
  return a.slice(0, 7) === b.slice(0, 7);
}

export function formatDateCN(dateStr: string): string {
  const d = parseDateStr(dateStr);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function formatDateWithWeek(dateStr: string): string {
  return `${formatDateCN(dateStr)} ${WEEKDAY_FULL_CN[isoWeekday(dateStr) - 1]}`;
}

export function formatDateFull(dateStr: string): string {
  const d = parseDateStr(dateStr);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export function dateTime(dateStr: string, hhmm: string): Date {
  const d = parseDateStr(dateStr);
  const [h, m] = hhmm.split(':').map(Number);
  d.setHours(h || 0, m || 0, 0, 0);
  return d;
}

export function minutesText(min: number): string {
  if (min >= 60) {
    const h = Math.floor(min / 60);
    const m = min % 60;
    return m ? `${h}小时${m}分` : `${h}小时`;
  }
  return `${min}分钟`;
}

export function secondsText(sec: number): string {
  if (sec >= 60) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s ? `${m}分${s}秒` : `${m}分钟`;
  }
  return `${sec}秒`;
}

export function clockText(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
}

export function hhmmNow(): string {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

let seq = 0;
export function uid(prefix = 'x'): string {
  seq = (seq + 1) % 100000;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}_${seq}`;
}

export function validHHMM(v: string): boolean {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return false;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h >= 0 && h <= 23 && mi >= 0 && mi <= 59;
}

export function normalizeHHMM(v: string, fallback = '19:00'): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(v.trim());
  if (!m) return fallback;
  const h = Math.min(23, Number(m[1]));
  const mi = Math.min(59, Number(m[2]));
  return `${pad2(h)}:${pad2(mi)}`;
}

export function estimateDuration(items: { sets: number; targetSec: number; restSec: number }[]): number {
  const sec = items.reduce((sum, i) => sum + i.sets * (i.targetSec + i.restSec), 0);
  return Math.max(1, Math.round(sec / 60));
}