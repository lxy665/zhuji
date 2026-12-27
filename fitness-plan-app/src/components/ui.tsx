import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import {
  Pressable,
  StyleProp,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  TextStyle,
  View,
  ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { font, radius, space, useColors } from '@/theme';

import { KeyboardScroll, KeyboardViewport, useRevealField } from './KeyboardViewport';
import { GlassToggle } from './GlassToggle';
import { GlassHighlight, GlassScene } from './GlassDecor';

export function Screen({
  children,
  scroll = true,
  edges = ['left', 'right', 'bottom'],
  contentStyle,
  bottomPadding = 110,
  header,
  footer,
}: {
  children: React.ReactNode;
  scroll?: boolean;
  edges?: ('top' | 'bottom' | 'left' | 'right')[];
  contentStyle?: StyleProp<ViewStyle>;
  bottomPadding?: number;
  header?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const inner = (
    <View style={[{ paddingHorizontal: space.lg, paddingBottom: bottomPadding, gap: space.md }, contentStyle]}>
      {children}
    </View>
  );
  return (
    <GlassScene style={{ flex: 1 }}>
      <SafeAreaView style={{ flex: 1 }} edges={edges}>
      <KeyboardViewport>
      {header}
      {scroll ? (
        <KeyboardScroll
          style={footer ? { flex: 1 } : undefined}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ flexGrow: 1 }}
          showsVerticalScrollIndicator={false}>
          {inner}
        </KeyboardScroll>
      ) : (
        <View style={{ flex: 1 }}>{inner}</View>
      )}
      {footer}
      </KeyboardViewport>
      </SafeAreaView>
    </GlassScene>
  );
}

export function T({
  children,
  style,
  size = font.body,
  weight = '400',
  color,
  numberOfLines,
  adjustsFontSizeToFit,
  selectable,
}: {
  children: React.ReactNode;
  style?: StyleProp<TextStyle>;
  size?: number;
  weight?: TextStyle['fontWeight'];
  color?: string;
  numberOfLines?: number;
  adjustsFontSizeToFit?: boolean;
  selectable?: boolean;
}) {
  const c = useColors();
  return (
    <Text
      numberOfLines={numberOfLines}
      adjustsFontSizeToFit={adjustsFontSizeToFit}
      selectable={selectable}
      style={[{ color: color ?? c.text, fontSize: size, fontWeight: weight, letterSpacing: size >= font.h2 ? -0.4 : undefined }, style]}>
      {children}
    </Text>
  );
}

export function Card({
  children,
  style,
  onPress,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
}) {
  const c = useColors();
  const base: StyleProp<ViewStyle> = [
    {
      backgroundColor: c.glass.surface,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: c.glass.edge,
      boxShadow: `0px 5px 15px ${c.glass.shadow}26`,
      padding: space.lg,
    },
    style,
  ];
  if (onPress) {
    return (
      <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [base, pressed && { opacity: 0.7 }]}>
        <GlassHighlight corner={radius.lg} />
        {children}
      </Pressable>
    );
  }
  return <View style={base}><GlassHighlight corner={radius.lg} />{children}</View>;
}

export function Row({
  children,
  style,
  gap = space.sm,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  gap?: number;
}) {
  return <View style={[{ flexDirection: 'row', alignItems: 'center', gap }, style]}>{children}</View>;
}

export function SectionHeader({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
}) {
  const c = useColors();
  return (
    <Row style={{ justifyContent: 'space-between', marginTop: space.sm }}>
      <View style={{ flex: 1 }}>
        <T size={font.h3} weight="600">
          {title}
        </T>
        {subtitle ? (
          <T size={font.small} color={c.textSecondary} style={{ marginTop: 2 }}>
            {subtitle}
          </T>
        ) : null}
      </View>
      {right}
    </Row>
  );
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({
  title,
  onPress,
  variant = 'primary',
  disabled,
  style,
  icon,
  compact,
}: {
  title: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  icon?: keyof typeof Ionicons.glyphMap;
  compact?: boolean;
}) {
  const c = useColors();
  const primaryFill = c.glass.optics?.primaryButtonFill ?? c.primaryFill;
  const bg =
    variant === 'primary'
      ? primaryFill
      : variant === 'danger'
        ? c.glass.optics ? '#F5A3AD45' : c.dangerSoft
        : variant === 'secondary'
          ? c.glass.surface
          : 'transparent';
  const fg =
    variant === 'primary'
      ? c.primaryText
      : variant === 'danger'
        ? c.danger
        : variant === 'secondary'
          ? c.text
          : c.primary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        {
          backgroundColor: bg,
          borderRadius: radius.pill,
          borderWidth: 1,
          borderColor: variant === 'secondary' || (variant === 'primary' && c.glass.optics) ? c.glass.edge : 'transparent',
          minHeight: 44,
          paddingHorizontal: compact ? space.md : space.lg,
          paddingVertical: compact ? space.sm : 13,
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'row',
          gap: 6,
          opacity: disabled ? 0.4 : pressed ? 0.75 : 1,
        },
        style,
      ]}>
      {variant !== 'ghost' ? <GlassHighlight pill strong={variant === 'primary'} /> : null}
      {icon ? <Ionicons name={icon} size={compact ? 16 : 18} color={fg} /> : null}
      <Text style={{ color: fg, flexShrink: 1, textAlign: 'center', fontWeight: '600', fontSize: compact ? font.small : font.body }}>
        {title}
      </Text>
    </Pressable>
  );
}

