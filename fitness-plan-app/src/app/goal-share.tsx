import { Share, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';

import { Button, Card, Chip, Row, Screen, T, TextField } from '@/components/ui';
import { useCloud } from '@/lib/cloudProvider';
import { formatDateFull } from '@/lib/date';
import { confirmDialog, notify } from '@/lib/dialog';
import { errorMessage } from '@/lib/errors';
import { shareLink, type ShareMetadata, type SharePermission } from '@/lib/planSharing';
import { useApp } from '@/lib/store';
import { font, useColors } from '@/theme';

export default function GoalShareScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { account, controller } = useCloud();
  const { data } = useApp();
  const colors = useColors();
  const goal = data.planning.find(item => item.id === id && item.status !== 'draft');
  const sessions = data.events.filter(event => goal?.eventIds.includes(event.id))
    .sort((a, b) => a.date.localeCompare(b.date) || a.workout.startTime.localeCompare(b.workout.startTime));
  const [selection, setSelection] = useState<string[]>();
  const included = selection ?? sessions.map(event => event.id);
  const [title, setTitle] = useState<string>();
  const [permission, setPermission] = useState<SharePermission>('copy');
  const [days, setDays] = useState<1 | 7 | 30>(7);
  const [items, setItems] = useState<ShareMetadata[]>([]);
  const [newLink, setNewLink] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);

  useEffect(() => {
    if (!account || !id) return;
    let active = true;
    void controller.planShareRequest<{ items: ShareMetadata[] }>('manage/' + id)
      .then(result => { if (active) setItems(result.items); }, failure => { if (active) setError(errorMessage(failure)); });
    return () => { active = false; };
  }, [account, controller, id]);

  async function act(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try { await action(); } catch (failure) { setError(errorMessage(failure)); }
    finally { working.current = false; setBusy(false); }
  }

  function share(link: string) {
    void Share.share({ message: '铸己训练计划\n' + link + '\n可在铸己的「接收计划」里粘贴打开。' })
      .catch(failure => notify('分享失败', errorMessage(failure)));
  }

  if (!account) return <Screen><Card style={{ gap: 10 }}>
    <T>登录邮箱账号后，可以创建和撤销训练目标的分享链接。</T>
    <Button title="登录邮箱账号" onPress={() => router.push('/cloud')} />
    <Button title="分享日历训练" variant="secondary" onPress={() => router.push('/calendar-share')} />
  </Card></Screen>;
  if (!goal?.goal) return <Screen><T>请先打开一个已经确认的训练目标。</T></Screen>;

  return <Screen bottomPadding={24}>
    <Card style={{ gap: 10 }}>
      <T size={font.h3} weight="700">选择要分享的训练</T>
      <TextField label="分享标题" value={title ?? goal.goal.title} onChangeText={setTitle} maxLength={120} />
      <T size={font.small} color={colors.textSecondary}>接收者会看到选中的训练和计划动作。实做记录、备注和对话不会出现在预览里。</T>
      <Row style={{ flexWrap: 'wrap' }}>
        <Chip label="全选" active={included.length === sessions.length} onPress={() => setSelection(undefined)} />
        <Chip label="清空" active={!included.length} onPress={() => setSelection([])} />
        <T size={font.small}>已选 {included.length} 场</T>
      </Row>
      {sessions.map(event => <View key={event.id}>
        <Chip label={formatDateFull(event.date) + ' · ' + event.workout.name} active={included.includes(event.id)}
          onPress={() => setSelection(included.includes(event.id) ? included.filter(id => id !== event.id) : [...included, event.id])} />
      </View>)}
    </Card>
    <Card style={{ gap: 10 }}>
      <T weight="700">链接权限</T>
      <Row>
        <Chip label="仅预览" active={permission === 'preview'} onPress={() => setPermission('preview')} />
        <Chip label="允许复制" active={permission === 'copy'} onPress={() => setPermission('copy')} />
      </Row>
      <T weight="700">有效期</T>
      <Row>{([1, 7, 30] as const).map(value =>
        <Chip key={value} label={value + ' 天'} active={days === value} onPress={() => setDays(value)} />)}</Row>
      <Button title={busy ? '正在处理…' : '创建分享链接'} disabled={busy || !included.length || !(title ?? goal.goal.title).trim()} onPress={() => void act(async () => {
        const result = await controller.planShareRequest<ShareMetadata & { token: string }>('create', {
          goal_id: goal.id, title: (title ?? goal.goal!.title).trim(), event_ids: included, permission, days,
        }, 'write');
        setItems(previous => [result, ...previous]);
        const link = shareLink(result.token);
        setNewLink(link);
        share(link);
      })} />
      {newLink ? <>
        <T selectable size={font.small}>{newLink}</T>
        <Button title="再次发送本次链接" variant="secondary" onPress={() => share(newLink)} />
      </> : null}
      {error ? <T selectable color={colors.danger}>{error}</T> : null}
    </Card>
    <Card style={{ gap: 10 }}>
      <T size={font.h3} weight="700">分享管理</T>
      {!items.length ? <T color={colors.textSecondary}>暂无分享链接</T> : null}
      {items.map(entry => <Card key={entry.id} style={{ gap: 6 }}>
        <T weight="600">{entry.title}</T>
        <T size={font.small} color={colors.textSecondary}>{entry.permission === 'copy' ? '允许复制' : '仅预览'} · {
          { active: '有效', expired: '已过期', revoked: '已撤销' }[entry.status]} · 到期 {new Date(entry.expires_at).toLocaleString('zh-CN')}</T>
        {entry.status === 'active' ? <Button title="撤销链接" variant="secondary" compact disabled={busy} onPress={() => {
          void (async () => {
            if (!await confirmDialog('撤销分享链接', '撤销后，这条链接会停止预览和复制。已经复制的计划可以继续使用。', '撤销')) return;
            await act(async () => {
              const updated = await controller.planShareRequest<ShareMetadata>('revoke/' + entry.id, {});
              setItems(previous => previous.map(item => item.id === updated.id ? updated : item));
              setNewLink('');
            });
          })();
        }} /> : null}
      </Card>)}
    </Card>
  </Screen>;
}
