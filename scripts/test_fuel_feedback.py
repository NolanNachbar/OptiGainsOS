#!/usr/bin/env python3
"""Fixtures for scripts/engine/fuel_feedback.py (FuelFeedback typedef in
src/config/fuelSlots.js). Pure functions only: no .env, no network.

Run: python3 scripts/test_fuel_feedback.py
"""
import datetime
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from engine import fuel_feedback as ff  # noqa: E402

FAILS = []


def check(name, cond, detail=""):
    if cond:
        print(f"  ok   {name}")
    else:
        print(f"  FAIL {name} {detail}")
        FAILS.append(name)


def _day(i):
    return (datetime.date(2026, 10, 1) + datetime.timedelta(days=i)).isoformat()


def _log(date, reps):
    return {"log_date": date, "exercises": [
        {"name": "Bench Press", "sets": [{"weight": 225, "reps": r} for r in reps]}]}


def _food(date, carbs, tag="intra"):
    return {"date": date, "tag": tag, "carbs_grams": carbs, "planned": False}


def _run(date, speed, hr):
    return {"activity_date": date, "activity_type": "running",
            "avg_speed_mps": speed, "avg_hr": hr, "duration_seconds": 2700}


def build(n_with, n_without):
    logs, foods, runs = [], [], []
    for i in range(n_with):
        d = _day(i)
        logs.append(_log(d, [10, 10, 9]))          # 10% drop
        foods.append(_food(d, 30))
        runs.append(_run(d, 3.0, 150))
    for j in range(n_without):
        d = _day(100 + j)
        logs.append(_log(d, [10, 9, 8]))           # 20% drop
        runs.append(_run(d, 3.0, 160))
    return logs, foods, runs


def test_day_outcome():
    o = ff.day_outcomes([_log(_day(0), [10, 10, 8])], [_food(_day(0), 25)],
                        [_run(_day(0), 3.0, 150)])
    d = o[_day(0)]
    check("late_set_drop_pct is 20", abs(d["late_set_drop_pct"] - 20.0) < 1e-6, d)
    check("intra carbs summed", d["intra_lift_carbs_g"] == 25, d)
    check("run pace per hr", abs(d["run_pace_per_hr"] - round(3.0 * 60 / 150, 4)) < 1e-6, d)


def test_insufficient():
    logs, foods, runs = build(ff.MIN_DAYS_PER_ARM - 1, 15)
    r = ff.compute_fuel_feedback(logs, foods, runs)
    check("below threshold -> insufficient_data", r["status"] == "insufficient_data", r)
    check("counts reported", r["n_with"] == ff.MIN_DAYS_PER_ARM - 1 and r["n_without"] == 15, r)
    check("no effect reported below threshold",
          all(v is None for v in r["deltas"].values()), r)
    check("note label", r["note"] == "association, not causal", r)


def test_sufficient_deterministic():
    logs, foods, runs = build(12, 12)
    a = ff.compute_fuel_feedback(logs, foods, runs)
    b = ff.compute_fuel_feedback(list(reversed(logs)), foods, runs)
    check("above threshold -> ok", a["status"] == "ok", a)
    check("median drop delta -10", abs(a["deltas"]["late_set_drop_pct"] - (-10.0)) < 1e-6, a)
    exp = round(3.0 * 60 / 150 - 3.0 * 60 / 160, 4)
    check("run delta", abs(a["deltas"]["run_pace_per_hr"] - exp) < 1e-4, a)
    check("deterministic", a == b)
    check("note label ok", a["note"] == "association, not causal")


def test_missing_neutral():
    r = ff.compute_fuel_feedback([], [], [])
    check("empty -> insufficient", r["status"] == "insufficient_data" and r["n_with"] == 0, r)
    r2 = ff.compute_fuel_feedback(None, [{"date": None}], [{"activity_date": _day(0)}])
    check("malformed -> no raise, neutral", r2["status"] == "insufficient_data", r2)
    # a run-only day with no lift log does not count as a 'without carbs' day
    o = ff.day_outcomes([], [], [_run(_day(0), 3.0, 150)])
    check("run-only day has no lift drop", o.get(_day(0), {}).get("late_set_drop_pct") is None, o)


