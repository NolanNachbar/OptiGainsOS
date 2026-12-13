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
  // ─── Aesthetic Villain (@aestheticvillain) fuel rules, applied as given ────────
  // ids match src/data/avProtocol.json (engine_hook "fuel_rule"). Source = his post IDs.
  // Tier is a display field only: STRONG where he states the mechanism, SOFT otherwise.
  {
    id: 'carbs_not_cut_energy',
    tier: EVIDENCE_TIERS.STRONG,
    text: 'Never cut carbs: they are the best training fuel, and low carb raises cortisol and turns testosterone down.',
    source: 'aestheticvillain De-frr9CIWu, DU4CKECCN-A, DXNUR3qDTAd, DUeVdsECNsf',
    tunable: { min_carbs_g: 250 }, // tunable
  },
  {
    id: 'glucose_during_training',
    tier: EVIDENCE_TIERS.STRONG,
    text: 'No carbs before training, take them with you: protein before, glucose during, starch with protein after.',
    source: 'aestheticvillain DgduFOBCNaG, DgQz7K2CAJJ',
    tunable: { long_session_min: 45, fasted_hours: 8 }, // tunable
  },
  {
    id: 'carbs_around_training_last_meal_protein_fat',
    tier: EVIDENCE_TIERS.STRONG,
    text: 'Carbs during and around workouts; the rest of the day, especially the last meal, is protein and fat.',
    source: 'aestheticvillain DgNuqHwEfxF',
    tunable: { last_meal_carb_cap_g: 20 }, // tunable
  },
  {
    id: 'leucine_every_meal',
    tier: EVIDENCE_TIERS.STRONG,
    text: '2.5-3 g leucine every meal, about 30-40 g protein; four feedings of 35 g beat two of 70 g.',
    source: 'aestheticvillain DgQz7K2CAJJ, DTOYRhTjcDn, DQz7uEmjXND, DWZ6fNHCIOB',
    tunable: { feedings: 4, feeding_protein_g: 35, feeding_min_protein_g: 30 }, // tunable
  },
  {
    id: 'casein_before_bed',
    tier: EVIDENCE_TIERS.STRONG,
    text: '40 g casein before sleep raises overnight muscle protein synthesis.',
    source: 'aestheticvillain DKnP-YiNfeG',
    tunable: { casein_protein_g: 40 }, // tunable
  },
  {
    id: 'no_carbs_with_fat_randle',
    tier: EVIDENCE_TIERS.STRONG,
    text: 'Never eat high carbs and high fat in one meal (Randle cycle). Carbs morning and midday, fat later.',
    source: 'aestheticvillain DSa93iQCGkA, DSlOBDrDTQd, DTln6X-DRLL, DTWJD1UjajW, DVj6LwQiDhE, DVHmtOjCAND, DWzco7gDXJd',
    tunable: { big_carb_g: 40, big_fat_g: 20 }, // tunable
  },
  {
    id: 'protein_only_preworkout',
    tier: EVIDENCE_TIERS.STRONG,
    text: 'Pre-workout protein only: 20-40 g whey 30-60 min before, zero carbs, zero fat. Intra carbs after the first heavy sets.',
    source: 'aestheticvillain DTL5MyUCM8E, DTOYRhTjcDn',
    tunable: { whey_g_min: 20, whey_g_max: 40 }, // tunable
  },
  {
    id: 'worst_training_carbs',
    // SOFT (Nolan 2026-12-13): one creator claim, no study. Fructose is mostly liver-handled, but bananas are
    // mostly glucose/starch and raisins about half glucose, so fruit after the lift is allowed, just ranked
    // behind rice and potatoes via fruit_post_lift_penalty. Honey stays pre-bed only.
    tier: EVIDENCE_TIERS.SOFT,
    text: 'Prefer starch over fruit around training (fructose refills the liver first). Fruit after the lift is allowed but ranked behind rice and potatoes; no fruit or honey before or during the lift. Honey 5-15 g pre-bed only.',
    source: 'aestheticvillain DTL5MyUCM8E (slide 9)',
    tunable: { honey_pre_bed_g_max: 15, fruit_post_lift_penalty: 1.15 }, // tunable
  },
  {
    id: 'post_workout_fast_low_fat_carbs',
    tier: EVIDENCE_TIERS.STRONG,
    text: 'After a workout eat fast, low-residue, low-fat carbs: white rice, cream of rice, hot potatoes.',
    source: 'aestheticvillain DTWJD1UjajW, DWZ6fNHCIOB',
    tunable: { fat_cap_g_per_slot: 5, slots: ['post_lift'] }, // tunable
  },
  {
    id: 'no_fat_around_training',
    tier: EVIDENCE_TIERS.STRONG,
    text: 'Keep fat out of the training window for maximum glucose use and glycogen refill.',
    source: 'aestheticvillain DUeVdsECNsf',
    tunable: { fat_cap_g_per_slot: 5, slots: ['pre_lift', 'intra_lift', 'post_lift', 'intra_run'] }, // tunable
  },
  {
    id: 'carb_sources_rice_potatoes',
    tier: EVIDENCE_TIERS.SOFT,
    text: 'Carbs come from white rice and well-cooked potatoes, eaten with protein.',
    source: 'aestheticvillain DXNUR3qDTAd, DVhNwBSiD0c',
    tunable: { carb_foods: ['white rice', 'potatoes'] }, // tunable
  },
  {
    id: 'avoid_oats_legumes_raw_veg',
    tier: EVIDENCE_TIERS.SOFT,
    text: 'Avoid oats, legumes and raw vegetables; they ferment in a damaged gut.',
    source: 'aestheticvillain DXNUR3qDTAd, DV9jA7gCFc7, DVZb3Z6jaQD',
    tunable: { avoid: ['oats', 'legumes', 'raw vegetables'] }, // tunable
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
    // An engine row with run_time null is a lift-only day: keep the null (no run). The default
    // run time applies only when the row is missing or carries no run_time at all.
    runTime: j.run_time === null ? null : HHMM.test(j.run_time) ? j.run_time : DEFAULT_SCHEDULE.runTime,
    runMinutes: posNum(j.run_minutes) ? j.run_minutes : DEFAULT_SCHEDULE.runMinutes,
    runHard: typeof j.run_hard === 'boolean' ? j.run_hard : DEFAULT_SCHEDULE.runHard,
    nextSessionGapH: posNum(j.next_session_gap_h) ? j.next_session_gap_h : DEFAULT_SCHEDULE.nextSessionGapH,
    source: j.source === 'prescription' ? 'prescription' : 'default',
  };
}