export function IconButton({
  name,
  onPress,
  color,
  size = 22,
  style,
  disabled,
  accessibilityLabel,
}: {
  name: keyof typeof Ionicons.glyphMap;
  onPress?: () => void;
  color?: string;
  size?: number;
  style?: StyleProp<ViewStyle>;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={10}
      style={({ pressed }) => [
        {
          padding: 7,
          borderRadius: radius.pill,
          backgroundColor: c.glass.optics ? c.glass.surface : undefined,
          opacity: disabled ? 0.35 : pressed ? 0.6 : 1,
        },
        style,
      ]}>
      {c.glass.optics ? <GlassHighlight pill /> : null}
      <Ionicons name={name} size={size} color={color ?? c.text} />
    </Pressable>
  );
}

export function IconCircle({
  name,
  onPress,
  accessibilityLabel,
  disabled,
  size = 44,
  iconSize = 22,
  bg,
  color,
  style,
}: {
  name: keyof typeof Ionicons.glyphMap;
  onPress?: () => void;
  accessibilityLabel?: string;
  disabled?: boolean;
  size?: number;
  iconSize?: number;
  bg?: string;
  color?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel}
      onPress={onPress} disabled={disabled} accessibilityState={{ disabled }}
      style={({ pressed }) => [
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: bg ?? c.glass.optics?.primaryButtonFill ?? c.primaryFill,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: pressed ? 0.75 : 1,
        },
        style,
      ]}>
      <GlassHighlight pill strong />
      <Ionicons name={name} size={iconSize} color={color ?? c.primaryText} />
    </Pressable>
  );
}

