import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Calendar, LocaleConfig, type CalendarProps, type DateData } from 'react-native-calendars';
import BasicDay from 'react-native-calendars/src/calendar/day/basic';
import type { DayProps } from 'react-native-calendars/src/calendar/day';

import { formatDateFull, isoWeekday } from '@/lib/date';
import { useColors } from '@/theme';
import { GlassHighlight } from './GlassDecor';

const months = Array.from({ length: 12 }, (_, index) => (index + 1) + '月');
const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
LocaleConfig.locales['zh-fitplan'] = {
  monthNames: months, monthNamesShort: months,
  dayNames: weekdays.map(day => '星期' + day), dayNamesShort: weekdays, today: '今天',
};
LocaleConfig.defaultLocale = 'zh-fitplan';

function GlassDay({ date, ...props }: DayProps & { date?: DateData }) {
  const { marking, markingType, state } = props;
  const dayProps = { ...props, date: date?.dateString, accessibilityLabel: date ? formatDateFull(date.dateString) : props.accessibilityLabel };
  const c = useColors();
  if (markingType === 'period' && date) return <GlassRangeDay {...props} date={date} />;
  const selected = marking?.selected || state === 'selected';
  if (!selected) return <BasicDay {...dayProps} />;

  return <View style={styles.day}>
    <View pointerEvents="none" style={[styles.dateGlass, {
      backgroundColor: c.glass.optics?.selectedFill ?? c.primarySoft,
      borderColor: c.glass.optics?.selectedEdge ?? c.border,
    }]}>
      <GlassHighlight pill strong />
    </View>
    <BasicDay {...dayProps} marking={{
      ...marking, selected: true, selectedColor: 'transparent', selectedTextColor: c.primaryText,
    }} />
  </View>;
}

function GlassRangeDay({ date, marking, state, onPress, onLongPress, accessibilityLabel, children, testID,
  disableAllTouchEventsForDisabledDays, disableAllTouchEventsForInactiveDays }: DayProps & { date: DateData }) {
  const c = useColors();
  const weekday = isoWeekday(date.dateString);
  const start = !!marking?.startingDay;
  const end = !!marking?.endingDay;
  const single = start && end;
  const capLeft = start || weekday === 1 || date.day === 1;
  const capRight = end || weekday === 7 || date.day === new Date(date.year, date.month, 0).getDate();
  const edge = c.glass.optics?.selectedEdge ?? c.border;
  const fill = (c.glass.optics?.selectedFill ?? c.primarySoft).slice(0, 7) + '82';
  const stronger = (c.glass.optics?.selectedFill ?? c.primarySoft).slice(0, 7) + '55';
  const disabled = marking?.disableTouchEvent ?? (
    ((marking?.disabled ?? state === 'disabled') && disableAllTouchEventsForDisabledDays)
    || ((marking?.inactive ?? state === 'inactive') && disableAllTouchEventsForInactiveDays));
  const label = !marking ? accessibilityLabel : formatDateFull(date.dateString) + (single ? '，已选日期' : start ? '，开始日期' : end ? '，结束日期' : '，在选定日期范围内');
  const leftRadius = capLeft ? 17 : 0;
  const rightRadius = capRight ? 17 : 0;
  return <Pressable testID={testID} accessibilityRole="button" accessibilityState={{ selected: Boolean(marking), disabled }}
    accessibilityLabel={label} disabled={disabled} onPress={() => onPress?.(date)}
    onLongPress={onLongPress ? () => onLongPress(date) : undefined}
    style={styles.rangeDay}>
    {marking ? <View pointerEvents="none" style={[styles.rangeBand, {
      left: capLeft ? 3 : 0, right: capRight ? 3 : 0, backgroundColor: fill, borderColor: edge,
      borderTopLeftRadius: leftRadius, borderBottomLeftRadius: leftRadius,
      borderTopRightRadius: rightRadius, borderBottomRightRadius: rightRadius,
      borderLeftWidth: capLeft ? StyleSheet.hairlineWidth : 0,
      borderRightWidth: capRight ? StyleSheet.hairlineWidth : 0,
    }]}>
      {start || end ? <View style={[StyleSheet.absoluteFill, { backgroundColor: stronger }]} /> : null}
      <View style={[StyleSheet.absoluteFill, {
        backgroundImage: 'linear-gradient(180deg, #FFFFFF43 0%, #FFFFFF00 55%, ' + c.glass.shadow + '28 100%)',
      }]} />
    </View> : null}
    <Text allowFontScaling={false} style={[styles.rangeLabel, {
      color: marking ? c.text : state === 'today' ? c.primary : disabled ? c.textMuted : c.text,
      fontWeight: start || end ? '800' : marking ? '600' : '500',
    }]}>{children}</Text>
  </Pressable>;
}

export function GlassCalendar(props: CalendarProps) {
  const c = useColors();
  return <Calendar monthFormat="yyyy年M月" {...props}
    theme={{ calendarBackground: 'transparent', backgroundColor: 'transparent', dayTextColor: c.text,
      monthTextColor: c.text, textSectionTitleColor: c.textSecondary, todayTextColor: c.primary,
      textDisabledColor: c.textMuted, selectedDayTextColor: c.primaryText, ...props.theme }}
    dayComponent={GlassDay} renderArrow={direction => (
    <View pointerEvents="none" style={[styles.arrow, {
      backgroundColor: c.glass.surface, borderColor: c.glass.edge,
    }]}>
      <GlassHighlight pill />
      <Ionicons name={direction === 'left' ? 'chevron-back' : 'chevron-forward'} size={17} color={c.primary} />
    </View>
  )} />;
}

const styles = StyleSheet.create({
  day: { alignSelf: 'center' },
  rangeDay: { alignSelf: 'stretch', minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  rangeBand: { position: 'absolute', top: 6, bottom: 6, borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  rangeLabel: { fontSize: 14, lineHeight: 22 },
  dateGlass: { ...StyleSheet.absoluteFill, borderWidth: 1, borderRadius: 999 },
  arrow: { width: 38, height: 38, borderRadius: 19, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
});
