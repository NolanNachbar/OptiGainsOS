#!/usr/bin/env python3
"""
Garmin Personal API sync -> Supabase (recovery_metrics + garmin_activities).

Uses Garmin's official Connect Personal API (personal use, own data only):
  https://developer.garmin.com/gc-developer-program/personal/personal-api
It replaces the unofficial garth/OAuth1 path in the garmin-sync and
garmin-activities-sync edge functions, which needed a seeded token and broke
whenever Garmin's SSO changed.

Auth: the personal API key is exchanged for a 24h bearer token on every run
(no refresh tokens exist). The key itself expires (30d/90d/180d/1y, chosen at
creation); Garmin emails ~1 week before. Create a new one at
https://connect.garmin.com/app/settings/personalApiToken and update the
GARMIN_PERSONAL_API_KEY secret.

Env:
  GARMIN_PERSONAL_API_KEY   the key (or put it in ~/.config/garmin/connect-personal-api-key)
  VITE_SUPABASE_URL         Supabase project URL
  SUPABASE_SERVICE_KEY      service-role key
  USER_ID                   athlete's auth uid (required: the service key bypasses RLS)
  GARMIN_SYNC_DAYS          optional, recovery lookback in days (default 3)
  GARMIN_ACTIVITY_DAYS      optional, activity lookback in days (default 14)

Usage:
  python scripts/garmin_personal_sync.py            # sync
  python scripts/garmin_personal_sync.py --dry-run  # print rows, write nothing
  python scripts/garmin_personal_sync.py --days 60  # backfill recovery metrics

Captures EVERYTHING the Personal API returns for this account:
  recovery_metrics   typed columns (sleep stages, HRV baseline/status, body battery,
                     stress durations, respiration, intensity minutes, SpO2, ...)
  garmin_daily       full raw JSON per endpoint per day (HRV overnight readings,
                     intraday heart rate, body-battery curve, SpO2 series, ...)
  garmin_activities  list fields + per-activity detail (summary, splits)
  garmin_profile     HR zones + profile settings

Fields the Personal API does not expose (training_load_acute/chronic, tss_*)
are left untouched: null values are never written, so existing rows keep them.
Requires migration 20261130000000_garmin_full_capture.sql.
"""
import argparse
import datetime
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = "https://personal.connectapi.garmin.com"
TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token"
KEY_FILE = os.path.expanduser("~/.config/garmin/connect-personal-api-key")
TIMEOUT = 30


# ── Garmin ────────────────────────────────────────────────────────────────────

def load_api_key() -> str:
    key = os.environ.get("GARMIN_PERSONAL_API_KEY", "").strip()
    if not key and os.path.exists(KEY_FILE):
        key = open(KEY_FILE).read().strip()
    if not key:
        sys.exit("ERROR: no Garmin key. Set GARMIN_PERSONAL_API_KEY or create " + KEY_FILE)
    return key


