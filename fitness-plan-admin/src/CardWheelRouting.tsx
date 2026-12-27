import { useEffect } from 'react';

function scrollable(element: Element) {
  return element.scrollHeight > element.clientHeight + 1 && /^(auto|scroll)$/.test(getComputedStyle(element).overflowY);
}

function canScroll(element: Element, distance: number) {
  const position = element.scrollTop;
  return distance < 0 ? position > 0 : position + element.clientHeight < element.scrollHeight - 1;
}

export function CardWheelRouting() {
  useEffect(() => {
    let chosen: HTMLElement | null = null;
    function select(event: PointerEvent) {
      if (event.button !== 0 || event.pointerType !== 'mouse' || !(event.target instanceof Element)) return;
      if (event.target.closest('[data-glass-select-popup], dialog[open]')) return;
      chosen = event.target.closest<HTMLElement>('.content .product-card');
    }
    function wheel(event: WheelEvent) {
      if (event.defaultPrevented || event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)
        || !event.deltaY || !(event.target instanceof Element)
        || event.target.closest('[data-glass-select-popup], dialog[open], textarea')) return;
      const hovered = event.target.closest<HTMLElement>('.content .product-card');
      const expanded = document.querySelector<HTMLElement>('.content [data-module-active]');
      const card = expanded ?? hovered;
      if (!card) return;
      const page = card.closest<HTMLElement>('.drawer') ?? document.scrollingElement;
      if (!page) return;
      let target = page;
      if (chosen === card || expanded) {
        let inner: Element | null = card.contains(event.target) ? event.target : null;
        while (inner && inner !== card) {
          if (scrollable(inner) && canScroll(inner, event.deltaY)) break;
          inner = inner.parentElement;
        }
        const body = card.querySelector(':scope > .product-card__body');
        if (inner && inner !== card) target = inner;
        else if (body && (expanded || (scrollable(body) && canScroll(body, event.deltaY)))) target = body;
        else if (expanded) target = card;
      }
      if (!event.cancelable) return;
      const distance = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? event.deltaY * target.clientHeight : event.deltaY;
      event.preventDefault();
      target.scrollBy({ top: distance, behavior: 'instant' });
    }
    document.addEventListener('pointerdown', select, true);
    document.addEventListener('wheel', wheel, { capture: true, passive: false });
    return () => {
      document.removeEventListener('pointerdown', select, true);
      document.removeEventListener('wheel', wheel, true);
    };
  }, []);
  return null;
}
