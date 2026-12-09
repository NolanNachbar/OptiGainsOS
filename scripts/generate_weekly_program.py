#!/usr/bin/env python3
"""
generate_weekly_program.py — Full engine-driven weekly program generator.

Architecture:
  State Estimation (Kalman) → Program Synthesis (MILP) → Session Generation → DB

Engine layers:
  - BanisterKalman        : fitness/fatigue tracking
  - SystemGuardrail       : overreaching detection
  - HypertrophyVolumeEngine: MEV/MAV/MRV per muscle
  - ProgramSynthesisEngine : MILP weekly allocation
  - StrengthProgressionRegistry: e1RM trend → load commands
  - ControlledExplorationManager: UCB1 volume probing
  - ResourceAllocator     : reserve-based volume scaling

Run via GitHub Actions → Generate Weekly Program → Run workflow.
Default (DAYS_AHEAD=0): programs remaining days of the current week.
Sunday cron runs with DAYS_AHEAD=0 on Monday → programs full week.
"""

import os
import sys
import json
import datetime
import urllib.request
import urllib.parse
import urllib.error

SCRIPT_DIR  = os.path.dirname(os.path.abspath(__file__))
PROJECT_DIR = os.path.dirname(SCRIPT_DIR)
sys.path.insert(0, SCRIPT_DIR)

try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(PROJECT_DIR, ".env"))
except ImportError:
    pass

import numpy as np
from engine.program_guard      import program_is_engine_owned, NO_ENGINE_TAG
from engine.banister_kalman    import BanisterKalman
from engine.guardrail          import SystemGuardrail
from engine.session_generator  import (generate as gen_session, get_split, build_title,
                                       pick_run_slot, split_from_title, split_muscles_for,
                                       classify_log_split, week_muscle_counts_from_logs)
from engine.hypertrophy_volume import (HypertrophyVolumeEngine, MUSCLES as MUSCLE_GROUPS,
                                       apply_running_interference, apply_endurance_interference)
from engine.allocator          import plan_week, default_goal_priorities, marginal_value
from engine.nutrition_modulator import ETA_DEFICIT
from engine.library_capture   import library_payload
from engine.athlete_profile    import MUSCLE_EMPHASIS
from engine.hypertrophy_volume import LANDMARK_PRIORS
from engine.learners           import update_mrv, update_frequency, best_frequency, apply_mrv_observation, OBS_VAR
# F2: the top-set-quality fallback slope is lower-confidence than e1RM — move the
# posterior slowly (higher observation noise) rather than not at all.
FALLBACK_OBS_VAR = 18.0   # [ENG] ~2× passive e1RM OBS_VAR
from engine.controlled_tests   import (
    get_active, pick_volume_test_muscle, can_schedule, schedule_volume_test,
    ramp_target, step_volume_test, should_schedule_pst, schedule_pst_diagnostic,
    can_schedule_specialization, schedule_specialization_test,
    step_specialization_test, spec_focus_muscle, spec_locked_muscles,
)

# First specialization subject (Nolan, 2026-08-04): side delts on the FREQUENCY
# arm, against rear delts as the matched control — same session, same equipment,
# and untouched by the mandatory-isolation change that raised side-delt frequency.
SPEC_FIRST_MUSCLE  = "side_delts"   # [COACH]
SPEC_FIRST_CONTROL = "rear_delts"   # [COACH]
from engine.strength_progression import StrengthProgressionRegistry, compute_trend_slope
from engine.log_ingest           import normalize_workout_logs, populate_registry, GOAL_LIFTS, canon
from engine.notes_parser         import parse_workout_notes
from engine.failure_reasons       import parse_set_failures, format_sticking_summary
from engine.hypertrophy_block     import load_active_block
from engine.deviation_tracker    import track_deviations
from engine.learners             import update_exercise_value, exercise_reward, update_session_size
from engine.muscle_map           import hypertrophy_muscles, soreness_by_muscle
from engine.exploration_manager  import ControlledExplorationManager
from engine.resource_allocator   import (
    compute_reserve_score,
    evaluate_two_a_day_split,
)

SUPABASE_URL = (os.environ.get("SUPABASE_URL") or os.environ.get("VITE_SUPABASE_URL", "")).rstrip("/")
SUPABASE_KEY = (os.environ.get("SUPABASE_SERVICE_KEY") or os.environ.get("SUPABASE_SERVICE_ROLE_KEY", ""))
USER_ID      = os.environ.get("USER_ID", "")
TODAY        = datetime.date.today()

# How far past the end of the current week to keep date-pinned coverage. One full
# extra week means a single missed Monday cron run degrades to slightly stale
# programming rather than to raw base templates. Rows are upserted by
# (program_id, scheduled_date), so next week's rows are simply rewritten with
# fresher state on the following run. [ENG] tunable.
COVERAGE_BUFFER_DAYS = 7

if not all([SUPABASE_URL, SUPABASE_KEY]):
    print("ERROR: Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY")
    sys.exit(1)

# ── Supabase helpers ──────────────────────────────────────────────────────────

def _headers(extra=None):
    h = {
        "apikey":        SUPABASE_KEY,
        "Authorization": f"Bearer {SUPABASE_KEY}",
        "Content-Type":  "application/json",
    }
    if extra:
        h.update(extra)
    return h

def sb_get(table, params):
    # Scope EVERY read to this athlete by default. The engine authenticates with the
    # service-role key, which BYPASSES RLS — so a read that forgets `created_by`
    # silently returns every user's rows, and the seeded dev athlete
    # (athlete@local.test) lives in this same database. The `user_profiles` read below
    # was doing exactly that: `{"select": "*", "limit": "1"}` across two profiles, so
    # which athlete's maintenance_kcal and exercise preferences the weekly program used
    # came down to unordered row order. The sibling helpers in mpc_prescriber.py and
    # compute_athlete_state.py already default this; this one did not. A caller may
    # still override created_by explicitly (params wins).
    if not USER_ID:
        raise RuntimeError("sb_get: USER_ID is unset — refusing an unscoped read")
    query = {"created_by": f"eq.{USER_ID}", **params}
    qs  = "&".join(f"{k}={urllib.parse.quote(str(v), safe='.-+')}" for k, v in query.items())
    url = f"{SUPABASE_URL}/rest/v1/{table}?{qs}"
    req = urllib.request.Request(url, headers=_headers())
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read())
    except Exception as e:
        print(f"  WARN sb_get({table}): {e}")
        return []

def sb_upsert(table, row, conflict_cols="program_id,scheduled_date"):
    url  = f"{SUPABASE_URL}/rest/v1/{table}?on_conflict={conflict_cols}"
    data = json.dumps(row).encode()
    req  = urllib.request.Request(
        url, data=data, method="POST",
        headers=_headers({"Prefer": "resolution=merge-duplicates,return=minimal"}),
    )
    try:
        with urllib.request.urlopen(req, timeout=30):
            return True
    except urllib.error.HTTPError as e:
        print(f"  ERROR sb_upsert({table}) {e.code}: {e.read().decode()[:300]}")
        return False
    except Exception as e:
        print(f"  ERROR sb_upsert({table}): {e}")
        return False

def sb_insert(table, row):
    url = f"{SUPABASE_URL}/rest/v1/{table}"
    req = urllib.request.Request(url, data=json.dumps(row).encode(), method="POST",
                                 headers=_headers({"Prefer": "return=minimal"}))
    try:
        with urllib.request.urlopen(req, timeout=30):
            return True
    except Exception as e:
        print(f"  ERROR sb_insert({table}): {e}")
        return False

def sb_insert_returning(table, row):
    """INSERT one row and return it, so the caller can key later updates off its id."""
    url = f"{SUPABASE_URL}/rest/v1/{table}"
    req = urllib.request.Request(url, data=json.dumps(row).encode(), method="POST",
                                 headers=_headers({"Prefer": "return=representation"}))
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            body = json.loads(r.read() or "[]")
            return body[0] if body else None
    except Exception as e:
        print(f"  ERROR sb_insert_returning({table}): {e}")
        return None

def sb_patch(table, filt, row):
    """PATCH rows matching filt (dict of col->'eq.val' style already formatted)."""
    qs = "&".join(f"{k}={urllib.parse.quote(str(v), safe='.-+')}" for k, v in filt.items())
    url = f"{SUPABASE_URL}/rest/v1/{table}?{qs}"
    req = urllib.request.Request(url, data=json.dumps(row).encode(), method="PATCH",
                                 headers=_headers({"Prefer": "return=minimal"}))
    try:
        with urllib.request.urlopen(req, timeout=30):
            return True
    except Exception as e:
        print(f"  ERROR sb_patch({table}): {e}")
        return False

def sb_delete(table, filt):
    """DELETE this athlete's rows matching filt (col->'eq.val' style)."""
    query = {"created_by": f"eq.{USER_ID}", **filt}
    qs = "&".join(f"{k}={urllib.parse.quote(str(v), safe='.-+')}" for k, v in query.items())
    url = f"{SUPABASE_URL}/rest/v1/{table}?{qs}"
    req = urllib.request.Request(url, method="DELETE",
                                 headers=_headers({"Prefer": "return=minimal"}))
    try:
        with urllib.request.urlopen(req, timeout=30):
            return True
    except Exception as e:
        print(f"  ERROR sb_delete({table}): {e}")
        return False

def sb_upsert_engine(row):
    """Upsert engine_params — conflict on created_by,date."""
    url  = f"{SUPABASE_URL}/rest/v1/engine_params?on_conflict=created_by,date"
    data = json.dumps(row).encode()
    req  = urllib.request.Request(
        url, data=data, method="POST",
        headers=_headers({"Prefer": "resolution=merge-duplicates,return=minimal"}),
    )
    try:
        with urllib.request.urlopen(req, timeout=30):
            return True
    except urllib.error.HTTPError as e:
        print(f"  ERROR sb_upsert(engine_params) {e.code}: {e.read().decode()[:300]}")
        return False
    except Exception as e:
        print(f"  ERROR sb_upsert(engine_params): {e}")
        return False

def resolve_user_id():
    """Fallback when the USER_ID env var is absent (CI passes it as a secret).

    This used to be `user_profiles?select=created_by&limit=1` — UNORDERED, with no
    filter. The seeded dev athlete (athlete@local.test) has a profile row in this same
    database, so that query could silently resolve to the WRONG athlete and run the
    entire engine against a test fixture's training history. Refuse to guess: if more
    than one profile exists we cannot know which one is meant, so fail loudly and make
    the caller set USER_ID.
    """
    url = f"{SUPABASE_URL}/rest/v1/user_profiles?select=created_by"
    req = urllib.request.Request(url, headers=_headers())
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            rows = json.loads(resp.read())
    except Exception as e:
        print(f"ERROR: Could not resolve USER_ID: {e}")
        sys.exit(1)
    ids = sorted({r["created_by"] for r in rows if r.get("created_by")})
    if len(ids) == 1:
        return ids[0]
    if not ids:
        print("ERROR: no user_profiles rows — cannot resolve USER_ID.")
    else:
        print(f"ERROR: {len(ids)} athletes in user_profiles; refusing to guess which "
              f"one this run is for. Set the USER_ID env var explicitly.")
    sys.exit(1)


# ── MPC action selection (mirrors mpc_prescriber.py) ─────────────────────────

ACTION_TSS = {
    "REST": 0.0, "LIGHT": 25.0, "CARDIO": 55.0, "CALISTHENICS": 45.0,
    "STRENGTH": 70.0, "MIXED": 85.0, "TWO_A_DAY": 120.0,
    # No DELOAD (programming failure, not a tool) — matches the daily prescriber.
}
DEADLINE = datetime.date(2026, 8, 31)

