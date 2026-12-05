import { describe, it, expect } from "vitest";
import { FOOD_CATALOG, FIXED_ITEMS } from "./foodCatalog.js";
import * as plans from "./dietPlans.js";

const byName = (n) => FOOD_CATALOG.find((f) => f.food === n);
const near = (actual, expected) => Math.abs(actual - expected) <= Math.abs(expected) * 0.02 + 1e-9;
const ROLES = ["protein", "carb", "fat", "dairy", "fruit", "veg"];
const TIMINGS = ["pre", "post", "anytime"];

describe("catalog schema", () => {
  it.each([...FOOD_CATALOG, ...FIXED_ITEMS].map((f) => [f.food, f]))("%s is well formed", (_n, f) => {
    expect(typeof f.food).toBe("string");
    for (const k of ["cal", "p", "c", "f"]) {
      expect(typeof f.per100g[k]).toBe("number");
      expect(f.per100g[k]).toBeGreaterThanOrEqual(0);
    }
    expect(ROLES).toContain(f.role);
    expect(typeof f.meal).toBe("string");
    expect(TIMINGS).toContain(f.timing);
    expect(f.purchase.gramsPerUnit).toBeGreaterThan(0);
    expect(f.purchase.price).toBeGreaterThan(0);
  });

  it("catalog rows have sane min/max/minServe", () => {
    for (const f of FOOD_CATALOG) {
      expect(f.min).toBeGreaterThanOrEqual(0);
      expect(f.max).toBeGreaterThan(f.min);
      expect(f.minServe).toBeGreaterThan(0);
      expect(f.minServe).toBeLessThanOrEqual(f.max);
    }
  });

  it("food names are unique", () => {
    const names = [...FOOD_CATALOG, ...FIXED_ITEMS].map((f) => f.food);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("new foods", () => {
  it("honey", () => {
    const f = byName("Honey");
    expect(f).toBeTruthy();
    expect(near(f.per100g.cal, 304)).toBe(true);
    expect(near(f.per100g.p, 0.3)).toBe(true);
    expect(near(f.per100g.c, 82.4)).toBe(true);
    expect(f.per100g.f).toBe(0);
    expect(f.role).toBe("carb");
    expect(f.fastCarb).toBe(true);
    expect(["pre", "post"]).toContain(f.timing);
  });
  it("raisins", () => {
    const f = byName("Raisins");
    expect(f).toBeTruthy();
    expect(near(f.per100g.cal, 299)).toBe(true);
    expect(near(f.per100g.p, 3.1)).toBe(true);
    expect(near(f.per100g.c, 79.2)).toBe(true);
    expect(near(f.per100g.f, 0.5)).toBe(true);
    expect(f.fastCarb).toBe(true);
    expect(["pre", "post"]).toContain(f.timing);
  });
  it("oranges", () => {
    const f = byName("Oranges");
    expect(f).toBeTruthy();
    expect(near(f.per100g.cal, 47)).toBe(true);
    expect(near(f.per100g.p, 0.9)).toBe(true);
    expect(near(f.per100g.c, 11.8)).toBe(true);
    expect(near(f.per100g.f, 0.1)).toBe(true);
    expect(f.role).toBe("fruit");
    expect(f.meal).toBe("lunch");
    expect(f.timing).toBe("anytime");
  });
  it("new rows have sensible bounds", () => {
    for (const n of ["Honey", "Raisins", "Oranges"]) {
      const f = byName(n);
      expect(f.min).toBe(0);
      expect(f.max).toBeGreaterThanOrEqual(f.minServe);
      expect(f.max).toBeLessThanOrEqual(500);
    }
  });
});

describe("potatoes", () => {
  it("max raised to at least 500 g", () => {
    expect(byName("Potatoes").max).toBeGreaterThanOrEqual(500);
  });
});

describe("flags", () => {
  const proteinish = [...FOOD_CATALOG, ...FIXED_ITEMS].filter((f) => f.role === "protein" || f.role === "dairy");

  it("every protein and dairy item has leucinePct in range", () => {
    expect(proteinish.length).toBeGreaterThan(8);
    for (const f of proteinish) {
      expect(f.leucinePct, f.food).toBeGreaterThanOrEqual(0.06);
      expect(f.leucinePct, f.food).toBeLessThanOrEqual(0.13);
    }
  });
  it("reference values", () => {
    expect(FIXED_ITEMS[0].leucinePct).toBeCloseTo(0.11, 2);
    expect(byName("Eggs").leucinePct).toBeCloseTo(0.085, 3);
    for (const n of ["Chicken Breast", "Beef 85/15", "Pork Loin"]) expect(byName(n).leucinePct).toBeCloseTo(0.08, 2);
    for (const n of ["Greek Yogurt", "Cottage Cheese"]) expect(byName(n).leucinePct).toBeCloseTo(0.10, 2);
  });
  it("every dairy item has caseinShare in [0,1]; yogurt and cottage cheese high, whey low", () => {
    for (const f of proteinish.filter((x) => x.role === "dairy" || x.food.includes("Whey"))) {
      expect(f.caseinShare, f.food).toBeGreaterThanOrEqual(0);
      expect(f.caseinShare, f.food).toBeLessThanOrEqual(1);
    }
    expect(byName("Greek Yogurt").caseinShare).toBeGreaterThanOrEqual(0.7);
    expect(byName("Cottage Cheese").caseinShare).toBeGreaterThanOrEqual(0.7);
    expect(FIXED_ITEMS[0].caseinShare).toBeLessThanOrEqual(0.25);
  });
  it("fastCarb is set on dextrose, honey, raisins, bananas and nothing slow", () => {
    const fast = [...FOOD_CATALOG, ...FIXED_ITEMS].filter((f) => f.fastCarb).map((f) => f.food).sort();
    expect(fast).toEqual(["Bananas", "Honey", "Nutricost Dextrose", "Raisins"]);
  });
});

describe("dietPlans re-exports", () => {
  it("same identity as foodCatalog", () => {
    expect(plans.FOOD_CATALOG).toBe(FOOD_CATALOG);
    expect(plans.FIXED_ITEMS).toBe(FIXED_ITEMS);
  });
  it("optimizer entry points still resolve", () => {
    for (const k of ["optimizeDay", "buildDayEntries", "scaleItem", "buildShoppingList", "FLOOR_BUFFER_PCT"]) {
      expect(plans[k]).toBeDefined();
    }
  });
});
