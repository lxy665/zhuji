import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { useEffect, useState } from 'react';
import { Alert, AppState, Modal, NativeModules, Platform, Pressable, ScrollView, View } from 'react-native';
import { appVersion, cloudBase, request } from '@/lib/cloudApi';
import { useColors } from '@/theme';
import { Button, Row, T } from './ui';

type Release = { version: string; notes: string; sha256: string; size: number };
const last = 'fitplan.update.last';
const ignored = 'fitplan.update.ignore';
let cold = true;
export let checkUpdate = () => {};

export function UpdatePrompt() {
  const c = useColors();
  const [release, show] = useState<Release>();
  const [skip, select] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');
  useEffect(() => {
    let active = true;
    let pending: Promise<{latest?: Release}> | undefined;
    const check = async (manual: boolean) => {
      try {
        if (!manual && Date.now() - Number(await AsyncStorage.getItem(last)) < 86400000) return;
        pending ??= request<{latest?: Release}>(cloudBase, '/app/releases/latest?current=' + encodeURIComponent(appVersion));
        const { latest } = await pending;
        await AsyncStorage.setItem(last, String(Date.now()));
        if (!active) return;
        if (!latest) {
          if (manual) Alert.alert('已是最新版本', '铸己 v' + appVersion);
          return;
        }
        if (!manual && (AppState.currentState !== 'active' || await AsyncStorage.getItem(ignored) === latest.version + latest.sha256)) return;
        select(false); setHint(''); show(latest);
      } catch {
        if (manual) Alert.alert('暂时无法检查更新', '请检查网络后重试。');
      } finally { pending = undefined; }
    };
    checkUpdate = () => void check(true);
    const timer = setTimeout(() => {
      if (cold && Platform.OS === 'android') { cold = false; if (AppState.currentState === 'active') void check(false); }
    }, 1300);
    return () => { active = false; clearTimeout(timer); };
  }, []);
  if (!release) return null;
  const dismiss = async () => {
    if (busy) return;
    if (skip) await AsyncStorage.setItem(ignored, release.version + release.sha256).catch(() => Alert.alert('无法保存提醒偏好'));
    show(undefined);
  };
  const install = async () => {
    setBusy(true); setHint('');
    try {
      const permission = await NativeModules.FitplanUpdate.install(cloudBase, release.sha256);
      if (permission) setHint('允许铸己安装应用后，返回再点「去更新」，无需重复下载。');
      else show(undefined);
    } catch { setHint('未能下载、验证或打开安装包。请检查网络、可用空间和安装权限后重试。'); }
    finally { setBusy(false); }
  };
  return <Modal transparent animationType="fade" onRequestClose={() => { if (!busy) show(undefined); }}>
    <View style={{ flex: 1, backgroundColor: '#081c344d', justifyContent: 'center', padding: 24 }}>
      <View style={{ backgroundColor: c.bg, borderRadius: 28, padding: 22, gap: 16, maxHeight: '80%' }}>
        <T color={c.primary} weight="700">铸己  ·  {(release.size/1048576).toFixed(1)} MB</T>
        <T size={23} weight="700">发现新版本 v{release.version}</T>
        <ScrollView style={{flexGrow:0}}><T>{release.notes}</T></ScrollView>
        <Pressable accessibilityRole="checkbox" accessibilityState={{checked:skip}} onPress={() => select(!skip)}>
          <T color={skip ? c.primary : c.textSecondary}>{skip ? '☑' : '☐'}  此版本不再提醒</T>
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