# Flat reward weights — byte-identical to mpc_prescriber.W_PST_BASE / W_STR_BASE.
# See the comment there for why the deadline urgency ramp was removed.
W_PST_BASE = 0.30
W_STR_BASE = 0.70

# What each action is WORTH toward each goal. Kept byte-identical to
# mpc_prescriber.PST_READINESS_VALUE / STRENGTH_PROGRESS_VALUE / GOAL_REWARD_SCALE —
# validate_convergence_fixes.py asserts the two stay in sync, because the last time
# these two scorers drifted apart the weekly program silently disagreed with the daily
# card for days.
PST_READINESS_VALUE = {
    "CARDIO": 1.0, "TWO_A_DAY": 0.9, "CALISTHENICS": 0.85, "MIXED": 0.7,
    "LIGHT": 0.4, "STRENGTH": 0.15, "REST": 0.0,
}
STRENGTH_PROGRESS_VALUE = {
    "STRENGTH": 1.0, "TWO_A_DAY": 0.7, "MIXED": 0.6,
    "CALISTHENICS": 0.25, "LIGHT": 0.2, "CARDIO": 0.1, "REST": 0.0,
}
GOAL_REWARD_SCALE = 3.0

def deadline_weights():
    """Flat, no ramp. Mirrors mpc_prescriber.deadline_weights exactly."""
    return round(W_PST_BASE, 3), round(W_STR_BASE, 3)

def simulate_and_score(kalman, action, load_history, w_pst, w_str):
    default = ["STRENGTH","CARDIO","CALISTHENICS","REST","STRENGTH","MIXED","CARDIO","REST",
               "STRENGTH","CALISTHENICS","CARDIO","LIGHT","STRENGTH","REST"]
    load_seq = [ACTION_TSS[action]] + [ACTION_TSS[default[d % len(default)]] for d in range(1, 14)]
    snaps    = kalman.simulate_forward(load_seq)
    hist     = list(load_history[-28:]) + load_seq
    h        = len(hist) - len(load_seq)  # real days in hist (<= 28), not len(load_history)
    max_acwr = 0.0
    for i in range(len(load_seq)):
        win = hist[max(0, h-28+i): h+i+1]
        if len(win) >= 7:
            acwr = (sum(win[-7:])/7.0) / (sum(win)/len(win) + 1e-5)
            max_acwr = max(max_acwr, acwr)
    f    = snaps[-1]
    # The dual goal-readiness reward. WITHOUT this the score is a function of the
    # action's TSS LOAD and nothing else — every other term below depends only on the
    # simulated trajectory, and `fs`'s (w_pst*0.6 + w_str*0.4) factor is the same scalar
    # for every action, so w_pst/w_str algebraically CANCEL in the argmax. The result:
    # the scorer was monotone in load, TWO_A_DAY has the highest load (120), and the
    # weekly program prescribed a two-a-day nearly every day while the deadline weights
    # did nothing. mpc_prescriber.score_trajectory already carried this term; this
    # function claimed to "mirror" it and did not.
    goal_term = GOAL_REWARD_SCALE * (
        w_pst * PST_READINESS_VALUE.get(action, 0.3)
        + w_str * STRENGTH_PROGRESS_VALUE.get(action, 0.3)
    )
    fs   = f["fitness"] * (w_pst * 0.6 + w_str * 0.4)
    tb   = max(0.0, f["tsb"]) * 0.4
    fp   = 0.08 * (max(0.0, f["fatigue"] - 8.0) ** 2)
    ap   = 2.00 * (max(0.0, max_acwr - 1.3) ** 2)
    return round(goal_term + fs + tb - fp - ap, 4)

def select_action(kalman, load_history, acwr, overreaching):
    # Matches the daily prescriber's athlete preferences: NO intensity downscaling
    # (always full working weight), NO auto-LIGHT on ACWR, NO deloads, NO forced
    # rest on overreach. ACWR and overreach are informational only.
    w_pst, w_str = deadline_weights()
    scores      = {a: simulate_and_score(kalman, a, load_history, w_pst, w_str) for a in ACTION_TSS}
    best        = max(scores, key=scores.get)
    return best, 1.0


# ── State persistence ─────────────────────────────────────────────────────────

def save_engine_state(
    user_id: str,
    kalman: BanisterKalman,
    guardrail: SystemGuardrail,
    volume_engine: HypertrophyVolumeEngine,
    progression_registry: StrengthProgressionRegistry,
    exploration_manager: ControlledExplorationManager,
    synthesis_engine=None,  # retired (MILP); kept as a no-op param for call compatibility
    weekly_targets: dict = None,
    step_count: int = None,
    extra_synthesis: dict = None,
    last_explored: list = None,
) -> bool:
    """Single upsert of all engine state blobs to engine_params."""
    prev_rows = sb_get("engine_params", {
        "select": "*", "order": "date.desc", "limit": "1",
        "created_by": f"eq.{user_id}",
    })
    prev = prev_rows[0] if prev_rows else {}

    guardrail_dict = guardrail.to_dict()
    guardrail_dict["mrv_state"] = volume_engine.to_dict()
    guardrail_dict["e1rm_registry"] = progression_registry.to_dict()
    guardrail_dict["exploration_state"] = exploration_manager.to_dict()
    if step_count is not None:
        guardrail_dict["step_count"] = step_count
    if last_explored is not None:
        guardrail_dict["last_explored"] = list(last_explored)
    # synthesis_state holds the weekly_targets the prescriber reads. Write it
    # whenever we have targets (the allocator now produces them; synthesis_engine
    # may be None since the MILP was retired).
    synthesis_dict = synthesis_engine.to_dict() if synthesis_engine is not None else {}
    if weekly_targets is not None:
        synthesis_dict["weekly_targets"] = weekly_targets
    if extra_synthesis:
        synthesis_dict.update(extra_synthesis)
    if synthesis_dict:
        guardrail_dict["synthesis_state"] = synthesis_dict

    row = {
        "created_by":         user_id,
        "date":               TODAY.isoformat(),
        "kalman_state":       kalman.to_dict(),
        "guardrail_state":    guardrail_dict,
        "rls_params":         prev.get("rls_params") or {},
        "cellular_state":     prev.get("cellular_state") or {},
        "vdot_state":         prev.get("vdot_state") or {},
    }
    ok = sb_upsert_engine(row)
    print(f"  {'✓' if ok else '✗'}  Engine state saved")
    return ok


# ── Split framework selection ────────────────────────────────────────────────

def determine_optimal_split_framework(compliance_rate, avg_soreness, performance_trend, days_to_deadline):
    """
    High frequency is preferred — upper/lower is the default.
    Full body when compliance is low or soreness is high (easier to recover from per session).
    PPL is never auto-selected — lower per-muscle frequency doesn't match training response.
    """
    if compliance_rate < 0.70 or avg_soreness > 7.0:
        return "full_body"
    return "upper_lower"


# ── HRV helpers ───────────────────────────────────────────────────────────────

def _metric_z_3d(recovery_rows: list, key: str, invert: bool = False):
    """
    3-day rolling z-score of one recovery metric vs its ~30-day baseline.
    Positive = more recovered. `invert` for metrics where LOWER is better
    (resting HR). Returns None when there isn't enough signal.
    """
    series = sorted(
        ((r.get("date", ""), float(r.get(key) or 0)) for r in recovery_rows if (r.get(key) or 0) > 0),
        reverse=True,  # newest first
    )
    vals = [v for _, v in series]
    if len(vals) < 4:
        return None
    mean = sum(vals) / len(vals)
    std  = (sum((v - mean) ** 2 for v in vals) / len(vals)) ** 0.5
    if std < 1e-6:
        return None
    avg_3 = sum(vals[:3]) / len(vals[:3])
    z = (avg_3 - mean) / std
    return -z if invert else z


def compute_readiness_z(recovery_rows: list) -> float:
    """
    Composite 3-day recovery z-score (positive = ready) from recovery_metrics.

    Prefers HRV, but the current Garmin sync only populates resting_hr/sleep_score
    (HRV comes back null), so this falls back to resting HR (inverted: lower RHR =
    more recovered) and sleep score. Whichever signals are present are weighted-
    averaged, so the engine autoregulates off real data instead of sitting at 0.
    """
    parts = []  # (weight, z)
    for key, weight, invert in (("hrv", 1.0, False),
                                ("resting_hr", 0.7, True),
                                ("sleep_score", 0.5, False)):
        z = _metric_z_3d(recovery_rows, key, invert)
        if z is not None:
            parts.append((weight, z))
    if not parts:
        return 0.0
    return round(sum(w * z for w, z in parts) / sum(w for w, _ in parts), 4)


# ── Per-muscle performance signal ─────────────────────────────────────────────

def muscle_perf_slopes(registry: StrengthProgressionRegistry) -> dict:
    """
    {muscle: mean e1RM-per-session slope} derived from every tracked lift.

    Each lift's e1RM trend (>=3 sessions) is attributed to the muscles it trains
    via the shared muscle_map, then averaged per muscle. This is the only
    response signal the volume-landmark loop and the exploration bandit get, so
    muscles with no loaded-lift history simply don't appear (and stay un-nudged).
    """
    history = registry.to_dict().get("history", {})
    acc: dict[str, list] = {}
    for lift, e1rms in history.items():
        if len(e1rms) < 3:
            continue
        slope = compute_trend_slope(e1rms)
        for muscle in hypertrophy_muscles(lift):
            acc.setdefault(muscle, []).append(slope)
    return {m: sum(v) / len(v) for m, v in acc.items() if v}


def muscle_quality_slopes(log_rows: list) -> dict:
    """
    FALLBACK per-muscle response signal (CONVERGENCE_AUDIT F2).

    `muscle_perf_slopes` only sees loaded, low-rep (e1RM-tracked) lifts, so the
    high-rep / bodyweight / machine-maxed isolation work that trains the focus
    muscles (neck, traps, calves, side delts, rear delts, upper chest) produces NO
    signal and those muscles run open-loop on population priors forever. This fills
    the gap with the trend of each exercise's per-day TOP-SET QUALITY — the best
    single set's weight×reps (or reps if bodyweight). It's a SINGLE top set, so it
    measures "got stronger on this movement", not "added a set" (no summed-volume
    conflation). Attributed to muscles via the shared map and averaged. Lower
    confidence than e1RM → the caller feeds it with a higher obs_var so it nudges
    the posterior slowly rather than not at all.
    """
    by_ex: dict[str, dict] = {}
    for s in log_rows:
        ex = s.get("exercise")
        reps = float(s.get("reps") or 0)
        if not ex or reps <= 0:
            continue
        w = float(s.get("weight") or 0)
        quality = (w * reps) if w > 0 else reps
        per_day = by_ex.setdefault(ex, {})
        d = s.get("date")
        if quality > per_day.get(d, 0.0):
            per_day[d] = quality
    acc: dict[str, list] = {}
    for ex, per_day in by_ex.items():
        series = [per_day[d] for d in sorted(per_day)]
        if len(series) < 3:
            continue
        # Normalise to a unit-free FRACTIONAL growth rate (slope / mean level) so the
        # fallback is comparable across muscles AND to e1RM slopes (~lbs/session). The
        # raw weight×reps slope is huge (a 50-lb lift trends ~5–60), which would swamp
        # the cross-muscle MAGNITUDE consumers it also feeds — the exploration UCB
        # reward and the frequency bandit — making them rank by load, not response.
        mean_level = sum(series) / len(series)
        slope = compute_trend_slope(series) / max(1e-6, mean_level)
        for muscle in hypertrophy_muscles(ex):
            acc.setdefault(muscle, []).append(slope)
    return {m: sum(v) / len(v) for m, v in acc.items() if v}


# ── Daily-state refresh ────────────────────────────────────────────────────────

