// Nolan 2026-12-13: generated days must never need hand fixes. Every plan the menu
// optimizer produces for real targets must pass every HARD and STRONG rule.
import { describe, it, expect } from "vitest";
import { optimizeDay, planRuleViolations } from "./dietPlans.js";
import { DEFAULT_SCHEDULE } from "./fuelSlots.js";

const TARGETS = [
  { name: "2026-12-08 bulk", calorieTarget: 2512, proteinTarget: 228, fatTarget: 71 },
  { name: "carb-cycled training day", calorieTarget: 2720, proteinTarget: 228, fatTarget: 71 },
  { name: "3092 bulk", calorieTarget: 3092, proteinTarget: 188, fatTarget: 63 },
];
const SCHEDULES = {
  "lift + 45 min run": DEFAULT_SCHEDULE,
  "lift + long run": { ...DEFAULT_SCHEDULE, runMinutes: 75 },
  "lift only": { ...DEFAULT_SCHEDULE, runTime: null, nextSessionGapH: 24 },
};

describe("generated days pass every HARD and STRONG rule", () => {
  for (const t of TARGETS) {
    for (const [sName, schedule] of Object.entries(SCHEDULES)) {
      it(`${t.name}, ${sName}`, () => {
        const plan = optimizeDay({ ...t, schedule });
        expect(planRuleViolations(plan, { schedule, proteinTarget: t.proteinTarget })).toEqual([]);
      });
    }
  }
  it("catches a broken day", () => {
    const plan = optimizeDay({ ...TARGETS[0], schedule: DEFAULT_SCHEDULE });
    const broken = plan.filter((it) => it.slot !== "pre_bed");
    expect(planRuleViolations(broken, { schedule: DEFAULT_SCHEDULE }).map((v) => v.id)).toContain("casein_before_bed");
  });
});
