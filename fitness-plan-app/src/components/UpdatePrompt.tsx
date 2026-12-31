import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { useEffect, useState } from 'react';
import { notify } from '@/lib/dialog';
import { ActivityIndicator, DeviceEventEmitter, AppState, Modal, NativeModules, Platform, Pressable, ScrollView, View } from 'react-native';
import { appVersion, cloudBase, request } from '@/lib/cloudApi';
import { useColors } from '@/theme';
import { Button, Row, T } from './ui';

const phases = {
  connect: '正在连接下载服务',
  download: '正在下载安装包',
  verify: '正在校验安装包和签名',
  permission: '正在打开安装权限设置',
  install: '正在打开系统安装界面',
};
type Progress = { stage: keyof typeof phases; done: number; total: number };
const initial: Progress = { stage: 'connect', done: 0, total: 0 };
type Release = { revision?: string; withdrawn?: string; version: string; notes: string; sha256: string; size: number };
const identity = (r: Release) => r.version + r.sha256 + (r.revision ?? '');
const queryRelease = () => request<{latest?: Release; current?: Release}>(cloudBase,
  '/app/releases/latest?current=' + encodeURIComponent(appVersion));
const last = 'fitplan.update.last';
const ignored = 'fitplan.update.ignore';
const seen = 'fitplan.update.seen';
let cold = true;
export let checkUpdate = () => {};

