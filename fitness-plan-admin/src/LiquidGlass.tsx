import {
  createContext, createElement, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ComponentPropsWithRef, type CSSProperties, type ElementType, type ReactNode,
} from 'react';
import { canRefractBackdrop, displacementMap } from './liquid-optics';

type Shape = 'rounded' | 'pill' | 'circle';
export type GlassOptions = {
  shape?: Shape;
  opacity?: number;
  strength?: number;
  refractionIndex?: number;
  curvature?: number;
  edgeWidth?: number;
  highlight?: number;
  shadow?: number;
  blur?: number;
  radius?: number;
  tint?: string;
};
type GlassProps<T extends ElementType> = GlassOptions & { as?: T }
  & Omit<ComponentPropsWithRef<T>, keyof GlassOptions | 'as'>;

const defaults = { enabled: true, strength: 24, blur: .35 };
const storageKey = 'zhuji-web-glass';
type Preferences = typeof defaults;
const Appearance = createContext({ values: defaults, update: (_values: Partial<Preferences>) => {} });
const bounded = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const visibilityListeners = new WeakMap<Element, (visible: boolean) => void>();
let visibilityObserver: IntersectionObserver | undefined;

function watchNearViewport(element: Element, notify: (visible: boolean) => void) {
  if (typeof IntersectionObserver === 'undefined') {
    notify(true);
    return;
  }
  visibilityObserver ??= new IntersectionObserver(entries => {
    for (const entry of entries) visibilityListeners.get(entry.target)?.(entry.isIntersecting);
  }, { rootMargin: '160px' });
  visibilityListeners.set(element, notify);
  visibilityObserver.observe(element);
  return () => {
    visibilityObserver?.unobserve(element);
    visibilityListeners.delete(element);
  };
}

export function LiquidAppearance({ children }: { children: ReactNode }) {
  const [values, setValues] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      return {
        enabled: typeof saved?.enabled === 'boolean' ? saved.enabled : defaults.enabled,
        strength: Number.isFinite(saved?.strength) ? bounded(saved.strength, 0, 48) : defaults.strength,
        blur: Number.isFinite(saved?.blur) ? bounded(saved.blur, 0, 8) : defaults.blur,
      };
    } catch { return defaults; }
  });
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(values)); } catch { /* Preferences are optional. */ }
  }, [values]);

  return <Appearance.Provider value={{ values, update: patch => setValues(old => ({ ...old, ...patch })) }}>
    {children}
  </Appearance.Provider>;
}

