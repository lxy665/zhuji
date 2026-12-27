import { GlassHighlight } from './GlassDecor';
import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { actualFor, itemProgress, itemStatusFor } from '@/lib/analysis';
import { minutesText, secondsText } from '@/lib/date';
import type { EventStatus, PlanEvent } from '@/lib/types';
import { font, radius, space, useColors } from '@/theme';

import { Badge, T } from './ui';

export function statusTone(status: EventStatus): 'primary' | 'success' | 'warning' | 'neutral' {
  if (status === 'done') return 'success';
  if (status === 'partial') return 'warning';
  if (status === 'skipped') return 'neutral';
  return 'primary';
}

export function statusText(status: EventStatus): string {
  if (status === 'done') return '已完成';
  if (status === 'partial') return '部分完成';
  if (status === 'skipped') return '跳过';
  return '未开始';
}

function StatusDot({ status, onPress }: { status: EventStatus; onPress?: () => void }) {
  const c = useColors();
  const bg =
    status === 'done'
      ? c.glass.optics ? '#52B28954' : c.success
      : status === 'partial'
        ? c.warningSoft
        : status === 'skipped'
          ? c.glass.optics?.disabledFill ?? c.cardAlt
          : c.glass.optics ? c.glass.surface : 'transparent';
  const border =
    status === 'done' ? c.success : status === 'partial' ? c.warning : status === 'skipped' ? c.border : c.border;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: status === 'partial' ? 'mixed' : status === 'done' }}
      accessibilityLabel={statusText(status)}
      hitSlop={8}
      style={({ pressed }) => ({
        width: 30,
        height: 30,
        borderRadius: 15,
        borderWidth: 1.5,
        borderColor: border,
        backgroundColor: bg,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: pressed ? 0.6 : 1,
      })}>
      {c.glass.optics ? <GlassHighlight pill strong={status === 'done'} /> : null}
      {status === 'done' ? (
        <Ionicons name="checkmark" size={18} color={c.glass.optics ? c.success : '#fff'} />
      ) : status === 'partial' ? (
        <T size={font.tiny} weight="700" color={c.warning}>
          半
        </T>
      ) : status === 'skipped' ? (
        <Ionicons name="remove" size={17} color={c.textMuted} />
      ) : null}
    </Pressable>
  );
}

