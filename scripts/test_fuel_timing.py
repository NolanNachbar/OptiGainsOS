#!/usr/bin/env python3
"""Tests for engine/fuel_timing.py (diet-timing goal, task engine-fuel-timing).

1. HARD: nutrition_modulator's calorie_target, protein_g and fat_floor_g are
   byte-identical to the golden JSON committed before fuel_timing existed
   (scripts/test_fuel_timing_golden.json). Regenerate only on purpose:
   `python3 scripts/test_fuel_timing.py --write-golden`.
2. fuel_timing output matches the FuelTiming typedef in src/config/fuelSlots.js.
3. Absent data gives neutral defaults, never an exception.
4. Session detection agrees with _carb_windows (same helpers, same ordering).
5. It is wired from compute_athlete_state.py (reachable, not dead).

No .env, no network: compute_athlete_state is read by AST, never imported.
Run: python3 scripts/test_fuel_timing.py
"""
import ast
import datetime
import json
import os
import re
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, _HERE)
_GOLDEN = os.path.join(_HERE, "test_fuel_timing_golden.json")
_CAS = os.path.join(_HERE, "compute_athlete_state.py")

# Modulator fixtures: cover cut / maintenance / bulk, gates, missing data.
MOD_FIXTURES = [
    {"phase": "cut", "bodyweight_lb": 190},
    {"phase": "cut", "bodyweight_lb": 190, "hrv_z": -1.5, "sleep_score": 50},
    {"phase": "cut", "bodyweight_lb": 185, "weeks_in_cut": 7},
    {"phase": "cut", "bodyweight_lb": 185, "overreaching": True, "tsb_banister": -30},
    {"phase": "cut", "bodyweight_lb": 188, "strength_min_slope": -2.0, "ease_today": True},
    {"phase": "cut", "bodyweight_lb": 188, "force_full_deficit": True},
    {"phase": "maintenance", "bodyweight_lb": 190},
    {"phase": "bulk", "bodyweight_lb": 175},
    {},
]
MAINTENANCES = [3200.0, 2900.0]
KEYS = ("calorie_target", "protein_g", "fat_floor_g")


def modulator_outputs():
    from engine.nutrition_modulator import NutritionModulator
    out = []
    for m in MAINTENANCES:
        mod = NutritionModulator(maintenance_kcal=m)
        for sig in MOD_FIXTURES:
            r = mod.recommend_deficit(dict(sig))
            out.append({"maintenance": m, "signals": sig, **{k: r.get(k) for k in KEYS}})
    return out


def test_modulator_golden():
    with open(_GOLDEN) as f:
        golden = json.load(f)
    now = json.loads(json.dumps(modulator_outputs(), sort_keys=True))
    assert json.dumps(now, sort_keys=True) == json.dumps(golden, sort_keys=True), \
        "nutrition_modulator calorie/protein/fat-floor outputs drifted from golden"


# ── fuel_timing ─────────────────────────────────────────────────────────────
TODAY = datetime.date(2026, 12, 4)
TOM = TODAY + datetime.timedelta(days=1)
HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def row(d, lifts=(), cardio=()):
    return {"scheduled_date": d.isoformat(), "exercises": list(lifts), "cardio_sessions": list(cardio)}


LIFT_AM = {"name": "Back Squat", "sets": 4, "time_of_day": "am"}
LIFT_PLAIN = {"name": "Back Squat", "sets": 4}
RUN_PM_EASY = {"activity_type": "run", "run_type": "easy", "zone": "Z2",
               "duration_minutes": 45, "time_of_day": "pm"}
RUN_PM_INTERVAL = {"activity_type": "run", "run_type": "interval", "zone": "Z4-Z5",
                   "duration_minutes": 45, "time_of_day": "pm"}
RUN_PM_LONG = {"activity_type": "run", "run_type": "long", "zone": "Z2",
               "duration_minutes": 80, "time_of_day": "pm"}


def check_shape(ft):
    for k in ("lift_time", "run_time", "run_minutes", "run_hard", "next_session_gap_h", "source"):
        assert k in ft, f"missing {k}"
    for k in ("lift_time", "run_time"):
        assert ft[k] is None or HHMM.match(ft[k]), (k, ft[k])
    assert ft["run_minutes"] is None or (isinstance(ft["run_minutes"], (int, float)) and ft["run_minutes"] > 0)
    assert isinstance(ft["run_hard"], bool)
    assert ft["next_session_gap_h"] is None or ft["next_session_gap_h"] > 0
    assert ft["source"] in ("prescription", "default")
    json.dumps(ft)


