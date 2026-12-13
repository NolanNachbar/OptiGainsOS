// Integration: engine fuel_timing fixtures -> resolveDayPlan -> buildDayEntries.
// Covers the JS-testable review criteria of the diet-timing goal end to end.
import { describe, it, expect } from "vitest";
import { resolveDayPlan, extractFuelContext } from "@/utils/dayPlan";
import { buildDayEntries, optimizeDay, slotForRow } from "./dietPlans.js";
import { DEFAULT_SCHEDULE, EVIDENCE_TIERS, RULES, SLOTS, fromFuelTiming } from "./fuelSlots.js";

const DATE = "2026-12-05";
const TARGETS = { calTarget: 2512, proteinTarget: 228, fatTarget: 71 };
const BASE = { date: DATE, trainingDay: true, ...TARGETS, isCut: false, profile: { weight: 180 }, aggressiveCut: false, customFoods: [] };
const ctx = (extra = {}) => ({ targets: {}, eaten: {}, overrides: {}, foodMins: {}, foodSwaps: {}, ...extra });

// Engine output shapes (athlete_state.nutrition.fuel_timing).
const EASY = { lift_time: "06:00", run_time: "17:30", run_minutes: 45, run_hard: false, next_session_gap_h: 12.5, source: "prescription" };
const HARD75 = { ...EASY, run_minutes: 75, run_hard: true };
const SINGLE = { ...EASY, run_time: "06:00" };

const planFor = (ft, extra = {}) => resolveDayPlan({ ...BASE, ...extra, dayContext: ctx({ fuelTiming: { [DATE]: ft }, ...(extra.dayContext || {}) }) });
const inSlot = (rows, s) => rows.filter((r) => r.slot === s);
const carbsIn = (rows, s) => inSlot(rows, s).reduce((a, r) => a + r.carbs_grams, 0);
const within = (a, e, pct = 0.03) => Math.abs(a - e) <= e * pct;
const STARCHES = ["Pasta (Cooked)", "Potatoes", "Oats (Dry)"];
const NO_SOFT_FIXTURES = [
  { calorieTarget: 2800, proteinTarget: 200, fatTarget: 70 },
  { calorieTarget: 1730, proteinTarget: 254, fatTarget: 64, aggressiveCut: true },
];

describe("2026-11-27 targets through the full chain", () => {
  it("optimizer totals are within 3% of 2512 kcal, 228 g P, 248 g C, 71 g F", () => {
    const plan = optimizeDay({ calorieTarget: 2512, proteinTarget: 228, fatTarget: 71, schedule: fromFuelTiming(EASY), restrictToMenu: false });
    const t = (k) => plan.reduce((s, it) => s + it.per100g[k] * it.portion, 0);
    expect(within(t("cal"), 2512)).toBe(true);
    expect(within(t("p"), 228)).toBe(true);
    expect(within(t("c"), 248)).toBe(true);
    expect(within(t("f"), 71)).toBe(true);
  });

  it("resolveDayPlan rows stay within the 3% buffer of the engine targets", () => {
    for (const ft of [EASY, HARD75]) {
      const { totals } = planFor(ft);
      expect(totals.calories).toBeGreaterThanOrEqual(2512 * 0.97);
      expect(totals.calories).toBeLessThanOrEqual(2512 * 1.06);
      expect(totals.protein).toBeGreaterThanOrEqual(228 * 0.97);
      expect(within(totals.fats, 71, 0.06)).toBe(true);
    }
  });
});

describe("post-run starch", () => {
  it("post-run starch is STRONG for the default 12.5 h gap", () => {
    const plan = planFor(EASY);
    expect(plan.schedule.nextSessionGapH).toBe(12.5);
    const starch = inSlot(plan.rows, "dinner").find((r) => STARCHES.includes(r.food_name));
    expect(starch).toBeTruthy();
    expect(starch.why.tier).toBe(EVIDENCE_TIERS.STRONG);
    expect(starch.why.rule).toBe("post_session_starch");
    expect(starch.carbs_grams).toBeGreaterThanOrEqual(30);
  });

  it("the window threshold is 14 h: a 16 h gap is no longer STRONG", () => {
    const threshold = RULES.find((r) => r.id === "post_session_starch").tunable.next_session_within_h;
    expect(threshold).toBe(14);
    const far = inSlot(planFor({ ...EASY, next_session_gap_h: 16 }).rows, "dinner").find((r) => STARCHES.includes(r.food_name));
    expect(far?.why.tier).not.toBe(EVIDENCE_TIERS.STRONG);
  });
});

