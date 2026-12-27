import {
  Children, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState,
  type KeyboardEvent, type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { GlassButton, LiquidGlass } from './LiquidGlass';

type Option = { value: string; label: string; disabled: boolean };
type Placement = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };

export function GlassSelect({ value, onValueChange, children, 'aria-label': label }: {
  value: string | number; onValueChange: (value: string) => void; children: ReactNode; 'aria-label'?: string;
}) {
  const options: Option[] = Children.toArray(children).flatMap(child => {
    if (!isValidElement<{ value?: string | number; children?: ReactNode; disabled?: boolean }>(child) || child.type !== 'option') return [];
    const content = Children.toArray(child.props.children).join('');
    return [{ value: String(child.props.value ?? content), label: content, disabled: !!child.props.disabled }];
  });
  const selected = options.findIndex(option => option.value === String(value));
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typeahead = useRef({ value: '', at: 0 });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [placement, setPlacement] = useState<Placement>();

  const first = options.findIndex(option => !option.disabled);
  function show(index = selected >= 0 ? selected : first) {
    if (first < 0) return;
    setActive(index);
    setOpen(true);
  }

  function choose(index: number) {
    const option = options[index];
    if (!option || option.disabled) return;
    setOpen(false);
    onValueChange(option.value);
    trigger.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    if (!open) return;
    const measure = (event?: Event) => {
      if (event?.target instanceof Node && popup.current?.contains(event.target)) return;
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const viewport = document.documentElement;
      if (rect.top >= viewport.clientHeight || rect.bottom <= 0) { setOpen(false); return; }
      const width = Math.min(viewport.clientWidth - 20, Math.max(rect.width, 170));
      const below = viewport.clientHeight - rect.bottom - 17;
      const above = rect.top - 17;
      const flip = below < 190 && above > below;
      const limit = Math.max(32, Math.min(290, flip ? above : below));
      setPlacement({
        left: Math.max(10, Math.min(rect.left, viewport.clientWidth - width - 10)),
        width, maxHeight: limit,
        ...(flip ? { bottom: viewport.clientHeight - rect.top + 7 } : { top: rect.bottom + 7 }),
      });
    };
    measure();
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || trigger.current?.contains(event.target) || popup.current?.contains(event.target)) return;
      setOpen(false);
    };
    const leave = (event: FocusEvent) => {
      if (event.target instanceof Node && !trigger.current?.contains(event.target) && !popup.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', leave);
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', leave);
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [open]);

  useEffect(() => {
    const scroller = list.current;
    const option = scroller?.querySelector<HTMLElement>('[data-active]');
    if (!open || !placement || !scroller || !option) return;
    const top = option.offsetTop;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (top + option.offsetHeight > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTop = top + option.offsetHeight - scroller.clientHeight;
    }
  }, [active, open, placement]);

  function keys(event: KeyboardEvent<HTMLButtonElement>) {
    if (['Escape', 'Tab'].includes(event.key) && open) {
      setOpen(false);
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const direction = event.key === 'ArrowUp' || event.key === 'End' ? -1 : 1;
      const hasBoundary = event.key === 'Home' || event.key === 'End';
      let index = hasBoundary ? (direction > 0 ? -1 : options.length) : active;
      if (!open && !hasBoundary) { show(); return; }
      for (let count = 0; count < options.length; count++) {
        index = (index + direction + options.length) % options.length;
        if (!options[index].disabled) { show(index); return; }
      }
    } else if ((event.key === 'Enter' || event.key === ' ') && open) {
      event.preventDefault();
      choose(active);
    } else if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      const now = performance.now();
      const query = (now - typeahead.current.at > 650 ? '' : typeahead.current.value) + event.key.toLocaleLowerCase();
      typeahead.current = { at: now, value: query };
      const index = options.findIndex(option => !option.disabled && option.label.toLocaleLowerCase().startsWith(query));
      if (index >= 0) { event.preventDefault(); show(index); }
    }
  }

  return <span className="liquid-select">
    <GlassButton ref={trigger} type="button" className="secondary glass-select-trigger" role="combobox" aria-label={label} title={options[selected]?.label}
      aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined}
      aria-activedescendant={open && active >= 0 ? id + '-' + active : undefined} disabled={first < 0}
      onClick={() => {
        trigger.current?.focus({ preventScroll: true });
        if (open) setOpen(false); else show();
      }} onKeyDown={keys}>
      <span className="glass-select-value">{options[selected]?.label ?? '请选择'}</span>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
        <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </GlassButton>
    {open && placement ? createPortal(<LiquidGlass ref={popup} className="glass-select-menu" role="listbox" id={id}
      aria-label={label ?? '选择选项'} data-glass-select-popup="" radius={16} tint="#EAF3FF" opacity={.98} edgeWidth={10}
      style={{ left: placement.left, width: placement.width, top: placement.top, bottom: placement.bottom }}>
      <div ref={list} className="glass-select-scroll" style={{ maxHeight: placement.maxHeight }}>
      {options.map((option, index) => <GlassButton type="button" role="option" className="glass-select-option" tabIndex={-1} disabled={option.disabled}
        tint="#F2F7FE" opacity={.34} edgeWidth={6} strength={.4} shadow={0}
        key={option.value + ':' + index} id={id + '-' + index} aria-selected={index === selected}
        data-active={index === active ? '' : undefined} onPointerDown={event => event.preventDefault()}
        onClick={() => choose(index)}>{option.label}</GlassButton>)}
      </div>
    </LiquidGlass>, trigger.current?.closest('dialog') ?? document.body) : null}
  </span>;
}
