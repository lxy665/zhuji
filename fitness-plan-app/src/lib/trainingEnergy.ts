import type { AppData, BodyProfile, EnergyActual, PlanEvent } from './types';

// 2024 Adult Compendium of Physical Activities. Model responses select these codes only.
const categories = {
  '02024': { met: 2.8, name: '轻强度核心训练（例如平板或卷腹）' },
  '02048': { met: 5, name: '中等强度椭圆机' },
  '02052': { met: 5, name: '负重深蹲或硬拉' },
  '02054': { met: 3.5, name: '一般综合抗阻训练' },
  '02056': { met: 3, name: '一般自重阻力训练' },
  '02058': { met: 9.8, name: '壶铃摆动' },
  '02064': { met: 3.8, name: '一般居家训练' },
  '02068': { met: 11, name: '一般跳绳' },
  '02071': { met: 5, name: '中等强度划船机' },
  '02101': { met: 2.3, name: '轻度拉伸' },
  '02105': { met: 2.8, name: '一般普拉提' },
  '01200': { met: 6.8, name: '一般固定单车' },
  '01016': { met: 7, name: '中等速度骑行' },
  '12020': { met: 7.5, name: '自选速度慢跑' },
  '17190': { met: 3.8, name: '中速步行' },
  '17200': { met: 4.8, name: '快走' },
} as const;

export type EnergyCode = keyof typeof categories;
export type EnergyCoefficient = { code: EnergyCode; met: number; formula: 'active_met_v1' };
export type EnergyCodes = Readonly<Record<string, EnergyCoefficient>>;

export function energyCoefficientFor(code: EnergyCode): EnergyCoefficient {
  return { code, met: categories[code].met, formula: 'active_met_v1' };
}

export function asEnergyCoefficient(value: unknown): EnergyCoefficient | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const entry = value as Partial<EnergyCoefficient>;
  if (isEnergyCode(entry.code) && entry.formula === 'active_met_v1' &&
      typeof entry.met === 'number' && Number.isFinite(entry.met) && entry.met >= 1 && entry.met <= 25) {
    return { code: entry.code, met: entry.met, formula: entry.formula };
  }
  return undefined;
}
export const lookupCategories = Object.entries(categories).map(([code, entry]) => [code, entry.name]);

export function isEnergyCode(value: unknown): value is EnergyCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(categories, value);
}

function localCode(name: string, weighted?: boolean): EnergyCode | undefined {
  if (/拉伸|stretch/i.test(name)) return '02101';
  if (/普拉提|pilates/i.test(name)) return '02105';
  if (/椭圆|elliptical/i.test(name)) return '02048';
  if (/划船机|rower|rowing machine/i.test(name)) return '02071';
  if (/跳绳|jump rope|skipping rope/i.test(name)) return '02068';
  if (/壶铃.*摆|kettlebell.*swing/i.test(name)) return '02058';
  if (/动感单车|固定单车|健身车|stationary bike/i.test(name)) return '01200';
  if (/骑行|骑车|自行车|cycling/i.test(name)) return '01016';
  if (/快走|brisk walk/i.test(name)) return '17200';
  if (/步行|散步|walking/i.test(name)) return '17190';
  if (/慢跑|跑步|jogging|running/i.test(name)) return '12020';
  if (/平板|卷腹|crunch|plank/i.test(name)) return weighted ? '02054' : '02024';
  if (/硬拉|deadlift|负重.*深蹲|杠铃.*深蹲/i.test(name)) return '02052';
  if (/深蹲|squat/i.test(name)) return weighted ? '02052' : '02056';
  if (/俯卧撑|引体|箭步|push.?up|pull.?up|lunge/i.test(name)) return weighted ? '02054' : '02056';
  if (/卧推|哑铃|杠铃|下拉|划船|肩推|飞鸟|提踵|弯举|bench|dumbbell|barbell|curl|pulldown/i.test(name)) return '02054';
  return undefined;
}

