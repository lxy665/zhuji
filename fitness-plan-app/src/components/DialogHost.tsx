import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useRef, useState, type ComponentRef, type PropsWithChildren } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { setDialogHandler, type DialogRequest } from '@/lib/dialog';
import { font, radius, space, useColors } from '@/theme';

import { GlassHighlight, ModalShade } from './GlassDecor';
import { ModalFrost } from './ModalFrost';
import { Button, T } from './ui';

export function DialogHost({ children }: PropsWithChildren) {
  const c = useColors();
  const reduced = useReducedMotion();
  const source = useRef<ComponentRef<typeof View>>(null);
  const [queue, setQueue] = useState<DialogRequest[]>([]);

  useEffect(() => setDialogHandler((req) => setQueue((q) => [...q, req])), []);

  const current = queue[0];
  const success = current?.kind === 'alert' && current.success;

  const finish = (value: string | boolean | null) => {
    if (!current) return;
    if (current.kind === 'alert') current.resolve();
    else if (current.kind === 'confirm') current.resolve(value === true);
    else current.resolve(typeof value === 'string' ? value : null);
    setQueue((q) => q.slice(1));
  };

  const cancel = () => {
    if (!current) return;
    finish(current.kind === 'choose' ? null : false);
  };

  return (
    <>
      <View
        ref={source}
        collapsable={false}
        style={styles.content}
        accessibilityElementsHidden={!!current}
        importantForAccessibility={current ? 'no-hide-descendants' : 'auto'}>
        {children}
      </View>
      <Modal
        visible={!!current}
        transparent
        animationType={reduced ? 'none' : 'fade'}
        statusBarTranslucent
        onRequestClose={cancel}>
        <View style={styles.overlay}>
          <ModalShade />
          <Pressable style={StyleSheet.absoluteFill} onPress={cancel} />
          <View
            accessibilityViewIsModal
            style={{
              borderRadius: radius.xl,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: c.glass.edge,
              padding: space.lg,
              gap: space.md,
              maxWidth: 420,
              width: '100%',
              alignSelf: 'center',
              shadowColor: '#000',
              shadowOpacity: 0.25,
              shadowRadius: 24,
              shadowOffset: { width: 0, height: 12 },
              elevation: 16,
            }}>
            {current ? <ModalFrost source={source} style={styles.frost} /> : null}
            <GlassHighlight corner={radius.xl} edgeOnly />
            {current ? (
              <>
                {success && (
                  <View accessible={false} style={{ alignSelf: 'center', marginTop: 4, width: 60, height: 60,
                    borderRadius: 30, alignItems: 'center', justifyContent: 'center',
                    backgroundColor: c.glass.surface, borderColor: c.glass.edge, borderWidth: 1 }}>
                    <GlassHighlight pill />
                    <Ionicons name="checkmark-circle" color={c.primary} size={40} />
                  </View>
                )}
                <T size={font.h3} weight="700" style={success ? { textAlign: 'center' } : undefined}>
                  {current.title}
                </T>
                {current.message ? (
                  <T size={font.body} color={c.textSecondary} style={{ lineHeight: 21, textAlign: success ? 'center' : 'auto' }}>
                    {current.message}
                  </T>
                ) : null}

                {current.kind === 'choose' ? (
                  <View style={{ gap: space.sm, marginTop: 2 }}>
                    {current.choices.map((ch) => (
                      <Button
                        key={ch.value}
                        title={ch.text}
                        compact
                        variant={ch.danger ? 'danger' : 'secondary'}
                        onPress={() => finish(ch.value)}
                      />
                    ))}
                  </View>
                ) : null}

                {current.kind === 'confirm' ? (
                  <View style={{ flexDirection: 'row', gap: space.sm, marginTop: 2 }}>
                    <Button
                      title="取消"
                      compact
                      variant="secondary"
                      style={{ flex: 1 }}
                      onPress={() => finish(false)}
                    />
                    <Button
                      title={current.confirmText}
                      compact
                      variant="danger"
                      style={{ flex: 1 }}
                      onPress={() => finish(true)}
                    />
                  </View>
                ) : current.kind === 'alert' ? (
                  <Button
                    title={current.confirmText}
                    compact
                    style={{ marginTop: 2 }}
                    onPress={() => finish(null)}
                  />
                ) : (
                  <Button
                    title="取消"
                    compact
                    variant="ghost"
                    style={{ marginTop: 2 }}
                    onPress={() => finish(null)}
                  />
                )}
              </>
            ) : null}
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  content: { flex: 1 },
  frost: { borderRadius: radius.xl },
  overlay: { flex: 1, justifyContent: 'center', padding: space.xl },
});