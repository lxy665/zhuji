import { Ionicons } from '@expo/vector-icons';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Animated, BackHandler, Easing, PanResponder, Platform, Pressable, StyleSheet, View,
  useWindowDimensions, type StyleProp, type ViewStyle,
} from 'react-native';
import { FadeInDown, LinearTransition, ReduceMotion, default as Motion, useReducedMotion } from 'react-native-reanimated';

import { useAppColorScheme } from '@/lib/appearance';
import { GlassHighlight, LiquidGlass } from './GlassDecor';
import { KeyboardScroll } from './KeyboardViewport';
import { T } from './ui';
import { font, space, useColors } from '@/theme';

export function usePlanningGlass() {
  const c = useColors();
  const dark = useAppColorScheme() === 'dark';
  return { surface: c.glass.surface, edge: c.glass.edge,
    shine: dark ? '#B0C3E62E' : '#FFFFFFE0',
    outgoing: c.glass.optics?.selectedFill ?? c.primarySoft,
  };
}

export function GlassPlate({ children, style, backdrop }: {
  children: ReactNode; style?: StyleProp<ViewStyle>; backdrop?: ReactNode;
}) {
  const glass = usePlanningGlass();
  const c = useColors();
  const native = !c.glass.optics && !backdrop && Platform.OS === 'ios' && isLiquidGlassAvailable();
  return <View style={[styles.plate, { backgroundColor: native || backdrop ? 'transparent' : glass.surface, borderColor: glass.edge }, style]}>
    {native && <GlassView glassEffectStyle="regular" tintColor={glass.surface}
      pointerEvents="none" style={StyleSheet.absoluteFill} />}
    {backdrop}
    {c.glass.optics ? <GlassHighlight corner={backdrop ? 28 : 20} edgeOnly={!!backdrop} /> :
      <View pointerEvents="none" style={[styles.glint, { backgroundColor: glass.shine }]} />}
    {children}
  </View>;
}

export function GoalPill({ title, onPress, icon, primary, disabled, selected, subtleRim }: {
  title: string; onPress: () => void; icon?: keyof typeof Ionicons.glyphMap;
  primary?: boolean; disabled?: boolean; selected?: boolean; subtleRim?: boolean;
}) {
  const c = useColors();
  const glass = usePlanningGlass();
  const foreground = primary ? c.primaryText : selected ? c.primary : c.text;
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected }}
    disabled={disabled} onPress={onPress} style={({ pressed }) => [
      styles.pill, {
        backgroundColor: primary ? c.glass.optics?.primaryButtonFill ?? c.primaryFill : selected ? c.glass.optics?.selectedFill ?? glass.outgoing : glass.surface,
        borderColor: subtleRim ? 'transparent' : selected && c.glass.optics ? c.glass.optics.selectedEdge : primary && !c.glass.optics ? c.primary : glass.edge, opacity: disabled ? .5 : pressed ? .72 : 1,
      },
    ]}>
    {subtleRim ? <LiquidGlass shape="pill" opacity={.035} highlight={.28} strength={24} shadow={.52} /> : c.glass.optics ? <GlassHighlight pill strong={primary || selected} /> :
      <View pointerEvents="none" style={[styles.pillGlint, { backgroundColor: primary ? '#FFFFFF45' : glass.shine }]} />}
    {icon ? <Ionicons name={icon} color={foreground} size={17} /> : null}
    <T color={foreground} size={font.small} weight="700" style={{ flexShrink: 1 }}>{title}</T>
  </Pressable>;
}

export function GoalFold({ title, subtitle, children, initialOpen = false }: {
  title: string; subtitle?: string; children: ReactNode; initialOpen?: boolean;
}) {
  const [expanded, setExpanded] = useState(initialOpen);
  const c = useColors();
  const transition = LinearTransition.duration(210).reduceMotion(ReduceMotion.System);
  return <Motion.View layout={transition}>
    <GlassPlate style={styles.fold}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)}
        style={({ pressed }) => [styles.foldHeader, pressed && { opacity: .68 }]}>
        <View style={{ flex: 1, gap: 3 }}>
          <T weight="700">{title}</T>
          {subtitle ? <T color={c.textSecondary} size={font.small}>{subtitle}</T> : null}
        </View>
        <Ionicons name={expanded ? 'chevron-up-outline' : 'chevron-down-outline'} size={18} color={c.textSecondary} />
      </Pressable>
      {expanded ? <Motion.View entering={FadeInDown.duration(165).reduceMotion(ReduceMotion.System)} style={styles.foldBody}>{children}</Motion.View> : null}
    </GlassPlate>
  </Motion.View>;
}

