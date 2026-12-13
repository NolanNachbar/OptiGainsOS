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

// ─── Approved rule set (Nolan, 2026-12-13) ──────────────────────────────────
// 17 rules approved one by one from an 851-claim creator ledger, replacing 18
// overlapping rules. Vault rulebook: 10-Projects/OptiGains/Nutrition-Doctrine -
// Hormone-First Food Rules.md. Tier meaning:
//   HARD   = engine targets and Nolan's own calls (never bent)
//   STRONG = held in every generated plan (planRuleViolations checks these)
//   SOFT   = bends when targets can't fit otherwise (reported as "relaxed")
// `n` is the rulebook number. `aliases` keeps retired ids resolvable (avProtocol.json,
// stored plans) through ruleById().
export const RULES = [
  {
    id: 'macro_targets',
    n: 0,
    tier: EVIDENCE_TIERS.HARD,
    text: 'Hit the engine calorie, protein, carb and fat targets within a 3% buffer.',
    source: 'Engine targets (compute_athlete_state.py); 3% buffer is the existing optimizer tolerance',
    tunable: { buffer_pct: 3 }, // tunable
  },
  {
    id: 'lean_surplus',
    n: 1,
    tier: EVIDENCE_TIERS.HARD,
    text: 'Lean gain on a small surplus (+175 kcal). Cut or recomp first only above about 20% body fat.',
    source: "Nolan 2026-12-09 and 12-13; AV (Forbes, Longland 2016), Reece, Juno vs Ethier/Helms",
    tunable: { surplus_kcal: 175, cut_first_bf_pct: 20 }, // tunable
  },
  {
    id: 'aggressive_cuts',
    n: 2,
    tier: EVIDENCE_TIERS.HARD,
    text: "Cuts are aggressive and short: deficit capped at 4-6 weeks, eased if key lifts drop more than about 10% from peak, recovery-gated.",
    source: "Nolan's Cutting Philosophy (TNF); Nolan 2026-12-13",
    tunable: { target_deficit: 0.25, max_weeks: 6, strength_drop_pct: 10 }, // tunable
  },
  {
    id: 'protein_total_first',
    n: 3,
    tier: EVIDENCE_TIERS.STRONG,
    text: 'Daily protein total comes first: 1.0 g/lb, or 1.35 g/lb on a cut.',
    source: 'AV, Ethier, Nippard, TNF (all at or near 0.7 g/lb and up)',
    tunable: { g_per_lb: 1.0, cut_g_per_lb: 1.35 }, // tunable
  },
  {
    id: 'complete_protein_only',
    n: 4,
    tier: EVIDENCE_TIERS.STRONG,
    text: 'Only complete proteins count toward the target; collagen and gelatin are logged but not counted.',
    source: 'ara.hooshmand; aestheticvillain (leucine)',
    tunable: { excluded: ['collagen', 'gelatin'] }, // tunable
  },
  {
    id: 'protein_spread',
    n: 5,
    aliases: ['protein_per_feeding_leucine', 'leucine_every_meal'],
    tier: EVIDENCE_TIERS.SOFT,
    text: 'Spread protein over 3-4+ meals of 30-40 g (2.5-3 g leucine) when it fits; never at the cost of the total.',
    source: 'aestheticvillain DgQz7K2CAJJ, DTOYRhTjcDn, DQz7uEmjXND, DWZ6fNHCIOB; Nippard 3 vs 14 meals; Nolan 2026-12-12',
    tunable: { leucine_g_min: 2.5, leucine_g_max: 3, feedings: 4, feeding_protein_g: 35, feeding_min_protein_g: 30 }, // tunable
  },
  {
    id: 'casein_before_bed',
    n: 6,
    aliases: ['casein_pre_bed'],
    tier: EVIDENCE_TIERS.STRONG,
    text: 'About 40 g casein protein (Greek yogurt or milk) before bed.',
    source: 'aestheticvillain DKnP-YiNfeG (Maastricht pre-sleep review); ara.hooshmand',
    tunable: { min_protein_g: 40, casein_protein_g: 40 }, // tunable
  },
  {
    id: 'carbs_phase_based',
    n: 7,
    aliases: ['carbs_not_cut_energy'],
    tier: EVIDENCE_TIERS.HARD,
    text: 'Maintenance and bulk: never cut carbs, they fill the calories left after protein and the fat floor. Aggressive cut: carbs around training only.',
    source: "aestheticvillain De-frr9CIWu, DU4CKECCN-A, DXNUR3qDTAd, DUeVdsECNsf (Varvik meta-analysis); Reece, Ignacio, Joe McM, Trexler; Nolan's Cutting Philosophy",
    tunable: { min_carbs_g: 200, cut_training_carbs_kcal: [100, 300] }, // tunable
  },
  {
    id: 'carb_sources',
    n: 8,
    aliases: ['carb_sources_rice_potatoes', 'avoid_oats_legumes_raw_veg'],
    tier: EVIDENCE_TIERS.SOFT,
    text: 'Main carbs are potatoes and white rice; fruit, OJ, honey and milk are fine as secondary carbs; minimize oats, legumes, wheat and raw veg.',
    source: 'aestheticvillain DXNUR3qDTAd, DVhNwBSiD0c, DV9jA7gCFc7, DVZb3Z6jaQD; Scotty, Reece, Ignacio, Owen, Ara',
    tunable: {
      carb_foods: ['white rice', 'potatoes'],
      secondary: ['fruit', 'orange juice', 'honey', 'milk'],
      avoid: ['oats', 'legumes', 'wheat', 'raw vegetables'],
    }, // tunable
  },
  {
    id: 'carb_cycling',
    n: 9,
    tier: EVIDENCE_TIERS.HARD,
    text: 'Carb cycling, full swing: 200-300 g carbs on training days, 50-100 g on rest days. Carbs move between days; on a bulk only the weekly average holds the surplus.',
    source: 'aestheticvillain DTL5MyUCM8E slide 8; Ara, Juno; Nolan 2026-12-13',
    tunable: { training_day_carbs_g: [200, 300], rest_day_carbs_g: [50, 100] }, // tunable
  },
  {
    id: 'protein_only_preworkout',
    n: 10,
    tier: EVIDENCE_TIERS.HARD,
    text: 'Before the lift: protein only, 20-40 g whey 30-60 min before, no carbs or fat.',
    source: 'aestheticvillain DTL5MyUCM8E, DTOYRhTjcDn; ara.hooshmand; Nolan 2026-12-09',
    tunable: { whey_g_min: 20, whey_g_max: 40 }, // tunable
  },
  {
    id: 'intra_session_glucose',
    n: 11,
    aliases: ['intra_session_carbs_only_if_long_or_fasted', 'glucose_during_training'],
    tier: EVIDENCE_TIERS.STRONG,
    text: 'Glucose during a fasted lift (8+ h) always; a fed lift only if planned over 45 min; a run bottle if the planned run is over 60 min or hard.',
    source:
      'aestheticvillain DgduFOBCNaG, DgQz7K2CAJJ; King 2022 meta-analysis (PMID 35809162), Haff 1999 '
      + '(DOI 10.1519/00124278-199905000-00003). Fasted-always: Nolan 2026-12-13 (session length is not known ahead)',
    tunable: { fasted_hours: 8, fasted_always: true, lift_fed_min_minutes: 45, lift_fasted_min_minutes: 0, run_min_minutes: 60, run_hard_qualifies: true }, // tunable
  },
  {
    id: 'post_session_starch',
    n: 12,
    aliases: ['post_exercise_carbs', 'post_workout_fast_low_fat_carbs'],
    tier: EVIDENCE_TIERS.STRONG,
    text: 'After a lift or run, starch plus lean protein when the next session is within about 14 h.',
    source: 'aestheticvillain DTWJD1UjajW, DWZ6fNHCIOB; ara.hooshmand; Ivy 1988 (PMID 3132449); Voldstedlund 2024 (PMID 38662135)',
    tunable: { next_session_within_h: 14 }, // tunable
  },
  {
    id: 'low_fat_peri_workout',
    n: 13,
    aliases: ['no_fat_peri_workout', 'no_fat_around_training'],
    tier: EVIDENCE_TIERS.SOFT,
    text: 'At most about 5 g fat in the pre-lift, intra and post-lift meals.',
    source: 'aestheticvillain DUeVdsECNsf; ara.hooshmand. Gastric-emptying reasoning only, no outcome trials',
    tunable: { fat_cap_g_per_slot: 5, slots: ['pre_lift', 'intra_lift', 'post_lift', 'intra_run'] }, // tunable
  },
  {
    id: 'starch_over_fruit_training',
    n: 14,
    aliases: ['worst_training_carbs'],
    tier: EVIDENCE_TIERS.SOFT,
    text: 'Starch beats fruit after the lift (fruit allowed, ranked behind rice and potatoes); no fruit or honey before or during. Honey 5-15 g pre-bed only.',
    source: 'aestheticvillain DTL5MyUCM8E (slide 9); Nolan 2026-12-13',
    tunable: { honey_pre_bed_g_max: 15, fruit_post_lift_penalty: 1.15 }, // tunable
  },
  {
    id: 'no_carbs_with_fat_randle',
    n: 15,
    tier: EVIDENCE_TIERS.STRONG,
    text: 'No meal with big carbs (40 g+) and big fat (20 g+) together.',
    source: 'aestheticvillain DSa93iQCGkA, DSlOBDrDTQd, DTln6X-DRLL, DTWJD1UjajW, DVj6LwQiDhE, DVHmtOjCAND, DWzco7gDXJd (Randle 1963); ara.hooshmand. Kept strict by Nolan 2026-12-13',
    tunable: { big_carb_g: 40, big_fat_g: 20 }, // tunable
  },
  {
    id: 'last_meal_protein_fat',
    n: 16,
    aliases: ['carbs_around_training_last_meal_protein_fat'],
    tier: EVIDENCE_TIERS.SOFT,
    text: 'Last meal is protein and fat by default; the post-run starch dinner, 5-15 g honey and 2 kiwis are allowed.',
    source: 'aestheticvillain DgNuqHwEfxF; ara.hooshmand (kiwis)',
    tunable: { last_meal_carb_cap_g: 20 }, // tunable
  },
  {
    id: 'fat_floor_quality',
    n: 17,
    tier: EVIDENCE_TIERS.STRONG,
    text: 'Fat at least 0.33 g/lb (50 g minimum) from beef, eggs, dairy and butter; no seed oils, keep PUFA low.',
    source: 'TNF (floor); aestheticvillain, Reece, Scotty, Ignacio (sources)',
    tunable: { g_per_lb: 0.33, min_g: 50, avoid: ['seed oils'] }, // tunable
  },
];

const RULE_INDEX = Object.fromEntries(
  RULES.flatMap((r) => [[r.id, r], ...(r.aliases || []).map((a) => [a, r])]),
);

/** Look up a rule by its id or a retired alias. */
export function ruleById(id) {
  return RULE_INDEX[id];
}

/** Id -> rule, aliases included. */
export const RULE_BY_ID = RULE_INDEX;

/** Daily-brief reminders (not optimizer rules). cutOnly ones show only during a cut. */
export const BRIEF_REMINDERS = [
  { id: 'walk_after_meals', text: 'Walk 10-15 min after meals.', source: 'aestheticvillain, ara.hooshmand' },
  { id: 'last_meal_before_bed', text: 'Last big meal 2-3 h before bed.', source: 'aestheticvillain' },
  { id: 'caffeine_cutoff', text: 'Caffeine cutoff 10-12 h before bed.', source: 'aestheticvillain' },
  { id: 'eat_in_morning', text: 'Eat in the morning.', source: 'reecebrah' },
  { id: 'electrolytes', cutOnly: true, text: 'Electrolytes: sodium, potassium, magnesium.', source: "Nolan's Cutting Philosophy" },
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
