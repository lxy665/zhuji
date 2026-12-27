import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Share, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { ChallengeAvatar } from '@/components/ChallengeProfile';
import { DateField } from '@/components/DateTimeField';
import { Button, Card, Chip, IconCircle, Row, Screen, Segmented, T, TextField } from '@/components/ui';
import { volumeInTonnes } from '@/lib/volume';
import { useCloud } from '@/lib/cloudProvider';
import { addDays, formatDateFull, todayStr } from '@/lib/date';
import { confirmDialog, notify } from '@/lib/dialog';
import { errorMessage } from '@/lib/errors';
import { font, useColors } from '@/theme';

type Metric = 'sessions' | 'volume';
type Challenge = {
  id: string; name: string; start_date: string; end_date: string;
  target_metric: Metric; target: string | number;
  visibility?: 'invite' | 'public'; created_by_me?: boolean; joined?: boolean;
};
type Standing = { rank: number; alias: string; nickname?: string | null; sessions: number; volume: string | number; self: boolean; reached: boolean };
type Detail = Challenge & {
  invite_code: string | null; avatars?: Record<string, string>; sessions_board: Standing[]; volume_board: Standing[]; reached: number; updated_at: string;
};
type Lists = { mine: Challenge[]; public: Challenge[] };
const metrics = [{ label: '训练场数', value: 'sessions' }, { label: '总训练容量', value: 'volume' }];
const visibilityOptions = [{ label: '仅邀请', value: 'invite' }, { label: '公开可加入', value: 'public' }];
const valueText = (value: number | string, metric: Metric) =>
  metric === 'sessions' ? Number(value).toLocaleString('zh-CN') + ' 场' :
    volumeInTonnes(value);
const period = (row: Challenge) => formatDateFull(row.start_date) + ' 至 ' + formatDateFull(row.end_date);
const target = (row: Challenge) => '达标目标 · ' + valueText(row.target, row.target_metric);

