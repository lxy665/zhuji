import { isSilent } from '@/lib/planning';
import { estimateTrainingKcal, roundEnergy } from '@/lib/trainingEnergy';
import { errorMessage } from '@/lib/errors';
import { GlassHighlight } from '@/components/GlassDecor';
import { Ionicons } from '@expo/vector-icons';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import React from 'react';
import { Pressable, View } from 'react-native';

import {
  Badge,
  Button,
  Card,
  Chip,
  Divider,
  EmptyState,
  Row,
  Screen,
  SectionHeader,
  T,
} from '@/components/ui';
import { actualFor, eventDurationSec, eventProgress, isFinished, itemStatusFor } from '@/lib/analysis';
import { statusText, statusTone } from '@/components/EventCard';
import {
  clockText,
  formatDateFull,
  formatDateWithWeek,
  minutesText,
  secondsText,
} from '@/lib/date';
import { confirmDialog, notify } from '@/lib/dialog';
import { shareTextFile } from '@/lib/files';
import { buildFitplan } from '@/lib/fitplan';
import { useApp } from '@/lib/store';
import type { EventStatus } from '@/lib/types';
import { font, radius, space, useColors } from '@/theme';

export default function PlanDetailScreen() {
  const c = useColors();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, energyCodes, toggleEvent, deleteEvent, setEventStatus, toggleItemDone } = useApp();
  const event = data.events.find((e) => e.id === id);

  if (event && event.status !== 'done' && isSilent(event.id, data.planning)) {
    return <Screen><T>这个训练目标已暂停。恢复目标后可以继续训练。</T></Screen>;
  }

  if (!event) {
    return (
      <>
        <Stack.Screen options={{ title: '计划详情' }} />
        <Screen>
          <EmptyState
            icon="alert-circle-outline"
            title="找不到这场训练"
            hint="它可能已经被删除。"
            action={<Button title="返回" variant="secondary" onPress={() => router.back()} />}
          />
        </Screen>
      </>
    );
  }

  const w = event.workout;
  const totalSets = w.items.reduce((s, i) => s + i.sets, 0);
  const progress = eventProgress(event);
  const durationSec = eventDurationSec(event);
  const kcal = roundEnergy(estimateTrainingKcal(event, data.settings.body, energyCodes));
  const statusOptions: EventStatus[] = ['pending', 'done', 'skipped'];

  const onDelete = async () => {
    const ok = await confirmDialog('删除这场训练', `确定删除「${w.name}」吗？此操作不可撤销。`);
    if (!ok) return;
    deleteEvent(event.id);
    router.back();
  };

  const onExport = async () => {
    try {
      const text = buildFitplan([w], [{ date: event.date, workoutName: w.name }], w.name);
      const safe = w.name.replace(/[\\/:*?"<>|]/g, '_');
      const r = await shareTextFile(`${safe}.fitplan`, text, 'application/json');
      if (r === 'downloaded') notify('已下载', `${safe}.fitplan 已保存`);
    } catch (e) {
      notify('导出失败', errorMessage(e));
    }
  };

  return (
    <>
      <Stack.Screen options={{ title: '计划详情' }} />
      <Screen contentStyle={{ gap: space.md }}>
        <Card style={{ gap: space.sm }}>
          <Row style={{ justifyContent: 'space-between' }}>
            <T size={font.small} color={c.textSecondary}>
              {formatDateFull(event.date)}
            </T>
            <Badge
              label={statusText(event.status)}
              tone={statusTone(event.status)}
            />
          </Row>
          <T size={font.h2} weight="700">
            {w.name}
          </T>
          <T size={font.small} color={c.textSecondary}>
            {formatDateWithWeek(event.date)} · {w.startTime} 开始 · 预计 {minutesText(w.durationMin)}
          </T>
          <T size={font.small} color={c.textSecondary}>
            {w.items.length} 个动作 · 共 {totalSets} 组
          </T>

          <Row gap={space.sm} style={{ marginTop: 4 }}>
            <Button
              title={event.status === 'done' ? '取消完成' : '标记完成'}
              variant="secondary"
              icon={event.status === 'done' ? 'close-circle-outline' : 'checkmark-circle-outline'}
              style={{ flex: 1 }}
              onPress={() => toggleEvent(event.id)}
            />
          </Row>
          <Row gap={space.sm}>
            <Button
              title="编辑内容"
              variant="ghost"
              icon="create-outline"
              style={{ flex: 1 }}
              onPress={() => router.push({ pathname: '/plan/new', params: { eventId: event.id } })}
            />
            <Button
              title="导出 .fitplan"
              variant="ghost"
              icon="share-outline"
              style={{ flex: 1 }}
              onPress={onExport}
            />
          </Row>
        </Card>

        <SectionHeader title="完成状态" subtitle="完成情况按动作记录，整场状态会自动汇总" />
        <Card style={{ gap: space.sm }}>
          <Row gap={6} style={{ flexWrap: 'wrap' }}>
            {statusOptions.map((s) => (
              <Chip
                key={s}
                label={s === 'pending' ? '重置' : statusText(s)}
                active={event.status === s}
                onPress={() => setEventStatus(event.id, s)}
              />
            ))}
          </Row>
          <T size={font.tiny} color={c.textMuted}>
            点下方动作右侧的圆圈可标记该动作完成，点动作本身可填写实际组数、次数和重量。
          </T>
          {isFinished(event) ? (
            <T size={font.small} color={c.textSecondary}>
              完成 {progress.done} / {progress.total} 组 · 实际用时 {clockText(durationSec)} · 约 {kcal}{' '}
              kcal
            </T>
          ) : null}
          {event.completedAt && event.status !== 'pending' ? (
            <T size={font.tiny} color={c.textMuted}>
              记录于 {new Date(event.completedAt).toLocaleString('zh-CN')}
            </T>
          ) : null}
        </Card>

        {isFinished(event) && (event.actuals || event.status === 'done') ? (
          <Card style={{ gap: space.sm }}>
            <T size={font.h3} weight="600">
              实际完成
            </T>
            {w.items.map((item, i) => {
              const act = actualFor(event, item);
              return (
                <View key={item.id} style={{ gap: 3 }}>
                  {i > 0 ? <Divider style={{ marginBottom: 6 }} /> : null}
                  <T size={font.small} weight="500" numberOfLines={1}>
                    {item.action}
                  </T>
                  <T size={font.tiny} color={c.textSecondary}>
                    计划 {item.sets} 组
                    {item.mode === 'reps' ? ` × ${item.reps} 次` : ` × ${secondsText(item.targetSec)}`}
                    {item.weightKg ? ` · ${item.weightKg} kg` : ''}
                  </T>
                  <T size={font.tiny} color={act ? c.success : c.textMuted}>
                    实际 {act?.sets ?? 0} 组
                    {act?.reps ? ` × ${act.reps} 次` : ''}
                    {act?.weightKg ? ` · ${act.weightKg} kg` : ''}
                    {act?.seconds && item.mode === 'time'
                      ? ` · ${secondsText(act.seconds)}（目标 ${secondsText(item.targetSec)}）`
                      : ''}
                  </T>
                </View>
              );
            })}
          </Card>
        ) : null}

        <T size={font.h3} weight="600" style={{ marginTop: 4 }}>
          具体项目
        </T>

        {w.items.map((item, i) => {
          const st = itemStatusFor(event, item);
          const act = actualFor(event, item);
          const actWeight = act?.weightKg ?? item.weightKg;
          return (
          <Pressable
            key={item.id}
            onPress={() => router.push(`/workout/${event.id}?item=${item.id}`)}
            style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}>
          <Card style={{ gap: space.sm, padding: space.md }}>
            <Row style={{ justifyContent: 'space-between' }}>
              <Row gap={8} style={{ flex: 1 }}>
                <View
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 13,
                    backgroundColor: c.primarySoft,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}>
                  <T size={font.tiny} weight="700" color={c.primary}>
                    {i + 1}
                  </T>
                </View>
                <T size={font.body} weight="600" numberOfLines={1} style={{ flex: 1 }}>
                  {item.action}
                </T>
              </Row>
              {item.mode === 'time' ? <Badge label="计时" tone="neutral" /> : null}
              <Pressable
                onPress={() => toggleItemDone(event.id, item.id)}
                hitSlop={8}
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 14,
                  borderWidth: 1.5,
                  borderColor:
                    st === 'done' ? c.success : st === 'partial' ? c.warning : c.border,
                  backgroundColor:
                    st === 'done' ? c.glass.optics ? '#52B28954' : c.success : st === 'partial' ? c.warningSoft : c.glass.optics ? c.glass.surface : 'transparent',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}>
                {c.glass.optics ? <GlassHighlight pill strong={st === 'done'} /> : null}
                {st === 'done' ? (
                  <Ionicons name="checkmark" size={17} color={c.glass.optics ? c.success : '#fff'} />
                ) : st === 'partial' ? (
                  <T size={font.tiny} weight="700" color={c.warning}>
                    半
                  </T>
                ) : st === 'skipped' ? (
                  <Ionicons name="remove" size={16} color={c.textMuted} />
                ) : null}
              </Pressable>
            </Row>

            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                gap: 6,
              }}>
              <View style={{ backgroundColor: c.cardAlt, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 6 }}>
                <T size={font.small} weight="600">
                  {item.sets} 组
                </T>
              </View>
              <View style={{ backgroundColor: c.cardAlt, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 6 }}>
                <T size={font.small} weight="600">
                  {item.mode === 'time' ? `每组 ${secondsText(item.targetSec)}` : `每组 ${item.reps} 次`}
                </T>
              </View>
              <View style={{ backgroundColor: c.cardAlt, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 6 }}>
                <T size={font.small} color={c.textSecondary}>
                  目标 {secondsText(item.targetSec)}
                </T>
              </View>
              <View style={{ backgroundColor: c.cardAlt, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 6 }}>
                <T size={font.small} color={c.textSecondary}>
                  间歇 {secondsText(item.restSec)}
                </T>
              </View>
              {item.weightKg ? (
                <View style={{ backgroundColor: c.warningSoft, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 6 }}>
                  <T size={font.small} weight="600" color={c.warning}>
                    {item.weightKg} kg
                  </T>
                </View>
              ) : null}
              {act && act.sets > 0 ? (
                <View style={{ backgroundColor: c.primarySoft, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 6 }}>
                  <T size={font.small} weight="600" color={c.primary}>
                    实际 {act.sets} 组
                    {item.mode === 'reps' ? ` × ${act.reps ?? item.reps} 次` : ''}
                    {actWeight ? ` · ${actWeight} kg` : ''}
                  </T>
                </View>
              ) : null}
            </View>

            {item.note ? (
              <>
                <Divider />
                <Row gap={6}>
                  <Ionicons name="document-text-outline" size={14} color={c.textMuted} />
                  <T size={font.tiny} color={c.textSecondary} style={{ flex: 1 }}>
                    {item.note}
                  </T>
                </Row>
              </>
            ) : null}
          </Card>
          </Pressable>
          );
        })}

        {event.status === 'pending' ? (
          <Button title="删除这场训练" variant="ghost" onPress={onDelete} />
        ) : (
          <T size={font.tiny} color={c.textMuted} style={{ textAlign: 'center' }}>
            已完成的训练不能删除；如需删除，请先点上方「重置」回到未开始。
          </T>
        )}
      </Screen>
    </>
  );
}