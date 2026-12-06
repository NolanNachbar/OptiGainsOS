"""
fuel_feedback: does intra-session fuel go with better training? (association only)

Writes athlete_state.nutrition.fuel_feedback, matching the FuelFeedback typedef in
src/config/fuelSlots.js:
  status     'insufficient_data' until EACH arm has MIN_DAYS_PER_ARM lift days, else 'ok'
  n_with     lift days with intra-lift carbs logged
  n_without  lift days without
  deltas     {late_set_drop_pct, run_pace_per_hr}: median(with) minus median(without),
             all None while status is 'insufficient_data'
  note       always 'association, not causal' (observational, unrandomised, confounded
             by session type, sleep and phase)

Per-day outcomes:
  late_set_drop_pct  per exercise, rep drop from the first working set to the last set
                     at that SAME weight, as % of the first; averaged over exercises
                     with 2+ sets at the start weight (lower is better)
  intra_lift_carbs_g eaten (planned != true) carbs whose read-time slot is intra_lift:
                     an INTRA_LIFT_FOODS row on a day with a lift when the lift is
                     fasted, or a legacy intra / intra_lift tag
  intra_run_carbs_g  eaten Honey/Raisins on a day with a Garmin run over 60 min.
                     Run hardness is NOT derivable from garmin_activities (no zone or
                     run_type), and the prescription is only known for today, so only
                     the duration half of intraRunQualifies is applied. Not an arm input.
  run_pace_per_hr    Garmin runs: metres per minute divided by avg HR, i.e. metres per
                     heartbeat (higher is better; a standard aerobic-efficiency index)

Also upserts the day's row into fuel_outcomes (supabase/migrations/20261204000000_fuel_outcomes.sql).
That write tolerates the table being absent: the 4am engine never fails on it.
Deterministic, no network of its own, no LLM. Never raises on malformed data.
"""
import statistics

MIN_DAYS_PER_ARM = 10                 # tunable: minimum lift days in EACH arm before reporting
MIN_INTRA_CARBS_G = 10                # tunable: below this a day counts as "without"
INTRA_TAGS = {"intra", "intra_lift"}  # legacy/back-compat tags; the app saves timing ('pre'/'post'/null)
# Read-time slot rule, equivalent to slotForRow in src/config/dietPlans.js. The app
# never writes an 'intra' tag: dextrose is saved with tag 'pre', so the slot is
# derived from food_name plus the day's sessions instead.
INTRA_LIFT_FOODS = {"Nutricost Dextrose"}  # tunable: fastCarb intra-lift foods (src/config/foodCatalog.js)
INTRA_RUN_FOODS = {"Honey", "Raisins"}     # tunable: fastCarb intra-run foods (src/config/foodCatalog.js)
INTRA_RUN_MIN_SECONDS = 60 * 60            # tunable: mirrors intraRunQualifies (>60 min) in dietPlans.js
DEFAULT_FASTED = True                      # tunable: mirrors DEFAULT_FASTED in engine/fuel_timing.py
RUN_TYPES = ("run",)                  # substring match on garmin activity_type (running, trail_running, ...)
NOTE = "association, not causal"


def _num(v):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f == f else None


def _set_drop(exercise):
    sets = []
    for s in (exercise or {}).get("sets") or []:
        if not isinstance(s, dict) or s.get("completed") is False:
            continue
        w, r = _num(s.get("weight")), _num(s.get("reps"))
        if w is None or r is None or r <= 0:
            continue
        sets.append((w, r))
    if len(sets) < 2:
        return None
    w0, r0 = sets[0]
    same = [r for w, r in sets if w == w0]
    if len(same) < 2:
        return None
    return (r0 - same[-1]) / r0 * 100.0