export default function Challenges() {
  const { id, mode } = useLocalSearchParams<{ id?: string; mode?: 'create' | 'join' }>();
  const { account, controller } = useCloud();
  const router = useRouter();
  const c = useColors();
  const scope = controller.getScope();
  const [lists, setLists] = useState<Lists>();
  const [detail, setDetail] = useState<Detail>();
  const [listTab, setListTab] = useState<'mine' | 'public'>('mine');
  const [onlyCreated, setOnlyCreated] = useState(false);
  const [board, setBoard] = useState<Metric>('sessions');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const [name, setName] = useState('');
  const [start, setStart] = useState(todayStr);
  const [end, setEnd] = useState(() => addDays(todayStr(), 13));
  const [metric, setMetric] = useState<Metric>('sessions');
  const [visibility, setVisibility] = useState('invite');
  const [goal, setGoal] = useState('6');
  const [code, setCode] = useState('');
  const [invitation, setInvitation] = useState<Challenge>();

  const refresh = useCallback(async () => {
    if (!account || mode || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      if (id) {
        await controller.synchronize();
        const result = await controller.challenges<Detail>('/' + id);
        if (scope === controller.getScope()) setDetail(result);
      } else {
        const result = await controller.challenges<Lists>();
        if (scope === controller.getScope()) setLists(result);
      }
    } catch (e) {
      if (scope === controller.getScope()) setError(errorMessage(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, [account?.id, controller, id, mode, scope]);
  const opened = useRef<string | undefined>(undefined);
  useFocusEffect(useCallback(() => {
    if (id && opened.current === id) return;
    if (id) opened.current = id;
    void refresh();
  }, [id, refresh]));

  async function act(callback: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try { await callback(); }
    catch (e) { if (controller.getScope() === scope) notify('操作未完成', errorMessage(e)); }
    finally { lock.current = false; setBusy(false); }
  }

  function open(value: string, replace = false) {
    const route = { pathname: '/challenges', params: { id: value } } as const;
    if (replace) router.replace(route);
    else router.push(route);
  }

  async function submit() {
    const fixed = goal.trim();
    if (!name.trim() || !/^[0-9]+(?:\.[0-9]{1,3})?$/.test(fixed) || Number(fixed) <= 0 ||
        (metric === 'sessions' && !Number.isInteger(Number(fixed)))) {
      notify('请检查挑战条件', '请填写挑战名称和有效的达标目标，场数须为整数。');
      return;
    }
    const result = await controller.challenges<{ id: string }>('', { name: name.trim(), start_date: start,
      end_date: end, visibility, target_metric: metric, target: metric === 'volume' ? (Number(fixed) * 1000).toFixed(3) : fixed });
    if (controller.getScope() === scope) open(result.id, true);
  }

  async function enter(row: Challenge, invite?: string) {
    if (!await confirmDialog('加入挑战', row.name + '\n' + period(row) + '\n' + target(row), '确认加入')) return;
    if (controller.getScope() !== scope) return;
    const result = await controller.challenges<{ id: string }>(invite ? '/join' : '/' + row.id + '/join', invite ? { code: invite } : {});
    if (controller.getScope() === scope) open(result.id, mode === 'join');
  }

  if (!account) return <Screen><Card style={{ gap: 12 }}>
    <T weight="700">登录后参加训练挑战</T>
    <T color={c.textSecondary}>登录后可在其他设备查看同一份进度。</T>
    <Button title="邮箱登录" onPress={() => router.push('/cloud')} />
  </Card></Screen>;

  if (mode === 'create') return <Screen bottomPadding={28}><Card style={{ gap: 12 }}>
    <TextField label="挑战名称" value={name} onChangeText={setName} maxLength={80} placeholder="例如 两周训练挑战" />
    <DateField label="开始日期" minDate={todayStr()} value={start} onChange={date => {
      setStart(date);
      if (date > end) setEnd(addDays(date, 13));
    }} />
    <DateField label="结束日期" minDate={start} value={end} onChange={setEnd} />
    <T weight="600">达标指标</T>
    <Segmented options={metrics} value={metric} onChange={value => { setMetric(value as Metric); setGoal(value === 'sessions' ? '6' : '10'); }} />
    <TextField label={metric === 'sessions' ? '目标场数' : '目标容量（吨）'} value={goal} onChangeText={setGoal}
      keyboardType={metric === 'sessions' ? 'number-pad' : 'decimal-pad'} maxLength={12} />
    <T weight="600">谁可以加入</T>
    <Segmented options={visibilityOptions} value={visibility} onChange={setVisibility} />
    <Button title={busy ? '正在创建…' : '创建挑战'} disabled={busy} onPress={() => void act(submit)} />
  </Card></Screen>;

  if (mode === 'join') return <Screen bottomPadding={28}><Card style={{ gap: 12 }}>
    <TextField label="分享码" placeholder="输入朋友分享的分享码" value={code} onChangeText={value => { setCode(value.toUpperCase()); setInvitation(undefined); }}
      autoCapitalize="characters" autoCorrect={false} maxLength={16} />
    <Button title="查看邀请" disabled={busy || !/^(?:[A-Z]{6}|[A-F0-9]{16})$/.test(code.trim())} onPress={() => void act(async () => {
      setInvitation(await controller.challenges<Challenge>('/invite-preview', { code }));
    })} />
    {invitation ? <>
      <T size={font.h3} weight="700">{invitation.name}</T>
      <T>{period(invitation)}</T><T>{target(invitation)}</T>
      <Button title="加入挑战" disabled={busy} onPress={() => void act(() => enter(invitation, code))} />
    </> : null}
  </Card></Screen>;

  if (id) {
    if (!detail || detail.id !== id || error) return <Screen>
      <T>{error || '正在读取挑战…'}</T>
      {error ? <Button title="重试" onPress={() => void refresh()} /> : null}
    </Screen>;
    const self = detail.sessions_board.find(row => row.self);
    const rows = board === 'sessions' ? detail.sessions_board : detail.volume_board;
    const own = detail.target_metric === 'sessions' ? self?.sessions ?? 0 : self?.volume ?? 0;
    return <Screen bottomPadding={28}>
      <Card style={{ gap: 8 }}>
        <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <T size={font.h3} weight="700">{detail.name}</T>
          <Button compact title={busy ? '刷新中…' : '刷新'} disabled={busy} variant="secondary" onPress={() => void refresh()} />
        </Row>
        <T color={c.textSecondary}>{period(detail)}</T>
        <T weight="700">我的进度 · {valueText(own, detail.target_metric)} / {valueText(detail.target, detail.target_metric)}</T>
        <T>{detail.reached} / {rows.length} 人已达标</T>
        {detail.invite_code ? <>
          <T selectable>分享码 · {detail.invite_code}</T>
          <Button title="复制分享码" compact disabled={busy} variant="secondary"
            onPress={() => void act(async () => { await Clipboard.setStringAsync(detail.invite_code ?? ''); })} />
          <Button title="分享分享码" disabled={busy} variant="secondary" onPress={() => void act(async () => {
            await Share.share({ message: '来铸己参加「' + detail.name + '」\n分享码 ' + detail.invite_code });
          })} />
        </> : null}
      </Card>
      <Card style={{ gap: 12 }}>
        <Segmented options={metrics} value={board} onChange={value => setBoard(value as Metric)} />
        <T size={font.small} color={c.textSecondary}>{board === 'volume' ?
          '按实际组数 × 每组次数 × 重量累计，1 吨 = 1,000 kg。' : '每场已完成且有实际训练记录的训练计一场。'}</T>
        {rows.map(row => <Row key={row.alias} style={{ paddingVertical: 6 }}>
          <T weight="700" style={{ width: 32 }}>{row.rank}</T>
          <ChallengeAvatar uri={detail.avatars?.[row.alias]} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <T numberOfLines={1} weight={row.self ? '700' : '500'}>{row.nickname || row.alias}{row.self ? ' · 我' : ''}</T>
            {row.reached ? <T size={font.small} color={c.primary}>已达标</T> : null}
          </View>
          <T weight="700">{valueText(board === 'sessions' ? row.sessions : row.volume, board)}</T>
        </Row>)}
        <T size={font.small} color={c.textSecondary}>更新于 {new Date(detail.updated_at).toLocaleString('zh-CN')}</T>
      </Card>
      <Button title="退出挑战" variant="ghost" disabled={busy} onPress={() => void act(async () => {
        if (!await confirmDialog('退出挑战', '退出后会从当前榜单移除，期间训练不计入此挑战。', '退出')) return;
        if (controller.getScope() !== scope) return;
        await controller.challenges('/' + id + '/leave', {});
        router.back();
      })} />
    </Screen>;
  }

  const items = (lists?.[listTab] ?? []).filter(item => !onlyCreated || item.created_by_me);
  return <Screen bottomPadding={28}>
    <Row gap={6} style={{ alignItems: 'flex-start' }}>
      <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        <Button compact title="创建挑战" onPress={() => router.push({ pathname: '/challenges', params: { mode: 'create' } })} />
        <Button compact title="输入分享码" variant="secondary" onPress={() => router.push({ pathname: '/challenges', params: { mode: 'join' } })} />
        <Chip label="我创建的挑战" active={onlyCreated} onPress={() => setOnlyCreated(value => !value)} />
      </View>
      <IconCircle name="refresh" size={38} iconSize={19} accessibilityLabel="刷新挑战列表"
        disabled={busy} onPress={() => void refresh()} />
    </Row>
    <Segmented<'mine' | 'public'> value={listTab} onChange={setListTab} options={[
      { label: '我的挑战', value: 'mine' },
      { label: '公开挑战', value: 'public' },
    ]} />
    {error ? <T color={c.textSecondary}>{error}</T> : null}
    <Card style={{ gap: 12 }}>
      {items.map(row => <Card key={row.id} onPress={listTab === 'mine' || row.joined ? () => open(row.id) : undefined}>
        <T weight="700">{row.name}</T>
        <T color={c.textSecondary}>{row.visibility === 'invite' ? '私有挑战 · ' : ''}{period(row)}</T>
        <T>{target(row)}</T>
        {listTab === 'public' && !row.joined ?
          <Button compact title="加入挑战" disabled={busy} onPress={() => void act(() => enter(row))} /> : null}
      </Card>)}
      {lists && !items.length ? <T color={c.textSecondary}>{onlyCreated ? '暂无你创建的挑战' :
        listTab === 'mine' ? '还没有参加挑战。' : '暂无公开挑战。'}</T> : null}
    </Card>
  </Screen>;
}
