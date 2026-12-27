import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { displacementMap, supportsBackdropRefraction } from './liquidOptics';

export type Optics = { radius: number; strength: number; index: number; curvature: number; edgeWidth: number; blur: number };

export function WebBackdropRefraction({ radius, strength, index, curvature, edgeWidth, blur }: Optics) {
  const layer = useRef<HTMLDivElement>(null);
  const id = 'fitplan-lens-' + useId().replace(/[^a-z0-9-]/gi, '');
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [visible, setVisible] = useState(false);
  const supported = useMemo(supportsBackdropRefraction, []);
  useEffect(() => {
    if (!supported || !layer.current) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: '48px' });
    observer.observe(layer.current);
    return () => observer.disconnect();
  }, [supported]);
  useEffect(() => {
    if (!supported || !visible || !layer.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      const height = Math.round(entry.contentRect.height);
      setBox(previous => width === previous.width && height === previous.height ? previous : { width, height });
    });
    observer.observe(layer.current);
    return () => observer.disconnect();
  }, [supported, visible]);

  const { width, height } = box;
  const map = useMemo(() => supported && visible && width > 1 && height > 1
    ? displacementMap(width, height, Math.max(0, Math.min(radius, width / 2, height / 2)), index, curvature, edgeWidth) : '',
  [supported, visible, width, height, radius, index, curvature, edgeWidth]);
  const useMap = map && strength > 0;
  const filter = [useMap && 'url("#' + id + '")', blur > 0 && 'blur(' + blur + 'px)'].filter(Boolean).join(' ');

  return <div ref={layer} aria-hidden="true" style={{ position: 'absolute', inset: 0, borderRadius: 'inherit',
    pointerEvents: 'none', backdropFilter: filter || undefined, WebkitBackdropFilter: filter || undefined }}>
    {useMap ? <svg width="0" height="0" focusable="false" style={{ position: 'absolute' }}><defs>
      <filter id={id} x="0%" y="0%" width="100%" height="100%" primitiveUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
        <feImage href={map} width={width} height={height} preserveAspectRatio="none" result="displacement" />
        <feDisplacementMap in="SourceGraphic" in2="displacement" xChannelSelector="R" yChannelSelector="G" scale={strength} />
      </filter>
    </defs></svg> : null}
  </div>;
}
