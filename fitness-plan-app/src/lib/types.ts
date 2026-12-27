import type { GuidedGoal } from './planning';
import type { ColorTone } from './colorTones';
import type { LocalReplan } from './replanning';
export type ExerciseMode = 'reps' | 'time';

export interface ExerciseItem {
  id: string;
  action: string;
  mode: ExerciseMode;
  sets: number;
  reps?: number;
  /** 每组目标用时（秒） */
  targetSec: number;
  /** 组间间歇（秒） */
  restSec: number;
  weightKg?: number;
  note?: string;
}

export interface Workout {
  id: string;
  name: string;
  /** HH:mm */
  startTime: string;
  durationMin: number;
  items: ExerciseItem[];
}

export type EventStatus = 'pending' | 'done' | 'partial' | 'skipped';

/** 单个动作的实际完成情况 */
export interface ActualEntry {
  sets: number;
  reps?: number;
  weightKg?: number;
  /** 计时动作的实际秒数（只有用了 App 计时器才记录） */
  seconds?: number;
}

export type EnergyActual = ActualEntry & {
  action: string;
  mode: ExerciseMode;
  targetSec: number;
  plannedReps?: number;
};

export interface PlanEvent {
  /** 实际训练热量计算使用的动作快照 */
  energyActuals?: EnergyActual[];
  energyCalibration?: { version: 1; input: string; kcal: number };
  id: string;
  /** YYYY-MM-DD */
  date: string;
  workout: Workout;
  status: EventStatus;
  completedAt?: string;
  startedAt?: string;
  /** 以动作 id 为键的实际完成情况 */
  actuals?: Record<string, ActualEntry>;
  /** 实际训练总用时（秒） */
  actualDurationSec?: number;
  createdAt: string;
}

export interface WorkoutItemInput {
  action: string;
  mode?: ExerciseMode;
  sets?: number;
  reps?: number;
  targetSec?: number;
  restSec?: number;
  weightKg?: number;
  note?: string;
}

export interface NewWorkoutInput {
  name: string;
  startTime?: string;
  durationMin?: number;
  items: WorkoutItemInput[];
}

/** AI / 自动建议对计划的操作。先展示摘要，用户确认后才执行。 */
export type PlanOp =
  | { op: 'add_event'; date: string; workout: NewWorkoutInput }
  | {
      op: 'patch_event';
      eventId: string;
      date?: string;
      startTime?: string;
      name?: string;
    }
  | {
      op: 'patch_item';
      eventId: string;
      action: string;
      sets?: number;
      reps?: number;
      weightKg?: number;
      targetSec?: number;
      restSec?: number;
      note?: string;
    }
  | { op: 'add_item'; eventId: string; item: WorkoutItemInput }
  | { op: 'replace_item'; eventId: string; action: string; item: WorkoutItemInput }
  | { op: 'remove_item'; eventId: string; action: string }
  | { op: 'delete_event'; eventId: string }
  | { op: 'set_status'; eventId: string; status: EventStatus }
  | { op: 'add_library_item'; part: BodyPart; item: WorkoutItemInput };

export type SuggestionStatus = 'new' | 'accepted' | 'ignored';

export interface Suggestion {
  id: string;
  createdAt: string;
  title: string;
  body: string;
  kind: 'auto' | 'manual';
  status: SuggestionStatus;
  summary?: string;
  ops?: PlanOp[];
  appliedEventIds?: string[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  ops?: PlanOp[];
  applied?: boolean;
}

export type ManagedAI = (payload: {
  messages: object[];
  tools?: unknown[];
  tool_choice?: 'auto';
  response_format?: { type: 'json_object' };
  max_tokens?: number;
}) => Promise<{ choices?: { message?: unknown }[] }>;

export interface AISettings {
  managedRequest?: ManagedAI;
  enabled: boolean;
  apiKey: string;
  baseUrl: string;
  model: string;
  autoSuggest: boolean;
  /** 最近一次自动建议的 ISO 时间 */
  lastAutoAt?: string;
}

export interface BodyProfile {
  weightKg?: number;
  heightCm?: number;
  birthDate?: string;
  age?: number;
  gender?: 'male' | 'female' | 'other';
}

export interface Settings {
  appearance?: { theme: 'system' | 'light' | 'dark'; tone: ColorTone };
  remindersEnabled: boolean;
  reminderMinutes: number;
  reminderPresetMinutes?: number[];
  reminderCustomMinutes?: number;
  reminderCustomEnabled?: boolean;
  body: BodyProfile;
  ai: AISettings;
}

export type BodyPart = 'back' | 'chest' | 'shoulders' | 'arms' | 'legs' | 'core';

/** 模板库里的一个常用动作（可编辑、可删除） */
export interface LibraryEntry {
  id: string;
  part: BodyPart;
  action: string;
  mode: ExerciseMode;
  sets: number;
  reps?: number;
  targetSec: number;
  restSec: number;
}

export interface AppData {
  calendarShareCopies?: Record<string, { count: number; first_day: string }>;
  planning: GuidedGoal[];
  localReplans?: LocalReplan[];
  version: 2;
  events: PlanEvent[];
  templates: Workout[];
  library: LibraryEntry[];
  settings: Settings;
  suggestions: Suggestion[];
  chat: ChatMessage[];
}

export interface ScheduleEntry {
  date: string;
  workout: Workout;
}