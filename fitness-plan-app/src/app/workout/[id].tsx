import { isSilent } from '@/lib/planning';
import { useProductScreen } from '@/lib/product';
import { Ionicons } from '@expo/vector-icons';
import { useKeepAwake } from 'expo-keep-awake';
import * as Haptics from 'expo-haptics';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform, Vibration, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { KeyboardScroll, KeyboardViewport } from '@/components/KeyboardViewport';
import { GlassScene } from '@/components/GlassDecor';

import {
  Badge,
  Button,
  Card,
  Divider,
  EmptyState,
  IconButton,
  Row,
  Stepper,
  T,
  TextField,
} from '@/components/ui';
import { WeightField } from '@/components/WeightField';
import { advanceClock, afterWork, elapsedMs, startWork, toggleClockPause, type TrainingClock } from '@/lib/trainingClock';
import { deriveEventStatus, materializedActuals } from '@/lib/analysis';
import { clockText, secondsText } from '@/lib/date';
import { useApp } from '@/lib/store';
import type { ActualEntry, EventStatus, ExerciseItem } from '@/lib/types';
import { font, space, useColors } from '@/theme';



function buzz(kind: 'set' | 'rest' | 'done') {
  if (Platform.OS === 'web') return;
  try {
    if (kind === 'set') {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    } else if (kind === 'rest') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      Vibration.vibrate([0, 180, 90, 180]);
    } else {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      Vibration.vibrate([0, 250, 120, 250, 120, 400]);
    }
  } catch {
    // ignore
  }
}

function blankActual(item: ExerciseItem): ActualEntry {
  return {
    sets: 0,
    ...(item.mode === 'reps' ? { reps: item.reps } : {}),
    ...(item.weightKg !== undefined ? { weightKg: item.weightKg } : {}),
    ...(item.mode === 'time' ? { seconds: 0 } : {}),
  };
}