export function Chip({
  label,
  active,
  onPress,
  style,
}: {
  label: string;
  active?: boolean;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [
        {
          paddingHorizontal: 13,
          paddingVertical: 7,
          borderRadius: 999,
          backgroundColor: active ? c.glass.optics?.selectedFill ?? c.primarySoft : c.glass.surface,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: active ? c.glass.optics?.selectedEdge ?? c.border : c.glass.edge,
          opacity: pressed ? 0.7 : 1,
        },
        style,
      ]}>
      {c.glass.optics ? <GlassHighlight pill strong={active} /> : null}
      <Text
        style={{
          color: active && c.glass.optics ? c.primaryText : c.text,
          fontSize: font.small,
          fontWeight: c.glass.optics ? (active ? '700' : '500') : active ? '600' : '400',
        }}>
        {label}
      </Text>
    </Pressable>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  disabled,
}: {
  options: { label: string; value: T }[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  const c = useColors();
  return (
    <View
      style={{
        flexDirection: 'row',
        backgroundColor: c.glass.surface,
        borderRadius: radius.pill,
        borderWidth: 1,
        borderColor: c.glass.edge,
        padding: 3,
        gap: 3,
      }}>
      {c.glass.optics ? <GlassHighlight pill /> : null}
      {options.map((o) => {
        const active = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="tab"
            aria-selected={active}
            accessibilityState={{ selected: active, disabled }}
            disabled={disabled}
            onPress={() => onChange(o.value)}
            style={{
              flex: 1,
              paddingVertical: 8,
              minHeight: 42,
              borderRadius: radius.pill,
              backgroundColor: active ? c.glass.optics?.selectedFill ?? c.primarySoft : 'transparent',
              borderWidth: c.glass.optics && active ? 1 : 0,
              borderColor: c.glass.optics?.selectedEdge,
              alignItems: 'center',
              justifyContent: 'center',
            }}>
            {active ? <GlassHighlight pill strong={!!c.glass.optics} /> : null}
            <Text
              style={{
                textAlign: 'center',
                fontSize: font.small,
                fontWeight: active ? '600' : '400',
                color: active ? c.text : c.textSecondary,
              }}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function TextField({
  label,
  value,
  onChangeText,
  placeholder,
  keyboardType,
  multiline,
  suffix,
  trailing,
  style,
  inputStyle,
  editable = true,
  onFocus,
  onBlur,
  ...rest
}: TextInputProps & {
  label?: string;
  suffix?: string;
  trailing?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  inputStyle?: StyleProp<TextStyle>;
}) {
  const c = useColors();
  const [focused, setFocused] = useState(false);
  const reveal = useRevealField();
  return (
    <View style={style}>
      {label ? (
        <T size={font.small} color={c.textSecondary} style={{ marginBottom: 6 }}>
          {label}
        </T>
      ) : null}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          backgroundColor: c.glass.strong,
          borderRadius: multiline ? radius.md : radius.pill,
          borderWidth: 1,
          borderColor: focused ? c.primary : c.border,
          paddingHorizontal: 14,
        }}>
        {c.glass.optics ? <GlassHighlight pill={!multiline} corner={radius.md} /> : null}
        <TextInput
          {...rest}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={c.textMuted}
          keyboardType={keyboardType}
          multiline={multiline}
          editable={editable}
          onFocus={(event) => { setFocused(true); reveal(); onFocus?.(event); }}
          onBlur={(event) => { setFocused(false); onBlur?.(event); }}
          style={[
            {
              flex: 1,
              color: c.text,
              fontSize: font.body,
              paddingVertical: multiline ? 10 : 11,
              minHeight: multiline ? 72 : undefined,
              textAlignVertical: multiline ? 'top' : 'center',
            },
            inputStyle,
          ]}
        />
        {suffix ? (
          <T size={font.small} color={c.textMuted} style={{ marginLeft: 6 }}>
            {suffix}
          </T>
        ) : null}
        {trailing}
      </View>
    </View>
  );
}

export function ToggleRow({
  label,
  description,
  value,
  onValueChange,
}: {
  label: string;
  description?: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
}) {
  const c = useColors();
  return (
    <Row style={{ justifyContent: 'space-between' }}>
      <View style={{ flex: 1, paddingRight: 12 }}>
        <T size={font.body} weight="500">
          {label}
        </T>
        {description ? (
          <T size={font.small} color={c.textSecondary} style={{ marginTop: 2 }}>
            {description}
          </T>
        ) : null}
      </View>
      <GlassToggle label={label} value={value} onChange={onValueChange} />
    </Row>
  );
}

export function EmptyState({
  icon = 'calendar-outline',
  title,
  hint,
  action,
}: {
  icon?: keyof typeof Ionicons.glyphMap;
  title: string;
  hint?: string;
  action?: React.ReactNode;
}) {
  const c = useColors();
  return (
    <View style={{ alignItems: 'center', paddingVertical: space.xxl, gap: space.sm }}>
      <View
        style={{
          width: 64,
          height: 64,
          borderRadius: 32,
          backgroundColor: c.primarySoft,
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 4,
        }}>
        <Ionicons name={icon} size={30} color={c.primary} />
      </View>
      <T size={font.h3} weight="600">
        {title}
      </T>
      {hint ? (
        <T size={font.small} color={c.textSecondary} style={{ textAlign: 'center', maxWidth: 280 }}>
          {hint}
        </T>
      ) : null}
      {action ? <View style={{ marginTop: 8 }}>{action}</View> : null}
    </View>
  );
}

export function Stepper({
  label,
  value,
  onChange,
  min = 0,
  max = 99,
  suffix,
}: {
  label?: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  suffix?: string;
}) {
  const c = useColors();
  const btn = (icon: 'remove' | 'add', next: number, disabled: boolean) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={icon === 'add' ? `增加${label ?? ''}` : `减少${label ?? ''}`}
      hitSlop={7}
      disabled={disabled}
      onPress={() => onChange(next)}
      style={({ pressed }) => ({
        width: 30,
        height: 30,
        borderRadius: radius.pill,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: c.glass.optics ? c.glass.surface : c.card,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: c.border,
        opacity: disabled ? 0.35 : pressed ? 0.6 : 1,
      })}>
      {c.glass.optics ? <GlassHighlight pill /> : null}
      <Ionicons name={icon} size={17} color={c.text} />
    </Pressable>
  );
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      {label ? (
        <T size={font.small} color={c.textSecondary} style={{ flex: 1 }}>
          {label}
        </T>
      ) : null}
      {btn('remove', Math.max(min, value - 1), value <= min)}
      <View style={{ minWidth: 58, alignItems: 'center' }}>
        <T size={font.body} weight="700">
          {value}
          {suffix ? <T size={font.tiny} color={c.textSecondary}>{` ${suffix}`}</T> : null}
        </T>
      </View>
      {btn('add', Math.min(max, value + 1), value >= max)}
    </View>
  );
}

export function Divider({ style }: { style?: StyleProp<ViewStyle> }) {
  const c = useColors();
  return (
    <View style={[{ height: StyleSheet.hairlineWidth, backgroundColor: c.border }, style]} />
  );
}

export function Badge({
  label,
  tone = 'primary',
}: {
  label: string;
  tone?: 'primary' | 'success' | 'warning' | 'danger' | 'neutral';
}) {
  const c = useColors();
  const map = {
    primary: { bg: c.primarySoft, fg: c.primary },
    success: { bg: c.successSoft, fg: c.success },
    warning: { bg: c.warningSoft, fg: c.warning },
    danger: { bg: c.dangerSoft, fg: c.danger },
    neutral: { bg: c.cardAlt, fg: c.textSecondary },
  };
  const t = map[tone];
  return (
    <View
      style={{
        backgroundColor: t.bg,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: radius.pill,
      }}>
      <Text style={{ color: t.fg, fontSize: font.tiny, fontWeight: '600' }}>{label}</Text>
    </View>
  );
}