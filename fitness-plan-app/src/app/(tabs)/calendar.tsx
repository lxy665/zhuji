import { useProductScreen } from '@/lib/product';
import { useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { GlassCalendar } from '@/components/GlassCalendar';

import { EventCard } from '@/components/EventCard';
import { Button, Card, Chip, EmptyState, IconCircle, Row, Screen, SectionHeader, T } from '@/components/ui';
import { isFinished } from '@/lib/analysis';
import { formatDateWithWeek, isSameMonth, todayStr } from '@/lib/date';
import { useApp } from '@/lib/store';
import { font, radius, space, useColors } from '@/theme';

export default function CalendarScreen() {
  useProductScreen('calendar_open');
  const c = useColors();
  const router = useRouter();
  const { data, ready, eventsOn, toggleItemDone } = useApp();
  const [selected, setSelected] = useState(todayStr());
  const [visibleMonth, setVisibleMonth] = useState(todayStr().slice(0, 7));
  const [calendarReset, setCalendarReset] = useState(0);

  const marks = useMemo(() => {
    const byDate = new Map<string, { pending: boolean; partial: boolean; done: boolean }>();
    for (const e of data.events) {
      const cur = byDate.get(e.date) ?? { pending: false, partial: false, done: false };
      if (e.status === 'pending') cur.pending = true;
      else if (e.status === 'partial') cur.partial = true;
      else if (e.status === 'done') cur.done = true;
      byDate.set(e.date, cur);
    }
    const m: Record<string, any> = {};
    byDate.forEach((s, date) => {
      const dotColor = s.pending ? c.primary : s.partial ? c.warning : s.done ? c.success : c.textMuted;
      m[date] = { marked: true, dotColor };
    });
    m[selected] = {
      ...(m[selected] ?? {}),
      selected: true,
      selectedColor: c.primaryFill,
      selectedTextColor: c.primaryText,
    };
    return m;
  }, [data.events, selected, c.success, c.primary, c.primaryFill, c.primaryText, c.warning, c.textMuted]);

  const monthEvents = useMemo(
    () => data.events.filter((e) => isSameMonth(e.date, `${visibleMonth}-01`)),
    [data.events, visibleMonth]
  );
  const monthDone = monthEvents.filter(isFinished).length;

  const list = eventsOn(selected);
  const doneCount = list.filter(isFinished).length;
  const today = todayStr();
  const isToday = selected === today && visibleMonth === today.slice(0, 7);

  function goToToday() {
    setSelected(today);
    if (visibleMonth !== today.slice(0, 7)) {
      setVisibleMonth(today.slice(0, 7));
      setCalendarReset(value => value + 1);
    }
  }

  if (!ready) {
    return (
      <View style={{ flex: 1, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={c.primary} />
      </View>
    );
  }

  return (
    <Screen edges={['top', 'left', 'right']} contentStyle={{ gap: space.md }}>
      <Row style={{ justifyContent: 'space-between', marginTop: 6 }}>
        <View>
          <T size={font.h1} weight="700">
            训练日历
          </T>
          <T size={font.small} color={c.textSecondary} style={{ marginTop: 2 }}>
            共 {data.events.length} 个训练安排
          </T>
        </View>
        <Row gap={8}>
          <IconCircle name="share-outline" accessibilityLabel="分享日历训练"
            onPress={() => router.push({ pathname: '/calendar-share', params: { day: selected } })} />
          <IconCircle name="add" accessibilityLabel="添加训练"
            onPress={() => router.push({ pathname: '/plan/new', params: { date: selected } })} />
        </Row>
      </Row>

      <Card style={{ padding: space.sm }}>
        <GlassCalendar
          key={calendarReset}
          firstDay={1}
          enableSwipeMonths
          monthFormat="yyyy年M月"
          onDayPress={(day: { dateString: string }) => setSelected(day.dateString)}
          onMonthChange={(m: { year: number; month: number }) =>
            setVisibleMonth(`${m.year}-${String(m.month).padStart(2, '0')}`)
          }
          markedDates={marks}
          theme={{
            backgroundColor: 'transparent',
            calendarBackground: 'transparent',
            dayTextColor: c.text,
            textDisabledColor: c.textMuted,
            monthTextColor: c.text,
            textMonthFontSize: 17,
            textMonthFontWeight: '700',
            textDayFontSize: 14,
            textDayHeaderFontSize: 12,
            textSectionTitleColor: c.textSecondary,
            todayTextColor: c.primary,
            arrowColor: c.primary,
            selectedDayBackgroundColor: c.primaryFill,
            selectedDayTextColor: c.primaryText,
            textDayFontWeight: '400',
            textDayHeaderFontWeight: '500',
          }}
          style={{ borderRadius: radius.md }}
        />
      </Card>

      <Row gap={6} style={{ justifyContent: 'space-between' }}>
        <T size={font.small} color={c.textSecondary} numberOfLines={1} style={{ flexShrink: 1 }}>
          计划 {monthEvents.length} · 完成 {monthDone}
        </T>
        <Row gap={6} style={{ flexShrink: 0 }}>
          <Chip label="批量删除" style={{ paddingHorizontal: 10 }} onPress={() => router.push('/batch-delete')} />
          {!isToday ? (
            <Chip label="回到今天" style={{ paddingHorizontal: 10 }} onPress={goToToday} />
          ) : (
            <Chip label="今天" active />
          )}
        </Row>
      </Row>

      <SectionHeader
        title={formatDateWithWeek(selected)}
        subtitle={list.length ? `${list.length} 个训练 · 已完成 ${doneCount}` : '这一天还没有安排'}
        right={
          <Button
            title="添加"
            compact
            icon="add"
            variant="secondary"
            onPress={() => router.push({ pathname: '/plan/new', params: { date: selected } })}
          />
        }
      />

      {list.length === 0 ? (
        <EmptyState
          icon="barbell-outline"
          title="休息日"
          hint="点右上角「添加」，或到设置里粘贴一份计划批量导入。"
          action={
            <Button
              title="为这一天添加训练"
              icon="add"
              onPress={() => router.push({ pathname: '/plan/new', params: { date: selected } })}
            />
          }
        />
      ) : (
        <View style={{ gap: space.sm }}>
          {list.map((e) => (
            <EventCard
              key={e.id}
              event={e}
              onPress={() => router.push(`/plan/${e.id}`)}
              onToggleItem={(itemId) => toggleItemDone(e.id, itemId)}
              onItemPress={(itemId) => router.push(`/workout/${e.id}?item=${itemId}`)}
            />
          ))}
        </View>
      )}
    </Screen>
  );
}