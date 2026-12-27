import { Ionicons } from '@expo/vector-icons';
import { useRef, useState } from 'react';
import { Keyboard, Modal, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { formatDateFull, pad2, todayStr } from '@/lib/date';
import { font, radius, space, useColors } from '@/theme';
import { GlassCalendar } from './GlassCalendar';
import { GlassHighlight } from './GlassDecor';
import { Button, Card, Row, T } from './ui';

type PickerProps = {
  label: string;
  value?: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
};

export function DateField(props: PickerProps & { minDate?: string; maxDate?: string; yearMonthJump?: boolean; clearable?: boolean }) {
  return <PickerField {...props} mode="date" />;
}

export function TimeField(props: PickerProps & { clearable?: boolean }) {
  return <PickerField {...props} mode="time" />;
}

function PickerField({ label, value, onChange, disabled, style, mode, minDate, maxDate, clearable, yearMonthJump }: PickerProps & {
  mode: 'date' | 'time';
  minDate?: string;
  maxDate?: string;
  clearable?: boolean;
  yearMonthJump?: boolean;
}) {
  const c = useColors();
  const [open, setOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpMonth, setJumpMonth] = useState('');
  const [visibleMonth, setVisibleMonth] = useState('');
  const isDate = mode === 'date';
  const formatted = value && isDate ? formatDateFull(value) : value?.slice(0, 5);
  const day = value || todayStr();
  const monthAnchor = minDate && day < minDate ? minDate : maxDate && day > maxDate ? maxDate : day;

  function finish(next: string) {
    setOpen(false);
    onChange(next);
  }

  return <View style={[{ gap: space.xs, minWidth: 0 }, style]}>
    <T size={font.small} weight="600">{label}</T>
    <Pressable accessibilityRole="button" accessibilityLabel={label + '，' + (formatted || '未选择')}
      disabled={disabled} onPress={() => { Keyboard.dismiss(); setJumpOpen(false); setJumpMonth(''); setVisibleMonth(monthAnchor); setOpen(true); }}
      style={({ pressed }) => [styles.field, {
        backgroundColor: c.glass.surface, borderColor: c.glass.edge, opacity: disabled ? 0.5 : pressed ? 0.75 : 1,
      }]}>
      <GlassHighlight pill />
      <T numberOfLines={1} adjustsFontSizeToFit style={{ flex: 1 }} color={formatted ? c.text : c.textSecondary}>{formatted || (isDate ? '选择日期' : '选择时间')}</T>
      <Ionicons name={isDate ? 'calendar-outline' : 'time-outline'} color={c.primary} size={20} />
    </Pressable>
    {open ? <Modal animationType="fade" transparent onRequestClose={() => setOpen(false)}>
      <View style={styles.modal}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} />
        <Card style={[styles.panel, { backgroundColor: c.glass.dialogSurface }]}>
          <ScrollView scrollEnabled={isDate} bounces={false} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
            contentContainerStyle={{ gap: space.sm }}>
            <T size={font.h3} weight="700">{label}</T>
            {isDate ? <>
              {jumpOpen ? <CalendarJump month={visibleMonth || monthAnchor} min={minDate ?? '1900-01-01'}
                max={maxDate ?? todayStr()} onConfirm={next => {
                  setJumpMonth(next);
                  setVisibleMonth(next);
                  setJumpOpen(false);
                }} cancel={() => setJumpOpen(false)} /> : <>
                {yearMonthJump ? <Button title="选择年份和月份" variant="secondary" onPress={() => setJumpOpen(true)} /> : null}
                <GlassCalendar key={jumpMonth} firstDay={1} initialDate={jumpMonth || (yearMonthJump ? visibleMonth : '') || monthAnchor}
                  minDate={minDate} maxDate={maxDate} hideExtraDays disableAllTouchEventsForDisabledDays enableSwipeMonths
                  onMonthChange={yearMonthJump ? ({ dateString }) => setVisibleMonth(dateString) : undefined}
                  markedDates={value ? { [value]: { selected: true } } : {}}
                  onDayPress={({ dateString }) => finish(dateString)} />
                <Row>
                  <Button title="取消" variant="secondary" onPress={() => setOpen(false)} style={{ flex: 1 }} />
                  {clearable && value ? <Button title="清除日期" variant="secondary" onPress={() => finish('')} style={{ flex: 1 }} /> : null}
                </Row>
              </>}
            </> : <ClockWheel value={value} onConfirm={finish} close={() => setOpen(false)}
              clear={clearable && value ? () => finish('') : undefined} />}
          </ScrollView>
        </Card>
      </View>
    </Modal> : null}
  </View>;
}

const rowHeight = 48;

