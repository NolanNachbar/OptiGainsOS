// ─── Diet Optimizer: cost-min food selection fitted to the engine's targets ────
//
// The engine (useDailyTargets) decides WHAT the day should be — calories,
// protein anchor, fat floor. This module decides the CHEAPEST way to get there
// from Nolan's food list (per-100g macros + Walmart GV purchase pricing from
// his spreadsheet, 2026-06; egg whites, chicken, potatoes and whey re-priced from
// store sites 2026-10-17, see grocery_prices). Pipeline per day:
//
//   optimizeDay()  — greedy cheapest-first fill: protein $/g → fat $/g → kcal $/cal,
//                    inside per-food palatability bounds ("not too crazy" knobs)
//   fitItemsToTargets() — exact polish: 2×2 solve so the day lands ON the
//                    calorie target and protein anchor
//   scaleItem()    — rows shaped for food_entries, macros derived from rounded grams
//
// Fixed staples ride along every day before optimization: 1 scoop Gold Standard
// whey (macros from custom_foods) daily, 30 g Nutricost dextrose post-lift on
// training days.
//
// Meal slots assume an EARLY-MORNING lift:
//   timing "pre"  → fast carbs just before the lift (breakfast)
//   timing "post" → protein + carbs right after (anabolic window)
//   timing "anytime" → spread across the day
// Carb-cycling: on rest days the workout-timed carb foods get their ceiling
// halved (no pre/post fuel needed) and the dextrose is dropped.

const r1 = (n) => Math.round(n * 10) / 10;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// The plan targets the engine's macro FLOOR plus this margin, rather than the
// floor exactly — a pure hit-the-number optimizer can land a few grams under
// on a quantized day (whole eggs, whole rice bars) with no slack to recover.
export const FLOOR_BUFFER_PCT = 0.03;

// Food catalog + fixed staples live in ./foodCatalog.js; re-exported so consumers are unchanged.
import { FOOD_CATALOG, FIXED_ITEMS, DISLIKED_FOODS, MENU_TUNING, qualityFactor } from "./foodCatalog.js";
import { DEFAULT_SCHEDULE, RULES, RULE_BY_ID } from "./fuelSlots.js";
export { FOOD_CATALOG, FIXED_ITEMS };

// A food swapped in by hand has no purchase row, so it has no real $/100 g. It
// still needs a cost, because every raise/shed stage in the optimizer sorts by
// cost — a 0 would make the unpriced food the cheapest thing on the menu and it
// would win every fill. The catalog median makes it sort mid-pack instead, so a
// swapped-in food is chosen on macro fit rather than on a fake price. Tunable.
const UNPRICED_COST_100 = (() => {
  const priced = FOOD_CATALOG.filter((f) => f.purchase)
    .map((f) => (f.purchase.price / f.purchase.gramsPerUnit) * 100)
    .sort((a, b) => a - b);
  return priced.length ? priced[Math.floor(priced.length / 2)] : 0.5;
})();

const price100 = (f) => (f.purchase ? (f.purchase.price / f.purchase.gramsPerUnit) * 100 : UNPRICED_COST_100);
// Ranking cost: real price divided by the food's quality factor (foodCatalog QUALITY_TIERS),
// so higher-tier foods win until they cost QUALITY_FACTOR times as much. Used only to CHOOSE
// foods; anything shown to Nolan (cost_usd, shopping list) stays the real price.
const rankCost100 = (f) => price100(f) / qualityFactor(f.food);

const PURCHASE_BY_FOOD = Object.fromEntries(
  [...FOOD_CATALOG, ...FIXED_ITEMS].map((f) => [f.food, f.purchase])
);

// ─── Hand-swapped foods ──────────────────────────────────────────────────────
// The day-only swap ("replace 2% milk with the cottage cheese I already bought")
// puts a food the catalog has never seen into the solve. The optimizer is
// gram-based end to end (per100g + portion = grams/100), so anything entering it
// MUST have a per-100 g basis — a food logged only as "1 serving" cannot be
// portioned and can't be swapped in until it has a gram weight.

// A custom_foods row → per-100g macros, or null when the row carries no gram
// basis at all. Two ways to get one: an explicit serving_grams, or a row whose
// serving is already expressed in grams.
export function derivePer100g(food) {
  if (!food) return null;
  const macros = (grams) => {
    if (!grams || grams <= 0) return null;
    const k = 100 / grams;
    return {
      cal: (food.calories || 0) * k,
      p: (food.protein_grams || 0) * k,
      c: (food.carbs_grams || 0) * k,
      f: (food.fats_grams || 0) * k,
    };
  };
  if (food.serving_grams > 0) return macros(food.serving_grams);
  const unit = String(food.serving_unit || "").trim().toLowerCase();
  if (["g", "gram", "grams"].includes(unit)) return macros(food.serving_size);
  return null;
}

// Grams in one serving of a custom food, or null if it has no gram basis.
export function servingGrams(food) {
  if (!food) return null;
  if (food.serving_grams > 0) return food.serving_grams;
  const unit = String(food.serving_unit || "").trim().toLowerCase();
  if (["g", "gram", "grams"].includes(unit) && food.serving_size > 0) return food.serving_size;
  return null;
}

// One food may not carry more than this much of a day on its own — without a
// ceiling a cheap-sorting swapped-in food can eat the whole calorie budget.
// Tunable; ~600 kcal is a large single-food serving, not a dietary rule.
const SWAP_MAX_KCAL = 600;
const clampG = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Macro split → the optimizer's `role`. Role drives which stage may raise a food
// (protein anchor / fat floor / calorie fillers), so it has to be honest about
// what the food mostly is. Only the three macro roles are assigned: dairy/fruit/
// veg are catalog curation calls, not something derivable from macros.
function roleFromMacros({ cal, p, c, f }) {
  const kcal = Math.max(1, cal);
  if (p * 4 >= kcal * 0.4) return "protein";
  if (f * 9 >= kcal * 0.45) return "fat";
  if (c * 4 >= kcal * 0.4) return "carb";
  return "protein";
}

/**
 * A custom/catalog food + its serving size → a FOOD_CATALOG-shaped variable the
 * optimizer can size freely. Bounded rather than forced: `min` puts it in at one
 * real serving (a swap that makes the food vanish is the worst outcome), `max`
 * caps it, and the solver picks the grams in between — which is what "redo the
 * custom amounts for that food included" means.
 *
 * Returns null when the food has no gram basis.
 */
export function swapCatalogItem(food, { meal = "snack", timing = "anytime" } = {}) {
  const per100g = derivePer100g(food);
  const base = servingGrams(food);
  if (!per100g || !base || !(per100g.cal > 0)) return null;
  const min = clampG(Math.round(base), 20, 250);
  const kcalCap = (SWAP_MAX_KCAL / per100g.cal) * 100;
  const max = clampG(Math.round(kcalCap), min * 2, 1000);
  return {
    food: food.food_name,
    per100g,
    role: roleFromMacros(per100g),
    meal,
    timing,
    min,
    max,
    minServe: min,
    swapped: true,
  };
}

// One plan item → a fully-scaled food_entries-shaped object (macros for the
// whole serving, grams in serving_size). `planned: true` flags it as a not-yet-
// eaten plan row so the log can render it as a check-off item.
// Grams are rounded FIRST and macros derived from the rounded grams, so the
// stored macros always match the serving the user sees (and day sums stay true).
export function scaleItem(item, { date, mealOverride } = {}) {
  const grams = Math.max(1, Math.round(item.portion * 100));
  const k = grams / 100;
  return {
    food_name: item.food,
    meal_type: mealOverride || item.meal,
    serving_size: grams,
    serving_unit: "g",
    calories: Math.round(item.per100g.cal * k),
    protein_grams: r1(item.per100g.p * k),
    carbs_grams: r1(item.per100g.c * k),
    fats_grams: r1(item.per100g.f * k),
    role: item.role,
    timing: item.timing,
    creami: !!item.creami,
    // Cost at APPROVAL time, in cents — so a later price edit in FOOD_CATALOG
    // doesn't retroactively change what a past logged day cost.
    cost_usd: item.purchase ? Math.round((grams / item.purchase.gramsPerUnit) * item.purchase.price * 100) / 100 : null,
    ...(date ? { date } : {}),
    planned: true,
  };
}

