"""
hypertrophy_block.py — explicit session templates for a hypertrophy-focused block.

The default session builder is a knapsack seeded around the three goal lifts, so
bench carries a top set plus back-offs and most other slots are whatever the muscle
budget leaves. A block replaces that with a fixed list per split, so the program is
the same every time it comes round and the progression signal stays clean.

Design (Nolan, 2026-10-17): the existing 7-day upper/lower rotation stays; only the dose
and the emphasis change. Chest, shoulders, arms, lats and quads are the emphasis.

  • Kent (Upper Lower Without Rest): low volume, high frequency. 1-2 hard sets per
    exercise, never more than 2, because the next session is 24 hours away.
  • Superseded 2026-12-08 (TNF, physique assessment): weak points open each upper
    day; Bench Press is back on Upper A as 3 heavy working sets of 4-6; Larsen is an
    Upper B accessory; no bent-over BB rowing (TNF F tier). Sets are tunable priors, not claims.
  • Squat day is NOT templated. Nolan: "keep squat as the default". It falls through
    to the normal builder, so lower_squat_primary is unchanged.
  • Weighted Dip stays on Upper A (Nolan, 2026-09-30).

Rep ranges and set counts are authored judgement, not learned, and are TUNABLE. Kent's
own range is 4-7; these run a little higher (6-10) because the block is for size.

Activation: scripts/training_block.json -> {"block": "hypertrophy"}. The entry points
read it and pass `block` down; _build_session called directly (tests, the validator)
never sees a block and behaves exactly as before.
"""
from __future__ import annotations

import copy
import json
import os
from typing import Callable

# (catalog name, sets, rep_target, rir_target)
HYPERTROPHY: dict[str, list[tuple[str, int, str, int]]] = {
    # TNF (Nolan, 2026-12-08, physique assessment): weak points first while fresh
    # (upper chest, side delts, traps, upper back, rear delts), stable tension-holding
    # exercises, no bent-over BB rowing (TNF F tier), more sets on key movements rather than
    # more exercises (Training-Science concepts: Exercise Selection, Training Volume
    # (MEV-MRV), Frequency & Split Design; per-session cap ~6-8 direct sets/muscle).
    # Heavy Bench Press stays on Upper A for progressive overload (Progressive
    # Overload; RIR 1 per Proximity to Failure). Order alternates press/pull (F19).
    "upper_a": [   # upper chest first, heavy bench, traps + rear delts
        ("Reverse Grip Incline Smith Machine Press", 3, "6-8", 1),   # tunable: weak point opener
        ("Chest-Supported Row",       3, "6-8",   1),   # tunable
        ("Bench Press",               3, "4-6",   1),   # tunable: heavy, double progression
        ("Lat Pulldown",              3, "6-8",   1),   # tunable
        ("Cable Lateral Raise",       3, "12-15", 0),   # tunable
        ("Dumbbell Shrug",            3, "8-10",  0),   # tunable: traps weak point
        ("Weighted Dip",              2, "6-8",   1),   # tunable: stays on Upper A (Nolan, 2026-09-30)
        ("Face Pull",                 2, "12-15", 0),   # tunable: rear delts
        ("Seated DB Overhead Press",  2, "6-8",   1),   # tunable
        ("Bicep Curl",                2, "8-10",  0),   # tunable: direct arm work every upper
                                                        # day (Nolan, 2026-12-11); dips cover triceps
    ],
    "upper_b": [   # side delts first, lat width + upper-back thickness
        ("Cable Lateral Raise",       3, "12-15", 0),   # tunable: weak point opener
        ("Weighted Pull-up",          3, "4-6",   1),   # tunable
        ("Incline DB Press",          3, "6-8",   1),   # tunable: upper chest 2nd hit
        ("Chest-Supported Row",       3, "6-8",   1),   # tunable
        ("Larsen Press",              2, "5-8",   1),   # tunable: accessory press
        ("Face Pull",                 3, "12-15", 0),   # tunable: rear delts
        ("Triceps OH Extension",      2, "8-10",  0),   # tunable (blocked -> same-muscle sub)
        ("Bicep Curl",                2, "8-10",  0),   # tunable: arms are a block emphasis;
                                                        # neither upper day had direct biceps
        ("Dumbbell Shrug",            2, "8-10",  0),   # tunable: traps (Nolan, 2026-12-04)
    ],
    # lower_squat_primary: intentionally absent (squat stays the default).
    "lower_hinge_primary": [   # quad-biased hinge day: RDL stays, quads get a second hit
        ("Romanian Deadlift",         2, "6-8",   1),   # tunable
        ("Bulgarian Split Squat",     2, "8-10",  1),   # tunable
        ("Leg Extension",             1, "10-12", 0),   # tunable
        ("Hamstring Curl",            2, "8-10",  0),   # tunable
        ("Hip Thrust",                1, "8-10",  1),   # tunable
        ("Calf Raise",                2, "10-15", 0),   # tunable
    ],
}

