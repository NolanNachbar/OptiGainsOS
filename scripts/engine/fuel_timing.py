"""
fuel_timing: when today's sessions happen, for the diet optimizer's slot model.

Writes athlete_state.nutrition.fuel_timing, matching the FuelTiming typedef in
src/config/fuelSlots.js:
  lift_time, run_time      'HH:MM' local (or None when that session is absent)
  run_minutes              prescribed run duration (None when no run)
  run_hard                 run intensity is threshold or harder
  next_session_gap_h       hours from today's last session start to tomorrow's first
  source                   'prescription' (from program_workouts) or 'default'
  fasted                   lift is done fasted (profile, else default)

Session detection (which sessions exist, split vs one block, which comes first)
lives here and is ALSO what compute_athlete_state._carb_windows uses, so the two
outputs can never disagree on session layout. Clock times are not in the
program data (only am/pm stamps), so they come from the profile when present,
else the defaults below. Deterministic, no network, no LLM. Never raises on
absent or malformed data: it returns neutral defaults.

Calorie, protein and fat targets are not read or written here.
"""
import datetime
import re

# Defaults mirror DEFAULT_SCHEDULE in src/config/fuelSlots.js (Nolan's real day:
# lift 06:00 fasted, easy run about 17:30, 45 min). All tunable.
DEFAULT_LIFT_TIME = "06:00"     # tunable
DEFAULT_RUN_TIME = "17:30"      # tunable
DEFAULT_RUN_MINUTES = 45        # tunable
DEFAULT_FASTED = True           # tunable

# A run is "hard" when its prescribed zone reaches Z3 (threshold) or above, or
# its run_type is threshold/interval. Zones come from session_generator's
# RUN_SPECS (Daniels VDOT zones: easy/long Z2, threshold Z3-Z4, interval Z4-Z5;
# Daniels' Running Formula, 3rd ed.). The Z3 cut is tunable.
HARD_ZONE_MIN = 3               # tunable
HARD_RUN_TYPES = {"threshold", "interval", "tempo", "race", "time_trial"}  # tunable

_HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


# ── Session detection (shared with _carb_windows) ────────────────────────────

def real_lifts(row):
    """Exercises with at least one prescribed set."""
    out = []
    for e in ((row or {}).get("exercises") or []):
        try:
            if isinstance(e, dict) and int(e.get("sets") or 0) > 0:
                out.append(e)
        except (TypeError, ValueError):
            pass
    return out


def real_cardio(row):
    """Cardio sessions with a positive duration."""
    out = []
    items = (row or {}).get("cardio_sessions") or []
    if not isinstance(items, list):
        return out
    for c in items:
        try:
            if isinstance(c, dict) and float(c.get("duration_minutes") or 0) > 0:
                out.append(c)
        except (TypeError, ValueError):
            pass
    return out


def tods(items):
    """The distinct time_of_day stamps on a set of session items, unstamped dropped."""
    return {str(i.get("time_of_day") or "").strip().lower() for i in items} - {""}


def detect_sessions(row):
    """
    Today's session layout from one program_workouts row.

    is_split: both halves stamped and the stamps differ (a genuine two-a-day).
    Equal or missing stamps read as one block. first: 'lift' or 'cardio' on a
    split day ('am' sorts before 'pm'), else None.
    """
    lifts, cardio = real_lifts(row), real_cardio(row)
    lt, ct = tods(lifts), tods(cardio)
    is_split = bool(lifts and cardio and lt and ct and not (lt & ct))
    first = None
    if is_split:
        first = "lift" if min(lt) <= min(ct) else "cardio"
    return {"lifts": lifts, "cardio": cardio, "is_split": is_split, "first": first}


def rows_for(rows, day):
    """The row scheduled on `day` (a date), or None."""
    iso = day.isoformat()
    for r in rows or []:
        if isinstance(r, dict) and str(r.get("scheduled_date") or "")[:10] == iso:
            return r
    return None


# ── Timing ───────────────────────────────────────────────────────────────────

def _hhmm(v, fallback):
    return v if isinstance(v, str) and _HHMM.match(v) else fallback


def _mins(hhmm):
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def _run_hard(runs):
    for c in runs:
        if str(c.get("run_type") or "").lower() in HARD_RUN_TYPES:
            return True
        nums = [int(n) for n in re.findall(r"Z(\d)", str(c.get("zone") or "").upper())]
        if nums and max(nums) >= HARD_ZONE_MIN:
            return True
    return False


def _first_session_time(layout, lift_t, run_t):
    """Clock time of the first session in a layout (None when no session)."""
    if not layout["lifts"] and not layout["cardio"]:
        return None
    if layout["is_split"]:
        return lift_t if layout["first"] == "lift" else run_t
    return lift_t  # one block anchors at the lift slot