export function LiquidGlass<T extends ElementType = 'div'>({
  as, shape = 'rounded', opacity = .24, strength = 1, refractionIndex = 1.46, curvature = 2.6,
  edgeWidth = 14, highlight = .92, shadow = .85, blur, radius = 22, tint = 'white',
  className, style, children, ...attributes
}: GlassProps<T>) {
  const { values } = useContext(Appearance);
  const surface = useRef<HTMLSpanElement>(null);
  const id = 'liquid-' + useId().replace(/[^a-z0-9-]/gi, '');
  const supported = useMemo(canRefractBackdrop, []);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [nearViewport, setNearViewport] = useState(false);
  const canDisplace = supported && values.enabled && nearViewport;
  useLayoutEffect(() => {
    const layer = surface.current;
    if (!supported || !values.enabled || !layer) return;
    return watchNearViewport(layer, setNearViewport);
  }, [supported, values.enabled]);
  useLayoutEffect(() => {
    const layer = surface.current;
    if (!canDisplace || !layer || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const width = Math.round(entry.contentRect.width);
      const height = Math.round(entry.contentRect.height);
      setSize(previous => width === previous.width && height === previous.height ? previous : { width, height });
    });
    observer.observe(layer);
    return () => observer.disconnect();
  }, [canDisplace]);

  const { width, height } = size;
  const corner = shape === 'rounded' ? radius : Math.min(width, height) / 2;
  const map = useMemo(() => canDisplace && width > 1 && height > 1
    ? displacementMap(width, height, bounded(corner, 0, Math.min(width, height) / 2),
      bounded(refractionIndex, 1, 2.5), bounded(curvature, .1, 8), bounded(edgeWidth, 1, 64))
    : '', [canDisplace, width, height, corner, refractionIndex, curvature, edgeWidth]);
  const displacement = Math.min(48, bounded(strength, 0, 2) * values.strength);
  const soft = blur ?? values.blur;
  const variables = {
    ...style,
    '--liquid-radius': shape === 'rounded' ? radius + 'px' : shape === 'circle' ? '50%' : '999px',
    '--liquid-tint': tint, '--liquid-opacity': opacity,
    '--liquid-highlight': highlight, '--liquid-shadow': shadow,
    '--liquid-blur': soft + 'px',
    '--liquid-filter': map && displacement ? 'url("#' + id + '")' + (soft ? ' blur(' + soft + 'px)' : '') : undefined,
  } as CSSProperties;

  return createElement(as ?? 'div', {
    ...attributes, className: ['liquid-glass', className].filter(Boolean).join(' '), style: variables,
  }, <span ref={surface} className="liquid-glass__surface" aria-hidden="true">
    {map ? <svg width="0" height="0" className="liquid-glass__definition" focusable="false"><defs>
      <filter id={id} x="0%" y="0%" width="100%" height="100%" primitiveUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
        <feImage href={map} width={width} height={height} preserveAspectRatio="none" result="offsets" />
        <feDisplacementMap in="SourceGraphic" in2="offsets" xChannelSelector="R" yChannelSelector="G" scale={displacement}/>
      </filter>
    </defs></svg> : null}
  </span>, children);
}

export function GlassButton({
  tone = 'default', tint, opacity, shape = 'pill', edgeWidth = 8, strength = .72, shadow = .45, ...props
}: Omit<GlassProps<'button'>, 'as'> & { tone?: 'default' | 'danger' | 'confirm-danger' }) {
  const color = tone === 'confirm-danger' ? '#A52139' : tone === 'danger' ? '#F3BAC4' : '#DCEDFF';
  const alpha = tone === 'confirm-danger' ? .9 : tone === 'danger' ? .54 : .48;
  return <LiquidGlass as="button" shape={shape} tint={tint ?? color} opacity={opacity ?? alpha}
    edgeWidth={edgeWidth} strength={strength} shadow={shadow} {...props} />;
}

export function LiquidAppearanceControls() {
  const { values, update } = useContext(Appearance);
  return <section className="liquid-settings">
    <LiquidGlass as="label" shape="pill" className="liquid-switch" opacity={.34} strength={.7} edgeWidth={8}>
      <input type="checkbox" role="switch" aria-label="启用玻璃折射" checked={values.enabled}
        onChange={event => update({ enabled: event.target.checked })} />
      <span>玻璃折射</span>
    </LiquidGlass>
    <label className="liquid-slider">
      <span>折射强度</span><output>{values.strength}</output>
      <LiquidGlass as="span" shape="pill" className="liquid-slider__track" opacity={.18} edgeWidth={8}>
        <input type="range" aria-label="折射强度" min={0} max={48} value={values.strength}
          disabled={!values.enabled} onChange={event => update({ strength: event.target.valueAsNumber })} />
      </LiquidGlass>
    </label>
    <label className="liquid-slider">
      <span>背景模糊</span><output>{values.blur.toFixed(2)} px</output>
      <LiquidGlass as="span" shape="pill" className="liquid-slider__track" opacity={.18} edgeWidth={8}>
        <input type="range" aria-label="背景模糊" min={0} max={8} step={.05} value={values.blur}
          onChange={event => update({ blur: event.target.valueAsNumber })} />
      </LiquidGlass>
    </label>
    <GlassButton type="button" className="secondary liquid-settings-reset" data-search-key="恢复默认值"
      disabled={values.enabled === defaults.enabled && values.strength === defaults.strength && values.blur === defaults.blur}
      onClick={() => update(defaults)}>恢复默认值</GlassButton>
  </section>;
}
