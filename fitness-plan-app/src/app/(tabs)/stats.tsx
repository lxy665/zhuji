import { volumeInTonnes } from '@/lib/volume';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { View } from 'react-native';

import {
  Badge,
  Button,
  Card,
  Divider,
  Row,
  Screen,
  SectionHeader,
  T,
} from '@/components/ui';
import { statusText, statusTone } from '@/components/EventCard';
import { computeStats, type BadgeInfo } from '@/lib/analysis';
import { addDays, formatDateCN, minutesText, startOfWeek, todayStr } from '@/lib/date';
import { useApp } from '@/lib/store';
import { font, space, useColors } from '@/theme';

function StatCard({
  label,
  value,
  suffix,
  tone,
}: {
  label: string;
  value: string | number;
  suffix?: string;
  tone?: string;
}) {
  const c = useColors();
  return (
    <Card style={{ flex: 1, paddingVertical: space.md, gap: 2 }}>
      <T size={font.small} color={c.textSecondary}>
        {label}
      </T>
      <Row gap={3} style={{ alignItems: 'flex-end' }}>
        <T size={24} weight="700" color={tone ?? c.text} style={{ fontVariant: ['tabular-nums'], flexShrink: 1 }}>
          {value}
        </T>
        {suffix ? (
          <T size={font.small} color={c.textMuted} style={{ marginBottom: 3 }}>
            {suffix}
          </T>
        ) : null}
      </Row>
    </Card>
  );
}


function BadgeTile({ badge }: { badge: BadgeInfo }) {
  const c = useColors();
  return (
    <View
      style={{
        width: '31%',
        alignItems: 'center',
        gap: 4,
        paddingVertical: space.sm,
        borderRadius: 12,
        backgroundColor: badge.earned ? c.primarySoft : c.cardAlt,
        opacity: badge.earned ? 1 : 0.55,
      }}>
      <Ionicons
        name={badge.icon as keyof typeof Ionicons.glyphMap}
        size={20}
        color={badge.earned ? c.primary : c.textMuted}
      />
      <T size={font.tiny} weight="600" color={badge.earned ? c.text : c.textMuted}>
        {badge.label}
      </T>
      <T size={9} color={c.textMuted} numberOfLines={1}>
        {badge.hint}
      </T>
    </View>
  );
}

