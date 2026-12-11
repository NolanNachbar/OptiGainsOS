#!/usr/bin/env python3
"""Size training (TNF, Nolan 2026-12-08): weak points open each upper session
(upper chest on A, side delts on B), heavy Bench Press stays on Upper A, no Barbell
Row (TNF F tier), weak-point weekly direct-set minimums are met, the fixed upper
lists stay inside the F19 caps and alternate press/pull, the weekly
interval run is sprint work (DNjPCu5tlle) with the goal-pace piece kept, and the OCS
add-ons stay last with push-ups before plank.

Run from scripts/: python test_av_training.py
"""
import os
import re
import sys
from datetime import timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from engine import session_generator as sg  # noqa: E402
from engine import hypertrophy_block as hb  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
UA, UB = hb.HYPERTROPHY["upper_a"], hb.HYPERTROPHY["upper_b"]

# 1) Heavy Bench Press stays on Upper A (no longer the opener); weak points open
_BENCH = next(r for r in UA if r[0] == "Bench Press")
assert UA[0][0] != "Bench Press"
assert "Incline" in UA[0][0], UA[0]             # upper chest first while fresh
assert UB[0][0] == "Cable Lateral Raise", UB[0]  # side delts first while fresh
assert not any("Barbell Row" in n or "Behind" in n for n, *_ in UA + UB)
_, sets, reps, rir = _BENCH
lo, hi = (int(x) for x in reps.split("-"))
assert sets >= 3 and lo <= 5 and rir in (1, 2), UA[0]
src = open(os.path.join(HERE, "engine", "hypertrophy_block.py")).read()
blk = src[src.index('"upper_a": ['):]
blk = blk[:blk.index("]")]
assert re.search(r'\("Bench Press",\s*(\d+),\s*"(\d+)-(\d+)"', blk)
assert not any(n == "Larsen Press" and s > 2 for n, s, *_ in UA), "Larsen is an accessory now"
ua = sg._build_session("upper_a", 1.0, 0.0, block="hypertrophy")
bench = next(e for e in ua if e["name"] == "Bench Press")
assert bench["sets"] >= 3 and bench["rep_target"] == reps
for line in src.splitlines():          # every set count is marked tunable
    if re.match(r'\s*\("[^"]+",\s*\d+,', line):
        assert "# tunable" in line, line

# 2) a second heavy compound pair per upper day (>= 2 compounds at 2+ sets each side)
def cat(name):
    m = (sg._EX_BY_NAME.get(name) or sg._EX_BY_NAME["Bench Press (Top Set)"])["muscles"][0]
    return "press" if m in sg._UPPER_PRESS_MUSCLES else "pull" if m in sg._UPPER_PULL_MUSCLES else "x"
def pattern(name):
    return (sg._EX_BY_NAME.get(name) or sg._EX_BY_NAME["Bench Press (Top Set)"])["pattern"]
for rows in (UA, UB):
    big = [(n, s) for n, s, *_ in rows if pattern(n) != "isolation_upper" and s >= 2]
    assert sum(cat(n) == "press" for n, _ in big) >= 2, big
    assert sum(cat(n) == "pull" for n, _ in big) >= 2, big

# 3) F19 caps and strict press/pull alternation on the fixed lists; Upper A keeps
#    the extra on press, Upper B never has fewer pulls than presses
assert len(UA) <= 10 and len(UB) <= 9, (len(UA), len(UB))  # UB +Bicep Curl (2026-12-10)
for rows, more, fewer in ((UA, "press", "pull"), (UB, "pull", "press")):
    # Biceps isolation is an arm finisher, not a back pull: F19 alternation is about
    # press/pull fatigue, so a curl is left out of it (added to Upper B 2026-12-10).
    c = [cat(n) for n, *_ in rows if cat(n) != "x"
         and not (pattern(n) == "isolation_upper" and sg._EX_BY_NAME[n]["muscles"][0] == "biceps")]
    assert all(c[i] != c[i + 1] for i in range(len(c) - 1)), c
    assert 0 <= c.count(more) - c.count(fewer) <= 1, c

# 3b) weak-point weekly direct sets (1.75 x cycle, primary credit), per-session cap
from engine.muscle_map import get_muscle_credit  # noqa: E402
weekly = {}
for rows in (UA, UB):
    per = {}
    for n, s_, *_ in rows:
        for m, c in get_muscle_credit(n).items():
            if c >= 1.0:
                weekly[m] = weekly.get(m, 0) + s_
                per[m] = per.get(m, 0) + s_
    assert all(v <= 8 for v in per.values()), per   # TNF per-session cap ~6-8
weekly = {m: v * 1.75 for m, v in weekly.items()}
for m, need in {"upper_chest": 9, "side_delts": 10, "traps": 8, "rear_delts": 8,
                "back": 16, "chest": 9}.items():
    assert weekly.get(m, 0) >= need, (m, weekly.get(m, 0))
assert any(n == "Dumbbell Shrug" for n, *_ in UA), "traps on Upper A too"
assert "Weighted Dip" in [r[0] for r in UA] and "Dumbbell Shrug" in [r[0] for r in UB]
assert "lower_squat_primary" not in hb.HYPERTROPHY

# 4) the interval slot is sprint work citing AV; goal-pace piece kept on threshold
gsrc = open(os.path.join(HERE, "engine", "session_generator.py")).read()
assert "DNjPCu5tlle" in gsrc and "sprint" in gsrc.lower()
spec = sg._SLOT_SPEC["interval"]
for k in ("note", "hr_note"):
    assert "sprint" in spec[k].lower() and "100 m" in spec[k] and "DNjPCu5tlle" in spec[k], spec[k]
day = sg.PRT_WINDOW_START + timedelta(days=1)
while day in sg.MOCK_PRT_DATES:
    day += timedelta(days=1)
thr = [{"activity_type": "run", "run_type": "threshold", "notes": "x"}]
sg._add_prt_block(day, [{"name": "Bench Press"}], thr, "upper_a")
assert "goal-pace" in thr[0]["notes"]
assert set(sg._RUN_SLOTS) >= {"interval", "threshold", "easy", "recovery", "long"}

# 5) OCS add-ons last, push-ups before plank, ocs_prep flagged
out = sg._add_prt_block(day, list(ua), [], "upper_a")
names = [e["name"] for e in out]
n_lift = len(ua)
assert names[:n_lift] == [e["name"] for e in ua]
tail = out[n_lift:]
assert tail and all(e.get("ocs_prep") for e in tail)
tn = [e["name"] for e in tail]
if "Push-ups" in tn and "Plank" in tn:
    assert tn.index("Push-ups") < tn.index("Plank"), tn

print("test_av_training: ok")
