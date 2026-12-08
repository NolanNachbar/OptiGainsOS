import { describe, it, expect } from "vitest";
import { orderExercisesForFatigue } from "./exerciseOrder";

const names = (list) => list.map((e) => e.name);

describe("orderExercisesForFatigue", () => {
  it("breaks up a run of chest work with back work and keeps the same exercises", () => {
    const input = ["Reverse Grip Incline Smith Machine Press", "Larsen Press", "Weighted Dip",
      "Cable Fly", "Cable Lateral Raise", "Lat Pulldown", "Chest-Supported Row", "Bicep Curl"]
      .map((name) => ({ name }));
    const out = names(orderExercisesForFatigue(input));
    expect([...out].sort()).toEqual(names(input).sort());
    expect(out[0]).toBe(input[0].name);
    const chest = new Set(["Reverse Grip Incline Smith Machine Press", "Larsen Press", "Weighted Dip", "Cable Fly"]);
    for (let i = 1; i < out.length; i++) expect(chest.has(out[i]) && chest.has(out[i - 1])).toBe(false);
  });

  it("keeps a warm-up drill directly ahead of its lift", () => {
    const input = [{ name: "Back Squat" }, { name: "Bottoms-Up Kettlebell Press (single arm)", notes: "Bench warm-up" },
      { name: "Bench Press" }, { name: "Weighted Pull-up" }, { name: "Lateral Raise" }];
    const out = names(orderExercisesForFatigue(input));
    expect(out.indexOf("Bench Press") - out.indexOf("Bottoms-Up Kettlebell Press (single arm)")).toBe(1);
  });

  it("returns short or invalid lists untouched", () => {
    expect(orderExercisesForFatigue([])).toEqual([]);
    expect(orderExercisesForFatigue(undefined)).toBeUndefined();
  });

  describe("OCS prep add-ons", () => {
    const lifts = ["Back Squat", "Lateral Raise", "Leg Extension", "Skull Crushers", "Calf Raise", "Bicep Curl", "Hamstring Curl"]
      .map((name) => ({ name }));
    const addOns = [
      { name: "Push-ups", notes: "OCS prep. Light.", ocs_prep: true },
      { name: "Plank", notes: "OCS prep. After the push-ups.", ocs_prep: true },
    ];

    it("stay together at the end, push-ups before plank, never interleaved with the lifts", () => {
      const out = names(orderExercisesForFatigue([...lifts, ...addOns]));
      expect(out.slice(-2)).toEqual(["Push-ups", "Plank"]);
      expect(out.slice(0, -2).sort()).toEqual(names(lifts).sort());
    });
    it("hold their given order even if the list arrives shuffled", () => {
      const shuffled = [lifts[0], addOns[0], lifts[1], lifts[2], addOns[1], lifts[3]];
      const out = names(orderExercisesForFatigue(shuffled));
      expect(out.slice(-2)).toEqual(["Push-ups", "Plank"]);
    });
    it("are recognised by their notes on rows written before the flag existed", () => {
      const old = addOns.map((e) => ({ name: e.name, notes: e.notes }));
      const out = names(orderExercisesForFatigue([...lifts, ...old]));
      expect(out.slice(-2)).toEqual(["Push-ups", "Plank"]);
    });
    it("a mock PRT day keeps push-ups, then plank, after the lifts", () => {
      const mock = [
        { name: "Mock PRT push-ups (2 min max)", notes: "FULL MOCK PRT, step 1 of 3." },
        { name: "Mock PRT plank (max hold)", notes: "FULL MOCK PRT, step 2 of 3." },
      ];
      const out = names(orderExercisesForFatigue([...lifts, ...mock]));
      expect(out.slice(-2)).toEqual(["Mock PRT push-ups (2 min max)", "Mock PRT plank (max hold)"]);
    });
    it("a list that is only add-ons is returned in order", () => {
      expect(names(orderExercisesForFatigue(addOns))).toEqual(["Push-ups", "Plank"]);
    });
  });
});
