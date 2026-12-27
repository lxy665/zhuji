import { useProductScreen } from '@/lib/product';
import { GlassHighlight } from '@/components/GlassDecor';
import { Ionicons } from '@expo/vector-icons';
import { Stack, usePreventRemove, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, View } from 'react-native';

import {
  Button,
  Card,
  Divider,
  IconButton,
  Row,
  Screen,
  SectionHeader,
  T,
  TextField,
} from '@/components/ui';
import { uid } from '@/lib/date';
import { confirmDialog, notify } from '@/lib/dialog';
import { BODY_PARTS } from '@/lib/library';
import { useApp } from '@/lib/store';
import type { BodyPart, LibraryEntry } from '@/lib/types';
import { font, space, useColors } from '@/theme';

const PART_ICONS: Record<BodyPart, keyof typeof Ionicons.glyphMap> = {
  back: 'body-outline',
  chest: 'heart-outline',
  shoulders: 'barbell-outline',
  arms: 'fitness-outline',
  legs: 'walk-outline',
  core: 'ellipse-outline',
};

function entryMeta(e: LibraryEntry): string {
  const amount =
    e.mode === 'reps'
      ? `${e.sets} 组 × ${e.reps ?? 10} 次`
      : `${e.sets} 组 × ${e.targetSec} 秒`;
  return e.restSec > 0 ? `${amount} · 间歇 ${e.restSec} 秒` : amount;
}

function intOr(v: string, fallback: number): number {
  const n = Number.parseInt(v.replace(/[^\d]/g, ''), 10);
  return Number.isFinite(n) ? n : fallback;
}

interface EditForm {
  action: string;
  sets: string;
  reps: string;
  restSec: string;
}

