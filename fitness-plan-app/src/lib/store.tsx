import { guestHasData, isSilent, type GuidedGoal, type Schedule, type Slot } from './planning';
import type { PlanCandidate } from './planComparison';
import { applyLocalReplan, type LocalReplan, type ReplanAction } from './replanning';
import { calibrateTrainingEnergy, sameEnergyInput, withEnergyHistory, type EnergyCodes } from './trainingEnergy';
import { readColorTone } from './colorTones';
import { useEnergyLookup, type EnergyRefreshResult } from './useEnergyLookup';
import { errorMessage } from '@/lib/errors';
import { copiedCalendarEvents, projectShare, type SharedPlan, type SharePlacement, type ShareCopyResult } from './planSharing';
import AsyncStorage from '@react-native-async-storage/async-storage';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useCloud } from './cloudProvider';
import { visibleEvents, type Workspace } from './cloudState';
import { AppState } from 'react-native';

import { generateSuggestion } from './ai';
import { deriveEventStatus, materializedActuals, plannedActual } from './analysis';
import { FitplanError, parseFitplan, type FitplanImport } from './fitplan';
import { BODY_PARTS, defaultLibrary } from './library';
import { confirmDialog } from './dialog';
import { defaultReminderMinutes, getReminderPreferences, validReminderMinutes } from './reminderSchedule';
import { configureNotifications, syncReminders } from './notifications';
import { applyLibraryOps, applyOps, isLibraryOp, type ApplyOpsResult } from './ops';
import type {
  ActualEntry,
  AppData,
  ChatMessage,
  EventStatus,
  LibraryEntry,
  PlanEvent,
  PlanOp,
  ScheduleEntry,
  Settings,
  Suggestion,
  Workout,
} from './types';
import { todayStr, uid } from './date';

/** 保持 v1 的键名，升级时直接迁移旧数据 */
const STORAGE_KEY = 'fitplan.data.v1';

function defaultSettings(): Settings {
  return {
    remindersEnabled: false,
    reminderMinutes: defaultReminderMinutes,
    body: {},
    ai: {
      enabled: false,
      apiKey: '',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      autoSuggest: true,
    },
  };
}

function defaultData(): AppData {
  return {
    version: 2,
    planning: [],
    events: [],
    templates: [],
    library: defaultLibrary(),
    settings: defaultSettings(),
    suggestions: [],
    chat: [],
  };
}

function normalizeLibrary(raw: unknown): LibraryEntry[] {
  if (!Array.isArray(raw)) return defaultLibrary();
  const parts = new Set(BODY_PARTS.map((p) => p.key));
  const out: LibraryEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Partial<LibraryEntry>;
    if (typeof e.action !== 'string' || !e.action.trim()) continue;
    const rawAction = e.action.trim();
    // 「腿举」在 2.2.0 从默认库移除；已存数据也一并清掉
    if (rawAction === '腿举') continue;
    // 「站姿绳索高拉」改名为「站姿绳索弯举」；旧数据同步改名
    const action = rawAction === '站姿绳索高拉' ? '站姿绳索弯举' : rawAction;
    if (!e.part || !parts.has(e.part)) continue;
    const mode = e.mode === 'time' ? 'time' : 'reps';
    out.push({
      id: typeof e.id === 'string' && e.id ? e.id : uid('lib'),
      part: e.part,
      action,
      mode,
      sets: typeof e.sets === 'number' && e.sets >= 1 ? Math.round(e.sets) : 3,
      ...(mode === 'reps'
        ? { reps: typeof e.reps === 'number' && e.reps >= 1 ? Math.round(e.reps) : 10 }
        : {}),
      targetSec: typeof e.targetSec === 'number' && e.targetSec >= 1 ? Math.round(e.targetSec) : 40,
      restSec: typeof e.restSec === 'number' && e.restSec >= 0 ? Math.round(e.restSec) : 60,
    });
  }
  return out;
}

