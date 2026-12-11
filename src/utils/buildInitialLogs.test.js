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
  it('a weighted hold seeds from last session (55 lb x 60 s -> 55 x 65), not 120 s', () => {
    const logs = [{ log_date: '2026-12-10', exercises: [{ name: 'Plank', sets: [
      { weight: 55, reps: 115, duration_s: 60, set_number: 1, completed: true, set_type: 'working' },
      { weight: 0, reps: 115, duration_s: 115, set_number: 2, completed: false, set_type: 'working' },
    ] }] }];
    const [plank] = build([{ name: 'Plank', sets: 3, rep_target: '120' }], logs);
    expect(plank.sets.map((s) => [s.weight, s.duration_s])).toEqual([[55, 65], [55, 65], [55, 65]]);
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

describe('default double progression + e1RM', () => {
  const sess = (date, name, w, reps, extra = {}) => ({
    log_date: date,
    exercises: [{ name, sets: reps.map((r, i) => ({ weight: w, reps: r, set_number: i + 1, completed: true, set_type: 'working', ...extra })) }],
  });
  it('a builder exercise (progression without a type) now progresses: all sets at hi -> +5 lb, reps to lo', () => {
    const logs = [sess('2026-12-04', 'Incline DB Press', 60, [10, 10])];
    const [ex] = build([{ name: 'Incline DB Press', sets: 2, rep_target: '8-10', rir_target: 2, progression: { weight_increment: 5, daily_min_pct: 0.85 } }], logs);
    expect(ex.sets.map((s) => [s.weight, s.reps])).toEqual([[65, 8], [65, 8]]);
  });
  it('a failure set whose e1RM is a full step ahead jumps the load', () => {
    // 100 x 12 @ RIR0 -> e1RM 140 -> load for 8 @ 0 = 110.5 -> 110, >= 100 + 5
    const logs = [sess('2026-12-04', 'Cable Fly', 100, [12, 9], { rir: 0 })];
    const [ex] = build([{ name: 'Cable Fly', sets: 2, rep_target: '8-10', rir_target: 0 }], logs);
    expect(ex.sets.map((s) => [s.weight, s.reps])).toEqual([[110, 8], [110, 8]]);
  });
  it('push-ups seed from the last bodyweight session, not the range bottom', () => {
    // 2026-12-09: 30/25/25 logged; today 5 x 35-45 was autofilling 35 on every set.
    const logs = [sess('2026-12-09', 'Push-ups', 0, [30, 25, 25])];
    const [ex] = build([{ name: 'Push-ups', sets: 5, rep_target: '35-45', rir_target: 3 }], logs);
    expect(ex.sets.map((s) => s.reps)).toEqual([31, 26, 26, 26, 26]);
  });
  it('a short session holds the weight (e1RM never lowers it)', () => {
    const logs = [sess('2026-12-04', 'Cable Fly', 100, [7, 6], { rir: 0 })];
    const [ex] = build([{ name: 'Cable Fly', sets: 2, rep_target: '8-10', rir_target: 0 }], logs);
    expect(ex.sets.map((s) => [s.weight, s.reps])).toEqual([[100, 8], [100, 8]]);
  });
});
