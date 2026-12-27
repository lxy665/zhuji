import { Ionicons } from '@expo/vector-icons';
import { useRef, useState, type ReactNode } from 'react';
import { Animated, PanResponder, Pressable, StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { GlassHighlight } from './GlassDecor';
import { T } from './ui';
import { font, useColors } from '@/theme';

const travel = 82;

export function GoalSwipe({ title, onRemove, children, disabled }: {
  title: string; onRemove: () => void; children: ReactNode; disabled?: boolean;
}) {
  const c = useColors();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(false);
  const shown = useRef(false);
  const active = useRef({ disabled, reduced, onRemove });
  active.current = { disabled, reduced, onRemove };
  const x = useRef(new Animated.Value(0)).current;
  const move = (show: boolean) => {
    shown.current = show;
    setOpen(show);
    const toValue = show ? travel : 0;
    if (active.current.reduced) x.setValue(toValue);
    else Animated.spring(x, { toValue, stiffness: 260, damping: 23, mass: .62, useNativeDriver: true }).start();
  };
  const remove = () => {
    move(false);
    active.current.onRemove();
  };
  const swipe = useRef(PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, { dx, dy }) => !active.current.disabled
      && Math.abs(dx) > Math.abs(dy) * 1.5 && (shown.current ? Math.abs(dx) > 10 : dx < -10),
    onPanResponderGrant: () => x.stopAnimation(),
    onPanResponderMove: (_, { dx }) => x.setValue(Math.min(travel, Math.max(0, (shown.current ? travel : 0) - dx))),
    onPanResponderRelease: (_, { dx, vx }) => move(shown.current ? dx < 29 && vx < .5 : dx < -34 || vx < -.5),
    onPanResponderTerminate: () => move(shown.current),
  })).current;
  const fade = x.interpolate({ inputRange: [0, 13, 62, travel], outputRange: [0, 0, 1, 1], extrapolate: 'clamp' });
  const split = x.interpolate({ inputRange: [0, 24, 51, travel], outputRange: [0, .74, .42, 0], extrapolate: 'clamp' });
  return <View {...swipe.panHandlers} style={styles.row}>
    <Animated.View pointerEvents="none" style={[styles.neck, { backgroundColor: c.glass.strong, opacity: split,
      transform: [{ scaleY: split }] }]} />
    <Animated.View pointerEvents={open && !disabled ? 'auto' : 'none'}
      accessibilityElementsHidden={!open} importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
      style={[styles.action, { opacity: fade, transform: [{ translateX: x.interpolate({ inputRange: [0, travel], outputRange: [-35, 0] }) },
        { scale: x.interpolate({ inputRange: [0, 45, travel], outputRange: [.62, .9, 1] }) }] }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`删除${title}`} onPress={remove}
        style={[styles.drop, { backgroundColor: c.glass.optics ? c.glass.surface : c.glass.strong, borderColor: c.glass.edge }]}>
        <GlassHighlight pill />
        <Ionicons name="trash-outline" color={c.danger} size={19} />
        <T size={font.tiny} color={c.danger} weight="700">删除</T>
      </Pressable>
    </Animated.View>
    <Animated.View style={{ transform: [{ translateX: Animated.multiply(x, -1) }] }}>
      <View accessible={false} accessibilityActions={[{ name: 'delete', label: '删除目标' }]}
        onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'delete' && !disabled) remove(); }}>
        {children}
      </View>
      {open ? <Pressable style={StyleSheet.absoluteFill} onPress={() => move(false)}
        accessibilityRole="button" accessibilityLabel="收起删除按钮" /> : null}
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  row: { overflow: 'hidden' },
  neck: { position: 'absolute', right: 25, top: '50%', width: 57, height: 28, marginTop: -14, borderRadius: 20 },
  action: { position: 'absolute', right: 4, top: 0, bottom: 0, justifyContent: 'center' },
  drop: { width: 62, minHeight: 54, borderRadius: 999, borderWidth: 1, overflow: 'hidden',
    alignItems: 'center', justifyContent: 'center', gap: 2 },
});
