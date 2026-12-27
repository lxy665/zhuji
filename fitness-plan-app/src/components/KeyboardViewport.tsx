import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import {
  Keyboard, Platform, ScrollView, TextInput, View, type ScrollViewInstance, type ScrollViewProps,
} from 'react-native';

export function KeyboardViewport({ children }: { children: ReactNode }) {
  const root = useRef<ComponentRef<typeof View>>(null);
  const [inset, setInset] = useState(0);
  const measure = useCallback(() => {
    if (Platform.OS === 'web') return;
    const keyboard = Keyboard.metrics();
    if (!keyboard) return;
    root.current?.measureInWindow((_x, y, _width, height) => {
      if (Keyboard.metrics()?.screenY === keyboard.screenY) {
        setInset(Math.max(0, Math.ceil(y + height - keyboard.screenY)));
      }
    });
  }, []);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const show = Keyboard.addListener('keyboardDidShow', measure);
    const hide = Keyboard.addListener('keyboardDidHide', () => setInset(0));
    return () => { show.remove(); hide.remove(); };
  }, [measure]);
  return <View ref={root} collapsable={false} style={{ flex: 1 }} onLayout={measure}>
    <View style={{ flex: 1, paddingBottom: inset }}>{children}</View>
  </View>;
}

const FocusField = createContext(() => {});
export const useRevealField = () => useContext(FocusField);

export function KeyboardScroll({ ref, onScroll, onLayout, children, ...props }: ScrollViewProps & {
  ref?: Ref<ScrollViewInstance>;
}) {
  const scroll = useRef<ScrollViewInstance | null>(null);
  const offset = useRef(0);
  const frame = useRef(0);
  const attach = useCallback((node: ScrollViewInstance | null) => {
    scroll.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref) ref.current = node;
  }, [ref]);
  const reveal = useCallback(() => {
    if (Platform.OS === 'web') return;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const keyboard = Keyboard.metrics();
      const field = TextInput.State.currentlyFocusedInput();
      const viewport = scroll.current;
      if (!viewport || !field || !keyboard) return;
      viewport.measureInWindow((_x, top, _width, height) => {
        field.measureInWindow((_left, y, _w, h) => {
          if (TextInput.State.currentlyFocusedInput() !== field || !Keyboard.isVisible()) return;
          const bottom = Math.min(top + height, keyboard.screenY);
          if (y + h + 12 > bottom) {
            viewport.scrollTo({ y: Math.max(0, offset.current + y + h + 12 - bottom), animated: true });
          }
        });
      });
    });
  }, []);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const keyboard = Keyboard.addListener('keyboardDidShow', reveal);
    return () => { keyboard.remove(); cancelAnimationFrame(frame.current); };
  }, [reveal]);
  return <FocusField.Provider value={reveal}>
    <ScrollView {...props} ref={attach} scrollEventThrottle={16} onScroll={event => {
      offset.current = event.nativeEvent.contentOffset.y;
      onScroll?.(event);
    }} onLayout={event => { onLayout?.(event); reveal(); }}>
      {children}
    </ScrollView>
  </FocusField.Provider>;
}
