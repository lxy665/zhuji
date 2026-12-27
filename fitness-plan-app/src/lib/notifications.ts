import * as Notifications from 'expo-notifications';
import { NativeModules, Platform } from 'react-native';

import { getReminderPreferences, reminderSchedule, type ReminderPreferences } from './reminderSchedule';
import type { PlanEvent, Settings } from './types';

const channel = 'training-reminders-v2';
const prefix = 'training-reminder:';
let channelReady: Promise<void> | undefined;
let handlerReady = false;
let queue = Promise.resolve();
let revision = 0;

export function configureNotifications() {
  if (Platform.OS === 'web' || handlerReady) return;
  handlerReady = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

function prepareChannel() {
  if (Platform.OS !== 'android') return Promise.resolve();
  channelReady ??= Notifications.setNotificationChannelAsync(channel, {
    name: '训练提醒',
    importance: Notifications.AndroidImportance.HIGH,
    sound: 'default',
    vibrationPattern: [0, 250, 250, 250],
  }).then(() => {}, error => { channelReady = undefined; throw error; });
  return channelReady;
}

async function channelAllowed() {
  if (Platform.OS !== 'android') return true;
  const info = await Notifications.getNotificationChannelAsync(channel);
  return info?.importance !== Notifications.AndroidImportance.NONE;
}

export async function ensureNotificationPermission() {
  if (Platform.OS === 'web') return false;
  await prepareChannel();
  const status = await Notifications.getPermissionsAsync();
  const granted = status.granted || status.canAskAgain && (await Notifications.requestPermissionsAsync()).granted;
  return granted && await channelAllowed();
}

async function schedule(identifier: string, title: string, body: string, at: number, data?: Record<string, string>) {
  await Notifications.scheduleNotificationAsync({
    identifier,
    content: { title, body, sound: 'default', data },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(at), channelId: channel },
  });
}

export async function hasExactReminderPermission() {
  if (Platform.OS !== 'android' || Number(Platform.Version) < 31) return true;
  return (await Notifications.getExactAlarmPermissionsAsync()).granted;
}

export async function openExactReminderSettings(): Promise<void> {
  if (Platform.OS !== 'android' || Number(Platform.Version) < 31) return;
  const settings = NativeModules.FitplanReminderSettings as { openExactAlarmSettings: () => Promise<void> } | undefined;
  if (settings) await settings.openExactAlarmSettings();
  else await Notifications.requestExactAlarmPermissionsAsync();
}

export async function sendReminderCheck() {
  if (!await ensureNotificationPermission()) return false;
  await schedule('training-reminder-check', '铸己训练提醒', '你的手机可以接收训练提醒。', Date.now() + 5000);
  return true;
}

export function syncReminders(events: PlanEvent[], settings: Pick<Settings, 'remindersEnabled'> & ReminderPreferences, scope: string) {
  if (Platform.OS === 'web') return Promise.resolve();
  const request = ++revision;
  const update = queue.then(async () => {
    if (request !== revision) return;
    const current = await Notifications.getAllScheduledNotificationsAsync();
    const enabled = settings.remindersEnabled && (await Notifications.getPermissionsAsync()).granted;
    if (enabled) await prepareChannel();
    const minutes = getReminderPreferences(settings).minutes;
    const exact = enabled && await hasExactReminderPermission().catch(() => false);
    const upcoming = enabled && await channelAllowed()
      ? reminderSchedule(events, minutes, Date.now(), Platform.OS === 'android' ? 300 : 60) : [];
    const desired = new Map(upcoming.map(({ event, at, lead }) => {
        const title = `${event.workout.name}即将开始`;
        const body = `${event.workout.startTime} · ${event.workout.items.length} 个动作 · 预计 ${event.workout.durationMin} 分钟`;
        return [prefix + scope + ':' + event.id + ':' + lead, { at, title, body, eventId: event.id, key: JSON.stringify([at, title, body, exact]) }] as const;
      }));
    for (const item of current) {
      if (request !== revision) return;
      if (!item.identifier.startsWith(prefix) && !item.content.data?.eventId) continue;
      if (desired.get(item.identifier)?.key === item.content.data?.scheduleKey && desired.has(item.identifier)) {
        desired.delete(item.identifier);
      } else {
        await Notifications.cancelScheduledNotificationAsync(item.identifier);
      }
    }
    for (const [id, entry] of desired) {
      if (request !== revision) return;
      if (entry.at > Date.now()) await schedule(id, entry.title, entry.body, entry.at, { eventId: entry.eventId, scheduleKey: entry.key });
    }
  });
  queue = update.catch(error => console.warn('训练提醒调度失败', error));
  return queue;
}
