import { errorMessage } from '@/lib/errors';
import { useProductScreen } from '@/lib/product';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { GlassCalendar } from '@/components/GlassCalendar';

import {
  WorkoutEditor,
  emptyWorkout,
  validateWorkout,
  workoutVolume,
} from '@/components/WorkoutEditor';
import {
  Button,
  Card,
  Chip,
  Row,
  Screen,
  SectionHeader,
  Segmented,
  T,
  ToggleRow,
} from '@/components/ui';
import {
  addDays,
  eachDate,
  formatDateWithWeek,
  isoWeekday,
  normalizeHHMM,
  startOfWeek,
  todayStr,
  uid,
  WEEKDAY_CN,
} from '@/lib/date';
import { confirmDialog, notify } from '@/lib/dialog';
import { BODY_PARTS, libraryItems } from '@/lib/library';
import { useApp } from '@/lib/store';
import type { Workout } from '@/lib/types';
import { font, radius, space, useColors } from '@/theme';

type Mode = 'single' | 'batch' | 'weekly';
const WEEKS_OPTIONS = [2, 4, 6, 8, 12];

export default function PlanNewScreen() {
  useProductScreen('plan_open');
  const c = useColors();
  const router = useRouter();
  const params = useLocalSearchParams<{
    date?: string;
    templateId?: string;
    eventId?: string;
    library?: string;
    action?: string;
  }>();
  const { ready, data, addEvents, saveTemplate, setEventWorkout, deleteEvent } = useApp();

  const isEdit = !!params.eventId;
  const [initialized, setInitialized] = useState(false);
  const [draft, setDraft] = useState<Workout>(() => emptyWorkout());
  const [mode, setMode] = useState<Mode>('single');
  const [selectedDate, setSelectedDate] = useState(params.date ?? todayStr());
  const [batchDates, setBatchDates] = useState<string[]>([]);
  const [startDate, setStartDate] = useState(params.date ?? todayStr());
  const [weekdays, setWeekdays] = useState<number[]>([isoWeekday(params.date ?? todayStr())]);
  const [weeks, setWeeks] = useState(4);
  const [saveAsTemplate, setSaveAsTemplate] = useState(!isEdit);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!ready || initialized) return;
    if (params.eventId) {
      const ev = data.events.find((e) => e.id === params.eventId);
      if (ev) {
        setDraft({ ...ev.workout, items: ev.workout.items.map((i) => ({ ...i })) });
        setSelectedDate(ev.date);
      }
    } else if (params.templateId) {
      const t = data.templates.find((x) => x.id === params.templateId);
      if (t) {
        setDraft({ ...t, id: uid('wk'), items: t.items.map((i) => ({ ...i, id: uid('item') })) });
      }
    } else if (params.library) {
      const part = BODY_PARTS.find((p) => p.key === params.library);
      if (part) {
        setDraft({
          ...emptyWorkout(),
          name: `${part.label}训练`,
          items: libraryItems(data.library, part.key, params.action),
        });
      }
    }
    setInitialized(true);
  }, [
    ready,
    initialized,
    params.eventId,
    params.templateId,
    params.library,
    params.action,
    data.events,
    data.templates,
    data.library,
  ]);

  const editEvent = useMemo(
    () => (isEdit ? data.events.find((e) => e.id === params.eventId) : undefined),
    [isEdit, data.events, params.eventId]
  );

  const previewDates = useMemo(() => {
    if (isEdit) return selectedDate ? [selectedDate] : [];
    if (mode === 'single') return selectedDate ? [selectedDate] : [];
    if (mode === 'batch') return [...batchDates].sort();
    const anchor = startOfWeek(startDate);
    const end = addDays(anchor, weeks * 7 - 1);
    return eachDate(anchor, end).filter((d) => weekdays.includes(isoWeekday(d)));
  }, [isEdit, mode, selectedDate, batchDates, startDate, weeks, weekdays]);

  const marks = useMemo(() => {
    const m: Record<string, any> = {};
    for (const e of data.events) {
      m[e.date] = { marked: true, dotColor: c.textMuted };
    }
    previewDates.forEach((d) => {
      const weekly = mode === 'weekly' && !isEdit;
      m[d] = {
        ...(m[d] ?? {}),
        selected: true,
        selectedColor: weekly ? c.primarySoft : c.primary,
        selectedTextColor: weekly ? c.primary : '#ffffff',
      };
    });
    return m;
  }, [data.events, previewDates, mode, isEdit, c.textMuted, c.primarySoft, c.primary]);

  const anchor = startOfWeek(startDate);
  const weeklyEnd = addDays(anchor, weeks * 7 - 1);

  const onCalendarPress = (day: { dateString: string }) => {
    if (isEdit) {
      setSelectedDate(day.dateString);
      return;
    }
    if (mode === 'single') {
      setSelectedDate(day.dateString);
    } else if (mode === 'batch') {
      setBatchDates((prev) =>
        prev.includes(day.dateString)
          ? prev.filter((d) => d !== day.dateString)
          : [...prev, day.dateString]
      );
    } else {
      setStartDate(day.dateString);
    }
  };

  const onSave = async () => {
    const err = validateWorkout(draft);
    if (err) {
      notify('还不能保存', err);
      return;
    }
    if (!isEdit && previewDates.length === 0) {
      notify('还没有日期', mode === 'weekly' ? '请选择星期几' : '请选择至少一天');
      return;
    }
    if (isEdit && !editEvent) {
      notify('保存失败', '这条训练记录已经不存在了');
      return;
    }
    setSaving(true);
    try {
      const workout: Workout = {
        ...draft,
        name: draft.name.trim(),
        startTime: normalizeHHMM(draft.startTime),
        items: draft.items.map((i) => ({ ...i, action: i.action.trim() })),
      };
      if (isEdit && editEvent) {
        setEventWorkout(editEvent.id, workout);
        router.back();
        return;
      }
      const res = addEvents(previewDates.map((date) => ({ date, workout })), mode === 'single');
      if (saveAsTemplate) saveTemplate(workout);
      notify(
        '已添加',
        `新增 ${res.added} 天训练${res.skipped ? `，跳过 ${res.skipped} 天重复安排` : ''}。`
      );
      router.back();
    } catch (e) {
      notify('保存失败', errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async () => {
    if (!editEvent) return;
    const ok = await confirmDialog('删除这场训练', `确定删除「${editEvent.workout.name}」吗？`);
    if (!ok) return;
    deleteEvent(editEvent.id);
    router.back();
  };

  if (!ready || !initialized) {
    return (
      <View style={{ flex: 1, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={c.primary} />
      </View>
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: isEdit ? '编辑训练' : '添加训练计划' }} />
      <Screen contentStyle={{ gap: space.md }}>
        {isEdit && editEvent ? (
          <Card style={{ gap: 2 }}>
            <T size={font.tiny} color={c.textSecondary}>
              正在编辑
            </T>
            <T size={font.h3} weight="600">
              {formatDateWithWeek(editEvent.date)}
            </T>
            <T size={font.tiny} color={c.textMuted}>
              只会修改这一天的计划，不影响其他日期和模板。
            </T>
          </Card>
        ) : null}

        {!isEdit && data.templates.length > 0 ? (
          <>
            <SectionHeader title="从模板开始" subtitle="点一下套用，再按需修改" />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {data.templates.map((t) => (
                <Chip
                  key={t.id}
                  label={t.name}
                  onPress={() =>
                    setDraft({
                      ...t,
                      id: uid('wk'),
                      items: t.items.map((i) => ({ ...i, id: uid('item') })),
                    })
                  }
                />
              ))}
            </ScrollView>
          </>
        ) : null}

        <WorkoutEditor value={draft} onChange={setDraft} />

        {!isEdit ? (
          <>
            <ToggleRow
              label="保存为模板"
              description="以后可以一键套用这份训练"
              value={saveAsTemplate}
              onValueChange={setSaveAsTemplate}
            />

            <SectionHeader title="安排日期" subtitle="选择训练要放到日历的哪几天" />
            <Segmented<Mode>
              value={mode}
              onChange={setMode}
              options={[
                { label: '单日', value: 'single' },
                { label: '多选日期', value: 'batch' },
                { label: '按周重复', value: 'weekly' },
              ]}
            />

            <Card style={{ padding: 4 }}>
              <GlassCalendar
                firstDay={1}
                enableSwipeMonths
                monthFormat="yyyy年M月"
                onDayPress={onCalendarPress}
                markedDates={marks}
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

            {mode === 'single' ? (
              <Card style={{ gap: 4 }}>
                <Row style={{ justifyContent: 'space-between' }}>
                  <T size={font.small} color={c.textSecondary}>
                    选中日期
                  </T>
                  <T size={font.body} weight="600">
                    {formatDateWithWeek(selectedDate)}
                  </T>
                </Row>
              </Card>
            ) : null}

            {mode === 'batch' ? (
              <Card style={{ gap: space.sm }}>
                <Row style={{ justifyContent: 'space-between' }}>
                  <T size={font.small} color={c.textSecondary}>
                    已选 {batchDates.length} 天
                  </T>
                  <Row gap={8}>
                    <Chip
                      label="清空"
                      onPress={() => setBatchDates([])}
                    />
                  </Row>
                </Row>
                {batchDates.length === 0 ? (
                  <T size={font.tiny} color={c.textMuted}>
                    在日历上点选多个日期，再点一次可取消。适合补练、旅行期间集中安排等。
                  </T>
                ) : (
                  <T size={font.tiny} color={c.textMuted} numberOfLines={3}>
                    {[...batchDates].sort().map((d) => formatDateWithWeek(d)).join('、')}
                  </T>
                )}
              </Card>
            ) : null}

            {mode === 'weekly' ? (
              <Card style={{ gap: space.md }}>
                <View>
                  <T size={font.small} color={c.textSecondary} style={{ marginBottom: 8 }}>
                    每周练哪几天
                  </T>
                  <Row gap={6} style={{ flexWrap: 'wrap' }}>
                    {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                      <Chip
                        key={d}
                        label={WEEKDAY_CN[d - 1]}
                        active={weekdays.includes(d)}
                        onPress={() =>
                          setWeekdays((prev) =>
                            prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort()
                          )
                        }
                        style={{ width: 40, alignItems: 'center' }}
                      />
                    ))}
                  </Row>
                </View>

                <View>
                  <T size={font.small} color={c.textSecondary} style={{ marginBottom: 8 }}>
                    持续几周（从 {formatDateWithWeek(startDate)} 所在的周一开始）
                  </T>
                  <Row gap={6} style={{ flexWrap: 'wrap' }}>
                    {WEEKS_OPTIONS.map((w) => (
                      <Chip
                        key={w}
                        label={`${w} 周`}
                        active={weeks === w}
                        onPress={() => setWeeks(w)}
                      />
                    ))}
                  </Row>
                </View>

                <View
                  style={{
                    backgroundColor: c.primarySoft,
                    borderRadius: radius.md,
                    padding: space.md,
                    gap: 3,
                  }}>
                  <T size={font.small} weight="600" color={c.primary}>
                    将生成 {previewDates.length} 天训练
                  </T>
                  <T size={font.tiny} color={c.primary}>
                    {anchor} 至 {weeklyEnd} · 每周{' '}
                    {weekdays.length
                      ? weekdays.map((d) => `周${WEEKDAY_CN[d - 1]}`).join('、')
                      : '未选择'}
                  </T>
                </View>
              </Card>
            ) : null}

            <Card style={{ gap: 4 }}>
              <Row style={{ justifyContent: 'space-between' }}>
                <T size={font.small} color={c.textSecondary}>
                  本次将添加
                </T>
                <T size={font.body} weight="600">
                  {previewDates.length} 天 · {workoutVolume(draft)}
                </T>
              </Row>
            </Card>
          </>
        ) : null}

        <Button
          title={saving ? '保存中…' : isEdit ? '保存修改' : `添加到日历（${previewDates.length} 天）`}
          icon="checkmark"
          disabled={saving}
          onPress={onSave}
        />
        {isEdit ? (
          editEvent?.status === 'pending' ? (
            <Button title="删除这场训练" variant="ghost" onPress={onDelete} />
          ) : (
            <T size={font.tiny} color={c.textMuted} style={{ textAlign: 'center' }}>
              已完成的训练不能删除；如需删除，请先在计划详情点「重置」。
            </T>
          )
        ) : null}
        <T size={font.tiny} color={c.textMuted} style={{ textAlign: 'center' }}>
          提示：同一天可以安排多场训练
        </T>
      </Screen>
    </>
  );
}