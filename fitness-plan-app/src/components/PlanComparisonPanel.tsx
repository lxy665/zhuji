import { Button, Card, T } from './ui';
import type { PlanComparison } from '@/lib/planComparison';
import { font, space, useColors } from '@/theme';

export function PlanComparisonPanel({ report, selected, busy, onCompare, onSelect }: {
  report?: PlanComparison; selected?: string; busy?: boolean;
  onCompare: () => void; onSelect: (id: string) => void;
}) {
  const c = useColors();

  return <Card style={{ gap: space.sm }}>
    {!report ? <>
      <Button compact title="比较方案" disabled={busy} onPress={onCompare} />
      <T size={font.small} color={c.textSecondary}>按已填写的可训练日，看看有没有更均衡或改动更少的安排。</T>
    </> : report.status === 'fallback' ? <>
      <T size={font.small} color={c.textSecondary}>暂时无法完成比较。当前安排仍可确认。</T>
      <Button compact title="重试比较" disabled={busy} onPress={onCompare} />
    </> : report.candidates.length < 2 ? <T size={font.small} color={c.textSecondary}>
      在当前训练条件下未找到其他值得推荐的安排。可以直接确认当前安排。
    </T> : null}
    {(report && report.candidates.length > 1 ? report.candidates : []).map(candidate => {
      const active = selected === candidate.id;
      const metrics = candidate.metrics;
      return <Card key={candidate.id} style={{ gap: space.xs }}>
        <Button compact title={candidate.label} variant={active ? 'primary' : 'secondary'}
          disabled={busy} onPress={() => onSelect(candidate.id)} />
        <T size={font.small}>第 1 周起每周训练量 {metrics.weeklyMinutes.join(' / ')} 分钟</T>
        {metrics.moved === null ? null : <T size={font.small}>移动 {metrics.moved} 场 · 合计跨 {metrics.shiftDays} 天</T>}
      </Card>;
    })}
  </Card>;
}
