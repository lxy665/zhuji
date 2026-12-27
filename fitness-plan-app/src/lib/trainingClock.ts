export type TrainingClock = {
  phase: 'work' | 'rest';
  set: number;
  startedAt: number;
  pausedAt?: number;
  restMs?: number;
};

type TimedExercise = { mode: 'time' | 'reps'; sets: number; targetSec: number; restSec: number };

export function startWork(set: number, now: number): TrainingClock {
  return { phase: 'work', set, startedAt: now };
}

export function afterWork(clock: TrainingClock, exercise: TimedExercise, now: number): TrainingClock | null {
  if (clock.set >= exercise.sets) return null;
  if (exercise.restSec > 0) return { phase: 'rest', set: clock.set, startedAt: now, restMs: exercise.restSec * 1000 };
  return startWork(clock.set + 1, now);
}

export function elapsedMs(clock: TrainingClock, now: number): number {
  return Math.max(0, (clock.pausedAt ?? now) - clock.startedAt);
}

export function toggleClockPause(clock: TrainingClock, now: number): TrainingClock {
  if (clock.pausedAt === undefined) return { ...clock, pausedAt: now };
  return { ...clock, startedAt: clock.startedAt + Math.max(0, now - clock.pausedAt), pausedAt: undefined };
}

export function advanceClock(clock: TrainingClock | null, exercise: TimedExercise, now: number) {
  const completedSeconds: number[] = [];
  let current = clock;
  while (current && current.pausedAt === undefined) {
    if (current.phase === 'work' && exercise.mode === 'reps') break;
    const duration = current.phase === 'rest' ? current.restMs ?? 0 : Math.max(1, exercise.targetSec) * 1000;
    const deadline = current.startedAt + duration;
    if (now < deadline) break;
    if (current.phase === 'rest') {
      current = startWork(current.set + 1, deadline);
    } else {
      completedSeconds.push(Math.max(1, exercise.targetSec));
      current = afterWork(current, exercise, deadline);
    }
  }
  return { clock: current, completedSeconds };
}