export function normalizeMovement(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function isLookupName(value: string): boolean {
  return value.length >= 2 && value.length <= 32 && /^[\u3400-\u4dbf\u4e00-\u9fffa-z -]+$/u.test(value);
}

export function hasCompletedEnergy(event: PlanEvent): boolean {
  return event.status === 'done' || event.status === 'partial';
}

export function recordedEnergy(event: PlanEvent): EnergyActual[] {
  return event.energyActuals ?? event.workout.items.flatMap((item): EnergyActual[] => {
    const result = event.actuals?.[item.id];
    // An old one-tap completion may have no per-action data. A partial workout only uses recorded work.
    const sets = result?.sets ?? (event.status === 'done' ? item.sets : 0);
    if (!(sets > 0)) return [];
    return [{
      action: item.action, mode: item.mode, targetSec: item.targetSec, plannedReps: item.reps,
      sets, reps: result?.reps ?? item.reps, weightKg: result?.weightKg ?? item.weightKg, seconds: result?.seconds,
    }];
  });
}

export function withEnergyHistory(previous: PlanEvent[], next: PlanEvent[]): PlanEvent[] {
  if (previous === next) return next;
  const before = new Map(previous.map((event) => [event.id, event]));
  return next.map((event) => {
    const old = before.get(event.id);
    if (event === old) return event;
    if (!hasCompletedEnergy(event)) return event.energyActuals ? { ...event, energyActuals: undefined } : event;
    if (event.energyActuals && event.energyActuals !== old?.energyActuals) return event;
    if (old && hasCompletedEnergy(old) && old.actuals === event.actuals && old.status === event.status) {
      return event.energyActuals ? event : { ...event, energyActuals: recordedEnergy(old) };
    }
    return { ...event, energyActuals: recordedEnergy({ ...event, energyActuals: undefined }) };
  });
}

export function movementsForLookup(events: PlanEvent[], includeKnown = false): string[] {
  const names = new Set<string>();
  for (const event of events) {
    if (!hasCompletedEnergy(event)) continue;
    for (const item of recordedEnergy(event)) {
      const name = normalizeMovement(item.action);
      if (isLookupName(name) && (includeKnown || !localCode(name, (item.weightKg ?? 0) > 0))) names.add(name);
    }
  }
  return [...names];
}

function positive(value: number | undefined, fallback = 0): number {
  return Number.isFinite(value) && value! > 0 ? value! : fallback;
}

function exerciseSeconds(item: EnergyActual): number {
  if (item.seconds != null) return positive(item.seconds);
  const repsPerSet = item.mode === 'reps' && item.reps != null && item.plannedReps
    ? Math.max(0, item.reps) / item.plannedReps : 1;
  return positive(item.sets) * positive(item.targetSec) * repsPerSet;
}

function hasInferredDuration(event: PlanEvent): boolean {
  return recordedEnergy(event).some(item => item.seconds == null && exerciseSeconds(item) > 0);
}

function restingKcalPerMinute(body: BodyProfile, mass: number): number {
  const { weightKg, heightCm, birthDate, gender } = body;
  let age = body.age;
  if (typeof birthDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(birthDate)) {
    const [year, month, day] = birthDate.split('-').map(Number);
    const birth = new Date(year, month - 1, day);
    const today = new Date();
    if (year >= 1900 && birth <= today && birth.getMonth() === month - 1 && birth.getDate() === day) {
      const birthdayPassed = today.getMonth() > birth.getMonth()
        || (today.getMonth() === birth.getMonth() && today.getDate() >= day);
      age = today.getFullYear() - year - (birthdayPassed ? 0 : 1);
    }
  }
  // Mifflin–St Jeor estimates resting energy, which is subtracted from gross energy to show active calories.
  if (weightKg && heightCm && heightCm >= 90 && heightCm <= 260 && age && age >= 19 && age <= 78 &&
      (gender === 'male' || gender === 'female')) {
    return Math.max(0, (10 * mass + 6.25 * heightCm - 5 * age + (gender === 'male' ? 5 : -161)) / 1440);
  }
  return 3.5 * mass / 200;
}

function energyInput(event: PlanEvent): string {
  return JSON.stringify([event.status, event.actualDurationSec ?? null, recordedEnergy(event).map(item =>
    [item.action, item.mode, item.targetSec, item.plannedReps ?? null, item.sets,
      item.reps ?? null, item.weightKg ?? null, item.seconds ?? null])]);
}

export function sameEnergyInput(a: PlanEvent, b: PlanEvent): boolean {
  return a === b || energyInput(a) === energyInput(b);
}

export function needsEnergyCalibration(event: PlanEvent): boolean {
  if (!hasCompletedEnergy(event)) return false;
  const calibration = event.energyCalibration;
  if (calibration?.version !== 1 || !Number.isFinite(calibration.kcal) || calibration.kcal < 0) return true;
  const input = energyInput(event);
  if (calibration.input === 'duration-checked:' + input) return false;
  // Older builds could persist zero when a cloud record sent a null duration.
  return calibration.input !== input || (calibration.kcal === 0 && hasInferredDuration(event));
}

export function calibrateTrainingEnergy(event: PlanEvent, body: BodyProfile, codes: EnergyCodes): PlanEvent {
  if (!needsEnergyCalibration(event)) return event;
  const kcal = estimateTrainingKcal(event, body, codes);
  const input = energyInput(event);
  const checkedInput = kcal === 0 && hasInferredDuration(event) ? 'duration-checked:' + input : input;
  return { ...event, energyCalibration: { version: 1, input: checkedInput, kcal } };
}

export function estimateTrainingKcal(event: PlanEvent, body: AppData['settings']['body'], codes: EnergyCodes = {}): number {
  if (!hasCompletedEnergy(event)) return 0;
  if (!needsEnergyCalibration(event)) return event.energyCalibration!.kcal;
  const mass = positive(body.weightKg, 65);
  const rest = restingKcalPerMinute(body, mass);
  const parts = recordedEnergy(event).map((item) => {
    const name = normalizeMovement(item.action);
    const weighted = (item.weightKg ?? 0) > 0;
    const learned = asEnergyCoefficient(codes[name]);
    const base = localCode(name, weighted);
    // An exact alias for a bodyweight exercise should not override a recorded external load.
    const met = learned && (!weighted || !base || base === learned.code)
      ? learned.met : categories[base ?? (weighted ? '02054' : '02064')].met;
    return { seconds: exerciseSeconds(item), met };
  });
  const totalWork = parts.reduce((sum, part) => sum + part.seconds, 0);
  // A recorded total session time can cap inferred work, but it does not turn breaks into exercise.
  const limit = positive(event.actualDurationSec, totalWork);
  const scale = totalWork > 0 ? Math.min(1, limit / totalWork) : 0;
  return parts.reduce((sum, part) => sum + Math.max(0, part.met * 3.5 * mass / 200 - rest) * part.seconds * scale / 60, 0);
}

export const roundEnergy = (kcal: number) => Math.round(kcal * 10) / 10;