export default function StatsScreen() {
  const c = useColors();
  const router = useRouter();
  const { data, energyCodes, energyCalibrationBusy, calibrateEnergy } = useApp();
  const [calibrationMessage, setCalibrationMessage] = useState('');
  const [calibrationComplete, setCalibrationComplete] = useState(false);
  const stats = useMemo(() => computeStats(data, energyCodes), [data, energyCodes]);
  async function calibrate() {
    setCalibrationMessage('');
    setCalibrationComplete(false);
    try {
      const result = await calibrateEnergy();
      if (typeof result === 'object' || result === 'current') {
        setCalibrationComplete(true);
      } else {
        setCalibrationMessage({
          loading: '正在读取训练记录，请稍后再试',
          busy: '正在校准训练记录',
          'no-records': '完成训练后即可校准热量',
        }[result]);
      }
    } catch {
      setCalibrationMessage('校准未完成，请稍后再试');
    }
  }
  const maxWeek = Math.max(1, ...stats.weeks.map((w) => w.count));
  const trend = stats.weekDone - stats.lastWeekDone;

  const heatStart = addDays(startOfWeek(todayStr()), -11 * 7);
  const heatMap = useMemo(() => new Map(stats.heatmap.map((d) => [d.date, d.level])), [stats.heatmap]);
  const columns = Array.from({ length: 12 }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => addDays(heatStart, w * 7 + d))
  );

  return (
    <Screen edges={['top', 'left', 'right']} contentStyle={{ gap: space.md }}>
      <Row style={{ justifyContent: 'space-between', marginTop: 6 }}>
        <View>
          <T size={font.h1} weight="700">
            统计
          </T>
          <T size={font.small} color={c.textSecondary} style={{ marginTop: 2 }}>
            坚持比强度更重要
          </T>
        </View>
        <Button title="周报详情" compact variant="secondary" icon="image-outline" onPress={() => router.push('/report')} />
      </Row>

      <Row gap={space.sm}>
        <StatCard label="本周训练" value={`${stats.weekDone}/${stats.weekTotal}`} suffix="次" />
        <StatCard
          label="连续打卡"
          value={stats.streak}
          suffix="天"
          tone={stats.streak > 0 ? c.success : undefined}
        />
      </Row>
      <Row gap={space.sm}>
        <StatCard label="本月完成率" value={stats.monthRate} suffix="%" />
        <StatCard label="累计完成" value={stats.totalDone} suffix="次" />
      </Row>

      <Row style={{ justifyContent: 'space-between', marginBottom: -4 }}>
        <Row gap={6} style={{ alignItems: 'center' }}>
          <T size={font.small} color={c.textSecondary}>热量消耗估算</T>
          {calibrationComplete && !energyCalibrationBusy ? <View accessible accessibilityLabel="校准完成" accessibilityLiveRegion="polite">
            <Ionicons name="checkmark-circle" size={17} color={c.success} />
          </View> : null}
        </Row>
        <Button title={energyCalibrationBusy ? '校准中…' : '校准'} compact variant="secondary"
          style={{ paddingVertical: 4 }} disabled={energyCalibrationBusy} onPress={() => void calibrate()} />
      </Row>
      {calibrationMessage && !energyCalibrationBusy ? <View accessibilityLiveRegion="polite">
        <T size={font.tiny} color={c.textSecondary}>{calibrationMessage}</T>
      </View> : null}
      <Row gap={space.sm}>
        <StatCard label="今日消耗估算" value={stats.todayKcal} suffix="kcal" tone={c.warning} />
        <StatCard label="本周消耗估算" value={stats.weekKcal} suffix="kcal" tone={c.warning} />
      </Row>

      <Card style={{ gap: 6, paddingVertical: space.md }}>
        <T size={font.small} color={c.textSecondary}>
          今日消耗相当于
        </T>
        <T size={font.small} weight="600">
          {stats.todayFood.rice} 碗米饭 · {stats.todayFood.banana} 根香蕉 · {stats.todayFood.chicken} 块鸡胸 ·{' '}
          {stats.todayFood.cola} 罐可乐
        </T>
        <T size={font.tiny} color={c.textMuted} style={{ marginTop: 2 }}>
          本周累计 ≈ {stats.weekFood.rice} 碗米饭 或 {stats.weekFood.chicken} 块鸡胸
        </T>
      </Card>

      <Card style={{ gap: space.md }}>
        <Row style={{ justifyContent: 'space-between' }}>
          <T size={font.h3} weight="600">
            近 8 周完成次数
          </T>
          <T size={font.small} color={trend >= 0 ? c.success : c.warning} weight="600">
            {trend >= 0 ? `+${trend}` : `${trend}`} vs 上周
          </T>
        </Row>
        <Row gap={6} style={{ alignItems: 'flex-end', height: 120 }}>
          {stats.weeks.map((w) => (
            <View key={w.label} style={{ flex: 1, alignItems: 'center', gap: 4 }}>
              <T size={font.tiny} color={c.textMuted}>
                {w.count > 0 ? w.count : ''}
              </T>
              <View
                style={{
                  width: '100%',
                  height: Math.max(4, (w.count / maxWeek) * 80),
                  borderRadius: 6,
                  backgroundColor: w.label === '本周' ? c.primary : c.primarySoft,
                }}
              />
              <T size={9} color={c.textMuted} numberOfLines={1}>
                {w.label}
              </T>
            </View>
          ))}
        </Row>
      </Card>

      <Card style={{ gap: space.sm }}>
        <Row style={{ justifyContent: 'space-between' }}>
          <T size={font.h3} weight="600">
            训练热力图
          </T>
          <T size={font.tiny} color={c.textMuted}>
            近 12 周
          </T>
        </Row>
        <Row style={{ gap: 3 }}>
          {columns.map((col, wi) => (
            <View key={wi} style={{ gap: 3 }}>
              {col.map((d) => {
                const level = heatMap.get(d) ?? 0;
                const future = d > todayStr();
                return (
                  <View
                    key={d}
                    style={{
                      width: 12,
                      height: 12,
                      borderRadius: 3,
                      backgroundColor: future
                        ? 'transparent'
                        : level === 0
                          ? c.cardAlt
                          : level === 1
                            ? c.primarySoft
                            : level === 2
                              ? `${c.primary}AA`
                              : c.primary,
                    }}
                  />
                );
              })}
            </View>
          ))}
        </Row>
        <Row gap={6} style={{ justifyContent: 'flex-end' }}>
          <T size={9} color={c.textMuted}>
            少
          </T>
          {[c.cardAlt, c.primarySoft, `${c.primary}AA`, c.primary].map((bg, i) => (
            <View key={i} style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: bg }} />
          ))}
          <T size={9} color={c.textMuted}>
            多
          </T>
        </Row>
      </Card>

      <Card style={{ gap: space.md }}>
        <T size={font.h3} weight="600">
          训练构成
        </T>
        <Row gap={space.sm}>
          <View style={{ flex: 1 }}>
            <T size={font.h2} weight="700" color={c.success}>
              {stats.doneCount}
            </T>
            <T size={font.tiny} color={c.textSecondary}>
              完整完成
            </T>
          </View>
          <View style={{ flex: 1 }}>
            <T size={font.h2} weight="700" color={c.warning}>
              {stats.partialCount}
            </T>
            <T size={font.tiny} color={c.textSecondary}>
              部分完成
            </T>
          </View>
          <View style={{ flex: 1 }}>
            <T size={font.h2} weight="700" color={c.textMuted}>
              {stats.skippedCount}
            </T>
            <T size={font.tiny} color={c.textSecondary}>
              跳过
            </T>
          </View>
        </Row>
        <Divider />
        <Row style={{ justifyContent: 'space-between' }}>
          <T size={font.small} color={c.textSecondary}>
            实际完成组数
          </T>
          <T size={font.body} weight="600">
            {stats.actualSets} 组
          </T>
        </Row>
        <Row style={{ justifyContent: 'space-between' }}>
          <T size={font.small} color={c.textSecondary}>
            实际完成次数
          </T>
          <T size={font.body} weight="600">
            {stats.actualReps} 次
          </T>
        </Row>
        <Row style={{ justifyContent: 'space-between' }}>
          <T size={font.small} color={c.textSecondary}>
            总容量（吨）
          </T>
          <T size={font.body} weight="600">
            {volumeInTonnes(stats.volumeKg)}
          </T>
        </Row>
        <Row style={{ justifyContent: 'space-between' }}>
          <T size={font.small} color={c.textSecondary}>
            实际训练时长
          </T>
          <T size={font.body} weight="600">
            {minutesText(Math.round(stats.durationSec / 60))}
          </T>
        </Row>
      </Card>

      <SectionHeader title="常练动作" subtitle="按完成的总组数排序" />
      <Card style={{ gap: space.md }}>
        {stats.topActions.length === 0 ? (
          <T size={font.small} color={c.textSecondary}>
            完成训练后，这里会显示你最常练的动作。
          </T>
        ) : (
          stats.topActions.map(([action, sets], i) => (
            <View key={action} style={{ gap: 6 }}>
              <Row style={{ justifyContent: 'space-between' }}>
                <T size={font.small} weight={i === 0 ? '600' : '400'}>
                  {action}
                </T>
                <T size={font.tiny} color={c.textMuted}>
                  {sets} 组
                </T>
              </Row>
              <View style={{ height: 6, borderRadius: 3, backgroundColor: c.cardAlt }}>
                <View
                  style={{
                    width: `${Math.max(6, (sets / stats.maxAction) * 100)}%`,
                    height: '100%',
                    borderRadius: 3,
                    backgroundColor: c.primary,
                  }}
                />
              </View>
            </View>
          ))
        )}
      </Card>

      <SectionHeader title="部位分布" subtitle="按实际完成组数统计" />
      <Card style={{ gap: space.md }}>
        {stats.bodyParts.length === 0 ? (
          <T size={font.small} color={c.textSecondary}>
            还没有完成记录。
          </T>
        ) : (
          stats.bodyParts.map(([part, sets]) => (
            <View key={part} style={{ gap: 6 }}>
              <Row style={{ justifyContent: 'space-between' }}>
                <T size={font.small}>{part}</T>
                <T size={font.tiny} color={c.textMuted}>
                  {sets} 组
                </T>
              </Row>
              <View style={{ height: 6, borderRadius: 3, backgroundColor: c.cardAlt }}>
                <View
                  style={{
                    width: `${Math.max(6, (sets / stats.maxPart) * 100)}%`,
                    height: '100%',
                    borderRadius: 3,
                    backgroundColor: c.success,
                  }}
                />
              </View>
            </View>
          ))
        )}
      </Card>

      <SectionHeader title="动作 PR" subtitle="最大重量 / 单组次数 / 单组容量" />
      <Card style={{ paddingVertical: 4 }}>
        {stats.prs.length === 0 ? (
          <T size={font.small} color={c.textSecondary} style={{ paddingVertical: 10 }}>
            记录重量和次数后，这里会出现你的个人纪录。
          </T>
        ) : (
          stats.prs.map((pr) => (
            <View key={pr.action}>
              <Row style={{ paddingVertical: 10, justifyContent: 'space-between' }} gap={space.sm}>
                <T size={font.small} weight="600" style={{ flex: 1 }} numberOfLines={1}>
                  {pr.action}
                </T>
                <T size={font.tiny} color={c.textSecondary}>
                  {pr.maxWeight ? `${pr.maxWeight} kg × ${pr.weightReps ?? '?'}` : `${pr.maxReps ?? 0} 次`}
                  {pr.maxSetVolume ? ` · 单组 ${Math.round(pr.maxSetVolume)} kg` : ''}
                </T>
              </Row>
              <Divider />
            </View>
          ))
        )}
      </Card>

      <SectionHeader title="成就徽章" subtitle={`已获得 ${stats.badges.filter((b) => b.earned).length} / ${stats.badges.length}`} />
      <Card>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {stats.badges.map((b) => (
            <BadgeTile key={b.key} badge={b} />
          ))}
        </View>
      </Card>

      <SectionHeader title="最近完成" />
      <Card style={{ paddingVertical: 4 }}>
        {stats.recent.length === 0 ? (
          <T size={font.small} color={c.textSecondary} style={{ paddingVertical: 8 }}>
            还没有完成记录。去「今日」开始第一场训练吧。
          </T>
        ) : (
          stats.recent.map((e, i) => (
            <View key={e.id}>
              {i > 0 ? <Divider /> : null}
              <Row style={{ justifyContent: 'space-between', paddingVertical: 10 }} gap={space.sm}>
                <View style={{ flex: 1 }}>
                  <T size={font.small} weight="500" numberOfLines={1}>
                    {e.workout.name}
                  </T>
                  <T size={font.tiny} color={c.textMuted}>
                    {formatDateCN(e.date)} · {e.workout.startTime}
                  </T>
                </View>
                <Badge label={statusText(e.status)} tone={statusTone(e.status)} />
              </Row>
            </View>
          ))
        )}
      </Card>
    </Screen>
  );
}