// ─── The optimizer ─────────────────────────────────────────────────────────────
// Greedy cheapest-first inside bounds, then a bounded repair loop — for this
// constraint shape (few targets, boxed portions) it tracks the LP optimum
// closely, stays explainable, and NEVER violates a palatability bound:
//   1. fixed staples + per-food minimums
//   2. protein anchor: raise the cheapest $-per-gram-protein foods first
//   3. fat floor:      raise the cheapest $-per-gram-fat foods first
//   4. calories:       fill the gap with the cheapest $-per-kcal carb/fruit/veg
//   5. repair loop:    priority calories > protein > fat — over-budget days
//                      shed pricey carbs then fat; protein shortfalls are
//                      re-filled with LEAN sources so a tight cut swaps fatty
//                      protein for egg whites/cottage instead of giving up
function optimizeCore({
  calorieTarget,
  proteinTarget = null,
  proteinFloor = null,
  fatTarget = null,
  trainingDay = true,
  restCarbFactor = 0.5,
  aggressiveCut = false,
  // Manual per-day override, e.g. { "Cottage Cheese": 250 } — forces at least
  // that many grams of a named food in regardless of cost-optimality (Nolan's
  // "cost-driven by default, manual override when I want it" call). Bypasses
  // the food's normal `max` too, since a forced amount is his explicit ask.
  foodMins = {},
  // Day-only hand swaps. `excludeFoods` drops named catalog foods from the menu
  // entirely; `extraFoods` are swapCatalogItem()-shaped rows added as ordinary
  // bounded variables. Both come from nutrition_overrides.food_swaps.
  excludeFoods = [],
  restrictToMenu = true, // false only for tests that pin the legacy catalog
  extraFoods = [],
  // Slot mode only: the fat target is also a CEILING at +this fraction (the HARD
  // macro_targets rule). null keeps the legacy fat-floor-only behavior.
  fatCeilingPct = null,
} = {}) {
  const fixed = FIXED_ITEMS
    .filter((f) => trainingDay || !f.trainingOnly)
    .map((f) => ({ ...f, portion: f.grams / 100, fixed: true }));

  const excluded = new Set([...excludeFoods, ...(restrictToMenu ? DISLIKED_FOODS : [])]);
  // A swap INTO a food the catalog already has keeps the catalog row rather than
  // adding a second variable for the same food — two vars for one food would
  // double-count it and break the by-identity stage membership checks below.
  const menu = FOOD_CATALOG.filter((f) => !excluded.has(f.food) && (restrictToMenu || !f.menuOnly)).map((f) => (restrictToMenu ? { ...f, ...MENU_TUNING[f.food] } : f));
  const present = new Set(menu.map((f) => f.food));
  for (const extra of extraFoods) {
    if (!extra || present.has(extra.food) || excluded.has(extra.food)) continue;
    present.add(extra.food);
    menu.push(extra);
  }

  const vars = menu.map((f) => {
    const isTimedCarb = f.role === "carb" && f.timing !== "anytime";
    const maxG = trainingDay || !isTimedCarb ? f.max : f.max * restCarbFactor;
    const forcedG = foodMins[f.food] || 0;
    const minG = Math.max(f.min || 0, forcedG);
    const maxPortion = Math.max(maxG, forcedG) / 100;
    // Quality ranking applies on Nolan's menu; the legacy whole-catalog path (tests only) keeps raw price.
    return { ...f, portion: minG / 100, minPortion: minG / 100, maxPortion, cost: restrictToMenu ? rankCost100(f) : price100(f) };
  });

  // Aggressive-cut carb policy: carbs are workout fuel ONLY. Pre-timed carbs
  // (banana, rice bar) survive on training days under a 300 kcal cap (the
  // banana minimum keeps the normal day ~100 kcal); everything else carb-roled
  // is off the menu, and rest days get no carb fuel at all. Remaining energy
  // comes from protein + fat + nutrient-dense food (dairy/veg/berries).
  if (aggressiveCut) {
    for (const it of vars) {
      const isPre = it.timing === "pre";
      if ((it.role === "carb" && !isPre) || (isPre && !trainingDay)) {
        it.portion = 0; it.minPortion = 0; it.maxPortion = 0;
      }
    }
    if (trainingDay) {
      let preBudget = 300;
      for (const it of vars
        .filter((v) => v.timing === "pre" && v.maxPortion > 0)
        .sort((x, y) => x.cost / x.per100g.cal - y.cost / y.per100g.cal)) {
        const allowed = Math.min(it.maxPortion * it.per100g.cal, preBudget);
        it.maxPortion = allowed / it.per100g.cal;
        preBudget -= allowed;
      }
    }
  }

  const total = (key) =>
    [...fixed, ...vars].reduce((s, it) => s + it.per100g[key] * it.portion, 0);

  // Raise portions of `candidates` (cheapest per unit of `key` first) until the
  // day's total for `key` reaches `target` or every candidate is at its ceiling.
  const raise = (key, target, candidates) => {
    if (!target) return;
    const ranked = candidates
      .filter((it) => it.per100g[key] > 0)
      .sort((x, y) => x.cost / x.per100g[key] - y.cost / y.per100g[key]);
    for (const it of ranked) {
      const gap = target - total(key);
      if (gap <= 0) return;
      it.portion = Math.min(it.maxPortion, it.portion + gap / it.per100g[key]);
    }
  };

  // Shed `key` down to `target`, dropping the most-expensive-per-unit candidates
  // first (saves the most money), never below a food's minimum.
  const lower = (key, target, candidates) => {
    const ranked = candidates
      .filter((it) => it.per100g[key] > 0)
      .sort((x, y) => y.cost / y.per100g[key] - x.cost / x.per100g[key]);
    for (const it of ranked) {
      const excess = total(key) - target;
      if (excess <= 0) return;
      it.portion = Math.max(it.minPortion, it.portion - excess / it.per100g[key]);
    }
  };

  // Energy fillers: on a normal day, cheap carbs; on an aggressive cut, the
  // "everything else comes from protein + fat + nutrient-dense food" set.
  const fillers = aggressiveCut
    ? vars.filter((it) => ["fat", "dairy", "veg"].includes(it.role) || (it.role === "fruit" && it.timing !== "pre"))
    : vars.filter((it) => ["carb", "fruit", "veg"].includes(it.role));
  const fats = vars.filter((it) => it.role === "fat" || it.per100g.f >= 5);
  // Lean = most of the food's calories are protein; what a tight cut swaps to.
  const lean = vars.filter((it) => it.per100g.p >= 8 && it.per100g.p * 4 >= it.per100g.cal * 0.55);

  // Trim fat sources for calories WITHOUT dropping total fat below the floor —
  // sustained low fat wrecks hormones and sleep, so fat holds while carbs and
  // (last of all) protein flex.
  const lowerFatsToFloor = (candidates) => {
    const ranked = candidates
      .filter((it) => it.per100g.f > 0)
      .sort((x, y) => y.cost / y.per100g.cal - x.cost / x.per100g.cal);
    for (const it of ranked) {
      const excess = total("cal") - calorieTarget;
      if (excess <= 0) return;
      const fatRoom = fatTarget ? Math.max(0, total("f") - fatTarget) : Infinity;
      const reduce = Math.min(
        it.portion - it.minPortion,
        excess / it.per100g.cal,
        fatRoom / it.per100g.f
      );
      if (reduce > 0) it.portion -= reduce;
    }
  };

  // Over-calorie shedding order — encodes "protein is the LAST thing cut":
  // energy fillers → fat down to its floor → fat below the floor → fatty
  // proteins. Lean protein is never a shed candidate.
  const shedCalories = (pool) => {
    lower("cal", calorieTarget, pool(fillers));
    if (total("cal") - calorieTarget > 10) lowerFatsToFloor(pool(fats));
    if (total("cal") - calorieTarget > 10) lower("cal", calorieTarget, pool(fats));
    if (total("cal") - calorieTarget > 10) {
      lower("cal", calorieTarget, pool(vars.filter((it) => it.per100g.p >= 8 && !lean.includes(it))));
    }
  };

  // 2–4: initial cheapest-first fill
  raise("p", proteinTarget, vars.filter((it) => it.per100g.p >= 8));
  raise("f", fatTarget, fats);
  raise("cal", calorieTarget, fillers);

  // 5: bounded repair — calories are the hard wall, protein second, fat floor
  // ahead of carbs but behind protein.
  for (let i = 0; i < 4; i++) {
    if (proteinTarget) raise("p", proteinTarget, lean);
    // Protein well past the anchor is money down the drain — shed the priciest
    // $-per-gram protein (meat before dairy) and let cheap fillers refill the kcal.
    if (proteinTarget && total("p") > proteinTarget + 8) {
      lower("p", proteinTarget + 4, vars.filter((it) => it.per100g.p >= 8 && it.role !== "carb"));
    }
    if (fatTarget && total("cal") < calorieTarget) raise("f", fatTarget, fats);
    const calGap = calorieTarget - total("cal");
    if (calGap > 10) raise("cal", calorieTarget, fillers);
    else if (calGap < -10) shedCalories((list) => list);
  }

  // ── Realism pass ─────────────────────────────────────────────────────────
  // Nobody cooks 20 g of pasta. If a food made the cut it gets at least its
  // minimum real serving; below half of that it's dropped and the calories go
  // elsewhere. Once included, a food can never be trimmed back under its
  // minimum serving.
  for (const it of vars) {
    const minServe = Math.min((it.minServe ?? 15) / 100, it.maxPortion);
    if (it.portion > 0 && it.portion < minServe) {
      it.portion = it.portion < minServe / 2 && it.minPortion === 0 ? 0 : minServe;
    }
    if (it.portion > 0) it.minPortion = Math.max(it.minPortion, minServe);
  }
  // Whole-unit foods (eggs, rice bars) snap to whole units and freeze so the
  // re-balance below can't split an egg.
  for (const it of vars) {
    if (!it.step || it.portion <= 0) continue;
    const step = it.step / 100;
    it.portion = clamp(Math.round(it.portion / step) * step, Math.max(step, it.minPortion), it.maxPortion);
    it.minPortion = it.maxPortion = it.portion;
  }

  // Re-true the day using ONLY foods already on the plate — same priority
  // order, but no new crumb-sized inclusions.
  const included = vars.filter((it) => it.portion > 0);
  const incFillers = included.filter((it) => fillers.includes(it));
  for (let i = 0; i < 3; i++) {
    if (proteinTarget) raise("p", proteinTarget, included.filter((it) => lean.includes(it)));
    const gap = calorieTarget - total("cal");
    if (gap > 10) raise("cal", calorieTarget, incFillers);
    else if (gap < -10) shedCalories((list) => list.filter((it) => included.includes(it)));
  }
  // Everything on the plate maxed and a real hole remains → admit ONE more
  // food, the cheapest filler that fits the gap at a full serving.
  const hole = calorieTarget - total("cal");
  if (hole > 60) {
    const add = fillers
      .filter((it) => it.portion === 0 && it.maxPortion > 0 && ((it.minServe ?? 15) / 100) * it.per100g.cal <= hole * 1.3)
      .sort((x, y) => x.cost / x.per100g.cal - y.cost / y.per100g.cal)[0];
    if (add) {
      add.minPortion = Math.max(add.minPortion, (add.minServe ?? 15) / 100);
      add.portion = clamp(hole / add.per100g.cal, add.minPortion, add.maxPortion);
      incFillers.push(add);
    }
  }

  // Exact-calorie polish: nudge the unfrozen filler item with the most slack in
  // either direction so the day lands on the target to within a few kcal.
  const residual = calorieTarget - total("cal");
  const nudge = incFillers
    .filter((it) => it.portion > 0 && it.maxPortion > it.minPortion)
    .sort((x, y) =>
      residual > 0
        ? (y.maxPortion - y.portion) - (x.maxPortion - x.portion)
        : (y.portion - y.minPortion) - (x.portion - x.minPortion)
    )[0];
  if (nudge) {
    nudge.portion = clamp(nudge.portion + residual / nudge.per100g.cal, nudge.minPortion, nudge.maxPortion);
  }

  // ── Protein hard pass ──────────────────────────────────────────────────────
  // Protein is a near-hard constraint: a returned plan must not land more than
  // ~5 g under the anchor (the cut rule is a FLOOR, not a suggestion). Lean
  // sources expand — to their max bounds if that's what it takes — and only
  // low-protein fillers/fats shed the calorie overshoot, so calories can never
  // trade protein back out. If the pool genuinely can't reach the anchor inside
  // its palatability maxes, the plan ships with an explicit `proteinShortfall`
  // (grams) the UI can surface — and when holding protein leaves the day over
  // its calories, an explicit `calorieOverage` (kcal) ships the same way.
  let proteinShortfall = 0;
  if (proteinTarget) {
    for (let i = 0; i < 3 && proteinTarget - total("p") > 2; i++) {
      raise("p", proteinTarget, lean);
      if (total("cal") - calorieTarget > 10) {
        lower("cal", calorieTarget, fillers.filter((it) => it.per100g.p < 8));
      }
      if (total("cal") - calorieTarget > 10) {
        lowerFatsToFloor(fats.filter((it) => it.per100g.p < 8));
      }
    }
    // Anything the hard pass pulled in still gets a real, cookable serving.
    for (const it of vars) {
      const minServe = Math.min((it.minServe ?? 15) / 100, it.maxPortion);
      if (it.portion > 0 && it.portion < minServe) it.portion = minServe;
    }
  }

  // ── Calorie-wall ease ──────────────────────────────────────────────────────
  // The calorie wall outranks the upper protein band: if holding the full
  // anchor runs the day meaningfully over its calories, protein eases down in
  // small steps — last macro to drop, never below proteinFloor (1.2 g/lb) —
  // shedding the priciest protein sources first. Calories freed this way go
  // back to policy fillers, which is where the day's carbs come back from.
  let proteinEased = 0;
  if (proteinTarget && proteinFloor && proteinFloor < proteinTarget) {
    for (
      let guard = 0;
      guard < 30 && total("cal") - calorieTarget > 50 && total("p") - proteinFloor > 1;
      guard++
    ) {
      lower(
        "p",
        Math.max(proteinFloor, total("p") - 4),
        vars.filter((it) => it.per100g.p >= 8 && it.role !== "carb")
      );
      // Each protein step frees room — re-shed low-protein fillers and surplus
      // fat. Unlike the hard pass, fat sources shed here even when protein-y
      // (peanut butter): the fat floor still holds, and any protein lost is
      // re-raised from lean sources below.
      if (total("cal") - calorieTarget > 10) {
        lower("cal", calorieTarget, fillers.filter((it) => it.per100g.p < 8));
        lowerFatsToFloor(fats);
      }
    }
    if (proteinFloor && proteinFloor - total("p") > 1) raise("p", proteinFloor, lean);
    if (calorieTarget - total("cal") > 10) raise("cal", calorieTarget, fillers);
    proteinEased = Math.max(0, Math.round(proteinTarget - total("p")));
  }

  // ── Fat ceiling (slot mode, HARD) ────────────────────────────────────────────
  // Cheap fatty protein (eggs, pork, peanut butter) can carry the day well past
  // the fat target. Trim the priciest-per-gram-fat unfrozen sources back to the
  // target, then let lean protein and fillers refill what they gave up.
  if (fatCeilingPct != null && fatTarget) {
    const ceiling = fatTarget * (1 + fatCeilingPct);
    const trimTo = fatTarget * 0.98; // tunable: land just under the target, inside the 3% HARD buffer
    // Least protein per gram of fat goes first (peanut butter before eggs before
    // meat), so the trim costs as little protein as possible. Whole-unit foods
    // drop a unit at a time.
    const ranked = vars
      .filter((it) => it.portion > 0 && it.per100g.f >= 2)
      .sort((x, y) => x.per100g.p / x.per100g.f - y.per100g.p / y.per100g.f);
    for (const it of ranked) {
      const minServe = Math.min((it.minServe ?? 15) / 100, it.portion);
      const floor = Math.max(foodMins[it.food] ? foodMins[it.food] / 100 : 0, it.step ? 0 : minServe);
      if (it.step) {
        const step = it.step / 100;
        while (total("f") > trimTo && it.portion - step >= floor - 1e-9 && it.portion - step > 0) it.portion -= step;
      } else {
        const excess = total("f") - trimTo;
        if (excess > 0) it.portion = Math.max(floor, it.portion - excess / it.per100g.f);
      }
      it.minPortion = Math.min(it.minPortion, it.portion);
      it.maxPortion = Math.max(it.portion, it.step ? it.portion : it.maxPortion);
      if (total("f") <= trimTo) break;
    }
    // Refill what the trim gave up from lean protein and low-fat fillers; shed
    // protein overshoot (priciest first) so the freed kcal become carbs.
    const unfrozenP = vars.filter((it) => it.portion > 0 && !it.step && it.per100g.p >= 8 && it.role !== "carb");
    for (let i = 0; i < 4; i++) {
      if (proteinTarget && proteinTarget - total("p") > 2) raise("p", proteinTarget, lean.filter((it) => it.per100g.f < 5 && !it.step));
      if (proteinTarget && total("p") - proteinTarget > 2) {
        const keep = unfrozenP.map((it) => [it, it.minPortion]);
        for (const it of unfrozenP) it.minPortion = Math.max(foodMins[it.food] ? foodMins[it.food] / 100 : 0, Math.min((it.minServe ?? 15) / 100, it.portion));
        lower("p", proteinTarget, unfrozenP);
        for (const [it, m] of keep) it.minPortion = Math.min(m, it.portion);
      }
      if (total("f") > ceiling) lower("f", ceiling, vars.filter((it) => it.portion > 0 && !it.step && it.per100g.f >= 2 && it.portion > it.minPortion));
      if (total("f") < fatTarget * 0.97) raise("f", trimTo, fats.filter((it) => !it.step && it.portion > 0));
      if (calorieTarget - total("cal") > 10) raise("cal", calorieTarget, fillers.filter((it) => it.per100g.f < 2));
      if (calorieTarget - total("cal") > 10) raise("cal", calorieTarget, vars.filter((it) => it.per100g.f < 2 && !it.step));
      if (total("cal") - calorieTarget > 10) lower("cal", calorieTarget, fillers.filter((it) => it.per100g.p < 8));
    }
    for (const it of vars) {
      const minServe = Math.min((it.minServe ?? 15) / 100, it.maxPortion);
      if (it.portion > 0 && it.portion < minServe) it.portion = minServe;
    }
  }

  if (proteinTarget) {
    // A shortfall is measured against the binding floor: the hard 1.2 g/lb
    // floor when one was given, otherwise the anchor itself.
    const bindingFloor =
      proteinFloor && proteinFloor < proteinTarget ? proteinFloor : proteinTarget;
    proteinShortfall = Math.max(0, Math.round(bindingFloor - total("p")));
  }

  const plan = [...fixed, ...vars.filter((it) => it.portion > 0)];
  if (proteinShortfall > 5) plan.proteinShortfall = proteinShortfall;
  // Protein deliberately eased below the anchor (but at/above the hard floor)
  // to hold the calorie wall — informational, not a failure.
  if (proteinEased > 2 && proteinShortfall <= 5) plan.proteinEased = proteinEased;
  // The protein floor can still leave a protein-dense low-calorie day OVER its
  // calories (the hard floor outranks the calorie wall, never silently). Ship
  // the overage so the UI can surface it the same way it surfaces a shortfall.
  const calorieOverage = Math.max(0, Math.round(total("cal") - calorieTarget));
  if (calorieOverage > 50) plan.calorieOverage = calorieOverage;
  return plan;
}

