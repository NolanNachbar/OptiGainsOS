/**
 * Autoprogress for a lift that has gone flat.
 *
 * When the last two sessions of an exercise look identical (same top weight and
 * the same reps on every top-weight set; for a timed hold, the same seconds on
 * every set), the logger should not seed the same numbers a third time. This
 * returns the next step so the autofill already shows it:
 *   - inside a "lo-hi" rep range: +1 rep on each set, clamped to hi;
 *   - once every set sits at hi (or the target has no range): +loadStep, reps
 *     back to lo (or unchanged when there is no range);
 *   - a hold: +holdStep seconds on every set.
 *
 * It never overrides an explicit `progression` rule or an engine set_scheme
 * (those own their own progression); callers gate that. It is a pure function of
 * the logs, returns null when there is no flat history, and the caller decides
 * whether a deliberate lighter seed (a deload) should be left alone.
 */
import { historyFor } from './progressionRules';
import { isWarmupSet } from './setTypes';

const isWork = (s) => !!s?.completed && !isWarmupSet(s) && s?.set_type !== 'drop';
const bySetNumber = (a, b) => (Number(a.set_number) || 0) - (Number(b.set_number) || 0);
const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Weight and per-set reps at the top weight of one session, or null. */
const liftSignature = (sets) => {
  const work = sets.filter((s) => isWork(s) && Number(s.weight) > 0 && Number(s.reps) > 0);
  if (!work.length) return null;
  const weight = Math.max(...work.map((s) => Number(s.weight)));
  const reps = work.filter((s) => Number(s.weight) === weight).sort(bySetNumber).map((s) => Number(s.reps));
  return { weight, reps };
};

/** Per-set seconds of one hold session, or null. */
const holdSignature = (sets) => {
  const secs = sets.filter((s) => isWork(s) && Number(s.duration_s) > 0).sort(bySetNumber).map((s) => Number(s.duration_s));
  return secs.length ? { secs } : null;
};

/**
 * @returns {{kind:'lift', flatWeight:number, weight:number, reps:number[]}
 *          |{kind:'hold', durations:number[]}|null}
 */
export const flatProgressionSeed = (logs, exercise, { isHold = false, loadStep = 5, holdStep = 5 } = {}) => {
  const sigs = [];
  for (const { sets } of historyFor(logs, exercise)) {
    const sig = isHold ? holdSignature(sets) : liftSignature(sets);
    if (sig) sigs.push(sig);
    if (sigs.length === 2) break;
  }
  if (sigs.length < 2) return null;
  const [a, b] = sigs;

  if (isHold) {
    if (!sameList(a.secs, b.secs)) return null;
    return { kind: 'hold', durations: a.secs.map((v) => v + holdStep) };
  }

  if (a.weight !== b.weight || !sameList(a.reps, b.reps)) return null;
  const m = String(exercise?.rep_target ?? '').match(/^(\d+)\s*[-–]\s*(\d+)/);
  const lo = m ? Number(m[1]) : null;
  const hi = m ? Number(m[2]) : null;
  if (hi != null && a.reps.some((r) => r < hi)) {
    return { kind: 'lift', flatWeight: a.weight, weight: a.weight, reps: a.reps.map((r) => Math.min(hi, r + 1)) };
  }
  return { kind: 'lift', flatWeight: a.weight, weight: a.weight + loadStep, reps: a.reps.map(() => (lo != null ? lo : a.reps[0])) };
};
