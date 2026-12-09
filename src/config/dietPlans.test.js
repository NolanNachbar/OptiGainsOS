import { describe, it, expect } from "vitest";
import { buildDayEntries, optimizeDay, slotForRow } from "./dietPlans.js";
import { DEFAULT_SCHEDULE, RULES, SLOTS } from "./fuelSlots.js";

const sum = (rows, k) => Math.round(rows.reduce((s, e) => s + e[k], 0) * 10) / 10;
const totalsOf = (rows) => ({
  calories: sum(rows, "calories"),
  protein_grams: sum(rows, "protein_grams"),
  carbs_grams: sum(rows, "carbs_grams"),
  fats_grams: sum(rows, "fats_grams"),
});

// Snapshot of buildDayEntries output BEFORE the slot model (2026-12-04, catalog
// incl. honey/raisins/oranges). Calling without a schedule must keep these.
const LEGACY = [
  {
    args: { calorieTarget: 2439, proteinTarget: 221, fatTarget: 71 },
    rows: [["Gold Standard 100% Whey (Milk Chocolate)", 31, "breakfast", "post"], ["Nutricost Dextrose", 30, "breakfast", "post"], ["Oats (Dry)", 78, "breakfast", "post"], ["Eggs", 150, "breakfast", "post"], ["Peanut Butter", 40, "breakfast", "anytime"], ["Chicken Breast", 148, "lunch", "anytime"], ["Pork Loin", 300, "dinner", "anytime"], ["Pasta (Cooked)", 450, "lunch", "post"]],
    totals: {"calories": 2514, "protein_grams": 232.8, "carbs_grams": 223.3, "fats_grams": 76.2},
  },
  {
    args: { calorieTarget: 2800, proteinTarget: 200, fatTarget: 70 },
    rows: [["Gold Standard 100% Whey (Milk Chocolate)", 31, "breakfast", "post"], ["Nutricost Dextrose", 30, "breakfast", "post"], ["Bananas", 140, "breakfast", "pre"], ["Oats (Dry)", 120, "breakfast", "post"], ["Eggs", 150, "breakfast", "post"], ["Peanut Butter", 40, "breakfast", "anytime"], ["Chicken Breast", 100, "lunch", "anytime"], ["Pork Loin", 300, "dinner", "anytime"], ["Pasta (Cooked)", 450, "lunch", "post"], ["Potatoes", 408, "dinner", "anytime"]],
    totals: {"calories": 3020, "protein_grams": 230.5, "carbs_grams": 352.9, "fats_grams": 76.9},
  },
  {
    args: { calorieTarget: 2200, proteinTarget: 190, fatTarget: 60, trainingDay: false },
    rows: [["Gold Standard 100% Whey (Milk Chocolate)", 31, "breakfast", "post"], ["Bananas", 140, "breakfast", "pre"], ["Oats (Dry)", 60, "breakfast", "post"], ["Eggs", 150, "breakfast", "post"], ["Peanut Butter", 40, "breakfast", "anytime"], ["Chicken Breast", 100, "lunch", "anytime"], ["Pork Loin", 300, "dinner", "anytime"], ["Pasta (Cooked)", 225, "lunch", "post"], ["Potatoes", 286, "dinner", "anytime"]],
    totals: {"calories": 2266, "protein_grams": 209.3, "carbs_grams": 197.4, "fats_grams": 71.5},
  },
];

describe("backwards compatibility (no schedule)", () => {
  it.each(LEGACY.map((f, i) => [i, f]))("fixture %i keeps today's foods, grams and totals", (_i, f) => {
    const rows = buildDayEntries({ ...f.args, restrictToMenu: false });
    expect(rows.map((e) => [e.food_name, e.serving_size, e.meal_type, e.timing])).toEqual(f.rows);
    expect(totalsOf(rows)).toEqual(f.totals);
  });
});

// ─── Slot model ────────────────────────────────────────────────────────────────
const SLOT_IDS = SLOTS.map((s) => s.id);
const RULE_IDS = RULES.map((r) => r.id);
const RULE_TIER = Object.fromEntries(RULES.map((r) => [r.id, r.tier]));
const PERI = RULES.find((r) => r.id === "no_fat_peri_workout").tunable;
const CASEIN_MIN_P = RULES.find((r) => r.id === "casein_pre_bed").tunable.min_protein_g;
const within = (actual, expected, pct = 0.03) => Math.abs(actual - expected) <= expected * pct;
const sched = (over = {}) => ({ ...DEFAULT_SCHEDULE, ...over });
const inSlot = (rows, slot) => rows.filter((r) => r.slot === slot);
const CASEIN_FOODS = ["Cottage Cheese", "Greek Yogurt", "2% Milk"];
const STARCHES = ["Pasta (Cooked)", "Potatoes", "Oats (Dry)"];

