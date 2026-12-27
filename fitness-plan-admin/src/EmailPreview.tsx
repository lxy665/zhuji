import { useEffect, useId, useLayoutEffect, useRef, useState, type HTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import type { AdminSession } from './api';

const revealDelay = 550;
const leaveDelay = 180;

async function copyEmail(email: string, host: HTMLElement) {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(email);
      return;
    } catch {
      // The LAN address may be using a certificate the browser has not trusted yet.
    }
  }
  const input = document.createElement('textarea');
  const previous = document.activeElement;
  input.value = email;
  input.readOnly = true;
  input.style.cssText = 'position:fixed;inset:0 auto auto 0;opacity:0;pointer-events:none';
  host.append(input);
  try {
    input.select();
    if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
  } finally {
    input.remove();
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  }
}

export function EmailPreview({ session, userId, email, linkToUser = false, scope = 'directory' }: {
  session: AdminSession; userId: string; email: string; linkToUser?: boolean; scope?: 'directory' | 'operations';
}) {
  const descriptionId = useId();
  const trigger = useRef<HTMLElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number>(undefined);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const pending = useRef<{ timer: number; abort: AbortController } | null>(null);
  const [preview, setPreview] = useState<{ email: string | null; host: HTMLElement }>();

  function cancel() {
    if (!pending.current) return;
    window.clearTimeout(pending.current.timer);
    pending.current.abort.abort();
    pending.current = null;
  }

  function stay() {
    window.clearTimeout(closeTimer.current);
  }

  function close() {
    stay();
    cancel();
    setPreview(undefined);
    setCopyStatus('idle');
  }

  function leave(next: EventTarget | null) {
    if (next instanceof Node && (trigger.current?.contains(next) || bubble.current?.contains(next))) return;
    if (!preview) {
      cancel();
      return;
    }
    stay();
    closeTimer.current = window.setTimeout(close, leaveDelay);
  }

  function open() {
    stay();
    if (pending.current || preview) return;
    const abort = new AbortController();
    const timer = window.setTimeout(async () => {
      let value: string | null = null;
      try {
        const response = await session.get<{ email: string }>('/admin/directory/' + userId + '/email' + (scope === 'operations' ? '?scope=operations' : ''), abort.signal);
        value = response.email;
      } catch {
        // The preview can be tried again by moving the pointer away and back.
      }
      const element = trigger.current;
      if (abort.signal.aborted || !element) return;
      pending.current = null;
      setPreview({ email: value, host: element.closest('dialog') ?? document.body });
    }, revealDelay);
    pending.current = { timer, abort };
  }

  useEffect(() => () => {
    window.clearTimeout(closeTimer.current);
    cancel();
  }, []);

  useLayoutEffect(() => {
    if (!preview || !bubble.current || !trigger.current) return;
    const bounds = trigger.current.getBoundingClientRect();
    const element = bubble.current;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const center = bounds.left + bounds.width / 2;
    const left = Math.max(12, Math.min(center - width / 2, document.documentElement.clientWidth - width - 12));
    const above = bounds.top >= height + 18;
    element.style.left = left + 'px';
    element.style.top = (above ? bounds.top - height - 9 : bounds.bottom + 9) + 'px';
    element.style.setProperty('--email-pointer', Math.max(13, Math.min(width - 13, center - left)) + 'px');
    element.dataset.side = above ? 'above' : 'below';

    const dismiss = () => {
      window.clearTimeout(closeTimer.current);
      setPreview(undefined);
      setCopyStatus('idle');
    };
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, [preview]);

  const interaction: HTMLAttributes<HTMLElement> = {
    className: 'email-preview-trigger',
    'aria-describedby': preview ? descriptionId : undefined,
    onPointerOver: event => { if (event.pointerType !== 'touch') open(); },
    onPointerOut: event => leave(event.relatedTarget),
    onFocus: event => { if (event.currentTarget.matches(':focus-visible')) open(); },
    onBlur: event => leave(event.relatedTarget),
    onKeyDown: event => {
      if (event.key === 'Tab' && !event.shiftKey && copyButton.current) {
        event.preventDefault();
        copyButton.current.focus({ preventScroll: true });
      }
      if (event.key === 'Escape' && (preview || pending.current)) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    },
  };

  return <>
    {linkToUser
      ? <Link ref={element => { trigger.current = element; }} to={'/users/' + userId}
          aria-label={'查看用户详情，邮箱 ' + email} {...interaction}>{email}</Link>
      : <span ref={element => { trigger.current = element; }} tabIndex={0} {...interaction}>{email}</span>}
    {preview ? createPortal(
      <span className="email-preview-popover" ref={bubble} onPointerEnter={stay}
        onPointerLeave={event => leave(event.relatedTarget)} onFocus={stay} onBlur={event => leave(event.relatedTarget)}>
        <span id={descriptionId}>{preview.email ?? '暂时无法显示'}</span>
        {preview.email ? <button ref={copyButton} type="button" className="email-preview-copy"
          data-status={copyStatus}
          aria-label={copyStatus === 'copied' ? '邮箱已复制' : copyStatus === 'failed' ? '复制失败，重试' : '复制邮箱'}
          onKeyDown={event => {
            if (event.key === 'Escape' || (event.key === 'Tab' && event.shiftKey)) {
              event.preventDefault();
              event.stopPropagation();
              trigger.current?.focus({ preventScroll: true });
              if (event.key === 'Escape') close();
            }
          }}
          onClick={async event => {
            const button = event.currentTarget;
            const value = preview.email;
            if (!value) return;
            try {
              await copyEmail(value, preview.host);
              if (button.isConnected) setCopyStatus('copied');
            } catch {
              if (button.isConnected) setCopyStatus('failed');
            }
          }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {copyStatus === 'copied' ? <path d="m5 12 4 4L19 6" /> : copyStatus === 'failed'
              ? <path d="M12 5v9m0 4v1" />
              : <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>}
          </svg>
        </button> : null}
      </span>, preview.host) : null}
  </>;
}
