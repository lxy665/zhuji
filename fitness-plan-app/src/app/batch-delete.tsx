import { Ionicons } from '@expo/vector-icons';
import { Stack, useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { GlassCalendar } from '@/components/GlassCalendar';

import { statusText, statusTone } from '@/components/EventCard';
import {
  Badge,
  Button,
  Card,
  Chip,
  Divider,
  Row,
  Screen,
  SectionHeader,
  T,
} from '@/components/ui';
import {
  addDays,
  eachDate,
  formatDateCN,
  formatDateFull,
  startOfWeek,
  todayStr,
  toDateStr,
} from '@/lib/date';
import { confirmDialog, notify } from '@/lib/dialog';
import { useApp } from '@/lib/store';
import { font, radius, space, useColors } from '@/theme';

interface Range {
  from: string;
  to: string;
}

function monthRange(today: string): Range {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  return { from: `${today.slice(0, 7)}-01`, to: toDateStr(new Date(y, m, 0)) };
}

export default function BatchDeleteScreen() {
  const c = useColors();
  const router = useRouter();
  const { data, deleteEventsInRange } = useApp();
  const today = todayStr();
  const weekStart = startOfWeek(today);

  const [range, setRange] = useState<Range>({ from: today, to: today });
  const [pickingEnd, setPickingEnd] = useState(false);

  const onDayPress = (day: { dateString: string }) => {
    const d = day.dateString;
    if (pickingEnd) {
      setRange((prev) => (d < prev.from ? { from: d, to: prev.from } : { from: prev.from, to: d }));
      setPickingEnd(false);
    } else {
      setRange({ from: d, to: d });
      setPickingEnd(true);
    }
  };

  const marked = useMemo(() => {
    return Object.fromEntries(eachDate(range.from, range.to).map(date => [date, {
      startingDay: date === range.from,
      endingDay: date === range.to,
    }]));
  }, [range]);

  function chooseRange(next: Range) {
    setRange(next);
    setPickingEnd(false);
  }

  const inRange = useMemo(
    () =>
      data.events
        .filter((e) => e.date >= range.from && e.date <= range.to)
        .sort((a, b) =>
          a.date === b.date
            ? a.workout.startTime.localeCompare(b.workout.startTime)
            : a.date.localeCompare(b.date)
        ),
    [data.events, range]
  );
  const deletable = useMemo(() => inRange.filter((e) => e.status === 'pending'), [inRange]);
  const protectedCount = inRange.length - deletable.length;

  const onDelete = async () => {
    if (deletable.length === 0) return;
    const kept = protectedCount > 0 ? `；另有 ${protectedCount} 场已完成/部分完成/跳过的训练会保留` : '';
    const ok = await confirmDialog(
      '批量删除训练',
      `将删除 ${formatDateCN(range.from)} 至 ${formatDateCN(range.to)} 之间 ${deletable.length} 场未开始的训练${kept}。此操作不可恢复。`,
      '删除'
    );
    if (!ok) return;
    const removed = deleteEventsInRange(range.from, range.to);
    notify(
      '已删除',
      `已删除 ${removed} 场训练${protectedCount ? `，保留 ${protectedCount} 场已完成记录` : ''}`
    );
    router.back();
  };

  const quick = range.from === weekStart && range.to === addDays(weekStart, 6);

  return (
    <>
      <Stack.Screen options={{ title: '批量删除训练' }} />
      <Screen contentStyle={{ gap: space.md }}>
        <Card style={{ gap: 4 }}>
          <Row gap={8}>
            <Ionicons name="trash-outline" size={18} color={c.danger} />
            <T size={font.h3} weight="600">
              批量删除训练
            </T>
          </Row>
          <T size={font.small} color={c.textSecondary}>
            选择一段日期，只删除区间内「未开始」的训练；已完成、部分完成、跳过的记录会保留。先点开始日期，再点结束日期。
          </T>
        </Card>

        <Row gap={6} style={{ flexWrap: 'wrap' }}>
          <Chip label="今天" onPress={() => chooseRange({ from: today, to: today })} />
          <Chip
            label="本周"
            active={quick}
            onPress={() => chooseRange({ from: weekStart, to: addDays(weekStart, 6) })}
          />
          <Chip label="本月" onPress={() => chooseRange(monthRange(today))} />
        </Row>

        <Card style={{ padding: 4 }}>
          <GlassCalendar
            firstDay={1}
            enableSwipeMonths
            monthFormat="yyyy年M月"
            testID="batch-delete-calendar"
            markingType="period"
            hideExtraDays
            markedDates={marked}
            onDayPress={onDayPress}
            theme={{
              backgroundColor: 'transparent',
              calendarBackground: 'transparent',
              dayTextColor: c.text,
              textDisabledColor: c.textMuted,
              monthTextColor: c.text,
              textMonthFontSize: 16,
              textMonthFontWeight: '700',
              textDayFontSize: 14,
              textDayHeaderFontSize: 12,
              textSectionTitleColor: c.textSecondary,
              todayTextColor: c.primary,
              arrowColor: c.primary,
              selectedDayBackgroundColor: c.primary,
              selectedDayTextColor: '#ffffff',
            }}
            style={{ borderRadius: radius.md }}
          />
        </Card>

        <Card style={{ gap: space.sm }}>
          <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <T size={font.small} color={c.textSecondary}>
              {pickingEnd ? '请选择结束日期' : '删除范围'}
            </T>
            <T size={font.body} weight="600">
              {formatDateFull(range.from)} — {formatDateFull(range.to)}
            </T>
          </Row>
          <Divider />
          <Row style={{ justifyContent: 'space-between' }}>
            <T size={font.small} color={c.textSecondary}>
              可删除（未开始）
            </T>
            <T size={font.body} weight="600" color={deletable.length ? c.warning : c.textSecondary}>
              {deletable.length} 场
            </T>
          </Row>
          <Row style={{ justifyContent: 'space-between' }}>
            <T size={font.small} color={c.textSecondary}>
              保留（已完成等）
            </T>
            <T size={font.body} weight="600" color={c.textSecondary}>
              {protectedCount} 场
            </T>
          </Row>
        </Card>

        <SectionHeader
          title="将删除的训练"
          subtitle={
            deletable.length
              ? `共 ${deletable.length} 场未开始，以下显示前 10 场`
              : '区间内没有可删除的未开始训练'
          }
        />
        <Card style={{ paddingVertical: 4 }}>
          {deletable.length === 0 ? (
            <T size={font.small} color={c.textSecondary} style={{ paddingVertical: 10 }}>
              {inRange.length
                ? '区间内的训练都已完成或已记录，不会被删除。'
                : '换一个日期区间看看。'}
            </T>
          ) : (
            deletable.slice(0, 10).map((e, i) => (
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
          {deletable.length > 10 ? (
            <T size={font.tiny} color={c.textMuted} style={{ paddingVertical: 8 }}>
              … 还有 {deletable.length - 10} 场
            </T>
          ) : null}
        </Card>

        <Button
          title={deletable.length ? `删除这 ${deletable.length} 场未开始的训练` : '区间内没有可删除的训练'}
          icon="trash"
          disabled={deletable.length === 0}
          onPress={() => void onDelete()}
        />
        <T size={font.tiny} color={c.textMuted} style={{ textAlign: 'center' }}>
          删除后无法恢复，建议先导出备份。
        </T>
      </Screen>
    </>
  );
}