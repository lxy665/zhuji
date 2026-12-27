import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router/js-tabs';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { Animated, Keyboard, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { GlassHighlight, GlassOverlayProvider, GlassScene, LiquidGlass, useSetGlassDockInset } from '@/components/GlassDecor';
import { T } from '@/components/ui';
import { useApp } from '@/lib/store';
import { font, radius, space, useColors } from '@/theme';

type TabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>['tabBar']>>[0];
type Icon = keyof typeof Ionicons.glyphMap;
const tabs: Record<string, { title: string; filled: Icon; outline: Icon }> = {
  index: { title: '今日', filled: 'today', outline: 'today-outline' },
  calendar: { title: '日历', filled: 'calendar', outline: 'calendar-outline' },
  ai: { title: 'AI', filled: 'sparkles', outline: 'sparkles-outline' },
  stats: { title: '统计', filled: 'stats-chart', outline: 'stats-chart-outline' },
  settings: { title: '设置', filled: 'settings', outline: 'settings-outline' },
};
const tabInset = 4;

function GlassTabBar({ state, emitter, navigateToTab, insets }: TabBarProps) {
  const c = useColors();
  const { newSuggestionCount } = useApp();
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const [keyboard, setKeyboard] = useState(false);
  const slot = width / state.routes.length;
  const floating = Boolean(c.glass.optics) && !keyboard;
  const setDockInset = useSetGlassDockInset();
  useEffect(() => {
    if (!floating) setDockInset(0);
    return () => setDockInset(0);
  }, [floating, setDockInset]);
  const translation = useRef(new Animated.Value(0)).current;
  const ready = useRef(false);

  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setKeyboard(true));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKeyboard(false));
    return () => { show.remove(); hide.remove(); };
  }, []);

  useEffect(() => {
    if (!slot) return;
    const target = slot * state.index;
    if (reduced || !ready.current) {
      translation.setValue(target);
      ready.current = true;
      return;
    }
    const motion = Animated.spring(translation, { toValue: target, damping: 22, stiffness: 270, mass: 0.8, useNativeDriver: true });
    motion.start();
    return () => motion.stop();
  }, [slot, state.index, translation, reduced]);

  if (keyboard) return null;
  return (
    <GlassScene dock floating onLayout={event => {
      if (floating) setDockInset(Math.ceil(event.nativeEvent.layout.height));
    }} style={[styles.dock, floating && styles.floating, {
      paddingBottom: Math.max(space.sm, insets.bottom),
      paddingLeft: Math.max(space.md, insets.left),
      paddingRight: Math.max(space.md, insets.right),
    }]}>
      <View style={[styles.shell, {
        backgroundColor: c.glass.surface, borderColor: c.glass.edge, boxShadow: `0px 4px 18px ${c.glass.shadow}42`,
      }]}>
        {c.glass.optics ? <LiquidGlass shape="pill" opacity={.05} strength={37} edgeWidth={11} shadow={.76} />
          : <GlassHighlight pill />}
        <View style={styles.track} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
          {slot > 0 ? (
            <Animated.View pointerEvents="none" style={[styles.indicator, {
              width: Math.max(0, slot - tabInset * 2), backgroundColor: c.glass.optics?.selectedFill ?? c.primarySoft,
              borderColor: c.glass.edge, transform: [{ translateX: translation }],
            }]}>
              <GlassHighlight pill />
            </Animated.View>
          ) : null}
          {state.routes.map((route, index) => {
            const tab = tabs[route.name];
            if (!tab) return null;
            const focused = state.index === index;
            const count = route.name === 'ai' ? newSuggestionCount : 0;
            const color = focused ? c.primary : c.textSecondary;
            return (
              <Pressable
                key={route.key}
                accessibilityRole="tab"
                accessibilityLabel={count ? `${tab.title}，${count} 条新建议` : tab.title}
                accessibilityState={{ selected: focused }}
                aria-selected={focused}
                onPress={() => {
                  const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
                  if (!focused && !event.defaultPrevented) navigateToTab(route.key);
                }}
                onLongPress={() => emitter.emit({ type: 'tabLongPress', target: route.key })}
                style={({ pressed }) => [styles.tab, pressed && { opacity: 0.65 }]}>
                <View>
                  <Ionicons name={focused ? tab.filled : tab.outline} size={21} color={color} />
                  {count > 0 ? (
                    <View style={[styles.badge, { backgroundColor: c.danger }]}>
                      <T size={9} weight="700" color="#FFFFFF">{count > 99 ? '99+' : count}</T>
                    </View>
                  ) : null}
                </View>
                <T size={font.tiny} weight={focused ? '700' : '600'} color={color} numberOfLines={1}>{tab.title}</T>
              </Pressable>
            );
          })}
        </View>
      </View>
    </GlassScene>
  );
}

export default function TabsLayout() {
  return (
    <GlassOverlayProvider>
    <Tabs screenOptions={{ headerShown: false }} tabBar={(props) => <GlassTabBar {...props} />}>
      <Tabs.Screen name="index" options={{ title: tabs.index.title }} />
      <Tabs.Screen name="calendar" options={{ title: tabs.calendar.title }} />
      <Tabs.Screen name="ai" options={{ title: tabs.ai.title }} />
      <Tabs.Screen name="stats" options={{ title: tabs.stats.title }} />
      <Tabs.Screen name="settings" options={{ title: tabs.settings.title }} />
    </Tabs>
    </GlassOverlayProvider>
  );
}

const styles = StyleSheet.create({
  dock: { paddingTop: space.xs },
  floating: { position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 1 },
  shell: { padding: space.xs, borderWidth: 1, borderRadius: radius.pill },
  track: { flexDirection: 'row', position: 'relative' },
  indicator: { position: 'absolute', left: tabInset, top: 0, bottom: 0, borderRadius: radius.pill, borderWidth: 1 },
  tab: { flex: 1, minHeight: 49, alignItems: 'center', justifyContent: 'center', gap: 3 },
  badge: { position: 'absolute', top: -3, right: -11, borderRadius: radius.pill, minWidth: 15, paddingHorizontal: 3, alignItems: 'center' },
});
