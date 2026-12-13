import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import SlotTimeline, { slotClock, buildTimeline } from "./SlotTimeline";
import { buildDayEntries, slotForRow } from "@/config/dietPlans";
import { DEFAULT_SCHEDULE } from "@/config/fuelSlots";

const rows = buildDayEntries({ date: "2026-11-27", trainingDay: true, calorieTarget: 2512, proteinTarget: 228, fatTarget: 71, schedule: DEFAULT_SCHEDULE });
const html = (props) => renderToString(createElement(SlotTimeline, { rows, schedule: DEFAULT_SCHEDULE, relaxed: rows.relaxed, ...props }));

describe("SlotTimeline", () => {
  it("renders tier badges and the why line from the optimizer rows", () => {
    const out = html();
    expect(out).toMatch(/STRONG/);
    const why = rows.find((r) => r.why?.rule !== "macro_targets")?.why.text;
    expect(why).toBeTruthy();
    expect(out).toContain(why.replace(/'/g, "&#x27;"));
  });

  it("renders SOFT and HARD tier badges when a slot's rule has those tiers", () => {
    // The optimizer now cites a STRONG rule for every slot, so the weaker badges are
    // exercised by overriding the tier of two slots' rows (the component is what is under test).
    const slots = [...new Set(rows.map((r) => slotForRow(r, DEFAULT_SCHEDULE)))];
    const tierBySlot = { [slots[0]]: "SOFT", [slots[slots.length - 1]]: "HARD" };
    const mixed = rows.map((r) => {
      const t = tierBySlot[slotForRow(r, DEFAULT_SCHEDULE)];
      return t && r.why ? { ...r, why: { ...r.why, tier: t } } : r;
    });
    mixed.relaxed = rows.relaxed;
    const out = html({ rows: mixed });
    expect(out).toMatch(/SOFT/);
    expect(out).toMatch(/HARD/);
    expect(out).toMatch(/STRONG/);
  });

  it("orders slots by clock time and shows foods with grams", () => {
    const tl = buildTimeline(rows, DEFAULT_SCHEDULE);
    const times = tl.map((s) => s.time);
    expect([...times].sort()).toEqual(times);
    expect(html()).toMatch(/\d+ g/);
    expect(tl.every((s) => typeof s.leucine === "number")).toBe(true);
  });

  it("shifts peri-workout slots with the schedule", () => {
    expect(slotClock("pre_lift", { ...DEFAULT_SCHEDULE, liftTime: "08:00" })).toBe("07:45");
    expect(slotClock("intra_run", { ...DEFAULT_SCHEDULE, runTime: "18:00" })).toBe("18:20");
  });

  it("shows no run slot when run_time equals lift_time", () => {
    const sched = { ...DEFAULT_SCHEDULE, runTime: DEFAULT_SCHEDULE.liftTime };
    const tl = buildTimeline([...rows, { food_name: "Honey", serving_size: 30, protein_grams: 0, carbs_grams: 25, slot: "intra_run", why: { tier: "STRONG", rule: "x", text: "t" } }], sched);
    expect(tl.some((s) => s.id === "intra_run")).toBe(false);
  });

  it("lists relaxed SOFT rules", () => {
    expect(html({ relaxed: ["casein_before_bed"] })).toMatch(/Relaxed/i);
    expect(html({ relaxed: ["casein_before_bed"] })).toMatch(/casein/i);
  });

  it("shows the insufficient-data feedback line", () => {
    const out = html({ feedback: { status: "insufficient_data", n_with: 3, n_without: 12, deltas: {}, note: "association, not causal" } });
    expect(out).toMatch(/Not enough data yet/);
    expect(out).toMatch(/3 of 10/);
  });

  it("labels a reported association as not causal", () => {
    const out = html({ feedback: { status: "ok", n_with: 11, n_without: 14, deltas: { late_set_drop_pct: -2.5, run_pace_per_hr: null }, note: "association, not causal" } });
    expect(out).toMatch(/association, not causal/);
  });
});
