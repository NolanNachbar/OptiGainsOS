"""AV carb-window routing in engine/fuel_timing.carb_windows (2026-12-09).

Aesthetic Villain: protein before training, glucose WITH you during, starch
AFTER (DgduFOBCNaG, DgQz7K2CAJJ, DWZ6fNHCIOB, DTL5MyUCM8E; avProtocol ids
protein_only_preworkout, glucose_during_training, post_workout_fast_low_fat_carbs).
The old split put 55% of the day's carbs Pre-lift. Shape stays a list of
{label, pct, grams}, pct summing to 1, labels from src/config/fuelSlots.js.

Run from scripts/: python test_av_carb_windows.py  (exit 0 on pass)
"""
import datetime
import inspect
import sys

from engine import fuel_timing as ft

FAILS = []
SLOT_LABELS = {"Pre-lift", "Intra-lift", "Post-lift", "Midday", "Afternoon",
               "Intra-run", "Dinner", "Pre-bed"}


def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))
    if not cond:
        FAILS.append(name)


TODAY = datetime.date(2026, 12, 9)
TOM = TODAY + datetime.timedelta(days=1)
LIFT = {"sets": 4, "time_of_day": "am"}
RUN_HARD = {"duration_minutes": 40, "time_of_day": "pm", "activity_type": "run", "run_type": "threshold", "zone": "Z3-Z4"}
RUN_EASY = {"duration_minutes": 40, "time_of_day": "pm", "activity_type": "run", "run_type": "easy", "zone": "Z2"}
RUN_LONG = {"duration_minutes": 75, "time_of_day": "pm", "activity_type": "run", "run_type": "long", "zone": "Z2"}


def row(d, ex, cardio):
    return {"scheduled_date": d.isoformat(), "exercises": ex, "cardio_sessions": cardio}


def win(ex, cardio, profile=None, target=350, tomorrow=None):
    rows = [row(TODAY, ex, cardio)]
    if tomorrow:
        rows.append(row(TOM, tomorrow, []))
    return ft.carb_windows(rows, TODAY, profile or {}, target)


def by(ws):
    return {w["label"]: w for w in ws}


def shape_ok(name, ws, target):
    check(f"{name}: list of label/pct/grams", all(set(w) >= {"label", "pct", "grams"} for w in ws))
    check(f"{name}: pct sums to 1", abs(sum(w["pct"] for w in ws) - 1.0) < 1e-9, sum(w["pct"] for w in ws))
    check(f"{name}: grams sum to the carb target", sum(w["grams"] for w in ws) == target,
          sum(w["grams"] for w in ws))
    check(f"{name}: labels are app slot labels", all(w["label"] in SLOT_LABELS for w in ws),
          [w["label"] for w in ws])
    check(f"{name}: labels unique", len({w["label"] for w in ws}) == len(ws))
    check(f"{name}: no carbs pre-lift", by(ws).get("Pre-lift", {"grams": 0})["grams"] == 0)


# (b) fasted 06:00 lift, no run
b = win([LIFT], [])
shape_ok("fasted lift no run", b, 350)
bb = by(b)
check("fasted lift gets an intra-lift glucose dose 25..40 g",
      25 <= bb.get("Intra-lift", {}).get("grams", 0) <= 40, b)
check("post-lift is the biggest starch window", bb["Post-lift"]["grams"] == max(w["grams"] for w in b), b)
check("no-run day allows a midday second starch window", "Midday" in bb, b)
check("intra dose is a small share, not the old 55% pre-load",
      bb["Intra-lift"]["pct"] < 0.2)

# fed (non-fasted) short lift: no intra glucose
fed = win([LIFT], [], profile={"lift_fasted": False})
shape_ok("fed lift", fed, 350)
check("fed short lift: no intra-lift dose", "Intra-lift" not in by(fed), fed)

# (a) fasted lift + hard run 17:30
a = win([LIFT], [RUN_HARD])
shape_ok("fasted lift + hard run", a, 350)
ab = by(a)
check("hard run qualifies for intra-run carbs", ab.get("Intra-run", {}).get("grams", 0) >= 25, a)
check("post-run window exists (Dinner slot)", "Dinner" in ab, a)
check("intra-lift dose present", 25 <= ab.get("Intra-lift", {}).get("grams", 0) <= 40, a)
check("windows ordered by clock", [w["label"] for w in a] == ["Intra-lift", "Post-lift", "Intra-run", "Dinner"],
      [w["label"] for w in a])

easy = win([LIFT], [RUN_EASY])
check("short easy run: no intra-run dose", "Intra-run" not in by(easy), easy)
check("short easy run still gets a post-run window", "Dinner" in by(easy), easy)
long_ = win([LIFT], [RUN_LONG])
check("long run (>=60 min) qualifies for intra-run", "Intra-run" in by(long_), long_)
check("longer run gets a bigger intra dose than a 40 min one",
      by(long_)["Intra-run"]["grams"] >= by(a)["Intra-run"]["grams"])

# back-to-back demand shifts carbs to the final window
tom = win([LIFT], [RUN_HARD], tomorrow=[LIFT])
check("tomorrow trains: final window gets more", tom[-1]["grams"] > a[-1]["grams"], (tom[-1], a[-1]))

# rest day / no target
check("rest day: no windows", win([], []) == [] and win([{"sets": 0}], []) == [])
check("no carb target: no windows", win([LIFT], [], target=0) == [] and win([LIFT], [], target=None) == [])

# small target never over-allocates doses
small = win([LIFT], [RUN_LONG], target=60)
shape_ok("small target", small, 60)
check("small target: every window non-negative", all(w["grams"] >= 0 for w in small))

# noon lift: the second starch window lands ~16:00, so it must not be "Pre-bed"
noon = win([LIFT], [], profile={"lift_time": "12:00", "lift_fasted": False})
shape_ok("noon lift", noon, 350)
check("noon lift: second window is not Pre-bed", noon[-1]["label"] != "Pre-bed", noon)
check("noon lift: second window is Afternoon/Dinner", noon[-1]["label"] in ("Afternoon", "Dinner"), noon)
late = win([LIFT], [], profile={"lift_time": "18:00"})
check("18:00 lift: second window is Pre-bed (22:00)", late[-1]["label"] == "Pre-bed", late)

src = inspect.getsource(ft)
for pid in ("DgduFOBCNaG", "DgQz7K2CAJJ", "DTL5MyUCM8E", "DWZ6fNHCIOB"):
    check(f"cites {pid}", pid in src)
check("dose constants tunable", "INTRA_LIFT_GLUCOSE_G" in src and "# tunable" in src)

print(f"\n{len(FAILS)} failing" if FAILS else "\nall passed")
sys.exit(1 if FAILS else 0)
