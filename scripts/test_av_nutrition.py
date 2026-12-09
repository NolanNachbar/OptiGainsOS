"""Aesthetic Villain nutrition rules in NutritionModulator.recommend_deficit.

Run from scripts/: python test_av_nutrition.py  (exit 0 on pass)
Posts: DVHmtOjCAND / DgV8JoVCJ5y (lean surplus), De-frr9CIWu / DXNUR3qDTAd
(carbs never cut), DWZ6fNHCIOB / DgQz7K2CAJJ (leucine per feeding).
"""
import inspect
import sys

from engine.nutrition_modulator import NutritionModulator

FAILS = []


def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond:
        FAILS.append(name)


M = 3200.0
BW = 183.0
nm = NutritionModulator(maintenance_kcal=M)
KEYS = {"maintenance_kcal", "target_deficit_ratio", "recovery_headroom", "deficit_ratio",
        "kcal_deficit", "calorie_target", "protein_g", "fat_floor_g", "carb_target_g",
        "gates", "rationale"}

# (1) lean surplus: bulk = maintenance + 100..250
bulk = nm.recommend_deficit({"phase": "bulk", "bodyweight_lb": BW})
surplus = bulk["calorie_target"] - M
check("bulk surplus in 100..250", 100 <= surplus <= 250)
check("lean surplus constants in range",
      100 <= NutritionModulator.LEAN_SURPLUS_MIN_KCAL <= NutritionModulator.LEAN_SURPLUS_MAX_KCAL <= 250)
check("bulk output keys intact", KEYS <= set(bulk))
check("bulk carbs are the remainder (>150 g)", bulk["carb_target_g"] > 150)
src = inspect.getsource(sys.modules[NutritionModulator.__module__])
check("source cites DVHmtOjCAND", "DVHmtOjCAND" in src)
check("source cites De-frr9CIWu", "De-frr9CIWu" in src)

# (2) carbs never cut on a cut
cut = nm.recommend_deficit({"phase": "cut", "bodyweight_lb": BW})
rem = (cut["calorie_target"] - cut["protein_g"] * 4 - cut["fat_floor_g"] * 9) / 4
check("cut carbs = remainder after protein + fat floor", abs(cut["carb_target_g"] - rem) <= 1)
check("cut carbs not keto (>=100 g)", cut["carb_target_g"] >= 100)
check("cut still below maintenance", cut["calorie_target"] < M)
check("no CARB_FLOOR_G_PER_DAY keto floor", not hasattr(NutritionModulator, "CARB_FLOOR_G_PER_DAY"))
cut_glyco = nm.recommend_deficit({"phase": "cut", "bodyweight_lb": BW,
                                  "glyco_today": 0.0, "glyco_week": 10.0})
check("cut rest day carbs still >=100 g", cut_glyco["carb_target_g"] >= 100)

# (3) protein feedings
for name, r in (("bulk", bulk), ("cut", cut)):
    f = r.get("protein_feedings")
    check(f"{name} has protein_feedings", isinstance(f, dict))
    if isinstance(f, dict):
        check(f"{name} 4 feedings", f.get("count") == 4)
        check(f"{name} feedings target ~35 g", f.get("target_g_per_feeding") == 35)
        check(f"{name} feedings cover the anchor, each >= 35 g",
              f.get("g_per_feeding", 0) >= 35 and abs(f["g_per_feeding"] * 4 - r["protein_g"]) <= 4)
        check(f"{name} leucine 2.5..3 g", f.get("leucine_g_min") == 2.5 and f.get("leucine_g_max") == 3.0)
maint = nm.recommend_deficit({"phase": "maintain", "bodyweight_lb": BW})
check("maintain at maintenance", maint["calorie_target"] == round(M))

# (4) gates still work
long_cut = nm.recommend_deficit({"phase": "cut", "bodyweight_lb": BW, "weeks_in_cut": 7})
check("cut_too_long gate", "cut_too_long" in long_cut["gates"])
check("cut_too_long eases toward maintenance", long_cut["calorie_target"] > cut["calorie_target"])
push = nm.recommend_deficit({"phase": "cut", "bodyweight_lb": BW, "weeks_in_cut": 7,
                             "force_full_deficit": True})
check("manual push can't beat cut_too_long", "cut_too_long" in push["gates"])
ease = nm.recommend_deficit({"phase": "cut", "bodyweight_lb": BW, "ease_today": True})
check("manual_ease gate", "manual_ease" in ease["gates"] and ease["calorie_target"] > cut["calorie_target"])
sd = nm.recommend_deficit({"phase": "cut", "bodyweight_lb": BW, "strength_min_slope": -2.0})
check("strength_dropping gate", "strength_dropping" in sd["gates"])

# (5) bulk and maintenance are FLAT (2026-12-09): no carb cycling outside the cut.
# Live bug: bulk at maintenance 2917 printed 2720 kcal on a low-glycogen day while
# the rationale claimed "maintenance plus a 175 kcal lean surplus".
nm2917 = NutritionModulator(maintenance_kcal=2917.0)
for ph, want in (("bulk", 2917 + NutritionModulator.BULK_SURPLUS_KCAL), ("maintain", 2917),
                 ("maintenance", 2917)):
    outs = [nm2917.recommend_deficit({"phase": ph, "bodyweight_lb": 188.0,
                                      "glyco_today": gt, "glyco_week": 100.0})
            for gt in (0.0, 3.0, 14.3, 30.0, 60.0)]
    check(f"{ph} calorie_target flat at {want} on every glycogen day",
          all(o["calorie_target"] == want for o in outs))
    check(f"{ph} carb_target flat on every glycogen day",
          len({o["carb_target_g"] for o in outs}) == 1)
    o = outs[0]
    rem = round((o["calorie_target"] - o["protein_g"] * 4 - o["fat_floor_g"] * 9) / 4)
    check(f"{ph} carbs are exactly the remainder", o["carb_target_g"] == rem)
    check(f"{ph} kcal_deficit consistent", o["kcal_deficit"] == round(2917 - o["calorie_target"]))
    check(f"{ph} rationale states the real target", str(o["calorie_target"]) in o["rationale"])
b = nm2917.recommend_deficit({"phase": "bulk", "bodyweight_lb": 188.0, "glyco_today": 3.0, "glyco_week": 100.0})
check("bulk at 2917 / 188 lb is 3092 on a low-glycogen day (was 2720)", b["calorie_target"] == 3092)
check("bulk kcal_deficit is the negative surplus", b["kcal_deficit"] == -175)
check("bulk output keys intact under glycogen signals", KEYS <= set(b))
# Cut keeps carb cycling (weekly total flat, hard days get more).
c_lo = nm.recommend_deficit({"phase": "cut", "bodyweight_lb": BW, "glyco_today": 3.0, "glyco_week": 100.0})
c_hi = nm.recommend_deficit({"phase": "cut", "bodyweight_lb": BW, "glyco_today": 30.0, "glyco_week": 100.0})
check("cut still carb-cycles toward hard days", c_hi["carb_target_g"] > c_lo["carb_target_g"])

print(f"\n{len(FAILS)} failing" if FAILS else "\nall passed")
sys.exit(1 if FAILS else 0)
