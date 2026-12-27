import { createContext, useCallback, useContext, useMemo, useState, type ComponentRef, type ReactNode } from 'react';
import { useFocusEffect } from 'expo-router';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import {
  findNodeHandle, Image, Platform, requireNativeComponent, StyleSheet, UIManager, View,
  type StyleProp, type ViewProps, type ViewStyle,
} from 'react-native';

import { useAppAppearance, useAppColorScheme } from '@/lib/appearance';
import { useColors } from '@/theme';
import { WebBackdropRefraction } from './WebBackdropRefraction';

type LensProps = ViewProps & {
  backdropTag: number; backdropVersion: string; liveBackdrop: boolean;
  corner: number; refraction: number; refractionIndex: number; curvature: number; edgeWidth: number; specular: number; blur: number; edgeTint: string;
};
const Lens = Platform.OS === 'android' && Number(Platform.Version) >= 33
  && UIManager.getViewManagerConfig('FitplanLiquidLens')
  ? requireNativeComponent<LensProps>('FitplanLiquidLens') : null;

const Scene = createContext({ tag: 0, version: '', live: false });
const FloatingBackdrop = createContext<{ tag: number; version: string; register: (tag: number, version: string) => () => void } | undefined>(undefined);
const DockInset = createContext(0);
const SetDockInset = createContext<(value: number) => void>(() => {});
export const useGlassDockInset = () => useContext(DockInset);
export const useSetGlassDockInset = () => useContext(SetDockInset);

export function GlassOverlayProvider({ children }: { children: ReactNode }) {
  const [frame, setFrame] = useState({ tag: 0, version: '' });
  const register = useCallback((tag: number, version: string) => {
    const next = { tag, version };
    setFrame(next);
    return () => setFrame(current => current === next ? { tag: 0, version: '' } : current);
  }, []);
  const source = useMemo(() => ({ ...frame, register }), [frame, register]);
  const [dockInset, setDockInset] = useState(0);
  return <FloatingBackdrop.Provider value={source}>
    <SetDockInset.Provider value={setDockInset}>
      <DockInset.Provider value={dockInset}>{children}</DockInset.Provider>
    </SetDockInset.Provider>
  </FloatingBackdrop.Provider>;
}

function RegisterFloatingBackdrop({ tag, version, register }: { tag: number; version: string; register: (tag: number, version: string) => () => void }) {
  useFocusEffect(useCallback(() => {
    if (!tag) return;
    return register(tag, version);
  }, [tag, version, register]));
  return null;
}

export function ModalShade() {
  const c = useColors();
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, {
    backgroundColor: c.glass.scrim,
  }]} />;
}

export function GlassScene({ children, style, onLayout, dock = false, floating = false }: {
  children: ReactNode; style?: StyleProp<ViewStyle>; onLayout?: ViewProps['onLayout']; dock?: boolean; floating?: boolean;
}) {
  const c = useColors();
  const optics = c.glass.optics;
  const appearance = useAppAppearance();
  const overlay = useContext(FloatingBackdrop);
  const [tag, setTag] = useState(0);
  const [sceneTag, setSceneTag] = useState(0);
  const [loadedImage, setLoadedImage] = useState('');
  const attachBackdrop = useCallback((node: ComponentRef<typeof View> | null) => {
    if (Lens) setTag(node ? findNodeHandle(node) ?? 0 : 0);
  }, []);
  const attachScene = useCallback((node: ComponentRef<typeof View> | null) => {
    if (Lens) setSceneTag(node ? findNodeHandle(node) ?? 0 : 0);
  }, []);
  const showThrough = !!(floating && optics);
  const live = Boolean(showThrough && overlay?.tag);
  const sourceTag = live ? overlay!.tag : tag;
  const imageKey = appearance.scheme + ':' + appearance.tone + ':' + (appearance.currentId ?? 'default');
  const ownVersion = imageKey + ':' + (loadedImage === imageKey);
  const imageReady = useCallback(() => setLoadedImage(imageKey), [imageKey]);
  const version = live ? overlay!.version : ownVersion;
  const scene = useMemo(() => ({ tag: sourceTag, version, live }), [sourceTag, version, live]);
  const backgroundOpacity = appearance.currentId
    ? appearance.scheme === 'dark' ? .34 : .43
    : appearance.scheme === 'dark' ? .25 : .61;
  return (
    <Scene.Provider value={scene}>
      <View ref={Lens && overlay && !dock ? attachScene : undefined} collapsable={false} style={style} onLayout={onLayout}
        pointerEvents={showThrough ? 'box-none' : undefined}>
        {Lens && overlay && !dock ? <RegisterFloatingBackdrop tag={sceneTag} version={ownVersion} register={overlay.register} /> : null}
        {!showThrough && (!dock || optics) ? (
          <View ref={attachBackdrop} collapsable={false} pointerEvents="none" style={[StyleSheet.absoluteFill, {
            backgroundColor: c.bg, backgroundImage: c.glass.backdrop,
          }]}>
            {!dock ? <Image key={imageKey} source={appearance.background} resizeMode="cover" fadeDuration={0}
              onLoad={imageReady} style={[styles.track, { opacity: backgroundOpacity }]} /> : null}
            {optics ? <View style={[StyleSheet.absoluteFill, { backgroundImage: optics.ambient }]} /> : null}
          </View>
        ) : null}
        {children}
      </View>
    </Scene.Provider>
  );
}

