/**
 * Explicit progression rules that override the e1RM seed when a program
 * exercise (or set_scheme block) carries a `progression` object:
 *   { type: 'single_step', step }  top single: +step after a made single,
 *                                  repeat the last made single after a miss
 *   { type: 'double', step }       rep range lo-hi: +step once every working
 *                                  set of the last session hit hi, else hold
 * Each function returns a weight, or null when the rule does not apply / has
 * no qualifying history (callers then fall back to the e1RM rule).
 * Name + components matching and e1rm_anchor filtering mirror e1rm.js.
 */
import { baseType, isWarmupSet } from './setTypes';

const norm = (n) => String(n || '').toLowerCase().trim();
// Progression inputs: no warm-ups, and no drop sets (a lighter back-down set
// would read as the working load) -- same rule as setTypes.js.
const isProgressionSet = (s) => !isWarmupSet(s) && s?.set_type !== 'drop';

const logTime = (log) => {
  const t = new Date(log?.log_date).getTime();
  return Number.isFinite(t) ? t : 0;
};
const createdTime = (log) => {
  const t = new Date(log?.created_at).getTime();
  return Number.isFinite(t) ? t : 0;
};

/** Logs newest first (log_date, then created_at), within the anchor, with this exercise's sets. */
export const historyFor = (logs, exercise) => {
  const names = [exercise?.name, ...(exercise?.components || [])].map(norm);
  const anchor = exercise?.e1rm_anchor;
  const aT = anchor && Number(anchor.value) > 0 ? new Date(anchor.date).getTime() : NaN;
  const out = [];
  for (const log of logs || []) {
    if (Number.isFinite(aT) && logTime(log) < aT) continue;
    const sets = [];
    for (const ex of log.exercises || []) {
      if (names.includes(norm(ex.name))) sets.push(...(ex.sets || []));
    }
    if (sets.length) out.push({ log, sets });
  }
  return out.sort((a, b) => logTime(b.log) - logTime(a.log) || createdTime(b.log) - createdTime(a.log));
};

const isMade = (s) => !!s?.completed && Number(s?.reps) >= 1;

/** single_step: `exercise` supplies name/components/anchor; `progression` is the block's or exercise's. */
export const singleStepWeight = (logs, exercise, progression) => {
  const step = Number(progression?.step);
  if (progression?.type !== 'single_step' || !(step > 0)) return null;
  const hist = historyFor(logs, exercise)
    .map(({ sets }) => sets.filter((s) => baseType(s) === 'top_set' && Number(s?.weight) > 0))
    .filter((tops) => tops.length);
  if (!hist.length) return null;
  const last = hist[0][hist[0].length - 1];
  if (isMade(last)) return Number(last.weight) + step;
  // Missed: repeat the most recent made top single, else defer to the e1RM rule.
  for (const tops of hist) {
    const made = [...tops].reverse().find(isMade);
    if (made) return Number(made.weight);
  }
  return null;
};

/**
 * Double progression seed on a "lo-hi" rep_target; `exercise.sets` is the prescribed count.
 * Returns { weight, reps: number[] } (one rep target per prescribed set) or null.
 * Every working set of the last session at hi -> weight + step, reps back to lo.
 * Otherwise hold the top weight and aim one rep above each set's last reps (clamped to lo-hi).
 */
export const doubleSeed = (logs, exercise, progression = exercise?.progression) => {
  const step = Number(progression?.step);
  if (progression?.type !== 'double' || !(step > 0)) return null;
  const m = String(exercise?.rep_target ?? '').match(/^(\d+)\s*-\s*(\d+)/);
  if (!m) return null;
  const lo = Number(m[1]);
  const hi = Number(m[2]);
  const prescribed = Number(exercise?.sets) || 1;
  const clamp = (n) => Math.min(hi, Math.max(lo, n));
  for (const { sets } of historyFor(logs, exercise)) {
    const work = sets.filter((s) => s?.completed && Number(s?.weight) > 0 && isProgressionSet(s));
    if (!work.length) continue;
    const top = Math.max(...work.map((s) => Number(s.weight)));
    if (work.length >= prescribed && work.every((s) => Number(s.reps) >= hi)) {
      return { weight: top + step, reps: Array.from({ length: prescribed }, () => lo) };
    }
    const atTop = work
      .filter((s) => Number(s.weight) === top)
      .sort((a, b) => (Number(a.set_number) || 0) - (Number(b.set_number) || 0))
      .map((s) => Number(s.reps) || 0);
    const fallback = Math.min(...atTop) + 1;
    return {
      weight: top,
      reps: Array.from({ length: prescribed }, (_, i) => clamp(i < atTop.length ? atTop[i] + 1 : fallback)),
    };
  }
  return null;
};