// ─── Slot model ────────────────────────────────────────────────────────────────
// Each food lives in exactly ONE slot per schedule, so a saved food_entries row
// (meal_type, timing, food_name) maps back to its slot with no stored column.
// Peri-workout slots only ever hold low-fat foods, which is how the SOFT
// low_fat_peri_workout cap holds without a solver.
// RULE_BY_ID resolves retired ids too (fuelSlots aliases).
const hhmmMin = (t) => (typeof t === "string" && /^\d{2}:\d{2}$/.test(t) ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : null);

// A run at the same time as the lift (fuel_timing run_time === lift_time) means
// there is no separate evening run.
function hasRun(schedule) {
  const run = hhmmMin(schedule.runTime);
  return run != null && run !== hhmmMin(schedule.liftTime);
}

function intraRunQualifies(schedule) {
  const t = RULE_BY_ID.intra_session_glucose.tunable;
  return hasRun(schedule) && ((t.run_hard_qualifies && !!schedule.runHard) || (schedule.runMinutes || 0) > t.run_min_minutes);
}

// Intra-run carbs: ~30 g per run hour, floor 20 g (a hard run shorter than an
// hour still gets a useful dose), ceiling 60 g (about the per-hour oxidation
// limit for a single glucose-type source). All tunable.
const INTRA_RUN_G_PER_H = 30; // tunable
const INTRA_RUN_FLOOR_G = 20; // tunable
const INTRA_RUN_CEIL_G = 60; // tunable
const intraRunCarbsG = (minutes) =>
  Math.min(INTRA_RUN_CEIL_G, Math.max(INTRA_RUN_FLOOR_G, (INTRA_RUN_G_PER_H * (minutes || 0)) / 60));

