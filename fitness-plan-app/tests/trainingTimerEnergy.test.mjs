import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advanceClock, elapsedMs, startWork, toggleClockPause } from '../src/lib/trainingClock.ts';
import { calibrateTrainingEnergy, needsEnergyCalibration, estimateTrainingKcal, withEnergyHistory, movementsForLookup } from '../src/lib/trainingEnergy.ts';

test('background time advances finite work and rest but does not complete a rep set', () => {
  const timed = { mode: 'time', sets: 3, targetSec: 10, restSec: 5 };
  const initial = startWork(1, 1000);
  const resumed = advanceClock(initial, timed, 29000);
  assert.deepEqual(resumed.completedSeconds, [10, 10]);
  assert.equal(resumed.clock.phase, 'rest');
  assert.equal(elapsedMs(resumed.clock, 29000), 3000);
  assert.equal(advanceClock(initial, timed, 45000).clock, null);
  const reps = { ...timed, mode: 'reps' };
  assert.deepEqual(advanceClock(initial, reps, 45000).completedSeconds, []);
  assert.equal(elapsedMs(initial, 45000), 44000);
});

test('paused clock does not include time spent paused', () => {
  const plan = { mode: 'time', sets: 2, targetSec: 10, restSec: 3 };
  const paused = toggleClockPause(startWork(1, 1000), 3000);
  assert.deepEqual(advanceClock(paused, plan, 100000).completedSeconds, []);
  const resumed = toggleClockPause(paused, 100000);
  assert.equal(elapsedMs(resumed, 101000), 3000);
  assert.deepEqual(advanceClock(resumed, plan, 108000).completedSeconds, [10]);
});

const finished = {
  id: 'a', date: '2026-12-06', createdAt: '2026-12-06T00:00:00Z', status: 'done',
  workout: { id: 'w', name: '训练', startTime: '12:00', durationMin: 20, items: [
    { id: 'i', action: '深蹲', mode: 'reps', sets: 4, reps: 10, targetSec: 40, restSec: 30, weightKg: 10 },
  ] },
  actuals: { i: { sets: 2, reps: 5, weightKg: 35.5 } },
};

test('energy uses actual sets/reps, load category, and elapsed exercise time', () => {
  const body = { weightKg: 80 };
  const total = estimateTrainingKcal(finished, body);
  assert.ok(total > 0);
  assert.ok(estimateTrainingKcal({ ...finished, actuals: { i: { sets: 2, reps: 5, weightKg: 0 } } }, body) < total);
  assert.ok(estimateTrainingKcal({ ...finished, actuals: { i: { sets: 1, reps: 5, weightKg: 35.5 } } }, body) < total);
  assert.ok(estimateTrainingKcal({ ...finished, actuals: { i: { sets: 2, reps: 5, weightKg: 35.5, seconds: 90 } } }, body) > total);
  assert.equal(estimateTrainingKcal({ ...finished, status: 'pending' }, body), 0);
});

test('editing a plan does not replace the recorded exercise used in energy estimates', () => {
  const changed = { ...finished, workout: { ...finished.workout, items: [{ ...finished.workout.items[0], action: '跳绳', targetSec: 150 }] } };
  const [historical] = withEnergyHistory([finished], [changed]);
  assert.deepEqual(movementsForLookup([historical], true), ['深蹲']);
  assert.equal(estimateTrainingKcal(historical, { weightKg: 80 }), estimateTrainingKcal(finished, { weightKg: 80 }));
});

test('a shared vetted coefficient changes an unknown exercise estimate', () => {
  const custom = { ...finished, workout: { ...finished.workout, items: [{ ...finished.workout.items[0], action: '健身动作' }] } };
  const base = estimateTrainingKcal(custom, {});
  assert.notEqual(estimateTrainingKcal(custom, {}, { 健身动作: { code: '02068', met: 11, formula: 'active_met_v1' } }), base);
});

test('calibrated historical workouts retain their calculation across devices and only edited records need recalibration', () => {
  const calibrated = calibrateTrainingEnergy(finished, { weightKg: 85 }, {});
  const otherDevice = JSON.parse(JSON.stringify(calibrated));
  assert.ok(calibrated.energyCalibration.kcal > 0);
  assert.equal(needsEnergyCalibration(otherDevice), false);
  assert.equal(calibrateTrainingEnergy(otherDevice, { weightKg: 60 }, {}), otherDevice);
  assert.equal(estimateTrainingKcal(otherDevice, { weightKg: 60 }), calibrated.energyCalibration.kcal);
  const changed = { ...otherDevice, actuals: { i: { sets: 1, reps: 5, weightKg: 35.5 } } };
  assert.equal(needsEnergyCalibration(changed), true);
  const recalculated = calibrateTrainingEnergy(changed, { weightKg: 85 }, {});
  assert.ok(recalculated.energyCalibration.kcal < calibrated.energyCalibration.kcal);
  assert.equal(needsEnergyCalibration(recalculated), false);
  assert.equal(needsEnergyCalibration({ ...finished, status:'pending' }), false);
});


test('cloud null durations retain inferred energy and repair zero calibrations already saved', () => {
  const body = { weightKg: 80 };
  const expected = estimateTrainingKcal(finished, body);
  const cloudActuals = { ...finished, actuals: { i: { ...finished.actuals.i, seconds: null } } };
  assert.equal(estimateTrainingKcal(cloudActuals, body), expected);
  const legacy = calibrateTrainingEnergy(cloudActuals, body, {});
  const synced = {
    ...legacy,
    energyActuals: [{
      action: '深蹲', mode: 'reps', targetSec: 40, plannedReps: 10,
      sets: 2, reps: 5, weightKg: 35.5, seconds: null,
    }],
    energyCalibration: { ...legacy.energyCalibration, kcal: 0 },
  };
  assert.ok(needsEnergyCalibration(synced));
  assert.equal(estimateTrainingKcal(synced, body), expected);
  const fixed = calibrateTrainingEnergy(synced, body, {});
  assert.equal(fixed.energyCalibration.kcal, expected);
  assert.ok(!needsEnergyCalibration(fixed));
  const measuredZero = { ...cloudActuals, actuals: { i: { ...finished.actuals.i, seconds: 0 } } };
  assert.equal(estimateTrainingKcal(measuredZero, body), 0);
  assert.ok(!needsEnergyCalibration(calibrateTrainingEnergy(measuredZero, body, {})));
});
