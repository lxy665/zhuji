import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { GlassButton, LiquidGlass } from './LiquidGlass';

const presets = [7, 30, 90] as const;

export function GlassRange({ range, start, end, onPreset, onCustom }: {
  range: number; start: string; end: string; onPreset: (days: number) => void;
  onCustom: (start: string, end: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const [draftStart, setDraftStart] = useState(start);
  const [draftEnd, setDraftEnd] = useState(end);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  function close(returnFocus: boolean) {
    setOpen(false);
    setCustom(false);
    if (returnFocus) trigger.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !box.current?.contains(event.target)) close(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  useLayoutEffect(() => {
    const anchor = box.current;
    const panel = list.current;
    if (!open || !anchor || !panel) return;
    const align = () => {
      const left = anchor.getBoundingClientRect().left;
      const viewportWidth = document.documentElement.clientWidth;
      panel.style.setProperty('--range-viewport-width', viewportWidth + 'px');
      const rightLimit = viewportWidth - 12 - panel.offsetWidth;
      const safeLeft = Math.max(12, Math.min(left, rightLimit));
      panel.style.setProperty('--range-offset', safeLeft - left + 'px');
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(anchor);
    observer.observe(panel);
    window.addEventListener('resize', align);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', align);
    };
  }, [open, custom]);
  function toggle() {
    if (open) { close(true); return; }
    setDraftStart(start);
    setDraftEnd(end);
    setOpen(true);
  }
  const optionStyle = (index: number) => ({
    '--i': index, '--shift': (1 - index) * 13 + 'px',
  } as CSSProperties);
  const title = range ? '近 ' + range + ' 天' : start.slice(5) + ' 至 ' + end.slice(5);
  return <div className="glass-range" data-open={open ? '' : undefined} ref={box}
    onKeyDown={event => { if (event.key === 'Escape' && open) { event.stopPropagation(); close(true); } }}>
    <svg className="glass-filter-def" aria-hidden="true"><defs>
      <filter id="glass-range-metaball" x="-25%" y="-70%" width="150%" height="240%">
        <feGaussianBlur in="SourceGraphic" stdDeviation="8" result="soft"/>
        <feColorMatrix in="soft" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 19 -8" />
      </filter>
    </defs></svg>
    <LiquidGlass as="button" shape="pill" edgeWidth={10} opacity={.31} ref={trigger} type="button" className="secondary range-trigger" aria-label={'时间范围：' + title}
      aria-expanded={open} aria-controls="glass-range-options" onClick={toggle}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' && open) {
          event.preventDefault();
          list.current?.querySelector('button')?.focus();
        }
      }}>
      <span className="range-caption">时间范围</span><strong>{title}</strong><span className="range-chevron" aria-hidden="true" />
    </LiquidGlass>
    <LiquidGlass ref={list} radius={21} opacity={.70} edgeWidth={12} id="glass-range-options" className="range-options" data-custom={custom ? '' : undefined} inert={!open} aria-hidden={!open}>
      <div className="range-metaball" aria-hidden="true">
        {presets.map((days, index) => <i key={days} style={optionStyle(index)} />)}
      </div>
      <div className="range-presets" role="group" aria-label="预设时间范围">
        {presets.map((days, index) => <LiquidGlass as="button" shape="pill" edgeWidth={8} opacity={.38} key={days} className="secondary range-choice"
          type="button" aria-pressed={range === days} style={optionStyle(index)}
          onClick={() => { onPreset(days); close(true); }}>近 {days} 天</LiquidGlass>)}
      </div>
      {open && <div className="range-custom">
        <GlassButton type="button" className="link-button" onClick={() => setCustom(value => !value)}
          aria-expanded={custom}>自定义日期</GlassButton>
        {custom && <form onSubmit={event => {
          event.preventDefault();
          if (draftStart > draftEnd) return;
          onCustom(draftStart, draftEnd);
          close(true);
        }}>
          <label>起始<input type="date" value={draftStart} required max={draftEnd}
            onChange={event => setDraftStart(event.target.value)} /></label>
          <label>结束<input type="date" value={draftEnd} required min={draftStart}
            onChange={event => setDraftEnd(event.target.value)} /></label>
          <GlassButton type="submit">应用</GlassButton>
        </form>}
      </div>}
    </LiquidGlass>
  </div>;
}