const postCarbsActive = (schedule) =>
  schedule.nextSessionGapH != null && schedule.nextSessionGapH <= RULE_BY_ID.post_session_starch.tunable.next_session_within_h;

// Food → slot table (tunable). Foods not listed fall back on meal_type/timing.
// Menu proteins and starches are schedule-aware (see menuSlot below).
const FOOD_SLOT = {
  "Bananas": "pre_lift",
  // AV protein_only_preworkout (DTL5MyUCM8E, DTOYRhTjcDn): the whey scoop goes BEFORE the lift.
  "Gold Standard 100% Whey (Milk Chocolate)": "pre_lift",
  // AV post_session_starch (DTWJD1UjajW): white rice after the lift with lean egg whites.
  "Egg Whites": "post_lift",
  "White Rice (Cooked)": "post_lift",
  "Cream of Rice (Dry)": "post_lift",
  "Oats (Dry)": "midday",
  "Turkey 90/10": "midday",
  "Oranges": "midday",
  "Rice Bar": "afternoon",
  "Peanut Butter": "afternoon",
  "Strawberries (Frozen)": "afternoon",
  "Blueberries (Frozen)": "afternoon",
  "Cucumber": "afternoon",
  "Pork Loin": "dinner",
  "Tilapia": "dinner",
  "Salmon": "dinner",
  "Pasta (Cooked)": "dinner",
  "Cottage Cheese": "pre_bed",
  "Greek Yogurt": "pre_bed",
  "2% Milk": "pre_bed",
};
// AV no_carbs_with_fat_randle (DTWJD1UjajW) + last_meal_protein_fat (DgNuqHwEfxF):
// one starch meal (potatoes + lean chicken) and one protein-and-fat meal (beef, eggs, butter).
// Run day: fat meal midday, starch after the run at dinner. No-run day: starch midday (still
// in the post-lift window), protein and fat at dinner so the last meal carries no starch.
// 2026-12-13: liver and tomato paste ride the fat meal (Ara: liver in ground beef, tomato paste with fat);
// Oranges ride the starch meal; bananas and raisins may join the post-lift meal (starch_over_fruit_training, SOFT).
const FAT_MEAL_FOODS = new Set(["Beef 85/15", "Eggs", "Butter", "Beef Liver", "Tomato Paste"]);
const STARCH_MEAL_FOODS = new Set(["Potatoes", "Chicken Breast", "Oranges", "Raisins"]);
const mealSlots = (s) => (hasRun(s) ? { fat: "midday", starch: "dinner" } : { fat: "dinner", starch: "midday" });
const STARCHES = new Set(["Pasta (Cooked)", "Potatoes"]);

/**
 * Slot for a food_entries-style row ({ meal_type, timing, food_name } or a plan
 * item { meal, timing, food }). Pure; used by /fuel to rebuild slots for rows
 * already in the DB.
 */
// Workout tag for a planned row, from its fuel slot (not the catalog's timing field,
// which marked dextrose and pre-lift whey "post"). Nolan 2026-12-15.
export const tagForSlot = (slot) =>
  slot === "pre_lift" ? "pre" : slot === "intra_lift" || slot === "intra_run" ? "intra" : slot === "post_lift" ? "post" : null;
export const TAG_LABEL = { pre: "Pre-WO", intra: "Intra-WO", post: "Post-WO" };

export function slotForRow(row, schedule = DEFAULT_SCHEDULE) {
  const s = { ...DEFAULT_SCHEDULE, ...(schedule || {}) };
  const food = row?.food_name ?? row?.food;
  if (food === "Nutricost Dextrose") return s.fasted ? "intra_lift" : "post_lift";
  // AV intra_session_glucose (DgduFOBCNaG): the run bottle belongs to the run, never to a lift slot.
  if (food === "Dextrose (Run Bottle)") return intraRunQualifies(s) ? "intra_run" : "afternoon";
  if (food === "Honey") return "pre_bed"; // starch_over_fruit_training (rule 14): no honey before or during training, 5-15 g pre-bed only
  // Menu-path bananas after the lift are written as a breakfast "post" row (starch_over_fruit_training, SOFT).
  if (food === "Bananas" && row?.timing === "post") return "post_lift";
  // Menu-path potatoes chosen as the post-lift starch are a breakfast "post" row (2026-12-13).
  if (food === "Potatoes" && row?.timing === "post" && (row?.meal_type ?? row?.meal) === "breakfast") return "post_lift";
  // Menu-path raisins are an anytime lunch/dinner row (starch meal); legacy rows keep the run slot.
  if (food === "Raisins" && !((row?.timing ?? "anytime") === "anytime" && ["lunch", "dinner"].includes(row?.meal_type ?? row?.meal)))
    return intraRunQualifies(s) ? "intra_run" : "afternoon";
  if (FAT_MEAL_FOODS.has(food) || STARCH_MEAL_FOODS.has(food)) {
    // The AV planner writes these with timing "anytime" and meal_type lunch/dinner, so a saved
    // row maps back by its meal. Greedy-path rows (eggs "post", or no meal) keep the classic
    // layout: protein-and-fat foods and chicken at midday, potatoes at dinner.
    const meal = row?.meal_type ?? row?.meal;
    if ((row?.timing ?? "anytime") === "anytime" && (meal === "lunch" || meal === "dinner")) return meal === "lunch" ? "midday" : "dinner";
    if (!meal) return FAT_MEAL_FOODS.has(food) ? mealSlots(s).fat : mealSlots(s).starch;
    return food === "Potatoes" ? "dinner" : "midday";
  }
  if (FOOD_SLOT[food]) return FOOD_SLOT[food];
  const meal = row?.meal_type ?? row?.meal;
  const timing = row?.timing;
  if (meal === "breakfast") return timing === "pre" ? "pre_lift" : timing === "post" ? "post_lift" : "midday";
  if (meal === "lunch") return "midday";
  if (meal === "dinner") return "dinner";
  return "afternoon";
}

// ─── Leucine per feeding (SOFT protein_spread) ───────────────────
// Foods without a catalog leucinePct (oats, pasta, peanut butter, swapped-in
// foods) count at a typical plant/grain share of protein: USDA amino-acid
// profiles put wheat, oats and peanuts at ~0.065-0.08. tunable.
const DEFAULT_LEUCINE_PCT = 0.07; // tunable
// A slot counts as a protein feeding only from this much protein: Moore 2009 AJCN
// (PMID 19056590) found ~20 g of high-quality protein maximal per feeding, so less
// than that is incidental protein (9 g from peanut butter), not a feeding that
// was meant to hit the leucine threshold. Only protein from protein sources
// (>= 8 g per 100 g, the same cut the fill uses for protein foods) counts toward
// it, so fruit or vegetable protein never turns a small serving into a feeding.
const FEEDING_MIN_PROTEIN_G = 20; // tunable
const PROTEIN_SOURCE_P100 = 8; // tunable
// Slots the structure builds as protein feedings; pre_lift only when whey is there.
const FEEDING_SLOTS = ["post_lift", "midday", "dinner", "pre_bed"];
const WHEY = "Gold Standard 100% Whey (Milk Chocolate)";

const itemProtein = (it) => (it.per100g?.p || 0) * (it.portion || 0);
const itemLeucine = (it) => itemProtein(it) * (it.leucinePct ?? DEFAULT_LEUCINE_PCT);

function isFeedingSlot(plan, slot) {
  return FEEDING_SLOTS.includes(slot) || (slot === "pre_lift" && plan.some((it) => it.slot === slot && it.food === WHEY));
}

// Per slot: protein from protein sources, summed leucine (all foods), and the anchor (most leucine).
function slotLeucineStats(plan) {
  const out = {};
  for (const it of plan) {
    const s = (out[it.slot] ??= { protein: 0, leucine: 0, anchor: null, anchorLeu: -1 });
    if ((it.per100g?.p || 0) >= PROTEIN_SOURCE_P100) s.protein += itemProtein(it);
    const l = itemLeucine(it);
    s.leucine += l;
    if (l > s.anchorLeu) { s.anchorLeu = l; s.anchor = it; }
  }
  return out;
}