// 2026-11-27 plan as eaten: 2512 kcal, 228 g P, ~248 g C, 71 g F.
const NOV27 = { calorieTarget: 2512, proteinTarget: 228, fatTarget: 71 };
const planTotals = (plan) => {
  const t = (k) => plan.reduce((s, it) => s + it.per100g[k] * it.portion, 0);
  return { cal: t("cal"), p: t("p"), c: t("c"), f: t("f") };
};

describe("2026-11-27 reproduction", () => {
  it("optimizer lands within 3% of kcal, protein, carbs and fat", () => {
    const t = planTotals(optimizeDay({ ...NOV27, schedule: DEFAULT_SCHEDULE, restrictToMenu: false }));
    expect(within(t.cal, 2512)).toBe(true);
    expect(within(t.p, 228)).toBe(true);
    expect(within(t.c, 248)).toBe(true);
    expect(within(t.f, 71)).toBe(true);
  });
  // On Nolan's real menu the AV planner meets the protein anchor and fat floor exactly and
  // carbs are the remainder (TNF: total protein dominates). Rice carries a few more kcal than
  // its Atwater macros, so this 2512 kcal day lands ~227 g carbs: was "within 5% of 248",
  // now within 10% of 248 and within 6% of the energy left after protein and fat.
  it("on his menu: kcal, protein and fat within 3%, carbs are the remainder", () => {
    const t = planTotals(optimizeDay({ ...NOV27, schedule: DEFAULT_SCHEDULE }));
    expect(within(t.cal, 2512)).toBe(true);
    expect(within(t.p, 228)).toBe(true);
    expect(within(t.c, 248, 0.1)).toBe(true);
    expect(within(t.c, (t.cal - 4 * t.p - 9 * t.f) / 4, 0.06)).toBe(true);
    expect(within(t.f, 71)).toBe(true);
  });
});

describe("slot rules", () => {
  const day = (over = {}, args = NOV27) =>
    buildDayEntries({ ...args, floorBufferPct: 0, schedule: sched(over) });

  it("every row has a valid slot and why tied to a rule and tier", () => {
    for (const rows of [day(), day({ runHard: true }), buildDayEntries(LEGACY[0].args)]) {
      for (const r of rows) {
        expect(SLOT_IDS).toContain(r.slot);
        expect(RULE_IDS).toContain(r.why.rule);
        expect(r.why.tier).toBe(RULE_TIER[r.why.rule]);
        expect(typeof r.why.text).toBe("string");
        expect(r.why.text.length).toBeGreaterThan(0);
      }
    }
  });

  it("post-run carbs (starch plus protein at dinner) when next session is within 12 h", () => {
    const dinner = inSlot(day({ nextSessionGapH: 12 }), "dinner");
    expect(dinner.some((r) => STARCHES.includes(r.food_name) && r.carbs_grams >= 30)).toBe(true);
    expect(dinner.reduce((s, r) => s + r.protein_grams, 0)).toBeGreaterThanOrEqual(20);
  });

  it("post-run gap rule fires for the 12.5 h default schedule", () => {
    const dinner = inSlot(day(), "dinner");
    const starch = dinner.find((r) => STARCHES.includes(r.food_name));
    expect(starch).toBeTruthy();
    expect(starch.why.tier).toBe("STRONG");
    const far = inSlot(day({ nextSessionGapH: 16 }), "dinner").find((r) => STARCHES.includes(r.food_name));
    expect(far?.why.tier).not.toBe("STRONG");
  });

  it("no intra-run carbs for an easy 45 min run", () => {
    const rows = day({ runMinutes: 45, runHard: false });
    expect(inSlot(rows, "intra_run").reduce((s, r) => s + r.carbs_grams, 0)).toBe(0);
  });

  it.each([[{ runHard: true }], [{ runMinutes: 75 }]])("intra-run carbs for %o", (over) => {
    const carbs = inSlot(day(over), "intra_run").reduce((s, r) => s + r.carbs_grams, 0);
    expect(carbs).toBeGreaterThanOrEqual(20);
  });

  it("fasted lift puts the dextrose intra-lift", () => {
    const rows = day({ fasted: true });
    expect(inSlot(rows, "intra_lift").some((r) => r.food_name === "Nutricost Dextrose")).toBe(true);
  });

  it("pre_bed has a casein-share food with enough protein", () => {
    const bed = inSlot(day(), "pre_bed").filter((r) => CASEIN_FOODS.includes(r.food_name));
    expect(bed.length).toBeGreaterThan(0);
    expect(bed.reduce((s, r) => s + r.protein_grams, 0)).toBeGreaterThanOrEqual(CASEIN_MIN_P - 1);
  });

  it("peri-workout slot fat stays under the cap", () => {
    for (const rows of [day(), day({ runHard: true }), day({ fasted: false })]) {
      for (const s of PERI.slots) {
        expect(inSlot(rows, s).reduce((a, r) => a + r.fats_grams, 0)).toBeLessThanOrEqual(PERI.fat_cap_g_per_slot);
      }
    }
  });

  it("protein spread: each protein feeding gets close to the leucine floor, feedings capped", () => {
    const rows = day();
    const feedings = SLOT_IDS.filter((s) => inSlot(rows, s).reduce((a, r) => a + r.protein_grams, 0) >= 15);
    expect(feedings.length).toBeGreaterThanOrEqual(3);
    expect(feedings.length).toBeLessThanOrEqual(6);
  });

  it("splitting a food across slots never changes the day totals much", () => {
    const rows = day();
    const t = totalsOf(rows);
    expect(within(t.calories, 2512)).toBe(true);
    expect(within(t.protein_grams, 228)).toBe(true);
  });

  it("is deterministic across 5 runs", () => {
    const runs = Array.from({ length: 5 }, () => JSON.stringify(day({ runHard: true })));
    expect(new Set(runs).size).toBe(1);
  });

  it("keeps timing values pre/post/anytime and meal_type in the DB set", () => {
    for (const r of day({ runHard: true })) {
      expect(["pre", "post", "anytime"]).toContain(r.timing);
      expect(["breakfast", "lunch", "dinner", "snack"]).toContain(r.meal_type);
    }
  });
});