export function UpdatePrompt() {
  const c = useColors();
  const [release, show] = useState<Release>();
  const [info, setInfo] = useState<{notes:string; withdrawn:boolean}>();
  const [skip, select] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');
  const [progress, setProgress] = useState<Progress>(initial);
  const listenerRef = React.useRef<{ remove(): void } | null>(null);
  useEffect(() => () => listenerRef.current?.remove(), []);
  const onHidden = React.useRef<() => void>(() => {});
  const close = () => { onHidden.current(); show(undefined); };
  useEffect(() => {
    let active = true;
    let checking = false;
    let manualRequested = false;
    let visible = '';
    const check = async (manual: boolean) => {
      if (!active || Platform.OS !== 'android') return;
      if (!manual && AppState.currentState !== 'active') return;
      manualRequested ||= manual;
      if (checking) return;
      checking = true;
      try {
        const { latest, current } = await queryRelease();
        const [previous, time, skipId] = await Promise.all([seen, last, ignored].map(key=>AsyncStorage.getItem(key)));
        if (!active || AppState.currentState !== 'active') return;
        const startup = cold;
        cold = false;
        if (visible && (!latest || identity(latest) !== visible) && !listenerRef.current) {
          visible = ''; show(undefined); setHint('');
        }
        if (!latest) {
          if (manualRequested) setInfo({
            withdrawn: !!current?.withdrawn,
            notes: current?.notes?.trim() || (appVersion === '3.3.14'
              ? '检查更新时可以查看本版说明。后台撤回版本后，更新提示会在下次检查时同步调整。'
              : '暂未提供本版本的更新说明。'),
          });
          return;
        }
        const id = identity(latest);
        if (!manualRequested && (skipId === id ||
          (previous === id && (!startup || Date.now() - Number(time) < 86400000)))) return;
        if (visible) return;
        visible = id; setInfo(undefined);
        select(false); setHint(''); show(latest);
        await AsyncStorage.multiSet([[seen,id],[last,String(Date.now())]]);
      } catch {
        if (manualRequested && active && !visible) notify('暂时无法检查更新', '请检查网络后重试。');
      } finally { checking = false; manualRequested = false; }
    };
    onHidden.current = () => { visible = ''; };
    checkUpdate = () => void check(true);
    const timer = setTimeout(() => void check(false), 1300);
    const poll = setInterval(() => void check(false), 60000);
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') void check(false);
    });
    return () => { active = false; clearTimeout(timer); clearInterval(poll); listener.remove(); };
  }, []);
  if (!release && info) return (
    <Modal transparent animationType="fade" onRequestClose={() => setInfo(undefined)}>
      <View style={{flex:1,backgroundColor:'#081c344d',justifyContent:'center',padding:24}}>
        <View style={{backgroundColor:c.bg,borderRadius:28,padding:22,gap:16,maxHeight:'80%'}}>
          <Row gap={12}>
            <View style={{backgroundColor:c.primary,width:38,height:38,borderRadius:19,alignItems:'center',justifyContent:'center'}}>
              <T size={22} color="#fff" weight="700">{info.withdrawn ? 'i' : '✓'}</T>
            </View>
            <View style={{flex:1}}>
              <T size={21} weight="700">{info.withdrawn ? '当前版本已撤回' : '已是最新版本'}</T>
              <T color={c.textSecondary}>铸己  ·  v{appVersion}</T>
            </View>
          </Row>
          {info.withdrawn && <T>暂时没有更高版本可用，无需降级。</T>}
          <T color={c.primary} weight="700">本版更新说明</T>
          <ScrollView style={{flexGrow:0,flexShrink:1}}><T>{info.notes}</T></ScrollView>
          <Button title="知道了" onPress={() => setInfo(undefined)} />
        </View>
      </View>
    </Modal>
  );
  if (!release) return null;
  const dismiss = async () => {
    if (busy) return;
    if (skip) await AsyncStorage.setItem(ignored, identity(release)).catch(() => notify('无法保存提醒偏好'));
    close();
  };
  const install = async () => {
    if (listenerRef.current) return;
    setProgress(initial);
    setBusy(true); setHint('');
    listenerRef.current = DeviceEventEmitter.addListener('FitplanUpdateProgress', setProgress);
    try {
      const {latest} = await queryRelease();
      if (!latest || identity(latest) !== identity(release)) {
        close();
        checkUpdate();
        return;
      }
      const permission = await NativeModules.FitplanUpdate.install(cloudBase, release.sha256);
      if (permission) setHint('允许铸己安装应用后，返回再点「去更新」，无需重复下载。');
      else close();
    } catch { setHint('未能下载、验证或打开安装包。请检查网络、可用空间和安装权限后重试。'); }
    finally {
      listenerRef.current?.remove();
      listenerRef.current = null;
      setBusy(false);
    }
  };
  const downloading = progress.stage === 'download' && progress.total > 0;
  const percent = downloading ? Math.min(100, Math.floor(progress.done * 100 / progress.total)) : 0;
  const mb = (bytes: number) => (bytes / 1048576).toFixed(1);
  return <Modal transparent animationType="fade" onRequestClose={() => { if (!busy) close(); }}>
    <View style={{ flex: 1, backgroundColor: '#081c344d', justifyContent: 'center', padding: 24 }}>
      <View style={{ backgroundColor: c.bg, borderRadius: 28, padding: 22, gap: 16, maxHeight: '80%' }}>
        <T color={c.primary} weight="700">铸己  ·  {(release.size/1048576).toFixed(1)} MB</T>
        <T size={23} weight="700">发现新版本 v{release.version}</T>
        <ScrollView style={{flexGrow:0}}><T>{release.notes}</T></ScrollView>
        {busy ? (
          <View style={{gap:10, paddingVertical:8}}>
            <View style={{flexDirection:'row',gap:10,alignItems:'center'}} accessibilityLiveRegion="polite">
              <ActivityIndicator size="small" color={c.primary} />
              <T weight="600" style={{flex:1}}>{phases[progress.stage]}</T>
              {downloading && <T color={c.primary} weight="700">{percent}%</T>}
            </View>
            {downloading && <>
              <View accessibilityRole="progressbar" accessibilityValue={{min:0,max:100,now:percent}}
                style={{height:8,backgroundColor:c.border,borderRadius:8,overflow:'hidden'}}>
                <View style={{height:8,width:`${percent}%`,backgroundColor:c.primary,borderRadius:8}}/>
              </View>
              <T size={13} color={c.textSecondary}>{mb(progress.done)} / {mb(progress.total)} MB</T>
            </>}
          </View>
        ) : <Pressable accessibilityRole="checkbox" accessibilityState={{checked:skip}} style={{flexDirection:'row', alignItems:'center', gap:9, minHeight:44}} onPress={() => select(!skip)}>
          <View style={{width:21,height:21,borderRadius:11,borderWidth:1.5,borderColor:skip?c.primary:c.textSecondary,
            alignItems:'center',justifyContent:'center',backgroundColor:skip?c.primary:'transparent'}}>
            {skip && <T color="#fff" size={13} weight="700">✓</T>}
          </View>
          <T color={skip ? c.primary : c.textSecondary}>此版本不再提醒</T>
        </Pressable>}
        {!!hint && <T color={c.textSecondary}>{hint}</T>}
        {!busy && <Row gap={10}>
          <Button style={{flex:1}} title="知道了" variant="secondary" disabled={busy} onPress={dismiss}/>
          <Button style={{flex:1}} title="去更新" disabled={busy} onPress={install}/>
        </Row>}
      </View>
    </View>
  </Modal>;
}
