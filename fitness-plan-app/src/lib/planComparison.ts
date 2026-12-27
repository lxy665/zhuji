import { addDays } from './date';
import { comparisonSlots, type Schedule, type Slot } from './planning';

export type ComparisonMetrics = {
  weeklyMinutes: number[]; spread: number; preferredHits: number | null; sessions: number;
  moved: number | null; shiftDays: number | null;
};
export type PlanCandidate = { id: string; label: string; metrics: ComparisonMetrics; slots: Slot[] };
export type PlanComparison = { candidates: PlanCandidate[]; token?: string; elapsed_ms: number; status: 'multiple' | 'single' | 'fallback' };

type Individual = { genes: number[]; fitness: number[]; metrics: ComparisonMetrics; rank: number; distance: number };
const difference = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86_400_000);
const weekday = (day: string) => new Date(day + 'T12:00:00Z').getUTCDay() || 7;
const monday = (day: string) => addDays(day, 1 - weekday(day));
const dominates = (a: number[], b: number[]) => a.every((value, i) => value <= b[i]) && a.some((value, i) => value < b[i]);
function lexical(a: number[], b: number[]) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}
function rankPopulation(pool: Individual[]) {
  const losses = pool.map(() => 0);
  const wins = pool.map((): number[] => []);
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      if (dominates(pool[i].fitness, pool[j].fitness)) { wins[i].push(j); losses[j]++; }
      else if (dominates(pool[j].fitness, pool[i].fitness)) { wins[j].push(i); losses[i]++; }
    }
  }
  let indexes = losses.flatMap((loss, i) => loss ? [] : [i]);
  const fronts: Individual[][] = [];
  while (indexes.length) {
    const next: number[] = [];
    const front = indexes.map(i => pool[i]);
    for (const i of indexes) {
      pool[i].rank = fronts.length;
      pool[i].distance = 0;
      for (const j of wins[i]) if (--losses[j] === 0) next.push(j);
    }
    for (let axis = 0; axis < front[0].fitness.length; axis++) {
      const ordered = [...front].sort((a, b) => a.fitness[axis] - b.fitness[axis]);
      const low = ordered[0].fitness[axis], high = ordered[ordered.length - 1].fitness[axis];
      if (low === high) continue;
      ordered[0].distance = ordered[ordered.length - 1].distance = Infinity;
      for (let i = 1; i < ordered.length - 1; i++) ordered[i].distance +=
        (ordered[i + 1].fitness[axis] - ordered[i - 1].fitness[axis]) / (high - low);
    }
    fronts.push(front.sort((a, b) => b.distance - a.distance || lexical(a.fitness, b.fitness) || lexical(a.genes, b.genes)));
    indexes = next;
  }
  return fronts;
}

export function verifyComparedSlots(spec: Schedule, baseline: Slot[], selected: Slot[]): boolean {
  const originals = new Set(baseline.map(slot => slot.id));
  if (selected.length !== originals.size || selected.some(slot => !originals.has(slot.id))) return false;
  const tasks = new Map(spec.tasks.map(task => [task.id, task]));
  const chosen = new Map(selected.map(slot => [slot.id, slot]));
  if (chosen.size !== selected.length || spec.tasks.some(task => task.required && !chosen.has(task.id))) return false;
  const dates = new Set<string>();
  const loads = new Map<string, { count: number; minutes: number }>();
  const groups = new Map<string, string[]>();
  for (const busy of spec.busy) {
    const key = monday(busy.date);
    const prior = loads.get(key) ?? { count: 0, minutes: 0 };
    loads.set(key, { count: prior.count + 1, minutes: prior.minutes + busy.duration });
  }
  for (const slot of selected) {
    const task = tasks.get(slot.id);
    if (!task || dates.has(slot.date) || !comparisonSlots(spec, task).some(option => option.date === slot.date && option.minute === slot.minute)
      || task.prerequisites.some(id => !chosen.has(id) || chosen.get(id)!.date >= slot.date)) return false;
    dates.add(slot.date);
    if (task.group !== 'cardio' && task.group !== 'mobility') {
      const days = groups.get(task.group) ?? [];
      if (days.some(day => Math.abs(difference(day, slot.date)) < 2)) return false;
      groups.set(task.group, [...days, slot.date]);
    }
    const key = monday(slot.date);
    const previous = loads.get(key) ?? { count: 0, minutes: 0 };
    const load = { count: previous.count + 1, minutes: previous.minutes + task.workout.durationMin };
    if (load.count > spec.goal.availability.sessions_per_week || load.minutes > spec.goal.availability.minutes_per_week) return false;
    loads.set(key, load);
  }
  return true;
}