function normalizeLoaded(raw: unknown): AppData {
  if (!raw || typeof raw !== 'object') return defaultData();
  const o = raw as Partial<AppData> & { events?: unknown[] };
  const base = defaultData();
  const events: PlanEvent[] = Array.isArray(o.events)
    ? (o.events as (PlanEvent & { completed?: boolean })[])
        .filter((e) => !!e && typeof e === 'object' && !!e.workout && !!e.date)
        .map((e) => {
          const status: EventStatus =
            e.status ?? (e.completed ? 'done' : e.completed === false ? 'pending' : 'pending');
          return {
            id: e.id ?? uid('ev'),
            date: e.date,
            workout: e.workout,
            status,
            startedAt: e.startedAt,
            completedAt: e.completedAt ?? (status === 'pending' ? undefined : new Date().toISOString()),
            actuals: e.actuals,
            energyActuals: Array.isArray(e.energyActuals) ? e.energyActuals : undefined,
            energyCalibration: e.energyCalibration ?? undefined,
            actualDurationSec: e.actualDurationSec,
            createdAt: e.createdAt ?? new Date().toISOString(),
          };
        })
    : [];
  const s = o.settings as (Partial<Settings> & { body?: unknown; ai?: unknown }) | undefined;
  const reminders = getReminderPreferences(s ?? {});
  return {
    version: 2,
    planning: Array.isArray(o.planning) ? o.planning : [],
    localReplans: Array.isArray(o.localReplans) ? o.localReplans : [],
    calendarShareCopies: o.calendarShareCopies && typeof o.calendarShareCopies === 'object' && !Array.isArray(o.calendarShareCopies)
      ? o.calendarShareCopies : undefined,
    events,
    templates: Array.isArray(o.templates) ? (o.templates as Workout[]) : base.templates,
    library: normalizeLibrary(o.library),
    settings: {
      ...(s?.appearance && { appearance: {
        theme: s.appearance.theme === 'light' || s.appearance.theme === 'dark' ? s.appearance.theme : 'system',
        tone: readColorTone(s.appearance.tone),
      } }),
      remindersEnabled: !!s?.remindersEnabled,
      reminderMinutes: validReminderMinutes(s?.reminderMinutes) ? s.reminderMinutes : defaultReminderMinutes,
      ...(Array.isArray(s?.reminderPresetMinutes) ? {
        reminderPresetMinutes: reminders.presets,
        reminderCustomMinutes: reminders.custom,
        reminderCustomEnabled: reminders.customEnabled,
      } : {}),
      body: s?.body && typeof s.body === 'object' ? { ...(s.body as Settings['body']) } : {},
      ai: { ...base.settings.ai, ...((s?.ai as Partial<Settings['ai']>) ?? {}) },
    },
    suggestions: Array.isArray(o.suggestions) ? (o.suggestions as Suggestion[]) : [],
    chat: Array.isArray(o.chat) ? (o.chat as ChatMessage[]) : [],
  };
}

export interface ImportSummary {
  planName?: string;
  workoutCount: number;
  entryCount: number;
  added: number;
  skipped: number;
  warnings: string[];
}

export interface AddResult {
  added: number;
  skipped: number;
}

export interface CompletionInput {
  status: EventStatus;
  actuals?: Record<string, ActualEntry>;
  durationSec?: number;
}

interface StoreValue {
  ready: boolean;
  data: AppData;
  energyCodes: EnergyCodes;
  energyCalibrationBusy: boolean;
  calibrateEnergy: () => Promise<EnergyRefreshResult>;
  loadError: string | null;
  guestData: AppData;
  guestHasData: boolean;
  saveGoalConversation: (goal: GuidedGoal) => void;
  importCalendarShare: (plan: SharedPlan, placement: SharePlacement) => Promise<ShareCopyResult>;
  changeLocalReplan: (revision: LocalReplan, action?: ReplanAction, candidate?: PlanCandidate) => Promise<void>;
  markWorkoutStarted: (eventId: string) => void;
  deletePlanningGoal: (id: string) => Promise<boolean>;
  finishPlanning: (goals: GuidedGoal[], events: PlanEvent[], preview?: {schedule: Schedule; slots: Slot[]; expected?: string; baseEvents?: PlanEvent[]; baseGoals?: GuidedGoal[]; comparisonChoice?: { id: string; token: string }}) => Promise<void>;
  eventsOn: (date: string) => PlanEvent[];
  addEvents: (entries: ScheduleEntry[], allowDuplicate?: boolean) => AddResult;
  deleteEvent: (id: string) => void;
  /** 删除 from ~ to（含端点）之间的所有训练，返回删除条数 */
  deleteEventsInRange: (from: string, to: string) => number;
  toggleEvent: (id: string) => void;
  toggleItemDone: (eventId: string, itemId: string) => void;
  setItemActual: (eventId: string, itemId: string, actual?: ActualEntry, action?: string) => void;
  setEventWorkout: (id: string, workout: Workout) => void;
  setEventStatus: (id: string, status: EventStatus) => void;
  completeEvent: (id: string, input: CompletionInput) => void;
  saveTemplate: (workout: Workout) => void;
  deleteTemplate: (id: string) => void;
  updateLibraryEntry: (entry: LibraryEntry) => void;
  addLibraryEntry: (entry: LibraryEntry) => void;
  deleteLibraryEntry: (id: string) => void;
  resetLibrary: () => void;
  applyFitplanText: (text: string) => ImportSummary;
  exportBackup: () => string;
  importBackup: (text: string) => Promise<number>;
  clearAll: () => void;
  setSettings: (patch: Partial<Settings>) => void;
  applyPlanOps: (ops: PlanOp[]) => ApplyOpsResult;
  undo: () => void;
  canUndo: boolean;
  newSuggestionCount: number;
  suggestionBusy: boolean;
  requestSuggestion: (kind?: 'auto' | 'manual') => Promise<void>;
  acceptSuggestion: (id: string) => ApplyOpsResult;
  ignoreSuggestion: (id: string) => void;
  dismissSuggestion: (id: string) => void;
  addChat: (role: ChatMessage['role'], content: string, ops?: PlanOp[]) => void;
  markChatApplied: (id: string) => void;
  clearChat: () => void;
}

const StoreContext = createContext<StoreValue | null>(null);

function makeEvent(date: string, workout: Workout): PlanEvent {
  return {
    id: uid('ev'),
    date,
    workout,
    status: 'pending',
    createdAt: new Date().toISOString(),
  };
}

