import { GlassButton, LiquidGlass } from './LiquidGlass';
import { cardMaterial } from './liquid-card';
import { CardTitle } from './CardHelp';
import { createContext, useContext, useEffect, useRef, useState } from 'react';

import { csv, download } from './useData';

import { useModule } from './FocusModules';
export const ReportExport = createContext<(() => Promise<unknown>) | null | undefined>(undefined);

type Value = number | null;
export type Series = { name: string; values: Value[]; color?: string };
const colors = ['#3879ef', '#27a886', '#a57be9', '#f1a652', '#d77898', '#8099ba'];

export function percent(value: number, total: number) {
  return total > 0 ? (100 * value / total).toFixed(0) + '%' : '—';
}
export const number = (value: number) => Intl.NumberFormat('zh-CN').format(value);

function RollingValue({ value }: { value: number | string }) {
  const formatted = typeof value === 'number' ? number(value) : value;
  const previous = useRef(formatted);
  const sequence = useRef(0);
  const [frames, setFrames] = useState({ from: formatted, to: formatted, index: 0 });
  useEffect(() => {
    if (formatted === previous.current) return;
    const from = previous.current;
    previous.current = formatted;
    const index = ++sequence.current;
    setFrames({ from, to: formatted, index });
    const settle = window.setTimeout(() => setFrames({ from: formatted, to: formatted, index }), 440);
    return () => window.clearTimeout(settle);
  }, [formatted]);
  const roll = /\d/.test(frames.from) && /\d/.test(frames.to) && frames.from !== frames.to;
  return <strong className="rolling-value" aria-label={formatted}>{roll ?
    <span aria-hidden="true" key={frames.index} className="rolling-track"><span>{frames.from}</span><span>{frames.to}</span></span> :
    formatted}</strong>;
}

const signed = new Intl.NumberFormat('zh-CN', { signDisplay: 'exceptZero', maximumFractionDigits: 1 });

export function DeltaValue({ value, unit }: { value: number; unit?: string }) {
  if (!Number.isFinite(value)) return <>—</>;
  const displayed = Math.round(value * 10) / 10;
  return <><span className="delta-value" data-direction={displayed > 0 ? 'up' : displayed < 0 ? 'down' : undefined}>
    {signed.format(displayed)}
  </span>{unit ? ' ' + unit : null}</>;
}

export function Metric({ label, value, detail }: { label: string; value: string | number; detail?: React.ReactNode }) {
  return <LiquidGlass as="article" {...cardMaterial} radius={18} edgeWidth={16} className="metric" data-search-key={label}>
    <span className="metric-label">{label}</span><RollingValue value={value} />
    {detail ? <small>{detail}</small> : null}
  </LiquidGlass>;
}

export function Card({ title, titleContent, help, children, action, expandable = false, variant, className, searchKey }: {
  title: string; titleContent?: React.ReactNode; help: string; children: React.ReactNode; action?: React.ReactNode; expandable?: boolean;
  variant?: 'chart' | 'funnel' | 'empty'; className?: string; searchKey?: string;
}) {
  const module = useModule(title, expandable);
  const classes = ['product-card', variant && 'product-card--' + variant, className].filter(Boolean).join(' ');
  return <LiquidGlass as="section" {...cardMaterial} className={classes} data-search-key={searchKey ?? title} {...module.attrs}>
    <header className="product-card__header"><CardTitle label={title} help={help}>{titleContent ?? title}</CardTitle><div className="module-actions">{action}{module.toggle}</div></header>
    <div className="product-card__body">{children}</div>
  </LiquidGlass>;
}