/**
 * The rule a scheme-less exercise actually runs. An explicit `type` wins. Otherwise
 * any "lo-hi" rep range defaults to double progression, so program exercises (the
 * builder writes {weight_increment, daily_min_pct}, never a type) still progress.
 * Default step: +5 lb upper / +10 lb lower (2.5 / 5 kg), or the builder's
 * weight_increment when set. Returns null when no rule applies.
 */
export const effectiveProgression = (exercise, { isLower = false, unit = 'lbs' } = {}) => {
  const p = exercise?.progression;
  if (p?.type) return p;
  if (!/^\d+\s*-\s*\d+/.test(String(exercise?.rep_target ?? ''))) return null;
  const fallback = unit === 'kg' ? (isLower ? 5 : 2.5) : (isLower ? 10 : 5);
  return { ...(p || {}), type: 'double', step: Number(p?.weight_increment) > 0 ? Number(p.weight_increment) : fallback };
};

/**
 * Double progression, overridden upward by e1RM. Failure sets measure strength
 * exactly, so when the current e1RM puts the load for `lo` reps at least one step
 * above the double-progression weight, jump straight there with reps at lo.
 * e1RM never lowers the load: a short session holds (stall handling lives in
 * programProgression). `e1Load(reps)` returns a load or null.
 */
export const doubleE1rmSeed = (logs, exercise, progression, e1Load) => {
  const d = doubleSeed(logs, exercise, progression);
  if (!d) return null;
  const lo = Number(String(exercise.rep_target).match(/^(\d+)/)[1]);
  const jump = e1Load?.(lo);
  if (jump && jump >= d.weight + Number(progression.step)) {
    return { ...d, weight: jump, reps: d.reps.map(() => lo), e1rmJump: true };
  }
  return d;
};

/**
 * Bodyweight rep seed (push-ups, pull-ups, dips logged at weight 0). The load-based
 * rules all skip weight-0 sets, so these fell back to the bottom of the range on
 * every set (35 x 5 when he had just done 30/25/25). Seed from the last session
 * instead: each set's last reps + 1, sets beyond what he did repeat his last set.
 * Capped at the range top. Returns number[] (one per prescribed set) or null.
 */
export const bodyweightRepSeed = (logs, exercise) => {
  const prescribed = Number(exercise?.sets) || 1;
  const m = String(exercise?.rep_target ?? '').match(/^(\d+)\s*[-–]\s*(\d+)/);
  const hi = m ? Number(m[2]) : Infinity;
  for (const { sets } of historyFor(logs, exercise)) {
    const work = sets
      .filter((s) => s?.completed && isProgressionSet(s) && Number(s?.reps) > 0)
      .sort((a, b) => (Number(a.set_number) || 0) - (Number(b.set_number) || 0));
    if (!work.length) continue;
    if (work.some((s) => Number(s.weight) > 0)) return null; // loaded history: not bodyweight
    const reps = work.map((s) => Number(s.reps));
    return Array.from({ length: prescribed }, (_, i) =>
      Math.min(hi, (i < reps.length ? reps[i] : reps[reps.length - 1]) + 1));
  }
  return null;
};

/**
 * Timed-hold seed (plank, hang, carry). Holds used to seed the prescribed seconds
 * whatever he did last: 55 lb x 60 s on 2026-12-10 came back as 55 lb x 120 s.
 * Seed from the last session's completed sets instead: same weight, last seconds
 * + holdStep; sets beyond what he did repeat his last set. Returns
 * [{weight, secs}] (one per prescribed set) or null with no completed history.
 */
export const holdSeed = (logs, exercise, holdStep = 5) => {
  const prescribed = Number(exercise?.sets) || 1;
  for (const { sets } of historyFor(logs, exercise)) {
    const work = sets
      .filter((s) => s?.completed && isProgressionSet(s) && Number(s?.duration_s) > 0)
      .sort((a, b) => (Number(a.set_number) || 0) - (Number(b.set_number) || 0));
    if (!work.length) continue;
    return Array.from({ length: prescribed }, (_, i) => {
      const s = work[Math.min(i, work.length - 1)];
      return { weight: Number(s.weight) || 0, secs: Number(s.duration_s) + holdStep };
    });
  }
  return null;
};

/** double progression weight (see doubleSeed). */
export const doubleWeight = (logs, exercise, progression = exercise?.progression) =>
  doubleSeed(logs, exercise, progression)?.weight ?? null;

/** Seed weight for a set_scheme block (progression on the block, else on the exercise). */
export const blockProgressionWeight = (logs, exercise, block) => {
  const p = block?.progression || exercise?.progression;
  return p?.type === 'single_step' ? singleStepWeight(logs, exercise, p) : null;
};

/** Seed weight for a scheme-less exercise. */
export const exerciseProgressionWeight = (logs, exercise) => {
  const p = exercise?.progression;
  if (p?.type === 'double') return doubleWeight(logs, exercise, p);
  if (p?.type === 'single_step') return singleStepWeight(logs, exercise, p);
  return null;
};
