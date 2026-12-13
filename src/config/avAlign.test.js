import { describe, it, expect } from "vitest";
import { buildDayEntries, slotForRow } from "./dietPlans.js";
import { DISLIKED_FOODS, MENU_FOODS, FIXED_ITEMS } from "./foodCatalog.js";
import { RULES, fromFuelTiming } from "./fuelSlots.js";
import { scheduleForDate } from "../utils/dayPlan.js";

// Acceptance for diet-align-js: the menu plan follows @aestheticvillain's timing and
// TNF's macro guidance. Rule ids/posts: src/config/fuelSlots.js RULES, src/data/avProtocol.json.

const WHEY = "Gold Standard 100% Whey (Milk Chocolate)";
const BULK = { calorieTarget: 3092, proteinTarget: 188, fatTarget: 62 };
const CUT = { calorieTarget: 2609, proteinTarget: 254, fatTarget: 62 };
const MAINT = { calorieTarget: 2845, proteinTarget: 188, fatTarget: 62 };

const S1 = { liftTime: "06:00", fasted: true, runTime: "17:30", runMinutes: 38, runHard: true, nextSessionGapH: 12.5 };
const S2 = { liftTime: "06:00", fasted: true, runTime: "17:30", runMinutes: 43, runHard: false, nextSessionGapH: 12.5 };
const S3 = { liftTime: "06:00", fasted: true, runTime: null, runMinutes: null, runHard: false, nextSessionGapH: 24 };

// Tunable bounds, each cited to the AV rule / post it encodes.
const PRE_LIFT_P = [25, 40]; // tunable: protein_only_preworkout, 20-40 g whey (DTL5MyUCM8E, DTOYRhTjcDn)
const PRE_LIFT_C_MAX = 5; // tunable: zero carbs before training (DTL5MyUCM8E); 5 g = whey's own carbs
const PRE_LIFT_F_MAX = 3; // tunable: zero fat before training (DTL5MyUCM8E)
const INTRA_DEX_G = [25, 40]; // tunable: glucose_during_training (DgduFOBCNaG)
const POST_LIFT_F_MAX = 5; // tunable: post_workout_fast_low_fat_carbs (DTWJD1UjajW, DWZ6fNHCIOB)
const RANDLE = { carbs: 40, fat: 15 }; // tunable: no_carbs_with_fat_randle (DTWJD1UjajW)
const FAT_MEAL_C_MAX = 10; // tunable: carbs_around_training_last_meal_protein_fat (DgNuqHwEfxF)
const STARCH_MEAL_F_MAX = 8; // tunable: Randle (DTWJD1UjajW), lean protein with the starch
const LAST_MEAL_C_MAX = 20; // tunable: last_meal_carb_cap_g (DgNuqHwEfxF)
const BED_P = [35, 45]; // tunable: casein_before_bed, 40 g (DKnP-YiNfeG)
const FEEDING_P = 25; // tunable: leucine_every_meal (DTOYRhTjcDn, DQz7uEmjXND)
const FEEDINGS = 4; // tunable: four feedings of ~35 g (DTOYRhTjcDn)
const SLOT_P_MAX = 55; // tunable: 35-40 g a feeding, never 70 (DQz7uEmjXND)
const STARCH_CAP_G = 700; // tunable: practical portions (Nolan)
const SLOT_KCAL_MAX = 1000; // tunable: practical portions (Nolan)
const MIN_CARBS = 250; // tunable: carbs_not_cut_energy (De-frr9CIWu)
const BANNED = /oat|pasta|pork|peanut|bean|lentil|legume|cucumber|berr|honey/i; // avoid_oats_legumes_raw_veg; worst_training_carbs is SOFT since 2026-12-13 (fruit allowed post-lift)

const plan = (sched, t = BULK) =>
  buildDayEntries({ date: "2026-12-09", trainingDay: true, ...t, proteinFloor: t.proteinTarget, aggressiveCut: false, schedule: sched, excludeFoods: DISLIKED_FOODS });

function bySlot(rows, sched) {
  const out = {};
  for (const r of rows) (out[slotForRow(r, sched)] ??= []).push(r);
  return out;
}
const sum = (rows = [], k) => rows.reduce((s, r) => s + r[k], 0);
const has = (rows = [], food) => rows.some((r) => r.food_name === food);