export function Chart({ title, help, labels, series, mode = 'line', note, selection, onSelect, controls, footer, className, searchKey, unit, segmentTooltip, latestFirst, expandable = labels.length > 1 }: {
  title: string; help: string; labels: string[]; series: Series[]; mode?: 'line' | 'bar' | 'stack'; note?: string;
  selection?: number; onSelect?: (index: number) => void;
  unit?: 'percent' | 'sessions'; segmentTooltip?: boolean; latestFirst?: boolean; expandable?: boolean;
  controls?: React.ReactNode; footer?: React.ReactNode; className?: string; searchKey?: string;
}) {
  const auditExport = useContext(ReportExport);
  const [exportError, setExportError] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const [point, setPoint] = useState<number>();
  const [segment, setSegment] = useState<{ index: number; series: number; x: number; y: number }>();
  const hitAreas = useRef<{ index: number; series: number; left: number; right: number; top: number; bottom: number }[]>([]);
  const selected = point ?? selection;
  const latestSelection = useRef(selected);
  latestSelection.current = selected;
  const paint = useRef<() => void>(null);
  const plot = useRef<{ width: number; left: number; right: number }>(null);
  const snapshot = useRef<{ labels: string[]; mode: string; rows: Series[]; range: number; unit?: 'percent' | 'sessions' }>(null);
  const signature = JSON.stringify([labels, series, mode, unit, segmentTooltip]);
  useEffect(() => { paint.current?.(); }, [selected]);
  const formatValue = (value: Value) => value === null ? '—' :
    unit === 'percent' ? number(Math.round(value * 10) / 10) + '%' :
    unit === 'sessions' ? number(value) + ' 场' : value;
  const orderedRows = labels.map((label, index) => ({ label, index }));
  if (latestFirst) orderedRows.reverse();
  else if (labels.every(label => /^\d{4}-\d{2}-\d{2}$/.test(label))) {
    orderedRows.sort((a, b) => b.label.localeCompare(a.label));
  }
  const hasData = labels.length > 0 && series.some(row => row.values.some(value => value !== null));
  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext('2d');
    if (!element || !ctx) return;
    const old = snapshot.current;
    const oldByDate = new Map(old?.labels.map((date, index) => [date, index]));
    const from = series.map(row => {
      const before = old?.mode === mode && old.unit === unit ? old.rows.find(candidate => candidate.name === row.name) : undefined;
      return row.values.map((value, index) => {
        if (value === null || !before?.values.length) return value;
        const mapped = oldByDate.get(labels[index]) ?? Math.round(index * (before.values.length - 1) / Math.max(1, labels.length - 1));
        return before.values[mapped] ?? 0;
      });
    });
    const max = Math.max(1, ...(mode === 'stack' ? labels.map((_, index) => series.reduce(
      (sum, current) => sum + (current.values[index] ?? 0), 0)) : series.flatMap(row => row.values.map(value => value ?? 0))));
    const targetRange = unit === 'percent' ? 100 : max > 4 ? Math.ceil(max / 4) * 4 : 4;
    const animate = old?.mode === mode && old.unit === unit && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    let current = animate ? 0 : 1;
    let raf = 0;
    function draw() {
      if (!element || !ctx) return;
      const width = element.clientWidth, height = element.clientHeight;
      if (width < 60 || height < 60) return;
      const scale = window.devicePixelRatio || 1;
      const pixelWidth = Math.round(width * scale), pixelHeight = Math.round(height * scale);
      if (element.width !== pixelWidth || element.height !== pixelHeight) {
        element.width = pixelWidth;
        element.height = pixelHeight;
      }
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const right = width - 12, top = 15, bottom = height - 30;
      const range = old && current < 1 ? old.range + (targetRange - old.range) * current : targetRange;
      ctx.font = '11px system-ui';
      ctx.textAlign = 'right';
      const ticks = Array.from({ length: 5 }, (_, tick) => {
        const value = range * tick / 4;
        return { value, label: String(Math.round(value)) + (unit === 'percent' ? '%' : '') };
      });
      const widest = Math.ceil(Math.max(...ticks.map(({ label }) => ctx.measureText(label).width)));
      const left = Math.min(Math.max(40, widest + 18), right - 24);
      plot.current = { width, left, right };
      const rows = series.map((row, index) => ({
        ...row, values: row.values.map((next, slot) => {
          const first = from[index][slot];
          return first === null || next === null ? next : first + (next - first) * current;
        }),
      }));
      snapshot.current = { labels, mode, rows, range, unit };
      hitAreas.current = [];
      const gap = (right - left) / Math.max(1, labels.length);
      const x = (index: number) => left + (index + .5) * gap;
      const y = (value: number) => bottom - (unit === 'percent' ? Math.min(100, value) : value) / range * (bottom - top);
      for (const { value, label } of ticks) {
        ctx.fillStyle = '#78859a';
        ctx.fillText(label, left - 8, y(value) + 3, left - 16);
        ctx.fillStyle = '#e9eef6';
        ctx.fillRect(left, y(value), right - left, 1);
      }
      const selectedIndex = latestSelection.current;
      if (selectedIndex !== undefined && selectedIndex < labels.length) {
        ctx.fillStyle = '#b9d9ff4d';
        ctx.fillRect(x(selectedIndex) - gap / 2, top, gap, bottom - top);
      }
      const offset = new Array(labels.length).fill(0) as number[];
      for (const [index, row] of rows.entries()) {
        ctx.strokeStyle = row.color ?? colors[index % colors.length];
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineWidth = 2.5;
        ctx.setLineDash(index && mode === 'line' ? [5, 5] : []);
        ctx.beginPath();
        let previous: { x: number; y: number } | undefined;
        row.values.forEach((value, position) => {
          if (value === null) { previous = undefined; return; }
          if (mode === 'line') {
            const next = { x: x(position), y: y(value) };
            if (previous) {
              const center = (previous.x + next.x) / 2;
              ctx.bezierCurveTo(center, previous.y, center, next.y, next.x, next.y);
            } else ctx.moveTo(next.x, next.y);
            previous = next;
            if (row.values.length === 1) {
              ctx.arc(x(position), y(value), 3, 0, Math.PI * 2);
              ctx.fill();
            }
          } else {
            const widthBar = Math.min(25, gap * .74 / (mode === 'stack' ? 1 : series.length));
            const base = mode === 'stack' ? offset[position] : 0;
            const shift = mode === 'stack' ? -.5 : index - series.length / 2;
            const left = x(position) + shift * widthBar;
            const top = y(value + base);
            const bottom = y(base);
            const barWidth = widthBar * .91;
            ctx.fillRect(left, top, barWidth, bottom - top);
            if (segmentTooltip && top < bottom) {
              hitAreas.current.push({ index: position, series: index, left, right: left + barWidth, top, bottom });
            }
            if (mode === 'stack') offset[position] += value;
          }
        });
        if (mode === 'line') ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.fillStyle = '#647187';
      ctx.textAlign = 'center';
      const every = Math.max(1, Math.ceil(labels.length / (width > 460 ? 7 : 4)));
      for (let i = 0; i < labels.length; i += every) ctx.fillText(labels[i].length === 10 ? labels[i].slice(5) : labels[i], x(i), height - 8);
    }
    paint.current = draw;
    draw();
    if (animate) {
      let began: number | undefined;
      function step(now: number) {
        began ??= now;
        const t = Math.min(1, (now - began) / 435);
        current = 1 - Math.pow(1 - t, 3);
        draw();
        if (t < 1) raf = requestAnimationFrame(step);
      }
      raf = requestAnimationFrame(step);
    }
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
      paint.current = null;
      plot.current = null;
    };
  }, [signature, hasData]);

  function pointAt(event: React.MouseEvent<HTMLCanvasElement>) {
    const layout = plot.current;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!layout || !bounds.width) return undefined;
    const x = (event.clientX - bounds.left) * layout.width / bounds.width;
    const index = Math.floor((x - layout.left) * labels.length / (layout.right - layout.left));
    return index >= 0 && index < labels.length ? index : undefined;
  }

  async function recordExport(action: () => void) {
    try {
      setExportError('');
      if (auditExport) await auditExport();
      action();
    } catch {
      setExportError('导出失败，请重试');
    }
  }

  if (!hasData) return <Card title={title} help={help} variant="empty" className={className} searchKey={searchKey} action={controls} expandable={expandable}>
    <p className="chart-note">所选范围暂无记录{note ? ' · ' + note : ''}</p>{footer}
  </Card>;

  return <Card variant="chart" title={title} help={help} className={className} searchKey={searchKey} expandable={expandable} action={controls || hasData ? <div className="chart-actions no-print">
    {controls}
    {hasData && auditExport !== null ? <div className="chart-export">
    <GlassButton className="link-button" onClick={() => void recordExport(() => download(csv([
      ['图表', title], ['统计口径', note ?? ''], ['日期／分组', ...series.map(row => row.name)],
      ...labels.map((label, index) => [label, ...series.map(row => row.values[index] ?? null)]),
    ]), title + '.csv', 'text/csv;charset=utf-8'))}>CSV</GlassButton>
    <GlassButton className="link-button" onClick={() => void recordExport(() => {
    const element = canvas.current;
    if (!element) return;
    const output = document.createElement('canvas');
    output.width = Math.max(640, element.width);
    output.height = element.height + 145;
    const ctx = output.getContext('2d')!;
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, output.width, output.height);
    ctx.fillStyle = '#18233a'; ctx.font = 'bold 26px system-ui'; ctx.fillText(title, 28, 36);
    ctx.font = '15px system-ui'; ctx.fillText(labels.length ? labels[0] + ' 至 ' + labels.at(-1) : '', 28, 63);
    ctx.drawImage(element, 0, 80, output.width, element.height);
    ctx.fillText((note ?? series.map(row => row.name).join('　')).slice(0, 90), 28, output.height - 21);
    const link = document.createElement('a'); link.href = output.toDataURL('image/png'); link.download = title + '.png'; link.click();
  })}>PNG</GlassButton></div> : null}</div> : undefined}>
    {exportError ? <p role="status" className="chart-note">{exportError}</p> : null}
    <div className="chart-plot">
    <canvas ref={canvas} className="chart" aria-label={title} role="img"
        onMouseLeave={() => { setPoint(undefined); setSegment(undefined); }}
        onMouseMove={event => {
          setPoint(pointAt(event));
          if (!segmentTooltip) return;
          const element = event.currentTarget;
          const bounds = element.getBoundingClientRect();
          const x = (event.clientX - bounds.left) * element.clientWidth / bounds.width;
          const y = (event.clientY - bounds.top) * element.clientHeight / bounds.height;
          const hit = hitAreas.current.find(bar => x >= bar.left && x < bar.right && y >= bar.top && y < bar.bottom);
          setSegment(hit ? { index: hit.index, series: hit.series, x: x / element.clientWidth, y } : undefined);
        }}
        onClick={event => {
          const index = pointAt(event);
          if (index !== undefined) onSelect?.(index);
        }} />
    {segment && series[segment.series]?.values[segment.index] != null ? <div className="chart-segment-tooltip" role="tooltip"
      style={{ left: (segment.x * 100) + '%', top: Math.max(4, segment.y - 57), transform: segment.x > .56 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)' }}>
      <span>{labels[segment.index]}</span>
      <strong>{series[segment.series].name} · {formatValue(series[segment.series].values[segment.index])}</strong>
    </div> : null}
    </div>
      <div className="chart-legend">
        {selected !== undefined ? <strong>{labels[selected]}</strong> : null}
        {series.map((row, index) => <span key={row.name}><i style={{ background: row.color ?? colors[index % colors.length] }} />
          {row.name}{selected === undefined ? '' : ' ' + formatValue(row.values[selected] ?? null)}</span>)}
      </div>
      <details className="chart-details"><summary>查看数据</summary><div className="table-scroll"><table><thead><tr>
        <th>日期／分组</th>{series.map(row => <th key={row.name}>{row.name}</th>)}</tr></thead>
        <tbody>{orderedRows.map(({ label, index }) => <tr key={label}><td>{onSelect ? <GlassButton className="link-button" onClick={() => onSelect(index)}>{label}</GlassButton> : label}</td>
          {series.map(row => <td key={row.name}>{formatValue(row.values[index] ?? null)}</td>)}</tr>)}</tbody></table></div></details>
    {note ? <p className="chart-note">{note}</p> : null}
    {footer}
  </Card>;
}

export function Funnel({ title, help, labels, values, details, onSelect, action: customAction }: {
  title: string; help: string; labels: string[]; values: number[]; details?: string; onSelect?: () => void; action?: React.ReactNode;
}) {
  const action = customAction ?? (onSelect ? <GlassButton className="link-button" onClick={onSelect}>看首次训练耗时</GlassButton> : undefined);
  if (!values.some(value => value > 0)) return <Card title={title} help={help} variant="empty" action={action}>
    <p className="chart-note">{details ?? '所选范围暂无记录'}</p>
  </Card>;

  return <Card title={title} help={help} variant="funnel" expandable={values.length > 1} action={action}>
    <div className="funnel">{labels.map((label, index) => <div className="funnel-row" key={label}>
      <span>{label}</span><div><i style={{ width: percent(values[index], values[0]) === '—' ? '0%' : percent(values[index], values[0]), background: colors[index % colors.length] }} /></div>
      <RollingValue value={values[index] ?? 0} /><small><RollingValue value={percent(values[index], values[0])} /></small>
    </div>)}</div>{details ? <p className="chart-note">{details}</p> : null}
  </Card>;
}
