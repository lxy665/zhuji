import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router';
import { GlassButton, LiquidGlass } from './LiquidGlass';
import { dashboardDestinations, type SearchDestination } from './DashboardSearch';

export type MenuEntry = { path: string; label: string; lines: string };

export function GlassNav({ entries }: { entries: MenuEntry[] }) {
  const { pathname } = useLocation();
  const nav = useRef<HTMLElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const previous = useRef<HTMLElement>(null);
  const animation = useRef<Animation>(null);

  useLayoutEffect(() => {
    const menu = nav.current;
    const pill = bubble.current;
    const target = menu?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!menu || !pill || !target) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const move = (animate: boolean) => {
      const origin = menu.getBoundingClientRect();
      const to = target.getBoundingClientRect();
      const from = pill.getBoundingClientRect();
      animation.current?.cancel();
      const x = to.left - origin.left + menu.scrollLeft, y = to.top - origin.top + menu.scrollTop;
      const fx = from.left - origin.left + menu.scrollLeft, fy = from.top - origin.top + menu.scrollTop;
      pill.style.width = to.width + 'px';
      pill.style.height = to.height + 'px';
      pill.style.transform = 'translate(' + x + 'px,' + y + 'px)';
      pill.style.opacity = '1';
      if (!animate || !previous.current || previous.current === target || reduced.matches || !pill.animate) return;
      const dx = x - fx, dy = y - fy;
      const horizontal = Math.abs(dx) > Math.abs(dy);
      const stretch = Math.min(1.29, 1 + Math.hypot(dx, dy) / 330);
      animation.current = pill.animate([
        { transform: 'translate(' + fx + 'px,' + fy + 'px)', width: from.width + 'px', height: from.height + 'px', offset: 0 },
        { transform: 'translate(' + (fx + dx * .64) + 'px,' + (fy + dy * .64) + 'px) scale(' + (horizontal ? stretch : .91) + ',' + (horizontal ? .91 : stretch) + ')', offset: .46 },
        { transform: 'translate(' + (x + dx * .055) + 'px,' + (y + dy * .055) + 'px) scale(' + (horizontal ? .95 : 1.04) + ',' + (horizontal ? 1.04 : .95) + ')', offset: .8 },
        { transform: pill.style.transform, offset: 1 },
      ], { duration: 445, easing: 'ease-out' });
    };
    move(true);
    previous.current = target;
    let initial = true;
    const resize = new ResizeObserver(() => { if (initial) { initial = false; return; } move(false); });
    resize.observe(menu);
    menu.querySelectorAll('a').forEach(link => resize.observe(link));
    return () => resize.disconnect();
  }, [pathname]);

  return <nav className="glass-nav" aria-label="主导航" ref={nav}>
    <LiquidGlass as="span" shape="pill" className="glass-nav-indicator" ref={bubble} aria-hidden="true" tint="#AAC8EF" opacity={.51} edgeWidth={10} />
    {entries.map(({ path, label, lines }) => <NavLink key={path} to={path} end={path === '/'}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round"><path d={lines} /></svg>
      {label}
    </NavLink>)}
  </nav>;
}

export function CommandPalette({ entries }: { entries: MenuEntry[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const restoreFocus = useRef(true);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const needle = query.normalize('NFKC').trim().toLocaleLowerCase();
  const terms = needle.split(/\s+/).filter(Boolean);
  const matches: SearchDestination[] = terms.length
    ? [...entries, ...dashboardDestinations].filter((entry: SearchDestination) => {
      const text = [entry.label, entry.scope, entry.keywords].filter(Boolean).join(' ').normalize('NFKC').toLocaleLowerCase();
      return terms.every(term => text.includes(term));
    }).sort((a, b) => Number(b.label.toLocaleLowerCase().startsWith(needle)) - Number(a.label.toLocaleLowerCase().startsWith(needle)))
    : entries;
  function show() {
    restoreFocus.current = true;
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery('');
    setActive(0);
    setOpen(true);
  }
  useEffect(() => {
    function shortcut(event: globalThis.KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      if (dialog.current?.open) dialog.current.close();
      else show();
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);
  useLayoutEffect(() => {
    if (open && !dialog.current?.open) {
      dialog.current?.showModal();
      field.current?.focus();
    }
  }, [open]);
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  function select(entry?: SearchDestination) {
    if (!entry) return;
    restoreFocus.current = !entry.target;
    dialog.current?.close();
    navigate(entry.path, entry.target ? { state: { searchTarget: entry.target } } : undefined);
  }
  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (!matches.length || event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setActive(index => (index + delta + matches.length) % matches.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      select(matches[active]);
    }
  }
  return <>
    <LiquidGlass as="button" shape="pill" className="secondary command-trigger" onClick={show} edgeWidth={9}><span>搜索菜单</span><kbd>⌘K / Ctrl+K</kbd></LiquidGlass>
    <LiquidGlass as="dialog" className="command-dialog" ref={dialog} radius={25} opacity={.76} edgeWidth={17} aria-label="命令面板" onClose={() => {
      setOpen(false);
      if (restoreFocus.current && trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
    }} onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div className="command-content">
        <div className="command-search-row">
          <LiquidGlass as="label" shape="pill" className="command-label" opacity={.55} edgeWidth={9}>
            <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>
            </svg>
            <input ref={field} role="combobox" aria-label="搜索菜单" aria-controls="glass-command-results"
              aria-expanded={open} aria-autocomplete="list"
              aria-activedescendant={matches.length ? 'glass-command-' + active : undefined}
              placeholder="搜索页面、图表或指标" value={query} onKeyDown={keys}
              onChange={event => { setQuery(event.target.value); setActive(0); }} />
          </LiquidGlass>
          <GlassButton type="button" aria-label="关闭搜索" className="secondary command-close" onClick={()=>dialog.current?.close()}>
            <kbd>Esc</kbd>
          </GlassButton>
        </div>
        <div id="glass-command-results" role="listbox" aria-label="搜索结果">
          {matches.map((entry, index) => {
            const term = terms.find(part => entry.label.toLocaleLowerCase().includes(part));
            const at = term ? entry.label.toLocaleLowerCase().indexOf(term) : -1;
            return <GlassButton type="button" key={entry.path + ':' + (entry.target ?? '')} id={'glass-command-' + index}
              role="option" aria-selected={index === active} onPointerMove={() => setActive(index)}
              onClick={() => select(entry)}>
              <span className="command-result-name">
                <span>{term && at >= 0 ? <>{entry.label.slice(0, at)}<mark>{entry.label.slice(at, at + term.length)}</mark>{entry.label.slice(at + term.length)}</> : entry.label}</span>
                {entry.scope ? <small>{entry.scope}</small> : null}
              </span>
              <span aria-hidden="true">↵</span>
            </GlassButton>;
          })}
          {!matches.length && <p role="status">没有匹配的结果，可以试试「留存」或「双重验证」。</p>}
        </div>
      </div>
    </LiquidGlass>
  </>;
}