def _run_engine_script(script: str):
    import subprocess
    path = os.path.join(SCRIPT_DIR, script)
    print(f"  ── refreshing state: {script} ──")
    result = subprocess.run([sys.executable, path], cwd=SCRIPT_DIR)
    if result.returncode != 0:
        raise SystemExit(
            f"State refresh failed: {script} exited {result.returncode}. "
            f"Aborting before generation to avoid writing a program off stale state."
        )


def refresh_athlete_state():
    """Recompute athlete_state + engine_params before generating, so a standalone
    `python generate_weekly_program.py` run isn't reading stale engine output.

    Only compute_athlete_state.py runs here. mpc_prescriber.py deliberately does
    NOT run in this pre-generation step — see resync_todays_prescription() below,
    which runs it AFTER the week (including today) is written.

    Set SKIP_STATE_REFRESH=1 to opt out (e.g. the daily-engine workflow, which
    already runs both steps itself in the correct order).
    """
    if os.environ.get("SKIP_STATE_REFRESH"):
        print("  SKIP_STATE_REFRESH set — using existing engine state")
        return
    _run_engine_script("compute_athlete_state.py")


def resync_todays_prescription():
    """Re-run mpc_prescriber.py after program_workouts is (re)written.

    mpc_prescriber.py inherits today's split from program_workouts (F8:
    "Inheriting planned split for today") so the Today card never contradicts
    the weekly plan — program_workouts is the source of truth, training_prescription
    defers to it. Whenever THIS script writes a fresh program_workouts row for
    today, training_prescription is stale until something re-runs mpc_prescriber.

    Unlike refresh_athlete_state(), this is NOT gated on SKIP_STATE_REFRESH: the
    daily-engine cron runs prescribe (mpc_prescriber) BEFORE program (this script,
    with SKIP_STATE_REFRESH=1 because compute+prescribe already ran) — so the cron
    hits the identical staleness gap this function exists to close, just once a
    day instead of on every manual run. It must run unconditionally, every time.
    """
    _run_engine_script("mpc_prescriber.py")


# ── Main ──────────────────────────────────────────────────────────────────────