function hasUnfinishedTrainingToday(data: AppData): boolean {
  const today = todayStr();
  return data.events.some(event => event.date === today &&
    (event.status === 'partial' || (event.status === 'pending' && Boolean(event.startedAt))) &&
    !isSilent(event.id, data.planning));
}

function markAllItemsDone(event: PlanEvent): PlanEvent {
  const actuals: Record<string, ActualEntry> = {};
  for (const item of event.workout.items) {
    actuals[item.id] = plannedActual(item);
  }
  return {
    ...event,
    status: 'done',
    actuals,
    completedAt: event.completedAt ?? new Date().toISOString(),
  };
}

function patchItemActual(
  event: PlanEvent,
  itemId: string,
  next: ActualEntry | undefined
): PlanEvent {
  const item = event.workout.items.find((i) => i.id === itemId);
  if (!item) return event;
  const actuals = materializedActuals(event);
  if (next && next.sets > 0) actuals[itemId] = next;
  else delete actuals[itemId];
  if (!Object.keys(actuals).length && event.status === 'skipped') return event;

  // 先把状态清空再推导，避免旧 done 状态把被取消的动作仍算作完成
  const base: PlanEvent = {
    ...event,
    status: 'pending',
    actuals: Object.keys(actuals).length ? actuals : undefined,
    completedAt: event.completedAt,
  };
  const status = deriveEventStatus(base);
  return {
    ...base,
    status,
    completedAt: status === 'pending' ? undefined : event.completedAt ?? new Date().toISOString(),
    actualDurationSec: status === 'pending' ? undefined : event.actualDurationSec,
  };
}

const accountDefaults = defaultData();

function withWorkspace(local: AppData, workspace?: Workspace): AppData {
  if (!workspace) return local;
  const sections = workspace.sections;
  return {
    version: 2,
    localReplans: (sections.localReplans?.value as AppData['localReplans']) ?? [],
    planning: (sections.planning?.value as GuidedGoal[] | undefined) ?? [],
    events: visibleEvents(workspace),
    suggestions: (sections.suggestions?.value as AppData['suggestions'] | undefined) ?? workspace.suggestions,
    chat: (sections.chat?.value as AppData['chat'] | undefined) ?? workspace.chat,
    templates: (sections.templates?.value as AppData['templates'] | undefined) ?? accountDefaults.templates,
    library: (sections.library?.value as AppData['library'] | undefined) ?? accountDefaults.library,
    settings: (sections.settings?.value as Settings | undefined) ?? accountDefaults.settings,
  };
}

