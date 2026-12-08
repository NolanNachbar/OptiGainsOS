import { describe, it, expect } from 'vitest';
import { buildInitialLogs } from '@/components/workouts/detail/buildInitialLogs';

const build = (exercises, allWorkoutLogs = []) =>
  buildInitialLogs({
    workout: null, isProgramSource: true, programWorkout: { exercises }, enrollment: {},
    progressionTargetsMap: {}, allWorkoutLogs, engineByName: new Map(), todayPrescription: null,
    equipmentProfile: null, weightUnit: 'lbs',
  });
const lift = (date, w, reps) => ({
  log_date: date,
  exercises: [{ name: 'Cable Fly', sets: reps.map((r, i) => ({ weight: w, reps: r, set_number: i + 1, completed: true, set_type: 'working' })) }],
});

describe('hold autofill', () => {
  it('seeds the prescribed seconds into duration_s, not just the placeholder', () => {
    const [plank] = build([{ name: 'Plank', sets: 2, rep_target: '115' }]);
    expect(plank.sets.map((s) => s.duration_s)).toEqual([115, 115]);
  });
  it('flat hold history nudges the seed up 5 s', () => {
    const h = (d) => ({ log_date: d, exercises: [{ name: 'Plank', sets: [120, 120].map((x, i) => ({ duration_s: x, set_number: i + 1, completed: true, set_type: 'working' })) }] });
    const [plank] = build([{ name: 'Plank', sets: 2, rep_target: '115' }], [h('2026-12-01'), h('2026-12-04')]);
    expect(plank.sets.map((s) => s.duration_s)).toEqual([125, 125]);
  });
  it('a non-hold exercise gets no duration_s', () => {
    const [fly] = build([{ name: 'Cable Fly', sets: 2, rep_target: '10-12' }]);
    expect(fly.sets[0].duration_s).toBeUndefined();
  });
});

describe('flat lift autoprogress', () => {
  it('two identical sessions seed one more rep on the same weight', () => {
    const logs = [lift('2026-12-01', 30, [10, 10]), lift('2026-12-04', 30, [10, 10])];
    const [fly] = build([{ name: 'Cable Fly', sets: 2, rep_target: '10-12' }], logs);
    expect(fly.sets.map((s) => [s.weight, s.reps])).toEqual([[30, 11], [30, 11]]);
  });
  it('a lift that is moving is not nudged', () => {
    const logs = [lift('2026-12-01', 30, [10, 10]), lift('2026-12-04', 30, [11, 10])];
    const [fly] = build([{ name: 'Cable Fly', sets: 2, rep_target: '10-12' }], logs);
    expect(fly.sets.map((s) => s.reps)).not.toEqual([11, 11]);
  });
});
