import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';

import { DateField } from '@/components/DateTimeField';
import { Button, Card, Screen, T } from '@/components/ui';
import { productId } from '@/lib/cloudController';
import { addDays, formatDateFull, todayStr } from '@/lib/date';
import { notify } from '@/lib/dialog';
import { errorMessage } from '@/lib/errors';
import { shareTextFile } from '@/lib/files';
import { makeCalendarShare, type SharedPlan } from '@/lib/planSharing';
import { useApp } from '@/lib/store';
import { font, useColors } from '@/theme';

export default function CalendarShareScreen() {
  const router = useRouter();
  const { day } = useLocalSearchParams<{ day?: string }>();
  const { data } = useApp();
  const colors = useColors();
  const [from, setFrom] = useState(day ?? todayStr());
  const [to, setTo] = useState(day ?? todayStr());
  const [plan, setPlan] = useState<SharedPlan>();
  const [error, setError] = useState('');
  const sending = useRef(false);
  const count = data.events.filter(event => event.date >= from && event.date <= to).length;

  function prepare() {
    setError('');
    try { setPlan(makeCalendarShare(data.events, from, to, productId())); }
    catch (failure) { setError(errorMessage(failure)); }
  }

  async function send(snapshot: SharedPlan) {
    if (sending.current) return;
    sending.current = true;
    try { await shareTextFile('铸己训练日历 ' + from + ' 至 ' + to + '.fitplan.json', JSON.stringify(snapshot)); }
    catch (failure) { notify('发送失败', errorMessage(failure)); }
    finally { sending.current = false; }
  }

  return <Screen bottomPadding={24}>
    <Card style={{ gap: 12 }}>
      <T size={font.h3} weight="700">选择日期范围</T>
      <DateField label="开始日期" value={from} onChange={value => {
          setFrom(value);
          if (value > to) setTo(value);
          setPlan(undefined); setError('');
      }} />
      <DateField label="结束日期" value={to} minDate={from} onChange={value => {
          setTo(value); setPlan(undefined); setError('');
      }} />
      <T color={colors.textSecondary}>已选 {count} 场训练，包含起止当天。分享文件只带计划内容。</T>
      <Button title="预览分享文件" disabled={!count} onPress={prepare} />
      {error ? <T selectable color={colors.danger}>{error}</T> : null}
    </Card>
    {plan ? <Card style={{ gap: 10 }}>
      <T weight="700">将分享 {plan.sessions.length} 场训练</T>
      {plan.sessions.map((session, index) => <T key={index} size={font.small}>
        {formatDateFull(addDays(from, session.offset))} {session.startTime} · {session.name} · {session.items.length} 个动作
      </T>)}
      <Button title="发送计划文件" icon="share-outline" onPress={() => void send(plan)} />
    </Card> : null}
    <Button title="接收计划" variant="secondary" onPress={() => router.push('/share-plan')} />
  </Screen>;
}
