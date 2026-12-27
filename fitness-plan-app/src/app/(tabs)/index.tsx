import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useMemo } from 'react';
import { AppState, View } from 'react-native';

import { EventCard, EventRowCompact } from '@/components/EventCard';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  IconCircle,
  Row,
  Screen,
  SectionHeader,
  T,
} from '@/components/ui';
import { addDays, formatDateCN, formatDateWithWeek, todayStr } from '@/lib/date';
import { notify } from '@/lib/dialog';
import { itemProgress } from '@/lib/analysis';
import { goalOnToday, isSilent, progress } from '@/lib/planning';
import { useApp } from '@/lib/store';
import type { PlanEvent } from '@/lib/types';
import { font, space, useColors } from '@/theme';

function greeting(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 12) return '早上好';
  if (h < 18) return '下午好';
  return '晚上好';
}

export default function TodayScreen() {
  const c = useColors();
  const router = useRouter();
  const { data, eventsOn, toggleItemDone, acceptSuggestion, ignoreSuggestion } = useApp();
  const [today, setToday] = React.useState(todayStr);
  useFocusEffect(React.useCallback(() => {
    let timer: ReturnType<typeof setTimeout>;
    function refreshDay() {
      clearTimeout(timer);
      const now = new Date();
      setToday(todayStr());
      timer = setTimeout(refreshDay, new Date(now).setHours(24, 0, 0, 0) - now.getTime());
    }
    refreshDay();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') refreshDay();
    });
    return () => { clearTimeout(timer); listener.remove(); };
  }, []));
  const todays = eventsOn(today).filter(e=>e.status==='done' || !isSilent(e.id,data.planning));
  const activeGoals = data.planning.filter(goal => goalOnToday(goal, today));

  const doneCount = todays.filter((e) => e.status === 'done').length;
  const actionTotal = todays.reduce((s, e) => s + itemProgress(e).total, 0);
  const actionDone = todays.reduce((s, e) => s + itemProgress(e).done, 0);
  const suggestion = data.suggestions.find((s) => s.status === 'new');

  const onAccept = () => {
    if (!suggestion) return;
    const result = acceptSuggestion(suggestion.id);
    if (result.errors.length) notify('部分修改未生效', result.errors.slice(0, 3).join('\n'));
    else if (suggestion.ops?.length) notify('已应用到计划', '可以到 AI 页查看，支持撤销。');
    else notify('已读', '这条建议已标记为已读。');
  };

  const upcoming = useMemo(() => {
    const groups: { date: string; events: PlanEvent[] }[] = [];
    for (let i = 1; i <= 7; i++) {
      const d = addDays(today, i);
      const evs = data.events
        .filter((e) => e.date === d && (e.status==='done' || !isSilent(e.id,data.planning)))
        .sort((a, b) => a.workout.startTime.localeCompare(b.workout.startTime));
      if (evs.length) groups.push({ date: d, events: evs });
    }
    return groups;
  }, [data.events, data.planning, today]);

  const pct = actionTotal ? Math.round((actionDone / actionTotal) * 100) : 0;

  return (
    <Screen edges={['top', 'left', 'right']} contentStyle={{ gap: space.md }}>
      <Card style={{ gap: space.md, padding: space.xl, marginTop: space.xs }}>
        <Row style={{ justifyContent: 'space-between' }}>
          <View style={{ flex: 1 }}>
            <T size={font.small} color={c.textSecondary}>
              {formatDateWithWeek(today)}
            </T>
            <T size={font.h1} weight="700" style={{ marginTop: 2 }}>
              {greeting()}，该练了
            </T>
          </View>
          <IconCircle
            name="add"
            onPress={() => router.push({ pathname: '/plan/new', params: { date: today } })}
          />
        </Row>
        <Button title="训练挑战" icon="trophy-outline" variant="secondary" onPress={() => router.push("/challenges")} />
        <Button title="帮我安排训练" icon="sparkles-outline" variant="primary" onPress={() => router.push('/arrange')} />
      </Card>
      {activeGoals.map(goal=>{
        const score=progress(goal,data.events);
        const title = goal.goal?.title ?? '训练目标';
        return <Card key={goal.id} onPress={() => router.push({ pathname: '/arrange', params: { id: goal.id } })}>
            <T weight="700">{title}</T>
            <T color={c.textSecondary}>{goal.status==='paused'?'已暂停 · ':''}已完成 {score.done} / {score.total} 场</T>
          </Card>;
      })}

      {suggestion ? (
        <Card style={{ gap: space.sm, borderColor: c.primary }}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Row gap={6}>
              <Ionicons name="sparkles" size={15} color={c.primary} />
              <T size={font.small} weight="600" color={c.primary}>
                AI 建议
              </T>
            </Row>
            <Badge label="新" tone="primary" />
          </Row>
          <T size={font.h3} weight="600">
            {suggestion.title}
          </T>
          <T size={font.small} color={c.textSecondary} numberOfLines={3}>
            {suggestion.body}
          </T>
          {suggestion.summary ? (
            <T size={font.tiny} color={c.textMuted} numberOfLines={2}>
              将调整：{suggestion.summary}
            </T>
          ) : null}
          <Row gap={space.sm} style={{ marginTop: 2 }}>
            <Button
              title={suggestion.ops?.length ? '接受并改计划' : '知道了'}
              compact
              style={{ flex: 1 }}
              onPress={onAccept}
            />
            <Button
              title="忽略"
              compact
              variant="secondary"
              style={{ flex: 1 }}
              onPress={() => ignoreSuggestion(suggestion.id)}
            />
            <Button title="AI 页" compact variant="ghost" onPress={() => router.push('/ai')} />
          </Row>
        </Card>
      ) : null}

      <Card style={{ gap: space.sm }}>
        <Row style={{ justifyContent: 'space-between' }}>
          <T size={font.h3} weight="600">
            今日训练
          </T>
          <T size={font.small} color={c.textSecondary}>
            {actionDone} / {actionTotal} 动作完成
          </T>
        </Row>
        <View
          style={{
            height: 8,
            borderRadius: 4,
            backgroundColor: c.cardAlt,
            overflow: 'hidden',
          }}>
          <View
            style={{
              width: `${pct}%`,
              height: '100%',
              borderRadius: 4,
              backgroundColor: pct === 100 && todays.length > 0 ? c.success : c.primary,
            }}
          />
        </View>
        {todays.length > 0 && doneCount === todays.length ? (
          <Row style={{ justifyContent: 'center', paddingVertical: 6 }}>
            <Ionicons name="checkmark-circle" size={18} color={c.success} />
            <T size={font.body} color={c.success} weight="600">
              今天的训练已全部完成
            </T>
          </Row>
        ) : todays.length > 0 ? (
          <T size={font.small} color={c.textSecondary}>
            点动作右侧圆圈标记完成；点动作本身可填写实际组数和重量。
          </T>
        ) : (
          <T size={font.small} color={c.textSecondary}>
            今天还没有安排，享受休息日，或者加一场训练。
          </T>
        )}
      </Card>

      {todays.length === 0 ? (
        <EmptyState
          icon="sunny-outline"
          title="今天没有训练"
          hint="可以手动添加，也可以到设置里粘贴一份计划批量导入。"
          action={
            <Button
              title="添加今日训练"
              icon="add"
              onPress={() => router.push({ pathname: '/plan/new', params: { date: today } })}
            />
          }
        />
      ) : (
        <View style={{ gap: space.sm }}>
          {todays.map((e) => (
            <EventCard
              key={e.id}
              event={e}
              onPress={() => router.push(`/plan/${e.id}`)}
              onToggleItem={(itemId) => toggleItemDone(e.id, itemId)}
              onItemPress={(itemId) => router.push(`/workout/${e.id}?item=${itemId}`)}
            />
          ))}
          <Button
            title="再加一场训练"
            icon="add"
            variant="ghost"
            onPress={() => router.push({ pathname: '/plan/new', params: { date: today } })}
          />
        </View>
      )}

      <SectionHeader title="接下来 7 天" subtitle="提前看看之后练什么" />
      {upcoming.length === 0 ? (
        <Card>
          <T size={font.small} color={c.textSecondary}>
            未来 7 天还没有安排。可以在日历里按周批量添加。
          </T>
        </Card>
      ) : (
        <Card style={{ paddingVertical: 4 }}>
          {upcoming.map((g, gi) => (
            <View
              key={g.date}
              style={{
                paddingVertical: space.sm,
                borderTopWidth: gi === 0 ? 0 : 1,
                borderTopColor: c.border,
              }}>
              <Row style={{ justifyContent: 'space-between', marginBottom: 2 }}>
                <T size={font.small} weight="600" color={c.textSecondary}>
                  {formatDateCN(g.date)}
                </T>
                <T size={font.tiny} color={c.textMuted}>
                  {g.events.length} 场
                </T>
              </Row>
              {g.events.map((e) => (
                <EventRowCompact
                  key={e.id}
                  event={e}
                  onPress={() => router.push(`/plan/${e.id}`)}
                />
              ))}
            </View>
          ))}
        </Card>
      )}
    </Screen>
  );
}