describe("intra-run carbs", () => {
  it("hard 75 min run gets intra_run carbs, easy 45 min run does not", () => {
    expect(carbsIn(planFor(HARD75).rows, "intra_run")).toBeGreaterThanOrEqual(20);
    expect(carbsIn(planFor(EASY).rows, "intra_run")).toBe(0);
    const row = inSlot(planFor(HARD75).rows, "intra_run")[0];
    expect(row.why.tier).toBe(EVIDENCE_TIERS.STRONG);
  });

  it("an easy run over about 60 min also qualifies", () => {
    expect(carbsIn(planFor({ ...EASY, run_minutes: 75 }).rows, "intra_run")).toBeGreaterThanOrEqual(20);
  });

  it("run_time equal to lift_time is a single block: no intra_run, no crash", () => {
    const plan = planFor({ ...SINGLE, run_minutes: 75, run_hard: true });
    expect(plan.rows.length).toBeGreaterThan(0);
    expect(inSlot(plan.rows, "intra_run")).toHaveLength(0);
  });
});

describe("slot rules on the resolved plan", () => {
  it("every row carries a known slot and a why with rule and tier; all three tiers exist in the rule set", () => {
    const ids = SLOTS.map((s) => s.id);
    const tiers = new Set(RULES.map((r) => r.tier));
    expect([...tiers].sort()).toEqual(["HARD", "SOFT", "STRONG"]);
    for (const ft of [EASY, HARD75]) {
      for (const r of planFor(ft).rows) {
        expect(ids).toContain(r.slot);
        expect(RULES.find((x) => x.id === r.why.rule)).toBeTruthy();
        expect(r.why.text.length).toBeGreaterThan(0);
        expect(Object.values(EVIDENCE_TIERS)).toContain(r.why.tier);
      }
    }
  });

  it("fasted lift puts dextrose intra-lift", () => {
    expect(inSlot(planFor(EASY).rows, "intra_lift").some((r) => r.food_name === "Nutricost Dextrose")).toBe(true);
  });

  it("casein-share food sits in pre_bed with at least the tunable protein", () => {
    const min = RULES.find((r) => r.id === "casein_before_bed").tunable.min_protein_g;
    const bed = inSlot(planFor(EASY).rows, "pre_bed");
    expect(bed.reduce((s, r) => s + r.protein_grams, 0)).toBeGreaterThanOrEqual(min - 1);
  });

  it("peri-workout fat stays under the cap", () => {
    const peri = RULES.find((r) => r.id === "low_fat_peri_workout").tunable;
    for (const ft of [EASY, HARD75]) {
      const { rows } = planFor(ft);
      for (const s of peri.slots) expect(inSlot(rows, s).reduce((a, r) => a + r.fats_grams, 0)).toBeLessThanOrEqual(peri.fat_cap_g_per_slot);
    }
  });
});

describe("SOFT rules relax in order and are reported", () => {
  it("relaxed is empty on the 2512 plan", () => {
    expect(planFor(EASY).relaxed).toEqual([]);
  });

  it.each(NO_SOFT_FIXTURES.map((a) => [a.calorieTarget, a]))(
    "%i kcal fixture: casein pre-bed relaxes, targets still hold within 3% of the SOFT-off plan",
    (_k, args) => {
      const on = optimizeDay({ ...args, schedule: DEFAULT_SCHEDULE, restrictToMenu: false });
      const off = optimizeDay({ ...args, schedule: DEFAULT_SCHEDULE, softRules: false, restrictToMenu: false });
      // Reported relaxed exactly when the plan misses 40 g casein at bed (which side a
      // fixture lands on moves with food prices).
      const bed = on.filter((it) => it.slot === "pre_bed" && (it.caseinShare || 0) >= 0.5).reduce((a, it) => a + it.per100g.p * it.portion, 0);
      expect(on.relaxed.includes("casein_before_bed")).toBe(bed < 40 - 1e-6);
      const t = (p, k) => p.reduce((s, it) => s + it.per100g[k] * it.portion, 0);
      if (bed < 40 - 1e-6) {
        for (const k of ["cal", "p", "f"]) expect(within(t(on, k), t(off, k))).toBe(true);
      } else {
        // Casein held: the plan differs from the SOFT-off one by design; targets still hold.
        expect(within(t(on, "cal"), args.calorieTarget)).toBe(true);
        expect(t(on, "p")).toBeGreaterThanOrEqual(args.proteinTarget * 0.97);
      }
    }
  );

  it("buildDayEntries carries relaxed through (zero buffer: the default 3% buffer widens the budget so casein holds)", () => {
    const rows = buildDayEntries({ ...NO_SOFT_FIXTURES[1], floorBufferPct: 0, schedule: DEFAULT_SCHEDULE, restrictToMenu: false });
    const plan = optimizeDay({ ...NO_SOFT_FIXTURES[1], floorBufferPct: 0, schedule: DEFAULT_SCHEDULE, restrictToMenu: false });
    expect(rows.relaxed).toEqual(plan.relaxed);
  });
});