function whyFor(item, slot, schedule, stats = {}) {
  const leuMin = RULE_BY_ID.protein_spread.tunable.leucine_g_min;
  const st = stats[slot];
  let rule = "macro_targets";
  let text = "Fills the day's calorie and macro targets.";
  if (slot === "intra_lift") {
    rule = "intra_session_glucose";
    text = "Fast carbs during a fasted lift.";
  } else if (slot === "intra_run") {
    rule = "intra_session_glucose";
    text = "Carbs during a long or hard run.";
  } else if (slot === "pre_bed" && (item.caseinShare || 0) >= 0.5) {
    rule = "casein_before_bed";
    text = "Slow casein protein before bed.";
  } else if (slot === "dinner" && STARCHES.has(item.food) && postCarbsActive(schedule)) {
    rule = "post_session_starch";
    const after = hasRun(schedule) ? "the run" : "training";
    text = `Starch after ${after} to refuel; next session in ${schedule.nextSessionGapH} h.`;
  } else if (st && st.anchor === item && st.leucine >= leuMin - 1e-6) {
    rule = "protein_spread";
    text = "Protein spread so this feeding reaches about 2.5 to 3 g leucine.";
  } else if (["pre_lift", "post_lift"].includes(slot)) {
    rule = "low_fat_peri_workout";
    text = "Low-fat fuel around training.";
  }
  return { tier: RULE_BY_ID[rule].tier, rule, text };
}

function attachSlots(plan, schedule) {
  for (const it of plan) it.slot = slotForRow(it, schedule);
  const stats = slotLeucineStats(plan);
  for (const it of plan) it.why = whyFor(it, it.slot, schedule, stats);
  return plan;
}

// Fat ceiling in slot mode: the HARD macro_targets buffer (tunable in fuelSlots).
const FAT_CEILING_PCT = RULE_BY_ID.macro_targets.tunable.buffer_pct / 100 - 0.01; // tunable

// SOFT rules judged on the FINAL rows: a rule is reported relaxed only when the
// plan returned does not satisfy it. Dropping a forced minimum is not enough,
// because the greedy fill can still pick the same food on its own.
function unmetSoftRules(plan, softRules) {
  const out = [];
  if (softRules) {
    const minP = RULE_BY_ID.casein_before_bed.tunable.min_protein_g;
    const bedCasein = plan
      .filter((it) => it.slot === "pre_bed" && (it.caseinShare || 0) >= 0.5)
      .reduce((s, it) => s + it.per100g.p * it.portion, 0);
    if (bedCasein < minP - 1e-6) out.push("casein_before_bed");
    const leuMin = RULE_BY_ID.protein_spread.tunable.leucine_g_min;
    const stats = slotLeucineStats(plan);
    const short = Object.entries(stats).some(
      ([slot, st]) => isFeedingSlot(plan, slot) && st.protein >= FEEDING_MIN_PROTEIN_G && st.leucine < leuMin - 1e-6,
    );
    if (short) out.push("protein_spread");
  }
  const peri = RULE_BY_ID.low_fat_peri_workout.tunable;
  const fatIn = (slot) => plan.filter((it) => it.slot === slot).reduce((s, it) => s + it.per100g.f * it.portion, 0);
  if (peri.slots.some((s) => fatIn(s) > peri.fat_cap_g_per_slot + 1e-6)) out.push("low_fat_peri_workout");
  return out;
}

const hardOk = (plan, args) => {
  const t = (k) => plan.reduce((s, it) => s + it.per100g[k] * it.portion, 0);
  const tol = RULE_BY_ID.macro_targets.tunable.buffer_pct / 100;
  const near = (a, e) => !e || Math.abs(a - e) <= e * tol;
  return near(t("cal"), args.calorieTarget) && near(t("p"), args.proteinFloor && args.proteinFloor < args.proteinTarget ? t("p") : args.proteinTarget);
};

// ─── AV slot planner (menu path) ───────────────────────────────────────────────
// On Nolan's menu with a schedule the day is a fixed meal structure, so the food
// mix is a small linear program: minimize cost subject to the slot rules below.
// Every bound cites the AV rule (fuelSlots RULES) and post it encodes; all tunable.
//
// Dense two-phase simplex with Bland's rule: deterministic, ~15 variables, no deps.
// rows: [{ a: number[], op: "<=" | ">=" | "=", b }]; minimizes c·x over x >= 0.
function lpMin(c, rowsIn) {
  const n = c.length;
  const rows = rowsIn.map((r) => (r.b < 0 ? { a: r.a.map((x) => -x), op: r.op === "<=" ? ">=" : r.op === ">=" ? "<=" : "=", b: -r.b } : r));
  const m = rows.length;
  const nSlack = rows.filter((r) => r.op !== "=").length;
  const nArt = rows.filter((r) => r.op !== "<=").length;
  const N = n + nSlack + nArt;
  const T = rows.map(() => new Array(N + 1).fill(0));
  const basis = [];
  let si = n, ai = n + nSlack;
  rows.forEach((r, i) => {
    r.a.forEach((v, j) => { T[i][j] = v; });
    T[i][N] = r.b;
    if (r.op === "<=") { T[i][si] = 1; basis[i] = si++; } else {
      if (r.op === ">=") T[i][si++] = -1;
      T[i][ai] = 1; basis[i] = ai++;
    }
  });
  const EPS = 1e-9;
  const pivot = (pr, pc) => {
    const k = T[pr][pc];
    for (let j = 0; j <= N; j++) T[pr][j] /= k;
    for (let i = 0; i < m; i++) {
      if (i === pr || Math.abs(T[i][pc]) < EPS) continue;
      const f = T[i][pc];
      for (let j = 0; j <= N; j++) T[i][j] -= f * T[pr][j];
    }
    basis[pr] = pc;
  };
  const solve = (cost, maxCol) => {
    for (let it = 0; it < 5000; it++) {
      let enter = -1;
      for (let j = 0; j < maxCol; j++) {
        let z = cost[j] || 0;
        for (let i = 0; i < m; i++) z -= (cost[basis[i]] || 0) * T[i][j];
        if (z < -EPS) { enter = j; break; }
      }
      if (enter < 0) return true;
      let leave = -1, best = Infinity;
      for (let i = 0; i < m; i++) {
        if (T[i][enter] > EPS) {
          const ratio = T[i][N] / T[i][enter];
          if (ratio < best - EPS || (Math.abs(ratio - best) <= EPS && basis[i] < basis[leave])) { best = ratio; leave = i; }
        }
      }
      if (leave < 0) return false; // unbounded
      pivot(leave, enter);
    }
    return false;
  };
  const art = new Array(N).fill(0);
  for (let j = n + nSlack; j < N; j++) art[j] = 1;
  solve(art, N);
  const infeas = basis.reduce((s, b, i) => s + (b >= n + nSlack ? T[i][N] : 0), 0);
  if (infeas > 1e-6) return null;
  for (let i = 0; i < m; i++) {
    if (basis[i] < n + nSlack) continue;
    const j = T[i].findIndex((v, k) => k < n + nSlack && Math.abs(v) > EPS);
    if (j >= 0) pivot(i, j);
  }
  if (!solve(c, n + nSlack)) return null;
  const x = new Array(n).fill(0);
  basis.forEach((b, i) => { if (b < n) x[b] = T[i][N]; });
  return x;
}

const AV = {
  preLiftProteinG: [25.5, 39.5], // tunable: protein_only_preworkout, 20-40 g whey (DTL5MyUCM8E, DTOYRhTjcDn)
  preLiftCarbMaxG: 4.9, // tunable: zero carbs pre-lift (DTL5MyUCM8E); whey's own carbs only
  preLiftFatMaxG: 2.9, // tunable: zero fat pre-lift (DTL5MyUCM8E)
  intraLiftDexG: [30, 40], // tunable: intra_session_glucose (DgduFOBCNaG)
  periFatMaxG: 4.8, // tunable: low_fat_peri_workout / post_session_starch (DUeVdsECNsf, DTWJD1UjajW)
  starchMealFatMaxG: 7.8, // tunable: no_carbs_with_fat_randle, lean protein with the starch (DTWJD1UjajW)
  fatMealCarbMaxG: 9.5, // tunable: last_meal_protein_fat (DgNuqHwEfxF)
  lastMealCarbMaxG: 19.5, // tunable: last_meal_carb_cap_g 20 (DgNuqHwEfxF)
  bedProteinG: [40.5, 44.5], // tunable: casein_before_bed, 40 g (DKnP-YiNfeG)
  feedingMinProteinG: 26, // tunable: protein_spread, 30-40 g a feeding (DTOYRhTjcDn)
  feedingMinLeucineG: 2.6, // tunable: protein_spread, 2.5-3 g (DgQz7K2CAJJ)
  slotProteinCapsG: [54.5, 70, 95], // tunable: four feedings of 35 g beat two of 70 g (DgQz7K2CAJJ slide 7); relaxed in order only when the target needs it
  // TNF (Protein & Nutrition for Hypertrophy): total daily protein dominates and nothing is gained
  // above the anchor, so protein over the anchor is capped and priced above extra fat.
  proteinCeilingPct: 1.1, // tunable
  proteinOverPenalty: 0.03, // tunable: $ per g over the anchor; leftover kcal go to carbs, then fat
  fatOverPenalty: 0.01, // tunable: $ per g over the fat ceiling, only when carbs are capped out
  bottleCeilPct: 1.25, // tunable: run bottle = rule dose (intraRunCarbsG) up to +25%, never cheap filler
  slotKcalMax: 995, // tunable: practical single-meal size (Nolan)
  // Rice and potatoes each sit in ONE meal, so this is both the per-meal and the daily cap per
  // food. 700 g cooked is a 3000+ kcal bulker's portion (Nolan); AV's own post-workout figure is
  // smaller, 100-200 g (DTL5MyUCM8E slide 7). Lower it only if the day can still reach 98% kcal.
  starchCapG: 700, // tunable
  minStarchG: 150, // tunable: carb_sources, a real serving (DXNUR3qDTAd)
  starchMealCarbMinG: 40, // tunable: post_session_starch dose at the starch meal (DTWJD1UjajW)
  kcalPenalty: 0.05, // $ per kcal off target: dominates any food cost, so the target wins
  carbPenalty: 0.02, // $ per g under carbs_phase_based min_carbs_g (De-frr9CIWu)
};