describe("slotForRow", () => {
  it("reproduces the slot of every generated row from meal_type, timing and food", () => {
    for (const over of [{}, { runHard: true }, { fasted: false }, { nextSessionGapH: 12 }]) {
      const s = sched(over);
      for (const r of buildDayEntries({ ...NOV27, schedule: s })) {
        const saved = { meal_type: r.meal_type, timing: r.timing, food_name: r.food_name };
        expect(slotForRow(saved, s)).toBe(r.slot);
      }
    }
  });

  it("maps legacy rows deterministically with the default schedule", () => {
    // AV Randle split: on a run day chicken is the lean protein beside the post-run potatoes
    // (was midday); on a no-run day it is the midday starch meal and beef/eggs go to dinner.
    expect(slotForRow({ meal_type: "lunch", timing: "anytime", food_name: "Chicken Breast" })).toBe("dinner");
    expect(slotForRow({ food_name: "Chicken Breast" }, sched({ runTime: null }))).toBe("midday");
    expect(slotForRow({ food_name: "Beef 85/15" }, sched({ runTime: null }))).toBe("dinner");
    expect(slotForRow({ food_name: "Gold Standard 100% Whey (Milk Chocolate)" })).toBe("pre_lift");
    expect(slotForRow({ food_name: "Dextrose (Run Bottle)" }, sched({ runHard: false, runMinutes: 30 }))).toBe("afternoon");
    expect(slotForRow({ meal_type: "dinner", timing: "anytime", food_name: "Pork Loin" })).toBe("dinner");
    expect(slotForRow({ meal_type: "snack", timing: "anytime", food_name: "Greek Yogurt" })).toBe("pre_bed");
    expect(slotForRow({ meal_type: "breakfast", timing: "post", food_name: "Nutricost Dextrose" })).toBe("intra_lift");
    expect(slotForRow({ meal_type: "breakfast", timing: "post", food_name: "Nutricost Dextrose" }, sched({ fasted: false }))).toBe("post_lift");
    expect(slotForRow({ meal_type: "snack", timing: "anytime", food_name: "Something Unknown" })).toBe("afternoon");
  });
});

