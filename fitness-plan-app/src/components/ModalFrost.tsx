import { useEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { Image } from 'expo-image';
import { Platform, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';
import { captureRef } from 'react-native-view-shot';

import { useColors } from '@/theme';

type FrostView = ComponentRef<typeof View>;
type Frame = { x: number; y: number; width: number; height: number };
type Snapshot = { uri: string; width: number; height: number; left: number; top: number };

const webFrost: ViewStyle & { backdropFilter: string } = { backdropFilter: 'blur(18px)' };

function frameOf(view: FrostView): Promise<Frame> {
  return new Promise(resolve => view.measureInWindow((x, y, width, height) => resolve({ x, y, width, height })));
}

export function ModalFrost({ source, ready = true, style }: {
  source: RefObject<FrostView | null>;
  ready?: boolean;
  style?: ViewStyle;
}) {
  const c = useColors();
  const layer = useRef<FrostView>(null);
  const { width, height } = useWindowDimensions();
  const [layout, setLayout] = useState('');
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [displayedUri, setDisplayedUri] = useState<string>();
  const supportsWebFrost = Platform.OS === 'web' && globalThis.CSS?.supports('backdrop-filter', 'blur(18px)');

  useEffect(() => {
    if (Platform.OS === 'web' || !layout || !ready || !source.current || !layer.current) return;
    const backdrop = source.current;
    const overlay = layer.current;
    let cancelled = false;

    async function captureBackground() {
      const [page, panel] = await Promise.all([frameOf(backdrop), frameOf(overlay)]);
      if (cancelled || !page.width || !page.height || !panel.width || !panel.height) return;
      const previewWidth = Math.min(Math.round(page.width), 320);
      const image = await captureRef(backdrop, {
        format: 'png',
        width: previewWidth,
        height: Math.max(1, Math.round(previewWidth * page.height / page.width)),
        result: 'base64',
        snapshotContentContainer: false,
      });
      if (!cancelled) {
        setSnapshot({
          uri: 'data:image/png;base64,' + image,
          width: page.width,
          height: page.height,
          left: page.x - panel.x,
          top: page.y - panel.y,
        });
      }
    }

    void captureBackground().catch(() => { if (!cancelled) setSnapshot(undefined); });
    return () => { cancelled = true; };
  }, [source, ready, layout, width, height]);

  return (
    <View ref={layer} collapsable={false} pointerEvents="none"
      onLayout={({ nativeEvent: { layout: box } }) => setLayout(`${box.x},${box.y},${box.width},${box.height}`)}
      style={[StyleSheet.absoluteFill, styles.clip, style, supportsWebFrost && webFrost]}>
      {Platform.OS !== 'web' && snapshot ? (
        <Image source={{ uri: snapshot.uri }} blurRadius={24} contentFit="fill" cachePolicy="none"
          onDisplay={() => setDisplayedUri(snapshot.uri)}
          onError={() => setSnapshot(undefined)}
          style={[styles.snapshot, {
            left: snapshot.left, top: snapshot.top, width: snapshot.width, height: snapshot.height,
          }]} />
      ) : null}
      <View style={[StyleSheet.absoluteFill, {
        backgroundColor: supportsWebFrost || (snapshot && displayedUri === snapshot.uri) ? c.glass.modalTint : c.glass.dialogSurface,
      }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  snapshot: { position: 'absolute' },
});