/**
 * Menu-path planner: whey pre-lift, dextrose intra-lift, rice + egg whites post-lift,
 * one protein-and-fat meal and one potato + chicken meal (order by schedule, see
 * mealSlots), run bottle on a qualifying run, Greek yogurt pre-bed. Returns plan
 * items (optimizeCore shape) or null when the menu cannot hold the structure.
 */
// Red meat anchors the fat meal (Nolan 2026-12-14: butter, the cheapest fat, was
// crowding beef out entirely). Dropped to 0 only when the day can't fit it.
const BEEF_FLOOR_G = 150; // tunable

function planAvDay({ calorieTarget, proteinTarget, fatTarget, schedule, byFood, aggressiveCut = false, beefFloorG = BEEF_FLOOR_G }) {
  // Post-lift starch: cream of rice when it's on the menu (Nolan hates rice), else white rice.
  // AV starch bounds are in cooked-rice grams, so scale them by carb density.
  const RICE = "White Rice (Cooked)";
  const starchFood = byFood["Cream of Rice (Dry)"] ? "Cream of Rice (Dry)" : RICE;
  const need = [starchFood, "Egg Whites", "Potatoes", "Chicken Breast", "Beef 85/15", "Eggs", "Butter", "Greek Yogurt"];
  if (!calorieTarget || !proteinTarget || !fatTarget || need.some((f) => !byFood[f])) return null;
  const { fat: fatSlot, starch: starchSlot } = mealSlots(schedule);
  const fixed = Object.fromEntries(FIXED_ITEMS.map((f) => [f.food, f]));
  const whey = fixed[WHEY];
  const dex = fixed["Nutricost Dextrose"];
  const wheyHi = Math.min(AV.preLiftProteinG[1] / whey.per100g.p, AV.preLiftCarbMaxG / whey.per100g.c, AV.preLiftFatMaxG / whey.per100g.f);
  const v = (item, slot, lo, hi) => ({ item, slot, lo, hi });
  const cap = (f) => Math.min(AV.starchCapG, byFood[f].max) / 100;
  const dexSlot = slotForRow({ food: dex.food }, schedule);
  // An aggressive cut keeps the structure but lets the starches go to zero (carbs are workout fuel only).
  const riceLo = aggressiveCut ? 0 : AV.minStarchG / 100;
  const riceScale = starchFood === RICE ? 1 : 28.2 / byFood[starchFood].per100g.c; // cooked-rice carbs per 100 g
  // post_session_starch: at least ~40 g starch carbs at the starch meal (the STRONG rule's dose). tunable
  const potatoLo = aggressiveCut ? 0 : Math.max(AV.minStarchG, Math.ceil((AV.starchMealCarbMinG / byFood["Potatoes"].per100g.c) * 100)) / 100;
  const base = [
    v({ ...whey, fixed: true }, "pre_lift", AV.preLiftProteinG[0] / whey.per100g.p, wheyHi),
    v({ ...dex, fixed: true }, dexSlot, AV.intraLiftDexG[0] / 100, (dexSlot === "intra_lift" ? AV.intraLiftDexG[1] : AV.intraLiftDexG[0]) / 100),
    // Post-lift starch: cream of rice (or rice) and potatoes compete on quality-weighted cost;
    // a carb floor below keeps a real serving (Nolan 2026-12-13: optimize cost, potatoes may win).
    v(byFood[starchFood], "post_lift", 0, starchFood === RICE ? cap(RICE) : (Math.min(AV.starchCapG, 900) / 100) * riceScale),
    v({ ...byFood["Potatoes"], meal: "breakfast", timing: "post" }, "post_lift", 0, cap("Potatoes")),
    v(byFood["Egg Whites"], "post_lift", 0, byFood["Egg Whites"].max / 100),
    v(byFood["Beef 85/15"], fatSlot, Math.min(beefFloorG, byFood["Beef 85/15"].max) / 100, byFood["Beef 85/15"].max / 100),
    v(byFood["Butter"], fatSlot, 0, byFood["Butter"].max / 100),
    v(byFood["Potatoes"], starchSlot, potatoLo, cap("Potatoes")),
    v(byFood["Chicken Breast"], starchSlot, byFood["Chicken Breast"].minServe / 100, byFood["Chicken Breast"].max / 100),
    v(byFood["Greek Yogurt"], "pre_bed", AV.bedProteinG[0] / byFood["Greek Yogurt"].per100g.p, AV.bedProteinG[1] / byFood["Greek Yogurt"].per100g.p),
  ];
  // Optional menu foods (2026-12-13, quality tiers): chosen by quality-weighted cost, never forced.
  // Bananas may join the low-fat post-lift meal, ranked behind rice via fruit_post_lift_penalty
  // (starch_over_fruit_training, SOFT); raisins and oranges go with the starch meal; liver and
  // tomato paste go in the fat meal (Ara: liver in ground beef, tomato paste with fat).
  const fruitPen = RULE_BY_ID.starch_over_fruit_training.tunable.fruit_post_lift_penalty;
  const optional = [["Bananas", "post_lift", fruitPen], ["Raisins", starchSlot, 1], ["Oranges", starchSlot, 1], ["Beef Liver", fatSlot, 1], ["Tomato Paste", fatSlot, 1]];
  // Liver rides with the beef floor (Ara: liver mixed into ground beef), up to its cap.
  const optLo = (f) => (f === "Beef Liver" && beefFloorG > 0 ? byFood[f].max / 100 : 0);
  for (const [f, slot, pen] of optional) if (byFood[f]) base.push({ ...v({ ...byFood[f], ...(slot === "post_lift" ? { meal: "breakfast", timing: "post" } : {}) }, slot, optLo(f), byFood[f].max / 100), pen });
  const bottle = byFood["Dextrose (Run Bottle)"];
  if (bottle && intraRunQualifies(schedule)) {
    const lo = Math.ceil((intraRunCarbsG(schedule.runMinutes) / bottle.per100g.c) * 100) / 100;
    const hi = Math.min(bottle.max / 100, Math.floor(lo * AV.bottleCeilPct * 100) / 100);
    base.push(v(bottle, "intra_run", Math.min(lo, hi), hi));
  }
  const fatHi = fatTarget * (1 + FAT_CEILING_PCT);
  const minCarbs = RULE_BY_ID.carbs_phase_based.tunable.min_carbs_g;
  const feedings = ["pre_lift", "post_lift", fatSlot, starchSlot, "pre_bed"];

  const solveFor = (eggsG, pCap) => {
    const vars = [...base, v(byFood["Eggs"], fatSlot, eggsG / 100, eggsG / 100)];
    const n = vars.length;
    // extra columns: kcal under, kcal over, carbs under, protein over anchor, fat over ceiling
    const c = [...vars.map((x) => rankCost100(x.item) * (x.pen || 1)), AV.kcalPenalty, AV.kcalPenalty, aggressiveCut ? 0 : AV.carbPenalty, AV.proteinOverPenalty, AV.fatOverPenalty];
    const row = (fn) => [...vars.map(fn), 0, 0, 0, 0, 0];
    const rows = [];
    vars.forEach((x, i) => {
      rows.push({ a: row((_, j) => (j === i ? 1 : 0)), op: ">=", b: x.lo });
      rows.push({ a: row((_, j) => (j === i ? 1 : 0)), op: "<=", b: x.hi });
    });
    const inSlot = (slot, fn) => row((x) => (x.slot === slot ? fn(x.item) : 0));
    const slots = [...new Set(vars.map((x) => x.slot))];
    for (const s of slots) {
      rows.push({ a: inSlot(s, (it) => it.per100g.p), op: "<=", b: pCap });
      rows.push({ a: inSlot(s, (it) => it.per100g.cal), op: "<=", b: AV.slotKcalMax });
    }
    for (const s of feedings) {
      rows.push({ a: inSlot(s, (it) => it.per100g.p), op: ">=", b: AV.feedingMinProteinG });
      rows.push({ a: inSlot(s, (it) => it.per100g.p * (it.leucinePct ?? DEFAULT_LEUCINE_PCT)), op: ">=", b: AV.feedingMinLeucineG });
    }
    for (const s of ["intra_lift", "post_lift", "intra_run"]) rows.push({ a: inSlot(s, (it) => it.per100g.f), op: "<=", b: AV.periFatMaxG });
    rows.push({ a: inSlot(starchSlot, (it) => it.per100g.f), op: "<=", b: AV.starchMealFatMaxG });
    rows.push({ a: inSlot(fatSlot, (it) => it.per100g.c), op: "<=", b: AV.fatMealCarbMaxG });
    rows.push({ a: inSlot("pre_bed", (it) => it.per100g.c), op: "<=", b: AV.lastMealCarbMaxG });
    // post_session_starch: post-lift starch carbs at least one real cooked-rice serving's worth.
    // Potatoes across both meals stay under one day's starch cap.
    rows.push({ a: row((x) => (x.item.food === "Potatoes" ? 1 : 0)), op: "<=", b: cap("Potatoes") });
    if (!aggressiveCut) rows.push({ a: inSlot("post_lift", (it) => (it.food === starchFood || it.food === "Potatoes" ? it.per100g.c : 0)), op: ">=", b: riceLo * 100 * 0.282 });
    const tot = (k) => row((x) => x.item.per100g[k]);
    rows.push({ a: [...vars.map((x) => x.item.per100g.cal), 1, -1, 0, 0, 0], op: "=", b: calorieTarget });
    rows.push({ a: tot("p"), op: ">=", b: proteinTarget });
    rows.push({ a: tot("f"), op: ">=", b: fatTarget });
    rows.push({ a: [...vars.map((x) => x.item.per100g.p), 0, 0, 0, -1, 0], op: "<=", b: proteinTarget });
    rows.push({ a: tot("p"), op: "<=", b: proteinTarget * AV.proteinCeilingPct });
    rows.push({ a: [...vars.map((x) => x.item.per100g.f), 0, 0, 0, 0, -1], op: "<=", b: fatHi });
    rows.push({ a: [...vars.map((x) => x.item.per100g.c), 0, 0, 1, 0, 0], op: ">=", b: minCarbs });
    const x = lpMin(c, rows);
    if (!x) return null;
    const obj = c.reduce((s, ci, i) => s + ci * x[i], 0);
    return { vars, x: x.slice(0, n), under: x[n], over: x[n + 1], obj };
  };

  // Eggs come in whole units; the usual 3 first (MENU_TUNING), then the neighbours.
  const eggOptions = [150, 100, 200, 50, 0]; // tunable
  for (const [ci, pCap] of AV.slotProteinCapsG.entries()) {
    let best = null;
    for (const e of eggOptions) {
      const r = solveFor(e, pCap);
      if (r && (!best || r.obj < best.obj - 1e-9)) best = r;
    }
    // Accept this spread cap when it lands within the 2% under-target band of the raw target.
    if (!best || best.under > calorieTarget * 0.045) continue;
    const plan = best.vars
      .map((x, i) => ({
        ...x.item,
        // Two-meal foods are written as lunch/dinner + anytime so slotForRow maps a saved row back.
        ...((FAT_MEAL_FOODS.has(x.item.food) || STARCH_MEAL_FOODS.has(x.item.food)) && x.slot !== "post_lift"
          ? { meal: x.slot === "midday" ? "lunch" : "dinner", timing: "anytime" }
          : {}),
        portion: Math.round(best.x[i] * 100) / 100,
      }))
      .filter((it) => it.portion > 0);
    if (best.over > 50) plan.calorieOverage = Math.round(best.over);
    if (ci > 0) {
      plan.proteinSpreadShortfall =
        `Protein target ${Math.round(proteinTarget)} g does not fit in feedings of ${AV.slotProteinCapsG[0]} g; ` +
        `largest feeding allowed up to ${pCap} g (AV protein_spread, DgQz7K2CAJJ).`;
    }
    return plan;
  }
  return null;
}