export default function RecordScreen() {
  useProductScreen('workout_open');
  useKeepAwake();
  const c = useColors();
  const router = useRouter();
  const { id, item: itemParam } = useLocalSearchParams<{ id: string; item?: string }>();
  const { data, completeEvent, markWorkoutStarted, setItemActual } = useApp();
  const event = data.events.find((e) => e.id === id);
  const workout = event?.workout;

  const items = workout?.items ?? [];
  const focusItem = itemParam ? items.find((i) => i.id === itemParam) : undefined;
  const shownItems = focusItem ? [focusItem] : items;
  const totalSets = useMemo(() => items.reduce((s, i) => s + i.sets, 0), [items]);

  const [draft, setDraft] = useState<Record<string, ActualEntry>>(() =>
    event ? materializedActuals(event) : {}
  );
  const [clock, setClock] = useState<TrainingClock | null>(null);
  const clockRef = useRef<TrainingClock | null>(null);
  const [now, setNow] = useState(Date.now);
  const [nameDraft, setNameDraft] = useState<string>();
  const draftRef = useRef(draft);

  const updateDraft = useCallback((update: (items: Record<string, ActualEntry>) => Record<string, ActualEntry>) => {
    const next = update(draftRef.current);
    draftRef.current = next;
    setDraft(next);
  }, []);

  const showClock = useCallback((next: TrainingClock | null, at: number) => {
    clockRef.current = next;
    setClock(next);
    setNow(at);
  }, []);

  const recordSets = useCallback((item: ExerciseItem, seconds: number[]) => {
    if (!seconds.length) return;
    updateDraft((previous) => {
      const actual = previous[item.id] ?? blankActual(item);
      const added = seconds.slice(0, Math.max(0, item.sets - actual.sets));
      return { ...previous, [item.id]: {
        ...actual, sets: actual.sets + added.length,
        ...(item.mode === 'time' || actual.sets === 0 || actual.seconds !== undefined
          ? { seconds: (actual.seconds ?? 0) + added.reduce((sum, value) => sum + value, 0) }
          : {}),
      } };
    });
  }, [updateDraft]);

  const tick = useCallback((at = Date.now()) => {
    if (!focusItem || !clockRef.current) return;
    const previous = clockRef.current;
    const result = advanceClock(previous, focusItem, at);
    recordSets(focusItem, result.completedSeconds);
    showClock(result.clock, at);
    if (result.completedSeconds.length && AppState.currentState === 'active') {
      buzz(result.clock ? 'set' : 'done');
    }
  }, [focusItem, recordSets, showClock]);

  const phase = clock?.phase ?? 'idle';
  const paused = clock?.pausedAt !== undefined;
  const setNo = clock?.set ?? 1;
  const focusDone = focusItem ? Math.min(draft[focusItem.id]?.sets ?? 0, focusItem.sets) : 0;
  const focusComplete = !!focusItem && focusDone >= focusItem.sets;
  const workSeconds = clock?.phase === 'work' ? Math.floor(elapsedMs(clock, now) / 1000) : 0;
  const elapsed = clock?.phase === 'work' && focusItem?.mode === 'time'
    ? Math.max(0, focusItem.targetSec - workSeconds) : workSeconds;
  const restRemaining = clock?.phase === 'rest' ? Math.ceil(Math.max(0, (clock.restMs ?? 0) - elapsedMs(clock, now)) / 1000) : 0;

  const startItem = () => {
    if (!focusItem || focusComplete) return;
    const at = Date.now();
    if (event) markWorkoutStarted(event.id);
    showClock(startWork(focusDone + 1, at), at);
  };

  const startNextSet = () => {
    const current = clockRef.current;
    if (!current || current.phase !== 'rest') return;
    const at = Date.now();
    if (event) markWorkoutStarted(event.id);
    showClock(startWork(current.set + 1, at), at);
  };

  const finishSet = () => {
    const current = clockRef.current;
    if (!focusItem || !current || current.phase !== 'work') return;
    const at = Date.now();
    const seconds = Math.max(1, Math.round(elapsedMs(current, at) / 1000));
    recordSets(focusItem, [focusItem.mode === 'time' ? Math.min(seconds, focusItem.targetSec) : seconds]);
    const next = afterWork(current, focusItem, at);
    showClock(next, at);
    buzz(!next ? 'done' : next.phase === 'rest' ? 'rest' : 'set');
  };

  const togglePause = () => {
    const at = Date.now();
    tick(at);
    const current = clockRef.current;
    if (current?.phase === 'work') showClock(toggleClockPause(current, at), at);
  };

  const extendRest = () => {
    const at = Date.now();
    tick(at);
    const current = clockRef.current;
    if (current?.phase === 'rest') showClock({ ...current, restMs: (current.restMs ?? 0) + 30_000 }, at);
  };

  useEffect(() => {
    if (phase === 'idle' || paused) return;
    const timer = setInterval(() => tick(), 250);
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') tick();
    });
    return () => {
      clearInterval(timer);
      listener.remove();
    };
  }, [phase, paused, tick]);

  const updateActual = (item: ExerciseItem, patch: Partial<ActualEntry>) => {
    updateDraft((prev) => ({ ...prev, [item.id]: { ...(prev[item.id] ?? blankActual(item)), ...patch } }));
  };

  const buildDraftActuals = (): Record<string, ActualEntry> | undefined => {
    const out: Record<string, ActualEntry> = {};
    for (const item of items) {
      const d = draftRef.current[item.id];
      const sets = Math.min(Math.max(d?.sets ?? 0, 0), item.sets);
      if (sets <= 0) continue;
      const weight = d?.weightKg ?? item.weightKg;
      out[item.id] = {
        sets,
        ...(item.mode === 'reps'
          ? { reps: d?.reps && d.reps > 0 ? d.reps : item.reps }
          : {}),
        ...(weight !== undefined ? { weightKg: weight } : {}),
        ...(d?.seconds !== undefined ? { seconds: d.seconds } : {}),
      };
    }
    return Object.keys(out).length ? out : undefined;
  };

  const activeGoal = event && data.planning.find(goal => goal.status === 'active' && goal.eventIds.includes(event.id));
  const save = (feedback = false) => {
    if (!event) return;
    tick();
    if (focusItem) {
      const d = draftRef.current[focusItem.id];
      const sets = Math.min(Math.max(d?.sets ?? 0, 0), focusItem.sets);
      setItemActual(
        event.id,
        focusItem.id,
        sets > 0 ? { ...(d ?? blankActual(focusItem)), sets } : undefined,
        nameDraft?.trim() || undefined
      );
      router.back();
      return;
    }
    const actuals = buildDraftActuals();
    const nextStatus: EventStatus = actuals
      ? deriveEventStatus({ ...event, status: 'pending', actuals })
      : 'skipped';
    completeEvent(event.id, { status: nextStatus, actuals });
    if (feedback && activeGoal) {
      router.replace({ pathname: '/replan/[id]', params: { id: activeGoal.id, eventId: event.id,
        kind: nextStatus === 'partial' ? 'partial' : nextStatus === 'skipped' ? 'missed' : 'fatigue' } });
    } else router.back();
  };

  const completedSets = useMemo(
    () => Object.values(draft).reduce((s, a) => s + a.sets, 0),
    [draft]
  );

  if (event && event.status !== 'done' && isSilent(event.id, data.planning)) {
    return <View style={{ flex: 1, padding: 24 }}><T>这个训练目标已暂停。恢复目标后可以继续训练。</T></View>;
  }

  if (!event || !workout) {
    return (
      <GlassScene style={{ flex: 1 }}>
      <SafeAreaView style={{ flex: 1 }} edges={['top', 'bottom']}>
        <EmptyState
          icon="alert-circle-outline"
          title="找不到这场训练"
          hint="它可能已经被删除。"
          action={<Button title="返回" variant="secondary" onPress={() => router.back()} />}
        />
      </SafeAreaView>
    </GlassScene>
    );
  }

  return (
    <GlassScene style={{ flex: 1 }}>
      <SafeAreaView style={{ flex: 1 }} edges={['top', 'bottom']}>
      <KeyboardViewport>
      <KeyboardScroll
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 40 }}>
        <Row style={{ justifyContent: 'space-between' }}>
          <IconButton name="close" size={24} onPress={() => router.back()} />
          <T size={font.h3} weight="600">
            填写实际完成
          </T>
          <View style={{ width: 36 }} />
        </Row>

        {focusItem ? (
          <Card style={{ gap: 6 }}>
            <Row style={{ justifyContent: 'space-between' }}>
              <T size={font.body} weight="600" numberOfLines={1} style={{ flex: 1 }}>
                {nameDraft?.trim() || focusItem.action}
              </T>
              <Badge
                label={focusComplete ? '已完成' : `${focusDone}/${focusItem.sets} 组`}
                tone={focusComplete ? 'success' : focusDone > 0 ? 'warning' : 'neutral'}
              />
            </Row>
            <T size={font.tiny} color={c.textSecondary}>
              {workout.name} · 计划 {focusItem.sets} 组
              {focusItem.mode === 'reps'
                ? ` × ${focusItem.reps} 次`
                : ` × ${secondsText(focusItem.targetSec)}`}
              {focusItem.weightKg ? ` · ${focusItem.weightKg} kg` : ''}
            </T>
          </Card>
        ) : (
          <T size={font.small} color={c.textSecondary}>
            按动作填写实际完成量；每个动作填满计划组数即为完成，少填记为部分完成。
          </T>
        )}

        {focusItem ? (
          <TextField label="动作名称" accessibilityLabel="动作名称" value={nameDraft ?? focusItem.action}
            maxLength={255} onChangeText={setNameDraft} />
        ) : null}

        {focusItem ? (
          <Card style={{ gap: space.sm, alignItems: 'center', paddingVertical: space.xl }}>
            <Row style={{ justifyContent: 'space-between', width: '100%' }}>
              <T size={font.tiny} color={c.textMuted}>
                {focusComplete
                  ? '本动作已完成'
                  : phase === 'rest'
                    ? '组间休息'
                    : phase === 'work'
                      ? `第 ${setNo} / ${focusItem.sets} 组`
                      : `下一组：第 ${focusDone + 1} / ${focusItem.sets} 组`}
              </T>
              {((draft[focusItem.id]?.seconds ?? 0) + workSeconds) > 0 ? (
                <T size={font.tiny} color={c.textMuted}>
                  本动作用时 {clockText((draft[focusItem.id]?.seconds ?? 0) + workSeconds)}
                </T>
              ) : null}
            </Row>

            <T
              size={52}
              weight="700"
              color={paused ? c.textMuted : phase === 'rest' ? c.warning : c.text}
              style={{ fontVariant: ['tabular-nums'], marginVertical: 4 }}>
              {phase === 'rest' ? clockText(restRemaining) : clockText(elapsed)}
            </T>
            <T size={font.tiny} color={c.textSecondary}>
              {paused
                ? '已暂停'
                : phase === 'rest'
                  ? '休息中'
                  : phase === 'work'
                    ? focusItem.mode === 'time'
                      ? '倒计时'
                      : '计时中'
                    : focusItem.mode === 'time'
                      ? `倒计时 ${secondsText(focusItem.targetSec)}`
                      : '点开始按钮计时'}
            </T>

            {phase === 'work' ? (
              <Row gap={space.sm} style={{ width: '100%', marginTop: 4 }}>
                <Button
                  title="完成本组"
                  icon="checkmark"
                  style={{ flex: 1 }}
                  onPress={finishSet}
                />
                <Button
                  title={paused ? '继续' : '暂停'}
                  variant="secondary"
                  style={{ flex: 1 }}
                  onPress={togglePause}
                />
              </Row>
            ) : phase === 'rest' ? (
              <Row gap={space.sm} style={{ width: '100%', marginTop: 4 }}>
                <Button
                  title="跳过休息"
                  variant="secondary"
                  style={{ flex: 1 }}
                  onPress={startNextSet}
                />
                <Button
                  title="+30 秒"
                  variant="ghost"
                  style={{ flex: 1 }}
                  onPress={extendRest}
                />
              </Row>
            ) : (
              <Button
                title={focusComplete ? '已完成' : '开始计时'}
                icon="play"
                style={{ width: '100%', marginTop: 4 }}
                disabled={focusComplete}
                onPress={startItem}
              />
            )}
          </Card>
        ) : null}

        <Card style={{ gap: space.sm }}>
          <Row style={{ justifyContent: 'space-between' }}>
            <T size={font.small} color={c.textSecondary}>
              完成组数
            </T>
            <T size={font.body} weight="600">
              {focusItem
                ? `${focusDone} / ${focusItem.sets}`
                : `${completedSets} / ${totalSets}`}
            </T>
          </Row>
        </Card>

        {shownItems.map((item) => {
          const d = draft[item.id] ?? blankActual(item);
          const itemComplete = (d.sets ?? 0) >= item.sets;
          return (
            <Card key={item.id} style={{ gap: space.sm, borderColor: itemComplete ? c.success : c.border }}>
              <Row style={{ justifyContent: 'space-between' }}>
                <T size={font.body} weight="600" numberOfLines={1} style={{ flex: 1 }}>
                  {item.action}
                </T>
                {itemComplete ? (
                  <Ionicons name="checkmark-circle" size={18} color={c.success} />
                ) : (
                  <T size={font.tiny} color={c.textMuted}>
                    计划 {item.sets} 组
                  </T>
                )}
              </Row>
              <Stepper
                label="完成组数"
                value={d.sets}
                min={0}
                max={item.sets}
                suffix="组"
                onChange={(v) => updateActual(item, { sets: v })}
              />
              <Divider />
              <Row gap={space.sm} style={{ alignItems: 'flex-end' }}>
                {item.mode === 'reps' ? (
                  <TextField
                    label="每组次数"
                    value={d.reps !== undefined ? String(d.reps) : ''}
                    keyboardType="number-pad"
                    onChangeText={(v) => updateActual(item, { reps: Number(v.replace(/[^\d]/g, '')) || 0 })}
                    style={{ flex: 1 }}
                  />
                ) : (
                  <TextField
                    label="实际用时（秒）"
                    value={d.seconds !== undefined ? String(Math.round(d.seconds)) : ''}
                    keyboardType="number-pad"
                    onChangeText={(v) => updateActual(item, { seconds: Number(v.replace(/[^\d]/g, '')) || 0 })}
                    style={{ flex: 1 }}
                  />
                )}
                <WeightField label="实际重量" value={d.weightKg} style={{ flex: 1 }}
                  onChange={(weightKg) => updateActual(item, { weightKg })} />
              </Row>
              {item.mode === 'time' && d.seconds ? (
                <T
                  size={font.tiny}
                  color={d.seconds >= item.targetSec * Math.max(1, d.sets) ? c.success : c.warning}>
                  目标 {secondsText(item.targetSec * Math.max(1, d.sets))} · 实际{' '}
                  {secondsText(d.seconds)}
                </T>
              ) : null}
            </Card>
          );
        })}

        <Button title="保存记录" icon="checkmark" onPress={() => save()} />
        {activeGoal && !focusItem ? <Button title="保存并提交训练反馈" variant="secondary" onPress={() => save(true)} /> : null}
      </KeyboardScroll>
      </KeyboardViewport>
    </SafeAreaView>
    </GlassScene>
  );
}