describe("HARD beats SOFT", () => {
  const AGGRESSIVE = { calorieTarget: 1730, proteinTarget: 254, fatTarget: 64, aggressiveCut: true };
  const fixtures = [...LEGACY.map((f) => f.args), AGGRESSIVE];

  it.each(fixtures.map((a, i) => [i, a]))("fixture %i: default schedule within 3% of SOFT-off totals", (_i, args) => {
    const on = optimizeDay({ ...args, schedule: DEFAULT_SCHEDULE });
    const off = optimizeDay({ ...args, schedule: DEFAULT_SCHEDULE, softRules: false });
    const a = planTotals(on);
    const b = planTotals(off);
    for (const k of ["cal", "p", "f"]) expect(within(a[k], b[k])).toBe(true);
    expect(Array.isArray(on.relaxed)).toBe(true);
  });

  it("relaxed lists the SOFT rule that had to give", () => {
    // Greek yogurt and cottage cheese excluded and milk capped: the casein feeding
    // cannot reach its protein minimum, so the SOFT rule is dropped, not the targets.
    const plan = optimizeDay({ ...NOV27, schedule: DEFAULT_SCHEDULE, excludeFoods: ["Greek Yogurt", "Cottage Cheese", "2% Milk"] });
    expect(plan.relaxed).toContain("casein_pre_bed");
    const t = planTotals(plan);
    expect(within(t.cal, 2512)).toBe(true);
  });

  it("relaxed is empty when every SOFT rule held", () => {
    expect(optimizeDay({ ...NOV27, schedule: DEFAULT_SCHEDULE }).relaxed).toEqual([]);
  });

  it("buildDayEntries carries relaxed through", () => {
    const rows = buildDayEntries({ ...NOV27, schedule: DEFAULT_SCHEDULE, restrictToMenu: false, excludeFoods: ["Greek Yogurt", "Cottage Cheese", "2% Milk"] });
    expect(rows.relaxed).toContain("casein_pre_bed");
  });
});

// relaxed list must describe the FINAL plan: a SOFT rule is listed only when the
// rows returned do not satisfy it (qa finding, 2026-12-05).
const caseinBedProtein = (plan) =>
  inSlot(plan, "pre_bed").filter((it) => (it.caseinShare || 0) >= 0.5).reduce((s, it) => s + it.per100g.p * it.portion, 0);