type LiquidGlassProps = {
  shape?: 'rounded' | 'pill' | 'circle';
  opacity?: number; tint?: string; radius?: number;
  strength?: number; refractionIndex?: number; curvature?: number; edgeWidth?: number;
  highlight?: number; shadow?: number; blur?: number; edgeOnly?: boolean;
};

export function LiquidGlass({
  shape = 'rounded', opacity = .08, tint, radius = 17,
  strength = 30, refractionIndex = 1.46, curvature = 2.65, edgeWidth = shape === 'rounded' ? 12 : 8,
  highlight = .82, shadow = .54, blur = 0, edgeOnly = false,
}: LiquidGlassProps) {
  const scene = useContext(Scene);
  const c = useColors();
  const night = useAppColorScheme() === 'dark';
  const corner = shape === 'rounded' ? radius : 999;
  const browser = !edgeOnly && Platform.OS === 'web';
  const native = !edgeOnly && Platform.OS === 'ios' && isLiquidGlassAvailable();
  const android = !edgeOnly && Lens && scene.tag > 0;
  const edgeAlpha = Math.round(shadow * .28 * 255).toString(16).padStart(2, '0');
  const edgeShadow = 'inset 2px 3px 7px rgba(255,255,255,' + (highlight * (night ? .27 : .45))
    + '), inset -3px -3px 8px ' + c.glass.shadow + edgeAlpha;
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, {
    borderRadius: corner, overflow: 'hidden',
  }]}>
    {browser ? <WebBackdropRefraction radius={corner} strength={strength} index={refractionIndex} curvature={curvature}
      edgeWidth={edgeWidth} blur={blur} /> : null}
    {native ? <GlassView pointerEvents="none" style={StyleSheet.absoluteFill} glassEffectStyle="clear" /> : null}
    <View style={[StyleSheet.absoluteFill, { backgroundColor: tint ?? c.card, opacity, borderRadius: corner }]} />
    {android && Lens ? <Lens pointerEvents="none" style={StyleSheet.absoluteFill}
      backdropTag={scene.tag} backdropVersion={scene.version} liveBackdrop={scene.live}
      corner={corner} refraction={strength} refractionIndex={refractionIndex} curvature={curvature}
      edgeWidth={edgeWidth} specular={highlight * (night ? .63 : 1)} blur={blur} edgeTint={c.border} /> : null}
    <View style={[StyleSheet.absoluteFill, { borderRadius: corner, boxShadow: edgeShadow }]} />
  </View>;
}

export function GlassHighlight({ pill = false, strong = false, corner = 17, edgeOnly = false }: {
  pill?: boolean; strong?: boolean; corner?: number; edgeOnly?: boolean;
}) {
  const c = useColors();
  if (c.glass.optics) return <LiquidGlass shape={pill ? 'pill' : 'rounded'} radius={corner}
    strength={strong ? 34 : 30} opacity={strong ? .04 : .08} highlight={strong ? .94 : .82}
    shadow={strong ? .66 : .54} edgeOnly={edgeOnly} />;

  return <View pointerEvents="none" style={[styles.highlight, {
    borderRadius: pill ? 999 : 18, top: pill ? 3 : 1, left: pill ? '18%' : 9, right: pill ? '18%' : 9,
    backgroundImage: strong ? 'linear-gradient(180deg, #FFFFFF45, #FFFFFF00)' : c.glass.highlight,
  }]} />;
}

const styles = StyleSheet.create({
  track: { ...StyleSheet.absoluteFill, width: '100%', height: '100%' },
  highlight: { position: 'absolute', height: 16 },
});
