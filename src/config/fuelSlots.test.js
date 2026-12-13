import { describe, it, expect } from 'vitest';
import {
  SLOTS, EVIDENCE_TIERS, RULES, DEFAULT_SCHEDULE, fromFuelTiming,
} from './fuelSlots.js';

describe('SLOTS', () => {
  it('has the eight slots in order, each with a clock time', () => {
    expect(SLOTS.map((s) => s.id)).toEqual([
      'pre_lift', 'intra_lift', 'post_lift', 'midday', 'afternoon', 'intra_run', 'dinner', 'pre_bed',
    ]);
    for (const s of SLOTS) expect(s.defaultTime).toMatch(/^\d{2}:\d{2}$/);
  });
});

describe('RULES', () => {
  const tiers = Object.values(EVIDENCE_TIERS);
  it('tiers are HARD, STRONG, SOFT', () => {
    expect(tiers.sort()).toEqual(['HARD', 'SOFT', 'STRONG']);
  });
  it('every rule has an id, a valid tier and a source or tunable mark', () => {
    expect(RULES.length).toBeGreaterThanOrEqual(6);
    for (const r of RULES) {
      expect(typeof r.id).toBe('string');
      expect(tiers).toContain(r.tier);
      expect(typeof r.text).toBe('string');
      const sourced = typeof r.source === 'string' && r.source.length > 0;
      const tunable = r.tunable && Object.keys(r.tunable).length > 0;
      expect(sourced || tunable).toBe(true);
    }
  });
  it('a creator-sourced rule is HARD only when Nolan made the call', () => {
    for (const r of RULES) {
      if (/creator|aestheticvillain|instagram|tiktok|youtube/i.test(r.source || '') && !/Nolan/.test(r.source)) {
        expect(r.tier).not.toBe('HARD');
      }
    }
  });
  it('covers the required rules with their tiers and constants', () => {
    const by = Object.fromEntries(RULES.map((r) => [r.id, r]));
    expect(by.macro_targets.tier).toBe('HARD');
    expect(by.post_session_starch.tier).toBe('STRONG');
    expect(by.post_session_starch.tunable.next_session_within_h).toBeGreaterThanOrEqual(12.5);
    expect(by.intra_session_glucose.tier).toBe('STRONG');
    expect(by.intra_session_glucose.tunable.run_min_minutes).toBe(60);
    expect(by.intra_session_glucose.tunable.fasted_always).toBe(true);
    expect(by.protein_spread.tier).toBe('SOFT');
    expect(by.protein_spread.tunable.leucine_g_min).toBe(2.5);
    expect(by.protein_spread.tunable.leucine_g_max).toBe(3);
    expect(by.casein_before_bed.tier).toBe('STRONG');
    expect(by.casein_before_bed.tunable.min_protein_g).toBe(40);
    expect(by.low_fat_peri_workout.tier).toBe('SOFT');
    expect(typeof by.low_fat_peri_workout.tunable.fat_cap_g_per_slot).toBe('number');
    expect(by.carb_cycling.tunable.rest_day_carbs_g).toEqual([50, 100]);
    expect(RULES.filter((r) => r.n >= 1).length).toBe(17);
  });
});

describe('fromFuelTiming', () => {
  it('defaults for null or empty input', () => {
    expect(fromFuelTiming(null)).toEqual({ ...DEFAULT_SCHEDULE, source: 'default' });
    expect(fromFuelTiming({})).toEqual({ ...DEFAULT_SCHEDULE, source: 'default' });
    expect(DEFAULT_SCHEDULE).toMatchObject({
      liftTime: '06:00', fasted: true, runTime: '17:30', runMinutes: 45, runHard: false,
    });
  });
  it('overrides from engine JSON', () => {
    const s = fromFuelTiming({
      lift_time: '07:15', run_time: '18:00', run_minutes: 75, run_hard: true,
      next_session_gap_h: 10, source: 'prescription',
    });
    expect(s).toMatchObject({
      liftTime: '07:15', runTime: '18:00', runMinutes: 75, runHard: true,
      nextSessionGapH: 10, source: 'prescription', fasted: true,
    });
  });
  it('ignores malformed fields', () => {
    const s = fromFuelTiming({ lift_time: 'soon', run_minutes: -3, run_hard: 'yes' });
    expect(s.liftTime).toBe('06:00');
    expect(s.runMinutes).toBe(45);
    expect(s.runHard).toBe(false);
  });
});