function WheelColumn({ label, count, value, change, format = pad2 }: {
  label: string;
  count: number;
  value: number;
  change: (value: number) => void;
  format?: (index: number) => string;
}) {
  const c = useColors();
  const wheel = useRef<ScrollViewInstance>(null);
  const initial = useRef(value);

  function select(next: number) {
    const index = Math.max(0, Math.min(count - 1, next));
    change(index);
    wheel.current?.scrollTo({ y: index * rowHeight, animated: false });
  }

  return <View style={{ flex: 1 }}>
    <T size={font.small} color={c.textSecondary} style={styles.center}>{label}</T>
    <View accessibilityRole="adjustable" accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: count - 1, now: value }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent }) => select(value + (nativeEvent.actionName === 'increment' ? 1 : -1))}
      style={{ height: rowHeight * 3 }}>
      <View pointerEvents="none" style={[styles.wheelMarker, {
        backgroundColor: c.glass.optics?.selectedFill ?? c.primarySoft, borderColor: c.glass.edge,
      }]} />
      <ScrollView ref={wheel} onLayout={() => wheel.current?.scrollTo({ y: initial.current * rowHeight, animated: false })}
        nestedScrollEnabled snapToInterval={rowHeight} decelerationRate="fast" bounces={false}
        accessibilityLabel={label + '滚轮'} showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingVertical: rowHeight }}
        scrollEventThrottle={16} onScroll={({ nativeEvent }) => {
          const index = Math.round(nativeEvent.contentOffset.y / rowHeight);
          change(Math.max(0, Math.min(count - 1, index)));
        }}>
        {Array.from({ length: count }, (_, index) => (
          <Pressable key={index} onPress={() => select(index)} accessibilityRole="button"
            accessibilityLabel={format(index) + label} accessibilityState={{ selected: index === value }} style={styles.wheelItem}>
            <T size={index === value ? font.h3 : font.body} weight={index === value ? '700' : '400'}
              color={index === value ? c.text : c.textSecondary}>{format(index)}</T>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  </View>;
}

function CalendarJump({ month, min, max, onConfirm, cancel }: {
  month: string; min: string; max: string; onConfirm: (month: string) => void; cancel: () => void;
}) {
  const base = Number(min.slice(0, 4));
  const last = Number(max.slice(0, 4));
  const [year, setYear] = useState(Number(month.slice(0, 4)) - base);
  const [monthIndex, setMonthIndex] = useState(Number(month.slice(5, 7)) - 1);
  function confirm() {
    const target = (base + year) + '-' + pad2(monthIndex + 1) + '-01';
    onConfirm(target < min ? min : target > max ? max : target);
  }
  return <>
    <Row><WheelColumn label="年" count={last - base + 1} value={year} change={setYear} format={index => String(base + index)} />
      <WheelColumn label="月" count={12} value={monthIndex} change={setMonthIndex} format={index => pad2(index + 1)} /></Row>
    <Row>
      <Button title="取消" variant="secondary" onPress={cancel} style={{ flex: 1 }} />
      <Button title="查看日历" onPress={confirm} style={{ flex: 1 }} />
    </Row>
  </>;
}

function ClockWheel({ value, onConfirm, close, clear }: {
  value?: string;
  onConfirm: (time: string) => void;
  close: () => void;
  clear?: () => void;
}) {
  const [h, m] = /^([01]\d|2[0-3]):[0-5]\d/.test(value ?? '') ? value!.split(':').map(Number) : [19, 0];
  const [hour, setHour] = useState(h);
  const [minute, setMinute] = useState(m);
  return <>
    <Row><WheelColumn label="小时" count={24} value={hour} change={setHour} />
      <WheelColumn label="分钟" count={60} value={minute} change={setMinute} /></Row>
    <Row>
      <Button title="取消" variant="secondary" onPress={close} style={{ flex: 1 }} />
      {clear ? <Button title="清除" variant="secondary" onPress={clear} /> : null}
      <Button title="确认" onPress={() => onConfirm(pad2(hour) + ':' + pad2(minute))} style={{ flex: 1 }} />
    </Row>
  </>;
}

const styles = StyleSheet.create({
  field: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md,
    minHeight: 48, borderRadius: 999, borderWidth: 1, overflow: 'hidden' },
  modal: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.md, backgroundColor: '#111B342D' },
  panel: { width: '100%', maxWidth: 410, maxHeight: '90%', padding: space.md },
  center: { textAlign: 'center' },
  wheelMarker: { position: 'absolute', left: 4, right: 4, top: rowHeight, height: rowHeight,
    borderWidth: 1, borderRadius: radius.md },
  wheelItem: { height: rowHeight, alignItems: 'center', justifyContent: 'center' },
});
