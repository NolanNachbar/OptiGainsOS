import { describe, it, expect } from "vitest";
import { resolveDayPlan, resolveSwaps, scheduleForDate, extractFuelContext } from "./dayPlan.js";
import { slotForRow } from "@/config/dietPlans";
import { DEFAULT_SCHEDULE, fromFuelTiming } from "@/config/fuelSlots";

const BASE = {
  date: "2026-12-05",
  trainingDay: true,
  calTarget: 2512,
  proteinTarget: 228,
  fatTarget: 71,
  isCut: false,
  profile: { weight: 180 },
  aggressiveCut: false,
  customFoods: [],
};
const ctx = (extra = {}) => ({ targets: {}, eaten: {}, overrides: {}, foodMins: {}, foodSwaps: {}, ...extra });
const SPLIT_HARD = { lift_time: "06:00", run_time: "17:30", run_minutes: 75, run_hard: true, next_session_gap_h: 12.5, source: "prescription" };
const SINGLE_BLOCK = { lift_time: "06:00", run_time: "06:00", run_minutes: 45, run_hard: false, next_session_gap_h: 12.5, source: "default" };
const slots = (plan) => plan.rows.map((r) => r.slot);

describe("schedule reaches buildDayEntries", () => {
  it("a split hard-run day plans intra-run carbs, a single block does not", () => {
    const split = resolveDayPlan({ ...BASE, dayContext: ctx({ fuelTiming: { [BASE.date]: SPLIT_HARD } }) });
    const single = resolveDayPlan({ ...BASE, dayContext: ctx({ fuelTiming: { [BASE.date]: SINGLE_BLOCK } }) });
    expect(slots(split)).toContain("intra_run");
    expect(slots(single)).not.toContain("intra_run");
    expect(split.schedule).toEqual(fromFuelTiming(SPLIT_HARD));
  });

  it("rows carry slot and why, and results carry relaxed", () => {
    const plan = resolveDayPlan({ ...BASE, dayContext: ctx({ fuelTiming: { [BASE.date]: SPLIT_HARD } }) });
    for (const r of plan.rows) {
      expect(typeof r.slot).toBe("string");
      expect(r.why?.tier).toBeTruthy();
    }
    expect(Array.isArray(plan.relaxed)).toBe(true);
  });

  it("run_time equal to lift_time is a single block and does not crash", () => {
    expect(() => resolveDayPlan({ ...BASE, dayContext: ctx({ fuelTiming: { [BASE.date]: SINGLE_BLOCK } }) })).not.toThrow();
  });

  it("a valid scheduleOverride replaces the stored clock before foods are slotted", () => {
    const plan = resolveDayPlan({
      ...BASE,
      scheduleOverride: { liftTime: "17:00", runTime: "nope" },
      dayContext: ctx({ fuelTiming: { [BASE.date]: SPLIT_HARD } }),
    });
    expect(plan.schedule.liftTime).toBe("17:00");
    expect(plan.schedule.runTime).toBe(SPLIT_HARD.run_time);
    const intra = plan.rows.find((r) => r.slot === "intra_lift");
    expect(intra?.why || intra?.slot).toBeTruthy();
  });
});

describe("defaults when fuel_timing is missing", () => {
  it("uses DEFAULT_SCHEDULE for no context, no entry, and garbage", () => {
    for (const dayContext of [undefined, ctx(), ctx({ fuelTiming: { [BASE.date]: null } }), ctx({ fuelTiming: { [BASE.date]: { lift_time: "nope" } } })]) {
      const plan = resolveDayPlan({ ...BASE, dayContext });
      expect(plan.schedule).toMatchObject({ liftTime: DEFAULT_SCHEDULE.liftTime, runTime: DEFAULT_SCHEDULE.runTime });
      expect(plan.rows.length).toBeGreaterThan(0);
    }
  });

  it("scheduleForDate reads the per-date fuel_timing", () => {
    expect(scheduleForDate(ctx({ fuelTiming: { "2026-12-05": SPLIT_HARD } }), "2026-12-05").runHard).toBe(true);
    expect(scheduleForDate(ctx({ fuelTiming: { "2026-12-05": SPLIT_HARD } }), "2026-12-06")).toMatchObject({ source: "default" });
  });
});

describe("extractFuelContext", () => {
  it("maps athlete_state rows to per-date fuel_timing and fuel_feedback", () => {
    const out = extractFuelContext([
      { date: "2026-12-05", nutrition: { fuel_timing: SPLIT_HARD, fuel_feedback: { status: "insufficient_data" } } },
      { date: "2026-12-06", nutrition: {} },
      { date: "2026-12-07", nutrition: null },
    ]);
    expect(out.fuelTiming).toEqual({ "2026-12-05": SPLIT_HARD });
    expect(out.fuelFeedback["2026-12-05"].status).toBe("insufficient_data");
    expect(out.fuelTiming["2026-12-06"]).toBeUndefined();
  });
});

describe("swap keeps the original slot", () => {
  const skyr = { food_name: "Skyr", calories: 130, protein_grams: 23, carbs_grams: 7, fats_grams: 0.5, serving_size: 227, serving_unit: "g" };
  it("a custom food swapped for cottage cheese stays in pre_bed", () => {
    const swapped = resolveDayPlan({
      ...BASE, customFoods: [skyr],
      dayContext: ctx({ foodSwaps: { [BASE.date]: { "Cottage Cheese": "Skyr" } } }),
    });
    const row = swapped.rows.find((r) => r.food_name === "Skyr");
    expect(row).toBeTruthy();
    expect(row.slot).toBe(slotForRow({ food: "Cottage Cheese" }, swapped.schedule));
    expect(row.slot).toBe("pre_bed");
    expect(row.why.text).toMatch(/Cottage Cheese/);
  });

  it("resolveSwaps reports the original so callers can inherit its slot", () => {
    const { extraFoods } = resolveSwaps({ "Cottage Cheese": "Skyr" }, [skyr]);
    expect(extraFoods[0].swappedFor).toBe("Cottage Cheese");
  });
});

describe("week and single-day plans agree", () => {
  it("the same date solves identically alone or inside a week context", () => {
    const dates = ["2026-12-05", "2026-12-06", "2026-12-07"];
    const fuelTiming = Object.fromEntries(dates.map((d) => [d, SPLIT_HARD]));
    const week = ctx({ fuelTiming, eaten: { "2026-12-06": { calories: 400, protein: 30, fats: 10 } } });
    const alone = ctx({ fuelTiming: { [dates[0]]: SPLIT_HARD } });
    const a = resolveDayPlan({ ...BASE, date: dates[0], dayContext: week });
    const b = resolveDayPlan({ ...BASE, date: dates[0], dayContext: alone });
    expect(a.rows).toEqual(b.rows);
    expect(a.schedule).toEqual(b.schedule);
  });
});
