import { describe, it, expect } from "vitest";
import { buildDayEntries } from "./dietPlans.js";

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
    const rows = buildDayEntries(f.args);
    expect(rows.map((e) => [e.food_name, e.serving_size, e.meal_type, e.timing])).toEqual(f.rows);
    expect(totalsOf(rows)).toEqual(f.totals);
  });
});