export async function comparePlans(spec: Schedule, baseline: Slot[], preferredDays: number[] = [],
  timeLimit = 650, seed = 47): Promise<PlanComparison> {
  const started = Date.now();
  const sorted = [...baseline].sort((a, b) => a.id.localeCompare(b.id));
  const tasks = new Map(spec.tasks.map(task => [task.id, task]));
  const legal = sorted.map(slot => {
    const task = tasks.get(slot.id);
    return task ? comparisonSlots(spec, task) : [];
  });
  const dayIndexes = legal.map(row => new Map(row.map((slot, index) => [slot.date, index])));
  const base = sorted.map((slot, i) => legal[i].findIndex(value => value.date === slot.date && value.minute === slot.minute));
  const old = new Map((spec.preferred ?? []).map(slot => [slot.id, slot]));
  const weekly = new Map<string, number>();
  for (let date = monday(spec.goal.start_date); date <= spec.goal.end_date; date = addDays(date, 7)) weekly.set(date, 0);
  const fixed = new Map<string, { count: number; minutes: number }>();
  for (const block of spec.busy) {
    const key = monday(block.date);
    const prior = fixed.get(key) ?? { count: 0, minutes: 0 };
    fixed.set(key, { count: prior.count + 1, minutes: prior.minutes + block.duration });
    if (weekly.has(key) && block.date >= spec.goal.start_date && block.date <= spec.goal.end_date) {
      weekly.set(key, weekly.get(key)! + block.duration);
    }
  }

  function valid(plan: Slot[]) {
    const chosen = new Map(plan.map(slot => [slot.id, slot]));
    if (chosen.size !== plan.length || spec.tasks.some(task => task.required && !chosen.has(task.id))) return false;
    const days = new Set<string>(), loads = new Map(fixed);
    const groups = new Map<string, string[]>();
    for (const slot of plan) {
      const task = tasks.get(slot.id);
      if (!task || days.has(slot.date) || task.prerequisites.some(id => !chosen.has(id) || chosen.get(id)!.date >= slot.date)) return false;
      days.add(slot.date);
      if (task.group !== 'cardio' && task.group !== 'mobility') {
        const dates = groups.get(task.group) ?? [];
        if (dates.some(day => Math.abs(difference(day, slot.date)) < 2)) return false;
        groups.set(task.group, [...dates, slot.date]);
      }
      const key = monday(slot.date);
      const previous = loads.get(key) ?? { count: 0, minutes: 0 };
      const load = { count: previous.count + 1, minutes: previous.minutes + task.workout.durationMin };
      if (load.count > spec.goal.availability.sessions_per_week || load.minutes > spec.goal.availability.minutes_per_week) return false;
      loads.set(key, load);
    }
    return true;
  }
  if (base.some(index => index < 0) || !valid(sorted)) throw new Error('原预览已变化，请重新预览');

  function evaluate(genes: number[], plan: Slot[]): Individual {
    const minutes = new Map(weekly);
    let hits = 0, moved = 0, shift = 0, clock = 0;
    for (const slot of plan) {
      const key = monday(slot.date);
      minutes.set(key, minutes.get(key)! + tasks.get(slot.id)!.workout.durationMin);
      if (preferredDays.includes(weekday(slot.date))) hits++;
      const prior = old.get(slot.id);
      if (prior && (prior.date !== slot.date || prior.minute !== slot.minute)) {
        moved++;
        shift += Math.abs(difference(prior.date, slot.date));
        clock += Math.abs(prior.minute - slot.minute);
      }
    }
    const loads = [...minutes.values()];
    const spread = Math.max(...loads) - Math.min(...loads);
    return {
      genes, rank: 0, distance: 0, fitness: [spread, preferredDays.length ? plan.length - hits : 0, moved * 20_000_000 + shift * 200_000 + clock],
      metrics: { weeklyMinutes: loads, spread, sessions: plan.length, preferredHits: preferredDays.length ? hits : null,
        moved: old.size ? moved : null, shiftDays: old.size ? shift : null },
    };
  }

  const original = evaluate(base, sorted);
  const slotsFor = (genes: number[]) => genes.map((value, i) => legal[i][value]);
  let population = [original], expired = false;
  const seen = new Set([base.join(',')]);
  let randomState = seed >>> 0;
  const random = () => {
    randomState = (Math.imul(1664525, randomState) + 1013904223) >>> 0;
    return randomState / 0x1_0000_0000;
  };
  const index = (length: number) => Math.floor(random() * length);
  for (let generation = 0; generation < 12 && legal.some(row => row.length > 1); generation++) {
    const children: Individual[] = [];
    const parent = () => {
      const a = population[index(population.length)], b = population[index(population.length)];
      return a.rank < b.rank || (a.rank === b.rank && a.distance >= b.distance) ? a.genes : b.genes;
    };
    for (let attempt = 0; attempt < 24; attempt++) {
      if (Date.now() - started >= timeLimit) { expired = true; break; }
      const first = parent(), second = parent();
      const genes = first.map((gene, i) => random() < .65 ? gene : second[i]);
      const i = index(genes.length);
      if (genes.length > 1 && random() < .42) {
        const j = index(genes.length);
        const left = dayIndexes[i].get(legal[j][genes[j]].date);
        const right = dayIndexes[j].get(legal[i][genes[i]].date);
        if (left !== undefined && right !== undefined) { genes[i] = left; genes[j] = right; }
      } else genes[i] = index(legal[i].length);
      const key = genes.join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      const plan = slotsFor(genes);
      if (valid(plan)) children.push(evaluate(genes, plan));
    }
    population = rankPopulation([...population, ...children]).flat().slice(0, 24);
    if (expired) break;
    // Leave rendering and cancel/navigation events a chance between generations.
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  const show = (candidate: Individual, id: string, label: string): PlanCandidate => ({
    id, label, metrics: candidate.metrics, slots: slotsFor(candidate.genes).sort((a, b) => a.date.localeCompare(b.date) || a.minute - b.minute),
  });
  const candidates = [show(original, 'default', '原预览')];
  const front = rankPopulation(population)[0];
  const used = new Set([original.fitness.join(',')]);
  for (const [axis, id, label] of [[2, 'least_change', '改动更少'], [0, 'balanced', '训练更均衡'], [1, 'preferred', '更符合偏好']] as const) {
    const best = [...front].sort((a, b) => a.fitness[axis] - b.fitness[axis] || lexical(a.fitness, b.fitness) || lexical(a.genes, b.genes))[0];
    const key = best.fitness.join(',');
    if (best.fitness[axis] >= original.fitness[axis] || used.has(key)) continue;
    candidates.push(show(best, id, label));
    used.add(key);
    if (candidates.length === 3) break;
  }
  return { candidates, elapsed_ms: Date.now() - started, status: candidates.length > 1 ? 'multiple' : expired ? 'fallback' : 'single' };
}
