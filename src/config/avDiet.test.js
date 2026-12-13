import { describe, it, expect } from "vitest";
import { buildDayEntries } from "./dietPlans.js";
import { RULES, EVIDENCE_TIERS } from "./fuelSlots.js";
import { FOOD_CATALOG, MENU_FOODS, DISLIKED_FOODS } from "./foodCatalog.js";
import av from "../data/avProtocol.json";

// Aesthetic Villain diet rules (goal optigains-size). His advice as given, post IDs cited.
const items = Array.isArray(av) ? av : av.items;
const FUEL_RULE_IDS = items.filter((i) => i.engine_hook === "fuel_rule").map((i) => i.id);
const BY = Object.fromEntries(RULES.map((r) => [r.id, r]));
const T = (id) => BY[id].tunable;

const SCHEDULE = { liftTime: "06:00", runTime: "17:30", runMinutes: 38, runHard: true, nextSessionGapH: 12.5, fasted: true };
const PHASES = {
  cut: { calorieTarget: 2609, proteinTarget: 254, fatTarget: 62 },
  maintenance: { calorieTarget: 2845, proteinTarget: 188, fatTarget: 62 },
  surplus: { calorieTarget: 3050, proteinTarget: 190, fatTarget: 62 },
};
const day = (p) =>
  buildDayEntries({ date: "2026-12-09", trainingDay: true, ...p, proteinFloor: p.proteinTarget, aggressiveCut: false, schedule: SCHEDULE, excludeFoods: DISLIKED_FOODS });
const tot = (rows, k) => rows.reduce((s, r) => s + r[k], 0);
const slotSum = (rows, slot, k) => tot(rows.filter((r) => r.slot === slot), k);
const SLOTS_USED = (rows) => [...new Set(rows.map((r) => r.slot))];

describe("AV fuel rules in fuelSlots RULES", () => {
  it("every fuel_rule item from avProtocol.json is a rule with his advice and post IDs", () => {
    expect(FUEL_RULE_IDS.length).toBeGreaterThanOrEqual(12);
    for (const id of FUEL_RULE_IDS) {
      const r = BY[id];
      expect(r, id).toBeDefined();
      expect([EVIDENCE_TIERS.STRONG, EVIDENCE_TIERS.SOFT]).toContain(r.tier);
      const item = items.find((i) => i.id === id);
      for (const src of item.sources) expect(r.source).toContain(src);
      expect(r.text.length).toBeGreaterThan(10);
    }
  });
});

describe("AV menu", () => {
  it("white rice is in the catalog with cooked macros and a price, and on the menu with potatoes", () => {
    const rice = FOOD_CATALOG.find((f) => f.food === "White Rice (Cooked)");
    expect(rice).toBeDefined();
    expect(rice.per100g.cal).toBeGreaterThan(110);
    expect(rice.per100g.cal).toBeLessThan(150);
    expect(rice.purchase.price).toBeGreaterThan(0);
    expect(MENU_FOODS).toContain("White Rice (Cooked)");
    expect(MENU_FOODS).toContain("Potatoes");
  });
  it("avoid_oats_legumes_raw_veg / beef over pork: none of them on the menu by default", () => {
    for (const n of ["Oats (Dry)", "Pork Loin", "Cucumber", "Peanut Butter", "Pasta (Cooked)"]) {
      expect(MENU_FOODS).not.toContain(n);
      expect(DISLIKED_FOODS).toContain(n);
    }
    expect(MENU_FOODS).toContain("Beef 85/15");
  });
  it("worst_training_carbs (SOFT): honey off the menu; fruit on the menu", () => {
    expect(MENU_FOODS).not.toContain("Honey");
    for (const n of ["Bananas", "Raisins", "Oranges"]) expect(MENU_FOODS).toContain(n);
  });
});