def get_bearer(api_key: str) -> str:
    req = urllib.request.Request(BASE + TOKEN_PATH, method="POST",
                                 headers={"Authorization": f"ApiKey {api_key}"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return r.read().decode().strip()
    except urllib.error.HTTPError as e:
        hint = " (key expired or deleted? create a new one in Garmin Connect)" if e.code in (401, 403) else ""
        sys.exit(f"ERROR: Garmin token exchange failed, HTTP {e.code}{hint}")


class Garmin:
    def __init__(self, bearer: str):
        self.h = {"Accept": "application/json", "Authorization": f"Bearer {bearer}"}

    def get(self, path: str, params: dict | None = None):
        url = BASE + path + ("?" + urllib.parse.urlencode(params) if params else "")
        req = urllib.request.Request(url, headers=self.h)
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                body = r.read()
                return json.loads(body) if body else None
        except urllib.error.HTTPError as e:
            print(f"  WARN: GET {path} -> HTTP {e.code}")
            return None
        except Exception as e:
            print(f"  WARN: GET {path} failed: {e}")
            return None


# ── Mapping (pure; unit-testable) ─────────────────────────────────────────────

def dig(obj, *keys):
    for k in keys:
        if not isinstance(obj, dict):
            return None
        obj = obj.get(k)
    return obj


def to_int(v):
    try:
        return None if v is None else int(round(float(v)))
    except (TypeError, ValueError):
        return None


def to_num(v):
    try:
        return None if v is None else float(v)
    except (TypeError, ValueError):
        return None


def _iso_ms(ms):
    try:
        return datetime.datetime.fromtimestamp(float(ms) / 1000, datetime.timezone.utc).isoformat()
    except (TypeError, ValueError, OSError):
        return None


def _mins(secs):
    v = to_num(secs)
    return int(round(v / 60)) if v else None


# Totals that are partial while the day is still running; skipped for "today".
PARTIAL_TODAY = (
    "steps", "active_calories", "stress_score", "stress_max", "stress_rest_s",
    "stress_low_s", "stress_medium_s", "stress_high_s", "intensity_min_moderate",
    "intensity_min_vigorous", "floors_ascended", "distance_m", "kcal_total",
    "hr_max", "hr_min", "kcal_resting", "respiration_avg", "respiration_min", "respiration_max",
    "body_battery_min", "body_battery_latest", "body_battery_charged",
    "body_battery_drained",
)


def build_recovery_rows(user_id, dailies, sleeps, hrvs, vo2s, stress=None,
                        hr_days=None, spo2_days=None, fitage_days=None) -> list[dict]:
    """Join the per-day Personal API payloads into recovery_metrics rows.
    *_days args are {date: payload} dicts from the per-day endpoints."""
    by_day = {}

    def row(d):
        return by_day.setdefault(d, {"created_by": user_id, "date": d, "source": "garmin"})

    for d in (dailies or []):
        day = d.get("calendarDate")
        if not day:
            continue
        r = row(day)
        r["resting_hr"] = to_int(dig(d, "heartRate", "restingValue"))
        r["hr_min"] = to_int(dig(d, "heartRate", "minValue"))
        r["hr_max"] = to_int(dig(d, "heartRate", "maxValue"))
        # body_battery = day max, matching the old edge function (morning peak)
        r["body_battery"] = to_int(dig(d, "bodyBattery", "maxValue"))
        r["body_battery_min"] = to_int(dig(d, "bodyBattery", "minValue"))
        r["body_battery_latest"] = to_int(dig(d, "bodyBattery", "latestValue"))
        r["body_battery_charged"] = to_int(dig(d, "bodyBattery", "chargedValue"))
        r["body_battery_drained"] = to_int(dig(d, "bodyBattery", "drainedValue"))
        r["stress_score"] = to_int(dig(d, "stress", "avgLevel"))
        r["stress_max"] = to_int(dig(d, "stress", "maxLevel"))
        r["steps"] = to_int(dig(d, "movement", "steps", "value"))
        r["distance_m"] = to_num(dig(d, "movement", "steps", "distanceInMeters"))
        r["floors_ascended"] = to_num(dig(d, "movement", "floorsAscended", "value"))
        r["active_calories"] = to_int(dig(d, "calories", "burnedActive"))
        r["kcal_resting"] = to_int(dig(d, "calories", "burnedResting"))
        r["kcal_total"] = to_int(dig(d, "calories", "burnedTotal"))
        r["intensity_min_moderate"] = to_int(dig(d, "intensityMinutes", "moderate"))
        r["intensity_min_vigorous"] = to_int(dig(d, "intensityMinutes", "vigorous"))
        r["respiration_avg"] = to_num(dig(d, "respiration", "avgValue"))
        r["respiration_min"] = to_num(dig(d, "respiration", "minValue"))
        r["respiration_max"] = to_num(dig(d, "respiration", "maxValue"))

    for st in (stress or []):
        day = st.get("calendarDate")
        v = st.get("values") or {}
        if day:
            r = row(day)
            r["stress_rest_s"] = to_int(v.get("restStressDuration"))
            r["stress_low_s"] = to_int(v.get("lowStressDuration"))
            r["stress_medium_s"] = to_int(v.get("mediumStressDuration"))
            r["stress_high_s"] = to_int(v.get("highStressDuration"))

    for s in (sleeps or []):
        day = s.get("calendarDate")
        if not day:
            continue
        r = row(day)
        r["sleep_score"] = to_int(dig(s, "sleepScores", "overall", "value"))
        secs = to_num(s.get("sleepTimeSeconds"))
        r["sleep_duration_min"] = int(round(secs / 60)) if secs else None
        r["sleep_deep_min"] = _mins(s.get("deepSleepSeconds"))
        r["sleep_rem_min"] = _mins(s.get("remSleepSeconds"))
        r["sleep_light_min"] = _mins(s.get("lightSleepSeconds"))
        r["sleep_awake_min"] = _mins(s.get("awakeSleepSeconds"))
        r["sleep_awake_count"] = to_int(s.get("awakeCount"))
        r["sleep_avg_hr"] = to_num(s.get("avgHeartRate"))
        r["sleep_avg_respiration"] = to_num(s.get("averageRespirationValue"))
        r["sleep_low_respiration"] = to_num(s.get("lowestRespirationValue"))
        r["sleep_avg_stress"] = to_num(s.get("avgSleepStress"))
        r["sleep_need_min"] = to_int(dig(s, "sleepNeed", "actual"))
        r["sleep_start_gmt"] = _iso_ms(s.get("sleepStartTimestampGMT"))
        r["sleep_end_gmt"] = _iso_ms(s.get("sleepEndTimestampGMT"))

    for h in (hrvs or []):
        day = h.get("calendarDate")
        if day:
            r = row(day)
            r["hrv"] = to_num(h.get("lastNightAvg"))
            r["hrv_weekly_avg"] = to_num(h.get("weeklyAvg"))
            r["hrv_5min_high"] = to_num(h.get("lastNight5MinHigh"))
            r["hrv_status"] = h.get("status")
            r["hrv_baseline_low_upper"] = to_num(dig(h, "baseline", "lowUpper"))
            r["hrv_baseline_balanced_low"] = to_num(dig(h, "baseline", "balancedLow"))
            r["hrv_baseline_balanced_upper"] = to_num(dig(h, "baseline", "balancedUpper"))

    for v in (vo2s or []):
        gen = v.get("generic") if isinstance(v.get("generic"), dict) else v
        day = gen.get("calendarDate")
        val = to_num(gen.get("vo2MaxPreciseValue", gen.get("vo2MaxValue")))
        if day and val:
            row(day)["vo2max_run"] = val
        cyc = v.get("cycling")
        if isinstance(cyc, dict) and day and to_num(cyc.get("vo2MaxPreciseValue", cyc.get("vo2MaxValue"))):
            row(day)["vo2max_cycling"] = to_num(cyc.get("vo2MaxPreciseValue", cyc.get("vo2MaxValue")))

    for day, hr in (hr_days or {}).items():
        if isinstance(hr, dict) and day in by_day:
            by_day[day]["hr_7d_avg_resting"] = to_num(hr.get("lastSevenDaysAvgRestingHeartRate"))

    for day, sp in (spo2_days or {}).items():
        if isinstance(sp, dict) and day in by_day:
            by_day[day]["spo2_avg"] = to_num(sp.get("averageSpO2"))
            by_day[day]["spo2_low"] = to_num(sp.get("lowestSpO2"))
            by_day[day]["spo2_sleep_avg"] = to_num(sp.get("avgSleepSpO2"))

    for day, fa in (fitage_days or {}).items():
        if isinstance(fa, dict) and day in by_day:
            by_day[day]["fitness_age"] = to_num(fa.get("fitnessAge"))

    out = []
    today = datetime.date.today().isoformat()
    for d, r in sorted(by_day.items()):
        if d >= today:
            # Day still in progress: cumulative totals are partial. Sleep, HRV,
            # RHR and the body-battery peak are final by morning; the rest is
            # filled by the next run's merge.
            for k in PARTIAL_TODAY:
                r.pop(k, None)
        clean = {k: v for k, v in r.items() if v is not None}
        if len(clean) > 3:  # more than created_by/date/source
            out.append(clean)
    return out


def build_daily_raw(user_id, dailies, sleeps, hrv_days, hr_days, bb_days, stress,
                    spo2_days, fitage_days, steps) -> list[dict]:
    """One garmin_daily row per date holding the full raw payload of each endpoint."""
    by_day = {}

    def put(day, col, payload):
        if day and payload not in (None, [], {}):
            by_day.setdefault(day, {"created_by": user_id, "date": day})[col] = payload

    for d in (dailies or []):
        put(d.get("calendarDate"), "daily_summary", d)
    for s in (sleeps or []):
        put(s.get("calendarDate"), "sleep", s)
    for st in (stress or []):
        put(st.get("calendarDate"), "stress", st)
    for st in (steps or []):
        put(st.get("calendarDate"), "steps", st)
    for col, days in (("hrv", hrv_days), ("heart_rate", hr_days), ("body_battery", bb_days),
                      ("spo2", spo2_days), ("fitness_age", fitage_days)):
        for day, payload in (days or {}).items():
            put(day, col, payload)
    return [by_day[d] for d in sorted(by_day)]


def map_activity(user_id, a, detail=None) -> dict | None:
    aid = to_int(a.get("activityId"))
    start = a.get("startTimeLocal") or a.get("startTimeGMT") or ""
    if aid is None or len(start) < 10:
        return None
    speed = to_num(a.get("averageSpeed"))
    return {
        "created_by": user_id,
        "activity_id": aid,
        "activity_date": start[:10],
        "activity_type": dig(a, "activityType", "typeKey") or "unknown",
        "name": a.get("activityName"),
        "duration_seconds": to_int(a.get("duration")),
        "distance_meters": to_num(a.get("distance")),
        "avg_hr": to_int(a.get("averageHR")),
        "max_hr": to_int(a.get("maxHR")),
        "calories": to_int(a.get("calories")),
        "avg_pace_sec_per_km": round(1000 / speed, 2) if speed and speed > 0 else None,
        "avg_speed_mps": speed,
        "training_load": to_num(a.get("activityTrainingLoad")),
        "aerobic_effect": to_num(a.get("aerobicTrainingEffect")),
        "raw": a,
        **({"detail": detail} if detail else {}),
    }


# ── Supabase ──────────────────────────────────────────────────────────────────

def sb_post(url, key, table, rows, on_conflict, ignore_dupes=False) -> bool:
    if not rows:
        return True
    prefer = "resolution=ignore-duplicates" if ignore_dupes else "resolution=merge-duplicates"
    req = urllib.request.Request(
        f"{url}/rest/v1/{table}?on_conflict={on_conflict}",
        data=json.dumps(rows).encode(), method="POST",
        headers={"apikey": key, "Authorization": f"Bearer {key}",
                 "Content-Type": "application/json", "Prefer": prefer + ",return=minimal"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT):
            return True
    except urllib.error.HTTPError as e:
        print(f"  ERROR: upsert {table} HTTP {e.code}: {e.read().decode()[:400]}")
        return False


# ── Main ──────────────────────────────────────────────────────────────────────

def daterange(start: datetime.date, end: datetime.date):
    d = start
    while d <= end:
        yield d.isoformat()
        d += datetime.timedelta(days=1)


def chunks(start: datetime.date, end: datetime.date, size: int = 28):
    """Garmin rejects ranges over 28 days; split a longer backfill."""
    cur = start
    while cur <= end:
        stop = min(cur + datetime.timedelta(days=size - 1), end)
        yield cur.isoformat(), stop.isoformat()
        cur = stop + datetime.timedelta(days=1)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--days", type=int, default=int(os.environ.get("GARMIN_SYNC_DAYS", 3)))
    ap.add_argument("--activity-days", type=int, default=int(os.environ.get("GARMIN_ACTIVITY_DAYS", 14)))
    args = ap.parse_args()

    sb_url = os.environ.get("VITE_SUPABASE_URL") or os.environ.get("SUPABASE_URL")
    sb_key = os.environ.get("SUPABASE_SERVICE_KEY") or os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    user_id = os.environ.get("USER_ID")
    if not args.dry_run and not (sb_url and sb_key and user_id):
        sys.exit("ERROR: need VITE_SUPABASE_URL, SUPABASE_SERVICE_KEY and USER_ID (USER_ID is required, "
                 "two profiles exist and the service key bypasses RLS)")
    user_id = user_id or "DRY-RUN"

    today = datetime.date.today()
    start = today - datetime.timedelta(days=args.days)
    a_start = (today - datetime.timedelta(days=args.activity_days)).isoformat()

    g = Garmin(get_bearer(load_api_key()))
    print(f"Garmin Personal API: daily data {start}..{today}, activities {a_start}..{today}")

    dailies, sleeps, hrvs, vo2s, stress, steps = [], [], [], [], [], []
    for s0, s1 in chunks(start, today):
        rng = {"startDate": s0, "endDate": s1}
        dailies += (g.get("/usersummary-service/v2/dailysummaries", rng) or {}).get("data") or []
        sleeps += g.get("/sleep-service/sleep/dailySleepSummariesByDate", rng) or []
        hrvs += (g.get(f"/hrv-service/hrv/daily/{s0}/{s1}") or {}).get("hrvSummaries") or []
        vo2s += g.get(f"/metrics-service/metrics/maxmet/daily/{s0}/{s1}") or []
        stress += g.get(f"/usersummary-service/stats/stress/daily/{s0}/{s1}") or []
        steps += g.get(f"/usersummary-service/stats/steps/daily/{s0}/{s1}") or []
    if not any([dailies, sleeps, hrvs]):
        print("ERROR: Garmin returned no daily data at all")
        return 1

    # Per-day endpoints (full raw detail: overnight HRV readings, intraday HR,
    # body-battery curve, SpO2 series, fitness age).
    hrv_days, hr_days, bb_days, spo2_days, fitage_days = {}, {}, {}, {}, {}
    for day in daterange(start, today):
        hrv_days[day] = g.get(f"/hrv-service/hrv/{day}")
        hr_days[day] = g.get("/wellness-service/wellness/dailyHeartRate", {"date": day})
        bb = g.get("/wellness-service/wellness/bodyBattery/reports/daily", {"startDate": day, "endDate": day})
        bb_days[day] = bb[0] if isinstance(bb, list) and bb else None
        spo2_days[day] = g.get(f"/wellness-service/wellness/daily/spo2acclimation/{day}")
        fitage_days[day] = g.get(f"/fitnessage-service/fitnessage/v2/{day}")

    recovery = build_recovery_rows(user_id, dailies, sleeps, hrvs, vo2s, stress,
                                   hr_days, spo2_days, fitage_days)
    daily_raw = build_daily_raw(user_id, dailies, sleeps, hrv_days, hr_days, bb_days,
                                stress, spo2_days, fitage_days, steps)

    acts_raw = g.get("/activitylist-service/activities/search/activities",
                     {"start": 0, "limit": 100, "startDate": a_start, "endDate": today.isoformat()}) or []
    acts = []
    for a in acts_raw:
        detail = g.get(f"/activity-service/activity/{a.get('activityId')}")
        row = map_activity(user_id, a, detail)
        if row:
            acts.append(row)

    profile = {
        "created_by": user_id,
        "hr_zones": g.get("/biometric-service/heartRateZones/v2"),
        "settings": g.get("/userprofile-service/userprofile/settings"),
        "updated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }

    for r in recovery:
        print("  recovery", {k: v for k, v in r.items() if k not in ("created_by", "source")})
    print(f"  garmin_daily rows: {len(daily_raw)} "
          f"(~{sum(len(json.dumps(r)) for r in daily_raw) // 1024} KiB)")
    print(f"  activities: {len(acts)} in window, {sum(1 for a in acts if a.get('detail'))} with detail")

    if args.dry_run:
        print("Dry run: nothing written.")
        return 0

    ok = [
        sb_post(sb_url, sb_key, "recovery_metrics", recovery, "created_by,date,source"),
        sb_post(sb_url, sb_key, "garmin_daily", daily_raw, "created_by,date"),
        # merge (not ignore): existing rows gain `detail` and fresher `raw`
        sb_post(sb_url, sb_key, "garmin_activities", acts, "created_by,activity_id"),
        sb_post(sb_url, sb_key, "garmin_profile", [profile], "created_by"),
    ]
    print(f"Wrote {len(recovery)} recovery rows, {len(daily_raw)} raw-day rows, "
          f"{len(acts)} activities, 1 profile.")
    return 0 if all(ok) else 1


if __name__ == "__main__":
    sys.exit(main())
