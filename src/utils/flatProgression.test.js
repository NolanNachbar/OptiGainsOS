import { describe, it, expect } from 'vitest';
import { flatProgressionSeed } from './flatProgression';

const set = (weight, reps, n, extra = {}) => ({ weight, reps, set_number: n, completed: true, set_type: 'working', ...extra });
const log = (date, name, sets) => ({ log_date: date, exercises: [{ name, sets }] });
const lift = (date, w, reps) => log(date, 'Cable Fly', reps.map((r, i) => set(w, r, i + 1)));
const ex = { name: 'Cable Fly', rep_target: '10-12' };

describe('flatProgressionSeed (lifts)', () => {
  it('two identical sessions inside the range -> +1 rep each set, same weight', () => {
    const logs = [lift('2026-12-01', 30, [10, 10]), lift('2026-12-04', 30, [10, 10])];
    expect(flatProgressionSeed(logs, ex)).toEqual({ kind: 'lift', flatWeight: 30, weight: 30, reps: [11, 11] });
  });
  it('reps clamp at the top of the range', () => {
    const logs = [lift('2026-12-01', 30, [12, 11]), lift('2026-12-04', 30, [12, 11])];
    expect(flatProgressionSeed(logs, ex).reps).toEqual([12, 12]);
  });
  it('every set at the top of the range -> +loadStep, back to lo', () => {
    const logs = [lift('2026-12-01', 30, [12, 12]), lift('2026-12-04', 30, [12, 12])];
    expect(flatProgressionSeed(logs, ex)).toEqual({ kind: 'lift', flatWeight: 30, weight: 35, reps: [10, 10] });
  });
  it('no rep range -> +loadStep, reps unchanged', () => {
    const logs = [lift('2026-12-01', 200, [5]), lift('2026-12-04', 200, [5])];
    expect(flatProgressionSeed(logs, { name: 'Cable Fly', rep_target: '5' }, { loadStep: 2.5 }))
      .toEqual({ kind: 'lift', flatWeight: 200, weight: 202.5, reps: [5] });
  });
  it('not flat (reps or weight changed) -> null', () => {
    expect(flatProgressionSeed([lift('2026-12-01', 30, [10, 10]), lift('2026-12-04', 30, [11, 10])], ex)).toBeNull();
    expect(flatProgressionSeed([lift('2026-12-01', 30, [10, 10]), lift('2026-12-04', 35, [10, 10])], ex)).toBeNull();
  });
  it('needs two sessions', () => {
    expect(flatProgressionSeed([lift('2026-12-04', 30, [10, 10])], ex)).toBeNull();
    expect(flatProgressionSeed([], ex)).toBeNull();
  });
  it('warm-ups and incomplete sets do not count', () => {
    const w = (d, extra) => log(d, 'Cable Fly', [set(10, 15, 1, { set_type: 'warmup' }), set(30, 10, 2), set(30, 10, 3, extra)]);
    const logs = [w('2026-12-01', {}), w('2026-12-04', {})];
    expect(flatProgressionSeed(logs, ex).reps).toEqual([11, 11]);
    const logs2 = [w('2026-12-01', { completed: false }), w('2026-12-04', { completed: false })];
    expect(flatProgressionSeed(logs2, ex).reps).toEqual([11]);
  });
});

describe('flatProgressionSeed (holds)', () => {
  const hold = (date, secs) => log(date, 'Plank', secs.map((d, i) => ({ duration_s: d, set_number: i + 1, completed: true, set_type: 'working' })));
  it('two identical hold sessions -> +5 s on every set', () => {
    const logs = [hold('2026-12-01', [100, 100]), hold('2026-12-04', [100, 100])];
    expect(flatProgressionSeed(logs, { name: 'Plank' }, { isHold: true })).toEqual({ kind: 'hold', durations: [105, 105] });
  });
  it('a hold that already moved is not flat', () => {
    const logs = [hold('2026-12-01', [100, 100]), hold('2026-12-04', [110, 100])];
    expect(flatProgressionSeed(logs, { name: 'Plank' }, { isHold: true })).toBeNull();
  });
});