def compute_fuel_timing(rows, today, profile):
    """
    rows: program_workouts rows (scheduled_date, exercises, cardio_sessions) from today on.
    today: datetime.date. profile: user_profiles dict or None.
    """
    profile = profile if isinstance(profile, dict) else {}
    lift_t = _hhmm(profile.get("lift_time"), DEFAULT_LIFT_TIME)
    run_t = _hhmm(profile.get("run_time"), DEFAULT_RUN_TIME)
    fasted = profile.get("lift_fasted")
    fasted = fasted if isinstance(fasted, bool) else DEFAULT_FASTED

    try:
        if not isinstance(today, datetime.date):
            today = datetime.date.today()
        rows = rows if isinstance(rows, list) else []
        today_row = rows_for(rows, today)
        tomorrow_row = rows_for(rows, today + datetime.timedelta(days=1))
        lay = detect_sessions(today_row)
    except Exception:
        today_row, tomorrow_row, lay = None, None, None

    if not lay or (not lay["lifts"] and not lay["cardio"]):
        # No prescription for today: Nolan's default day.
        default_gap = round(((_mins(lift_t) + 24 * 60) - _mins(run_t)) / 60.0, 2)
        return {
            "lift_time": lift_t, "run_time": run_t, "run_minutes": DEFAULT_RUN_MINUTES,
            "run_hard": False, "next_session_gap_h": default_gap if default_gap > 0 else None,
            "source": "default", "fasted": fasted,
        }

    runs = [c for c in lay["cardio"]
            if str(c.get("activity_type") or "run").lower() == "run"] or lay["cardio"]
    has_lift, has_run = bool(lay["lifts"]), bool(runs)

    if lay["is_split"]:
        # Order follows the stamps; if cardio is stamped first, swap the clock slots.
        if lay["first"] == "cardio" and _mins(run_t) > _mins(lift_t):
            lift_t, run_t = run_t, lift_t
        out_lift, out_run = lift_t, run_t
    else:
        # One block (carb_windows reads it the same way): both at the lift slot.
        out_lift = lift_t if has_lift else None
        out_run = lift_t if has_run else None
        if not has_lift:
            out_run = run_t

    run_minutes = None
    if has_run:
        run_minutes = int(round(sum(float(c.get("duration_minutes") or 0) for c in runs))) or None

    # Gap: today's last session start to tomorrow's first session start.
    starts = [t for t in (out_lift, out_run) if t]
    last_today = max(_mins(t) for t in starts)
    gap = None
    if tomorrow_row is not None:
        tl = detect_sessions(tomorrow_row)
        t_first = _first_session_time(tl, _hhmm(profile.get("lift_time"), DEFAULT_LIFT_TIME),
                                      _hhmm(profile.get("run_time"), DEFAULT_RUN_TIME))
        if t_first:
            gap = round((_mins(t_first) + 24 * 60 - last_today) / 60.0, 2)

    return {
        "lift_time": out_lift,
        "run_time": out_run,
        "run_minutes": run_minutes,
        "run_hard": _run_hard(runs) if has_run else False,
        "next_session_gap_h": gap if gap and gap > 0 else None,
        "source": "prescription",
        "fasted": fasted if has_lift else False,
    }


# ── Carb windows (AV routing) ────────────────────────────────────────────────
#
# Aesthetic Villain: "I don't eat carbs before training, I take them with me.
# Before training protein; during training glucose; after training starch with
# protein." (DgduFOBCNaG, DgQz7K2CAJJ; avProtocol glucose_during_training).
# Pre-workout is protein only, zero carbs (DTL5MyUCM8E; protein_only_preworkout),
# 30-40 g per feeding for the leucine trigger (DWZ6fNHCIOB). After training, fast
# low-fat starch (post_workout_fast_low_fat_carbs). So: Pre-lift gets no carbs
# and is omitted, Intra-lift gets a glucose dose when the lift is fasted, the
# starch goes after. Intra-run follows the intra_session_carbs_only_if_long_or_fasted
# rule in src/config/fuelSlots.js (run >= 60 min, or hard).
INTRA_LIFT_GLUCOSE_G = 30        # tunable; AV dose 25-40 g (DgduFOBCNaG, DgQz7K2CAJJ)
INTRA_RUN_MIN_G = 25             # tunable; floor of a qualifying run's dose
INTRA_RUN_G_PER_H = 30           # tunable; glucose per hour of a qualifying run
INTRA_RUN_MAX_G = 60             # tunable
INTRA_RUN_MIN_MINUTES = 60       # mirrors fuelSlots.js run_min_minutes (tunable)
INTRA_DOSE_MAX_SHARE = 0.30      # tunable; doses never take more than this of the day
POST_LIFT_SHARE_NO_RUN = 0.65    # tunable; rest of starch goes to a Midday window
POST_LIFT_SHARE_WITH_RUN = 0.55  # tunable; rest goes to the post-run window
POST_LIFT_SHARE_TOMORROW = 0.45  # tunable; tomorrow trains: weight the final window
POST_RUN_EVENING_FROM = "15:00"  # tunable; a run starting after this feeds into Dinner


