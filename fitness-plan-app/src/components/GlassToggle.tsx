import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef } from 'react';
import { Animated, Pressable, StyleSheet, Switch, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { useColors } from '@/theme';
import { GlassHighlight } from './GlassDecor';

export function GlassToggle({ label, value, onChange }: {
  label: string; value: boolean; onChange: (value: boolean) => void;
}) {
  const c = useColors();
  const reduced = useReducedMotion();
  const position = useRef(new Animated.Value(Number(value))).current;
  const material = c.glass.optics;

  useEffect(() => {
    if (!material || reduced) {
      position.setValue(Number(value));
      return;
    }
    const movement = Animated.spring(position, {
      toValue: Number(value), useNativeDriver: true, stiffness: 280, damping: 24, mass: .6,
    });
    movement.start();
    return () => movement.stop();
  }, [material, position, reduced, value]);

  if (!material) return <Switch accessibilityLabel={label} value={value} onValueChange={onChange}
    trackColor={{ false: c.cardAlt, true: c.primary }} thumbColor="#fff" />;

  return <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: value }}
    onPress={() => onChange(!value)} style={({ pressed }) => [styles.control, pressed && { opacity: .76 }]}>
    <View pointerEvents="none" style={[styles.track, {
      borderColor: value ? material.selectedEdge : c.glass.edge,
      backgroundColor: value ? material.selectedFill : c.glass.surface,
    }]}>
      <GlassHighlight pill strong={value} />
      <Animated.View pointerEvents="none" style={[styles.thumb, {
        backgroundColor: c.glass.strong, borderColor: c.glass.edge,
        transform: [{ translateX: position.interpolate({ inputRange: [0, 1], outputRange: [0, 23] }) }],
      }]}>
        <GlassHighlight pill />
        <Ionicons name={value ? 'checkmark' : 'remove'} color={value ? c.primary : c.textSecondary} size={13} />
      </Animated.View>
    </View>
  </Pressable>;
}

const styles = StyleSheet.create({
  control: { minHeight: 44, justifyContent: 'center' },
  track: { width: 53, height: 29, borderRadius: 999, borderWidth: 1, justifyContent: 'center', paddingHorizontal: 3 },
  thumb: { width: 22, height: 22, borderRadius: 11, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
});