def test_fuel_timing():
    from engine import fuel_timing as ftm

    # No data at all: neutral defaults, no exception.
    for rows in (None, [], [{"scheduled_date": None}], [{"exercises": None, "cardio_sessions": "x"}]):
        ft = ftm.compute_fuel_timing(rows, TODAY, None)
        check_shape(ft)
        assert ft["source"] == "default"
        assert ft["lift_time"] == "06:00" and ft["run_time"] == "17:30"
        assert ft["run_minutes"] == 45 and ft["run_hard"] is False

    # Real split day: lift am, easy run pm, lift tomorrow.
    rows = [row(TODAY, [LIFT_AM], [RUN_PM_EASY]), row(TOM, [LIFT_AM], [RUN_PM_EASY])]
    ft = ftm.compute_fuel_timing(rows, TODAY, {})
    check_shape(ft)
    assert ft["source"] == "prescription"
    assert (ft["lift_time"], ft["run_time"]) == ("06:00", "17:30")
    assert ft["run_minutes"] == 45 and ft["run_hard"] is False
    assert ft["next_session_gap_h"] == 12.5, ft

    # Hard (interval zone) and long runs.
    ft = ftm.compute_fuel_timing([row(TODAY, [LIFT_AM], [RUN_PM_INTERVAL])], TODAY, {})
    assert ft["run_hard"] is True
    ft = ftm.compute_fuel_timing([row(TODAY, [LIFT_AM], [RUN_PM_LONG])], TODAY, {})
    assert ft["run_minutes"] == 80

    # Profile times win over defaults.
    ft = ftm.compute_fuel_timing(rows, TODAY, {"lift_time": "07:15", "run_time": "18:00"})
    assert (ft["lift_time"], ft["run_time"]) == ("07:15", "18:00")
    assert ft["next_session_gap_h"] == 13.25, ft
    # Garbage profile times fall back.
    ft = ftm.compute_fuel_timing(rows, TODAY, {"lift_time": "soon", "run_time": 5})
    assert (ft["lift_time"], ft["run_time"]) == ("06:00", "17:30")

    # Lift only: no run.
    ft = ftm.compute_fuel_timing([row(TODAY, [LIFT_AM]), row(TOM, [LIFT_AM])], TODAY, {})
    check_shape(ft)
    assert ft["run_time"] is None and ft["run_minutes"] is None and ft["run_hard"] is False
    assert ft["next_session_gap_h"] == 24.0

    # Rest tomorrow: no next-session gap.
    ft = ftm.compute_fuel_timing([row(TODAY, [LIFT_AM], [RUN_PM_EASY]), row(TOM)], TODAY, {})
    assert ft["next_session_gap_h"] is None

    # Unstamped combined day: carb_windows reads ONE block, so fuel_timing must
    # not invent a separate evening run: both sessions sit at the lift time.
    ft = ftm.compute_fuel_timing([row(TODAY, [LIFT_PLAIN], [dict(RUN_PM_EASY, time_of_day=None)])], TODAY, {})
    assert ft["run_time"] == ft["lift_time"] == "06:00", ft

    # Cardio stamped first: order flips, same as carb_windows labels.
    rows_flip = [row(TODAY, [dict(LIFT_AM, time_of_day="pm")], [dict(RUN_PM_EASY, time_of_day="am")])]
    ft = ftm.compute_fuel_timing(rows_flip, TODAY, {})
    assert ft["run_time"] < ft["lift_time"], ft


def test_agrees_with_carb_windows():
    """Same detection helpers as _carb_windows: for each layout, split/order agree."""
    from engine import fuel_timing as ftm
    cases = [
        ([LIFT_AM], [RUN_PM_EASY], True, "lift"),
        ([LIFT_PLAIN], [dict(RUN_PM_EASY, time_of_day=None)], False, None),
        ([dict(LIFT_AM, time_of_day="pm")], [dict(RUN_PM_EASY, time_of_day="am")], True, "cardio"),
        ([LIFT_AM], [dict(RUN_PM_EASY, time_of_day="am")], False, None),
    ]
    for lifts, cardio, split, first in cases:
        s = ftm.detect_sessions(row(TODAY, lifts, cardio))
        assert s["is_split"] is split, (lifts, cardio, s)
        if split:
            assert s["first"] == first, s
    # _carb_windows must use these same helpers (one source of truth).
    src = open(_CAS).read()
    tree = ast.parse(src)
    fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_carb_windows")
    body = ast.get_source_segment(src, fn)
    # Either it calls detect_sessions itself, or it delegates to
    # engine.fuel_timing.carb_windows, which must (asserted below).
    delegates = bool(re.search(r"from engine\.fuel_timing import[^\n]*\bcarb_windows\b", body)
                     and re.search(r"return carb_windows\(", body))
    assert "detect_sessions(" in body or delegates, "_carb_windows must reuse fuel_timing.detect_sessions"
    # The AV window routing (engine/fuel_timing.carb_windows) uses the same helpers.
    import inspect
    cw = inspect.getsource(ftm.carb_windows)
    assert "detect_sessions(" in cw and "rows_for(" in cw, "carb_windows must reuse detect_sessions/rows_for"


def test_wired():
    src = open(_CAS).read()
    assert re.search(r"from engine\.fuel_timing import", src), "fuel_timing not imported"
    assert re.search(r'nutrition\["fuel_timing"\]\s*=', src), "nutrition['fuel_timing'] not written"


def main():
    test_modulator_golden()
    test_fuel_timing()
    test_agrees_with_carb_windows()
    test_wired()
    print("PASS: fuel_timing (golden modulator, typedef shape, defaults, carb_windows agreement, wiring)")


if __name__ == "__main__":
    if "--write-golden" in sys.argv:
        with open(_GOLDEN, "w") as f:
            json.dump(modulator_outputs(), f, indent=1, sort_keys=True)
        print(f"wrote {_GOLDEN}")
        sys.exit(0)
    try:
        main()
    except AssertionError as e:
        print(f"FAIL: {e}")
        sys.exit(1)
