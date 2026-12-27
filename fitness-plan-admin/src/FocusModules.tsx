import { createContext, useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useLocation } from 'react-router';
import { LiquidGlass } from './LiquidGlass';

const Focus = createContext<{ active: string; departing: string; select: (name: string) => void } | null>(null);
type Module = { id: string; label: string; preview?: string; value?: string };

function thumbnail(card: HTMLElement) {
  const source = card.querySelector('canvas');
  if (!source?.width || !source.height) return;
  const copy = document.createElement('canvas');
  copy.width = 96;
  copy.height = 45;
  copy.getContext('2d')?.drawImage(source, 0, 0, 96, 45);
  return copy.toDataURL('image/png');
}

export function FocusModules({ children, heading, centeredStrip = false }: {
  children: ReactNode; heading?: ReactNode; centeredStrip?: boolean;
}) {
  const region = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState('');
  const [departing, setDeparting] = useState('');
  const strip = useRef<HTMLElement>(null);
  const headingArea = useRef<HTMLDivElement>(null);
  const animations = useRef<Animation[]>([]);
  const transitionTimer = useRef<number>(undefined);
  const lockedHeight = useRef(0);
  const closing = useRef(false);
  const [modules, setModules] = useState<Module[]>([]);
  const originalScroll = useRef(0);
  const location = useLocation();
  useEffect(() => {
    if ((location.state as { searchTarget?: string } | null)?.searchTarget) {
      setActive('');
      setDeparting('');
    }
  }, [location.key, location.state]);

  const hasFocus = Boolean(active);
  useLayoutEffect(() => {
    const root = region.current;
    if (!hasFocus || !root) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const toolbar = root.closest('.workspace')?.querySelector('.account-bar');
    function position() {
      if (!root) return;
      const bounds = root.getBoundingClientRect();
      const toolbarBounds = toolbar?.getBoundingClientRect();
      const focusLeft = Math.max(12, bounds.left);
      const focusWidth = Math.min(bounds.width, document.documentElement.clientWidth - bounds.left - 12);
      root.style.setProperty('--focus-left', focusLeft + 'px');
      root.style.setProperty('--focus-width', focusWidth + 'px');
      root.style.setProperty('--focus-strip-left', (toolbarBounds?.left ?? focusLeft) + 'px');
      root.style.setProperty('--focus-strip-width', (toolbarBounds?.width || focusWidth) + 'px');
      root.style.setProperty('--focus-top', Math.max(16, (toolbarBounds?.bottom ?? 0) + 12) + 'px');
      root.style.setProperty('--focus-strip-height', (strip.current?.offsetHeight ?? 0) + 'px');
      root.style.setProperty('--focus-heading-height', (headingArea.current?.offsetHeight ?? 0) + 'px');
      root.style.setProperty('--focus-spacer', lockedHeight.current + 'px');
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(root);
    if (headingArea.current) observer.observe(headingArea.current);
    if (strip.current) observer.observe(strip.current);
    if (toolbar) observer.observe(toolbar);
    window.addEventListener('resize', position);
    return () => {
      document.body.style.overflow = previousOverflow;
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.clearTimeout(transitionTimer.current);
      animations.current.forEach(animation => animation.cancel());
      animations.current = [];
      closing.current = false;
    };
  }, [hasFocus]);

  useLayoutEffect(() => {
    const bar = strip.current;
    const button = bar?.querySelector<HTMLElement>('.module-thumb[aria-pressed=true]');
    const indicator = bar?.querySelector<HTMLElement>('.module-strip-indicator');
    if (!bar || !button || !indicator) return;
    function place() {
      if (!button || !indicator) return;
      indicator.style.width = button.offsetWidth + 'px';
      indicator.style.transform = 'translateX(' + button.offsetLeft + 'px)';
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [active, modules.length]);

  useLayoutEffect(() => {
    const tables = region.current?.querySelectorAll<HTMLDetailsElement>('[data-module-active] details.chart-details');
    const closed = Array.from(tables ?? []).filter(details => !details.open);
    closed.forEach(details => { details.open = true; });
    return () => { closed.forEach(details => { details.open = false; }); };
  }, [active]);

  function select(id: string) {
    if (id === active || closing.current) return;
    const root = region.current;
    if (!root) return;
    const cards = Array.from(root.querySelectorAll<HTMLElement>('[data-module-id]'));
    const source = cards.find(card => card.dataset.moduleId === id)?.getBoundingClientRect();
    const outgoing = cards.find(card => card.dataset.moduleId === active);
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.clearTimeout(transitionTimer.current);
    animations.current.forEach(animation => animation.cancel());
    animations.current = [];
    if (!id) {
      const close = () => {
        flushSync(() => { setActive(''); setDeparting(''); });
        window.scrollTo({ top: originalScroll.current, behavior: 'instant' });
        outgoing?.querySelector<HTMLButtonElement>('.module-toggle')?.focus({ preventScroll: true });
      };
      if (!outgoing || reduce) { close(); return; }
      closing.current = true;
      const finish = outgoing.animate([
        { transform: 'scale(1)', opacity: 1 },
        { transform: 'scale(.24)', opacity: 0 },
      ], { duration: 230, easing: 'cubic-bezier(.5,.04,.75,.3)', fill: 'forwards' });
      animations.current.push(finish);
      const complete = () => {
        if (!closing.current) return;
        window.clearTimeout(transitionTimer.current);
        close();
      };
      transitionTimer.current = window.setTimeout(complete, 260);
      void finish.finished.then(complete, () => {});
      return;
    }
    const previous = new Map(modules.map(module => [module.id, module]));
    const choices = cards.map(card => {
      const name = card.dataset.moduleId!;
      const value = card.querySelector('.rolling-value')?.getAttribute('aria-label') ?? undefined;
      return {
        id: name, label: card.dataset.moduleLabel!,
        preview: card.getClientRects().length ? thumbnail(card) : previous.get(name)?.preview,
        value: value ?? previous.get(name)?.value,
      };
    });
    if (!active) {
      lockedHeight.current = root.getBoundingClientRect().height;
      originalScroll.current = window.scrollY;
    }
    const index = choices.findIndex(module => module.id === id);
    const distance = index - choices.findIndex(module => module.id === active);
    const switchCards = !!outgoing && !reduce;
    flushSync(() => { setModules(choices); setDeparting(switchCards ? active : ''); setActive(id); });
    const card = root.querySelector<HTMLElement>('[data-module-active]');
    if (!card) return;
    const bounds = card.getBoundingClientRect();
    const easing = 'cubic-bezier(.2,.72,.2,1)';
    if (switchCards && distance) {
      const itemWidth = strip.current?.querySelector<HTMLElement>('.module-thumb')?.offsetWidth ?? 110;
      const offset = Math.sign(distance) * Math.min(bounds.width * .78, (itemWidth + 8) * Math.abs(distance));
      const duration = Math.min(430, 240 + 28 * Math.abs(distance));
      const exit = outgoing.animate([
        { transform: 'translateX(0)', opacity: 1 },
        { transform: 'translateX(' + (-offset) + 'px)', opacity: 0 },
      ], { duration, easing, fill: 'forwards' });
      animations.current.push(exit, card.animate([
        { transform: 'translateX(' + offset + 'px)', opacity: 0 },
        { transform: 'translateX(0)', opacity: 1 },
      ], { duration, easing }));
      const finish = () => {
        window.clearTimeout(transitionTimer.current);
        setDeparting('');
        exit.cancel();
      };
      transitionTimer.current = window.setTimeout(finish, duration + 30);
      void exit.finished.then(finish, () => {});
    } else if (!reduce && source && source.width && bounds.width && bounds.height) {
      const transform = 'translate(' + (source.left - bounds.left) + 'px,' + (source.top - bounds.top) + 'px) scale('
        + source.width / bounds.width + ',' + source.height / bounds.height + ')';
      animations.current.push(card.animate([
        { transform, transformOrigin: 'top left' },
        { transform: 'none', transformOrigin: 'top left' },
      ], { duration: 340, easing }));
    }
    if (!active) card.querySelector<HTMLButtonElement>('.module-toggle')?.focus({ preventScroll: true });
  }

  const collapse = useEffectEvent(() => select(''));
  useEffect(() => {
    if (!active) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open], .drawer-mask')) collapse();
    };
    const outside = (event: globalThis.MouseEvent) => {
      const target = event.target;
      if (event.defaultPrevented || !(target instanceof Element) || window.getSelection()?.toString()) return;
      const workspace = region.current?.closest('.workspace');
      if (!workspace?.contains(target) || document.querySelector('dialog[open], .drawer-mask')) return;
      if (target.closest('[data-module-active], [data-module-departing], .module-strip, .module-heading, button, a, input, select, textarea, label, summary, [contenteditable], [role=button]')) return;
      collapse();
    };
    document.addEventListener('keydown', escape);
    document.addEventListener('click', outside);
    return () => {
      document.removeEventListener('keydown', escape);
      document.removeEventListener('click', outside);
    };
  }, [active]);
  useEffect(() => {
    if (active && !region.current?.querySelector('[data-module-active]')) setActive('');
  });

  return <Focus.Provider value={{ active, departing, select }}>
    <div ref={region} className="focus-modules" data-focus-on={active ? '' : undefined}>
      {heading ? <div className="module-heading" ref={headingArea}>{heading}</div> : null}
      {children}
      {active && <LiquidGlass as="nav" ref={strip} className={centeredStrip ? "module-strip module-strip--centered" : "module-strip"} opacity={.43} radius={26} edgeWidth={16} strength={1.1} aria-label="切换数据卡片">
        <div className="module-strip-scroll" style={{ '--module-count': modules.length } as CSSProperties}>
        <LiquidGlass className="module-strip-indicator" shape="pill" opacity={.62} edgeWidth={9} tint="#BCD9FD" aria-hidden="true" />
        {modules.map(module => <LiquidGlass as="button" shape="pill" opacity={.40} edgeWidth={8} key={module.id} type="button"
          className="secondary module-thumb" aria-pressed={module.id === active} title={module.label}
          onClick={() => select(module.id)}>
          {module.preview ? <img className="module-thumb-preview" alt="" src={module.preview} /> :
            module.value ? <strong className="module-thumb-value" aria-hidden="true">{module.value}</strong> :
            <span className="module-thumb-icon" aria-hidden="true"><i/><i/><i/></span>}
          <span className="module-thumb-label">{module.label}</span>
        </LiquidGlass>)}
        </div>
      </LiquidGlass>}
    </div>
  </Focus.Provider>;
}

export function useModule(label: string, expandable: boolean) {
  const scope = useContext(Focus);
  const focus = expandable ? scope : null;
  const id = 'glass-module-' + useId().replace(/[^a-z0-9-]/gi, '');
  const active = focus?.active === id;
  function handleCard(event: MouseEvent<HTMLElement>) {
    if (active || !(event.target instanceof Element) || !event.currentTarget.contains(event.target) ||
      event.target.closest('button,a,input,select,textarea,summary,canvas,dialog,[role="button"]')) return;
    if (window.getSelection()?.toString()) return;
    focus?.select(id);
  }
  return {
    attrs: focus ? {
      'data-module-id': id,
      'data-module-label': label,
      'data-module-active': active ? '' : undefined,
      'data-module-departing': focus.departing === id ? '' : undefined,
      inert: focus.departing === id || undefined,
      onClick: handleCard,
    } : {},
    toggle: focus ? <LiquidGlass as="button" shape="pill" opacity={.42} edgeWidth={8} type="button" className="secondary module-toggle"
      aria-label={(active ? '收起 ' : '展开 ') + label} title={active ? '收起' : '展开'}
      aria-expanded={active} onClick={() => focus.select(active ? '' : id)}>
      {active ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 9h5V4M9 9 4 4m16 11h-5v5m0-5 5 5" />
      </svg> : '展开'}
    </LiquidGlass> : null,
  };
}