def day_outcomes(workout_logs, food_entries, runs, fasted=None):
    """{date: {late_set_drop_pct, intra_lift_carbs_g, intra_run_carbs_g, run_pace_per_hr, lifted}}
    fasted: whether lifts are done fasted (profile lift_fasted); None = DEFAULT_FASTED."""
    fasted = fasted if isinstance(fasted, bool) else DEFAULT_FASTED
    out = {}

    def day(d):
        return out.setdefault(d, {"late_set_drop_pct": None, "intra_lift_carbs_g": None,
                                  "intra_run_carbs_g": None,
                                  "run_pace_per_hr": None, "lifted": False})

    long_run_days = set()
    for a in runs or []:
        if not isinstance(a, dict) or not a.get("activity_date"):
            continue
        if not any(t in (a.get("activity_type") or "").lower() for t in RUN_TYPES):
            continue
        secs = _num(a.get("duration_seconds"))
        if secs is not None and secs > INTRA_RUN_MIN_SECONDS:
            long_run_days.add(str(a["activity_date"])[:10])

    for log in workout_logs or []:
        if not isinstance(log, dict) or not log.get("log_date"):
            continue
        drops = [x for x in (_set_drop(e) for e in log.get("exercises") or []
                             if isinstance(e, dict)) if x is not None]
        rec = day(str(log["log_date"])[:10])
        rec["lifted"] = True
        if drops:
            rec["late_set_drop_pct"] = round(sum(drops) / len(drops), 4)

    for f in food_entries or []:
        if not isinstance(f, dict) or not f.get("date") or f.get("planned") is True:
            continue
        d = str(f["date"])[:10]
        name = f.get("food_name") or ""
        lifted = d in out and out[d]["lifted"]
        if (f.get("tag") or "").lower() in INTRA_TAGS or (
                name in INTRA_LIFT_FOODS and fasted and lifted):
            key = "intra_lift_carbs_g"
        elif name in INTRA_RUN_FOODS and d in long_run_days:
            key = "intra_run_carbs_g"
        else:
            continue
        c = _num(f.get("carbs_grams"))
        if c is None:
            continue
        rec = day(d)
        rec[key] = (rec[key] or 0) + c

    for a in runs or []:
        if not isinstance(a, dict) or not a.get("activity_date"):
            continue
        if not any(t in (a.get("activity_type") or "").lower() for t in RUN_TYPES):
            continue
        sp, hr = _num(a.get("avg_speed_mps")), _num(a.get("avg_hr"))
        if not sp or not hr or sp <= 0 or hr <= 0:
            continue
        rec = day(str(a["activity_date"])[:10])
        rec["run_pace_per_hr"] = round(sp * 60.0 / hr, 4)
    return out


def _median_delta(with_vals, without_vals):
    a = [v for v in with_vals if v is not None]
    b = [v for v in without_vals if v is not None]
    if len(a) < MIN_DAYS_PER_ARM or len(b) < MIN_DAYS_PER_ARM:
        return None
    return round(statistics.median(a) - statistics.median(b), 4)


def compute_fuel_feedback(workout_logs, food_entries, runs, fasted=None):
    try:
        days = day_outcomes(workout_logs, food_entries, runs, fasted)
    except Exception:
        days = {}
    lift_days = [days[d] for d in sorted(days) if days[d]["lifted"]]
    w = [r for r in lift_days if (r["intra_lift_carbs_g"] or 0) >= MIN_INTRA_CARBS_G]
    wo = [r for r in lift_days if (r["intra_lift_carbs_g"] or 0) < MIN_INTRA_CARBS_G]
    metrics = ("late_set_drop_pct", "run_pace_per_hr")
    result = {"status": "insufficient_data", "n_with": len(w), "n_without": len(wo),
              "deltas": {m: None for m in metrics}, "note": NOTE}
    if len(w) < MIN_DAYS_PER_ARM or len(wo) < MIN_DAYS_PER_ARM:
        return result
    result["status"] = "ok"
    for m in metrics:
        result["deltas"][m] = _median_delta([r[m] for r in w], [r[m] for r in wo])
    return result


def write_outcome(upsert, date, outcome, slots=None):
    """Upsert one fuel_outcomes row via the engine's sb_upsert. Never raises:
    a missing table (migration not applied yet) or any error returns False."""
    o = outcome or {}
    row = {"date": date, "slots": slots or {},
           "intra_lift_carbs_g": o.get("intra_lift_carbs_g"),
           "late_set_drop_pct": o.get("late_set_drop_pct"),
           "run_pace_per_hr": o.get("run_pace_per_hr")}
    try:
        return bool(upsert("fuel_outcomes", row))
    except Exception as e:
        print(f"  WARN: fuel_outcomes write skipped: {e}")
        return False


LOOKBACK_DAYS = 90  # tunable: matches the engine's 90-day workout_logs window


def run(sb_get, sb_upsert, user_id, workout_logs, today, fasted=None):
    """Engine entry: read food + Garmin runs, upsert today's fuel_outcomes row,
    return the FuelFeedback dict. Never raises."""
    import datetime
    try:
        since = (today - datetime.timedelta(days=LOOKBACK_DAYS)).isoformat()
        foods = sb_get("food_entries", {"select": "date,food_name,tag,carbs_grams,planned",
                                        "date": f"gte.{since}"}) or []
        runs = sb_get("garmin_activities", {
            "select": "activity_date,activity_type,avg_speed_mps,avg_hr,duration_seconds",
            "activity_date": f"gte.{since}"}) or []
        fb = compute_fuel_feedback(workout_logs, foods, runs, fasted)
        o = day_outcomes(workout_logs, foods, runs, fasted).get(today.isoformat())
        if o:
            write_outcome(lambda t, row: sb_upsert(t, {"created_by": user_id, **row}),
                          today.isoformat(), o)
        return fb
    except Exception as e:
        print(f"  WARN: fuel_feedback skipped: {e}")
        return compute_fuel_feedback([], [], [])
