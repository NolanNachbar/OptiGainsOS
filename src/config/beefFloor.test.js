import { it, expect } from "vitest";
import { buildDayEntries } from "./dietPlans.js";
import { DEFAULT_SCHEDULE } from "./fuelSlots.js";

// Nolan 2026-12-14: butter (cheapest fat) was crowding beef out of the fat meal.
it.each([[2500, 189, 62], [2000, 189, 62], [2800, 189, 70]])("beef and liver stay in the plan at %i kcal", (cal, p, f) => {
  const r = buildDayEntries({ calorieTarget: cal, proteinTarget: p, fatTarget: f, schedule: DEFAULT_SCHEDULE });
  const beef = r.filter((e) => e.food_name === "Beef 85/15").reduce((s, e) => s + e.serving_size, 0);
  expect(beef).toBeGreaterThanOrEqual(150);
  expect(r.some((e) => e.food_name === "Beef Liver")).toBe(true);
});
