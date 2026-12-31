import { ChallengeProfile } from '@/components/ChallengeProfile';
import { DateField } from '@/components/DateTimeField';
import { WeightField } from '@/components/WeightField';
import { Card, Chip, Row, Screen, T, TextField } from '@/components/ui';
import { useCloud } from '@/lib/cloudProvider';
import { todayStr } from '@/lib/date';
import { useApp } from '@/lib/store';
import { font, space, useColors } from '@/theme';
import { View, Text, Alert } from 'react-native';
import { Button } from '@/components/ui';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { confirmDialog } from '@/lib/dialog';

function numberOrUndefined(v: string): number | undefined {
  const n = Number(v.replace(/[^\d.]/g, ''));
  return v.trim() === '' || !Number.isFinite(n) ? undefined : n;
}

export default function AccountScreen() {
  const c = useColors();
  const cloud = useCloud();
  const { data, setSettings } = useApp();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    try { await job(); }
    catch (e) { Alert.alert('账号操作失败', e instanceof Error ? e.message : '请重试'); }
    finally { setBusy(false); }
  };
  const body = data.settings.body;

  return <Screen contentStyle={{ gap: space.md }}>
    <Card style={{ gap: space.sm }}>
      <T weight="700">登录与切换</T>
      {cloud.account ? <T>{cloud.account.email}</T> :
        <Text style={{ color: c.textSecondary }}>当前为游客，数据仅保存在本机。使用完整功能请<Text accessibilityRole="link" style={{ color: c.primary }} onPress={() => router.push('/cloud')}>登录</Text></Text>}
      {cloud.saved?.map(item => <Row key={item.id} gap={8}>
        <Button style={{ flex: 1 }} title={item.email} variant="secondary" disabled={busy || cloud.syncing}
          onPress={() => void run(async () => {
            await cloud.controller.switchTo(item);
            if (cloud.controller.getSnapshot().adding) router.push('/cloud');
          })} />
        <Button title="移除" compact variant="ghost" disabled={busy} onPress={() => void run(async () => {
          if (await confirmDialog('移除快捷登录', '下次使用该账号需重新验证，训练记录会保留。')) await cloud.controller.forget(item);
        })}/>
      </Row>)}
      {cloud.account && <>
        <T size={font.small} color={c.textSecondary}>本机最多保留 5 个账号。点击邮箱切换，登录过期后需重新验证。</T>
        <Row gap={8}>
          <Button title="登录其他账号" style={{flex:1}} disabled={busy || cloud.syncing} onPress={() => {cloud.controller.addAccount();router.push('/cloud');}}/>
          <Button title="退出登录" variant="secondary" disabled={busy || cloud.syncing} onPress={() => void run(async () => {
            if (await confirmDialog('退出登录', '将移除当前账号的快捷登录，待同步记录保留在本机。')) await cloud.controller.logout();
          })}/>
        </Row>
      </>}
    </Card>
    <Card style={{ gap: space.sm }}>
      <T weight="700">云同步</T>
      <Button title={cloud.account ? '管理云同步' : '登录后开启云同步'} variant="secondary" onPress={() => router.push('/cloud')}/>
    </Card>
    <ChallengeProfile key={cloud.account?.id ?? 'guest'} />
    <Card style={{ gap: space.sm }}>
      <T weight="700">身体数据</T>
      <T size={font.small} color={c.textSecondary}>选填，用于估算热量消耗</T>
        <Row gap={space.sm} style={{ alignItems: 'flex-end' }}>
          <WeightField label="体重" value={body.weightKg}
            onChange={(weightKg) => setSettings({ body: { ...body, weightKg } })} style={{ flex: 1 }} />
          <TextField
            label="身高 cm"
            value={body.heightCm !== undefined ? String(body.heightCm) : ''}
            keyboardType="number-pad"
            onChangeText={(v) => setSettings({ body: { ...body, heightCm: numberOrUndefined(v) } })}
            style={{ flex: 1 }}
          />
        </Row>
        <DateField label="出生日期" value={body.birthDate} minDate="1900-01-01" maxDate={todayStr()}
          yearMonthJump clearable onChange={(birthDate) => setSettings({ body: { birthDate: birthDate || undefined, age: undefined } })} />
        <View>
          <T size={font.small} color={c.textSecondary} style={{ marginBottom: 8 }}>
            性别
          </T>
          <Row gap={6}>
            {(
              [
                ['male', '男'],
                ['female', '女'],
                ['other', '不填'],
              ] as const
            ).map(([value, label]) => (
              <Chip
                key={value}
                label={label}
                active={(body.gender ?? 'other') === value}
                onPress={() => setSettings({ body: { ...body, gender: value } })}
              />
            ))}
          </Row>
        </View>
        <T size={font.tiny} color={c.textMuted}>
          热量在本机按动作类别、实际组数、次数、重量与用时估算。体重未填时按 65 kg 计算。所有用户都可以查询共享系数。缺少系数时，邮箱账号由服务端补查，游客使用自己启用的 AI。也可在统计页立即校准。AI 只接收动作名称。
        </T>
    </Card>
  </Screen>;
}