def test_upsert_tolerates_missing_table():
    def boom(table, row):
        raise RuntimeError('relation "public.fuel_outcomes" does not exist')
    ok = ff.write_outcome(boom, _day(0), {"late_set_drop_pct": 1.0})
    check("missing table swallowed", ok is False)
    seen = {}
    ff.write_outcome(lambda t, row: seen.update(t=t, row=row) or True, _day(0),
                     {"late_set_drop_pct": 1.0, "intra_lift_carbs_g": None, "run_pace_per_hr": None})
    check("writes fuel_outcomes", seen.get("t") == "fuel_outcomes" and seen["row"]["date"] == _day(0), seen)


# ── intra carb arm from REAL saved row shapes ────────────────────────────────
# The app saves plan rows with tag = catalog timing ('pre'/'post'/null), never
# 'intra'. Nutricost Dextrose (the intra-lift food) lands with tag 'pre'.

def _real(date, food="Nutricost Dextrose", carbs=28, tag="pre", planned=False, meal="breakfast"):
    return {"date": date, "food_name": food, "tag": tag, "carbs_grams": carbs,
            "planned": planned, "meal_type": meal}


def test_real_rows_with_arm():
    d = _day(0)
    o = ff.day_outcomes([_log(d, [10, 10, 9])], [_real(d)], [])
    check("real dextrose row (tag pre) counts as intra_lift",
          o[d]["intra_lift_carbs_g"] == 28, o)
    logs, foods, runs = [], [], []
    for i in range(ff.MIN_DAYS_PER_ARM):
        d = _day(i)
        logs.append(_log(d, [10, 10, 9]))
        foods.append(_real(d))
        foods.append(_real(d, food="Bananas", carbs=23))
    for j in range(ff.MIN_DAYS_PER_ARM):
        d = _day(100 + j)
        logs.append(_log(d, [10, 9, 8]))
        foods.append(_real(d, food="Bananas", carbs=23))   # pre, not intra
        foods.append(_real(d, planned=True))               # planned, never eaten
    r = ff.compute_fuel_feedback(logs, foods, runs)
    check("dextrose days land in the 'with' arm", r["n_with"] == ff.MIN_DAYS_PER_ARM, r)
    check("other days land in 'without'", r["n_without"] == ff.MIN_DAYS_PER_ARM, r)
    check("real rows reach status ok", r["status"] == "ok", r)


def test_planned_and_non_fasted_do_not_count():
    d = _day(0)
    o = ff.day_outcomes([_log(d, [10, 10, 9])], [_real(d, planned=True)], [])
    check("planned=true dextrose not counted", not o[d]["intra_lift_carbs_g"], o)
    o2 = ff.day_outcomes([_log(d, [10, 10, 9])], [_real(d)], [], fasted=False)
    check("non-fasted lift: dextrose is post_lift, not intra", not o2[d]["intra_lift_carbs_g"], o2)
    o3 = ff.day_outcomes([], [_real(d)], [])
    check("no lift that day: dextrose not intra", not (o3.get(d) or {}).get("intra_lift_carbs_g"), o3)
    o4 = ff.day_outcomes([_log(d, [10, 10, 9])], [_food(d, 20, tag="intra_lift")], [])
    check("legacy intra_lift tag still counts", o4[d]["intra_lift_carbs_g"] == 20, o4)


def test_intra_run_honey_raisins():
    d = _day(0)
    long_run = dict(_run(d, 3.0, 150), duration_seconds=4500)
    o = ff.day_outcomes([], [_real(d, food="Honey", carbs=25, tag="post"),
                              _real(d, food="Raisins", carbs=24, tag="post")], [long_run])
    check("honey+raisins on a >60 min run day are intra_run",
          o[d].get("intra_run_carbs_g") == 49, o)
    check("intra_run does not feed the lift arm", not o[d]["intra_lift_carbs_g"], o)
    o2 = ff.day_outcomes([], [_real(d, food="Honey", carbs=25, tag="post")], [_run(d, 3.0, 150)])
    check("honey on a 45 min run day is not intra_run", not o2[d].get("intra_run_carbs_g"), o2)


for t in [test_real_rows_with_arm, test_planned_and_non_fasted_do_not_count,
          test_intra_run_honey_raisins,
          test_day_outcome, test_insufficient, test_sufficient_deterministic,
          test_missing_neutral, test_upsert_tolerates_missing_table]:
    try:
        t()
    except Exception as e:  # a crash is a failure, not a pass
        print(f"  FAIL {t.__name__} raised {e!r}")
        FAILS.append(t.__name__)

if FAILS:
    print(f"{len(FAILS)} failure(s)")
    sys.exit(1)
print("all fuel_feedback tests passed")
