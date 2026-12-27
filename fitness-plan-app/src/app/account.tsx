import { ChallengeProfile } from '@/components/ChallengeProfile';
import { DateField } from '@/components/DateTimeField';
import { WeightField } from '@/components/WeightField';
import { Card, Chip, Row, Screen, T, TextField } from '@/components/ui';
import { useCloud } from '@/lib/cloudProvider';
import { todayStr } from '@/lib/date';
import { useApp } from '@/lib/store';
import { font, space, useColors } from '@/theme';
import { View } from 'react-native';

function numberOrUndefined(v: string): number | undefined {
  const n = Number(v.replace(/[^\d.]/g, ''));
  return v.trim() === '' || !Number.isFinite(n) ? undefined : n;
}

export default function AccountScreen() {
  const c = useColors();
  const cloud = useCloud();
  const { data, setSettings } = useApp();
  const body = data.settings.body;

  return <Screen contentStyle={{ gap: space.md }}>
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
