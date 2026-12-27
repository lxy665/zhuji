import { TimeField } from '@/components/DateTimeField';
import { WeightField } from './WeightField';
import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useState } from 'react';
import { useRevealField } from './KeyboardViewport';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import Animated, { FadeInDown, LinearTransition, ReduceMotion } from 'react-native-reanimated';

import { hhmmNow, normalizeHHMM, uid, validHHMM } from '@/lib/date';
import { BODY_PARTS } from '@/lib/library';
import { useApp } from '@/lib/store';
import type { ExerciseItem, ExerciseMode, LibraryEntry, Workout } from '@/lib/types';
import { font, radius, space, useColors } from '@/theme';

import { GlassHighlight } from './GlassDecor';
import { Button, Card, Chip, IconButton, Row, SectionHeader, T, TextField } from './ui';

export function emptyItem(mode: ExerciseMode = 'reps'): ExerciseItem {
  return {
    id: uid('item'),
    action: '',
    mode,
    sets: 3,
    ...(mode === 'reps' ? { reps: 10 } : {}),
    targetSec: mode === 'time' ? 60 : 40,
    restSec: 60,
  };
}

export function emptyWorkout(): Workout {
  return {
    id: uid('wk'),
    name: '',
    startTime: normalizeHHMM(hhmmNow(), '19:00'),
    durationMin: 60,
    items: [emptyItem()],
  };
}

export function validateWorkout(w: Workout): string | null {
  if (!w.name.trim()) return '请填写训练名称';
  if (!validHHMM(w.startTime)) return '请选择有效的开始时间';
  if (w.durationMin < 1) return '训练时长至少 1 分钟';
  if (w.items.length === 0) return '请至少添加一个动作';
  for (const [i, it] of w.items.entries()) {
    if (!it.action.trim()) return `第 ${i + 1} 个动作还没有名称`;
    if (it.sets < 1) return `「${it.action}」的组数至少为 1`;
    if (it.mode === 'reps' && (!it.reps || it.reps < 1)) return `「${it.action}」的每组次数至少为 1`;
    if (it.targetSec < 1) return `「${it.action}」的每组目标时间至少 1 秒`;
    if (it.restSec < 0) return `「${it.action}」的间歇时间不能为负数`;
  }
  return null;
}

export function workoutVolume(w: Workout): string {
  const sets = w.items.reduce((s, i) => s + i.sets, 0);
  return `${w.items.length} 个动作 · ${sets} 组`;
}

function NumberField({
  label,
  value,
  onChange,
  suffix,
  width = '48%',
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  suffix?: string;
  width?: string;
}) {
  const c = useColors();
  const [text, setText] = useState(String(value));
  const reveal = useRevealField();
  useEffect(() => {
    if (Number(text) !== value) setText(String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <View style={{ width: width as any }}>
      <T size={font.tiny} color={c.textSecondary} style={{ marginBottom: 4 }}>
        {label}
      </T>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          backgroundColor: c.glass.optics ? c.glass.strong : c.cardAlt,
          borderRadius: c.glass.optics ? radius.pill : radius.sm,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: c.border,
          paddingHorizontal: 10,
        }}>
        {c.glass.optics ? <GlassHighlight pill /> : null}
        <TextInput
          value={text}
          onFocus={reveal}
          onChangeText={(t) => {
            const clean = t.replace(/[^\d.]/g, '');
            setText(clean);
            if (clean !== '' && Number.isFinite(Number(clean))) onChange(Number(clean));
          }}
          onBlur={() => {
            if (text === '' || !Number.isFinite(Number(text))) setText(String(value));
          }}
          keyboardType="numeric"
          style={{ flex: 1, color: c.text, fontSize: font.body, paddingVertical: 9 }}
        />
        {suffix ? (
          <T size={font.tiny} color={c.textMuted}>
            {suffix}
          </T>
        ) : null}
      </View>
    </View>
  );
}

