import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export function CardTitle({ children, help, label, id }: { children: ReactNode; help: string; label: string; id?: string }) {
  return <div className="card-title-with-help">
    <h2 id={id}>{children}</h2>
    <CardHelp label={label} text={help} />
  </div>;
}

export function CardHelp({ label, text }: { label: string; text: string }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const hideTimer = useRef<number>(undefined);
  const [host, setHost] = useState<HTMLElement>();

  function stay() {
    window.clearTimeout(hideTimer.current);
  }

  function show() {
    stay();
    setHost(trigger.current?.closest<HTMLElement>('dialog') ?? document.body);
  }

  function leave() {
    stay();
    hideTimer.current = window.setTimeout(() => setHost(undefined), 160);
  }

  useEffect(() => () => window.clearTimeout(hideTimer.current), []);

  useLayoutEffect(() => {
    if (!host || !trigger.current || !bubble.current) return;
    const rect = trigger.current.getBoundingClientRect();
    const element = bubble.current;
    const center = rect.left + rect.width / 2;
    const left = Math.max(12, Math.min(center - element.offsetWidth / 2,
      document.documentElement.clientWidth - element.offsetWidth - 12));
    const roomBelow = document.documentElement.clientHeight - rect.bottom;
    const above = roomBelow < element.offsetHeight + 20 && rect.top > roomBelow;
    const top = above ? rect.top - element.offsetHeight - 8 : rect.bottom + 8;
    element.style.left = left + 'px';
    element.style.top = Math.max(8, top) + 'px';
    element.style.setProperty('--card-help-arrow',
      Math.min(element.offsetWidth - 12, Math.max(12, center - left)) + 'px');
    element.dataset.side = above ? 'above' : 'below';

    const dismiss = () => {
      window.clearTimeout(hideTimer.current);
      setHost(undefined);
    };
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, [host, text]);

  return <>
    <button type="button" className="card-help-button no-print" ref={trigger}
      aria-label={label + '的说明'} aria-describedby={host ? id : undefined}
      onPointerEnter={event => { if (event.pointerType !== 'touch') show(); }} onPointerLeave={leave}
      onFocus={event => { if (event.currentTarget.matches(':focus-visible')) show(); }} onBlur={leave} onClick={event => { event.stopPropagation(); show(); }}
      onKeyDown={event => {
        if (event.key === 'Escape' && host) {
          event.stopPropagation();
          event.preventDefault();
          stay();
          setHost(undefined);
        }
      }}>
      <span aria-hidden="true">?</span>
    </button>
    {host ? createPortal(
      <span className="card-help-bubble no-print" id={id} role="tooltip" ref={bubble}
        onPointerEnter={stay} onPointerLeave={leave} onClick={event => event.stopPropagation()}>{text}</span>, host) : null}
  </>;
}
