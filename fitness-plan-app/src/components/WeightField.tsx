import { useEffect, useRef, useState } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { TextField } from './ui';

export function WeightField({ label, value, onChange, style }: {
  label: string;
  value?: number;
  onChange: (value?: number) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const [input, setInput] = useState(value === undefined ? '' : String(value));
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setInput(value === undefined ? '' : String(value));
  }, [value]);
  return (
    <TextField label={label} accessibilityLabel={label} suffix="kg" value={input} style={style}
      keyboardType="decimal-pad" inputMode="decimal"
      onFocus={() => { editing.current = true; }}
      onBlur={() => {
        editing.current = false;
        setInput(value === undefined ? '' : String(value));
      }}
      onChangeText={(raw) => {
        const normalized = raw.replace(/[,，。]/g, '.');
        if (!/^\d{0,9}(\.\d{0,3})?$/.test(normalized)) return;
        setInput(normalized);
        if (!normalized) onChange(undefined);
        else if (normalized !== '.') onChange(Number(normalized));
      }}
    />
  );
}