function ItemEditor({
  item,
  index,
  total,
  onChange,
  onRemove,
  onMove,
}: {
  item: ExerciseItem;
  index: number;
  total: number;
  onChange: (item: ExerciseItem) => void;
  onRemove: () => void;
  onMove: (dir: -1 | 1) => void;
}) {
  const c = useColors();
  const patch = (p: Partial<ExerciseItem>) => onChange({ ...item, ...p });
  return (
    <Card style={{ gap: space.md, padding: space.md }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <Row gap={8}>
          <View
            style={{
              width: 24,
              height: 24,
              borderRadius: 12,
              backgroundColor: c.primarySoft,
              alignItems: 'center',
              justifyContent: 'center',
            }}>
            <T size={font.tiny} weight="700" color={c.primary}>
              {index + 1}
            </T>
          </View>
          <T size={font.small} color={c.textSecondary}>
            动作 {index + 1} / {total}
          </T>
        </Row>
        <Row gap={0}>
          <IconButton
            name="chevron-up"
            size={18}
            disabled={index === 0}
            onPress={() => onMove(-1)}
            color={c.textSecondary}
          />
          <IconButton
            name="chevron-down"
            size={18}
            disabled={index === total - 1}
            onPress={() => onMove(1)}
            color={c.textSecondary}
          />
          <IconButton name="trash-outline" size={18} onPress={onRemove} color={c.danger} />
        </Row>
      </Row>

      <TextField
        value={item.action}
        onChangeText={(t) => patch({ action: t })}
        placeholder="动作名称，例如 杠铃卧推"
      />

      <View style={{ flexDirection: 'row', gap: 6 }}>
        {(['reps', 'time'] as ExerciseMode[]).map((m) => (
          <Chip
            key={m}
            label={m === 'reps' ? '按次数' : '按时间'}
            active={item.mode === m}
            onPress={() =>
              patch({
                mode: m,
                ...(m === 'reps' ? { reps: item.reps ?? 10 } : {}),
              })
            }
            style={{ flex: 1, alignItems: 'center' }}
          />
        ))}
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <NumberField label="组数" value={item.sets} onChange={(n) => patch({ sets: Math.max(1, Math.round(n)) })} />
        {item.mode === 'reps' ? (
          <NumberField
            label="每组次数"
            value={item.reps ?? 10}
            onChange={(n) => patch({ reps: Math.max(1, Math.round(n)) })}
            suffix="次"
          />
        ) : (
          <NumberField
            label="每组时长"
            value={item.targetSec}
            onChange={(n) => patch({ targetSec: Math.max(1, Math.round(n)) })}
            suffix="秒"
          />
        )}
        {item.mode === 'reps' ? (
          <NumberField
            label="每组用时"
            value={item.targetSec}
            onChange={(n) => patch({ targetSec: Math.max(1, Math.round(n)) })}
            suffix="秒"
          />
        ) : null}
        <NumberField
          label="组间间歇"
          value={item.restSec}
          onChange={(n) => patch({ restSec: Math.max(0, Math.round(n)) })}
          suffix="秒"
        />
        <WeightField label="重量（可选）" value={item.weightKg}
          onChange={(weightKg) => patch({ weightKg })} style={{ flexBasis: '46%', flexGrow: 1 }} />
      </View>

      <TextField
        value={item.note ?? ''}
        onChangeText={(t) => patch({ note: t || undefined })}
        placeholder="备注（可选），例如 最后一组力竭"
      />
    </Card>
  );
}

export function WorkoutEditor({
  value,
  onChange,
  hideTime = false,
}: {
  hideTime?: boolean;
  value: Workout;
  onChange: (w: Workout) => void;
}) {
  const c = useColors();
  const { data } = useApp();
  const [libraryOpen, setLibraryOpen] = useState(false);
  const patch = (p: Partial<Workout>) => onChange({ ...value, ...p });

  const addFromLibrary = (entry: LibraryEntry) => {
    const item: ExerciseItem = {
      id: uid('item'),
      action: entry.action,
      mode: entry.mode,
      sets: entry.sets,
      ...(entry.mode === 'reps' ? { reps: entry.reps ?? 10 } : {}),
      targetSec: entry.targetSec,
      restSec: entry.restSec,
    };
    patch({ items: [...value.items, item] });
  };

  const updateItem = (i: number, item: ExerciseItem) => {
    const items = [...value.items];
    items[i] = item;
    patch({ items });
  };

  const removeItem = (i: number) => {
    if (value.items.length <= 1) return;
    patch({ items: value.items.filter((_, idx) => idx !== i) });
  };

  const moveItem = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= value.items.length) return;
    const items = [...value.items];
    [items[i], items[j]] = [items[j], items[i]];
    patch({ items });
  };

  return (
    <View style={{ gap: space.md }}>
      <SectionHeader title="训练信息" />
      <Card style={{ gap: space.md }}>
        <TextField
          label="训练名称"
          value={value.name}
          onChangeText={(t) => patch({ name: t })}
          placeholder="例如 推 · 胸肩三头"
        />
        <Row gap={space.sm} style={{ alignItems: 'flex-end' }}>
          {!hideTime ? <View style={{ flex: 1 }}>
            <TimeField label="开始时间" value={value.startTime} onChange={startTime => patch({ startTime })} />
          </View> : null}
          <View style={{ flex: 1 }}>
            <NumberField
              label="预计时长"
              value={value.durationMin}
              onChange={(n) => patch({ durationMin: Math.max(1, Math.round(n)) })}
              suffix="分钟"
              width="100%"
            />
          </View>
        </Row>
        {!hideTime ? <T size={font.tiny} color={c.textMuted}>
          时间为 24 小时制，例如 07:30 或 19:30
        </T> : null}
      </Card>

      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: libraryOpen }}
        onPress={() => setLibraryOpen((v) => !v)}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          backgroundColor: c.glass.surface,
          borderRadius: radius.pill,
          borderWidth: 1,
          borderColor: c.glass.edge,
          paddingHorizontal: space.md,
          paddingVertical: 10,
          opacity: pressed ? 0.7 : 1,
        })}>
        <GlassHighlight pill />
        <Ionicons name="albums-outline" size={17} color={c.primary} />
        <View style={{ flex: 1 }}>
          <T size={font.body} weight="600">
            模板库
          </T>
          <T size={font.tiny} color={c.textSecondary}>
            {libraryOpen ? '按部位点选，即可加入一个动作' : `已收起 · ${data.library.length} 个常用动作`}
          </T>
        </View>
        <T size={font.tiny} color={c.primary}>
          {libraryOpen ? '收起' : '展开'}
        </T>
        <Ionicons name={libraryOpen ? 'chevron-up' : 'chevron-down'} size={16} color={c.textMuted} />
      </Pressable>
      {libraryOpen ? (
        <Animated.View
          layout={LinearTransition.duration(200).reduceMotion(ReduceMotion.System)}
          entering={FadeInDown.duration(160).reduceMotion(ReduceMotion.System)}
          style={{ gap: space.md }}>
          {BODY_PARTS.map((part) => {
            const entries = data.library.filter((e) => e.part === part.key);
            if (entries.length === 0) return null;
            return (
              <View key={part.key} style={{ gap: 6 }}>
                <T size={font.tiny} color={c.textSecondary}>
                  {part.label}
                </T>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                  {entries.map((a) => (
                    <Pressable
                      key={a.id}
                      onPress={() => addFromLibrary(a)}
                      style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4,
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        borderRadius: 999,
                        backgroundColor: c.glass.surface,
                        borderWidth: 1,
                        borderColor: c.glass.edge,
                        opacity: pressed ? 0.6 : 1,
                      })}>
                      {c.glass.optics ? <GlassHighlight pill /> : null}
                      <Ionicons name="add" size={14} color={c.primary} />
                      <T size={font.small}>{a.action}</T>
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            );
          })}
        </Animated.View>
      ) : null}

      <SectionHeader
        title="具体项目"
        subtitle={`${value.items.length} 个动作`}
        right={
          <Button
            title="添加动作"
            compact
            icon="add"
            variant="secondary"
            onPress={() => patch({ items: [...value.items, emptyItem()] })}
          />
        }
      />

      {value.items.map((item, i) => (
        <ItemEditor
          key={item.id}
          item={item}
          index={i}
          total={value.items.length}
          onChange={(it) => updateItem(i, it)}
          onRemove={() => removeItem(i)}
          onMove={(dir) => moveItem(i, dir)}
        />
      ))}
    </View>
  );
}