describe.each(Object.entries(PHASES))("%s training day on the real menu", (_name, p) => {
  const rows = day(p);
  it("macro_targets: calories within the 3% buffer and protein target met", () => {
    // buildDayEntries pads the floor by FLOOR_BUFFER_PCT (3%); the day must land at or above the
    // engine target and within 3% of that padded target.
    const k = tot(rows, "calories");
    expect(k).toBeGreaterThanOrEqual(p.calorieTarget);
    expect(Math.abs(k - Math.round(p.calorieTarget * 1.03))).toBeLessThanOrEqual(p.calorieTarget * 1.03 * 0.03);
    expect(tot(rows, "protein_grams")).toBeGreaterThanOrEqual(p.proteinTarget - 0.5);
    expect(tot(rows, "fats_grams")).toBeGreaterThanOrEqual(p.fatTarget * 0.97);
  });
  it("carbs_not_cut_energy: carbs stay high", () => {
    expect(tot(rows, "carbs_grams")).toBeGreaterThanOrEqual(T("carbs_not_cut_energy").min_carbs_g);
  });
  it("no_carbs_with_fat_randle: no slot holds a big carb dose and a big fat dose", () => {
    const t = T("no_carbs_with_fat_randle");
    for (const s of SLOTS_USED(rows)) {
      const big = slotSum(rows, s, "carbs_grams") >= t.big_carb_g && slotSum(rows, s, "fats_grams") >= t.big_fat_g;
      expect(big, s).toBe(false);
    }
  });
  // Was "pre_lift empty" (0 carbs / 0 fat). The whey scoop now sits pre-lift per AV DTL5MyUCM8E
  // (20-40 g whey before training), so the bound is the whey's own trace carbs and fat.
  it("protein_only_preworkout: nothing but protein before the lift", () => {
    const t = T("protein_only_preworkout");
    expect(slotSum(rows, "pre_lift", "protein_grams")).toBeGreaterThanOrEqual(t.whey_g_min);
    expect(slotSum(rows, "pre_lift", "protein_grams")).toBeLessThanOrEqual(t.whey_g_max);
    expect(slotSum(rows, "pre_lift", "carbs_grams")).toBeLessThanOrEqual(5);
    expect(slotSum(rows, "pre_lift", "fats_grams")).toBeLessThanOrEqual(3);
  });
  it("glucose_during_training: glucose during the lift and the hard run", () => {
    expect(rows.some((r) => r.slot === "intra_lift" && r.food_name === "Nutricost Dextrose")).toBe(true);
    expect(slotSum(rows, "intra_run", "carbs_grams")).toBeGreaterThanOrEqual(15);
  });
  it("post_workout_fast_low_fat_carbs / carb_sources_rice_potatoes: rice after the lift, potatoes after the run", () => {
    expect(rows.some((r) => r.slot === "post_lift" && r.food_name === "White Rice (Cooked)")).toBe(true);
    expect(rows.some((r) => r.slot === "dinner" && r.food_name === "Potatoes")).toBe(true);
  });
  it("no_fat_around_training: fat stays out of the training window", () => {
    const t = T("no_fat_around_training");
    for (const s of t.slots) expect(slotSum(rows, s, "fats_grams")).toBeLessThanOrEqual(t.fat_cap_g_per_slot);
  });
  it("leucine_every_meal: about four feedings of ~35 g protein", () => {
    const t = T("leucine_every_meal");
    const feedings = SLOTS_USED(rows).filter((s) => slotSum(rows, s, "protein_grams") >= t.feeding_min_protein_g);
    expect(feedings.length).toBeGreaterThanOrEqual(t.feedings);
  });
  it("casein_before_bed / carbs_around_training_last_meal_protein_fat: casein last, carbs kept out", () => {
    expect(rows.some((r) => r.slot === "pre_bed" && r.food_name === "Greek Yogurt")).toBe(true);
    expect(slotSum(rows, "pre_bed", "protein_grams")).toBeGreaterThanOrEqual(T("casein_before_bed").casein_protein_g);
    expect(slotSum(rows, "pre_bed", "carbs_grams")).toBeLessThanOrEqual(T("carbs_around_training_last_meal_protein_fat").last_meal_carb_cap_g);
  });
  it("avoid_oats_legumes_raw_veg: none planned", () => {
    for (const n of ["Oats (Dry)", "Cucumber", "Pork Loin", "Peanut Butter"]) expect(rows.some((r) => r.food_name === n)).toBe(false);
  });
});
