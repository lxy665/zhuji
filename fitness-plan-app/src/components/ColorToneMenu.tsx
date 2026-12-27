import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import Motion, { FadeInDown, LinearTransition, ReduceMotion } from 'react-native-reanimated';

import { COLOR_TONES, type ColorTone, type ColorToneStyle } from '@/lib/colorTones';
import { font, radius, space, useColors } from '@/theme';
import { GlassHighlight } from './GlassDecor';
import { T } from './ui';

function Swatches({ tone }: { tone: ColorToneStyle }) {
  return <View pointerEvents="none" style={{ flexDirection: 'row', gap: 2 }}>
    {tone.swatches.map(color => <View key={color} style={{ width: 10, height: 17, borderRadius: 5, backgroundColor: color }} />)}
  </View>;
}

export function ColorToneMenu({ value, onChange }: { value: ColorTone; onChange: (tone: ColorTone) => void }) {
  const c = useColors();
  const [expanded, setExpanded] = useState(false);
  const current = COLOR_TONES.find(tone => tone.id === value) ?? COLOR_TONES[0];

  return <Motion.View layout={LinearTransition.duration(180).reduceMotion(ReduceMotion.System)} style={{ gap: space.xs }}>
    <Pressable accessibilityRole="button" accessibilityLabel={'更多配色：' + current.title}
      accessibilityState={{ expanded }} aria-expanded={expanded} onPress={() => setExpanded(previous => !previous)}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 46,
        paddingHorizontal: space.md, borderRadius: radius.pill, borderWidth: 1,
        backgroundColor: c.glass.surface, borderColor: c.glass.edge, gap: space.sm, opacity: pressed ? .76 : 1,
      })}>
      <GlassHighlight pill />
      <T style={{ flex: 1 }} size={font.small} weight="600">更多配色</T>
      <Swatches tone={current} />
      <T size={font.small} color={c.textSecondary}>{current.title}</T>
      <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={17} color={c.textSecondary} />
    </Pressable>
    {expanded ? <Motion.View entering={FadeInDown.duration(140).reduceMotion(ReduceMotion.System)}
      style={{ padding: space.xs, borderRadius: radius.lg, borderWidth: 1, borderColor: c.glass.edge, backgroundColor: c.glass.strong }}>
      <GlassHighlight corner={radius.lg} />
      {COLOR_TONES.map(tone => {
        const selected = tone.id === value;
        return <Pressable key={tone.id} accessibilityRole="button" accessibilityLabel={tone.title}
          accessibilityState={{ selected }} aria-pressed={selected}
          onPress={() => { setExpanded(false); onChange(tone.id); }}
          style={({ pressed }) => ({
            flexDirection: 'row', minHeight: 44, alignItems: 'center', borderRadius: radius.pill,
            gap: space.md, paddingHorizontal: space.md, opacity: pressed ? .7 : 1,
            backgroundColor: selected ? c.glass.optics?.selectedFill ?? c.primarySoft : 'transparent',
          })}>
          {selected ? <GlassHighlight pill /> : null}
          <Swatches tone={tone} />
          <T size={font.small} weight={selected ? '700' : '500'}>{tone.title}</T>
        </Pressable>;
      })}
    </Motion.View> : null}
  </Motion.View>;
}
