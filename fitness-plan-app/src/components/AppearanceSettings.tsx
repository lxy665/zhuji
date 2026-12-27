import { useState } from 'react';
import { Image, Pressable, ScrollView, View, type ImageSourcePropType } from 'react-native';

import { useAppAppearance, type ThemeMode } from '@/lib/appearance';
import { COLOR_TONES } from '@/lib/colorTones';
import { notify } from '@/lib/dialog';
import { font, radius, space, useColors } from '@/theme';
import { ColorToneMenu } from './ColorToneMenu';
import { GlassHighlight } from './GlassDecor';
import { Button, Segmented, T } from './ui';

export function AppearanceSettings() {
  const appearance = useAppAppearance();
  const c = useColors();
  const [adding, setAdding] = useState(false);
  const toneName = COLOR_TONES.find(tone => tone.id === appearance.tone)?.title ?? '跑道蓝';
  const apply = (action: Promise<void>) => void action.catch(() => notify('个性化设置未保存', '请重试。'));
  const card = (title: string, source: ImageSourcePropType, id?: string) => {
    const selected = appearance.currentId === id;
    return <Pressable key={id ?? 'default'} accessibilityRole="button" accessibilityLabel={title}
      accessibilityState={{ selected }} aria-pressed={selected} onPress={() => apply(appearance.selectBackground(id))}
      style={{ width: 110, gap: space.xs, borderRadius: radius.md, padding: 5,
        borderWidth: 1, borderColor: selected ? c.glass.optics?.selectedEdge ?? c.primary : c.glass.edge,
        backgroundColor: selected ? c.glass.optics?.selectedFill ?? c.primarySoft : c.glass.surface }}>
      {c.glass.optics ? <GlassHighlight corner={radius.md} strong={selected} /> : null}
      <Image source={source} resizeMode="cover" style={{ width: '100%', height: 64, borderRadius: radius.sm,
        opacity: !id && appearance.scheme === 'dark' ? .55 : 1 }} />
      <T size={font.tiny} numberOfLines={1} weight={selected ? '700' : '500'}>{title}</T>
    </Pressable>;
  };
  return <>
    <T weight="600">主题</T>
    <Segmented<ThemeMode> value={appearance.theme} options={[
      { label: '跟随系统', value: 'system' }, { label: '浅色', value: 'light' }, { label: '深色', value: 'dark' },
    ]} onChange={theme => apply(appearance.setTheme(theme))} />
    <ColorToneMenu value={appearance.tone} onChange={tone => apply(appearance.setTone(tone))} />
    <View style={{ gap: space.xs }}>
      <T weight="600">背景图片</T>
      <T size={font.small} color={c.textSecondary}>当前为{toneName} · {appearance.scheme === 'dark' ? '深色' : '浅色'}。相册照片只保存在本机。</T>
    </View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }}>
      {card('主题默认背景', appearance.defaultBackground)}
      {appearance.photos.map(photo => card(photo.name, photo.source, photo.id))}
    </ScrollView>
    <Button title={adding ? '正在添加…' : '从相册添加'} icon="images-outline" disabled={adding} variant="secondary"
      onPress={() => {
        if (adding) return;
        setAdding(true);
        void appearance.addPhoto().catch(() => notify('背景图片添加失败', '请试试其他照片。')).finally(() => setAdding(false));
      }} />
  </>;
}