export function GoalSheet({ open, title, onClose, busy, children, footer }: {
  open: boolean; title: string; onClose: () => void;
  busy?: boolean; children: ReactNode; footer?: ReactNode;
}) {
  const reduced = useReducedMotion();
  const { height } = useWindowDimensions();
  const glass = usePlanningGlass();
  const [visible, setVisible] = useState(open);
  const c = useColors();
  const motion = useRef(new Animated.Value(0)).current;
  const drag = useRef(new Animated.Value(0)).current;
  const state = useRef({ busy, onClose });
  state.current = { busy, onClose };
  const content = useRef({ title, children, footer });
  if (open) content.current = { title, children, footer };

  useEffect(() => {
    if (open) {
      drag.setValue(0);
      setVisible(true);
      const show = Animated.timing(motion, {
        toValue: 1, duration: reduced ? 0 : 295, useNativeDriver: true, easing: Easing.out(Easing.cubic),
      });
      show.start();
      return () => show.stop();
    }
    const hide = Animated.timing(motion, {
      toValue: 0, duration: reduced ? 0 : 210, useNativeDriver: true, easing: Easing.in(Easing.quad),
    });
    hide.start(({ finished }) => {
      if (!finished) return;
      setVisible(false);
      drag.setValue(0);
    });
    return () => hide.stop();
  }, [drag, motion, open, reduced]);

  useEffect(() => {
    if (!open) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!state.current.busy) state.current.onClose();
      return true;
    });
    return () => subscription.remove();
  }, [open]);

  const pan = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => !state.current.busy && gesture.dy > 8 && gesture.dy > Math.abs(gesture.dx),
    onPanResponderMove: (_, gesture) => drag.setValue(Math.max(0, gesture.dy)),
    onPanResponderRelease: (_, gesture) => {
      if (!state.current.busy && gesture.dy > 72) state.current.onClose();
      else Animated.spring(drag, { toValue: 0, useNativeDriver: true, damping: 18, stiffness: 210, mass: .7 }).start();
    },
    onPanResponderTerminate: () => drag.setValue(0),
  })).current;

  if (!visible && !open) return null;
  const travel = motion.interpolate({ inputRange: [0, 1], outputRange: [height, 0] });
  return <View style={[StyleSheet.absoluteFill, styles.presentation]} pointerEvents={open ? 'auto' : 'none'}
    accessibilityViewIsModal importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}>
    <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button"
      accessibilityLabel="关闭抽屉" disabled={busy} onPress={onClose} />
    <Animated.View style={{ maxHeight: '93%', transform: [{ translateY: Animated.add(travel, drag) }] }}>
      <GlassPlate style={styles.sheet} backdrop={<View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: c.glass.dialogSurface }]} />}>
        <View {...pan.panHandlers} style={styles.grab} accessibilityElementsHidden importantForAccessibility="no">
          <View style={[styles.handle, { backgroundColor: glass.edge }]} />
        </View>
        <View style={styles.heading}>
          <T size={font.h3} weight="700" style={{ flex: 1 }}>{content.current.title}</T>
          <GoalPill title="关闭" onPress={onClose} disabled={busy} />
        </View>
        <KeyboardScroll keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" style={{ flexShrink: 1 }}
          contentContainerStyle={styles.sheetBody}>{content.current.children}</KeyboardScroll>
        {content.current.footer ? <View style={styles.sheetFooter}>{content.current.footer}</View> : null}
      </GlassPlate>
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  plate: { borderWidth: 1, borderRadius: 20, overflow: 'hidden' },
  glint: { position: 'absolute', top: 0, left: 13, right: 22, height: 2, borderRadius: 2 },
  pill: { minHeight: 46, maxWidth: '100%', minWidth: 46, borderRadius: 999, borderWidth: 1, paddingHorizontal: 13,
    paddingVertical: 7, justifyContent: 'center', alignItems: 'center', flexDirection: 'row', gap: 6, overflow: 'hidden' },
  pillGlint: { position: 'absolute', left: '27%', right: '27%', top: 3, height: 2, borderRadius: 3 },
  fold: { borderRadius: 16 },
  foldHeader: { minHeight: 53, paddingHorizontal: space.md, paddingVertical: space.sm, flexDirection: 'row', alignItems: 'center', gap: 8 },
  foldBody: { gap: space.sm, paddingHorizontal: space.md, paddingBottom: space.md },
  presentation: { zIndex: 10, justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, flexShrink: 1 },
  grab: { height: 22, alignItems: 'center', justifyContent: 'center' },
  handle: { width: 36, height: 4, borderRadius: 10 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: space.lg, paddingBottom: space.sm },
  sheetBody: { gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.lg },
  sheetFooter: { gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.md },
});
