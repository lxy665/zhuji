import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Image } from 'expo-image';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { launchImageLibraryAsync } from 'expo-image-picker';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { useCloud } from '@/lib/cloudProvider';
import { notify } from '@/lib/dialog';
import { errorMessage } from '@/lib/errors';
import { font, useColors } from '@/theme';
import { Button, Card, Row, T, TextField } from './ui';

export function ChallengeAvatar({ uri, size = 36 }: { uri?: string | null; size?: number }) {
  const c = useColors();
  const [failed, setFailed] = useState<string>();
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{
    width: size, height: size, borderRadius: size / 2, backgroundColor: c.primarySoft,
    overflow: 'hidden', alignItems: 'center', justifyContent: 'center',
  }}>
    {uri && uri !== failed ? <Image source={{ uri }} contentFit="cover" onError={() => setFailed(uri)}
      style={{ width: size, height: size }} /> :
      <Ionicons name="person" color={c.primary} size={size * .48} />}
  </View>;
}

const guestProfileKey = 'fitplan.guestProfile';

export function ChallengeProfile() {
  const { account, controller, needsLogin } = useCloud();
  const c = useColors();
  const [nickname, setNickname] = useState('');
  const [avatar, setAvatar] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  const lock = useRef(false);

  useEffect(() => {
    if (account && needsLogin) return;
    const scope = controller.getScope();
    let current = true;
    setLoaded(false);
    setError('');
    const profileRequest = account ? controller.displayProfile() : AsyncStorage.getItem(guestProfileKey).then(value =>
      value ? JSON.parse(value) as { nickname: string; avatar: string | null } : { nickname: '', avatar: null });
    void profileRequest.then(profile => {
      if (!current || controller.getScope() !== scope) return;
      setNickname(profile.nickname ?? '');
      setAvatar(profile.avatar);
      setLoaded(true);
    }, failure => { if (current) setError(errorMessage(failure)); });
    return () => { current = false; };
  }, [account?.id, controller, needsLogin, attempt]);

  async function perform(work: (scope: string) => Promise<void>) {
    if (lock.current || !loaded || (account && needsLogin)) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try { await work(controller.getScope()); }
    catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); lock.current = false; }
  }

  async function choose(scope: string) {
    const result = await launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1] });
    const image = result.assets?.[0];
    if (!image || result.canceled) return;
    const context = ImageManipulator.manipulate(image.uri);
    try {
      context.resize({ width: 256 });
      const rendered = await context.renderAsync();
      try {
        const saved = await rendered.saveAsync({ compress: .7, format: SaveFormat.JPEG, base64: true });
        if (!saved.base64 || saved.base64.length > 79_000) throw new Error('图片无法缩小，请换一张头像');
        if (controller.getScope() === scope) setAvatar('data:image/jpeg;base64,' + saved.base64);
      } finally { rendered.release(); }
    } finally { context.release(); }
  }

  async function save(scope: string) {
    const values = { nickname: nickname.trim(), avatar };
    const updated = account ? await controller.displayProfile(values) : values;
    if (!account) await AsyncStorage.setItem(guestProfileKey, JSON.stringify(values));
    if (controller.getScope() !== scope) return;
    setNickname(updated.nickname ?? '');
    setAvatar(updated.avatar);
    notify('资料已保存');
  }

  return <Card style={{ gap: 10 }}>
    <T weight="700">个人资料</T>
    {account && needsLogin ? <T size={font.small} color={c.textSecondary}>请在云同步中重新登录后编辑资料。</T> : null}
    {error ? <T color={c.danger}>{error}</T> : null}
    {account && needsLogin ? null : !loaded ? (error ? <Button title="重试" onPress={() => retry(value => value + 1)} /> : <T>正在读取资料…</T>) : <>
      <Row style={{ flexWrap: 'wrap', gap: 8 }}>
        <ChallengeAvatar uri={avatar} size={52} />
        <Button compact title="选择头像" variant="secondary" disabled={busy} onPress={() => void perform(choose)} />
        {avatar ? <Button compact title="恢复默认头像" variant="ghost" disabled={busy} onPress={() => setAvatar(null)} /> : null}
      </Row>
      <TextField label="昵称" placeholder="留空时使用默认昵称" maxLength={24} value={nickname} onChangeText={setNickname} editable={!busy} />
      <Button title="保存资料" disabled={busy} onPress={() => void perform(save)} />
    </>}
  </Card>;
}
