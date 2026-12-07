/**
 * Shared fuel-timing contract: slots, evidence tiers, rules and the schedule
 * shape the engine writes at athlete_state.nutrition.fuel_timing.
 * Every constant is sourced or marked `// tunable`.
 */

/** Day slots in order. defaultTime assumes lift 06:00, run 17:30. */
export const SLOTS = [
  { id: 'pre_lift', label: 'Pre-lift', defaultTime: '05:45' }, // tunable
  { id: 'intra_lift', label: 'Intra-lift', defaultTime: '06:30' }, // tunable
  { id: 'post_lift', label: 'Post-lift', defaultTime: '07:30' }, // tunable
  { id: 'midday', label: 'Midday', defaultTime: '12:00' }, // tunable
  { id: 'afternoon', label: 'Afternoon', defaultTime: '15:30' }, // tunable
  { id: 'intra_run', label: 'Intra-run', defaultTime: '17:50' }, // tunable
  { id: 'dinner', label: 'Dinner', defaultTime: '19:00' }, // tunable
  { id: 'pre_bed', label: 'Pre-bed', defaultTime: '21:30' }, // tunable
];

export const EVIDENCE_TIERS = Object.freeze({ HARD: 'HARD', STRONG: 'STRONG', SOFT: 'SOFT' });

export const RULES = [
  {
    id: 'macro_targets',
    tier: EVIDENCE_TIERS.HARD,
    text: 'Hit the engine calorie, protein, carb and fat targets within a 3% buffer.',
    source: 'Engine targets (compute_athlete_state.py); 3% buffer is the existing optimizer tolerance',
    tunable: { buffer_pct: 3 }, // tunable
  },
  {
    id: 'post_exercise_carbs',
    tier: EVIDENCE_TIERS.STRONG,
    text: 'Put carbs right after training when the next session is within about 14 h.',
    source: 'Ivy 1988 (PMID 3132449); Voldstedlund 2024 (PMID 38662135)',
    // The cited evidence (Ivy 1988; Voldstedlund 2024) concerns short recovery windows, so between
    // about 8 and 14 h the STRONG tier is a judgment tuned to Nolan's daily double sessions 12.5 h
    // apart, and the threshold is deliberately a single tunable.
    tunable: { next_session_within_h: 14 }, // tunable
  },
  {
    id: 'intra_session_carbs_only_if_long_or_fasted',
    tier: EVIDENCE_TIERS.STRONG,
    text: 'Intra-session carbs only when the session is long, hard or fasted.',
    // STRONG for fasted lifting over 45 min (King 2022, Haff 1999). The running
    // threshold is general sports-nutrition practice, not a specific trial: tunable.
    source:
      'Lifting: King 2022 meta-analysis (PMID 35809162), Haff 1999 (DOI 10.1519/00124278-199905000-00003). '
      + 'Running threshold: general sports nutrition guidance, tunable, not trial-derived',
    tunable: { lift_fasted_min_minutes: 45, run_min_minutes: 60, run_hard_qualifies: true }, // tunable
  },
  {
    id: 'protein_per_feeding_leucine',
    tier: EVIDENCE_TIERS.SOFT,
    // Evidence that many small feedings beat the same total daily protein is weak;
    // total daily protein dominates. This only shapes the spread.
    text: 'Spread protein so each feeding reaches about 2.5 to 3 g leucine.',
    source: 'Moore 2009 AJCN (PMID 19056590); Wolfson 2016 Science (PMID 26449471); Areta 2013 J Physiol (PMID 23459753)',
    tunable: { leucine_g_min: 2.5, leucine_g_max: 3 }, // tunable
  },
  {
    id: 'casein_pre_bed',
    tier: EVIDENCE_TIERS.SOFT,
    text: 'Slow protein (casein) before bed.',
    source: 'Pre-sleep casein literature, small effect on total gains; tunable',
    tunable: { min_protein_g: 30 }, // tunable
  },
  {
    id: 'no_fat_peri_workout',
    tier: EVIDENCE_TIERS.SOFT,
    // Weakest evidence of the set: fat slows gastric emptying, outcome data are thin.
    text: 'Keep fat low right around training.',
    source: 'Weakest evidence: gastric-emptying rationale only, no outcome trials; tunable',
    tunable: { fat_cap_g_per_slot: 5, slots: ['pre_lift', 'intra_lift', 'post_lift', 'intra_run'] }, // tunable
  },
];

/** Defaults from goal Decisions (2026-12-04). Next lift 06:00 after a 17:30 run = 12.5 h. */
export const DEFAULT_SCHEDULE = Object.freeze({
  liftTime: '06:00', // tunable
  fasted: true, // tunable
  runTime: '17:30', // tunable
  runMinutes: 45, // tunable
  runHard: false, // tunable
  nextSessionGapH: 12.5, // tunable
});

/**
 * @typedef {Object} FuelTiming  athlete_state.nutrition.fuel_timing
 * @property {string|null} lift_time  'HH:MM' local
 * @property {string|null} run_time   'HH:MM' local
 * @property {number|null} run_minutes
 * @property {boolean} run_hard
 * @property {number|null} next_session_gap_h
 * @property {'prescription'|'default'} source
 */

/**
 * @typedef {Object} FuelFeedback  athlete_state.nutrition.fuel_feedback
 * @property {'insufficient_data'|'ok'} status
 * @property {number} n_with     days with intra-session carbs
 * @property {number} n_without  days without
 * @property {Object<string, number|null>} deltas  metric deltas (with minus without)
 * @property {'association, not causal'} note
 */

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const posNum = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

/**
 * Map engine FuelTiming JSON to a schedule, falling back to DEFAULT_SCHEDULE per field.
 * @param {FuelTiming|null|undefined} json
 */
export function fromFuelTiming(json) {
  const j = json && typeof json === 'object' ? json : {};
  return {
    liftTime: HHMM.test(j.lift_time) ? j.lift_time : DEFAULT_SCHEDULE.liftTime,
    fasted: typeof j.fasted === 'boolean' ? j.fasted : DEFAULT_SCHEDULE.fasted,
    runTime: HHMM.test(j.run_time) ? j.run_time : DEFAULT_SCHEDULE.runTime,
    runMinutes: posNum(j.run_minutes) ? j.run_minutes : DEFAULT_SCHEDULE.runMinutes,
    runHard: typeof j.run_hard === 'boolean' ? j.run_hard : DEFAULT_SCHEDULE.runHard,
    nextSessionGapH: posNum(j.next_session_gap_h) ? j.next_session_gap_h : DEFAULT_SCHEDULE.nextSessionGapH,
    source: j.source === 'prescription' ? 'prescription' : 'default',
  };
}