// Returns a list of violations (empty = aligned).
function checkAlignment(rows, sched, t, { runDay }) {
  const v = [];
  const s = bySlot(rows, sched);
  const need = (cond, msg) => { if (!cond) v.push(msg); };
  // R1
  const pre = s.pre_lift || [];
  const preWheyP = sum(pre.filter((r) => r.food_name === WHEY), "protein_grams");
  need(preWheyP >= PRE_LIFT_P[0] && preWheyP <= PRE_LIFT_P[1], `R1 pre_lift whey protein ${preWheyP}`);
  need(sum(pre, "carbs_grams") <= PRE_LIFT_C_MAX, `R1 pre_lift carbs ${sum(pre, "carbs_grams")}`);
  need(sum(pre, "fats_grams") <= PRE_LIFT_F_MAX, `R1 pre_lift fat ${sum(pre, "fats_grams")}`);
  // R2
  const dex = sum((s.intra_lift || []).filter((r) => r.food_name === "Nutricost Dextrose"), "serving_size");
  need(dex >= INTRA_DEX_G[0] && dex <= INTRA_DEX_G[1], `R2 intra_lift dextrose ${dex} g`);
  for (const slot of ["pre_lift", "intra_lift", "post_lift"]) need(!has(s[slot], "Dextrose (Run Bottle)"), `R2 run bottle in ${slot}`);
  if (!runDay) need(!rows.some((r) => r.food_name === "Dextrose (Run Bottle)"), "R2 run bottle on a no-run day");
  // R3
  const post = s.post_lift || [];
  need(has(post, "White Rice (Cooked)"), "R3 no rice post-lift");
  need(has(post, "Egg Whites") || has(post, WHEY), "R3 no low-fat protein post-lift");
  need(sum(post, "fats_grams") <= POST_LIFT_F_MAX, `R3 post_lift fat ${sum(post, "fats_grams")}`);
  // R4
  for (const [slot, rs] of Object.entries(s)) {
    need(!(sum(rs, "carbs_grams") > RANDLE.carbs && sum(rs, "fats_grams") > RANDLE.fat), `R4 Randle in ${slot}`);
  }
  const fatMeal = runDay ? "midday" : "dinner";
  const starchMeal = runDay ? "dinner" : "midday";
  // R5 / R6
  const fm = s[fatMeal] || [];
  need(has(fm, "Beef 85/15") || has(fm, "Eggs"), `R5 ${fatMeal} has no beef/eggs`);
  need(sum(fm, "carbs_grams") <= FAT_MEAL_C_MAX, `R5 ${fatMeal} carbs ${sum(fm, "carbs_grams")}`);
  const sm = s[starchMeal] || [];
  need(has(sm, "Potatoes") && has(sm, "Chicken Breast"), `R5/R6 ${starchMeal} needs potatoes + chicken`);
  need(sum(sm, "fats_grams") <= STARCH_MEAL_F_MAX, `R5/R6 ${starchMeal} fat ${sum(sm, "fats_grams")}`);
  // R6 last meal / R7
  const bed = s.pre_bed || [];
  need(sum(bed, "carbs_grams") <= LAST_MEAL_C_MAX, `R6 pre_bed carbs ${sum(bed, "carbs_grams")}`);
  need(has(bed, "Greek Yogurt"), "R7 no Greek yogurt pre-bed");
  const bedP = sum(bed, "protein_grams");
  need(bedP >= BED_P[0] && bedP <= BED_P[1], `R7 pre_bed protein ${bedP}`);
  // R8
  const slotP = Object.fromEntries(Object.entries(s).map(([k, rs]) => [k, sum(rs, "protein_grams")]));
  const feedings = Object.values(slotP).filter((p) => p >= FEEDING_P).length;
  need(feedings >= FEEDINGS, `R8 only ${feedings} feedings`);
  const over = Object.entries(slotP).filter(([, p]) => p > SLOT_P_MAX);
  if (over.length) need(typeof rows.proteinSpreadShortfall === "string" && rows.proteinSpreadShortfall.length > 0, `R8 slot over ${SLOT_P_MAX} g with no shortfall reason: ${JSON.stringify(over)}`);
  // R9
  const grams = (food) => sum(rows.filter((r) => r.food_name === food), "serving_size");
  need(grams("White Rice (Cooked)") <= STARCH_CAP_G, `R9 rice ${grams("White Rice (Cooked)")}`);
  need(grams("Potatoes") <= STARCH_CAP_G, `R9 potatoes ${grams("Potatoes")}`);
  for (const [slot, rs] of Object.entries(s)) need(sum(rs, "calories") <= SLOT_KCAL_MAX, `R9 ${slot} ${sum(rs, "calories")} kcal`);
  // R10
  const kcal = sum(rows, "calories");
  need(kcal <= t.calorieTarget * 1.03 * 1.03 && kcal >= t.calorieTarget * 0.98, `R10 kcal ${kcal}`);
  need(sum(rows, "protein_grams") >= t.proteinTarget - 0.5, `R10 protein ${sum(rows, "protein_grams")}`);
  need(sum(rows, "fats_grams") >= t.fatTarget - 0.5, `R10 fat ${sum(rows, "fats_grams")}`);
  need(sum(rows, "carbs_grams") >= MIN_CARBS, `R10 carbs ${sum(rows, "carbs_grams")}`);
  // R11
  const allowed = new Set([...MENU_FOODS, ...FIXED_ITEMS.map((f) => f.food)]);
  for (const r of rows) {
    need(allowed.has(r.food_name), `R11 off-menu ${r.food_name}`);
    need(!BANNED.test(r.food_name), `R11 banned ${r.food_name}`);
  }
  // why strings point at a real rule
  const ids = new Set(RULES.map((x) => x.id));
  for (const r of rows) need(r.why && ids.has(r.why.rule) && r.why.text.length > 0, `why missing on ${r.food_name}`);
  return v;
}