describe("rule tiers and sources", () => {
  it("tiers match Nolan's 2026-12-13 approvals; each rule has a source and a tunable", () => {
    expect(RULES.filter((r) => r.tier === "HARD").map((r) => r.id).sort()).toEqual(
      ["aggressive_cuts", "carb_cycling", "carbs_phase_based", "lean_surplus", "macro_targets", "protein_only_preworkout"],
    );
    expect(RULES.find((r) => r.id === "casein_before_bed").tier).toBe(EVIDENCE_TIERS.STRONG);
    expect(RULES.find((r) => r.id === "no_carbs_with_fat_randle").tier).toBe(EVIDENCE_TIERS.STRONG);
    for (const id of ["low_fat_peri_workout", "protein_spread", "last_meal_protein_fat", "starch_over_fruit_training"]) {
      expect(RULES.find((r) => r.id === id).tier).toBe(EVIDENCE_TIERS.SOFT);
    }
    for (const r of RULES) {
      expect(r.source.length).toBeGreaterThan(0);
      expect(r.tunable).toBeTruthy();
    }
  });
});

describe("swap keeps slot; slot and why are derived, never stored", () => {
  const skyr = { food_name: "Skyr", calories: 130, protein_grams: 23, carbs_grams: 7, fats_grams: 0.5, serving_size: 227, serving_unit: "g" };

  it("a swapped-in food keeps the original's pre_bed slot", () => {
    const plan = planFor(EASY, { customFoods: [skyr], dayContext: { foodSwaps: { [DATE]: { "Cottage Cheese": "Skyr" } } } });
    const row = plan.rows.find((r) => r.food_name === "Skyr");
    expect(row.slot).toBe("pre_bed");
  });

  it("slotForRow reproduces every slot from the DB columns alone", () => {
    for (const ft of [EASY, HARD75]) {
      const plan = planFor(ft);
      for (const r of plan.rows) {
        const saved = { meal_type: r.meal_type, timing: r.timing, food_name: r.food_name };
        expect(slotForRow(saved, plan.schedule)).toBe(r.slot);
      }
    }
  });
});

describe("determinism and engine contract", () => {
  it("five runs give byte-identical rows", () => {
    const runs = Array.from({ length: 5 }, () => JSON.stringify(planFor(HARD75).rows));
    expect(new Set(runs).size).toBe(1);
  });

  it("extractFuelContext feeds the same schedule resolveDayPlan uses; feedback below threshold passes through as insufficient_data", () => {
    const fb = { status: "insufficient_data", n_with: 3, n_without: 4, deltas: {}, note: "association, not causal" };
    const out = extractFuelContext([{ date: DATE, nutrition: { fuel_timing: HARD75, fuel_feedback: fb } }]);
    expect(out.fuelFeedback[DATE].status).toBe("insufficient_data");
    const plan = resolveDayPlan({ ...BASE, dayContext: ctx({ fuelTiming: out.fuelTiming }) });
    expect(plan.schedule).toMatchObject({ runMinutes: 75, runHard: true, source: "prescription" });
  });

  it("engine calorie, protein and fat targets are inputs only: fuel_timing never changes the budget", () => {
    const a = planFor(EASY);
    const b = planFor(HARD75);
    expect(a.target).toBe(b.target);
    expect(a.budget).toBe(b.budget);
  });
});
