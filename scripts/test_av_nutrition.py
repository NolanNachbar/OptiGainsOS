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

print(f"\n{len(FAILS)} failing" if FAILS else "\nall passed")
sys.exit(1 if FAILS else 0)