export default function LibraryScreen() {
  useProductScreen('library_open');
  const c = useColors();
  const router = useRouter();
  const { data, addLibraryEntry, updateLibraryEntry, deleteLibraryEntry, resetLibrary } = useApp();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [form, setForm] = useState<EditForm>({ action: '', sets: '', reps: '', restSec: '' });

  const openInPlan = (part: BodyPart, action?: string) => {
    router.push({
      pathname: '/plan/new',
      params: action ? { library: part, action } : { library: part },
    });
  };

  const startEdit = (e: LibraryEntry) => {
    setEditingId(e.id);
    setForm({
      action: e.action,
      sets: String(e.sets),
      reps: String(e.reps ?? 10),
      restSec: String(e.restSec),
    });
  };

  const startCreate = (part: BodyPart) => {
    const entry: LibraryEntry = {
      id: uid('lib'),
      part,
      action: '新动作',
      mode: 'reps',
      sets: 3,
      reps: 12,
      targetSec: 30,
      restSec: 60,
    };
    addLibraryEntry(entry);
    setDraftId(entry.id);
    setEditingId(entry.id);
    setForm({ action: '', sets: '3', reps: '12', restSec: '60' });
  };

  const cancelEdit = () => {
    if (draftId && editingId === draftId) {
      deleteLibraryEntry(draftId);
      setDraftId(null);
    }
    setEditingId(null);
  };

  usePreventRemove(!!editingId, cancelEdit);

  const saveEdit = (entry: LibraryEntry) => {
    const action = form.action.trim();
    if (!action) {
      notify('还不能保存', '动作名称不能为空');
      return;
    }
    const sets = Math.max(1, intOr(form.sets, entry.sets));
    const restSec = Math.max(0, intOr(form.restSec, entry.restSec));
    const next: LibraryEntry = { ...entry, action, sets, restSec };
    if (entry.mode === 'reps') next.reps = Math.max(1, intOr(form.reps, entry.reps ?? 10));
    updateLibraryEntry(next);
    if (draftId === entry.id) setDraftId(null);
    setEditingId(null);
    notify('已保存', `「${action}」已更新`);
  };

  const removeEntry = async (e: LibraryEntry) => {
    const ok = await confirmDialog(
      '删除动作',
      `确定从模板库删除「${e.action}」吗？已加入的训练计划不受影响。`
    );
    if (!ok) return;
    if (editingId === e.id) setEditingId(null);
    if (draftId === e.id) setDraftId(null);
    deleteLibraryEntry(e.id);
  };

  const onReset = async () => {
    const ok = await confirmDialog(
      '恢复默认模板库',
      '会恢复全部默认动作，并覆盖你对模板库的修改和删除。确定继续吗？'
    );
    if (!ok) return;
    resetLibrary();
    setEditingId(null);
    notify('已恢复', '模板库已回到默认内容');
  };

  const renderEditor = (entry: LibraryEntry) => (
    <View style={{ padding: space.lg, gap: space.sm }}>
      <TextField
        label="动作名称"
        value={form.action}
        onChangeText={(v) => setForm({ ...form, action: v })}
        autoCapitalize="none"
      />
      <Row gap={space.sm}>
        <TextField
          label="组数"
          value={form.sets}
          keyboardType="number-pad"
          onChangeText={(v) => setForm({ ...form, sets: v })}
          style={{ flex: 1 }}
        />
        {entry.mode === 'reps' ? (
          <TextField
            label="每组次数"
            value={form.reps}
            keyboardType="number-pad"
            onChangeText={(v) => setForm({ ...form, reps: v })}
            style={{ flex: 1 }}
          />
        ) : null}
        <TextField
          label="间歇（秒）"
          value={form.restSec}
          keyboardType="number-pad"
          onChangeText={(v) => setForm({ ...form, restSec: v })}
          style={{ flex: 1 }}
        />
      </Row>
      <Row gap={space.sm}>
        <Button title="保存修改" compact style={{ flex: 1 }} onPress={() => saveEdit(entry)} />
        <Button
          title="取消"
          compact
          variant="ghost"
          style={{ flex: 1 }}
          onPress={cancelEdit}
        />
      </Row>
    </View>
  );

  return (
    <>
      <Stack.Screen options={{ title: '模板库' }} />
      <Screen contentStyle={{ gap: space.md }}>
        <Card style={{ gap: 4 }}>
          <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <T size={font.h3} weight="700">
              模板库
            </T>
            <Button title="恢复默认" compact variant="ghost" onPress={onReset} />
          </Row>
          <T size={font.small} color={c.textSecondary}>
            共 {data.library.length} 个动作，按锻炼部位分类。点动作可直接用它新建训练；点铅笔改数据，点垃圾桶删除。
          </T>
        </Card>

        {BODY_PARTS.map((part) => {
          const entries = data.library.filter((e) => e.part === part.key);
          return (
            <View key={part.key} style={{ gap: 2 }}>
              <SectionHeader
                title={part.label}
                subtitle={`${entries.length} 个动作`}
                right={
                  <Row gap={6}>
                    <Button
                      title="新建"
                      variant="ghost"
                      compact
                      icon="add"
                      onPress={() => startCreate(part.key)}
                    />
                    {entries.length ? (
                      <Button
                        title="全部加入"
                        variant="secondary"
                        compact
                        onPress={() => openInPlan(part.key)}
                      />
                    ) : null}
                  </Row>
                }
              />
              <Card style={{ paddingVertical: 2, paddingHorizontal: 0 }}>
                {entries.length === 0 ? (
                  <T
                    size={font.small}
                    color={c.textMuted}
                    style={{ paddingVertical: 14, paddingHorizontal: space.lg }}>
                    这个部位还没有动作，可点「新建」添加，或点「恢复默认」找回。
                  </T>
                ) : (
                  entries.map((e, i) => (
                    <View key={e.id}>
                      {i > 0 ? <Divider style={{ marginLeft: space.lg + 38 }} /> : null}
                      {editingId === e.id ? (
                        renderEditor(e)
                      ) : (
                        <View style={{ flexDirection: 'row', alignItems: 'center', paddingRight: space.sm }}>
                          <Pressable
                            onPress={() => openInPlan(part.key, e.action)}
                            style={({ pressed }) => ({
                              flex: 1,
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: space.sm,
                              paddingVertical: 11,
                              paddingLeft: space.lg,
                              opacity: pressed ? 0.55 : 1,
                            })}>
                            <View
                              style={{
                                width: 30,
                                height: 30,
                                borderRadius: 9,
                                backgroundColor: c.glass.optics?.selectedFill ?? c.primarySoft,
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}>
                              {c.glass.optics ? <GlassHighlight corner={9} /> : null}
                              <Ionicons name={PART_ICONS[part.key]} size={16} color={c.primary} />
                            </View>
                            <View style={{ flex: 1 }}>
                              <T size={font.body} weight="500">
                                {e.action}
                              </T>
                              <T size={font.tiny} color={c.textSecondary} style={{ marginTop: 1 }}>
                                {entryMeta(e)}
                              </T>
                            </View>
                          </Pressable>
                          <IconButton
                            name="create-outline"
                            size={18}
                            color={c.textSecondary}
                            onPress={() => startEdit(e)}
                          />
                          <IconButton
                            name="trash-outline"
                            size={18}
                            color={c.danger}
                            onPress={() => void removeEntry(e)}
                          />
                        </View>
                      )}
                    </View>
                  ))
                )}
              </Card>
            </View>
          );
        })}

        <T size={font.tiny} color={c.textMuted} style={{ textAlign: 'center' }}>
          模板库的修改会保存在本机；已经加入日历的训练不会跟着变化。
        </T>
      </Screen>
    </>
  );
}