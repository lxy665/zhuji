import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { useEffect, useState } from 'react';
import { Alert, AppState, Modal, NativeModules, Platform, Pressable, ScrollView, View } from 'react-native';
import { appVersion, cloudBase, request } from '@/lib/cloudApi';
import { useColors } from '@/theme';
import { Button, Row, T } from './ui';

type Release = { version: string; notes: string; sha256: string; size: number };
const last = 'fitplan.update.last';
const ignored = 'fitplan.update.ignore';
const seen = 'fitplan.update.seen';
let cold = true;
export let checkUpdate = () => {};

export function UpdatePrompt() {
  const c = useColors();
  const [release, show] = useState<Release>();
  const [skip, select] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');
  const onHidden = React.useRef<() => void>(() => {});
  const close = () => { onHidden.current(); show(undefined); };
  useEffect(() => {
    let active = true;
    let checking = false;
    let manualRequested = false;
    let visible = false;
    const check = async (manual: boolean) => {
      if (!active || Platform.OS !== 'android') return;
      if (!manual && AppState.currentState !== 'active') return;
      manualRequested ||= manual;
      if (checking) return;
      checking = true;
      try {
        const { latest } = await request<{latest?: Release}>(cloudBase,
          '/app/releases/latest?current=' + encodeURIComponent(appVersion));
        const [previous, time, skipId] = await Promise.all([seen, last, ignored].map(key=>AsyncStorage.getItem(key)));
        if (!active || AppState.currentState !== 'active') return;
        const startup = cold;
        cold = false;
        if (!latest) {
          if (manualRequested) Alert.alert('已是最新版本', '铸己 v' + appVersion);
          return;
        }
        const id = latest.version + latest.sha256;
        if (!manualRequested && (skipId === id ||
          (previous === id && (!startup || Date.now() - Number(time) < 86400000)))) return;
        if (visible) return;
        visible = true;
        select(false); setHint(''); show(latest);
        await AsyncStorage.multiSet([[seen,id],[last,String(Date.now())]]);
      } catch {
        if (manualRequested && active && !visible) Alert.alert('暂时无法检查更新', '请检查网络后重试。');
      } finally { checking = false; manualRequested = false; }
    };
    onHidden.current = () => { visible = false; };
    checkUpdate = () => void check(true);
    const timer = setTimeout(() => void check(false), 1300);
    const poll = setInterval(() => void check(false), 60000);
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') void check(false);
    });
    return () => { active = false; clearTimeout(timer); clearInterval(poll); listener.remove(); };
  }, []);
  if (!release) return null;
  const dismiss = async () => {
    if (busy) return;
    if (skip) await AsyncStorage.setItem(ignored, release.version + release.sha256).catch(() => Alert.alert('无法保存提醒偏好'));
    close();
  };
  const install = async () => {
    setBusy(true); setHint('');
    try {
      const permission = await NativeModules.FitplanUpdate.install(cloudBase, release.sha256);
      if (permission) setHint('允许铸己安装应用后，返回再点「去更新」，无需重复下载。');
      else close();
    } catch { setHint('未能下载、验证或打开安装包。请检查网络、可用空间和安装权限后重试。'); }
    finally { setBusy(false); }
  };
  return <Modal transparent animationType="fade" onRequestClose={() => { if (!busy) close(); }}>
    <View style={{ flex: 1, backgroundColor: '#081c344d', justifyContent: 'center', padding: 24 }}>
      <View style={{ backgroundColor: c.bg, borderRadius: 28, padding: 22, gap: 16, maxHeight: '80%' }}>
        <T color={c.primary} weight="700">铸己  ·  {(release.size/1048576).toFixed(1)} MB</T>
        <T size={23} weight="700">发现新版本 v{release.version}</T>
        <ScrollView style={{flexGrow:0}}><T>{release.notes}</T></ScrollView>
        <Pressable accessibilityRole="checkbox" accessibilityState={{checked:skip}} style={{flexDirection:'row', alignItems:'center', gap:9, minHeight:44}} onPress={() => select(!skip)}>
          <View style={{width:21,height:21,borderRadius:11,borderWidth:1.5,borderColor:skip?c.primary:c.textSecondary,
            alignItems:'center',justifyContent:'center',backgroundColor:skip?c.primary:'transparent'}}>
            {skip && <T color="#fff" size={13} weight="700">✓</T>}
          </View>
          <T color={skip ? c.primary : c.textSecondary}>此版本不再提醒</T>
        </Pressable>
        {!!hint && <T color={c.textSecondary}>{hint}</T>}
        <Row gap={10}>
          <Button style={{flex:1}} title="知道了" variant="secondary" disabled={busy} onPress={dismiss}/>
          <Button style={{flex:1}} title={busy ? '下载校验中…' : '去更新'} disabled={busy} onPress={install}/>
        </Row>
      </View>
    </View>
  </Modal>;
}