// Why for a planner row: the AV rule and post behind its slot.
function avWhyFor(item, slot, schedule) {
  const R = (rule, text) => ({ tier: RULE_BY_ID[rule].tier, rule, text });
  const food = item.food;
  if (slot === "pre_lift") return R("protein_only_preworkout", "Whey only before the lift: protein, no carbs, no fat (AV DTL5MyUCM8E).");
  if (slot === "intra_lift") return R("intra_session_glucose", "Glucose during the fasted lift, after the first heavy sets (AV DgduFOBCNaG).");
  if (slot === "intra_run") return R("intra_session_glucose", "Glucose in the bottle during the run (AV DgduFOBCNaG).");
  if (slot === "post_lift") {
    if (food === "Potatoes" && slot === "post_lift") return R("post_session_starch", "Potatoes after the lift: low-fat starch (AV DTWJD1UjajW).");
    if (food === "Cream of Rice (Dry)") return R("post_session_starch", "Cream of rice after the lift: fast, low-fat carbs (AV DTWJD1UjajW).");
    if (food === "White Rice (Cooked)") return R("post_session_starch", "White rice after the lift: fast, low-fat carbs (AV DTWJD1UjajW).");
    return R("post_session_starch", "Low-fat food after the lift so the rice refills glycogen fast (AV DTWJD1UjajW).");
  }
  if (slot === "pre_bed") return R("casein_before_bed", "Casein-rich Greek yogurt before bed for overnight protein (AV DKnP-YiNfeG).");
  const { fat, starch } = mealSlots(schedule);
  if (slot === starch) {
    if (food === "Potatoes") {
      if (hasRun(schedule) && postCarbsActive(schedule)) {
        return R("post_session_starch", `Starch after the run to refuel; next session in ${schedule.nextSessionGapH} h (AV DTWJD1UjajW).`);
      }
      return R("carb_sources", hasRun(schedule)
        ? "Well-cooked potatoes with lean protein (AV DXNUR3qDTAd)."
        : "Second starch meal after training: potatoes with lean protein (AV DXNUR3qDTAd).");
    }
    return R("no_carbs_with_fat_randle", "Lean protein beside the starch so fat stays low (Randle, AV DTWJD1UjajW).");
  }
  if (slot === fat) {
    return slot === "dinner"
      ? R("last_meal_protein_fat", "Last meal is protein and fat; carbs stay around training (AV DgNuqHwEfxF).")
      : R("no_carbs_with_fat_randle", "Protein and fat with no starch, kept apart from the carbs (Randle, AV DTWJD1UjajW).");
  }
  return R("macro_targets", "Fills the day's calorie and macro targets.");
}

/**
 * Cheapest plan that hits the targets. With `schedule`, foods are steered into
 * slots: STRONG rules (fasted intra-lift dextrose, intra-run carbs, post-run
 * starch) and SOFT rules (casein pre-bed; peri-workout fat and protein spread
 * hold by the slot table) are added as per-food minimums. HARD macro targets win:
 * a SOFT rule that breaks them is dropped; `relaxed` lists the SOFT rules the
 * final plan does not satisfy.
 * Without `schedule` the legacy plan is returned, slotted with DEFAULT_SCHEDULE.
 */
// ─── Rule checker (Nolan 2026-12-13) ───────────────────────────────────────────
// Lists every HARD or STRONG rule (fuelSlots RULES) a generated training day breaks,
// so a plan that needs hand fixes fails a test instead of reaching him. SOFT rules
// are reported separately as plan.relaxed. Returns [{ id, detail }].
const SEED_OILS = /canola|soybean|vegetable oil|sunflower|safflower|corn oil|cottonseed|grapeseed/i;
const NOT_COMPLETE_PROTEIN = /collagen|gelatin/i;
export function planRuleViolations(plan, { schedule = DEFAULT_SCHEDULE, proteinTarget = null } = {}) {
  const out = [];
  const sum = (rows, k) => rows.reduce((s, it) => s + it.per100g[k] * it.portion, 0);
  const inSlot = (slot) => plan.filter((it) => it.slot === slot);
  const tol = RULE_BY_ID.macro_targets.tunable.buffer_pct / 100;
  if (proteinTarget) {
    const p = sum(plan.filter((it) => !NOT_COMPLETE_PROTEIN.test(it.food)), "p");
    if (p < proteinTarget * (1 - tol)) out.push({ id: "protein_total_first", detail: `${Math.round(p)} g complete protein vs ${proteinTarget} g` });
  }
  const pre = inSlot("pre_lift");
  if (sum(pre, "c") > 5 || sum(pre, "f") > 5) out.push({ id: "protein_only_preworkout", detail: "carbs or fat before the lift" });
  if (schedule.fasted && schedule.liftTime && sum(inSlot("intra_lift"), "c") <= 0) {
    out.push({ id: "intra_session_glucose", detail: "no glucose during a fasted lift" });
  }
  if (intraRunQualifies(schedule) && sum(inSlot("intra_run"), "c") <= 0) {
    out.push({ id: "intra_session_glucose", detail: "no run bottle on a long or hard run" });
  }
  if (postCarbsActive(schedule)) {
    if (sum(inSlot("post_lift"), "c") < 30) out.push({ id: "post_session_starch", detail: "no starch after the lift" });
    if (hasRun(schedule) && sum(inSlot("dinner"), "c") < 30) out.push({ id: "post_session_starch", detail: "no starch after the run" });
  }
  const bedCasein = inSlot("pre_bed").filter((it) => (it.caseinShare || 0) >= 0.5).reduce((s, it) => s + it.per100g.p * it.portion, 0);
  if (bedCasein < RULE_BY_ID.casein_before_bed.tunable.min_protein_g - 1) {
    out.push({ id: "casein_before_bed", detail: `${Math.round(bedCasein)} g casein protein at bed` });
  }
  const r = RULE_BY_ID.no_carbs_with_fat_randle.tunable;
  for (const slot of new Set(plan.map((it) => it.slot))) {
    const rows = inSlot(slot);
    if (sum(rows, "c") >= r.big_carb_g && sum(rows, "f") >= r.big_fat_g) {
      out.push({ id: "no_carbs_with_fat_randle", detail: `${slot}: ${Math.round(sum(rows, "c"))} g carbs with ${Math.round(sum(rows, "f"))} g fat` });
    }
  }
  if (plan.some((it) => SEED_OILS.test(it.food))) out.push({ id: "fat_floor_quality", detail: "seed oil in the plan" });
  return out;
}