def main():
    global USER_ID
    if not USER_ID:
        USER_ID = resolve_user_id()
        print(f"  Resolved USER_ID: {USER_ID}")

    refresh_athlete_state()

    days_ahead_env = int(os.environ.get("DAYS_AHEAD", 0))
    if days_ahead_env > 0:
        days_to_generate = [TODAY + datetime.timedelta(days=i) for i in range(days_ahead_env)]
    else:
        # Generate to the end of the current week PLUS a buffer week. Stopping at the
        # week edge left zero margin: one failed or delayed Monday cron exposed the
        # base-template fallback (which for program bfea3f30 is byte-identical filler),
        # a Sunday workflow_dispatch computed days_remaining=0 and wrote a single day,
        # and browsing ahead in WeeklySchedule already fell through to the filler.
        days_remaining   = 6 - TODAY.weekday() + COVERAGE_BUFFER_DAYS
        days_to_generate = [TODAY + datetime.timedelta(days=i) for i in range(days_remaining + 1)]

    print(f"=== generate_weekly_program  {TODAY} ===")
    print(f"  Generating for: {[d.isoformat() for d in days_to_generate]}")

    # ── 1. Load engine state ──────────────────────────────────────────────────
    engine_rows = sb_get("engine_params", {
        "select": "*", "order": "date.desc", "limit": "1",
        "created_by": f"eq.{USER_ID}",
    })
    engine = engine_rows[0] if engine_rows else {}

    kalman    = BanisterKalman.from_dict(engine.get("kalman_state") or {})
    guardrail_state = engine.get("guardrail_state") or {}
    guardrail = SystemGuardrail.from_dict(guardrail_state)
    volume_engine = HypertrophyVolumeEngine.from_dict(guardrail_state.get("mrv_state") or {})
    progression_registry = StrengthProgressionRegistry.from_dict(guardrail_state.get("e1rm_registry") or {})
    exploration_manager  = ControlledExplorationManager.from_dict(
        guardrail_state.get("exploration_state") or {"parameters": MUSCLE_GROUPS}
    )
    # ── Rebuild strength registry from logged sets (the previously-missing wire).
    # The persisted e1rm_registry was never fed by anything — generate never
    # called log_set. Rebuild it from workout_logs each run via the shared
    # log_ingest module (idempotent, single source of truth with audit_strength).
    workout_log_rows = sb_get("workout_logs", {
        "select": "log_date,exercises,notes",
        "created_by": f"eq.{USER_ID}",
        "order": "log_date.desc", "limit": "365",
    })
    log_rows = normalize_workout_logs(workout_log_rows)
    progression_registry = StrengthProgressionRegistry()
    populate_registry(progression_registry, log_rows)
    print(f"  Strength registry rebuilt: {len(workout_log_rows)} logs, "
          f"{len(log_rows)} sets → {len(progression_registry.to_dict()['history'])} tracked lifts")
    # Step counter for exploration epsilon schedule (week index)
    step_count = int(guardrail_state.get("step_count") or 0)
    # Muscles the bandit probed (+1 set) last run — their reward gets recorded
    # this run now that a week of response data has accrued.
    last_explored = list(guardrail_state.get("last_explored") or [])

    # ── 2. Load recent athlete data ───────────────────────────────────────────
    athlete_rows = sb_get("athlete_state", {
        "select": "date,fatigue,recovery,cellular,vdot_zones,nutrition,nutrition_modulation",
        "order": "date.desc", "limit": "30",
        "created_by": f"eq.{USER_ID}",
    })

    load_history = []
    for row in reversed(athlete_rows):
        atl = (row.get("fatigue") or {}).get("atl")
        load_history.append(float(atl) if atl is not None else 0.0)

    latest_athlete = athlete_rows[0] if athlete_rows else {}
    cellular_state  = latest_athlete.get("cellular") or latest_athlete.get("cellular_state") or {}
    vdot_zones      = latest_athlete.get("vdot_zones") or {}
    # Only a timed-effort-validated VDOT may drive pace prescriptions; otherwise the
    # weekly runs go out as HR-zone work. See compute_athlete_state.py step 7.
    vdot            = (latest_athlete.get("vdot") or vdot_zones.get("current_vdot")) \
                      if vdot_zones.get("validated") else None
    
    # Load profile to obtain maintenance_kcal
    profile_rows = sb_get("user_profiles", {"select": "*", "limit": "1"})
    profile      = profile_rows[0] if profile_rows else {}

    # Athlete exercise preferences (user_profiles.exercise_preferences): canon-keyed
    # block/prefer lists the session generator honors. Blocked lifts are never
    # programmed; preferred lifts win their selection slot. Shared with the daily
    # prescriber so both engines surface the same movements.
    # A name that resolves to no catalog exercise is reported rather than dropped
    # on the floor — see engine/exercise_prefs.py.
    from engine.exercise_prefs import canon_prefs, canon_swaps
    from engine.session_generator import _EX_BY_NAME as _ALL_EX_NAMES
    blocked_ex, preferred_ex = canon_prefs(
        profile.get("exercise_preferences"), _ALL_EX_NAMES.keys(), label="weekly")
    swaps_ex = canon_swaps(profile.get("exercise_preferences"))

    # Equipment/location profile is deliberately NOT applied here. The weekly
    # template is the full-gym plan — the athlete's home base and what he trains
    # against most weeks. Location is a per-DAY fact, not a per-week one: he
    # decides at morning check-in whether today happens at Casper, and the daily
    # generator (mpc_prescriber.py) re-plans that day against the equipment
    # actually on hand. Baking a location into the whole week here meant one
    # Sunday spent away rewrote seven days of programming, and coming back to the
    # full gym mid-week left the plan still trimmed to dumbbells.

    if blocked_ex or preferred_ex:
        print(f"  Exercise prefs — blocked: {sorted(blocked_ex)}  preferred: {sorted(preferred_ex)}")
    
    nutrition = latest_athlete.get("nutrition") or {}
    # (The per-muscle cut MRV reduction this used to feed was removed with the dead
    # volume_engine block — F6: the cut is handled by the systemic recovery_budget
    # r_phase scalar, not a second per-muscle scaler that would double-count.)

    # ── Garmin recovery data (HRV / resting HR / sleep) ───────────────────────
    # Source of truth is recovery_metrics (written by the garmin-sync edge fn);
    # the old garmin_daily_stats table does not exist.
    recovery_rows = sb_get("recovery_metrics", {
        "select": "date,hrv,resting_hr,sleep_score",
        "created_by": f"eq.{USER_ID}",
        "order": "date.desc", "limit": "30",
    })
    hrv_z_3d = compute_readiness_z(recovery_rows)

    # ── Recent session history ────────────────────────────────────────────────
    prescription_rows = sb_get("training_prescription", {
        "select": "date,mpc_action,session_type,prescription",
        "created_by": f"eq.{USER_ID}",
        "order": "date.desc", "limit": "7",
    })
    
    def determine_split_from_row(r: dict) -> str:
        pres = r.get("prescription") or {}
        if isinstance(pres, str):
            try: pres = json.loads(pres)
            except: pres = {}
        if "split" in pres and pres["split"]:
            return pres["split"].lower()
        s_type = (r.get("session_type") or r.get("mpc_action") or "").lower()
        if "upper" in s_type or "lower" in s_type:
            return s_type
        if "full_body" in s_type or "full body" in s_type:
            return s_type
        if s_type in ("push", "pull", "legs"):
            return s_type
        exercises = pres.get("exercises") or []
        upper_count = sum(1 for ex in exercises if any(k in ex.get("name", "").lower() for k in ["bench", "press", "pull-up", "pulldown", "row", "curl", "raise", "fly", "push-up", "dip"]))
        lower_count = sum(1 for ex in exercises if any(k in ex.get("name", "").lower() for k in ["squat", "deadlift", "rdl", "lunges", "calf", "leg press", "leg extension", "hip thrust"]))
        if upper_count > lower_count:
            return "upper_a"
        elif lower_count > upper_count:
            return "lower_squat_primary"
        return s_type

    # Classify an actually-logged session as upper/lower from its exercises.
    # The freshness signal MUST reflect what Nolan did, not what was prescribed —
    # he routinely deviates (e.g. logged UPPER on a day the MPC prescribed lower),
    # and feeding _decide_split the prescription instead of the log is exactly how
    # it scheduled upper-on-upper.
    #
    # classify_log_split now comes from engine.session_generator so this script and
    # mpc_prescriber read history identically. The local copy that used to live here
    # could only ever emit "upper_a" or "lower_squat_primary", so the scheduler was
    # blind to hinge days and pull-led upper days and had nothing to alternate off.

    # Prefer real logs (deduped to one per date, most-recent-first), classify each,
    # then put oldest→newest so _decide_split's reversed() lookback sees the true
    # last session. Fall back to prescription-derived splits only if no logs exist.
    logged_splits = []
    seen_dates = set()
    for r in workout_log_rows:  # already ordered log_date.desc
        d = r.get("log_date")
        if d in seen_dates:
            continue
        seen_dates.add(d)
        s = classify_log_split(r.get("exercises"))
        if s:
            logged_splits.append(s)
        if len(logged_splits) >= 7:
            break
    if logged_splits:
        recent_session_types = list(reversed(logged_splits))
    else:
        recent_session_types = [
            determine_split_from_row(r)
            for r in reversed(prescription_rows)
        ]

    # Continuity across the generation boundary. The seed above is logged sessions
    # only, so regenerating a window that starts mid-week — or a fresh week butting
    # against last week's Sunday — doesn't see the sessions already PLANNED right
    # before the window, and the first generated day can double up the same split
    # (the back-to-back legs/upper bug). Seed off the latest planned-but-unlogged
    # day before the window so the alternation carries across the seam.
    window_start = days_to_generate[0]
    _planned_before = sb_get("program_workouts", {
        "select": "scheduled_date,title,focus", "created_by": f"eq.{USER_ID}",
        "scheduled_date": f"lt.{window_start.isoformat()}",
        "order": "scheduled_date.desc", "limit": "1"})
    if _planned_before:
        # Classify the preceding planned day from its title via the shared
        # title→split classifier (planned exercises store sets as an int so
        # classify_log_split, built for logged sets-lists, can't read them).
        _s = split_from_title(_planned_before[0].get("title"))
        _last_log = workout_log_rows[0].get("log_date") if workout_log_rows else None
        if _s and (_last_log is None or str(_planned_before[0].get("scheduled_date")) > str(_last_log)):
            recent_session_types.append(_s)
            if len(recent_session_types) > 7:
                recent_session_types.pop(0)

    # Never reprogram a day already trained. Regenerating today after he's logged a
    # session would plant a phantom session (e.g. today's plan flips to Upper while
    # he actually did Lower), and the next day then alternates off the phantom —
    # producing back-to-back same-split days. Generate only untrained days; the
    # alternation seeds off his most recent ACTUAL logged session above.
    _logged_dates = {str(r.get("log_date")) for r in workout_log_rows}
    days_to_generate = [d for d in days_to_generate if d.isoformat() not in _logged_dates]

    # ── Recent cardio TSS (from Garmin runs) ──────────────────────────────────
    cardio_rows = sb_get("garmin_activities", {
        "select": "activity_date,duration_seconds,distance_meters",
        # treadmill_running / trail_running etc. count as runs too
        "activity_type": "like.*running*",
        "created_by": f"eq.{USER_ID}",
        "order": "activity_date.desc", "limit": "7",
    })
    recent_run_tss = sum((float(r.get("duration_seconds") or 0) / 60.0) * 0.9 for r in cardio_rows)
    weekly_km      = sum(float(r.get("distance_meters") or 0) / 1000.0 for r in cardio_rows)

    # E13: cycling/swimming volume interferes with leg hypertrophy far less than running,
    # so pull it too and let the modality-aware interference (apply_endurance_interference)
    # carry a large aerobic base on the bike/pool without crushing leg recoverable volume.
    cycling_rows = sb_get("garmin_activities", {
        "select": "distance_meters", "activity_type": "like.*cycl*",
        "created_by": f"eq.{USER_ID}", "order": "activity_date.desc", "limit": "7"})
    swim_rows = sb_get("garmin_activities", {
        "select": "distance_meters", "activity_type": "like.*swim*",
        "created_by": f"eq.{USER_ID}", "order": "activity_date.desc", "limit": "7"})
    cycling_km = sum(float(r.get("distance_meters") or 0) / 1000.0 for r in cycling_rows)
    swim_km    = sum(float(r.get("distance_meters") or 0) / 1000.0 for r in swim_rows)
    # Running km from Garmin is treated as continuous (the conservative worst case); HIIT/
    # PST-pace runs would interfere less but Garmin doesn't tag intensity here.
    modality_km = {"running_continuous": weekly_km, "cycling": cycling_km, "swimming": swim_km}

    # Per-region soreness from the morning check-in (daily_readiness.soreness_snapshot).
    # athlete_state has no soreness column, so the previous read here was always 0 —
    # the orthopedic mileage cap and the MRV-downgrade rule never saw real soreness.
    soreness_rows = sb_get("daily_readiness", {
        "select": "checkin_date,soreness_snapshot",
        "created_by": f"eq.{USER_ID}",
        "order": "checkin_date.desc", "limit": "7",
    })
    snapshots = [r.get("soreness_snapshot") for r in soreness_rows]
    # soreness_snapshot is a 0–3 severity scale; the landmark/bandit/split rules
    # all threshold on a 0–10 scale (avg_soreness > 7). Convert once here with the
    # same 1+raw*3 mapping compute_athlete_state uses for its composite, so every
    # downstream consumer sees one scale instead of silently never firing.
    soreness_muscle = {
        m: [1.0 + v * 3.0 for v in vals]
        for m, vals in soreness_by_muscle(snapshots[:4]).items()  # last 4 days
    }
    quad_vals = soreness_muscle.get("quads", [])
    quad_soreness_avg = sum(quad_vals) / len(quad_vals) if quad_vals else 0.0

    # ── Enrollment ────────────────────────────────────────────────────────────
    enrollments = sb_get("program_enrollments", {
        "select": "*", "status": "eq.active",
        "order": "started_at.desc.nullslast", "limit": "1",
        "created_by": f"eq.{USER_ID}",
    })
    if not enrollments:
        # Finishing a program is not a failure. The enrollment flips itself to
        # `completed` on the last logged workout (useProgramQueries.js), so the
        # morning after a block ends this query legitimately returns nothing —
        # and exiting 1 red-lit the whole Daily Engine every day until someone
        # noticed. An alert that fires on an expected state trains you to ignore
        # the alert, which is worse than not having one.
        #
        # A genuine misconfiguration (no enrollment ever created, or every one
        # paused) still exits 1, because that one does need a hand.
        recent = sb_get("program_enrollments", {
            "select": "id,status,program_id,updated_at",
            "created_by": f"eq.{USER_ID}",
            "order": "updated_at.desc",
            "limit": "1",
        })
        last = recent[0] if recent else None
        if last and last.get("status") == "completed":
            print("  No active enrollment: the last program completed "
                  f"({last.get('updated_at', '')[:10]}).")
            print("  Nothing to re-anchor. Enroll in the next block to resume "
                  "weekly programming.")
            return
        if last and last.get("status") == "paused":
            print("  No active enrollment: the current program is paused.")
            print("  Nothing to re-anchor. Resume it to restart weekly programming.")
            return
        print("ERROR: No program enrollment found for this user.")
        sys.exit(1)

    enrollment   = enrollments[0]
    program_id   = enrollment["program_id"]
    # Programs tagged "no-engine" are hand-authored: every program_workouts /
    # program_workouts_pending write below (and the library write-through derived
    # from the engine's days) is skipped. State, learners and the prescription
    # still run normally.
    engine_owns_program = program_is_engine_owned(sb_get, program_id)
    if not engine_owns_program:
        print(f"  Program {program_id} is tagged '{NO_ENGINE_TAG}': engine will NOT "
              f"write program_workouts / program_workouts_pending for it.")
    current_week = int(enrollment.get("current_week") or 1)
    cycle_length = int(enrollment.get("days_per_week") or 7)

    raw_start        = enrollment.get("started_at") or enrollment.get("start_date") or ""
    enrollment_start = datetime.date.fromisoformat(raw_start[:10]) if raw_start else TODAY

    print(f"  Program: {program_id} | Week: {current_week} | Start: {enrollment_start}")
    if cellular_state:
        print(f"  Cellular — AMPK: {cellular_state.get('ampk', 0):.2f}  "
              f"mTORC1: {cellular_state.get('mtorc1', 0):.2f}")
    else:
        print("  Cellular state: none yet")
    print(f"  HRV z-3d: {hrv_z_3d:.2f}")
    print(f"  Recent session types: {recent_session_types}")
    print(f"  7-day run TSS: {recent_run_tss:.1f}  |  weekly_km: {weekly_km:.1f}")

    # ── 3. Strength progression analysis ─────────────────────────────────────
    print("\n  Strength progression commands:")
    # GOAL aggregates keyed by log_ingest.GOAL_LIFTS — bench = paused competition
    # (NOT the touch-and-go cheat), deadlift = conventional, squat = competition.
    goal_exercises = list(GOAL_LIFTS)
    for exercise in goal_exercises:
        cmd = progression_registry.get_command(exercise, hrv_z_3d)
        hist = progression_registry.get_history(exercise)
        latest = f"{hist[-1]:.0f}" if hist else "—"
        print(f"    {exercise:28s}: {cmd:13s} (latest e1RM {latest}, {len(hist)} sess)")

    # ── 4. Update volume landmarks ────────────────────────────────────────────
    # Per-muscle e1RM response — drives both the landmark loop and the bandit.
    perf_slopes = muscle_perf_slopes(progression_registry)
    # F2: fill the gaps with a lower-confidence top-set-quality slope so the focus
    # muscles that have no e1RM history (high-rep / bodyweight isolation) still get
    # a response signal instead of running open-loop on the prior forever. e1RM
    # always wins where present; fallback-only muscles are flagged so the learner
    # uses a higher obs_var for them.
    quality_slopes = muscle_quality_slopes(log_rows)
    fallback_muscles = set()
    for m, sl in quality_slopes.items():
        if m not in perf_slopes:
            perf_slopes[m] = sl
            fallback_muscles.add(m)

    # Idempotency: learn at most once per week. If we already produced a plan for
    # THIS week — or a partially-failed run already armed the learned_week marker —
    # skip ALL learner updates on re-run (just re-allocate below). The marker is
    # written BEFORE the first learner update so a crash between the learner
    # writes and the weekly_plans upsert can't double-count on retry.
    prev_plans = sb_get("weekly_plans", {
        "select": "week_start,set_targets,frequency_targets", "created_by": f"eq.{USER_ID}",
        "order": "week_start.desc", "limit": "1"})
    _this_week = (TODAY - datetime.timedelta(days=TODAY.weekday())).isoformat()
    _lw_rows = sb_get("athlete_params", {
        "select": "meta", "created_by": f"eq.{USER_ID}", "param_key": "eq.learned_week"})
    _lw_meta = ((_lw_rows[0].get("meta") if _lw_rows else None) or {})
    already_ran = bool(
        (prev_plans and str(prev_plans[0].get("week_start")) == _this_week)
        or str(_lw_meta.get("week_start")) == _this_week)
    if already_ran:
        print("  (already ran this week — skipping learner updates, re-allocating only)")
    else:
        sb_upsert("athlete_params", {
            "created_by": USER_ID, "param_key": "learned_week",
            "mean": 0.0, "variance": 1.0, "n_obs": 0, "mature": False,
            "meta": {"week_start": _this_week},
        }, conflict_cols="created_by,param_key")

    # 4a. Close last week's exploration loop: reward the muscle(s) we probed by
    #     their actual response, penalised by soreness. Only muscles with a real
    #     slope signal are scored — an un-measurable probe stays "unpulled" so
    #     UCB keeps it eligible instead of pinning its value at a fake zero.
    for muscle in (last_explored if not already_ran else []):
        slope = perf_slopes.get(muscle)
        if slope is None:
            continue
        sore_vals = soreness_muscle.get(muscle, [])
        avg_sore = sum(sore_vals) / len(sore_vals) if sore_vals else 0.0
        reward = slope - 0.5 * max(0.0, avg_sore - 7.0)
        exploration_manager.record_outcome(muscle, reward)
        print(f"  Bandit reward: {muscle} ← {reward:+.3f} "
              f"(slope {slope:+.3f}, soreness {avg_sore:.1f})")

    # 4b. (REMOVED — CONVERGENCE_AUDIT F7) The deterministic ±1 `learn_from_response`
    #     MRV learner ran here on the same signals as the authoritative Bayesian
    #     `update_mrv` (§6a below), but wrote only to the in-memory volume_engine that
    #     never reached the plan — wasted compute and a drift hazard. update_mrv (which
    #     upserts athlete_landmarks, the dict the allocator reads) is the single MRV
    #     learner now. Per-muscle running interference (F6) is wired into landmarks_lc
    #     at the allocator below; the cut is left to the systemic r_phase scalar.

    # ── 5. Exploration probe ──────────────────────────────────────────────────
    # E8 (bounded self-experimentation): the probe is computed LATER (§6a-probe, after
    # the landmark posteriors and any active controlled test are known) so it can be gated
    # on posterior UNCERTAINTY and kept to one-probe-at-a-time. It is applied to the LIVE
    # allocator landmarks (landmarks_lc) at §6b. Initialised here for clarity.
    exploration_delta = {}
    new_last_explored = []

    # ── 5b. Notes + deviations → exercise-value learning ──────────────────────
    # Read what Nolan WROTE and what he actually DID, and fold both into the
    # per-exercise value posterior so next week programs the movements he responds
    # to / reaches for and backs off the ones he flags. Acts fast (a single note
    # moves things) but a swap is only a one-off vote — repetition is what sticks.
    notes_signals = parse_workout_notes(workout_log_rows, today_iso=TODAY.isoformat())
    prescribed_rows = sb_get("program_workouts", {
        "select": "scheduled_date,exercises", "created_by": f"eq.{USER_ID}",
        "scheduled_date": f"gte.{(TODAY - datetime.timedelta(days=21)).isoformat()}",
        "order": "scheduled_date.desc"})
    deviations = track_deviations(prescribed_rows, workout_log_rows, today_iso=TODAY.isoformat())

    # ── Session-size learner (2026-08-04) ─────────────────────────────────────
    # How many exercises Nolan actually runs vs how many were prescribed. Until
    # now nothing consumed this: the deviation votes only re-ranked WHICH
    # movements filled a fixed slot count, so no amount of him cutting the card
    # short could shrink the session. The target walks toward his revealed size
    # and feeds athlete_profile.target_exercises_per_session on the next build.
    session_size_learned = ((engine.get("guardrail_state") or {})
                            .get("synthesis_state") or {}).get("session_size")
    if not already_ran:
        _new_size = update_session_size(session_size_learned, deviations.get("session_size"))
        if _new_size is not None:
            _ss = deviations["session_size"]
            print(f"  Session size: prescribed {_ss['prescribed_mean']} → "
                  f"logged {_ss['logged_mean']} (n={_ss['n']}) — "
                  f"target {session_size_learned or 'seed'} → {_new_size}")
            session_size_learned = _new_size

    _ev_rows = sb_get("athlete_params", {
        "select": "*", "created_by": f"eq.{USER_ID}", "param_key": "eq.exercise_values"})
    ev_meta = ((_ev_rows[0].get("meta") if _ev_rows else None) or {})
    # Key hygiene: canon() has tightened over time (case folding, abbreviation
    # expansion, singularization), so posteriors stored under stale keys would
    # orphan. Re-canon every stored key and merge duplicates (n-weighted mean,
    # tightest var) — a no-op once all keys are already canonical.
    _merged_ev = {}
    for _k, _v in ev_meta.items():
        _ck = canon(_k)
        if _ck in _merged_ev:
            _a, _b = _merged_ev[_ck], dict(_v or {})
            _na, _nb = int(_a.get("n", 0)), int(_b.get("n", 0))
            _n = _na + _nb
            _merged_ev[_ck] = {
                "mean": round(((float(_a.get("mean", 0.0)) * _na)
                               + (float(_b.get("mean", 0.0)) * _nb)) / _n, 4) if _n else 0.0,
                "var":  min(float(_a.get("var", 1.0)), float(_b.get("var", 1.0))),
                "n":    _n,
            }
        else:
            _merged_ev[_ck] = dict(_v or {})
    ev_meta = _merged_ev

    # One reward per exercise touched by any signal this week, then a posterior
    # update. Guarded by already_ran so a same-week re-run can't double-count.
    if not already_ran:
        _ex_history = progression_registry.to_dict().get("history", {})
        touched = (set(_ex_history)
                   | set(deviations["chosen"]) | set(deviations["dropped"])
                   | set(notes_signals["sentiment"]) | set(notes_signals["too_easy"])
                   | set(notes_signals["too_hard"])
                   | {k for k in notes_signals["caution"] if " " in k or k in _ex_history})
        # Session-level pain notes caution by MUSCLE, not exercise — attribute
        # them to the exercises actually logged in the notes window whose
        # muscles intersect the caution, so the offending lift's posterior
        # takes the pain penalty too (not just this week's selection).
        _notes_cutoff = (TODAY - datetime.timedelta(days=14)).isoformat()
        _recent_logged = {canon(ex.get("name") or "")
                          for r in workout_log_rows
                          if str(r.get("log_date") or "") >= _notes_cutoff
                          for ex in (r.get("exercises") or [])}
        for name in touched:
            hist = _ex_history.get(name, [])
            slope = compute_trend_slope(hist) if len(hist) >= 3 else None
            # Collect every caution entry that touches this exercise — its own name
            # or any muscle it trains — and take the strongest signal (F13). A single
            # low-severity mention de-prioritises; the hard veto needs corroboration.
            _cau = notes_signals["caution"]
            _hits = [_cau[k] for k in (
                       [name] + ([m for m in hypertrophy_muscles(name)]
                                 if name in _recent_logged else []))
                     if k in _cau]
            pain = bool(_hits)
            pain_severity = max((int(h.get("severity", 0)) for h in _hits), default=0)
            pain_mentions = max((int(h.get("mentions", 0)) for h in _hits), default=0)
            reward = exercise_reward(
                slope,
                deviations["chosen"].get(name, 0),
                deviations["dropped"].get(name, 0),
                notes_signals["sentiment"].get(name, 0.0),
                notes_signals["too_easy"].get(name, 0),
                pain=pain,
                hard_mentions=notes_signals["too_hard"].get(name, 0),
                pain_severity=pain_severity,
                pain_mentions=pain_mentions,
                set_delta=deviations["set_delta"].get(name, 0.0),
            )
            if reward != 0.0:
                ev_meta = update_exercise_value(ev_meta, name, reward)
        sb_upsert("athlete_params", {
            "created_by": USER_ID, "param_key": "exercise_values",
            "mean": 0.0, "variance": 1.0,
            "n_obs": sum(int(v.get("n", 0)) for v in ev_meta.values()),
            "mature": False, "meta": ev_meta,
        }, conflict_cols="created_by,param_key")

    # Maps consumed by the session generator: learned value per movement, and the
    # note-caution dict (keyed by exercise canon + landmark muscle).
    exercise_values = {name: float(v.get("mean", 0.0)) for name, v in ev_meta.items()}
    caution = notes_signals["caution"]
    weakness = dict(notes_signals["weakness"])   # {lift: {region}} → aim assistance
    # Structured set-level failure tags are higher-confidence than parsed free text —
    # merge them in (overriding the note-derived region) so a tagged bench lockout
    # reliably drives triceps-biased assistance (_pick_assistance / _WEAKNESS_ACCESSORY).
    _fail = parse_set_failures(workout_log_rows, today_iso=TODAY.isoformat())
    _fail_weakness = _fail["weakness"]
    mechanism_flags = _fail["mechanism_flags"]
    for _lift, _w in _fail_weakness.items():
        weakness[_lift] = _w
    if (_sp := format_sticking_summary(_fail_weakness)):
        print(_sp)
    note_flags = notes_signals["flags"] + deviations["events"][:4]
    if note_flags:
        print(f"  Notes/deviation signals: {note_flags[:6]}")

    # ── 6. MILP synthesis ─────────────────────────────────────────────────────
    reserve_score = compute_reserve_score(hrv_z_3d)

    # ACWR — prefer the true value from athlete_state (acute 7d / chronic weekly
    # avg). Fall back to the legacy reconstruction only if absent.
    acwr_global = (latest_athlete.get("fatigue") or {}).get("acwr")
    if acwr_global is None:
        acwr_global = 1.0
        if len(load_history) >= 7:
            acute      = sum(load_history[-7:]) / 7.0
            chronic    = sum(load_history[-28:]) / max(len(load_history[-28:]), 1)
            acwr_global = acute / (chronic + 1e-5)
    acwr_global = float(acwr_global)

    user_prefs = {
        "max_daily_sets":    int(os.environ.get("MAX_DAILY_SETS", 20)),
        "min_strength_days": 4,
    }

    # ── 6a. Bayesian learners (ADAPTIVE_ENGINE_DESIGN.md §4) ──────────────────
    # Update each muscle's MRV posterior + frequency bandit from last week's
    # planned volume vs measured response. The allocator then reads the LEARNED
    # landmarks (athlete_landmarks), so the program personalizes over time.
    prior_mrv = {m: LANDMARK_PRIORS.get(m, {}).get("mrv", 18) for m in MUSCLE_GROUPS}
    cur_phase = (latest_athlete.get("nutrition") or {}).get("phase")  # F9: suppress MRV-down on a cut
    lm_rows = sb_get("athlete_landmarks", {"select": "*", "created_by": f"eq.{USER_ID}"})
    landmarks_db = {r["muscle"]: dict(r) for r in (lm_rows or [])}
    prev_targets = (prev_plans[0].get("set_targets") if prev_plans else {}) or {}
    prev_freq    = (prev_plans[0].get("frequency_targets") if prev_plans else {}) or {}
    freq_rows = sb_get("athlete_params", {"select": "*", "created_by": f"eq.{USER_ID}",
                                          "param_key": "like.freq.*"}) or []
    freq_params = {r["param_key"]: dict(r) for r in freq_rows}

    learned_freq = {}
    for m in (MUSCLE_GROUPS if not already_ran else []):
        row = landmarks_db.get(m)
        if not row:
            # Newly added landmark muscle with no DB row yet: seed it from the
            # priors so it joins the learning loop and volume-test rotation.
            p = LANDMARK_PRIORS.get(m, {"mev": 6, "mav": 12, "mrv": 18})
            row = {"mev": p["mev"], "mav": p["mav"], "mrv": p["mrv"],
                   "mrv_mean": float(p["mrv"]), "mrv_var": 9.0,
                   "n_obs": 0, "mature": False}
            landmarks_db[m] = row
        sore_vals = soreness_muscle.get(m, [])
        avg_sore  = (sum(sore_vals) / len(sore_vals)) if sore_vals else 0.0
        _obs_var = FALLBACK_OBS_VAR if m in fallback_muscles else OBS_VAR
        upd = update_mrv(row, prev_targets.get(m), perf_slopes.get(m), avg_sore,
                         prior_mrv[m], phase=cur_phase, obs_var=_obs_var)
        row.update(upd)
        sb_upsert("athlete_landmarks", {
            "created_by": USER_ID, "muscle": m, "mev": row["mev"],
            "mav": upd["mav"], "mrv": upd["mrv"], "mrv_mean": upd["mrv_mean"],
            "mrv_var": upd["mrv_var"], "n_obs": upd["n_obs"], "mature": upd["mature"],
        }, conflict_cols="created_by,muscle")
        # Frequency bandit: reward = this muscle's slope at the freq it was run.
        if perf_slopes.get(m) is not None and prev_freq.get(m):
            meta = (freq_params.get(f"freq.{m}") or {}).get("meta") or {}
            meta = update_frequency(meta, int(prev_freq[m]), float(perf_slopes[m]))
            sb_upsert("athlete_params", {
                "created_by": USER_ID, "param_key": f"freq.{m}",
                "mean": best_frequency(meta), "variance": 1.0,
                "n_obs": sum(a.get("n", 0) for a in meta.values()),
                "mature": any(a.get("n", 0) >= 3 for a in meta.values()), "meta": meta,
            }, conflict_cols="created_by,param_key")
            if any(a.get("n", 0) >= 3 for a in meta.values()):
                learned_freq[m] = best_frequency(meta)

    matured = sum(1 for r in landmarks_db.values() if r.get("mature"))
    print(f"  Learners: {matured}/{len(landmarks_db) or len(MUSCLE_GROUPS)} muscles MRV-personalized")

    # ── 6a-test. Controlled exploration: volume-tolerance test (§6) ───────────
    # Actively probe a muscle's MRV by ramping it above MAV; a completed ramp
    # feeds a LOW-noise observation to the learner. One test at a time, never on a cut.
    phase_test = (latest_athlete.get("nutrition") or {}).get("phase")
    # Both types are fetched, and each steps on its own. They used to share one
    # `active_test` slot with limit=1, which silently broke the moment a second type
    # existed: the newest row won the slot and the other test simply stopped
    # advancing (a calves ramp froze at week 2 the day the side-delt block started).
    tests = sb_get("controlled_tests", {"select": "*", "created_by": f"eq.{USER_ID}",
                   "status": "eq.active",
                   "test_type": "in.(volume_tolerance,specialization)",
                   "order": "created_at.desc", "limit": "5"})
    active_vol  = get_active([t for t in tests if t.get("test_type") == "volume_tolerance"])
    active_spec = get_active([t for t in tests if t.get("test_type") == "specialization"])
    # A specialization block is a one-off designed study, not a recurring loop like
    # the volume-tolerance probe: schedule the first one, then never auto-schedule
    # another. The next subject is a decision Nolan makes, not a scheduler default.
    _spec_ever_scheduled = bool(sb_get("controlled_tests", {
        "select": "id", "created_by": f"eq.{USER_ID}",
        "test_type": "eq.specialization", "limit": "1"}))
    if active_vol and not already_ran:
        tm = (active_vol.get("baseline") or {}).get("muscle")
        sv = soreness_muscle.get(tm, [])
        avg_sore = (sum(sv) / len(sv)) if sv else 0.0
        updated, obs = step_volume_test(active_vol, perf_slopes.get(tm),
                                        avg_sore, prev_targets.get(tm) or 0)
        sb_patch("controlled_tests", {"id": f"eq.{active_vol['id']}"},
                 {"status": updated["status"], "baseline": updated["baseline"],
                  "result": updated.get("result")})
        if obs and tm in landmarks_db:
            upd = apply_mrv_observation(landmarks_db[tm], obs["obs"], obs["obs_var"], prior_mrv.get(tm, 18))
            landmarks_db[tm].update(upd)
            sb_upsert("athlete_landmarks", {
                "created_by": USER_ID, "muscle": tm, "mev": landmarks_db[tm]["mev"],
                "mav": upd["mav"], "mrv": upd["mrv"], "mrv_mean": upd["mrv_mean"],
                "mrv_var": upd["mrv_var"], "n_obs": upd["n_obs"], "mature": upd["mature"],
            }, conflict_cols="created_by,muscle")
            print(f"  Volume-tolerance test COMPLETE: {tm} → MRV obs {obs['obs']} (mature={upd['mature']})")
            active_vol = None
        else:
            active_vol = updated
            print(f"  Volume-tolerance test active: {tm} (ramp week {updated['baseline']['week']})")
    elif can_schedule(active_vol, phase_test) and not already_ran:
        tm = pick_volume_test_muscle(landmarks_db, profile.get("muscle_emphasis") or MUSCLE_EMPHASIS)
        # never probe a muscle an active specialization block is measuring
        if tm and tm in spec_locked_muscles(active_spec):
            tm = None
        if tm:
            sb_insert("controlled_tests", {
                **schedule_volume_test(tm, float(landmarks_db[tm].get("mrv_mean", 18)), TODAY.isoformat()),
                "created_by": USER_ID})
            active_vol = {"test_type": "volume_tolerance", "baseline": {"muscle": tm, "week": 1}}
            print(f"  Scheduled volume-tolerance test: {tm}")

    # ── 6a-spec. Specialization block (independent of the volume probe above) ──
    if active_spec and not already_ran:
        _b = active_spec.get("baseline") or {}
        _sm, _cm = _b.get("muscle"), _b.get("control")
        updated, obs = step_specialization_test(active_spec, perf_slopes.get(_sm),
                                                perf_slopes.get(_cm))
        sb_patch("controlled_tests", {"id": f"eq.{active_spec['id']}"},
                 {"status": updated["status"], "baseline": updated["baseline"],
                  "result": updated.get("result")})
        if obs:
            r = updated["result"]
            print(f"  Specialization test COMPLETE: {_sm} ({r['arm']}) vs {_cm} — "
                  f"contrast {r['contrast']} over {r['weeks']} wk"
                  + (" [e1RM proxy, not circumference]" if r["proxy_readout"] else "")
                  + (" [INCONCLUSIVE: missing slopes]" if r["inconclusive"] else ""))
            active_spec = None
        else:
            active_spec = updated
            print(f"  Specialization test active: {_sm} ({_b.get('arm')}) vs {_cm} "
                  f"(week {updated['baseline']['week']}/{_b.get('weeks_total')})")
    elif can_schedule_specialization(active_vol, phase_test,
                                     SPEC_FIRST_MUSCLE, SPEC_FIRST_CONTROL) \
            and not already_ran \
            and not _spec_ever_scheduled:
        # First subject: side delts, FREQUENCY arm (Nolan, 2026-08-04). The
        # intervention is already live — MANDATORY_ISOLATION_MUSCLES puts a lateral
        # raise in every session, taking side delts from ~2-3x/wk to 6-7x/wk — so
        # week 1 changes no programming. This row exists to stamp the start state,
        # hold the control, and stop the bandit from touching either muscle.
        # Control is rear delts: same session, same equipment, left at its normal
        # frequency because nothing in the mandatory-isolation change touched it.
        # Stamped at schedule time so the readout cannot be chosen after the fact.
        # No tape-measure input exists in the app, so the start state is the e1RM
        # slope and weekly set count for both arms — a strength proxy, flagged as
        # such on the result row.
        _start = {"slopes": {SPEC_FIRST_MUSCLE: perf_slopes.get(SPEC_FIRST_MUSCLE),
                             SPEC_FIRST_CONTROL: perf_slopes.get(SPEC_FIRST_CONTROL)},
                  "sets": {SPEC_FIRST_MUSCLE: prev_targets.get(SPEC_FIRST_MUSCLE),
                           SPEC_FIRST_CONTROL: prev_targets.get(SPEC_FIRST_CONTROL)}}
        sb_insert("controlled_tests", {
            **schedule_specialization_test(SPEC_FIRST_MUSCLE, SPEC_FIRST_CONTROL,
                                           TODAY.isoformat(), arm="frequency",
                                           readout="e1rm", start=_start,
                                           phase=phase_test),
            "created_by": USER_ID})
        active_spec = {"test_type": "specialization",
                       "baseline": {"muscle": SPEC_FIRST_MUSCLE,
                                    "control": SPEC_FIRST_CONTROL,
                                    "arm": "frequency", "week": 1}}
        print(f"  Scheduled specialization test: {SPEC_FIRST_MUSCLE} frequency "
              f"vs {SPEC_FIRST_CONTROL} (readout e1RM proxy — no tape input exists)")

    # ── 6a-probe. Exploration probe (E8: bounded self-experimentation) ────────
    # Now that the landmark posteriors and any active controlled test are known, fire at
    # most ONE bandit probe, gated on UNCERTAINTY:
    #   - Suppressed entirely while a volume-tolerance test is running — never more than
    #     one active probe (one muscle × one variable) at a time.
    #   - Eligible muscles are those whose MRV posterior is still WIDE (not yet mature =
    #     Clues/Patterns phase). As posteriors converge to Established the eligible set
    #     shrinks and exploration decays toward zero (aggressive early, near-silent once
    #     converged). The +1-set magnitude is a bounded, recovery-safe probe.
    #   - Suppressed while the fatigue guardrail is not NORMAL. The spec used to cite a
    #     "hazard_score > 0.6" halt; no hazard score was ever implemented anywhere in
    #     the engine and that 0.6 appears in no source (Science-Unified.md:730's pseudocode
    #     uses 0.8). Rather than invent a threshold, gate on SystemGuardrail's real,
    #     already-calibrated overreach detector — same intent, grounded constants.
    _test_running = bool(active_vol)
    _fatigue_state = guardrail.check_overreaching([], [], acwr_global)["fatigue_state"]
    # Advisory only: fatigue state is logged, never suppresses the probe.
    _fatigue_halt = False
    if _fatigue_state != "NORMAL":
        print(f"  Fatigue state {_fatigue_state} (advisory, probe still runs).")
    if not already_ran and not _test_running and not _fatigue_halt:
        # A running specialization block locks BOTH its arms out of the bandit. A
        # +1-set probe on the control would destroy the contrast the block exists to
        # measure; one on the specialized muscle would confound the arm under test.
        _locked = spec_locked_muscles(active_spec)
        if _locked:
            print(f"  Exploration locked out of {sorted(_locked)} — specialization block active.")
        _eligible = {m for m in MUSCLE_GROUPS
                     if not (landmarks_db.get(m) or {}).get("mature") and m not in _locked}
        exploration_delta = exploration_manager.get_exploration_delta(step_count, eligible=_eligible)
        if exploration_delta:
            print(f"  Exploration probe ({len(_eligible)} immature eligible): {exploration_delta}")
        elif not _eligible:
            print("  Exploration: all posteriors converged — probing is silent (E8 decay).")
        new_last_explored = list(exploration_delta.keys())
    elif _test_running:
        print("  Exploration probe suppressed — volume-tolerance test active (one probe at a time).")

    # ── 6a-pst. PST diagnostic scheduler (§6.4) — benchmark every 4 weeks ─────
    if not already_ran:
        pst_rows = sb_get("pst_tests", {"select": "test_date", "created_by": f"eq.{USER_ID}",
                          "order": "test_date.desc", "limit": "1"})
        last_pst = pst_rows[0].get("test_date") if pst_rows else None
        active_pst = sb_get("controlled_tests", {"select": "id", "created_by": f"eq.{USER_ID}",
                            "status": "eq.active", "test_type": "eq.pst_diagnostic", "limit": "1"})
        if should_schedule_pst(last_pst, TODAY, bool(active_pst)):
            sb_insert("controlled_tests", {**schedule_pst_diagnostic(TODAY.isoformat()), "created_by": USER_ID})
            print(f"  Scheduled PST diagnostic (last PST: {last_pst or 'never'})")

    # ── 6b. Weekly volume allocator (ADAPTIVE_ENGINE_DESIGN.md §2) ────────────
    # Reads the LEARNED landmarks (fallback to priors), goal-weighted under the
    # recovery budget. Frequency uses learned-mature values where available.
    # Priors for every muscle, overlaid with LEARNED rows where they exist — so a
    # newly added landmark muscle (no DB row yet) still enters the allocator.
    landmarks_lc = {m: dict(LANDMARK_PRIORS[m]) for m in LANDMARK_PRIORS}
    for m, r in (landmarks_db or {}).items():
        landmarks_lc[m] = {"mev": float(r["mev"]), "mav": float(r["mav"]), "mrv": float(r["mrv"])}

    # Per-muscle running interference on the LIVE landmarks (F6) — the cut is left
    # to the systemic r_phase scalar in recovery_budget to avoid double-counting.
    apply_endurance_interference(landmarks_lc, modality_km)

    # Snapshot pre-probe landmarks so plan_week can also be run WITHOUT the bump
    # below — needed to tell whether the probe actually got funded through the
    # shared budget or needs an explicit top-up (see F14/Change-3 after plan_week).
    landmarks_lc_unprobed = {m: dict(v) for m, v in landmarks_lc.items()}

    # Exploration probe (F3): raise the probed muscle's MRV ceiling by the delta so
    # the allocator actually funds the extra set this week (capped at prior+2). This
    # is the wiring that was missing — the delta used to land in a discarded dict.
    for mm, extra in exploration_delta.items():
        if mm in landmarks_lc:
            cap = float(LANDMARK_PRIORS.get(mm, {}).get("mrv", landmarks_lc[mm]["mrv"])) + 2
            landmarks_lc[mm]["mrv"] = min(landmarks_lc[mm]["mrv"] + extra, cap)

    # Active volume-tolerance test → raise the probed muscle's MRV ceiling so the
    # allocator ramps its volume above MAV this week.
    if active_vol:
        for mm, boosted in ramp_target(active_vol, landmarks_lc).items():
            if mm in landmarks_lc:
                landmarks_lc[mm]["mrv"] = max(landmarks_lc[mm]["mrv"], boosted)
    tsb_now   = float((latest_athlete.get("fatigue") or {}).get("tsb") or 0.0)
    phase_now = (latest_athlete.get("nutrition") or {}).get("phase")
    days_to_deadline = max(0, (DEADLINE - TODAY).days)
    # Flat, for the same reason the reward weights are flat: this ramp was pinned at
    # its 1.5 ceiling from Aug 31 onward, permanently inflating PST volume in the
    # allocator's weekly plan. No urgency multiplier against a soft target.
    pst_mult  = 1.0
    deadline_mult = {"strength": 1.0, "hypertrophy": 1.0, "pst": pst_mult}
    goal_prio = profile.get("goal_priorities") or default_goal_priorities(profile.get("training_phase"))
    emphasis  = profile.get("muscle_emphasis") or MUSCLE_EMPHASIS
    vdot_gap  = float(vdot_zones.get("vdot_gap") or 0.0)
    # Gap #4: per-joint-action weekly volume (Clark Kent counting unit), read-only
    # diagnostic until now — session_generator uses `below_target` patterns to
    # break exercise-selection ties toward the underserved pattern (e.g. OHP over
    # yet another bench variant when vertical_push reads zero for the week).
    joint_action_volume = latest_athlete.get("joint_action_volume") or {}

    # E9: feed the nutrition modulator's deficit (the driver of its previously-dead
    # mrv_adj = base·(1 − ETA·deficit_ratio)) into the allocator's recovery-cost term
    # (E3) as the inverse compression. This is COMPLEMENTARY to — not a duplicate of —
    # the flat systemic r_phase cut in recovery_budget (which handles the categorical
    # "cut" budget): r_phase scales the total budget, while this adds the continuous,
    # deficit-magnitude-scaled per-muscle recovery-cost shape, biting on muscles pushed
    # toward MRV. (The deficit also slows fatigue clearance via tau_fat_adj → Kalman →
    # lower TSB → smaller budget; see compute_athlete_state E9 wiring.)
    _deficit_ratio = float((latest_athlete.get("nutrition_modulation") or {}).get("deficit_ratio") or 0.0)
    recovery_cost_mult = 1.0 / max(0.5, 1.0 - ETA_DEFICIT * _deficit_ratio)

    plan = plan_week(landmarks_lc, tsb_now, phase_now, goal_prio, deadline_mult,
                     days_available=7, vdot_gap=vdot_gap, learned_freq=learned_freq,
                     muscle_emphasis=emphasis, recovery_cost_mult=recovery_cost_mult)
    if _deficit_ratio > 0:
        print(f"  E9 deficit coupling: deficit_ratio={_deficit_ratio:.2f} → "
              f"recovery_cost_mult={recovery_cost_mult:.3f}")
    weekly_targets = {m: int(v) for m, v in plan["set_targets"].items()}

    # F14/Change-3: when the recovery budget binds near ΣMEV (e.g. deep into a cut),
    # step 2 of allocate() never gets to spend on marginal value at all, so raising
    # the probed muscle's MRV ceiling above is a no-op — the probe needs volume it
    # was never going to get from the shared budget. Detect that (funded == the
    # no-probe baseline) and, if so, explicitly move the probe's sets from whichever
    # OTHER muscle currently sits at the lowest marginal value — budget-neutral
    # (ΣweeklyTargets unchanged) so this doesn't loosen the recovery-gated budget,
    # it just guarantees the probe is actually visible instead of silently dropped.
    if exploration_delta:
        baseline_plan = plan_week(landmarks_lc_unprobed, tsb_now, phase_now, goal_prio,
                                   deadline_mult, days_available=7, vdot_gap=vdot_gap,
                                   learned_freq=learned_freq, muscle_emphasis=emphasis,
                                   recovery_cost_mult=recovery_cost_mult)
        baseline_targets = {m: int(v) for m, v in baseline_plan["set_targets"].items()}
        weights = plan.get("weights") or {}
        for mm, extra in exploration_delta.items():
            extra = int(extra)
            if mm not in weekly_targets or extra <= 0:
                continue
            got = weekly_targets[mm] - baseline_targets.get(mm, weekly_targets[mm])
            still_owed = extra - max(0, got)
            if still_owed <= 0:
                continue
            # Pick donor(s): the muscle(s) with the lowest marginal value at their
            # CURRENTLY funded level, excluding the probed muscle itself and never
            # taking a muscle below its own MEV.
            for _ in range(still_owed):
                donor, donor_v = None, None
                for m in weekly_targets:
                    if m == mm or weekly_targets[m] <= int(landmarks_lc.get(m, {}).get("mev", 0)):
                        continue
                    v = marginal_value(weekly_targets[m], weights.get(m, 0.0), landmarks_lc.get(m, {}),
                                        recovery_cost_mult)
                    if donor_v is None or v < donor_v:
                        donor, donor_v = m, v
                if donor is None:
                    break  # nothing left to donate from without breaching a MEV floor
                weekly_targets[donor] -= 1
                weekly_targets[mm] += 1
            print(f"  Exploration top-up: {mm} +{still_owed} set(s) "
                  f"(budget-neutral, probe wasn't reaching the shared budget)")

    print(f"\n  Reserve score: {reserve_score:.2f}  |  ACWR: {acwr_global:.2f}")
    print(f"  Allocator budget: {plan['budget']} sets  |  goal_prio: {goal_prio}  pst_mult: {pst_mult:.2f}")
    print(f"  Weekly set targets: {weekly_targets}")

    # Persist the weekly plan (what session gen / the brief can surface).
    week_start = (TODAY - datetime.timedelta(days=TODAY.weekday())).isoformat()  # Monday
    sb_upsert("weekly_plans", {
        "created_by": USER_ID,
        "week_start": week_start,
        "set_targets": weekly_targets,
        "frequency_targets": plan["frequency_targets"],
        "run_plan": plan["run_plan"],
        "rationale": (f"budget {plan['budget']} sets; goal_prio {goal_prio}; emphasis {emphasis}; "
                      f"pst_mult {pst_mult:.2f}; {matured}/{len(landmarks_db) or len(MUSCLE_GROUPS)} muscles MRV-personalized"
                      + (f"; signals: {'; '.join(note_flags[:4])}" if note_flags else "")),
    }, conflict_cols="created_by,week_start")

    # ── 6b. Determine split framework ─────────────────────────────────────────
    days_to_deadline = (DEADLINE - TODAY).days
    compliance_rate = float(((engine.get("guardrail_state") or {}).get("synthesis_state") or {}).get("compliance_rate", 0.80))

    goal_perf_slopes = []
    for ex_name in GOAL_LIFTS:
        hist = progression_registry.get_history(ex_name)
        if len(hist) >= 3:
            x = np.arange(len(hist))
            goal_perf_slopes.append(float(np.polyfit(x, hist, 1)[0]))
    perf_trend = sum(goal_perf_slopes) / len(goal_perf_slopes) if goal_perf_slopes else 0.0

    split_framework = determine_optimal_split_framework(
        compliance_rate, quad_soreness_avg, perf_trend, days_to_deadline
    )
    print(f"  Split framework: {split_framework}  compliance={compliance_rate:.0%}  soreness={quad_soreness_avg:.2f}")

    # ── 7. Per-day generation ─────────────────────────────────────────────────
    # Snapshot the REAL Kalman/guardrail state before the loop: the per-day
    # generation below advances them with PROJECTED future loads (for scoring
    # only), and persisting that simulated state would double-count up to 7 days
    # of phantom load once the daily compute steps it again with actual loads.
    kalman_pre    = BanisterKalman.from_dict(kalman.to_dict())
    guardrail_pre = SystemGuardrail.from_dict(guardrail.to_dict())
    # Polarized run placement is adaptive (no fixed weekday template): track how many
    # quality/long runs have been placed so the week hits ~2 quality + 1 long, landed
    # on upper/cardio days rather than heavy leg days.
    quality_placed, long_placed = 0, 0
    # ...and how many of each the allocator's polarized plan actually asked for.
    # `plan["run_plan"]` (allocator.build_run_plan) scales the hard-run count with the
    # PST readiness gap; it used to be written to weekly_plans.run_plan and read by
    # nothing, while pick_run_slot ran on hardcoded 2-quality/1-long defaults. Wire it
    # through so the PST target has a real lever.
    _run_plan = plan.get("run_plan") or []
    max_quality = sum(int(r.get("count", 0)) for r in _run_plan
                      if r.get("intensity") == "hard") or 2
    max_long = sum(int(r.get("count", 0)) for r in _run_plan
                   if r.get("type") == "long") or 1
    # Convergent scheduler tally: how many sessions each muscle has had THIS CALENDAR
    # WEEK. Under-trained groups show a remaining deficit and get programmed next;
    # groups already at their weekly frequency target show none. The selector also
    # applies a recovery penalty so a just-trained region isn't repeated the next day.
    # Together that is "read my data and program forward like a trainer." The loop
    # below keeps adding to this tally as it places each generated day.
    #
    # This MUST be scoped to the current week, because frequency_targets are per-week.
    # It used to be seeded from recent_session_types — a rolling SEVEN-SESSION window
    # that crosses week boundaries — so by mid-week every muscle had been counted 3-4
    # times against a target of 3, every deficit went negative, every split scored
    # exactly 0.000, and the winner fell out of the candidate list's declaration order.
    # That is what programmed an Upper day the day after an Upper day.
    _week_start = TODAY - datetime.timedelta(days=TODAY.weekday())
    week_muscle_counts = week_muscle_counts_from_logs(workout_log_rows, _week_start)
    freq_targets_conv = plan.get("frequency_targets") or {}
    # Library auto-save dedup set: existing workout-library titles, fetched once
    # per run. Generated sessions whose title isn't in the library yet get saved
    # as reusable templates; re-runs and repeat titles no-op.
    _lib_rows = sb_get("workouts", {"select": "id,title", "created_by": f"eq.{USER_ID}"})
    # title → id. Dedup used to be a set of titles that made the auto-save SKIP a
    # title it had seen, which froze each library template at the first week that
    # ever generated it ("Lower A — Squat" was still the 2026-07-07 session months
    # later, so opening it from the library gave a session the engine no longer
    # programs). Keyed by id instead, a repeat title now REFRESHES the template in
    # place: one row per session flavor, always the current one.
    library_ids = {}
    for r in (_lib_rows or []):
        _t = str(r.get("title", "")).strip().lower()
        if _t and _t not in library_ids:
            library_ids[_t] = r.get("id")
    # The generated days, collected here and applied live after the loop.
    pending_rows = []
    for i, sim_day in enumerate(days_to_generate):
        day_name = sim_day.strftime("%A")

        # day_index aligned to the calendar week (Mon=1 … Sun=7) so the plan reads
        # in step with the actual week instead of an enrollment-anchored cycle.
        day_index = sim_day.weekday() + 1

        # Per-day ACWR
        acwr = 1.0
        if len(load_history) >= 7:
            acute   = sum(load_history[-7:])  / 7.0
            chronic = sum(load_history[-28:]) / max(len(load_history[-28:]), 1)
            acwr    = acute / (chronic + 1e-5)

        overreach = guardrail.check_overreaching([], [], acwr)
        action, intensity = select_action(kalman, load_history, acwr, overreach["overreaching"])

        # Forward-step cellular state
        sim_cellular = dict(cellular_state)
        days_ahead = (sim_day - TODAY).days
        if days_ahead > 0 and sim_cellular:
            decay = 0.85 ** days_ahead
            sim_cellular = {
                "ampk":              float(sim_cellular.get("ampk", 0.2)) * decay,
                "mtorc1":            min(0.8, float(sim_cellular.get("mtorc1", 0.3)) + (1 - decay) * 0.3),
                "interference_score": float(sim_cellular.get("interference_score", 0.1)) * decay,
            }

        # Decide the split first, then place the run adaptively around it (hard runs
        # off heavy leg days), tracking the weekly polarized budget.
        split = get_split(action, intensity, sim_day, sim_cellular, recent_session_types,
                          split_framework=split_framework,
                          frequency_targets=freq_targets_conv,
                          week_muscle_counts=week_muscle_counts,
                          muscle_emphasis=emphasis)
        # Tally the muscles this lifting day trains so the next day's split converges
        # to the remaining frequency deficit (rest/cardio days train nothing).
        if split not in ("rest", "cardio"):
            for _m in split_muscles_for(split):
                week_muscle_counts[_m] = week_muscle_counts.get(_m, 0) + 1
        run_slot = pick_run_slot(split, action, quality_placed, long_placed,
                                 max_quality=max_quality, max_long=max_long)
        # Only consume the polarized budget when a CARDIO-producing action actually runs.
        # STRENGTH/LIGHT/CALISTHENICS call pick_run_slot but gen_session returns cardio=[],
        # so counting them here phantom-exhaust the quality/long slots before real CARDIO days.
        if action in ("CARDIO", "TWO_A_DAY", "MIXED"):
            if run_slot in ("threshold", "interval"):
                quality_placed += 1
            elif run_slot == "long":
                long_placed += 1

        # Generate session with weekly MILP targets (session gen handles per-session distribution)
        exercises, cardio = gen_session(
            action=action,
            intensity=intensity,
            sim_date=sim_day,
            cellular_state=sim_cellular,
            recent_session_types=recent_session_types,
            recent_run_tss=recent_run_tss,
            vdot=vdot,
            weekly_set_targets=weekly_targets,  # weekly totals, session gen handles per-session distribution
            readiness_z=hrv_z_3d,
            e1rm_registry=progression_registry.to_dict(),
            quad_soreness_avg=quad_soreness_avg,
            split_framework=split_framework,
            run_slot=run_slot,
            exercise_values=exercise_values,
            caution=caution,
            weakness=weakness,
            mechanism_flags=mechanism_flags,
            block=load_active_block(),
            blocked_exercises=blocked_ex,
            preferred_exercises=preferred_ex,
            swaps=swaps_ex,
            split_override=split,   # honor the convergent split (title + session agree)
            joint_action_volume=joint_action_volume,
            phase=phase_now,               # a cut shrinks the session, not the sets
            session_size_learned=session_size_learned,
            spec_muscle=spec_focus_muscle(active_spec),
        )

        title = build_title(action, split, intensity)

        # Two-a-day split evaluation
        total_sets  = sum(e.get("sets", 0) for e in exercises)
        planned_km  = sum(c.get("duration_minutes", 0) * 0.15 for c in cardio)
        _split_2a, _split_reason, _seq = evaluate_two_a_day_split(total_sets, planned_km, reserve_score)
        # E13 lift-before-endurance: stamp BOTH halves so the ordering is explicit in the
        # data, not just convention — lift AM, cardio PM (≥6h apart on a split day).
        if _split_2a:
            for e in exercises:
                e.setdefault("time_of_day", "am")
            for c in cardio:
                c["time_of_day"] = "pm"

        print(f"\n  [{sim_day}] {day_name} (day_index={day_index})")
        print(f"    MPC: {action}  intensity={intensity}  ACWR={acwr:.2f}  split={split}")
        print(f"    AMPK={sim_cellular.get('ampk', 0):.2f}  mTORC1={sim_cellular.get('mtorc1', 0):.2f}")
        print(f"    two_a_day={_split_2a} ({_split_reason})")

        pw_row = {
            "program_id":       program_id,
            "created_by":       USER_ID,
            "title":            title,
            # Every lifting day was hardcoded "strength" regardless of what the
            # engine was actually optimising, so the label carried no information
            # (118/118 rows read "strength"). Derive it from the dominant goal
            # weight instead — with the live {hypertrophy .40, strength .30,
            # pst .30} this reads "hypertrophy", which is what it is.
            "focus":            "cardio" if action == "CARDIO" else (
                max(goal_prio, key=goal_prio.get) if goal_prio else "strength"),
            "week_number":      current_week,
            "day_index":        day_index,
            "day_of_week":      sim_day.weekday(),
            "scheduled_date":   sim_day.isoformat(),
            "exercises":        exercises,
            "cardio_sessions":  cardio,
            "duration_minutes": None,
        }

        pending_rows.append(pw_row)
        ok = True
        print(f"    staged  '{title}' — {len(exercises)} exercises + {len(cardio)} cardio")

        # Auto-save each DISTINCT programmed day into the workout library
        # (`workouts` table) so engine programming is browsable and re-runnable
        # there, not only in program_workouts. Dedup is by title (split +
        # intensity suffix), so the library accumulates one template per session
        # flavor instead of 7 new rows a week. Cardio-only days count: the old
        # `and exercises` guard skipped every run day, which is why the library
        # had no conditioning in it. See engine/library_capture.py.
        lib_payload = library_payload(
            title, pw_row["focus"], exercises, cardio,
            description=f"Engine-generated {split} session, auto-saved from the weekly program.",
        )
        if ok and lib_payload and engine_owns_program:
            _key = title.strip().lower()
            _existing = library_ids.get(_key)
            if _existing:
                if sb_patch("workouts", {"id": f"eq.{_existing}",
                                         "created_by": f"eq.{USER_ID}"}, lib_payload):
                    print(f"    ~ library: refreshed template '{title}'")
            else:
                _row = sb_insert_returning("workouts", {"created_by": USER_ID, **lib_payload})
                if _row:
                    library_ids[_key] = _row.get("id")
                    print(f"    + library: saved template '{title}'")

        # Advance rolling state
        recent_session_types.append(split)
        if len(recent_session_types) > 7:
            recent_session_types.pop(0)

        if cardio:
            recent_run_tss += ACTION_TSS.get(action, 0) * 0.5

        projected_tss = ACTION_TSS.get(action, 50.0)
        kalman.step(projected_tss, None)
        load_history.append(projected_tss)
        guardrail.record_state(overreach["fatigue_state"])

    # No approval step (Nolan's call, 2026-09-27): the week loads on its own via
    # the auto-apply below. This used to stage the week in
    # program_workouts_pending for an "Approve & load" tap, which kept nagging
    # on Today and Schedule after auto-apply had already made the week live, and
    # approving re-upserted every day, trained ones included. Clear any row a
    # previous run left so nothing reads a stale staged week.
    if engine_owns_program:
        sb_delete("program_workouts_pending", {"program_id": f"eq.{program_id}"})
    else:
        print(f"  SKIP program_workouts_pending delete ({NO_ENGINE_TAG} program)")

    # Carry-forward: program_workouts is what mpc_prescriber.py and
    # compute_athlete_state.py read for TODAY, keyed by scheduled_date. A date
    # the fresh generation didn't cover falls back to last week's session for
    # the same weekday, so the prescriber never sees a gap.
    _carry_src = sb_get("program_workouts", {
        "select": "scheduled_date,title,focus,exercises,cardio_sessions,duration_minutes,locked",
        "created_by": f"eq.{USER_ID}", "program_id": f"eq.{program_id}",
        "scheduled_date": f"gte.{(days_to_generate[0] - datetime.timedelta(days=7)).isoformat()}",
    }) or []
    _carry_by_date = {str(r.get("scheduled_date")): r for r in _carry_src}

    # Auto-apply (Nolan's call, 2026-08-07, replacing the approve-first gate):
    # a freshly generated day goes STRAIGHT into program_workouts unless he has
    # already touched that date. The gate cost him a real session — the generator
    # ran, staged a corrected plan, and he trained the old one because the approve
    # tap hadn't happened yet, and workout_sessions snapshots exercises at start,
    # so approving afterwards couldn't fix it. Review moves to after the fact.
    #
    # "Touched" is deliberately broad: any session started (whatever its status)
    # or anything logged on that date. Never rewrite a day he has trained or is
    # mid-way through — the log is ground truth and the plan must keep matching
    # what he actually did.
    _touched = set()
    for _tbl, _sel, _key in (("workout_sessions", "started_at", "started_at"),
                             ("workout_logs", "log_date", "log_date")):
        for _r in (sb_get(_tbl, {
            "select": _sel, "created_by": f"eq.{USER_ID}",
            f"{_key}": f"gte.{days_to_generate[0].isoformat()}",
        }) or []):
            _v = str(_r.get(_key) or "")[:10]
            if _v:
                _touched.add(_v)

    # A day he overrode by hand is locked the same way a trained day is. The
    # override is written before any session exists, so without this the
    # regeneration it triggers would overwrite the workout he just chose.
    for _r in (sb_get("program_workouts", {
        "select": "scheduled_date", "created_by": f"eq.{USER_ID}",
        "locked": "is.true",
        "scheduled_date": f"gte.{days_to_generate[0].isoformat()}",
    }) or []):
        _v = str(_r.get("scheduled_date") or "")[:10]
        if _v:
            _touched.add(_v)

    applied, carried, skipped = 0, 0, 0
    _fresh_by_date = {r["scheduled_date"]: r for r in pending_rows}
    if not engine_owns_program:
        print(f"  SKIP auto-apply + carry-forward ({NO_ENGINE_TAG} program): "
              f"0 program_workouts written")
    for sim_day in (days_to_generate if engine_owns_program else []):
        iso = sim_day.isoformat()
        if iso in _touched:
            skipped += 1
            continue
        row = _fresh_by_date.get(iso)
        if row:
            sb_upsert("program_workouts", dict(row))
            applied += 1
            continue
        # No fresh row for this date (e.g. beyond what was generated): fall back
        # to last week's same weekday, as before, and never clobber what's there.
        if iso in {str(r.get("scheduled_date")) for r in _carry_src
                   if str(r.get("scheduled_date")) >= days_to_generate[0].isoformat()}:
            continue
        src = _carry_by_date.get((sim_day - datetime.timedelta(days=7)).isoformat())
        if not src:
            continue  # nothing to carry (e.g. first week ever) — leave as-is
        sb_upsert("program_workouts", {
            "program_id":       program_id,
            "created_by":       USER_ID,
            "title":            src.get("title"),
            "focus":            src.get("focus"),
            "week_number":      current_week,
            "day_index":        sim_day.weekday() + 1,
            "day_of_week":      sim_day.weekday(),
            "scheduled_date":   iso,
            "exercises":        src.get("exercises"),
            "cardio_sessions":  src.get("cardio_sessions"),
            "duration_minutes": src.get("duration_minutes"),
        })
        carried += 1
    print(f"  applied {applied}/{len(days_to_generate)} day(s) live "
          f"({skipped} left alone — already trained or in progress"
          + (f", {carried} carried from last week" if carried else "") + ")")

    # ── 8. Save all engine state ──────────────────────────────────────────────
    new_step = step_count + 1
    save_engine_state(
        USER_ID, kalman_pre, guardrail_pre, volume_engine,
        progression_registry, exploration_manager, None,  # MILP synthesis_engine retired (allocator owns targets)
        weekly_targets=weekly_targets, step_count=new_step,
        extra_synthesis={"split_framework": split_framework, "compliance_rate": compliance_rate,
                         "session_size": session_size_learned,
                         # so the daily card honors the same placement rule without
                         # re-querying controlled_tests (mirrors session_size)
                         "spec_muscle": spec_focus_muscle(active_spec)},
        last_explored=new_last_explored,
    )

    print(f"\n  Step count: {step_count} → {new_step}")
    print(f"\n✓  Done — {len(days_to_generate)} days written")

    resync_todays_prescription()


if __name__ == "__main__":
    main()
