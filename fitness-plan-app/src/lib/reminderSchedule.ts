import { dateTime } from './date';
import type { PlanEvent, Settings } from './types';

export const defaultReminderMinutes = 15;
export const maxReminderMinutes = 10080;
export const reminderPresets = [5, 10, 15, 30, 60] as const;

export type ReminderPreferences = Pick<Settings, 'reminderMinutes' | 'reminderPresetMinutes' | 'reminderCustomMinutes' | 'reminderCustomEnabled'>;

export function validReminderMinutes(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maxReminderMinutes;
}

export function getReminderPreferences(settings: Partial<ReminderPreferences>) {
  const legacy = validReminderMinutes(settings.reminderMinutes) ? settings.reminderMinutes : defaultReminderMinutes;
  const explicit = Array.isArray(settings.reminderPresetMinutes);
  const presets = explicit ? reminderPresets.filter(minutes => settings.reminderPresetMinutes!.includes(minutes))
    : reminderPresets.filter(minutes => minutes === legacy);
  const custom = validReminderMinutes(settings.reminderCustomMinutes) ? settings.reminderCustomMinutes
    : !explicit && !presets.length ? legacy : undefined;
  const customEnabled = custom !== undefined && (explicit ? settings.reminderCustomEnabled === true : true);
  const minutes = [...new Set<number>([...presets, ...(customEnabled ? [custom] : [])])].sort((a, b) => a - b);
  return { presets, custom, customEnabled, minutes };
}

export function reminderSchedule(events: PlanEvent[], minutes: readonly number[], now: number, limit = 60) {
  const leadTimes = [...new Set(minutes.filter(validReminderMinutes))];
  return events.filter(event => event.status === 'pending' || event.status === 'partial')
    .flatMap(event => {
      const start = dateTime(event.date, event.workout.startTime).getTime();
      return leadTimes.flatMap(lead => {
        const at = start - lead * 60000;
        return Number.isFinite(at) && at > now ? [{ event, at, lead }] : [];
      });
    })
    .sort((a, b) => a.at - b.at)
    .slice(0, limit);
}