describe("relaxed list is truthful", () => {
  const SPLIT_HARD = sched({ runMinutes: 75, runHard: true, nextSessionGapH: 12 });

  it("does not list casein_pre_bed when pre_bed already holds the casein minimum (split day, aggressive cut)", () => {
    const plan = optimizeDay({ calorieTarget: 1700, proteinTarget: 200, fatTarget: 71, aggressiveCut: true, schedule: SPLIT_HARD });
    expect(caseinBedProtein(plan)).toBeGreaterThanOrEqual(CASEIN_MIN_P);
    expect(plan.relaxed).not.toContain("casein_pre_bed");
  });

  it("relaxed is [] whenever a casein food in pre_bed meets the minimum", () => {
    let checked = 0;
    for (let cal = 1700; cal <= 3000; cal += 100) {
      for (const proteinTarget of [180, 200, 228, 254]) {
        for (const aggressiveCut of [false, true]) {
          const plan = optimizeDay({ calorieTarget: cal, proteinTarget, fatTarget: 71, aggressiveCut, schedule: SPLIT_HARD });
          if (caseinBedProtein(plan) < CASEIN_MIN_P) continue;
          checked++;
          expect(plan.relaxed, `${cal}/${proteinTarget}/${aggressiveCut}`).toEqual([]);
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  // No-run day: the starch meal moved from dinner to midday (AV DgNuqHwEfxF, last meal is
  // protein and fat), so the copy check follows it there.
  it("no-run day starch copy does not mention a run", () => {
    const noRun = sched({ runTime: "06:00", liftTime: "06:00", nextSessionGapH: 12 });
    const plan = optimizeDay({ ...NOV27, schedule: noRun });
    expect(inSlot(plan, "dinner").some((it) => ["Pasta (Cooked)", "Potatoes"].includes(it.food))).toBe(false);
    const starch = inSlot(plan, "midday").filter((it) => ["Pasta (Cooked)", "Potatoes"].includes(it.food));
    expect(starch.length).toBeGreaterThan(0);
    for (const it of starch) {
      expect(it.why.text).not.toMatch(/run/i);
      expect(it.why.text).toMatch(/after training/);
    }
  });
});

// The leucine why must be true: it goes only on a slot's protein anchor when the
// slot's summed leucine reaches the rule's minimum, and `relaxed` reports a real
// protein feeding that falls short (review Important #2, 2026-12-05).
const LEU_MIN = RULES.find((r) => r.id === "protein_per_feeding_leucine").tunable.leucine_g_min;
const slotLeucine = (plan, slot) =>
  inSlot(plan, slot).reduce((s, it) => s + it.per100g.p * it.portion * (it.leucinePct || 0), 0);

describe("leucine why is truthful", () => {
  const nov27 = () => optimizeDay({ ...NOV27, schedule: DEFAULT_SCHEDULE, restrictToMenu: false });

  it("peanut butter alone in a slot does not carry the leucine line", () => {
    const pb = nov27().find((it) => it.food === "Peanut Butter");
    expect(pb).toBeTruthy();
    expect(pb.why.rule).not.toBe("protein_per_feeding_leucine");
    expect(pb.why.text).not.toMatch(/leucine/);
  });

  it("oats do not carry the leucine line", () => {
    const oats = nov27().find((it) => it.food === "Oats (Dry)");
    if (oats) expect(oats.why.rule).not.toBe("protein_per_feeding_leucine");
  });

  it("a slot reaching 2.5 g leucine carries the line on exactly one anchor food", () => {
    const plan = nov27();
    expect(slotLeucine(plan, "dinner")).toBeGreaterThanOrEqual(LEU_MIN);
    const tagged = inSlot(plan, "dinner").filter((it) => it.why.rule === "protein_per_feeding_leucine");
    expect(tagged.map((it) => it.food)).toEqual(["Pork Loin"]);
    expect(tagged[0].why.tier).toBe("SOFT");
  });

  it("every leucine why sits in a slot that reaches the minimum", () => {
    for (const plan of [nov27(), optimizeDay({ calorieTarget: 1730, proteinTarget: 200, fatTarget: 50, schedule: DEFAULT_SCHEDULE, restrictToMenu: false })]) {
      for (const it of plan.filter((x) => x.why.rule === "protein_per_feeding_leucine")) {
        expect(slotLeucine(plan, it.slot)).toBeGreaterThanOrEqual(LEU_MIN);
      }
    }
  });

  it("unmetSoftRules reports protein_per_feeding_leucine for a genuinely short protein feeding", () => {
    // Midday's usual sources excluded and replaced by a fixed 100 g plant-protein
    // food (25 g protein, leucine at the plant fallback share): midday is a real
    // protein feeding that stays below the leucine minimum.
    const plantPasta = { food: "Pea Protein Pasta", per100g: { cal: 350, p: 25, c: 50, f: 2 }, role: "protein", meal: "lunch", timing: "anytime", min: 100, max: 100, minServe: 100, purchase: { label: "box", gramsPerUnit: 227, price: 3 } };
    const plan = optimizeDay({
      ...NOV27,
      schedule: DEFAULT_SCHEDULE,
      excludeFoods: ["Chicken Breast", "Turkey 90/10", "Eggs", "Oats (Dry)", "Beef 85/15"], // beef is a midday source since the AV Randle split
      extraFoods: [plantPasta],
    });
    const mid = inSlot(plan, "midday").reduce((s, it) => s + it.per100g.p * it.portion, 0);
    expect(mid).toBeGreaterThanOrEqual(20);
    expect(inSlot(plan, "midday").some((it) => it.why.rule === "protein_per_feeding_leucine")).toBe(false);
    expect(plan.relaxed).toContain("protein_per_feeding_leucine");
  });

  // Was: the legacy whole-catalog plan's relaxed list is empty. Chicken now sits at the
  // run-day dinner (AV Randle split), so that legacy plan's midday is eggs + oats, a real
  // feeding short on leucine, and the flag is truthful. What this test guards still holds:
  // the afternoon peanut butter is incidental protein, never counted as a feeding.
  it("incidental protein (peanut butter in afternoon) is not flagged", () => {
    const plan = nov27();
    const srcP = (slot) => inSlot(plan, slot).filter((it) => it.per100g.p >= 8).reduce((s, it) => s + it.per100g.p * it.portion, 0);
    expect(inSlot(plan, "afternoon").some((it) => it.food === "Peanut Butter")).toBe(true);
    expect(srcP("afternoon")).toBeLessThan(20);
    const short = ["pre_lift", "post_lift", "midday", "afternoon", "dinner", "pre_bed"].filter(
      (s) => srcP(s) >= 20 && slotLeucine(plan, s) < LEU_MIN,
    );
    expect(short).not.toContain("afternoon");
    expect(nov27().relaxed.includes("protein_per_feeding_leucine")).toBe(short.length > 0);
  });
});

describe("intra-run carbs scale with run minutes", () => {
  const carbsFor = (over) =>
    inSlot(buildDayEntries({ ...NOV27, floorBufferPct: 0, schedule: sched(over), restrictToMenu: false }), "intra_run").reduce((s, r) => s + r.carbs_grams, 0);

  it("a 120 min run gets more intra-run carbs than a 75 min run", () => {
    const c75 = carbsFor({ runMinutes: 75 });
    const c120 = carbsFor({ runMinutes: 120 });
    expect(c75).toBeGreaterThanOrEqual(30);
    expect(c120).toBeGreaterThan(c75);
    expect(c120).toBeGreaterThanOrEqual(55);
  });
});
