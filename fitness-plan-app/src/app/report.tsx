import { volumeInTonnes } from '@/lib/volume';
import { errorMessage } from '@/lib/errors';
import { useProductScreen } from '@/lib/product';
import * as MediaLibrary from 'expo-media-library';
import { Stack } from 'expo-router';
import * as Sharing from 'expo-sharing';
import React, { useMemo, useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import ViewShot, { type ViewShotRef } from 'react-native-view-shot';

import { statusText } from '@/components/EventCard';
import { Badge, Button, Card, Divider, Row, Screen, Segmented, T } from '@/components/ui';
import { computeWeeklyReport } from '@/lib/analysis';
import {
  formatDateCN,
  minutesText,
  WEEKDAY_CN,
  isoWeekday,
} from '@/lib/date';
import { notify } from '@/lib/dialog';
import { useApp } from '@/lib/store';
import type { EventStatus } from '@/lib/types';
import { font, radius, space, useColors } from '@/theme';

type Scope = 'this' | 'last';


function dayStatusColor(statuses: EventStatus[], colors: ReturnType<typeof useColors>): string {
  if (statuses.length === 0) return colors.cardAlt;
  if (statuses.some((s) => s === 'partial')) return colors.warning;
  if (statuses.every((s) => s === 'done')) return colors.success;
  if (statuses.every((s) => s === 'skipped')) return colors.textMuted;
  return colors.primary;
}

export default function ReportScreen() {
  useProductScreen('report_open');
  const c = useColors();
  const { data, energyCodes } = useApp();
  const [scope, setScope] = useState<Scope>('this');
  const shotRef = useRef<ViewShotRef>(null);
  const report = useMemo(() => computeWeeklyReport(data, scope === 'this' ? 0 : -1, energyCodes), [data, energyCodes, scope]);
  const diff = report.done - report.prevDone;
  const maxAction = Math.max(1, ...report.topActions.map(([, sets]) => sets));

  const capture = async (): Promise<string> => {
    if (Platform.OS === 'web') throw new Error('网页版暂不支持生成图片，请在手机 App 中使用');
    const uri = await shotRef.current?.capture();
    if (!uri) throw new Error('生成图片失败');
    return uri;
  };

  const onShare = async () => {
    try {
      const uri = await capture();
      if (!(await Sharing.isAvailableAsync())) {
        notify('无法分享', '当前设备不支持系统分享。');
        return;
      }
      await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: '健身周报' });
    } catch (e) {
      notify('分享失败', errorMessage(e));
    }
  };

  const onSave = async () => {
    try {
      const uri = await capture();
      const perm = await MediaLibrary.requestPermissionsAsync(true);
      if (!perm.granted) {
        notify('需要相册权限', '请在系统设置中允许访问照片后再保存。');
        return;
      }
      await MediaLibrary.Asset.create(uri);
      notify('已保存', '周报图片已保存到相册');
    } catch (e) {
      notify('保存失败', errorMessage(e));
    }
  };

  const stat = (label: string, value: string) => (
    <View style={{ flex: 1, gap: 2 }}>
      <T size={font.tiny} color={c.textSecondary}>
        {label}
      </T>
      <T size={font.h3} weight="700">
        {value}
      </T>
    </View>
  );

  return (
    <>
      <Stack.Screen options={{ title: '周报详情' }} />
      <Screen contentStyle={{ gap: space.md }}>
        <Segmented<Scope>
          value={scope}
          onChange={setScope}
          options={[
            { label: '本周', value: 'this' },
            { label: '上周', value: 'last' },
          ]}
        />

        <ViewShot
          ref={shotRef}
          options={{ format: 'png', quality: 1, result: 'tmpfile', fileName: 'weekly-report' }}
          style={{
            backgroundColor: c.bg,
            borderRadius: radius.lg,
            borderWidth: 1,
            borderColor: c.border,
            padding: space.lg,
            gap: space.md,
          }}>
          <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <View>
              <T size={font.small} weight="700" color={c.primary}>
                铸己 · 训练周报
              </T>
              <T size={font.h3} weight="700" style={{ marginTop: 2 }}>
                {formatDateCN(report.weekStart)} - {formatDateCN(report.weekEnd)}
              </T>
              <T size={font.tiny} color={c.textSecondary} style={{ marginTop: 2 }}>
                {scope === 'this' ? '本周' : '上周'}
                {diff >= 0 ? ` · 比上周多 ${diff} 次` : ` · 比上周少 ${-diff} 次`}
              </T>
            </View>
            <Badge label={`完成率 ${report.rate}%`} tone={report.rate >= 70 ? 'success' : 'primary'} />
          </Row>

          <Row gap={6} style={{ alignItems: 'flex-end' }}>
            <T size={44} weight="700" color={c.primary}>
              {report.done}
            </T>
            <T size={font.small} color={c.textSecondary} style={{ marginBottom: 8 }}>
              / {report.total} 次训练
            </T>
            <View style={{ flex: 1 }} />
            <T size={font.tiny} color={c.textMuted} style={{ marginBottom: 8 }}>
              完整 {report.done - report.partial} · 部分 {report.partial} · 跳过 {report.skipped}
            </T>
          </Row>

          <Divider />

          <Row gap={space.md}>
            {stat('训练时长', report.durationSec ? minutesText(Math.round(report.durationSec / 60)) : '—')}
            {stat('消耗', report.kcal ? `${report.kcal} kcal` : '—')}
          </Row>
          <Row gap={space.md}>
            {stat('总容量', report.volumeKg ? volumeInTonnes(report.volumeKg) : '—')}
            {stat('完成组数', `${report.actualSets} 组`)}
          </Row>

          <Divider />

          <View style={{ gap: space.sm }}>
            <T size={font.small} weight="600">
              常练动作
            </T>
            {report.topActions.length === 0 ? (
              <T size={font.tiny} color={c.textMuted}>
                本周还没有完成的动作。
              </T>
            ) : (
              report.topActions.map(([action, sets]) => (
                <View key={action} style={{ gap: 4 }}>
                  <Row style={{ justifyContent: 'space-between' }}>
                    <T size={font.tiny}>{action}</T>
                    <T size={font.tiny} color={c.textMuted}>
                      {sets} 组
                    </T>
                  </Row>
                  <View style={{ height: 5, borderRadius: 3, backgroundColor: c.cardAlt }}>
                    <View
                      style={{
                        width: `${Math.max(6, (sets / maxAction) * 100)}%`,
                        height: '100%',
                        borderRadius: 3,
                        backgroundColor: c.primary,
                      }}
                    />
                  </View>
                </View>
              ))
            )}
          </View>

          <View style={{ gap: 6 }}>
            <T size={font.small} weight="600">
              部位分布
            </T>
            <Row gap={6} style={{ flexWrap: 'wrap' }}>
              {report.bodyParts.length === 0 ? (
                <T size={font.tiny} color={c.textMuted}>
                  暂无记录
                </T>
              ) : (
                report.bodyParts.map(([part, sets]) => (
                  <View
                    key={part}
                    style={{
                      backgroundColor: c.cardAlt,
                      borderRadius: radius.sm,
                      paddingHorizontal: 10,
                      paddingVertical: 5,
                    }}>
                    <T size={font.tiny}>
                      {part} · {sets} 组
                    </T>
                  </View>
                ))
              )}
            </Row>
          </View>

          <Divider />

          <View style={{ gap: 6 }}>
            <T size={font.small} weight="600">
              每日安排
            </T>
            <Row gap={4}>
              {report.days.map((day) => {
                const statuses = day.workouts.map((w) => w.status);
                return (
                  <View key={day.date} style={{ flex: 1, alignItems: 'center', gap: 4 }}>
                    <T size={9} color={c.textMuted}>
                      {WEEKDAY_CN[isoWeekday(day.date) - 1]}
                    </T>
                    <View
                      style={{
                        width: 22,
                        height: 22,
                        borderRadius: 7,
                        backgroundColor: dayStatusColor(statuses, c),
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}>
                      {day.workouts.length > 0 ? (
                        <T size={9} weight="700" color="#fff">
                          {day.workouts.length}
                        </T>
                      ) : null}
                    </View>
                    <T size={9} color={c.textMuted}>
                      {Number(day.date.slice(8, 10))}
                    </T>
                  </View>
                );
              })}
            </Row>
          </View>
        </ViewShot>

        <Card style={{ gap: space.sm }}>
          <T size={font.small} weight="600">
            每日明细
          </T>
          {report.days.map((day) => (
            <Row key={day.date} style={{ justifyContent: 'space-between' }} gap={space.sm}>
              <T size={font.tiny} color={c.textSecondary}>
                {formatDateCN(day.date)}
              </T>
              <View style={{ flex: 1, alignItems: 'flex-end', gap: 2 }}>
                {day.workouts.length === 0 ? (
                  <T size={font.tiny} color={c.textMuted}>
                    休息
                  </T>
                ) : (
                  day.workouts.map((w, i) => (
                    <T key={i} size={font.tiny} color={c.text} numberOfLines={1}>
                      {w.name} · {statusText(w.status)}
                    </T>
                  ))
                )}
              </View>
            </Row>
          ))}
        </Card>

        <Row gap={space.sm}>
          <Button title="分享图片" icon="share-outline" style={{ flex: 1 }} onPress={() => void onShare()} />
          <Button
            title="保存到相册"
            variant="secondary"
            icon="download-outline"
            style={{ flex: 1 }}
            onPress={() => void onSave()}
          />
        </Row>
        <T size={font.tiny} color={c.textMuted} style={{ textAlign: 'center' }}>
          图片包含本周统计、常练动作和每日安排；仅在本机生成，不会上传。
        </T>
      </Screen>
    </>
  );
}