def carb_windows(rows, today, profile, carb_target_g):
    """
    athlete_state.nutrition.carb_windows: [{label, pct, grams}], pct summing to 1,
    grams summing to carb_target_g, labels from src/config/fuelSlots.js SLOTS,
    in clock order. Rest day or no target gives []. Never raises.
    """
    try:
        total = int(round(float(carb_target_g or 0)))
    except (TypeError, ValueError):
        return []
    if total <= 0:
        return []
    try:
        today_row = rows_for(rows, today)
        lay = detect_sessions(today_row)
        tomorrow_lay = detect_sessions(rows_for(rows, today + datetime.timedelta(days=1)))
        timing = compute_fuel_timing(rows, today, profile)
    except Exception:
        return []
    if not lay["lifts"] and not lay["cardio"]:
        return []
    tomorrow_trains = bool(tomorrow_lay["lifts"] or tomorrow_lay["cardio"])
    has_lift = bool(lay["lifts"])
    has_run = bool(lay["cardio"])
    run_min = timing.get("run_minutes") or 0
    run_qualifies = has_run and (run_min >= INTRA_RUN_MIN_MINUTES or bool(timing.get("run_hard")))
    cap = total * INTRA_DOSE_MAX_SHARE

    # Each entry: (clock minutes, label, grams or None for a starch share).
    doses, starch = [], []
    lift_t = timing.get("lift_time")
    run_t = timing.get("run_time")
    separate_run = has_run and (lay["is_split"] or not has_lift)

    if has_lift:
        lt = _mins(lift_t)
        lift_first = not (lay["is_split"] and lay["first"] == "cardio")
        # Fasted applies to the day's first session; a one-block lift+run counts long.
        if (timing.get("fasted") and lift_first) or (has_run and not separate_run and run_qualifies):
            doses.append((lt + 30, "Intra-lift", INTRA_LIFT_GLUCOSE_G))
        starch.append((lt + 90, "Post-lift"))
    if separate_run:
        rt = _mins(run_t)
        if run_qualifies:
            g = max(INTRA_RUN_MIN_G, min(INTRA_RUN_MAX_G, round(INTRA_RUN_G_PER_H * run_min / 60.0)))
            doses.append((rt + 20, "Intra-run", g))
        post_label = "Dinner" if rt >= _mins(POST_RUN_EVENING_FROM) else "Midday"
        starch.append((rt + 90, post_label))
    elif has_lift:
        # Second starch window after the lift: Midday for a morning lift, else
        # labelled by the clock time it lands at (~4 h after the lift).
        noon = _mins("12:00")
        if lt + 90 < noon:
            starch.append((noon, "Midday"))
        else:
            t2 = lt + 240
            lab = ("Afternoon" if t2 < _mins("17:00") else
                   "Dinner" if t2 < _mins("21:00") else "Pre-bed")
            starch.append((t2, lab))

    # Doses, scaled down together if they would eat more than `cap`.
    dose_sum = sum(g for _, _, g in doses)
    scale = min(1.0, cap / dose_sum) if dose_sum else 1.0
    dose_rows = [(t, lab, int(g * scale)) for t, lab, g in doses]
    rest = total - sum(g for _, _, g in dose_rows)

    starch.sort()
    if len(starch) == 1:
        shares = [1.0]
    else:
        if separate_run and has_lift:
            first = POST_LIFT_SHARE_TOMORROW if tomorrow_trains else POST_LIFT_SHARE_WITH_RUN
        else:
            first = POST_LIFT_SHARE_TOMORROW if tomorrow_trains else POST_LIFT_SHARE_NO_RUN
        shares = [first, 1.0 - first]
    starch_rows, used = [], 0
    for i, ((t, lab), sh) in enumerate(zip(starch, shares)):
        g = rest - used if i == len(starch) - 1 else int(round(rest * sh))
        used += g
        starch_rows.append((t, lab, g))

    ordered = sorted(dose_rows + starch_rows)
    out, pct_used = [], 0.0
    for i, (_, lab, g) in enumerate(ordered):
        pct = round(1.0 - pct_used, 4) if i == len(ordered) - 1 else round(g / total, 4)
        pct_used += pct
        out.append({"label": lab, "pct": pct, "grams": g})
    return out