export function optimizeDay({ schedule = null, softRules = true, ...args } = {}) {
  if (!schedule) {
    const plan = attachSlots(optimizeCore(args), DEFAULT_SCHEDULE);
    plan.relaxed = [];
    return plan;
  }
  const sch = { ...DEFAULT_SCHEDULE, ...schedule };
  const excluded = new Set([...(args.excludeFoods || []), ...(args.restrictToMenu === false ? [] : DISLIKED_FOODS)]);
  const menu = FOOD_CATALOG.filter((f) => !excluded.has(f.food) && (args.restrictToMenu !== false || !f.menuOnly)).map((f) => (args.restrictToMenu === false ? f : { ...f, ...MENU_TUNING[f.food] }));
  const byFood = Object.fromEntries(menu.map((f) => [f.food, f]));
  // AV menu path: the fixed meal structure solved exactly (planAvDay). Hand swaps, forced
  // minimums keep the greedy optimizer below. Rest days use it too (Nolan 2026-12-14:
  // the old rest-day path put bananas on the list and dropped liver and butter).
  const noExtras = !(args.extraFoods || []).length && !Object.keys(args.foodMins || {}).length;
  if (args.restrictToMenu !== false && noExtras) {
    const avArgs = { calorieTarget: args.calorieTarget, proteinTarget: args.proteinTarget, fatTarget: args.fatTarget, schedule: sch, byFood, aggressiveCut: !!args.aggressiveCut };
    const av = planAvDay(avArgs) || planAvDay({ ...avArgs, beefFloorG: 0 });
    if (av) {
      for (const it of av) it.slot = slotForRow(it, sch);
      for (const it of av) it.why = avWhyFor(it, it.slot, sch);
      av.relaxed = unmetSoftRules(av, softRules);
      return av;
    }
  }
  const cheapest = (list, key) =>
    list.filter((f) => f.per100g[key] > 0).sort((a, b) => rankCost100(a) / a.per100g[key] - rankCost100(b) / b.per100g[key])[0];
  const gramsFor = (f, need, key) => Math.max(f.minServe || 0, Math.ceil((need / f.per100g[key]) * 100));

  const strongMins = {};
  const trainingDay = args.trainingDay !== false;
  if (trainingDay && intraRunQualifies(sch)) {
    // AV intra_session_glucose (DgduFOBCNaG): glucose in the bottle first; honey/raisins only off-menu.
    const f = cheapest(["Dextrose (Run Bottle)", "Raisins", "Honey"].map((n) => byFood[n]).filter(Boolean), "c");
    if (f) strongMins[f.food] = Math.min(f.max, gramsFor(f, intraRunCarbsG(sch.runMinutes), "c"));
  }
  if (trainingDay && hasRun(sch) && postCarbsActive(sch)) {
    const f = cheapest([...STARCHES].map((n) => byFood[n]).filter(Boolean), "c");
    if (f) strongMins[f.food] = Math.min(f.max, gramsFor(f, 40, "c")); // tunable
    const pr = cheapest(menu.filter((x) => FOOD_SLOT[x.food] === "dinner" && x.per100g.p >= 10), "p");
    // AV protein_spread (DTOYRhTjcDn): the post-run meal is a full ~35 g protein feeding.
    if (pr) strongMins[pr.food] = Math.min(pr.max, gramsFor(pr, 35, "p")); // tunable
  }
  if (args.restrictToMenu !== false && !args.aggressiveCut) {
    // Nolan's usual portions (MENU_TUNING mins) are floors the plan keeps; a cut has no room for them.
    for (const [food, t] of Object.entries(MENU_TUNING)) {
      if (t.min && byFood[food]) strongMins[food] = Math.max(strongMins[food] || 0, Math.min(t.min, byFood[food].max));
    }
  }

  // SOFT rules that need a minimum, in the order they relax (weakest first).
  const soft = [];
  if (softRules) {
    const minP = RULE_BY_ID.casein_before_bed.tunable.min_protein_g;
    const casein = menu.filter((f) => (f.caseinShare || 0) >= 0.5 && (f.max * f.per100g.p) / 100 >= minP);
    const f = cheapest(casein, "p");
    soft.push({ id: "casein_before_bed", mins: f ? { [f.food]: gramsFor(f, minP, "p") } : null });
  }

  const merge = (...ms) => {
    const out = { ...(args.foodMins || {}) };
    for (const m of ms) for (const [k, v] of Object.entries(m || {})) out[k] = Math.max(out[k] || 0, v);
    return out;
  };
  const run = (mins) => optimizeCore({ ...args, foodMins: mins, fatCeilingPct: FAT_CEILING_PCT });

  let active = soft.filter((r) => r.mins);
  let plan = run(merge(strongMins, ...active.map((r) => r.mins)));
  while (active.length && !hardOk(plan, args)) {
    active.shift();
    plan = run(merge(strongMins, ...active.map((r) => r.mins)));
  }
  attachSlots(plan, sch);
  plan.relaxed = unmetSoftRules(plan, softRules);
  return plan;
}

// Full day → array of food_entries rows for `date`: the cheapest food mix that
// hits the engine's targets, fixed staples included. This is the "approve the
// plan → write the day into the log" payload; rows are flagged planned:true.
export function buildDayEntries({ restrictToMenu = true, date, trainingDay = true, calorieTarget, proteinTarget = null, proteinFloor = null, fatTarget = null, aggressiveCut = false, foodMins = {}, excludeFoods = [], extraFoods = [], floorBufferPct = FLOOR_BUFFER_PCT, schedule = null, softRules = true } = {}) {
  // Buffer the floor, not the ceiling: calories/protein get a small margin above
  // the engine's number; the fat floor and hard protein floor stay exact (those
  // are already conservative "don't dip below this" numbers, not targets to pad).
  const bufferedCalorieTarget = calorieTarget ? Math.round(calorieTarget * (1 + floorBufferPct)) : calorieTarget;
  const bufferedProteinTarget = proteinTarget ? Math.round(proteinTarget * (1 + floorBufferPct)) : proteinTarget;
  const plan = optimizeDay({ calorieTarget: bufferedCalorieTarget, proteinTarget: bufferedProteinTarget, proteinFloor, fatTarget, trainingDay, aggressiveCut, foodMins, excludeFoods, extraFoods, schedule, softRules, restrictToMenu });
  const rows = plan.map((it) => ({ ...scaleItem(it, { date }), slot: it.slot, why: it.why }));
  rows.relaxed = plan.relaxed || [];
  // Carry the optimizer's warning flags through so the UI can surface them.
  if (plan.proteinShortfall) rows.proteinShortfall = plan.proteinShortfall;
  if (plan.proteinEased) rows.proteinEased = plan.proteinEased;
  if (plan.calorieOverage) rows.calorieOverage = plan.calorieOverage;
  if (plan.proteinSpreadShortfall) rows.proteinSpreadShortfall = plan.proteinSpreadShortfall;
  return rows;
}

// Estimated grocery cost of generated rows, in dollars.
export function entriesCost(entryRows) {
  return entryRows.reduce((s, e) => {
    const u = PURCHASE_BY_FOOD[e.food_name];
    if (!u) return s;
    return s + (e.serving_size / u.gramsPerUnit) * u.price;
  }, 0);
}

// How many rows entriesCost had no pricing for. A hand-swapped food has no
// purchase row, so the day's cost silently understates — the UI marks the number
// approximate rather than showing a total that looks like it dropped.
export function entriesUnpriced(entryRows) {
  return entryRows.filter((e) => !PURCHASE_BY_FOOD[e.food_name]).length;
}

// ─── Shopping list ───────────────────────────────────────────────────────────
// Roll generated plan rows up into a shopping list: total grams of each food
// across the planned days → number of purchase units to buy (rounded up) +
// estimated cost. Takes the SAME entry rows that approval writes to the log,
// so what you buy is exactly what you'll be checking off.
export function buildShoppingList(entryRows) {
  const grams = {};
  for (const e of entryRows) {
    grams[e.food_name] = (grams[e.food_name] || 0) + e.serving_size;
  }
  const items = Object.entries(grams)
    .map(([food, g]) => {
      const u = PURCHASE_BY_FOOD[food];
      if (!u) return { food, grams: Math.round(g), units: null, unitLabel: "g", cost: null };
      const units = Math.ceil(g / u.gramsPerUnit);
      // Cost is AMORTIZED to the grams actually eaten this week (g/unit × price),
      // not the shelf price of the units bought — a 5 lb whey tub lasts ~10 weeks
      // and would otherwise swamp the weekly number. `units` is still what to
      // grab at the store when the pantry runs out. Round to cents, not dimes —
      // cheap items like pasta otherwise display as $0.00.
      const cents = (n) => Math.round(n * 100) / 100;
      return { food, grams: Math.round(g), units, unitLabel: u.label, cost: cents((g / u.gramsPerUnit) * u.price) };
    })
    .sort((a, b) => (b.cost || 0) - (a.cost || 0));
  const totalCost = Math.round(items.reduce((s, i) => s + (i.cost || 0), 0) * 100) / 100;
  return { items, totalCost };
}