export function EventCard({
  event,
  onPress,
  onToggleItem,
  onItemPress,
  showDate,
}: {
  event: PlanEvent;
  onPress?: () => void;
  onToggleItem?: (itemId: string) => void;
  onItemPress?: (itemId: string) => void;
  showDate?: string;
}) {
  const c = useColors();
  const totalSets = event.workout.items.reduce((s, i) => s + i.sets, 0);
  const progress = itemProgress(event);
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        {
          backgroundColor: c.glass.optics ? c.glass.surface : c.card,
          borderRadius: radius.lg,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: c.glass.optics ? c.glass.edge : c.border,
          boxShadow: c.glass.optics ? `0px 4px 12px ${c.glass.shadow}24` : undefined,
          padding: space.md,
          gap: space.sm,
          opacity: pressed ? 0.85 : 1,
        },
      ]}>
      {c.glass.optics ? <GlassHighlight corner={radius.lg} /> : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <View style={{ alignItems: 'center', width: 52 }}>
          <T
            size={font.h3}
            weight="700"
            color={event.status === 'pending' ? c.primary : c.textMuted}>
            {event.workout.startTime}
          </T>
          <T size={font.tiny} color={c.textMuted}>
            {minutesText(event.workout.durationMin)}
          </T>
        </View>

        <View style={{ width: StyleSheet.hairlineWidth, alignSelf: 'stretch', backgroundColor: c.border }} />

        <View style={{ flex: 1, gap: 3 }}>
          <T
            size={font.body}
            weight="600"
            numberOfLines={1}
            style={
              event.status === 'done'
                ? { textDecorationLine: 'line-through', color: c.textMuted }
                : event.status === 'skipped'
                  ? { color: c.textMuted }
                  : undefined
            }>
            {event.workout.name}
          </T>
          <T size={font.small} color={c.textSecondary} numberOfLines={1}>
            {event.workout.items.length} 个动作 · {totalSets} 组 · {progress.done}/{progress.total} 动作完成
          </T>
          {showDate ? (
            <T size={font.tiny} color={c.textMuted}>
              {showDate}
            </T>
          ) : null}
        </View>

        <View style={{ alignItems: 'flex-end', gap: 4 }}>
          <Badge label={statusText(event.status)} tone={statusTone(event.status)} />
        </View>
      </View>

      <View style={{ gap: 2 }}>
        {event.workout.items.map((item, idx) => {
          const st = itemStatusFor(event, item);
          const act = actualFor(event, item);
          const weight = act?.weightKg ?? item.weightKg;
          const actReps = act?.reps && act.reps > 0 ? act.reps : item.reps;
          const detail =
            act && act.sets > 0
              ? item.mode === 'reps'
                ? `实际 ${act.sets}/${item.sets} 组 × ${actReps} 次${weight ? ` · ${weight} kg` : ''}`
                : `实际 ${act.sets}/${item.sets} 组${act.seconds ? ` · 共 ${secondsText(act.seconds)}` : ''}${weight ? ` · ${weight} kg` : ''}`
              : `计划 ${item.sets} 组${item.mode === 'reps' ? ` × ${item.reps} 次` : ` × ${secondsText(item.targetSec)}`}${weight ? ` · ${weight} kg` : ''}`;
          return (
            <Pressable
              key={item.id}
              onPress={() => onItemPress?.(item.id)}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                paddingVertical: 7,
                borderTopWidth: idx === 0 ? 0 : StyleSheet.hairlineWidth,
                borderTopColor: c.border,
                opacity: pressed ? 0.65 : 1,
              })}>
              <View
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 11,
                  backgroundColor: c.cardAlt,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}>
                <T size={10} weight="700" color={c.textMuted}>
                  {idx + 1}
                </T>
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <T
                  size={font.small}
                  weight="600"
                  numberOfLines={1}
                  key={st === 'done' ? 'done' : 'open'}
                  color={st === 'done' ? c.textMuted : undefined}
                  style={{ textDecorationLine: st === 'done' ? 'line-through' : 'none' }}>
                  {item.action}
                </T>
                <T size={font.tiny} color={act ? c.textSecondary : c.textMuted} numberOfLines={1}>
                  {detail}
                </T>
              </View>
              <View style={{ alignItems: 'center', gap: 2 }}>
                <StatusDot status={st} onPress={() => onToggleItem?.(item.id)} />
                <T
                  size={10}
                  weight="600"
                  color={
                    st === 'done'
                      ? c.success
                      : st === 'partial'
                        ? c.warning
                        : st === 'skipped'
                          ? c.textMuted
                          : c.primary
                  }>
                  {st === 'pending' ? '完成' : st === 'partial' ? '部分' : statusText(st)}
                </T>
              </View>
            </Pressable>
          );
        })}
      </View>
    </Pressable>
  );
}

export function EventRowCompact({ event, onPress }: { event: PlanEvent; onPress?: () => void }) {
  const c = useColors();
  const color =
    event.status === 'done'
      ? c.success
      : event.status === 'partial'
        ? c.warning
        : event.status === 'skipped'
          ? c.textMuted
          : c.primary;
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        paddingVertical: 8,
        paddingHorizontal: c.glass.optics ? 10 : undefined,
        backgroundColor: c.glass.optics ? c.glass.surface : undefined,
        borderRadius: c.glass.optics ? radius.pill : undefined,
        borderWidth: c.glass.optics ? 1 : 0,
        borderColor: c.glass.optics ? c.glass.edge : 'transparent',
        opacity: pressed ? 0.65 : 1,
      })}>
      {c.glass.optics ? <GlassHighlight pill /> : null}
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
      <T size={font.small} color={c.textSecondary} style={{ width: 46 }}>
        {event.workout.startTime}
      </T>
      <T size={font.small} style={{ flex: 1 }} numberOfLines={1}>
        {event.workout.name}
      </T>
      <T size={font.tiny} color={event.status === 'pending' ? c.textMuted : color}>
        {event.status === 'pending' ? `${event.workout.durationMin}分` : statusText(event.status)}
      </T>
    </Pressable>
  );
}