import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { GlassButton, LiquidGlass } from './LiquidGlass';
import './registration-date.css';

const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const dateLabel = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long' });
const monthLabel = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long' });
const dayKey = (date: Date) => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
const atDay = (key: string) => new Date(key + 'T12:00:00');
export const validRegistrationDay = (value: string | null) => value && /^\d{4}-\d{2}-\d{2}$/.test(value) && dayKey(atDay(value)) === value ? value : '';
const monthStart = (date: Date, offset = 0) => new Date(date.getFullYear(), date.getMonth() + offset, 1, 12);

function CalendarIcon() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3.5" y="5.5" width="17" height="15" rx="4"/><path d="M7.5 3.5v4m9-4v4m-13 3h17M8 14h2m4 0h2m-8 3h2"/>
  </svg>;
}

export function RegistrationDate({ name, label, value, min, max, onChange }: {
  name: string; label: string; value: string; min?: string; max?: string; onChange: (next: string) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const dayButtons = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocus = useRef('');
  const [month, setMonth] = useState(() => monthStart(value ? atDay(value) : new Date()));
  const [focusKey, setFocusKey] = useState('');
  const today = dayKey(new Date());
  const isAllowed = (key: string) => (!min || key >= min) && (!max || key <= max);
  const place = () => {
    if (!trigger.current || !dialog.current) return;
    const anchor = trigger.current.getBoundingClientRect();
    const { offsetWidth, offsetHeight } = dialog.current;
    dialog.current.style.left = Math.max(10, Math.min(anchor.left, window.innerWidth - offsetWidth - 10)) + 'px';
    const roomBelow = innerHeight - anchor.bottom - 18;
    const top = roomBelow >= offsetHeight ? anchor.bottom + 8 : Math.max(10, anchor.top - offsetHeight - 8);
    dialog.current.style.top = Math.max(10, Math.min(top, innerHeight - offsetHeight - 10)) + 'px';
  };

  const focusDay = (key: string) => {
    pendingFocus.current = key;
    setFocusKey(key);
    setMonth(monthStart(atDay(key)));
  };

  useEffect(() => {
    if (!dialog.current?.open || !pendingFocus.current) return;
    dayButtons.current.get(pendingFocus.current)?.focus();
    pendingFocus.current = '';
  }, [focusKey, month]);

  const open = () => {
    dialog.current?.showModal();
    place();
    focusDay(value || (max && today > max ? max : min && today < min ? min : today));
  };

  const choose = (key: string) => {
    onChange(key);
    dialog.current?.close();
  };

  const moveMonth = (offset: number) => {
    const candidate = monthStart(month, offset);
    setMonth(candidate);
    setFocusKey(min && dayKey(candidate) < min && dayKey(monthStart(candidate, 1)) > min ? min : dayKey(candidate));
  };

  const handleNavigation = (event: KeyboardEvent<HTMLButtonElement>, date: Date) => {
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7,
      Home: -((date.getDay() + 6) % 7), End: 6 - ((date.getDay() + 6) % 7) };
    const offset = offsets[event.key];
    if (offset === undefined) return;
    event.preventDefault();
    const target = new Date(date);
    target.setDate(target.getDate() + offset);
    const key = dayKey(target);
    if (isAllowed(key)) focusDay(key);
  };

  const firstWeekday = (month.getDay() + 6) % 7;
  const numberOfDays = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const days = Array.from({ length: 42 }, (_, index) => index - firstWeekday + 1);

  return <div className="registration-date">
    <span id={id + '-label'}>{label}</span>
    <input type="hidden" name={name} value={value} />
    <LiquidGlass as="button" ref={trigger} type="button" shape="pill" opacity={.38} edgeWidth={8}
      className="registration-date-trigger" aria-haspopup="dialog" aria-controls={id}
      aria-labelledby={id + '-label ' + id + '-value'} onClick={open}>
      <CalendarIcon /><span id={id + '-value'}>{value ? dateLabel.format(atDay(value)) : '选择日期'}</span>
    </LiquidGlass>
    <dialog ref={dialog} id={id} aria-labelledby={id + '-label'} className="registration-calendar"
      onClose={() => trigger.current?.focus()}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) event.currentTarget.close();
      }}>
      <div className="registration-calendar-head">
        <GlassButton type="button" className="secondary" aria-label="上个月"
          disabled={!!min && dayKey(month) <= min} onClick={() => moveMonth(-1)}>
          <svg aria-hidden="true" viewBox="0 0 20 20"><path d="m12 5-5 5 5 5"/></svg>
        </GlassButton>
        <strong aria-live="polite">{monthLabel.format(month)}</strong>
        <GlassButton type="button" className="secondary" aria-label="下个月"
          disabled={!!max && dayKey(monthStart(month, 1)) > max} onClick={() => moveMonth(1)}>
          <svg aria-hidden="true" viewBox="0 0 20 20"><path d="m8 5 5 5-5 5"/></svg>
        </GlassButton>
      </div>
      <div className="registration-calendar-grid">
        {weekdays.map(day => <span className="registration-weekday" key={day}>{day}</span>)}
        {days.map(day => {
          if (day < 1 || day > numberOfDays) return <span aria-hidden="true" key={day} />;
          const date = new Date(month);
          date.setDate(day);
          const key = dayKey(date);
          return <button key={day} type="button" ref={node => {
            if (node) dayButtons.current.set(key, node);
            else dayButtons.current.delete(key);
          }} tabIndex={focusKey === key ? 0 : -1} disabled={!isAllowed(key)}
            aria-label={dateLabel.format(date)} aria-pressed={value === key}
            aria-current={today === key ? 'date' : undefined}
            onKeyDown={event => handleNavigation(event, date)} onClick={() => choose(key)}>{day}</button>;
        })}
      </div>
      <footer className="registration-calendar-footer">
        <GlassButton type="button" className="secondary" onClick={() => choose('')}>清除</GlassButton>
        <GlassButton type="button" className="secondary" disabled={!isAllowed(today)} onClick={() => choose(today)}>今天</GlassButton>
      </footer>
    </dialog>
  </div>;
}
