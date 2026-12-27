import { uid } from './date';
import type { BodyPart, ExerciseItem, ExerciseMode, LibraryEntry } from './types';

export const BODY_PARTS: { key: BodyPart; label: string }[] = [
  { key: 'back', label: '背部' },
  { key: 'chest', label: '胸部' },
  { key: 'shoulders', label: '肩部' },
  { key: 'arms', label: '手臂' },
  { key: 'legs', label: '腿臀' },
  { key: 'core', label: '腹部' },
];

type DefaultEntry = {
  part: BodyPart;
  action: string;
  mode: ExerciseMode;
  sets: number;
  reps?: number;
  targetSec: number;
  restSec: number;
};

const DEFAULT_ENTRIES: DefaultEntry[] = [
  { part: 'back', action: '助力引体向上', mode: 'reps', sets: 4, reps: 10, targetSec: 40, restSec: 90 },
  { part: 'back', action: '高位下拉', mode: 'reps', sets: 4, reps: 12, targetSec: 40, restSec: 75 },
  { part: 'back', action: '坐姿划船', mode: 'reps', sets: 4, reps: 12, targetSec: 40, restSec: 75 },
  { part: 'back', action: '直臂下压', mode: 'reps', sets: 3, reps: 15, targetSec: 30, restSec: 60 },
  { part: 'back', action: '站姿绳索弯举', mode: 'reps', sets: 3, reps: 15, targetSec: 30, restSec: 60 },
  { part: 'chest', action: '史密斯卧推', mode: 'reps', sets: 4, reps: 10, targetSec: 40, restSec: 90 },
  { part: 'chest', action: '蝴蝶机夹胸', mode: 'reps', sets: 4, reps: 15, targetSec: 30, restSec: 60 },
  { part: 'chest', action: '上斜推胸', mode: 'reps', sets: 4, reps: 12, targetSec: 40, restSec: 75 },
  { part: 'shoulders', action: '坐姿推肩', mode: 'reps', sets: 4, reps: 10, targetSec: 40, restSec: 90 },
  { part: 'shoulders', action: '绳索面拉', mode: 'reps', sets: 3, reps: 15, targetSec: 30, restSec: 60 },
  { part: 'shoulders', action: '蝴蝶机反向飞鸟', mode: 'reps', sets: 3, reps: 15, targetSec: 30, restSec: 60 },
  { part: 'arms', action: '绳索下压', mode: 'reps', sets: 3, reps: 15, targetSec: 30, restSec: 60 },
  { part: 'arms', action: '哑铃弯举', mode: 'reps', sets: 3, reps: 12, targetSec: 30, restSec: 60 },
  { part: 'arms', action: '哑铃颈后臂屈伸', mode: 'reps', sets: 3, reps: 12, targetSec: 30, restSec: 60 },
  { part: 'arms', action: '绳索臂屈伸', mode: 'reps', sets: 3, reps: 15, targetSec: 30, restSec: 60 },
  { part: 'legs', action: '史密斯深蹲', mode: 'reps', sets: 4, reps: 10, targetSec: 45, restSec: 120 },
  { part: 'legs', action: '倒蹬机', mode: 'reps', sets: 4, reps: 12, targetSec: 45, restSec: 90 },
  { part: 'legs', action: '坐姿髋外展', mode: 'reps', sets: 4, reps: 15, targetSec: 30, restSec: 60 },
  { part: 'legs', action: '罗马尼亚硬拉', mode: 'reps', sets: 3, reps: 10, targetSec: 45, restSec: 90 },
  { part: 'legs', action: '坐姿腿屈伸', mode: 'reps', sets: 3, reps: 15, targetSec: 30, restSec: 60 },
  { part: 'core', action: '仰卧卷腹', mode: 'reps', sets: 3, reps: 20, targetSec: 40, restSec: 45 },
  { part: 'core', action: '仰卧抬腿', mode: 'reps', sets: 3, reps: 15, targetSec: 40, restSec: 45 },
  { part: 'core', action: '俄罗斯转体', mode: 'reps', sets: 3, reps: 20, targetSec: 40, restSec: 45 },
];

export function defaultLibrary(): LibraryEntry[] {
  return DEFAULT_ENTRIES.map((e, i) => ({ ...e, id: `lib-${i + 1}` }));
}

export function libraryItems(
  entries: LibraryEntry[],
  part: BodyPart,
  action?: string
): ExerciseItem[] {
  const list = entries.filter((e) => e.part === part);
  const picked = action ? list.filter((e) => e.action === action) : list;
  return (picked.length ? picked : list).map((e) => ({
    id: uid('item'),
    action: e.action,
    mode: e.mode,
    sets: e.sets,
    ...(e.mode === 'reps' ? { reps: e.reps ?? 10 } : {}),
    targetSec: e.targetSec,
    restSec: e.restSec,
  }));
}