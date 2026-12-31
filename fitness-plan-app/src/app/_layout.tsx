import '@/lib/calendarLocale';
import { UpdatePrompt } from '@/components/UpdatePrompt';
import { useCallback, useEffect, useState, type ReactNode } from 'react';

import {
  DarkTheme,
  DefaultTheme,
  Stack,
  ThemeProvider,
  useRootNavigationState,
  useRouter,
} from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Linking, StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import CloudScreen from './cloud';
import { ShareInbox } from './share-plan';

import { CloudProvider, useCloud } from '@/lib/cloudProvider';
import { AppAppearanceProvider, useAppColorScheme } from '@/lib/appearance';
import { AppProvider, useApp } from '@/lib/store';
import type { Settings } from '@/lib/types';
import { useColors } from '@/theme';
import { shareToken } from '@/lib/planSharing';
import { rememberShareForSignIn, takeShareAfterSignIn } from '@/lib/shareLanding';
import { DialogHost } from '@/components/DialogHost';
import { GlassHighlight, GlassScene } from '@/components/GlassDecor';

function RootNavigator() {
  const cloud = useCloud();
  const router = useRouter();
  const navigation = useRootNavigationState();
  useEffect(() => {
    if (navigation?.key && cloud.goToToday) {
      const token = takeShareAfterSignIn();
      if (token) router.replace({ pathname: '/share-plan', params: { token } });
      else router.replace('/');
      cloud.controller.clearLanding();
    }
  }, [cloud.controller, cloud.goToToday, navigation?.key, router]);
  const c = useColors();
  const scheme = useAppColorScheme();
  const reduced = useReducedMotion();
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
  const navTheme = {
    ...base,
    colors: {
      ...base.colors,
      background: c.bg,
      card: c.card,
      text: c.text,
      border: c.border,
      primary: c.primary,
      notification: c.danger,
    },
  };

  return (
    <ThemeProvider value={navTheme}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: c.glass.strong },
          headerBackground: () => (
            c.glass.optics ? <GlassScene dock style={StyleSheet.absoluteFill}>
              <GlassHighlight corner={0} />
            </GlassScene> : <View style={[StyleSheet.absoluteFill, { backgroundColor: c.glass.strong }]}><GlassHighlight /></View>
          ),
          animation: reduced ? 'none' : 'default',
          headerTintColor: c.text,
          headerTitleStyle: { fontWeight: '600' },
          headerShadowVisible: false,
          contentStyle: { backgroundColor: c.bg },
        }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="plan/new" options={{ title: '训练计划' }} />
        <Stack.Screen name="plan/[id]" options={{ title: '计划详情' }} />
        <Stack.Screen name="workout/[id]" options={{ headerShown: false }} />
        <Stack.Screen name="challenges" options={{ title: "训练挑战" }} />
        <Stack.Screen name="account" options={{ title: '账号' }} />
        <Stack.Screen name="cloud" options={{ title: cloud.account && !cloud.needsLogin && !cloud.adding ? '云同步' : '账号' }} />
        <Stack.Screen name="arrange" options={{ title: '我的训练目标', headerShown: false }} />
        <Stack.Screen name="replan/[id]" options={{ title: '调整训练计划' }} />
        <Stack.Screen name="goal-overview" options={{ title: '训练安排' }} />
        <Stack.Screen name="goal-task" options={{ title: '添加训练任务' }} />
        <Stack.Screen name="goals" options={{ title: '训练目标' }} />
        <Stack.Screen name="batch-delete" options={{ title: '批量删除' }} />
        <Stack.Screen name="calendar-share" options={{ title: '分享日历训练' }} />
        <Stack.Screen name="goal-share" options={{ title: '分享训练目标' }} />
        <Stack.Screen name="share-plan" options={{ title: '接收计划' }} />
      </Stack>
    </ThemeProvider>
  );
}

function TrainingAppearance({ children }: { children: ReactNode }) {
  const { data, setSettings } = useApp();
  const update = useCallback((appearance: NonNullable<Settings['appearance']>) =>
    setSettings({ appearance }), [setSettings]);
  return <AppAppearanceProvider synced={data.settings.appearance} onAppearanceChange={update}>
    {children}
  </AppAppearanceProvider>;
}

function AccountLayout() {
  const cloud = useCloud();
  const [incoming, setIncoming] = useState<string>();
  const [signIn, setSignIn] = useState(false);
  const signedIn = (cloud.account && !cloud.needsLogin) || cloud.guest;
  useEffect(() => {
    if (signedIn) return;
    let active = true;
    const open = (url: string | null | undefined) => {
      const token = url ? shareToken(url) : undefined;
      if (active && token) { setIncoming(token); setSignIn(false); }
    };
    void Linking.getInitialURL().then(open).catch(() => {});
    const listener = Linking.addEventListener('url', ({ url }) => open(url));
    return () => { active = false; listener.remove(); };
  }, [signedIn]);
  if (!cloud.loaded) return null;
  return (
    <AppProvider>
      <TrainingAppearance><DialogHost><UpdatePrompt />
        {signedIn ? <RootNavigator key={cloud.controller.getScope() || 'local'} />
          : incoming && !signIn ? <ShareInbox incoming={incoming} onExit={() => setSignIn(true)} onLogin={token => {
            rememberShareForSignIn(token);
            setSignIn(true);
          }} /> : <CloudScreen requireEntry />}
      </DialogHost></TrainingAppearance>
    </AppProvider>
  );
}

export default function RootLayout() {
  return <CloudProvider><AccountLayout /></CloudProvider>;
}