_CONFIG = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                       "training_block.json")


def load_active_block(path: str = _CONFIG) -> str | None:
    """The block named in training_block.json, or None. Missing/invalid file = no block."""
    try:
        with open(path) as f:
            name = (json.load(f) or {}).get("block")
    except (OSError, ValueError):
        return None
    return name if name in BLOCKS else None


BLOCKS = {"hypertrophy": HYPERTROPHY}

# Template names that are not catalog keys: the plain lift borrows the catalog row
# of its heavy variant and is rendered under the plain name (straight working sets,
# no top-set / back-off split).
_ALIASES = {"Bench Press": "Bench Press (Top Set)"}
_ALIAS_NOTES = {"Bench Press": "Heavy working sets, same load across sets; add a rep each "
                               "session, add load once every set hits the top of the range "
                               "(AV DVrjCumiIdm: heavy beats high-rep, especially if weak)."}


def catalog_name(name: str) -> str:
    """The catalog key a template name resolves to."""
    return _ALIASES.get(name, name)


def build_block_session(block: str | None, split: str, intensity: float, *,
                        catalog: dict, scale: Callable[..., dict],
                        blocked: Callable[[str], bool],
                        readiness_z: float = 0.0,
                        substitutes: dict | None = None) -> list | None:
    """Rows for this split under this block, or None to use the normal builder."""
    template = BLOCKS.get(block or "", {}).get(split)
    if not template:
        return None
    rows: list[dict] = []
    used = {catalog_name(n) for n, *_ in template}
    for name, sets, reps, rir in template:
        key = catalog_name(name)
        if key in catalog and (blocked(name) or blocked(key)):
            # A blocked lift used to just vanish, so blocking Triceps OH Extension
            # left Upper B with no arm work. Fill the slot with the first unblocked
            # lift from the same muscle's pool that isn't already in the session.
            muscle = (catalog[key].get("muscles") or [None])[0]
            sub = next((n for n in (substitutes or {}).get(muscle, [])
                        if n in catalog and n not in used and not blocked(n)), None)
            if not sub:
                continue
            name = key = sub
            used.add(sub)
        if key not in catalog or blocked(name) or blocked(key):
            continue
        ex = copy.deepcopy(catalog[key])
        if key != name:
            ex["name"] = name
            ex["notes"] = _ALIAS_NOTES.get(name, ex.get("notes", ""))
        ex["rep_target"] = reps
        ex["rir_target"] = rir
        ex = scale(ex, intensity, False, readiness_z)
        # Low-intensity weeks trim a set the way the normal builder does; the template
        # sets the dose otherwise, so scaling must not re-derive it from the catalog.
        ex["sets"] = max(1, sets - 1) if intensity < 0.85 else sets
        ex["block"] = block
        rows.append(ex)
    return rows