function parseTrainingBackup(text: string): AppData {
  let parsed: Partial<AppData> | null;
  try {
    parsed = JSON.parse(text) as Partial<AppData> | null;
  } catch {
    throw new Error('备份文件不是合法 JSON');
  }
  if (!Array.isArray(parsed?.events)) throw new Error('备份缺少训练记录');
  return normalizeLoaded(parsed);
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const cloud = useCloud();
  const controller = cloud.controller;
  const [local, setLocal] = useState<AppData>(defaultData);
  const localRef = useRef(local);
  const data = useMemo(() => withWorkspace(local, cloud.workspace), [local, cloud.workspace]);
  const getEnergyAI = useCallback(() => controller.aiConfig(data.settings.ai), [controller, data.settings.ai]);
  const setData = useCallback((change: AppData | ((prev: AppData) => AppData)) => {
    const workspace = controller.getSnapshot().workspace;
    const prev = withWorkspace(localRef.current, workspace);
    let next = typeof change === 'function' ? change(prev) : change;
    if (next === prev) return;
    if (next.events !== prev.events) {
      const locked=new Map(prev.events.filter(e=>e.status!=='done' && isSilent(e.id,prev.planning)).map(e=>[e.id,e]));
      const changed=next.events.map(e=>locked.get(e.id)??e);
      const retained=new Set(changed.map(e=>e.id));
      next={...next,events:withEnergyHistory(prev.events,[...changed,...[...locked.values()].filter(e=>!retained.has(e.id))])};
    }
    if (workspace) {
      controller.edit(prev, next);
      if (next.library !== prev.library) controller.track('library_changed');
      if (next.events.length > prev.events.length) controller.track('plan_created');
      const completed = next.events.filter((event) => (event.status === 'done' || event.status === 'partial') &&
        event.completedAt && !prev.events.some((old) => old.id === event.id && old.completedAt === event.completedAt));
      if (completed.length) {
        controller.track('workout_saved');
        for (const suggestion of next.suggestions) {
          if (suggestion.status === 'accepted' && completed.some(event => suggestion.appliedEventIds?.includes(event.id))) {
            controller.track('ai_executed', suggestion.id);
          }
        }
      }
      return;
    }
    localRef.current = next;
    setLocal(next);
  }, [controller]);
  const applyCalibration = useCallback((codes: EnergyCodes, source: PlanEvent[], scope: string) => {
    if (controller.getScope() !== scope) return 0;
    const originals = new Map(source.map(event => [event.id, event]));
    let updated = 0;
    setData(previous => {
      const events = previous.events.map(event => {
        const original = originals.get(event.id);
        if (!original || !sameEnergyInput(original, event)) return event;
        const calibrated = calibrateTrainingEnergy(event, previous.settings.body, codes);
        if (calibrated !== event) updated++;
        return calibrated;
      });
      return updated ? { ...previous, events } : previous;
    });
    return updated;
  }, [controller, setData]);
  const { codes: energyCodes, busy: energyCalibrationBusy, refresh: refreshEnergy } = useEnergyLookup(data.events, getEnergyAI, controller.lookupEnergy, controller.getScope(), Boolean(cloud.account), controller.contributeEnergy, applyCalibration);
  const saveGoalConversation = useCallback((goal: GuidedGoal) => {
    setData(previous => ({ ...previous, planning: previous.planning.some(g => g.id === goal.id)
      ? previous.planning.map(g => g.id === goal.id ? goal : g) : [...previous.planning, goal] }));
  }, [setData]);
  const finishPlanning = useCallback(async (goals: GuidedGoal[], events: PlanEvent[], preview?: {schedule: Schedule; slots: Slot[]; expected?: string; baseEvents?: PlanEvent[]; baseGoals?: GuidedGoal[]; comparisonChoice?: { id: string; token: string }}) => {
    if (controller.getSnapshot().account) {
      await controller.savePlanning(goals, events, preview);
    } else {
      if (preview?.baseEvents && (localRef.current.events !== preview.baseEvents || localRef.current.planning !== preview.baseGoals)) {
        throw new Error('日历或目标已有变化，请重新预览');
      }
      const next = { ...localRef.current, planning: goals, events };
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      localRef.current = next;
      setLocal(next);
    }
  }, [controller]);
  const importingCalendar = useRef(false);
  const importCalendarShare = useCallback(async (plan: SharedPlan, placement: SharePlacement): Promise<ShareCopyResult> => {
    if (controller.getSnapshot().account) throw new Error('账号已切换，请重新打开分享');
    if (importingCalendar.current) throw new Error('正在导入训练，请稍后');
    const previous = localRef.current;
    const preview = projectShare(plan, placement, previous.events, previous.planning);
    if (preview.conflicts.length) throw new Error(preview.conflicts[0]);
    const events = copiedCalendarEvents(preview.slots, () => uid('share'));
    const receipt = { count: events.length, first_day: events.map(item => item.date).sort()[0] };
    const next = { ...previous, events: [...previous.events, ...events] };
    importingCalendar.current = true;
    localRef.current = next;
    setLocal(next);
    try {
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return { ...receipt, goal_id: null, already_copied: false };
    } catch {
      if (localRef.current === next) { localRef.current = previous; setLocal(previous); }
      throw new Error('本机保存未完成，请重试');
    } finally { importingCalendar.current = false; }
  }, [controller]);

  const changeLocalReplan = useCallback(async (revision: LocalReplan, action?: ReplanAction, candidate?: PlanCandidate) => {
    if (controller.getSnapshot().account) throw new Error('账号已切换，请重新打开目标');
    const previous = localRef.current;
    const next = applyLocalReplan(previous, revision, action, undefined, candidate);
    if (previous === next) return;
    localRef.current = next;
    setLocal(next);
    try { await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next)); }
    catch {
      if (localRef.current === next) { localRef.current = previous; setLocal(previous); }
      throw new Error('本机保存未完成，请重试');
    }
  }, [controller]);

  const markWorkoutStarted = useCallback((id: string) => {
    const at = new Date().toISOString();
    setData(previous => ({ ...previous, events: previous.events.map(event =>
      event.id === id && event.status === 'pending' && !event.startedAt ? { ...event, startedAt: at } : event) }));
  }, [setData]);

  const deletingGoal = useRef(false);
  const deletePlanningGoal = useCallback(async (id: string) => {
    if (deletingGoal.current) return false;
    deletingGoal.current = true;
    const scope = controller.getScope();
    try {
      if (!await confirmDialog('删除训练目标', '删除后，日历中的训练和已完成记录会保留。', '删除')) return false;
      if (scope !== controller.getScope()) throw new Error('账号已切换，请重新打开目标');
      const current = withWorkspace(localRef.current, controller.getSnapshot().workspace);
      if (!current.planning.some(goal => goal.id === id)) return true;
      await finishPlanning(current.planning.filter(goal => goal.id !== id), current.events);
      return true;
    } finally {
      deletingGoal.current = false;
    }
  }, [controller, finishPlanning]);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!ready) return;
    const completed = data.planning.filter(goal => goal.status==='active' && goal.eventIds.length
      && goal.eventIds.every(id=>data.events.some(event=>event.id===id && event.status==='done')));
    if (!completed.length) return;
    setData(previous=>({...previous,planning:previous.planning.map(goal=>completed.some(entry=>entry.id===goal.id)
      ? {...goal,status:'ended',messages:[],profile:undefined} : goal)}));
  }, [data.events, data.planning, ready, setData]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [suggestionBusy, setSuggestionBusy] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const loadedRef = useRef(false);
  const dataRef = useRef(data);
  const undoRef = useRef<{ scope: string; events: PlanEvent[]; library: LibraryEntry[] } | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  useEffect(() => {
    configureNotifications();
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY);
        if (raw) {
          const restored = normalizeLoaded(JSON.parse(raw));
          localRef.current = restored;
          setLocal(restored);
        }
      } catch (e) {
        setLoadError(errorMessage(e));
      } finally {
        loadedRef.current = true;
        setReady(true);
      }
    })();
  }, []);

  useEffect(() => {
    if (!loadedRef.current) return;
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(local)).catch(() => {});
  }, [local, ready]);

  const { remindersEnabled, reminderMinutes, reminderPresetMinutes, reminderCustomMinutes, reminderCustomEnabled } = data.settings;
  const reminderScope = cloud.account?.id ?? 'guest';
  useEffect(() => {
    if (!ready) return;
    const sync = () => {
      const sessionReady = cloud.account ? Boolean(cloud.workspace) && !cloud.needsLogin : cloud.guest;
      void syncReminders(sessionReady ? data.events.filter(event => !isSilent(event.id, data.planning)) : [],
        { remindersEnabled, reminderMinutes, reminderPresetMinutes, reminderCustomMinutes, reminderCustomEnabled }, reminderScope);
    };
    sync();
    const foreground = AppState.addEventListener('change', state => {
      if (state === 'active') sync();
    });
    return () => foreground.remove();
  }, [ready, data.events, data.planning, cloud.account, cloud.workspace, cloud.needsLogin, cloud.guest,
    remindersEnabled, reminderMinutes, reminderPresetMinutes, reminderCustomMinutes, reminderCustomEnabled, reminderScope]);

  const eventsOn = useCallback(
    (date: string) =>
      data.events
        .filter((e) => e.date === date)
        .sort((a, b) => a.workout.startTime.localeCompare(b.workout.startTime)),
    [data.events]
  );

  const addEvents = useCallback(
    (entries: ScheduleEntry[], allowDuplicate = false): AddResult => {
      const existing = new Set(data.events.map((e) => `${e.date}__${e.workout.name}`));
      const fresh: PlanEvent[] = [];
      let skipped = 0;
      for (const entry of entries) {
        const key = `${entry.date}__${entry.workout.name}`;
        if (!allowDuplicate && existing.has(key)) {
          skipped++;
          continue;
        }
        existing.add(key);
        fresh.push(makeEvent(entry.date, entry.workout));
      }
      if (fresh.length > 0) {
        setData((prev) => ({ ...prev, events: [...prev.events, ...fresh] }));
      }
      return { added: fresh.length, skipped };
    },
    [data.events, setData]
  );

  const deleteEvent = useCallback((id: string) => {
    setData((prev) => {
      const ev = prev.events.find((e) => e.id === id);
      // 只允许删除未开始的训练，已完成/部分完成/跳过的保留
      if (!ev || ev.status !== 'pending') return prev;
      return { ...prev, events: prev.events.filter((e) => e.id !== id) };
    });
  }, [setData]);

  const deleteEventsInRange = useCallback((from: string, to: string): number => {
    const [lo, hi] = from <= to ? [from, to] : [to, from];
    const inRange = (e: PlanEvent) => e.date >= lo && e.date <= hi;
    const current = dataRef.current.events;
    // 只删「未开始」的训练，已完成的记录一律保留
    const removed = current.filter((e) => inRange(e) && e.status === 'pending').length;
    if (removed > 0) {
      setData((prev) => ({
        ...prev,
        events: prev.events.filter((e) => !(inRange(e) && e.status === 'pending')),
      }));
    }
    return removed;
  }, [setData]);

  const toggleEvent = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      events: prev.events.map((e) => {
        if (e.id !== id) return e;
        return e.status === 'done'
          ? { ...e, status: 'pending', completedAt: undefined, actuals: undefined, actualDurationSec: undefined }
          : markAllItemsDone(e);
      }),
    }));
  }, [setData]);

  const toggleItemDone = useCallback((eventId: string, itemId: string) => {
    setData((prev) => ({
      ...prev,
      events: prev.events.map((e) => {
        if (e.id !== eventId) return e;
        const item = e.workout.items.find((i) => i.id === itemId);
        if (!item) return e;
        const existing = materializedActuals(e)[itemId];
        return patchItemActual(e, itemId, existing ? undefined : plannedActual(item));
      }),
    }));
  }, [setData]);

  const setItemActual = useCallback((eventId: string, itemId: string, actual?: ActualEntry, action?: string) => {
    setData((prev) => ({
      ...prev,
      events: prev.events.map((e) =>
        e.id === eventId ? patchItemActual(action ? { ...e, workout: {
          ...e.workout, items: e.workout.items.map((item) => item.id === itemId ? { ...item, action } : item),
        } } : e, itemId, actual) : e
      ),
    }));
  }, [setData]);

  const setEventStatus = useCallback((id: string, status: EventStatus) => {
    setData((prev) => ({
      ...prev,
      events: prev.events.map((e) => {
        if (e.id !== id) return e;
        if (status === 'done') return markAllItemsDone(e);
        return {
          ...e,
          status,
          completedAt: status === 'pending' ? undefined : e.completedAt ?? new Date().toISOString(),
          actuals: undefined,
          actualDurationSec: status === 'pending' ? undefined : e.actualDurationSec,
        };
      }),
    }));
  }, [setData]);

  const completeEvent = useCallback((id: string, input: CompletionInput) => {
    setData((prev) => ({
      ...prev,
      events: prev.events.map((e) =>
        e.id === id
          ? {
              ...e,
              status: input.status,
              completedAt: input.status === 'pending' ? undefined : new Date().toISOString(),
              actuals: input.actuals,
              actualDurationSec: input.durationSec,
            }
          : e
      ),
    }));
  }, [setData]);

  const setEventWorkout = useCallback((id: string, workout: Workout) => {
    setData((prev) => ({
      ...prev,
      events: prev.events.map((e) => (e.id === id ? { ...e, workout } : e)),
    }));
  }, [setData]);

  const saveTemplate = useCallback((workout: Workout) => {
    setData((prev) => {
      const byId = prev.templates.findIndex((t) => t.id === workout.id);
      if (byId >= 0) {
        const next = [...prev.templates];
        next[byId] = workout;
        return { ...prev, templates: next };
      }
      const byName = prev.templates.findIndex((t) => t.name === workout.name);
      if (byName >= 0) {
        const next = [...prev.templates];
        next[byName] = workout;
        return { ...prev, templates: next };
      }
      return { ...prev, templates: [...prev.templates, workout] };
    });
  }, [setData]);

  const deleteTemplate = useCallback((id: string) => {
    setData((prev) => ({ ...prev, templates: prev.templates.filter((t) => t.id !== id) }));
  }, [setData]);

  const updateLibraryEntry = useCallback((entry: LibraryEntry) => {
    setData((prev) => ({
      ...prev,
      library: prev.library.map((e) => (e.id === entry.id ? entry : e)),
    }));
  }, [setData]);

  const addLibraryEntry = useCallback((entry: LibraryEntry) => {
    setData((prev) => ({ ...prev, library: [...prev.library, entry] }));
  }, [setData]);

  const deleteLibraryEntry = useCallback((id: string) => {
    setData((prev) => ({ ...prev, library: prev.library.filter((e) => e.id !== id) }));
  }, [setData]);

  const resetLibrary = useCallback(() => {
    setData((prev) => ({ ...prev, library: defaultLibrary() }));
  }, [setData]);

  const applyFitplanText = useCallback(
    (text: string): ImportSummary => {
      let parsed: FitplanImport;
      try {
        parsed = parseFitplan(text);
      } catch (e) {
        if (e instanceof FitplanError) throw e;
        throw new Error(errorMessage(e));
      }
      const templates = [...data.templates];
      for (const w of parsed.workouts) {
        const idx = templates.findIndex((t) => t.name === w.name);
        if (idx >= 0) templates[idx] = w;
        else templates.push(w);
      }
      const existing = new Set(data.events.map((e) => `${e.date}__${e.workout.name}`));
      const fresh: PlanEvent[] = [];
      let skipped = 0;
      for (const entry of parsed.entries) {
        const key = `${entry.date}__${entry.workout.name}`;
        if (existing.has(key)) {
          skipped++;
          continue;
        }
        existing.add(key);
        fresh.push(makeEvent(entry.date, entry.workout));
      }
      setData((prev) => ({ ...prev, templates, events: [...prev.events, ...fresh] }));
      return {
        planName: parsed.planName,
        workoutCount: parsed.workouts.length,
        entryCount: parsed.entries.length,
        added: fresh.length,
        skipped,
        warnings: parsed.warnings,
      };
    },
    [data.events, data.templates, setData]
  );

  const exportBackup = useCallback(
    () =>
      JSON.stringify(
        {
          ...data,
          settings: { ...data.settings, ai: { ...data.settings.ai, apiKey: '' } },
        },
        null,
        2
      ),
    [data]
  );

  const importBackup = useCallback(async (text: string): Promise<number> => {
    const next = parseTrainingBackup(text);
    const account = controller.getSnapshot().account;
    if (account) {
      await controller.replaceWorkspace(next);
    } else {
      // Restore the complete local snapshot, including paused goal schedules.
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      localRef.current = next;
      setLocal(next);
    }
    return next.events.length;
  }, [controller]);

  const clearAll = useCallback(() => {
    setData((prev) => ({
      ...prev,
      events: [],
      templates: [],
      library: defaultLibrary(),
      suggestions: [],
      chat: [],
    }));
  }, [setData]);

  const setSettings = useCallback((patch: Partial<Settings>) => {
    setData((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        ...patch,
        body: { ...prev.settings.body, ...(patch.body ?? {}) },
        ai: { ...prev.settings.ai, ...(patch.ai ?? {}) },
      },
    }));
  }, [setData]);

  const pushUndo = useCallback(() => {
    undoRef.current = {
      scope: controller.getScope(),
      events: dataRef.current.events.map((e) => ({ ...e })),
      library: dataRef.current.library.map((e) => ({ ...e })),
    };
    setCanUndo(true);
  }, [controller]);

  const undo = useCallback(() => {
    const snapshot = undoRef.current;
    if (!snapshot || snapshot.scope !== controller.getScope()) return;
    undoRef.current = null;
    setCanUndo(false);
    setData((prev) => ({ ...prev, events: snapshot.events, library: snapshot.library }));
  }, [controller, setData]);

  const applyPlanOps = useCallback(
    (ops: PlanOp[]): ApplyOpsResult => {
      const eventOps = ops.filter((op) => !isLibraryOp(op));
      const libOps = ops.filter(isLibraryOp);
      const evResult = applyOps(dataRef.current.events, eventOps);
      const libResult = applyLibraryOps(dataRef.current.library, libOps);
      const applied = evResult.applied + libResult.applied;
      if (applied > 0) {
        pushUndo();
        setData((prev) => ({
          ...prev,
          events: evResult.events,
          library: libResult.library,
        }));
      }
      return {
        events: evResult.events,
        applied,
        errors: [...evResult.errors, ...libResult.errors],
        descriptions: [...evResult.descriptions, ...libResult.descriptions],
      };
    },
    [pushUndo, setData]
  );

  const addSuggestion = useCallback((s: Suggestion) => {
    setData((prev) => {
      const fresh = [s, ...prev.suggestions];
      const newOnes = fresh.filter((x) => x.status === 'new');
      let trimmed = fresh;
      if (newOnes.length > 3) {
        const drop = new Set(newOnes.slice(3).map((x) => x.id));
        trimmed = fresh.filter((x) => !drop.has(x.id));
      }
      return { ...prev, suggestions: trimmed.slice(0, 30) };
    });
  }, [setData]);

  const acceptSuggestion = useCallback(
    (id: string): ApplyOpsResult => {
      const s = dataRef.current.suggestions.find((x) => x.id === id);
      if (!s) return { events: dataRef.current.events, applied: 0, errors: ['建议不存在'], descriptions: [] };
      const before = dataRef.current.events;
      const result = s.ops?.length
        ? applyPlanOps(s.ops)
        : { events: dataRef.current.events, applied: 0, errors: [], descriptions: [] };
      const changed = result.events.filter(event => {
        const previous = before.find(item => item.id === event.id);
        return previous !== event && JSON.stringify(previous) !== JSON.stringify(event);
      }).map(event => event.id);
      setData((prev) => ({
        ...prev,
        suggestions: prev.suggestions.map((x) =>
          x.id === id
            ? { ...x, status: result.errors.length ? x.status : 'accepted', appliedEventIds: changed }
            : x
        ),
      }));
      if (!result.errors.length) {
        controller.track('ai_accepted', id, s.kind);
        if (result.applied) controller.track('ai_applied', id);
      }
      return result;
    },
    [applyPlanOps, controller, setData]
  );

  const ignoreSuggestion = useCallback((id: string) => {
    controller.track('ai_ignored', id);
    setData((prev) => ({
      ...prev,
      suggestions: prev.suggestions.map((x) => (x.id === id ? { ...x, status: 'ignored' } : x)),
    }));
  }, [controller, setData]);

  const dismissSuggestion = useCallback((id: string) => {
    setData((prev) => ({ ...prev, suggestions: prev.suggestions.filter((x) => x.id !== id) }));
  }, [setData]);

  const requestSuggestion = useCallback(
    async (kind: 'auto' | 'manual' = 'auto') => {
      const current = dataRef.current;
      const ai = controller.aiConfig(current.settings.ai);
      if (busyRef.current) return;
      if (!ai.enabled || (!ai.managedRequest && (!ai.apiKey.trim() || !ai.baseUrl.trim()))) return;
      if (kind === 'auto' && !ai.autoSuggest) return;
      if (hasUnfinishedTrainingToday(current)) {
        if (kind === 'manual') throw new Error('今天还有训练在进行，结束后再查看训练建议');
        return;
      }
      const now = Date.now();
      const latestAuto = current.suggestions.find((s) => s.kind === 'auto');
      if (kind === 'auto' && latestAuto && now - new Date(latestAuto.createdAt).getTime() < 6 * 3600 * 1000) {
        return;
      }
      const requestScope = controller.getScope();
      busyRef.current = true;
      setSuggestionBusy(true);
      const id = uid('sug');
      try {
        const recent = current.events.some(event => event.completedAt && now - new Date(event.completedAt).getTime() < 10 * 60_000);
        controller.track('ai_generate', id, kind);
        controller.track('adjustment_started', id, kind === 'manual' ? 'manual_adjustment' : recent ? 'recent_training' : 'scheduled_review');
        const generated = await generateSuggestion(ai, current);
        if (requestScope !== controller.getScope() || hasUnfinishedTrainingToday(dataRef.current)) return;
        const op = generated.ops?.[0];
        const category = op?.op === 'patch_event' && op.date ? 'reschedule'
          : op?.op === 'patch_item' && op.weightKg !== undefined ? 'weight'
          : op?.op === 'patch_item' && op.sets !== undefined ? 'volume'
          : op?.op === 'replace_item' || op?.op === 'add_item' || op?.op === 'remove_item' ? 'movement'
          : kind;
        controller.track('ai_suggested', id, category);
        addSuggestion({
          id,
          createdAt: new Date().toISOString(),
          title: generated.title,
          body: generated.body,
          summary: generated.summary,
          ops: generated.ops,
          kind,
          status: 'new',
        });
        setData((prev) => ({
          ...prev,
          settings: { ...prev.settings, ai: { ...prev.settings.ai, lastAutoAt: new Date().toISOString() } },
        }));
      } catch (e) {
        if (requestScope !== controller.getScope()) return;
        if (kind === 'auto') {
          // 无网络 / 额度不足时静默跳过，避免反复请求
          setData((prev) => ({
            ...prev,
            settings: { ...prev.settings, ai: { ...prev.settings.ai, lastAutoAt: new Date().toISOString() } },
          }));
        } else {
          throw e;
        }
      } finally {
        busyRef.current = false;
        setSuggestionBusy(false);
      }
    },
    [addSuggestion, controller, setData]
  );

  // 刚完成一次训练时自动请求建议
  useEffect(() => {
    if (!ready) return;
    const completed = data.events
      .filter((e) => e.completedAt && (e.status === 'done' || e.status === 'partial'))
      .sort((a, b) => (a.completedAt ?? '').localeCompare(b.completedAt ?? ''));
    const latest = completed[completed.length - 1];
    if (latest?.completedAt && Date.now() - new Date(latest.completedAt).getTime() < 60_000) {
      void requestSuggestion('auto');
    }
  }, [ready, data.events, requestSuggestion]);

  // 打开 App / 回到前台时检查是否需要自动建议
  useEffect(() => {
    if (!ready) return;
    const check = () => {
      const ai = controller.aiConfig(dataRef.current.settings.ai);
      if (!ai.enabled || (!ai.managedRequest && !ai.apiKey.trim()) || !ai.autoSuggest) return;
      const last = ai.lastAutoAt ? new Date(ai.lastAutoAt).getTime() : 0;
      const gap = Date.now() - last;
      const sunday = new Date().getDay() === 0;
      if (gap > 6 * 86400 * 1000 || (sunday && gap > 20 * 3600 * 1000)) {
        void requestSuggestion('auto');
      }
    };
    const t = setTimeout(check, 2500);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => {
      clearTimeout(t);
      sub.remove();
    };
  }, [controller, ready, requestSuggestion]);

  const addChat = useCallback((role: ChatMessage['role'], content: string, ops?: PlanOp[]) => {
    const msg: ChatMessage = {
      id: uid('chat'),
      role,
      content,
      createdAt: new Date().toISOString(),
      ...(ops?.length ? { ops } : {}),
    };
    setData((prev) => ({ ...prev, chat: [...prev.chat, msg].slice(-60) }));
  }, [setData]);

  const markChatApplied = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      chat: prev.chat.map((m) => (m.id === id ? { ...m, applied: true } : m)),
    }));
  }, [setData]);

  const clearChat = useCallback(() => {
    setData((prev) => ({ ...prev, chat: [] }));
  }, [setData]);

  const newSuggestionCount = useMemo(
    () => data.suggestions.filter((s) => s.status === 'new').length,
    [data.suggestions]
  );

  const value = useMemo<StoreValue>(
    () => ({
      ready,
      data,
      energyCodes,
      energyCalibrationBusy,
      calibrateEnergy: () => refreshEnergy(true),
      loadError,
      guestData: local,
      guestHasData: guestHasData(local, accountDefaults),
      saveGoalConversation,
      importCalendarShare,
      changeLocalReplan,
      markWorkoutStarted,
      deletePlanningGoal,
      finishPlanning,
      eventsOn,
      addEvents,
      deleteEvent,
      deleteEventsInRange,
      toggleEvent,
      toggleItemDone,
      setItemActual,
      setEventWorkout,
      setEventStatus,
      completeEvent,
      saveTemplate,
      deleteTemplate,
      updateLibraryEntry,
      addLibraryEntry,
      deleteLibraryEntry,
      resetLibrary,
      applyFitplanText,
      exportBackup,
      importBackup,
      clearAll,
      setSettings,
      applyPlanOps,
      undo,
      canUndo,
      newSuggestionCount,
      suggestionBusy,
      requestSuggestion,
      acceptSuggestion,
      ignoreSuggestion,
      dismissSuggestion,
      addChat,
      markChatApplied,
      clearChat,
    }),
    [ready, data, energyCodes, energyCalibrationBusy, refreshEnergy, loadError, local, saveGoalConversation, importCalendarShare, changeLocalReplan, markWorkoutStarted, deletePlanningGoal, finishPlanning, eventsOn, addEvents, deleteEvent, deleteEventsInRange, toggleEvent, toggleItemDone, setItemActual, setEventWorkout, setEventStatus, completeEvent, saveTemplate, deleteTemplate, updateLibraryEntry, addLibraryEntry, deleteLibraryEntry, resetLibrary, applyFitplanText, exportBackup, importBackup, clearAll, setSettings, applyPlanOps, undo, canUndo, newSuggestionCount, suggestionBusy, requestSuggestion, acceptSuggestion, ignoreSuggestion, dismissSuggestion, addChat, markChatApplied, clearChat]
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useApp(): StoreValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('应用数据尚未初始化');
  return ctx;
}