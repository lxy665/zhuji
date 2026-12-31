import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Account } from '@/lib/cloudApi';
import { useCloud } from '@/lib/cloudProvider';
import { confirmDialog } from '@/lib/dialog';
import { font, space, useColors } from '@/theme';
import { GoalSheet } from './PlanningGlass';
import { Button, Row, T } from './ui';

export function EmailLine({ email, select, disabled }: {
  email: string; select?: () => void; disabled?: boolean;
}) {
  const text = <T weight="600" numberOfLines={1} style={{flexShrink:0}}>{email}</T>;
  return <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={false}
    style={{flexGrow:0}} contentContainerStyle={{alignItems:'center',flexGrow:1}}>
    {select ? <Pressable accessibilityRole="button" accessibilityLabel={'切换到 ' + email}
      disabled={disabled} onPress={select}
      style={({pressed})=>({flexGrow:1,minHeight:52,justifyContent:'center',opacity:pressed ? 0.55 : 1})}>
      {text}
    </Pressable> : text}
  </ScrollView>;
}

export function AccountSheet({open, close, onLogin}:{
  open:boolean; close:()=>void; onLogin:()=>void;
}) {
  const cloud = useCloud();
  const c = useColors();
  const {bottom} = useSafeAreaInsets();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const disabled = busy || cloud.syncing;
  const dismiss = () => { setError(''); close(); };
  const saved = (cloud.saved ?? []).filter(item => item.id !== cloud.account?.id);
  const current = cloud.needsLogin ? undefined : cloud.account;
  const act = async (item:Account, remove=false) => {
    if (disabled) return;
    setBusy(true); setError('');
    try {
      if (remove) {
        if (await confirmDialog('移除快捷登录', item.email + '\n下次使用该账号需重新验证，训练记录会保留。')) {
          await cloud.controller.forget(item);
        }
      } else {
        await cloud.controller.switchTo(item);
        const next = cloud.controller.getSnapshot();
        if (next.adding || next.account?.id === item.id) dismiss();
        if (next.adding) onLogin();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请稍后重试。');
    } finally { setBusy(false); }
  };
  const renderAccount = (item:Account, active=false) => (
    <Row key={item.id} gap={10} style={{borderRadius:14,borderWidth:1,minHeight:64,
      borderColor:active ? c.primary : c.glass.edge, paddingLeft:14,paddingRight:6,
      backgroundColor:active ? c.primarySoft : c.glass.surface}}>
      <Ionicons name={active ? 'checkmark-circle' : 'person-circle-outline'} size={24}
        color={active ? c.primary : c.textSecondary}/>
      <View style={{flex:1,minWidth:0,overflow:'hidden'}}>
        <EmailLine email={item.email} disabled={disabled} select={active ? undefined : () => void act(item)}/>
      </View>
      {active ? <T size={font.small} color={c.primary} weight="600" style={{marginRight:8}}>当前</T> :
        <Pressable accessibilityRole="button" accessibilityLabel={'移除快捷登录 ' + item.email}
          onPress={()=>void act(item,true)} disabled={disabled}
          style={{minHeight:48,minWidth:48,alignItems:'center',justifyContent:'center'}}>
          <T size={font.small} color={c.textSecondary}>移除</T>
        </Pressable>}
    </Row>
  );
  return <GoalSheet open={open} title="切换账号" onClose={dismiss} busy={busy}
    footer={<View style={{paddingBottom:bottom}}>
      <Button title="添加账号" disabled={disabled} onPress={()=>{
        dismiss(); cloud.controller.addAccount(); onLogin();
      }}/>
    </View>}>
    {current && renderAccount(current,true)}
    <T size={font.small} color={c.textSecondary}>
      {saved.length ? '轻点邮箱切换账号，左右滑动可查看完整邮箱。' : '暂无其他已保存的账号。'}
    </T>
    {saved.map(item=>renderAccount(item))}
    <T size={font.small} color={c.textSecondary} style={{marginTop:space.sm}}>本机最多保留 5 个账号，登录过期后需重新验证。</T>
    {!!error && <T color={c.danger}>{error}</T>}
  </GoalSheet>;
}
