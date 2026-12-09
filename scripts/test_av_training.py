#!/usr/bin/env python3
"""AV size training: heavy Bench Press leads Upper A (DVrjCumiIdm, DfAe7pbkWj3), the
fixed upper lists stay inside the F19 caps and alternate press/pull, the weekly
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

# 1) Bench Press is back as the heavy lead lift on Upper A
assert UA[0][0] == "Bench Press", UA[0]
_, sets, reps, rir = UA[0]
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

# 3) F19 caps and strict press/pull alternation on the fixed lists
assert len(UA) <= 9 and len(UB) <= 8, (len(UA), len(UB))
for rows, lead in ((UA, "press"), (UB, "pull")):
    c = [cat(n) for n, *_ in rows if cat(n) != "x"]
    assert c[0] == lead and all(c[i] != c[i + 1] for i in range(len(c) - 1)), c
    other = "pull" if lead == "press" else "press"
    assert 0 <= c.count(lead) - c.count(other) <= 1, c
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