describe("AV alignment on the 3092 kcal bulk", () => {
  it.each([
    ["S1 lift + hard run", S1, true],
    ["S2 lift + easy run", S2, true],
    ["S3 lift, no run", S3, false],
  ])("%s", (_n, sched, runDay) => {
    const rows = plan(sched);
    expect(checkAlignment(rows, sched, BULK, { runDay })).toEqual([]);
  });

  it("hard run gets the run bottle in intra_run; easy short run gets none", () => {
    const s1 = bySlot(plan(S1), S1);
    expect(has(s1.intra_run, "Dextrose (Run Bottle)")).toBe(true);
    expect(plan(S2).some((r) => r.food_name === "Dextrose (Run Bottle)")).toBe(false);
  });

  it("the AV rule behind each slot is named in the why", () => {
    const s = bySlot(plan(S1), S1);
    expect(s.pre_lift.find((r) => r.food_name === WHEY).why.rule).toBe("protein_only_preworkout");
    expect(s.post_lift.find((r) => r.food_name === "White Rice (Cooked)").why.rule).toBe("post_workout_fast_low_fat_carbs");
    expect(s.pre_bed.find((r) => r.food_name === "Greek Yogurt").why.text).toMatch(/casein/i);
  });
});

describe("cut and maintenance targets on S1", () => {
  it.each([["cut", CUT], ["maintenance", MAINT]])("%s reaches its targets", (_n, t) => {
    const rows = plan(S1, t);
    const kcal = sum(rows, "calories");
    expect(kcal).toBeGreaterThanOrEqual(t.calorieTarget * 0.98);
    expect(Math.abs(kcal - t.calorieTarget * 1.03)).toBeLessThanOrEqual(t.calorieTarget * 1.03 * 0.03);
    expect(sum(rows, "protein_grams")).toBeGreaterThanOrEqual(t.proteinTarget - 0.5);
    expect(sum(rows, "fats_grams")).toBeGreaterThanOrEqual(t.fatTarget - 0.5);
    const s = bySlot(rows, S1);
    const over = Object.values(s).some((rs) => sum(rs, "protein_grams") > SLOT_P_MAX);
    if (over) expect(rows.proteinSpreadShortfall).toMatch(/\d/);
  });
});

describe("audit fixes", () => {
  it("a prescribed lift-only fuel_timing row (run_time null) gets the no-run layout end to end", () => {
    const row = { lift_time: "06:00", run_time: null, fasted: true, source: "prescription", next_session_gap_h: 24 };
    const sched = scheduleForDate({ fuelTiming: { "2026-12-09": row } }, "2026-12-09");
    expect(sched.runTime).toBeNull();
    const rows = plan(sched);
    const s = bySlot(rows, sched);
    expect(has(s.midday, "Potatoes") && has(s.midday, "Chicken Breast")).toBe(true);
    expect(has(s.dinner, "Beef 85/15") || has(s.dinner, "Eggs")).toBe(true);
    expect(sum(s.dinner, "carbs_grams")).toBeLessThanOrEqual(FAT_MEAL_C_MAX);
    expect(rows.some((r) => r.food_name === "Dextrose (Run Bottle)")).toBe(false);
    expect(checkAlignment(rows, sched, BULK, { runDay: false })).toEqual([]);
  });
  it("no fuel_timing row at all still falls back to the default run time", () => {
    expect(fromFuelTiming(null).runTime).toBe("17:30");
  });

  // TNF Protein & Nutrition for Hypertrophy: total daily protein dominates, nothing gained above it.
  const P_CEIL = 1.1; // tunable: ceiling over the buffered anchor
  it.each([["S1", S1], ["S2", S2], ["S3", S3]])("%s: protein stays near the anchor and calories reach 98%%", (_n, sched) => {
    const rows = plan(sched);
    expect(sum(rows, "protein_grams")).toBeLessThanOrEqual(Math.round(BULK.proteinTarget * 1.03) * P_CEIL + 0.5);
    expect(sum(rows, "calories")).toBeGreaterThanOrEqual(BULK.calorieTarget * 0.98);
  });

  it("hard-run bottle is the rule dose (about 20-25 g carbs), not the bottle max", () => {
    const c = sum(bySlot(plan(S1), S1).intra_run, "carbs_grams");
    expect(c).toBeGreaterThanOrEqual(19);
    expect(c).toBeLessThanOrEqual(26);
  });

  it("cut still reaches protein under the ceiling rule", () => {
    expect(sum(plan(S1, CUT), "protein_grams")).toBeGreaterThanOrEqual(CUT.proteinTarget - 0.5);
  });
});
